import {networkInterfaces} from 'node:os';
import {isIPv4} from 'node:net';
import {SlmpClient} from '../slmp.js';
import {createConnection} from 'node:net';
import {endpointPolicy,routing,decodeTag,isReal,tagInput} from './config.js';
import {HttpError} from '../validate.js';
import {advance,buildBatches,prepareTags} from './polling.js';
import {keyFor,plcVehicle} from './projection.js';
import {loadPlc} from './store.js';
import {createJournal} from './journal.js';
import {loadPrograms,projectRoute} from '../programming/monitor.js';
import {RFID_START,ACTION_START} from '../../web/programming/encoder.js';
import {privateEndpoint,memoryRequest,writeRanges} from './memory.js';
import {conflictsWithAutomaticRoute,endpointInUse,transferRequestedRoute} from './route-transfer.js';
import {validUID} from '../../web/programming/model.js';

const limit=(value,low,high,fallback)=>Number.isInteger(Number(value))&&String(value).length?
  Math.max(low,Math.min(high,Number(value))):fallback;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const nowMs=()=>Date.now();
const internalSelectorId='$route-transfer-D20';
function statusFor(agent,allows,readable) {
  const config=agent.config;
  if(!config) return 'unconfigured';
  if(!config.enabled) return 'disabled';
  if(config.mode==='simulation') return 'simulation';
  if(!readable(config)) return 'disabled';
  if(!allows(config.host,config.port,agent.row.factory,agent.row.id)) return 'disallowed';
  return agent.waiting?'waiting':agent.client?.diagnostics().state??'disconnected';
}

