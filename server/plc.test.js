import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {SlmpClient,buildRead,parseDevice} from './slmp.js';
import {mockPlc} from './plc/mock.js';
import {decodeTag,endpointPolicy,tagAddress,tagInput} from './plc/config.js';
import {connectionInput} from './plc/config.js';
import {buildBatches,prepareTags,tagSample} from './plc/polling.js';
import {createPlcService} from './plc/service.js';
import {plcVehicle} from './plc/projection.js';
import {alarmConditions} from './plc/journal.js';
import {defaultPlcTags} from '../web/plc-model.js';

const read=(family,address,count,mode='word')=>({family,address,count,mode});
test('PLC endpoint allowlist checks exact ports, addresses and CIDRs',()=>{
  const allows=endpointPolicy('10.30.40.0/24:5000,[fd00:30::/64]:5001,127.0.0.1:15000');
  assert.equal(allows('10.30.40.99',5000),true);
  assert.equal(allows('10.30.40.99',5001),false);
  assert.equal(allows('10.30.41.1',5000),false);
  assert.equal(allows('localhost',15000),false);
  assert.equal(allows('fd00:30::81',5001),true);
  assert.equal(allows('127.0.0.2',15000),false);
  assert.throws(()=>endpointPolicy('0.0.0.0/0:5000'));
});

test('PLC tag types decode signed, unsigned, floating point and bit values',()=>{
  const run=(type,values,fields={})=>{
    const tag=tagInput({name:'Test',type,address:'D100',...fields},'test');
    return decodeTag(tag,tagAddress(tag.address,tag.type),values,0);
  };
  assert.equal(run('BOOL',[8],{address:'D100.3'}),true);
  assert.equal(run('BOOL',[0],{address:'M23'}),false);
  assert.equal(run('INT16',[65532],{scale:2,offset:1}),-7);
  assert.equal(run('UINT16',[65532]),65532);
  assert.equal(run('INT32',[65535,65534]),-65537);
  assert.equal(run('UINT32',[2,1],{wordOrder:'high-low'}),131073);
  assert.equal(run('FLOAT32',[0,0x3fc0]),1.5);
  assert.equal(run('FLOAT32',[0,0x7f80]),null);
  assert.throws(()=>tagInput({name:'Test',type:'INT16',address:'M0'},'test'));
});

test('Default RFID consumes two words from D100 and matches the full unsigned UID',()=>{
  const tag=tagInput({...defaultPlcTags.rfid,signal:'rfid'},'rfid');
  const [item]=prepareTags([tag],{pollInterval:1000},'vehicle',null,1000);
  const [batch]=buildBatches([item]);
  assert.deepEqual([batch.address,batch.count],[100,2]);
  const decode=words=>decodeTag(tag,item.device,words,0);
  assert.equal(decode([0,0]),0);
  assert.equal(decode([0,32768]),2147483648);
  assert.equal(decode([65535,65535]),4294967295);
  assert.equal(decode([65535]),null);
  const now=1000,uid=decode([65535,65535]);
  item.sample={value:uid,timestamp:now,quality:'GOOD'};
  const agent={row:{id:'AGV',factory:'NM1'},items:[item],active:true,config:connectionInput({host:'127.0.0.1'}),
    client:{connected:true,diagnostics:()=>({connections:1})},lastOK:now,verifiedConnection:1};
  const mapped=plcVehicle(agent,{rfids:{[uid]:{id:'rfid',x:1,y:2}},nodes:[]},now);
  assert.equal(mapped.currentRfid,uid);
  assert.equal(mapped.mappedRfid.uid,uid);
  assert.equal(mapped.positionUnknown,false);
});

test('Polling merges adjacent tags within each device group, preserving slow cycles and quality',()=>{
  const tags=[
    {signal:'rfid',address:'D100',type:'UINT16'},{signal:'status',address:'D101',type:'UINT16'},
    {signal:'pidError',address:'D102',type:'INT32'},{signal:'soc',address:'D110',type:'UINT16'},
    {signal:'emergencyStop',address:'M0',type:'BOOL'}
  ].map((tag,index)=>tagInput({...tag,name:tag.signal},'T'+index));
  const items=prepareTags(tags,{pollInterval:200},'vehicle',null,1000);
  const batches=buildBatches(items);
  assert.ok(batches.some(batch=>batch.family==='D'&&batch.address===100&&batch.count===4));
  assert.ok(batches.some(batch=>batch.family==='D'&&batch.address===110&&batch.count===1));
  assert.ok(batches.some(batch=>batch.mode==='bit'&&batch.family==='M'));
  assert.equal(items[3].interval,2000);
  const item=items[0];
  item.sample={value:3,timestamp:1200,quality:'GOOD'};
  assert.equal(tagSample(item,true,1220).quality,'GOOD');
  assert.equal(tagSample(item,true,2200).quality,'STALE');
  assert.equal(tagSample(item,false,1220).quality,'STALE');
});

