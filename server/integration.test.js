import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {get as httpGet} from 'node:http';
import {networkInterfaces} from 'node:os';
import {privateEndpoint} from './plc/memory.js';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import {WebSocket} from 'ws';
import {makeDrawing} from '../web/cad/model.js';
import {environment} from '../scripts/env.js';
import {samplePdf} from './drawing-fixtures.js';
import {mockPlc} from './plc/mock.js';
import {freshReference} from '../web/cad/reference.js';

const enabled = environment('test').RUN_INTEGRATION === '1';
const password = 'test-only-password-2026';

async function until(action, timeout = 10000) {
  const expires = Date.now() + timeout;
  do {
    const result = await action();
    if (result) return result;
    await delay(100);
  } while (Date.now() < expires);
  assert.fail('Condition did not become true in time.');
}

test('Native PostgreSQL, scoped HTTP/WS, CAD and FX5U route transfers', {skip:!enabled,timeout:90000},async t => {
  const schema = 'agvtest_' + randomBytes(8).toString('hex');
  const {DATABASE_URL} = environment('test', ['DATABASE_URL']);
  const primary = new pg.Pool({connectionString:DATABASE_URL});
  await primary.query('CREATE SCHEMA ' + schema);
  const url = new URL(DATABASE_URL);
  url.searchParams.set('options','-csearch_path=' + schema);
  const db = new pg.Pool({connectionString:url.href});
  let child;
  const sockets = new Set();
  const frames = [];
  const memory=new Map(),bits=new Map(),dataWrites=[];
  let dropAction=false,changeDuringRfid=false,corruptReadback=false;
  const firstPlcSockets=new Set();
  let battery = 85;
  let drop=false;
  const fake = createServer(socket => {
    firstPlcSockets.add(socket);
    socket.once('close',()=>firstPlcSockets.delete(socket));
    socket.on('error',()=>{});
    socket.on('data',bytes => {
      const command = bytes.readUInt16LE(11);
      frames.push(command);
      if(drop) return;
      const address = bytes.readUIntLE(15,3);
      const count = bytes.readUInt16LE(19),bit=bytes.readUInt16LE(13)===1;
      if(command===0x1401) {
        if(bit) {
          for(let i=0;i<count;i++) bits.set(address+i,i%2?bytes[21+(i>>1)]&15:bytes[21+(i>>1)]>>4);
        } else {
          if(dropAction&&address===1052) {dropAction=false;socket.destroy();return;}
          dataWrites.push({address,count});
          for(let i=0;i<count;i++) memory.set(address+i,bytes.readUInt16LE(21+i*2));
          if(corruptReadback&&address===1052) {corruptReadback=false;memory.set(1052,65535);}
          if(changeDuringRfid&&address===1002) {changeDuringRfid=false;memory.set(20,2);bits.set(50,0);}
        }
        const ack=Buffer.alloc(11);ack.writeUInt16LE(0xd0);bytes.copy(ack,2,2,7);ack.writeUInt16LE(2,7);
        socket.write(ack);return;
      }
      const payload=bit?Math.ceil(count/2):count*2;
      const response = Buffer.alloc(11 + payload);
      response.writeUInt16LE(0xd0,0);
      bytes.copy(response,2,2,7);
      response.writeUInt16LE(2+payload,7);
      const words = {9000:battery,9001:2,9002:1};
      for(let i=0;i<count;i++) {
        if(bit) response[11+(i>>1)]|=(bits.get(address+i)??0)<<(i%2?0:4);
        else response.writeUInt16LE(memory.get(address+i)??words[address+i]??0,11+i*2);
      }
      socket.write(response);
    });
  });
  const secondPlc=await mockPlc({allowWrites:true});
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child,'exit');
      child.kill();
      await exited;
    }
    await new Promise(resolve => fake.close(resolve));
    await secondPlc.close();
    await db.end();
    await primary.query('DROP SCHEMA ' + schema + ' CASCADE');
    await primary.end();
  });
  fake.listen(0,'127.0.0.1');
  await once(fake,'listening');

  await db.query(`
    CREATE TABLE users(username text PRIMARY KEY,hash text NOT NULL,role text NOT NULL,factories text[] NOT NULL);
    CREATE TABLE layouts(factory text PRIMARY KEY,body jsonb NOT NULL);
    CREATE TABLE tasks(id bigserial PRIMARY KEY,factory text NOT NULL,target text NOT NULL,status text DEFAULT 'queued',
      assignment jsonb,created timestamptz DEFAULT now());
  `);
  const layout = {nodes:[{id:'P1',x:100,y:100},{id:'P2',x:400,y:100},{id:'P3',x:400,y:300},{id:'P4',x:550,y:300,type:'charger'}],
    edges:[{from:'P1',to:'P2'},{from:'P2',to:'P3'},{from:'P3',to:'P4',control:{x:475,y:360}}]};
  const hash = await bcrypt.hash(password,6);
  await db.query("INSERT INTO users VALUES('admin',$1,'admin',ARRAY['NM1']),('legacy',$1,'engineer',ARRAY['NM1'])",[hash]);
  await db.query("INSERT INTO layouts VALUES('NM1',$1)",[layout]);
  await db.query("INSERT INTO tasks(factory,target,status,assignment) VALUES('NM1','P2','simulated_done',$1)",[{vehicle:'NM1-AGV-1'}]);

  const childEnv={...process.env,DATABASE_URL:url.href,JWT_SECRET:randomBytes(48).toString('hex'),
    ADMIN_PASSWORD:'unused-bootstrap-password',HOST:'0.0.0.0',PORT:'0',LOG_LEVEL:'info',
    PLC_MODE:'read-only',PLC_DEVELOPMENT_MODE:'false',PLC_ALLOWED_ENDPOINTS:[fake.address().port,secondPlc.port].map(port=>'127.0.0.1:'+port).join(','),
    PLC_HISTORY_INTERVAL_MS:'1000'};
  let stderr='';
  async function boot() {
    child=spawn(process.execPath,['index.js'],{stdio:['ignore','pipe','pipe','ipc'],env:childEnv});
    let stdout='';
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    const port=await until(()=>{
      if(child.exitCode!==null) assert.fail(stderr||stdout);
      return /listening on port (\d+)/.exec(stdout)?.[1];
    });
    return 'http://127.0.0.1:'+port;
  }
  let root=await boot();
  const duplicate=spawn(process.execPath,['index.js'],{env:{...process.env,
    DATABASE_URL:url.href,JWT_SECRET:randomBytes(48).toString('hex'),ADMIN_PASSWORD:'unused-bootstrap-password',
    HOST:'127.0.0.1',PORT:'0',PLC_DEVELOPMENT_MODE:'false'},stdio:['ignore','pipe','pipe']});
  let duplicateOutput='';
  duplicate.stdout.on('data',chunk=>{duplicateOutput+=chunk;});
  duplicate.stderr.on('data',chunk=>{duplicateOutput+=chunk;});
  try {
    const [code]=await once(duplicate,'close');
    assert.equal(code,0,duplicateOutput);
    assert.ok(duplicateOutput.includes('PID '+child.pid+' · '+root),duplicateOutput);
    assert.match(duplicateOutput,/PostgreSQL PID \d+/);
  } finally {if(duplicate.exitCode===null) duplicate.kill();}
  async function api(path, status, token, method = 'GET', body, extra) {
    const res = await fetch(root+'/api'+path,{
      method,headers:{...(token && {Authorization:'Bearer '+token}),...(body !== undefined && {'Content-Type':'application/json'}),...extra},
      body:body === undefined ? undefined : JSON.stringify(body)
    });
    const raw = await res.text();
    assert.equal(res.status,status,path+' '+raw+' '+stderr);
    return res.headers.get('content-type')?.includes('application/json') ? JSON.parse(raw) : raw;
  }
  const login = async username => (await api('/login',200,null,'POST',{username,password})).token;
  const admin = await login('admin');
  const engineer = await login('legacy');
  const spoofedHost=await new Promise((resolve,reject)=>{
    httpGet(root,{headers:{Host:'untrusted.example'}},res=>{
      res.resume();resolve(res.statusCode);
    }).on('error',reject);
  });
  assert.equal(spoofedHost,403);
  const lanAddress=Object.values(networkInterfaces()).flat().find(item=>!item.internal&&privateEndpoint(item.address,1))?.address;
  const lanRoot=lanAddress?root.replace('127.0.0.1',lanAddress):null;
  if(lanRoot) {
    const res=await fetch(lanRoot+'/api/me',{headers:{Authorization:'Bearer '+admin}});
    assert.equal(res.status,200);
    assert.equal((await res.json()).username,'admin');
  }
  const saved = await api('/f/NM1/state',200,admin);
  assert.deepEqual(saved.layout,layout);
  assert.equal(saved.tasks,undefined);
  assert.equal((await db.query("SELECT assignment FROM tasks WHERE factory='NM1'")).rows[0].assignment.vehicle,'NM1-AGV-1');
  assert.deepEqual((await api('/me',200,engineer)).access.NM1,['engineer','operator']);
  assert.equal((await api('/factories',200,admin)).length,5);
  await api('/factories',201,admin,'POST',{code:'QA41',name:'Route tests'});
  const qa='/f/QA41';
  const catalog=await api(qa+'/programming',200,admin);
  assert.equal(catalog.routes.length,78);
  assert.equal(catalog.mappings.back.selectorDevice,null);
  assert.equal(catalog.mappings.route.selectorDevice,'D20');
  const route41=catalog.routes.find(item=>item.group==='route'&&item.number===1);
  await api(qa+'/rfids',403,engineer);
  await api(qa+'/layout',204,admin,'PUT',{nodes:[
    {id:'A41',x:100,y:100,rfid:3100567801},{id:'M41',x:200,y:100},{id:'B41',x:300,y:100,rfid:4294967295}
  ],edges:[{from:'A41',to:'M41',oneWay:true},{from:'M41',to:'B41',oneWay:true}]});
  const card41={cardNumber:6,name:'Thẻ 0',uid:0,x:120,y:115};
  const cardCreated=await api(qa+'/rfids',200,admin,'POST',card41);
  assert.equal(cardCreated.uid,0);
  await api(qa+'/rfids',409,admin,'POST',{...card41,cardNumber:7});
  await api(qa+'/rfids/'+cardCreated.id+'/cad-draft',200,admin,'POST');
  assert.ok((await api(qa+'/cad',200,admin)).layout.nodes.some(node=>node.rfid===0));
  const [tagA,tagB]= (await api(qa+'/rfids',200,admin)).filter(card=>card.nodeId);
  assert.equal(tagB.uid,4294967295);
  const path41=qa+'/programming/route/'+route41.id;
  await api(qa+'/programming/mapping/route',200,admin,'PUT',{
    wordOrder:'low-high',actionType:'UINT16',unused:'value',unusedRfid:0,unusedAction:0,termination:'Fixture kết thúc demo',activeGroupValue:7});
  const draft41=await api(path41,200,admin,'PUT',{...route41,layoutVersion:1,steps:[
    {rfidId:tagA.id,action:1},{rfidId:tagB.id,action:5},{rfidId:tagB.id,action:13}
  ]});
  assert.equal(draft41.validation.canPublish,true);
  await api(path41,400,admin,'PUT',{...draft41.route,steps:Array.from({length:25},()=>({rfidId:tagA.id,action:1}))});
  await api(path41,409,admin,'PUT',{...draft41.route,revision:0});
  assert.equal(draft41.route.status,'published');
  const program41=await api(path41+'?view=published',200,admin);
  assert.equal(program41.revision,draft41.route.revision);
  await api(path41+'/publish',404,admin,'POST',{revision:program41.revision});
  assert.equal(program41.steps[2].uid,4294967295);
  const preview41=await api(path41+'/preview',200,admin,'POST');
  assert.equal(preview41.rows.length,24);
  assert.equal(preview41.rows.at(-1).rfidAddress,'D1048–D1049');
  assert.equal(preview41.rows[1].hex,'0xFFFFFFFF');
  assert.equal(preview41.rows[0].status,'Unknown');
  assert.equal((await api(path41+'/mock-transfer',200,admin,'POST',{revision:program41.revision,scenario:'ok'})).committed,true);
  assert.equal((await api(path41+'/mock-transfer',200,admin,'POST',{revision:program41.revision,scenario:'mismatch'})).committed,false);
  assert.equal((await api(path41+'/mock-transfer',200,admin,'POST',{revision:program41.revision,scenario:'disconnect'})).committed,false);
  const broken=await api(path41,200,admin,'PUT',{...draft41.route,
    steps:draft41.route.steps.map((step,index)=>index===0?{...step,action:null}:step)});
  assert.equal(broken.route.status,'draft');
  assert.equal(broken.route.publishedVersion,program41.revision);
  assert.deepEqual(await api(path41+'?view=published',200,admin),program41);
  const restored41=await api(path41+'/restore/'+program41.revision,200,admin,'POST',{revision:broken.route.revision});
  assert.equal(restored41.status,'published');
  assert.equal(restored41.publishedVersion,restored41.revision);
  assert.equal((await api(path41+'?view=published',200,admin)).steps[0].action,1);
  assert.ok((await api(path41+'/versions',200,admin)).some(version=>version.state==='archived'));
  assert.ok((await api(qa+'/programming/audit',200,admin)).some(event=>event.event==='MOCK_TRANSFER'));
  const original=samplePdf();
  const {rows:[file]}=await db.query('INSERT INTO drawing_files(factory,body) VALUES($1,$2) RETURNING id',['QA41',original]);
  const {rows:[legacyDrawing]}=await db.query(
    "INSERT INTO drawings(factory,version,kind,name,original_name,file_id,meta,status,uploader,layout_revision) "+
    "VALUES($1,1,'pdf','Legacy plan','plan.pdf',$2,$3,'published','admin',1) RETURNING id",
    ['QA41',file.id,{...freshReference(),page:2}]);
  const media=await fetch(root+'/api'+qa+'/drawings/'+legacyDrawing.id+'/file',{headers:{Authorization:'Bearer '+admin}});
  assert.deepEqual(Buffer.from(await media.arrayBuffer()),original);
  assert.equal((await api(qa+'/state',200,admin)).drawing.meta.page,2);
  await api('/f/NM1/drawings/'+legacyDrawing.id+'/file',404,admin);
  await api(qa+'/drawings',404,admin,'POST',{});
  await api(qa+'/drawings/'+legacyDrawing.id+'/restore',404,admin,'POST');
  assert.equal((await api(qa+'/rfids',200,admin)).length,3);
  assert.equal((await api(path41,200,admin)).steps.length,3);
  await api(path41+'/write',403,engineer,'POST');
  await api(path41+'/write',400,admin,'POST');
  await api(qa+'/activity/maintenance',204,admin,'POST',{title:'Fixture kiểm tra',dueDate:'2026-01-01'});
  assert.equal((await api(qa+'/activity/kpi',200,admin)).due,1);
  const [maintenance]=await api(qa+'/activity/maintenance',200,admin);
  await api(qa+'/activity/maintenance/'+maintenance.id+'/complete',204,admin,'POST');
  assert.equal((await api(qa+'/activity/kpi',200,admin)).due,0);
  await api('/f/NM1/state',401,null);
  await api('/factories',201,admin,'POST',{code:'NM10',name:'Test factory'});
  await api('/users',201,admin,'POST',{username:'mixed',password,access:{NM1:['viewer'],NM3:['operator'],NM10:['engineer']}});
  await api('/users',201,admin,'POST',{username:'local-admin',password,access:{NM1:['admin']}});
  const mixed = await login('mixed');
  const localAdmin = await login('local-admin');
  await api('/f/NM1/layout',403,mixed,'PUT',layout);
  await api('/f/NM1/tasks',404,mixed,'POST',{target:'P2'});
  await api('/f/NM3/layout',403,mixed,'PUT',layout);
  await api('/f/NM9/state',403,mixed);
  await api('/f/NM10/layout',204,mixed,'PUT',layout,{'If-Match':'"0"'});
  await api('/f/NM10/layout',409,mixed,'PUT',layout,{'If-Match':'"0"'});
  await api('/f/NM10/tasks',404,mixed,'POST',{target:'P2'});
  await api('/factories',403,localAdmin,'POST',{code:'NO',name:'Denied'});
  await api('/f/NM1/users/mixed',403,localAdmin,'PUT',{roles:['admin']});
  await api('/f/NM1/users/local-admin',403,localAdmin,'PUT',{roles:['viewer']});
  await api('/f/NM3/users',403,localAdmin);
  await api('/f/NM1/vehicles',403,mixed);

  await api('/users',201,admin,'POST',{username:'cad-viewer',password,access:{NM10:['viewer'],NM3:['operator']}});
  const viewer=await login('cad-viewer');
  const initialCad=await api('/f/NM10/cad',200,mixed);
  assert.equal(initialCad.publishedRevision,1);
  assert.equal((await api('/f/NM1/cad',200,admin)).publishedRevision,0);
  const layoutCad=makeDrawing(initialCad.layout);
  layoutCad.cad.entities.push({id:'CAD-one',type:'line',layer:'WALL',points:[{x:25,y:15},{x:30,y:19}]});
  const cadDraft={layout:layoutCad,baseRevision:initialCad.publishedRevision};
  const cadHeader={'If-Match':'"d0"'};
  await api('/f/NM10/cad/draft',403,viewer,'PUT',cadDraft,cadHeader);
  await api('/f/NM3/cad/draft',403,viewer,'PUT',cadDraft,cadHeader);
  await api('/f/NM1/cad/draft',400,localAdmin,'PUT',cadDraft,{'If-Match':'invalid'});
  await api('/f/NM9/cad',403,mixed);
  const draftWrite=token=>fetch(root+'/api/f/NM10/cad/draft',{method:'PUT',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',...cadHeader},body:JSON.stringify(cadDraft)});
  const writes=await Promise.all([draftWrite(mixed),draftWrite(admin)]);
  assert.deepEqual(writes.map(result=>result.status).sort(),[200,409]);
  await Promise.all(writes.map(result=>result.text()));
  const draft=await api('/f/NM10/cad',200,mixed);
  assert.equal(draft.state,'draft');
  assert.equal(draft.layout.cad.entities[0].id,'CAD-one');
  assert.equal((await api('/f/NM10/cad',200,viewer)).layout.cad,undefined);
  await api('/f/NM10/cad/versions',403,viewer);
  await api('/f/NM10/cad/publish',403,viewer,'POST',{baseRevision:1},{'If-Match':'"d1"'});
  const released=await api('/f/NM10/cad/publish',200,mixed,'POST',{baseRevision:1},{'If-Match':'"d1"'});
  assert.equal(released.publishedRevision,2);
  assert.equal((await api('/f/NM10/cad',200,viewer)).layout.cad.entities[0].id,'CAD-one');
  assert.equal((await api('/f/NM10/state',200,viewer)).layout.cad.entities[0].id,'CAD-one');
  const versions=await api('/f/NM10/cad/versions',200,mixed);
  assert.deepEqual(versions.map(item=>item.state),['published','archived','archived']);
  await api('/f/NM10/layout',409,mixed,'PUT',layout);
  await api('/f/NM10/cad/versions/999/restore',404,mixed,'POST',{baseRevision:2},{'If-Match':'"d2"'});
  const restored=await api('/f/NM10/cad/versions/1/restore',200,mixed,'POST',{baseRevision:2},{'If-Match':'"d2"'});
  assert.equal(restored.state,'draft');
  assert.equal(restored.layout.cad.entities.length,0);
  assert.equal((await api('/f/NM10/cad',200,viewer)).layout.cad.entities.length,1);
  await api('/f/NM10/cad/publish',409,mixed,'POST',{baseRevision:2},{'If-Match':'"d2"'});
  await api('/f/NM10/cad/publish',200,mixed,'POST',{baseRevision:2},{'If-Match':'"d3"'});
  assert.equal((await api('/f/NM10/cad',200,viewer)).layout.cad.entities.length,0);

  async function ws(token,factory,endpoint=root) {
    const socket = new WebSocket(endpoint.replace('http','ws')+'/ws');
    sockets.add(socket);
    const messages = [];
    socket.on('message',message => {messages.push(JSON.parse(message));});
    const closed = once(socket,'close');
    await once(socket,'open');
    socket.send(JSON.stringify({token,factory}));
    return {messages,closed};
  }
  const denied = await ws(mixed,'NM9');
  assert.equal((await denied.closed)[0],1008);
  assert.equal(denied.messages.length,0);
  const spoofed = new WebSocket(root.replace('http','ws')+'/ws',{headers:{Host:'untrusted.example'}});
  await assert.rejects(once(spoofed,'open'),/Unexpected server response: 401/);
  const scoped = await ws(mixed,'NM1',lanRoot??root);
  const allAllowed = await ws(mixed);
  const data = await until(() => scoped.messages.find(frame => frame.length));
  assert.ok(data.every(vehicle => vehicle.factory === 'NM1' && !vehicle.plc));
  assert.ok((await until(() => allAllowed.messages.find(frame => frame.some(vehicle => vehicle.factory === 'NM3'))))
    .every(vehicle => ['NM1','NM3','NM10'].includes(vehicle.factory)));
  await api('/f/NM1/users/mixed',204,admin,'PUT',{roles:[]});
  assert.equal((await scoped.closed)[0],1008);
  await api('/f/NM1/state',403,mixed);

  await api('/f/NM1/tasks',404,engineer,'POST',{target:'P4'});
  assert.equal((await db.query("SELECT count(*)::int AS total FROM tasks WHERE factory='NM1'")).rows[0].total,1);

  const portPlc = fake.address().port;
  const plc = {host:'127.0.0.1',port:portPlc,battery:9000,rfid:9001,status:9002};
  await api('/f/NM10/vehicles',201,admin,'POST',{id:'FX5U-1',name:'FX5U test',node:'P2'});
  await api('/f/NM10/vehicles/FX5U-1/plc',204,admin,'PUT',plc);
  await api('/users',201,admin,'POST',{username:'plc-engineer',password,access:{NM10:['engineer','plc_config']}});
  const plcEngineer=await login('plc-engineer');
  await api('/f/NM10/plc/connections',403,mixed);
  await api('/f/NM1/plc/connections',403,plcEngineer);
  await api('/f/NM10/plc/connections/FX5U-1',403,plcEngineer,'PUT',{host:'127.0.0.1',port:portPlc===65535?65534:portPlc+1});
  await api('/f/NM10/plc/allowlist/FX5U-1',404,admin,'PUT',{});
  await api('/f/NM10/plc/connections/FX5U-1',403,plcEngineer,'PUT',
    {host:'127.0.0.1',port:portPlc,mode:'read-write',writeRegions:'D20'});
  await api('/f/NM10/plc/connections/FX5U-1',403,admin,'PUT',{host:'8.8.8.8',port:portPlc});
  assert.equal((await api('/f/NM10/plc/connections/FX5U-1/test?protocol=tcp',200,plcEngineer,'POST')).ok,true);
  await until(async()=>{
    const res=await fetch(root+'/api/f/NM10/plc/connections/FX5U-1/test',{method:'POST',headers:{Authorization:'Bearer '+plcEngineer}});
    if(res.status===429) return false;
    return res.ok&&(await res.json()).ok;
  });
  await api('/f/NM10/plc/connections/FX5U-1/write',404,plcEngineer,'POST',{address:'D9000',value:77});
  const tags=await api('/f/NM10/plc/tags/FX5U-1',200,plcEngineer);
  assert.deepEqual(tags.map(tag=>[tag.signal,tag.address]),[['rfid','D9001'],['routeSelector','D20'],['soc','D9000'],['status','D9002']]);
  await api('/f/NM10/plc/templates/fx5',204,plcEngineer,'PUT',{name:'FX5U',tags});
  await api('/f/NM10/vehicles',201,admin,'POST',{id:'FX5U-2',name:'FX5U backup'});
  await api('/f/NM10/plc/templates/fx5/apply',204,plcEngineer,'POST',{vehicles:['FX5U-1','FX5U-2']});
  assert.equal((await api('/f/NM10/plc/tags/FX5U-2',200,plcEngineer)).length,4);
  await api('/f/NM10/settings',204,admin,'PUT',{name:'Test factory',mode:'read-only',speed:75});
  const plcState = () => api('/f/NM10/state',200,admin);
  const polled = await until(async () => (await plcState()).vehicles.find(vehicle => vehicle.battery === 85&&vehicle.statusCode===1));
  assert.equal(polled.node,'P2');
  assert.equal(polled.status,'busy');
  const plcSocket=await ws(viewer,'NM10');
  const streamed=await until(()=>plcSocket.messages.flat().find(vehicle=>vehicle.id==='FX5U-1'&&vehicle.telemetry?.some(tag=>tag.quality==='GOOD')));
  assert.equal(streamed.factory,'NM10');
  assert.equal(streamed.host,undefined);
  assert.equal(streamed.telemetry.find(tag=>tag.signal==='rfid').value,2);
  const globalStatus=await api('/agv-status',200,admin);
  assert.deepEqual(globalStatus.states.map(({name,color})=>[name,color]),[
    ['Dừng','#94a3b8'],['Đang chạy','#22c55e'],['Đang dừng','#eab308'],['Dừng khẩn','#ef4444'],['Mất đường','#f97316'],
    ['Vật cản','#f97316'],['Pin yếu','#eab308'],['Đang về','#06b6d4'],['Đang sạc','#3b82f6'],['Nhả hàng','#a855f7']
  ]);
  const plcStatus='/f/NM10/agv-status',vehicleStatus=plcStatus+'/vehicle/FX5U-1';
  const observeStatus=async code=>until(async()=>(await plcState()).vehicles.find(row=>row.id==='FX5U-1'&&row.statusCode===code));
  for(const state of globalStatus.states) {
    memory.set(9002,state.code);
    const observed=await observeStatus(state.code);
    assert.deepEqual(observed.statusDefinition,state);
  }
  await api(plcStatus,403,plcEngineer,'PUT',{revision:null,states:[]});
  const extra={...globalStatus.states[0],code:25,name:'Chờ lệnh',icon:'settings'};
  await api(plcStatus,400,admin,'PUT',{revision:null,states:[extra,extra]});
  const factoryStatus=await api(plcStatus,200,admin,'PUT',{revision:null,states:[...globalStatus.states,extra]});
  assert.equal(factoryStatus.states.length,11);
  assert.equal((await api(vehicleStatus,200,admin)).source,'factory');
  memory.set(9002,25);
  assert.equal((await observeStatus(25)).statusDefinition.name,'Chờ lệnh');
  const prior=await api(vehicleStatus,200,admin);
  const special={...extra,code:900,name:'Đã đổi',color:'#123456',icon:'alert',enabled:false};
  let localStatus=await api(vehicleStatus,200,admin,'PUT',{revision:prior.revision,states:[...globalStatus.states,special]});
  memory.set(9002,900);
  const unknown=await observeStatus(900);
  assert.equal(unknown.status,'unknown');
  assert.equal(unknown.statusDefinition,null);
  localStatus=await api(vehicleStatus,200,admin,'PUT',{revision:localStatus.revision,states:[...globalStatus.states,{...special,enabled:true}]});
  assert.equal((await observeStatus(900)).statusDefinition.name,'Đã đổi');
  const realtime=await until(()=>plcSocket.messages.flat().find(row=>row.id==='FX5U-1'&&row.statusDefinition?.name==='Đã đổi'));
  assert.equal(realtime.statusDefinition.color,'#123456');
  assert.equal(realtime.statusDefinition.icon,'alert');
  localStatus=await api(vehicleStatus,200,admin,'PUT',{revision:localStatus.revision,states:globalStatus.states});
  assert.equal((await observeStatus(900)).statusDefinition,null);
  const historyStatuses=await api(plcStatus+'/history?vehicle=FX5U-1',200,admin);
  assert.ok(historyStatuses.some(row=>row.code===900&&row.definition===null));
  localStatus=await api(vehicleStatus,200,admin,'PUT',{revision:localStatus.revision,operation:'restore'});
  assert.deepEqual(localStatus.states,globalStatus.states);
  await api('/agv-status',200,admin,'PUT',{revision:globalStatus.revision,operation:'restore',all:true});
  assert.equal((await api(vehicleStatus,200,admin)).source,'global');
  await api(vehicleStatus,200,admin,'PUT',{revision:null,states:[...globalStatus.states,{...special,enabled:true}]});
  memory.set(9002,1);
  await api('/f/NM10/plc/diagnostics',403,viewer);
  const diagnostics=await api('/f/NM10/plc/diagnostics',200,plcEngineer);
  assert.ok(diagnostics.vehicles.find(row=>row.id==='FX5U-1'&&row.requests>0&&row.port===portPlc));
  assert.equal(diagnostics.vehicles.find(row=>row.id==='FX5U-1').lastEndCode,0);
  const history=await until(async()=>{
    const data=await api('/f/NM10/plc/history/FX5U-1?tag=soc&hours=1',200,viewer);
    return data.points.length&&data.points;
  });
  assert.equal(history[0].value,85);
  assert.ok(frames.length && frames.every(command => command === 0x0401));
  await api('/f/NM10/tasks',404,admin,'POST',{target:'P2'});
  battery = 101;
  const alarms = () => api('/f/NM10/plc/alarms',200,admin);
  const alarm = await until(async () => (await alarms()).find(item => item.code === 'PLC_DATA'));
  await api('/f/NM10/plc/alarms/'+alarm.id+'/ack',403,viewer,'POST');
  await api('/f/NM10/plc/alarms/'+alarm.id+'/ack',204,admin,'POST');
  await delay(650);
  assert.equal((await alarms()).filter(item=>item.code==='PLC_DATA').length,1);
  battery = 85;
  await until(async () => (await alarms()).find(item => item.id === alarm.id && item.ended_at && item.acknowledged_by === 'admin'));
  drop=true;
  const timeout=await until(async()=>(await alarms()).find(item=>item.code==='PLC_TIMEOUT'&&!item.ended_at));
  assert.ok((await alarms()).some(item=>item.code==='PLC_OFFLINE'&&!item.ended_at));
  await until(async()=>(await api('/f/NM10/plc/diagnostics',200,plcEngineer)).events.some(item=>item.code==='READ_TIMEOUT'));
  drop=false;
  await until(async()=>(await alarms()).find(item=>item.id===timeout.id&&item.ended_at));
  await api(qa+'/vehicles',201,admin,'POST',{id:'SIM-CONTROL',name:'Simulation control'});
  await api(qa+'/vehicles',201,admin,'POST',{id:'FX5U-HIGH',name:'Mock UINT32'});
  await api(qa+'/plc/connections/FX5U-HIGH',204,admin,'PUT',{host:'127.0.0.1',port:portPlc,enabled:true});
  const defaults=await api(qa+'/plc/tags/FX5U-HIGH',200,admin);
  assert.deepEqual(defaults.map(tag=>[tag.name,tag.address,tag.type]),[
    ['Current_RFID','D100','UINT32'],['Route_ID','D20','UINT16'],['Battery','D34','UINT16'],['AGV_Status','D38','UINT16']
  ]);
  const otherDefaults=await api(qa+'/plc/tags/SIM-CONTROL',200,admin);
  const alternate=otherDefaults.find(tag=>tag.signal==='routeSelector');
  await api(qa+'/plc/tags/SIM-CONTROL/routeSelector',204,admin,'PUT',{...alternate,address:'D22'});
  assert.equal((await api(qa+'/plc/tags/SIM-CONTROL',200,admin)).find(tag=>tag.signal==='routeSelector').address,'D22');
  for(const [signal,address,type] of [
    ['activeGroup','D120','UINT16'],
    ['activeRoute','D121','UINT16'],['activeStep','D122','UINT16'],['activeAction','D123','UINT16']
  ]) await api(qa+'/plc/tags/FX5U-HIGH/'+signal,204,admin,'PUT',{name:signal,address,type,signal});
  for(const [address,value] of [[20,1],[100,65535],[101,65535],[120,7],[121,1],[122,3],[123,13]]) memory.set(address,value);
  for(const {cells} of preview41.rows) for(const cell of cells) memory.set(cell.address,cell.value);
  const observed=await until(async()=>(await api(qa+'/state',200,admin)).vehicles.find(vehicle=>vehicle.activeRoute?.step===3));
  assert.equal(observed.currentRfid,4294967295);
  assert.equal(observed.selectedRoute,1);
  assert.equal(observed.activeRoute.activeAction,13);
  assert.equal(observed.connectionQuality,'online');
  const mixedFleet=await until(async()=>{
    const state=await api(qa+'/state',200,admin);
    return state.vehicles.some(vehicle=>vehicle.id==='SIM-CONTROL'&&vehicle.source==='simulation')&&state;
  });
  assert.equal(mixedFleet.mode,'simulation');
  assert.ok(mixedFleet.vehicles.some(vehicle=>vehicle.source==='simulation'));
  await api(qa+'/tasks',404,admin,'POST',{target:'B41',vehicle:'FX5U-HIGH'});
  const readback=await until(async()=>{
    const res=await fetch(root+'/api'+path41+'/preview',{method:'POST',headers:{
      Authorization:'Bearer '+admin,'Content-Type':'application/json'},body:JSON.stringify({vehicle:'FX5U-HIGH'})});
    if(res.status===429) return false;
    assert.equal(res.status,200,await res.clone().text());
    return res.json();
  });
  assert.equal(readback.rows[2].plcRfid,4294967295);
  assert.equal(readback.rows[2].status,'Match');
  drop=true;
  const interrupted=await until(async()=>(await api(qa+'/state',200,admin)).vehicles
    .find(vehicle=>vehicle.id==='FX5U-HIGH'&&vehicle.connectionQuality==='offline'&&vehicle.lastRfid));
  assert.equal(interrupted.source,'plc');
  assert.equal(interrupted.lastRfid.uid,4294967295);
  drop=false;
  const recovered=await until(async()=>(await api(qa+'/plc/diagnostics',200,admin)).vehicles
    .find(vehicle=>vehicle.id==='FX5U-HIGH'&&vehicle.quality==='online'&&vehicle.reconnects>0));
  assert.ok(recovered.successfulReads>0 && recovered.failedReads>0 && recovered.timeouts>0);
  await api(qa+'/plc/connections/FX5U-HIGH/disconnect',204,admin,'POST');
  const disconnected=(await api(qa+'/state',200,admin)).vehicles.find(row=>row.id==='FX5U-HIGH');
  assert.equal(disconnected?.online,false);
  assert.equal(disconnected?.source,'plc');
  const draftOnly=catalog.routes.find(item=>item.group==='route'&&item.number===2);
  const pending=await api(qa+'/programming/route/'+draftOnly.id,200,admin,'PUT',{...draftOnly,layoutVersion:1,
    steps:[{rfidId:tagA.id,action:null}]});
  assert.equal(pending.route.steps[0].action,null);
  assert.equal(pending.validation.canPublish,false);
  assert.ok(frames.every(command=>command===0x0401));
  await api('/f/NM10/plc/connections/FX5U-1/disconnect',204,admin,'POST');
  await api(qa+'/plc/connections/FX5U-HIGH',204,admin,'PUT',
    {host:'127.0.0.1',port:portPlc,mode:'read-write',enabled:true,writeRegions:'D1002-D1049,D1052-D1099'});
  const reqPlc=async(path,body)=>until(async()=>{
    const res=await fetch(root+'/api'+path,{method:'POST',headers:{Authorization:'Bearer '+admin,
      'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(res.status===429) return false;
    assert.equal(res.status,200,await res.clone().text());
    return res.json();
  });
  const target='FX5U-HIGH';
  const plan=await api(path41+'/preview',200,admin,'POST',{});
  const written=await reqPlc(path41+'/write',{vehicle:target,confirm:true,previewKey:plan.writePlan.key,revision:plan.writePlan.revision});
  assert.equal(written.status,'verified');
  assert.equal(memory.get(20),1);
  const fresh=await reqPlc(path41+'/preview',{vehicle:target});
  assert.equal(fresh.rows[2].plcRfid,4294967295);
  assert.equal(fresh.rows[2].status,'Match');
  const imported=await reqPlc(path41+'/import-plc',{vehicle:target,confirm:true,readKey:fresh.readKey,revision:fresh.revision,count:3});
  assert.equal(imported.steps[2].uid,4294967295);
  assert.equal(imported.status,'draft');
  assert.equal((await api(qa+'/plc/memory-history',200,admin))[0].details.status,'verified');

  const mapping=await api(qa+'/programming/mapping/route',200,admin,'PUT',
    {wordOrder:'low-high',actionType:'UINT32',unused:'value',unusedRfid:0,unusedAction:0,termination:'Dừng tại cặp 0/0'});
  const {rows:[base]}=await db.query("SELECT snapshot FROM route_versions WHERE factory_id='QA41' AND route_id=$1 AND state='published'",[route41.id]);
  const {rows:[{revision:layoutRevision}]}=await db.query("SELECT revision FROM layouts WHERE factory='QA41'");
  const routeVersions=new Map();
  for(const number of [2,10,60]) {
    const route=catalog.routes.find(row=>row.group==='route'&&row.number===number);
    const current=await api(qa+'/programming/route/'+route.id,200,admin);
    const {route:saved}=await api(qa+'/programming/route/'+route.id,200,admin,'PUT',{...current,layoutVersion:layoutRevision,
      steps:base.snapshot.steps.map((step,index)=>index===0?{...step,action:number===60?14:number}:step)});
    assert.equal(saved.status,'published');
    routeVersions.set(number,saved.publishedVersion);
  }
  const autoSettings={host:'127.0.0.1',port:portPlc,mode:'read-write',enabled:true,pollInterval:100,
    writeRegions:'D200,D1002-D1049,D1052-D1099,M51-M53',
    autoRoute:{request:'M50',busy:'M51',done:'M52',error:'M53'}};
  await api(qa+'/plc/connections/'+target,400,admin,'PUT',{...autoSettings,writeRegions:'D1002-D1099'});
  const transfer=async()=> (await api(qa+'/state',200,admin)).vehicles.find(item=>item.id===target)?.routeTransfer;
  memory.set(20,1);bits.set(50,1);
  await api(qa+'/plc/connections/'+target,204,admin,'PUT',{...autoSettings,mode:'read-only'});
  await until(async()=>{
    const row=await transfer();return row?.phase==='read-only'&&row.selector===1&&row.route==='Route 01';
  });
  const writesBeforeCommissioning=dataWrites.length;
  await api(qa+'/plc/connections/'+target,204,admin,'PUT',{...autoSettings,autoRoute:null});
  await until(async()=>(await transfer())?.code==='ROUTE_OUTDATED');
  let candidate=await api(path41,200,admin);
  const invalid=await api(path41,200,admin,'PUT',{...candidate,layoutVersion:layoutRevision,
    steps:base.snapshot.steps.map((step,index)=>index===0?{...step,action:null}:step)});
  assert.equal(invalid.route.publishedVersion,base.snapshot.publishedVersion);
  await api(qa+'/plc/connections/'+target,204,admin,'PUT',autoSettings);
  await until(async()=>(await transfer())?.code==='ROUTE_OUTDATED');
  assert.equal(dataWrites.length,writesBeforeCommissioning);
  const fixed=await api(path41,200,admin,'PUT',{...invalid.route,steps:base.snapshot.steps});
  await until(async()=>{
    const row=await transfer();return row?.phase==='success'&&row.version===fixed.route.publishedVersion&&row.selector===1;
  });
  assert.equal(memory.get(1052),1);
  candidate=await api(path41,200,admin);
  const altered=await api(path41,200,admin,'PUT',{...candidate,
    steps:candidate.steps.map((step,index)=>index===0?{...step,action:null}:step)});
  assert.equal(altered.route.publishedVersion,fixed.route.publishedVersion);
  await until(async()=>(await transfer())?.phase==='matched');
  const rearmed=await api(path41,200,admin,'PUT',{...altered.route,
    steps:candidate.steps.map((step,index)=>index===0?{...step,action:4}:step)});
  await until(async()=>(await transfer())?.phase==='waiting-request');
  assert.equal(memory.get(1052),1);
  bits.set(51,0);bits.set(52,0);bits.set(53,0);
  await until(async()=>{
    const row=await transfer();return row?.phase==='success'&&row.version===rearmed.route.publishedVersion&&row.selector===1;
  });
  assert.equal(memory.get(1052),4);
  await api('/f/NM10/plc/connections/FX5U-1',409,admin,'PUT',autoSettings);
  await api(qa+'/plc/memory/'+target+'/write',409,admin,'POST',{address:'D1052',type:'UINT16',value:5,confirm:true});
  const unrelated=await reqPlc(qa+'/plc/memory/'+target+'/write',{address:'D200',type:'UINT16',value:5,confirm:true});
  assert.equal(unrelated.status,'verified');
  async function requestRoute(number,phase='success') {
    const previous=(await transfer())?.startedAt;
    bits.set(51,0);bits.set(52,0);bits.set(53,0);
    bits.set(50,1);memory.set(20,number);
    return until(async()=>{
      const result=await transfer();
      return result?.d20===number&&result.phase===phase&&result.startedAt!==previous&&result;
    });
  }
  for(const number of [2,10,60]) {
    const result=await requestRoute(number);
    assert.equal(result.version,routeVersions.get(number));
    assert.equal(result.steps,base.snapshot.steps.length);
    assert.equal(result.endCode,0);
    assert.equal(memory.get(1052),number===60?14:number);
    assert.equal(memory.get(1049),0);
    assert.equal(bits.get(52),1);
    assert.equal(bits.get(51),0);
  }
  const held=dataWrites.length;
  await delay(550);
  assert.equal(dataWrites.length,held);
  bits.set(50,0);memory.set(20,0);
  await until(async()=>(await transfer())?.phase==='waiting');
  assert.equal((await requestRoute(60)).skippedPayload,true);
  assert.equal(dataWrites.length,held);
  const beforeMissing=dataWrites.length;
  assert.equal((await requestRoute(3,'invalid')).code,'NO_VALID_ROUTE');
  assert.equal(dataWrites.length,beforeMissing);
  changeDuringRfid=true;
  assert.equal((await requestRoute(1,'failed')).code,'REQUEST_CHANGED');
  assert.equal(bits.get(52),0);
  dropAction=true;
  assert.ok(['DISCONNECTED','TRANSPORT'].includes((await requestRoute(10,'failed')).code));
  assert.equal(bits.get(52),0);
  const interruptedWrites=dataWrites.length;
  await delay(800);
  assert.equal(dataWrites.length,interruptedWrites);
  corruptReadback=true;
  assert.equal((await requestRoute(2,'failed')).code,'READBACK_MISMATCH');
  assert.equal(bits.get(52),0);
  const failedWrites=dataWrites.length;
  const routeTwo=catalog.routes.find(item=>item.group==='route'&&item.number===2);
  const pathTwo=qa+'/programming/route/'+routeTwo.id;
  const oldTwo=await api(pathTwo,200,admin);
  const retried=await api(pathTwo,200,admin,'PUT',{...oldTwo,steps:oldTwo.steps.map((step,index)=>
    index===0?{...step,action:6}:step)});
  await until(async()=>(await transfer())?.phase==='waiting-request');
  assert.equal(dataWrites.length,failedWrites);
  bits.set(51,0);bits.set(52,0);bits.set(53,0);
  await until(async()=>{
    const row=await transfer();return row?.selector===2&&row.phase==='success'&&row.version===retried.route.publishedVersion;
  });
  assert.equal(memory.get(1052),6);
  const retryWrites=dataWrites.length;
  await delay(550);
  assert.equal(dataWrites.length,retryWrites);
  bits.set(50,0);memory.set(20,0);
  await until(async()=>(await transfer())?.phase==='waiting');
  const nm='/f/NM10';
  const nmMapping=await api(nm+'/programming/mapping/route',200,admin,'PUT',{...mapping,actionType:'UINT16'});
  const {routes:nmRoutes}=await api(nm+'/programming',200,admin);
  const nmRoute=nmRoutes.find(row=>row.group==='route'&&row.number===2);
  const alternateCard=await api(nm+'/rfids',200,admin,'POST',{cardNumber:76,uid:321,name:'RFID khác nhà máy',x:1,y:1});
  const {rows:[nmLayout]}=await db.query("SELECT revision FROM layouts WHERE factory='NM10'");
  await db.query("INSERT INTO route_versions VALUES('NM10',$1,222,'published',$2,'test',now())",
    [nmRoute.id,{...nmRoute,mapping:nmMapping,layoutVersion:nmLayout.revision,
      steps:[{sequence:1,rfidId:alternateCard.id,uid:321,action:12}]}]);
  const monitorTag=(await api(nm+'/plc/tags/FX5U-1',200,admin)).find(tag=>tag.signal==='routeSelector');
  await api(nm+'/plc/tags/FX5U-1/'+monitorTag.id,204,admin,'PUT',{...monitorTag,address:'D22'});
  await api(nm+'/plc/connections/FX5U-1',204,admin,'PUT',{...autoSettings,port:secondPlc.port});
  secondPlc.setWord('D',1053,12345);
  secondPlc.setBit('M',50,1);
  secondPlc.setWord('D',20,2);
  await requestRoute(2);
  const second=await until(async()=>{
    const row=(await api(nm+'/state',200,admin)).vehicles.find(item=>item.id==='FX5U-1')?.routeTransfer;
    return row?.phase==='success'&&row;
  });
  assert.equal(second.version,222);
  assert.equal(memory.get(1052),6);
  const secondWords=await reqPlc(nm+'/plc/memory/FX5U-1/read',{address:'D1052',type:'UINT16',quantity:3});
  assert.deepEqual(secondWords.values.map(row=>row.value),[12,12345,0]);
  assert.ok(dataWrites.every(write=>write.address!==20));
  const transferLog=await api(qa+'/plc/route-transfers',200,admin);
  assert.ok(transferLog.some(row=>row.details.phase==='failed'&&row.details.d20===10));
  assert.ok(transferLog.some(row=>row.details.phase==='success'&&row.details.d20===60));
  await requestRoute(1);
  const beforeRestart=dataWrites.length;
  assert.equal(stderr,'');
  for(const socket of sockets) socket.terminate();
  const exited=once(child,'exit');
  child.send({type:'agv:shutdown'});
  assert.equal((await exited)[0],0);
  root=await boot();
  const afterRestart=await api(vehicleStatus,200,admin);
  assert.equal(afterRestart.source,'vehicle');
  assert.equal(afterRestart.states.find(row=>row.code===900)?.name,'Đã đổi');
  await until(async()=>(await transfer())?.phase==='matched');
  assert.equal((await transfer()).selector,1);
  await delay(700);
  assert.equal(dataWrites.length,beforeRestart);
  memory.set(1052,13);
  for(const socket of firstPlcSockets) socket.destroy();
  await until(async()=>(await transfer())?.phase==='waiting-request');
  assert.equal(dataWrites.length,beforeRestart);
  bits.set(51,0);bits.set(52,0);bits.set(53,0);
  await until(async()=>(await transfer())?.phase==='success');
  assert.equal(memory.get(1052),4);
  assert.equal(dataWrites.length,beforeRestart+2);
  assert.equal((await transfer()).readback,'matched');

  const linked=await api(qa+'/rfids/'+tagA.id+'/routes',200,admin);
  assert.ok(linked.some(row=>row.id===route41.id&&row.current&&row.active));
  const routeFive=catalog.routes.find(item=>item.group==='route'&&item.number===5);
  const pathFive=qa+'/programming/route/'+routeFive.id;
  await api(pathFive,200,admin,'PUT',{...routeFive,layoutVersion:layoutRevision,
    steps:[{rfidId:tagA.id,action:3},{rfidId:tagA.id,action:6}]});
  const liveBeforeUid=await api(path41+'?view=published',200,admin);
  const writesBeforeUid=dataWrites.length;
  await api(qa+'/rfids/'+tagA.id,409,admin,'PUT',{...tagA,uid:tagB.uid});
  await api(qa+'/rfids/'+tagA.id,400,admin,'PUT',{...tagA,uid:4294967296});
  const changed=await api(qa+'/rfids/'+tagA.id,200,admin,'PUT',{...tagA,uid:1234567,type:'charger'});
  assert.equal(changed.id,tagA.id);
  assert.equal(changed.uid,1234567);
  assert.equal(changed.type,'rfid');
  const draftAfterUid=await api(path41,200,admin);
  assert.equal(draftAfterUid.status,'draft');
  assert.equal(draftAfterUid.publishedVersion,liveBeforeUid.revision);
  assert.equal(draftAfterUid.steps.find(step=>step.rfidId===tagA.id).uid,1234567);
  const repeated=await api(pathFive,200,admin);
  assert.deepEqual(repeated.steps.map(({uid,action})=>[uid,action]),[[1234567,3],[1234567,6]]);
  assert.deepEqual(await api(path41+'?view=published',200,admin),liveBeforeUid);
  const afterUid=await api(path41+'/validate',200,admin,'POST');
  assert.equal(afterUid.canSavePayload,true);
  assert.ok(!afterUid.issues.some(issue=>issue.code==='binding'));
  await until(async()=>(await transfer())?.code==='ROUTE_OUTDATED');
  assert.equal(dataWrites.length,writesBeforeUid);
  assert.equal((await api(qa+'/state',200,admin)).layout.nodes.find(node=>node.id===tagA.nodeId).rfid,1234567);
  await api(qa+'/rfids/'+tagA.id,409,admin,'DELETE');
  await api(qa+'/rfids/'+tagA.id,204,admin,'DELETE',{confirmUsage:true});
  assert.equal((await api(qa+'/rfids',200,admin)).some(card=>card.id===tagA.id),false);
  assert.ok((await api(path41,200,admin)).steps.some(step=>step.rfidId===tagA.id));
  assert.ok((await api(path41+'/validate',200,admin,'POST')).issues.some(issue=>issue.code==='foreign'));

  const remote=await api(qa+'/rfids',200,admin,'POST',{cardNumber:333,name:'Isolated RFID',uid:8642,x:123456,y:123456});
  const {revision:isolatedLayout}=await api(qa+'/state',200,admin);
  const routeFour=catalog.routes.find(item=>item.group==='route'&&item.number===4);
  const bench=await api(qa+'/programming/route/'+routeFour.id,200,admin,'PUT',
    {...routeFour,layoutVersion:isolatedLayout,steps:[{rfidId:tagB.id,action:5},{rfidId:remote.id,action:1}]});
  assert.equal(bench.validation.canSavePayload,true);
  assert.equal(bench.validation.geometryVerified,false);
  assert.equal(bench.route.publishedVersion,bench.route.revision);
  const preBenchWrites=dataWrites.length;
  bits.set(51,0);bits.set(52,0);bits.set(53,0);bits.set(50,1);memory.set(20,4);
  await until(async()=>(await transfer())?.code==='GEOMETRY_UNCONFIRMED');
  assert.equal(dataWrites.length,preBenchWrites);
  const benchConnection={...autoSettings,autoRoute:{isolatedBench:true},writeRegions:'D1002-D1049,D1052-D1099'};
  await api(qa+'/plc/connections/'+target,400,admin,'PUT',
    {...benchConnection,writeRegions:'D1002-D1049,D1052-D1098'});
  await api(qa+'/plc/connections/'+target,400,admin,'PUT',
    {...benchConnection,autoRoute:{isolatedBench:true,request:'M50'}});
  bits.set(50,0);bits.set(52,1);
  await api(qa+'/plc/connections/'+target,204,admin,'PUT',benchConnection);
  const verified=await until(async()=>{
    const row=await transfer();return row?.selector===4&&row.phase==='success'&&row.readback==='matched'&&row;
  });
  assert.equal(verified.transport,'isolated-bench');
  assert.equal(verified.writtenWords,96);
  assert.equal(verified.endCode,0);
  assert.equal(memory.get(20),4);
  assert.equal(bits.get(50),0);
  assert.equal(bits.get(52),1);
  assert.deepEqual([memory.get(1002),memory.get(1003),memory.get(1004),memory.get(1005)],[65535,65535,8642,0]);
  assert.deepEqual([memory.get(1052),memory.get(1053),memory.get(1054),memory.get(1055)],[5,0,1,0]);
  assert.ok(Array.from({length:44},(_,index)=>1006+index).every(address=>memory.get(address)===0));
  assert.ok(Array.from({length:44},(_,index)=>1056+index).every(address=>memory.get(address)===0));
  const afterBench=dataWrites.length;
  await delay(750);
  assert.equal(dataWrites.length,afterBench);
  await api(nm+'/plc/connections/FX5U-1',409,admin,'PUT',benchConnection);
  await api(qa+'/plc/memory/'+target+'/write',409,admin,'POST',{address:'D1052',type:'UINT16',value:5,confirm:true});
  const benchHistory=await api(qa+'/plc/route-transfers',200,admin);
  assert.ok(benchHistory.some(row=>row.details.transport==='isolated-bench'&&row.details.writtenWords===96&&row.details.endCode===0));
  assert.equal(stderr,'');
});
