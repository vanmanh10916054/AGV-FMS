import {test} from 'node:test';
import assert from 'node:assert/strict';
import {privateEndpoint,memoryRequest,routeWriteBatches} from './plc/memory.js';
import {connectionInput} from './plc/config.js';
import {createPlcService} from './plc/service.js';
import {mockPlc} from './plc/mock.js';
import {buildWrite,SlmpClient} from './slmp.js';
import {validateEnvironment} from '../scripts/env.js';

test('Routed private PLC networks accept TCP ports and public targets are rejected',()=>{
  for(const port of [1,1025,65535]) for(const host of ['192.168.18.121','172.21.12.1','10.40.80.90']) {
    assert.ok(privateEndpoint(host,port));
  }
  for(const host of ['127.0.0.1','8.8.8.8','169.254.169.254','plc.local']) assert.equal(privateEndpoint(host,1025),false,host);
  assert.equal(privateEndpoint('192.168.17.121',65536),false);
  const keys=['PLC_DEVELOPMENT_MODE','NODE_ENV','HOST'];
  assert.doesNotThrow(()=>validateEnvironment({NODE_ENV:'production'},keys));
  assert.doesNotThrow(()=>validateEnvironment({HOST:'0.0.0.0'},keys));
  assert.equal(privateEndpoint('0.0.0.0',1025),false);
  assert.throws(()=>validateEnvironment({HOST:'8.8.8.8'},keys),/HOST/);
});

test('SLMP 3E write frames, types and route preserve gaps',()=>{
  const word=memoryRequest({address:'D200',type:'UINT32',wordOrder:'high-low',value:4294967295},true);
  assert.deepEqual(word.values,[65535,65535]);
  const bit=buildWrite({family:'M',address:1,count:3,mode:'bit'},[1,0,1]);
  assert.equal(bit.readUInt16LE(7),14);
  assert.equal(bit.readUInt16LE(11),0x1401);
  assert.equal(bit.readUInt16LE(13),1);
  assert.deepEqual([...bit.subarray(21)],[0x10,0x10]);
  assert.throws(()=>memoryRequest({address:'Y1',type:'BOOL',value:true},true),/D\/R/);
  const steps=[{rfidId:'a',uid:4294967295,action:3},{rfidId:'b',uid:65536,action:2}];
  const cards=[{id:'a',uid:4294967295,active:true},{id:'b',uid:65536,active:true}];
  const mapping={actionType:'UINT16',wordOrder:'high-low',unused:'preserve'};
  const batches=routeWriteBatches({steps},mapping,cards);
  assert.deepEqual(batches.map(({request,values})=>[request.address,...values]),[
    [1002,65535,65535,1,0],[1052,3],[1054,2]
  ]);
  assert.throws(()=>routeWriteBatches({steps:[{...steps[0],uid:65536}]},mapping,cards),/UID/);
});

test('Real mode performs explicit D/R/M writes, records readback and never replays after a timeout',async t=>{
  let action='normal';
  const mock=await mockPlc({allowWrites:true,respond:frame=>frame.command===0x1401?
    {ignoreWrite:action==='mismatch',drop:action==='timeout'}:{}});
  t.after(()=>mock.close());
  const config=connectionInput({host:'127.0.0.1',port:mock.port,enabled:true,mode:'read-write',readTimeout:100,writeRegions:'D20,D1002-D1003,D1052,R30-R31,M4',handshakeAddress:'M5',handshakeValue:1});
  const audit=[];
  const db={query:async (sql,params)=>{
    if(sql.startsWith('SELECT config')) return {rows:[{config}]};
    if(sql.startsWith('INSERT INTO plc_endpoint_audit')) {
      audit.push(params[3]);return {rows:[{id:audit.length}]};
    }
    if(sql.startsWith('UPDATE plc_endpoint_audit')) Object.assign(audit[params[0]-1],params[1]);
    return {rows:[]};
  }};
  const options={load:async()=>({rows:[],layouts:new Map()}),endpointAllowed:()=>true};
  const service=createPlcService(db,options);
  assert.equal(service.readable(config),true);
  service.start();t.after(()=>service.stop());
  assert.equal(mock.frames.length,0);
  const disabledClient=new SlmpClient(config);
  await assert.rejects(disabledClient.write({family:'D',address:20,count:1,mode:'word'},[1]),{code:'WRITE_DISABLED'});
  const run=(...batches)=>service.memory('NM1','AGV',{actor:'test',write:true,batches});
  const d=memoryRequest({address:'D20',type:'UINT16',value:9},true);
  const r=memoryRequest({address:'R30',type:'UINT32',wordOrder:'low-high',value:4294967295},true);
  const m=memoryRequest({address:'M4',type:'BOOL',value:true},true);
  await assert.rejects(run(d,{request:{family:'D',address:21,count:1,mode:'word'},values:[10]}),{status:403});
  assert.equal(mock.frames.length,0);
  const result=await run(d,r,m);
  assert.equal(result.status,'verified',JSON.stringify(result));
  assert.deepEqual(result.entries.map(entry=>entry.after),[[9],[65535,65535],[1]]);
  const route=routeWriteBatches({steps:[{rfidId:'a',uid:4294967295,action:4}]},
    {actionType:'UINT16',wordOrder:'low-high',unused:'preserve'},[{id:'a',uid:4294967295,active:true}]);
  const routeWrite=()=>service.memory('NM1','AGV',{actor:'test',write:true,batches:route,details:{routeId:'1'}});
  assert.equal((await routeWrite()).failure.code,'HANDSHAKE_NOT_READY');
  mock.setBit('M',5,true);
  const routeResult=await routeWrite();
  assert.equal(routeResult.status,'verified',JSON.stringify(routeResult));
  action='mismatch';
  const next={...d,values:[12]};
  assert.equal((await run(next)).status,'mismatch');
  action='timeout';
  const writes=()=>mock.frames.filter(frame=>frame.command===0x1401).length;
  const prior=writes();
  assert.equal((await run(next)).status,'unverified');
  mock.disconnect();
  await service.memory('NM1','AGV',{batches:[{request:d.request}]});
  assert.equal(writes(),prior+1);
  assert.deepEqual(audit.map(entry=>entry.status),['verified','failed','verified','mismatch','unverified']);
});