test('Concurrent scheduler continues with two timed-out PLCs and recovers a stale vehicle',async t=>{
  let healthy=true;
  const mocks=await Promise.all([mockPlc({respond:()=>healthy?{}:{drop:true}}),mockPlc({respond:()=>({drop:true})}),
    mockPlc({respond:()=>({drop:true})})]);
  mocks[0].setWord('D',100,42);
  const tags=[tagInput({name:'RFID',type:'UINT16',address:'D100',signal:'rfid'},'rfid'),
    tagInput({name:'Status',type:'UINT16',address:'D101',signal:'status'},'status')];
  const rows=mocks.map((mock,index)=>({factory:'NM1',id:'AGV-'+index,name:'AGV '+index,
    config:connectionInput({host:'127.0.0.1',port:mock.port,enabled:true,readTimeout:100}),tags}));
  const service=createPlcService(null,{endpoints:mocks.map(mock=>'127.0.0.1:'+mock.port).join(','),maxRequests:2,maxConnections:3,
    load:async()=>({rows,layouts:new Map([['NM1',{nodes:[{id:'P1',rfid:42}],edges:[]}]])})});
  t.after(async()=>{await service.stop();await Promise.all(mocks.map(mock=>mock.close()));});
  service.start();
  const first=()=>service.snapshot('NM1').find(vehicle=>vehicle.id==='AGV-0');
  async function until(check) {
    for(let i=0;i<100;i++) {
      if(check()) return;
      await delay(40);
    }
    assert.fail('Polling condition timed out.');
  }
  await until(()=>first()?.node==='P1'&&service.inspect('NM1').filter(row=>row.timeouts>0).length===2);
  assert.ok(mocks[0].frames.some(frame=>frame.address===100&&frame.count===2));
  healthy=false;
  await until(()=>first()?.online===false);
  assert.equal(first().telemetry[0].quality,'STALE');
  assert.equal(first().node,'P1');
  mocks[0].setWord('D',100,99);healthy=true;
  await until(()=>first()?.online&&first().positionUnknown);
  assert.equal(first().node,'P1');
  assert.equal(first().currentRfid,99);
  assert.ok(mocks[0].connections>=2);
});

test('PLC projection uses only confirmed RFID, heading, destination and a matching route code',()=>{
  const values={rfid:42,targetRfid:43,heading:90,routeCode:5,status:1};
  const now=Date.now();
  const row={id:'AGV',name:'AGV',factory:'NM1'};
  const config=connectionInput({host:'127.0.0.1',enabled:true});
  const items=Object.entries(values).map(([signal,value])=>({tag:{id:signal,name:signal,signal,unit:''},
    interval:200,sample:{value,timestamp:now,quality:'GOOD'}}));
  let socketGeneration=1;
  const agent={row,config,items,active:true,client:{connected:true,diagnostics:()=>({connections:socketGeneration})},
    verifiedConnection:1,lastOK:now};
  const layout={nodes:[{id:'P1',rfid:42},{id:'P2',rfid:43},{id:'P99'}],
    edges:[{id:'route',plcCode:5,from:'P1',to:'P2'}]};
  const value=plcVehicle(agent,layout,now);
  assert.equal(value.node,'P1');
  assert.equal(value.targetNode,'P2');
  assert.equal(value.heading,90);
  assert.equal(value.confirmedRoute.id,'route');
  assert.equal(value.motion,undefined);
  items[0].sample={...items[0].sample,value:99,timestamp:now+40};
  const unknown=plcVehicle(agent,layout,now+40);
  assert.equal(unknown.positionUnknown,true);
  assert.equal(unknown.lastPosition.rfid,42);
  assert.equal(unknown.node,'P1');
  assert.equal(unknown.lastPosition.confirmedAt,now);
  socketGeneration++;
  const reconnecting=plcVehicle(agent,layout,now+80);
  assert.equal(reconnecting.online,false);
  assert.equal(reconnecting.positionQuality,'STALE');
});