export function createPlcService(db,options={}) {
  const explicit=endpointPolicy(options.endpoints);
  const allows=options.endpointAllowed??((host,port)=>privateEndpoint(host,port)&&
    !Object.values(networkInterfaces()).flat().some(adapter=>adapter?.address===host)||
    isIPv4(host)&&host.startsWith('127.')&&explicit(host,port));
  const readable=isReal;
  const endpoint=config=>config.host+':'+config.port;
  const memorySessions=new Set();
  const invalidatedProbes=new WeakSet();
  const maxConnections=limit(options.maxConnections,1,256,32);
  const maxRequests=limit(options.maxRequests,1,maxConnections,Math.min(8,maxConnections));
  const load=options.load??(async()=>{
    const [data,programs]=await Promise.all([loadPlc(db),loadPrograms(db)]);
    return {...data,programs};
  });
  const agents=new Map(),probes=new Map(),jobs=new Set();
  const journal=db?createJournal(db,options):null;
  const statuses=options.statuses;
  const project=(agent,layout,at)=>plcVehicle(agent,layout,at,statuses?.resolve);
  let layouts=new Map(),programs=new Map(),refreshing,refreshAt=0,revision=0,timer,running=false,active=0,loaded=false,journalJob,journalAt=0;

  function info(agent) {
    const config=agent.config;
    const lastSample=agent.items.reduce((latest,item)=>item.sample?.timestamp>(latest?.timestamp??0)?
      {tag:item.tag.name,value:item.sample.value,timestamp:item.sample.timestamp}:latest,null);
    const vehicle=project(agent,layouts.get(agent.row.factory));
    return {...agent.client?.diagnostics(),lastSample,id:agent.row.id,name:agent.row.name,host:config?.host,port:config?.port,
      tcpConnected:agent.client?.connected??false,slmpConnected:vehicle.online,
      mode:config?.mode,state:statusFor(agent,allows,readable),enabled:config?.enabled??false,lastGood:agent.lastOK??null,
      quality:config?.mode==='simulation'?'simulation':vehicle.connectionQuality,
      retryAt:agent.retryAt||null,tagCount:agent.items.length};
  }
  function snapshot(factory) {
    const layout=layouts.get(factory);
    return [...agents.values()].filter(agent=>agent.row.factory===factory).map(agent=>{
      const vehicle=project(agent,layout);
      const transfer=agent.transferView??agent.transfer??{phase:'waiting'};
      const routeTransfer={...transfer,host:agent.config.host,selector:agent.selectorSeen??null,online:vehicle.online,
        phase:!vehicle.online?'offline':agent.config.mode==='read-only'?'read-only':transfer.phase};
      return {...vehicle,...projectRoute(vehicle,programs.get(factory)??[],layout?.revision),routeTransfer};
    });
  }
  function disconnect(agent) {
    agent.active=false;
    agent.client?.close();
  }
  function refresh() {
    if(refreshing) return refreshing;
    const generation=revision;
    refreshing=Promise.resolve().then(load).then(data=>{
      if(generation!==revision||!running) return;
      const found=new Set();
      layouts=data.layouts;
      programs=data.programs??new Map();
      for(const row of data.rows) {
        const key=keyFor(row.factory,row.id),previous=agents.get(key);
        const config=row.config;
        const allowed=Boolean(readable(config)&&config.enabled&&allows(config.host,config.port,row.factory,row.id));
        const sameConfig=previous&&same(previous.config,config);
        const agent=sameConfig?previous:{row,config,transfer:row.transfer,items:[],retryAt:0,failures:0,lastStart:0,generation:0};
        if(previous&&!sameConfig) disconnect(previous);
        const selector=row.tags.find(tag=>tag.enabled&&tag.signal==='routeSelector'&&tag.address==='D20'&&tag.type==='UINT16');
        const needsSelector=!selector;
        const tags=needsSelector?[...row.tags,{...tagInput({name:'D20 · Cấp tuyến',address:'D20',type:'UINT16',
          interval:config.pollInterval},'route-transfer-D20'),id:internalSelectorId}]:row.tags;
        agent.selectorId=selector?.id??internalSelectorId;
        const next=prepareTags(tags,config,key,agent.items);
        if(agent.items.length!==next.length||next.some((item,index)=>item!==agent.items[index])) agent.generation++;
        agent.row=row;agent.items=next;agent.active=allowed;
        if(allowed&&!agent.client) agent.client=new SlmpClient({...config,routing:routing(config),
          writeEnabled:config.mode==='read-write'});
        if(!allowed) disconnect(agent);
        agents.set(key,agent);found.add(key);
      }
      for(const [key,agent] of agents) if(!found.has(key)) {disconnect(agent);agents.delete(key);}
      loaded=true;
      refreshAt=nowMs()+1000;
    }).catch(error=>{
      refreshAt=nowMs()+1000;
      console.error('PLC configuration refresh failed:',error.code??'INTERNAL');
    }).finally(()=>{refreshing=undefined;});
    return refreshing;
  }

  function freeSocket(exclude) {
    const open=[...agents.values()].filter(agent=>agent.client?.open);
    if(open.length+probes.size<maxConnections) return true;
    const idle=open.filter(agent=>agent!==exclude&&!agent.busy).sort((a,b)=>a.lastStart-b.lastStart)[0];
    if(!idle) return false;
    idle.client.close();
    idle.waiting=true;
    return true;
  }
  function enqueue(agent,batch) {
    agent.busy=true;agent.waiting=false;agent.lastStart=nowMs();
    const current=agent.generation;
    active++;
    const job=(async()=>{
      try {
        const values=await agent.client.read(batch);
        if(!agent.active||current!==agent.generation) return;
        const at=nowMs();
        agent.lastOK=at;agent.verifiedConnection=agent.client.diagnostics().connections;
        agent.failures=0;agent.retryAt=0;
        for(const item of batch.items) {
          const offset=item.device.address-batch.address;
          let value=item.tag.signal==='status'?values[offset]??null:decodeTag(item.tag,item.device,values,offset);
          if(item.tag.signal==='soc'&&(typeof value!=='number'||value<0||value>100)) value=null;
          if(['rfid','targetRfid'].includes(item.tag.signal)&&!validUID(value)) value=null;
          item.sample={value,timestamp:at,quality:value===null?'BAD':'GOOD'};
          item.failed=false;
          if(item.tag.signal==='heartbeat'&&value!==null&&agent.heartbeat?.value!==value) agent.heartbeat={value,at};
          advance(item,at);
        }
        const selector=batch.items.find(item=>item.tag.id===agent.selectorId);
        if(db&&selector) {
          const d20=values[selector.device.address-batch.address];
          agent.selectorSeen=d20;
          if(Number.isInteger(d20)) await transferRequestedRoute(db,agent,d20,()=>running&&agent.active&&
            current===agent.generation&&allows(agent.config.host,agent.config.port)).catch(error=>{
            if(error.code!=='REQUEST_CHANGED') agent.transferView={...agent.transferView,d20,phase:'failed',
              error:error.code==='END_CODE'?'PLC từ chối đọc dữ liệu tuyến.':error.code?error.message:'Lỗi kiểm tra dữ liệu tuyến.',
              endCode:error.endCode??null};
          });
        }
        const status=batch.items.find(item=>item.tag.signal==='status')?.sample;
        if(statuses&&status?.quality==='GOOD') {
          await statuses.observe(agent.row.factory,agent.row.id,status.value,at).catch(error=>{
            console.error('AGV status history:',error.code??'INTERNAL');
          });
        }
      } catch(error) {
        if(!agent.active||current!==agent.generation) return;
        const at=nowMs();
        agent.lastFailure={code:error.code??'INTERNAL',endCode:error.endCode};
        for(const item of batch.items) {
          item.failed=true;
          advance(item,at);
        }
        if(error.code!=='END_CODE') {
          agent.failures++;
          agent.retryAt=at+Math.min(10000,250*2**Math.min(agent.failures-1,6));
          if(agent.heartbeat) agent.heartbeat=undefined;
        }
      } finally {active--;agent.busy=false;}
    })();
    jobs.add(job);void job.finally(()=>jobs.delete(job));
  }

  function tick() {
    if(!running) return;
    const now=nowMs();
    if(now>=refreshAt) void refresh();
    if(journal&&loaded&&!refreshing&&!journalJob&&now>=journalAt) {
      journalAt=now+500;
      const entries=[...agents.values()].map(agent=>({agent,vehicle:project(agent,layouts.get(agent.row.factory),now)}));
      journalJob=journal.capture(entries,now).catch(error=>{
        console.error('PLC journal failed:',error.code??'INTERNAL');
      }).finally(()=>{journalJob=undefined;});
    }
    const ready=[...agents.values()].filter(agent=>agent.active&&!agent.busy&&!memorySessions.has(endpoint(agent.config))&&agent.retryAt<=now&&
      agent.items.some(item=>item.due<=now)).sort((a,b)=>a.lastStart-b.lastStart);
    for(const agent of ready) {
      if(active+probes.size>=maxRequests) break;
      const peers=[...agents.values()].filter(other=>other!==agent&&other.config&&other.client?.open&&endpoint(other.config)===endpoint(agent.config));
      if(peers.some(peer=>peer.busy)) {agent.waiting=true;continue;}
      for(const peer of peers) {peer.client.close();peer.waiting=true;}
      if(!agent.client.open&&!freeSocket(agent)) {agent.waiting=true;continue;}
      const [batch]=buildBatches(agent.items.filter(item=>item.due<=now+12));
      enqueue(agent,batch);
    }
  }

  async function test(factory,id,config,tcpOnly=false) {
    if(!readable(config)) throw new HttpError(409,'Chọn chế độ PLC thật trước khi kiểm tra.');
    if(!allows(config.host,config.port)) throw new HttpError(403,'Endpoint PLC nằm ngoài mạng nội bộ.');
    const key=keyFor(factory,id),agent=agents.get(key);
    const target=endpoint(config),request={family:'D',address:20,mode:'word',count:1};
    if(tcpOnly&&agent?.client?.connected&&same(config,agent.config)) {
      return {ok:true,existing:true};
    }
    if(!tcpOnly&&config.enabled&&agent?.active&&same(config,agent.config)) {
      const result=await memory(factory,id,{batches:[{request}]});
      return {ok:result.status==='read',address:'D20',d20:result.entries[0].before?.[0],...result.diagnostics,
        ...result.failure&&{lastError:result.failure.code,lastEndCode:result.failure.endCode}};
    }
    if(!running||memorySessions.has(endpoint(config))||[...agents.values()].some(item=>item.config&&item.client?.open&&endpoint(item.config)===endpoint(config))||probes.size>=2||probes.has(key)||active+probes.size>=maxRequests||!freeSocket()) {
      throw new HttpError(429,'Đang có yêu cầu kiểm tra hoặc polling; thử lại sau.');
    }
    memorySessions.add(target);
    if(tcpOnly) {
      const started=performance.now(),socket=createConnection({host:config.host,port:config.port});
      probes.set(key,{close:()=>socket.destroy()});
      try {
        return await new Promise(resolve=>{
          socket.setTimeout(config.connectTimeout,()=>{resolve({ok:false,lastError:'CONNECT_TIMEOUT'});socket.destroy();});
          socket.on('error',()=>resolve({ok:false,lastError:'TRANSPORT'}));
          socket.once('close',()=>resolve({ok:false,lastError:'DISCONNECTED'}));
          socket.once('connect',()=>resolve({ok:true,responseMs:Math.round((performance.now()-started)*10)/10}));
        });
      } finally {socket.destroy();probes.delete(key);memorySessions.delete(target);}
    }
    const client=new SlmpClient({...config,routing:routing(config)});
    probes.set(key,client);
    try {
      const words=await client.read(request);
      return {ok:true,address:'D20',d20:words[0],...client.diagnostics()};
    } catch {
      return {ok:false,...client.diagnostics()};
    } finally {client.close();probes.delete(key);memorySessions.delete(target);}
  }

  async function preview(factory,id,actionType) {
    const blocks=[[20,1],[RFID_START,48],[ACTION_START,actionType==='UINT16'?47:48]];
    const result=await memory(factory,id,{batches:blocks.map(([address,count])=>
      ({request:{family:'D',mode:'word',address,count}}))});
    if(result.status!=='read') throw new HttpError(409,'Không đọc đủ dữ liệu tuyến PLC ('+result.failure?.code+').');
    const words={};
    for(const [index,[start]] of blocks.entries()) {
      result.entries[index].before.forEach((word,offset)=>{words[start+offset]=word;});
    }
    return {d20:words[20],words,at:new Date().toISOString()};
  }

  async function memory(factory,id,{actor,batches,write=false,details={}}) {
    const key=keyFor(factory,id);
    const {rows:[row]}=await db.query('SELECT config FROM plc_connections WHERE factory_id=$1 AND vehicle_id=$2',[factory,id]);
    const config=row?.config;
    if(!config?.enabled||!readable(config)||(write&&config.mode!=='read-write')) {
      throw new HttpError(409,'Cần bật kết nối PLC với chế độ phù hợp cho AGV.');
    }
    if(!allows(config.host,config.port)) throw new HttpError(403,'Endpoint PLC nằm ngoài mạng nội bộ.');
    if(write) {
      const {rows:[reserved]}=await db.query("SELECT config->'autoRoute' AS signals FROM plc_connections WHERE "+endpointInUse+
        ' LIMIT 1',[config.host,config.port]);
      if(reserved?.signals&&conflictsWithAutomaticRoute(batches,reserved.signals)) {
        throw new HttpError(409,'D20, vùng tuyến và handshake đang được backend quản lý theo cấu hình PLC.');
      }
    }
    const ranges=write?writeRanges(config.writeRegions??''):[];
    if(write&&!batches.every(({request:r})=>Array.from({length:r.count},(_,index)=>r.address+index)
      .every(address=>ranges.some(range=>range.family===r.family&&range.start<=address&&range.end>=address)))) {
      throw new HttpError(403,'Địa chỉ ghi nằm ngoài vùng nhớ đã xác nhận cho AGV.');
    }
    const target=endpoint(config);
    const agent=agents.get(key);
    const reuse=agent?.active&&agent.client?.open&&same(config,agent.config);
    if(!running||memorySessions.has(target)||probes.has(key)||active+probes.size>=maxRequests||
      [...agents.values()].some(item=>item.busy&&endpoint(item.config)===target)||(!reuse&&!freeSocket())) {
      throw new HttpError(429,'Kết nối PLC đang bận. Thử lại sau.');
    }
    for(const peer of agents.values()) if(peer!==agent&&peer.config&&peer.client?.open&&endpoint(peer.config)===target) {
      peer.client.close();peer.waiting=true;
    }
    const client=reuse?agent.client:new SlmpClient({...config,routing:routing(config),writeEnabled:write});
    if(reuse) agent.busy=true;
    probes.set(key,client);memorySessions.add(target);
    const entries=batches.map(({request,values})=>({address:request.family+request.address,requested:values}));
    let auditId;
    let status='failed',sent=false,failure=null;
    try {
      if(write) {
        const audit=await db.query(`INSERT INTO plc_endpoint_audit(factory,vehicle,actor,current)
          VALUES($1,$2,$3,$4) RETURNING id`,[factory,id,actor,
          {event:'memory-write',host:config.host,port:config.port,status:'started',entries,details}]);
        auditId=audit.rows[0].id;
        const current=await db.query('SELECT config FROM plc_connections WHERE factory_id=$1 AND vehicle_id=$2',[factory,id]);
        if(invalidatedProbes.has(client)||!running||!same(config,current.rows[0]?.config)||!allows(config.host,config.port,factory,id)) {
          throw new HttpError(409,'Cấu hình PLC đã thay đổi.');
        }
      }
      for(const [index,batch] of batches.entries()) {
        if(invalidatedProbes.has(client)||!running) throw new HttpError(409,'Kết nối đã thay đổi.');
        entries[index].before=await client.read(batch.request,{connectedOnly:reuse||index!==0});
      }
      if(write) {
        if(details.routeId&&config.handshakeAddress) {
          const type=config.handshakeAddress.startsWith('M')?'BOOL':'UINT16';
          const {request}=memoryRequest({address:config.handshakeAddress,type});
          const [ready]=await client.read(request,{connectedOnly:true});
          if(ready!==config.handshakeValue) throw Object.assign(new Error('PLC chưa sẵn sàng.'),{code:'HANDSHAKE_NOT_READY'});
        }
        for(const [index,batch] of batches.entries()) {
          if(invalidatedProbes.has(client)||!running) throw new HttpError(409,'Kết nối đã thay đổi.');
          if(!allows(config.host,config.port,factory,id)) throw new HttpError(403,'Endpoint PLC nằm ngoài mạng nội bộ.');
          sent=true;
          await client.write(batch.request,batch.values);
          entries[index].acknowledged=true;
        }
        for(const [index,batch] of batches.entries()) {
          entries[index].after=await client.read(batch.request,{connectedOnly:true});
        }
        status=entries.every(item=>same(item.requested,item.after))?'verified':'mismatch';
      } else status='read';
    } catch(error) {
      if(!auditId&&write) throw error;
      status=sent?'unverified':'failed';
      failure={code:error.code??'REQUEST_FAILED',endCode:error.endCode??null};
    } finally {
      if(reuse) agent.busy=false;
      else client.close();
      memorySessions.delete(target);probes.delete(key);
      if(auditId) await db.query(`UPDATE plc_endpoint_audit SET current=current || $2::jsonb WHERE id=$1`,
        [auditId,{status,entries,failure}]);
    }
    const diagnostics=client.diagnostics();
    return {status,entries,failure,responseMs:diagnostics.responseMs,diagnostics,auditId};
  }

  function changed(factory,id,close=true) {
      revision++;refreshAt=0;
      if(close&&id!==undefined) {
        const probe=probes.get(keyFor(factory,id));
        if(probe) {probe.close();invalidatedProbes.add(probe);}
      }
      for(const agent of agents.values()) if(agent.row.factory===factory&&(id===undefined||agent.row.id===id)) {
        if(close) disconnect(agent);
        else {agent.generation++;agent.active=false;}
      }
  }
  function routesChanged(factory,number) {
    for(const agent of agents.values()) {
      if(agent.row.factory===factory&&(number===undefined||agent.selectorSeen===number)) {
        agent.catalogGeneration=(agent.catalogGeneration??0)+1;
      }
    }
  }

  function track(operation) {
    return (...args)=>{
      const job=operation(...args);
      jobs.add(job);
      const done=()=>jobs.delete(job);
      void job.then(done,done);
      return job;
    };
  }
  return {
    allows,test:track(test),preview:track(preview),readable,snapshot,changed,routesChanged,memory:track(memory),
    inspect:factory=>[...agents.values()].filter(agent=>agent.row.factory===factory).map(info),
    start() {
      if(running) return;
      running=true;tick();timer=setInterval(tick,25);
    },
    async stop() {
      running=false;clearInterval(timer);
      for(const agent of agents.values()) disconnect(agent);
      for(const client of probes.values()) client.close();
      await Promise.allSettled([...jobs,refreshing,journalJob]);
    }
  };
}