test('PLC alarms use fresh values and configured thresholds, retaining state for stale samples',()=>{
  const now=10000;
  const inputs={rfid:89,soc:20,voltage:20,overload:true,emergencyStop:true,rs485Error:1,errorCode:30,heartbeat:7};
  const telemetry=Object.entries(inputs).map(([signal,value])=>({id:signal,signal,value,quality:'GOOD',timestamp:now}));
  const vehicle={online:true,positionUnknown:true,currentRfid:89,telemetry};
  const metrics={lastError:null,requests:2};
  const agent={client:{diagnostics:()=>metrics},lastOK:now,config:{heartbeatTimeout:1000},
    heartbeat:{value:7,at:now-2000},items:telemetry.map(item=>({tag:{...item,low:item.signal==='voltage'?22:null,high:null}}))};
  const alarms=()=>Object.fromEntries(alarmConditions(agent,vehicle,now).map(([code,value])=>[code,value]));
  for(const code of ['RFID_UNKNOWN','BATTERY_LOW','BATTERY_VOLTAGE','MOTOR_OVERLOAD','EMERGENCY_STOP',
    'RS485_ERROR','PLC_ERROR_CODE','HEARTBEAT_TIMEOUT']) assert.equal(alarms()[code],true,code);
  telemetry.find(item=>item.signal==='emergencyStop').quality='STALE';
  assert.equal(alarms().EMERGENCY_STOP,null);
  vehicle.online=false;metrics.lastError='READ_TIMEOUT';
  assert.equal(alarms().PLC_OFFLINE,true);
  assert.equal(alarms().PLC_TIMEOUT,true);
});
test('SLMP 3E request validates routing, device codes and point limits',()=>{
  assert.equal(buildRead(read('D',100,2)).toString('hex'),'500000ffff03000c00100001040000640000a80200');
  assert.equal(buildRead(read('R',2,1))[18],0xaf);
  assert.equal(parseDevice('X20').address,16);
  assert.equal(parseDevice('B1A').address,26);
  assert.throws(()=>parseDevice('X9'));
  assert.throws(()=>buildRead(read('M',0,3585,'bit')));
  assert.throws(()=>buildRead(read('D',0,961)));
  assert.throws(()=>buildRead(read('D',0,1,'bit')));
  assert.throws(()=>buildRead(read('UNKNOWN',0,1)));
});

test('SLMP persistent TCP reads fragmented words and packed bits',async t=>{
  const mock=await mockPlc({respond:()=>({fragment:3})});
  const client=new SlmpClient({host:'127.0.0.1',port:mock.port,routing:{network:2,pc:3,moduleIo:1023,station:4}});
  t.after(async()=>{client.close();await mock.close();});
  mock.setWord('D',100,0x1234);mock.setWord('D',101,0xabcd);
  mock.setWord('R',2,42);mock.setBit('M',20,1);mock.setBit('M',22,1);
  const pending=client.read(read('D',100,2));
  await assert.rejects(client.read(read('D',100,2)),{code:'BUSY'});
  assert.deepEqual(await pending,[0x1234,0xabcd]);
  assert.deepEqual(await client.read(read('M',20,3,'bit')),[1,0,1]);
  assert.deepEqual(await client.read(read('R',2,1)),[42]);
  assert.equal(mock.connections,1);
  assert.ok(mock.frames.every(frame=>frame.command===0x0401));
});

test('SLMP end code, unsolicited frames, timeout and reconnect keep request boundaries',async t=>{
  const mock=await mockPlc({respond:frame=>frame.address===1?{endCode:0xc051}:
    frame.address===2?{latency:150}:frame.address===3?{duplicate:true}:{}});
  const client=new SlmpClient({host:'127.0.0.1',port:mock.port,readTimeout:80});
  t.after(async()=>{client.close();await mock.close();});
  await assert.rejects(client.read(read('D',1,1)),{code:'END_CODE',endCode:0xc051});
  assert.equal(client.connected,true);
  await assert.rejects(client.read(read('D',2,1)),{code:'READ_TIMEOUT'});
  assert.equal(client.open,false);
  mock.setWord('D',3,77);
  assert.deepEqual(await client.read(read('D',3,1)),[77]);
  assert.equal(client.open,false);
  await delay(105);
  assert.deepEqual(await client.read(read('D',0,1)),[0]);
  const metrics=client.diagnostics();
  assert.equal(mock.connections,3);
  assert.equal(metrics.timeouts,1);
  assert.equal(metrics.reconnects,2);
});
