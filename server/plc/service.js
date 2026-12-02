import {SlmpClient} from '../slmp.js';
import {createConnection} from 'node:net';
import {endpointPolicy,routing,tagAddress,decodeTag} from './config.js';
import {HttpError} from '../validate.js';
import {advance,buildBatches,prepareTags} from './polling.js';
import {keyFor,plcVehicle} from './projection.js';
import {loadPlc} from './store.js';
import {createJournal} from './journal.js';
import {loadPrograms,projectRoute} from '../programming/monitor.js';
import {RFID_START,ACTION_START} from '../../web/programming/encoder.js';
import {validUID} from '../../web/programming/model.js';

const limit=(value,low,high,fallback)=>Number.isInteger(Number(value))&&String(value).length?
  Math.max(low,Math.min(high,Number(value))):fallback;
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const nowMs=()=>Date.now();
function statusFor(agent,allows) {
  const config=agent.config;
  if(!config) return 'unconfigured';
  if(!config.enabled) return 'disabled';
  if(config.mode!=='read-only') return 'simulation';
  if(!allows(config.host,config.port)) return 'disallowed';
  return agent.waiting?'waiting':agent.client?.diagnostics().state??'disconnected';
}

export function createPlcService(db,options={}) {
  const allows=endpointPolicy(options.endpoints);
  const readEnabled=options.readEnabled!==false;
  const maxConnections=limit(options.maxConnections,1,256,32);
  const maxRequests=limit(options.maxRequests,1,maxConnections,Math.min(8,maxConnections));
  const load=options.load??(async()=>{
    const [data,programs]=await Promise.all([loadPlc(db),loadPrograms(db)]);
    return {...data,programs};
  });
  const agents=new Map(),probes=new Map(),jobs=new Set();
  const journal=db?createJournal(db,options):null;
  let layouts=new Map(),programs=new Map(),refreshing,refreshAt=0,revision=0,timer,running=false,active=0,loaded=false,journalJob,journalAt=0;

  function info(agent) {
    const config=agent.config;
    return {...agent.client?.diagnostics(),id:agent.row.id,name:agent.row.name,host:config?.host,port:config?.port,
      state:statusFor(agent,allows),enabled:config?.enabled??false,lastGood:agent.lastOK??null,
      quality:config?.mode==='simulation'?'simulation':plcVehicle(agent,layouts.get(agent.row.factory)).connectionQuality,
      retryAt:agent.retryAt||null,tagCount:agent.items.length};
  }
  function snapshot(factory) {
    const layout=layouts.get(factory);
    return [...agents.values()].filter(agent=>agent.row.factory===factory).map(agent=>{
      const vehicle=plcVehicle(agent,layout);
      return {...vehicle,...projectRoute(vehicle,programs.get(factory)??[],layout?.revision)};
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
        const allowed=Boolean(readEnabled&&config?.enabled&&config.mode==='read-only'&&allows(config.host,config.port));
        const sameConfig=previous&&same(previous.config,config);
        const agent=sameConfig?previous:{row,config,items:[],retryAt:0,failures:0,lastStart:0,generation:0};
        if(previous&&!sameConfig) disconnect(previous);
        const next=prepareTags(row.tags,config,key,agent.items);
        if(agent.items.length!==next.length||next.some((item,index)=>item!==agent.items[index])) agent.generation++;
        agent.row=row;agent.items=next;agent.active=allowed;
        if(allowed&&!agent.client) agent.client=new SlmpClient({...config,routing:routing(config)});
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
          let value=decodeTag(item.tag,item.device,values,item.device.address-batch.address);
          if(item.tag.signal==='soc'&&(typeof value!=='number'||value<0||value>100)) value=null;
          if(['rfid','targetRfid'].includes(item.tag.signal)&&!validUID(value)) value=null;
          item.sample={value,timestamp:at,quality:value===null?'BAD':'GOOD'};
          item.failed=false;
          if(item.tag.signal==='heartbeat'&&value!==null&&agent.heartbeat?.value!==value) agent.heartbeat={value,at};
          advance(item,at);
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
      const entries=[...agents.values()].map(agent=>({agent,vehicle:plcVehicle(agent,layouts.get(agent.row.factory),now)}));
      journalJob=journal.capture(entries,now).catch(error=>{
        console.error('PLC journal failed:',error.code??'INTERNAL');
      }).finally(()=>{journalJob=undefined;});
    }
    const ready=[...agents.values()].filter(agent=>agent.active&&!agent.busy&&agent.retryAt<=now&&
      agent.items.some(item=>item.due<=now)).sort((a,b)=>a.lastStart-b.lastStart);
    for(const agent of ready) {
      if(active+probes.size>=maxRequests) break;
      if(!agent.client.open&&!freeSocket(agent)) {agent.waiting=true;continue;}
      const [batch]=buildBatches(agent.items.filter(item=>item.due<=now+12));
      enqueue(agent,batch);
    }
  }

  async function test(factory,id,config,tags,tcpOnly=false) {
    if(!readEnabled) throw new HttpError(409,'Máy chủ đang đặt PLC_MODE=simulation. Bật read-only sau khi xác nhận endpoint.');
    const tag=tags.find(tag=>tag.enabled&&tag.signal==='routeSelector')??tags.find(tag=>tag.enabled);
    if(!tcpOnly&&!tag) throw new HttpError(409,'Cần ít nhất một tag đang bật để kiểm tra đọc SLMP.');
    if(!allows(config.host,config.port)) throw new HttpError(403,'IP và cổng PLC chưa được máy chủ cho phép.');
    const key=keyFor(factory,id);
    if(!running||probes.size>=2||probes.has(key)||active+probes.size>=maxRequests||!freeSocket()) {
      throw new HttpError(429,'Đang có yêu cầu kiểm tra hoặc polling; thử lại sau.');
    }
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
      } finally {socket.destroy();probes.delete(key);}
    }
    const client=new SlmpClient({...config,routing:routing(config)});
    probes.set(key,client);
    try {
      const words=await client.read(tagAddress(tag.address,tag.type));
      return {ok:true,address:tag.address,...client.diagnostics(),...(tag.signal==='routeSelector'&&{d20:words[0]})};
    } catch {
      return {ok:false,...client.diagnostics()};
    } finally {client.close();probes.delete(key);}
  }

  async function preview(factory,id) {
    if(!readEnabled) throw new HttpError(409,'Máy chủ đang ở chế độ Simulation.');
    const agent=agents.get(keyFor(factory,id));
    if(!agent?.active||!agent.client||!plcVehicle(agent,layouts.get(factory)).online||
      Date.now()-(agent.lastOK??0)>5000) throw new HttpError(409,'AGV chưa có phản hồi PLC đủ mới tại nhà máy.');
    if(agent.busy||active+probes.size>=maxRequests||!agent.client.open) throw new HttpError(429,'Đường đọc PLC đang bận. Thử lại sau.');
    const generation=agent.generation;
    active++;agent.busy=true;
    const words={};
    try {
      for(const address of [RFID_START,ACTION_START]) {
        if(!agent.active||generation!==agent.generation) throw Error('PLC changed');
        const data=await agent.client.read({family:'D',mode:'word',address,count:48});
        data.forEach((word,index)=>{words[address+index]=word;});
      }
      if(!agent.active||generation!==agent.generation) throw Error('PLC changed');
      return {words,at:new Date().toISOString()};
    } catch {
      throw new HttpError(502,'Không đọc đủ hai mảng PLC trên cùng kết nối.');
    } finally {active--;agent.busy=false;}
  }

  return {
    allows,test,preview,readEnabled,snapshot,inspect:factory=>[...agents.values()].filter(agent=>agent.row.factory===factory).map(info),
    changed(factory,id,close=true) {
      revision++;refreshAt=0;
      for(const agent of agents.values()) if(agent.row.factory===factory&&(id===undefined||agent.row.id===id)) {
        if(close) disconnect(agent);
        else {agent.generation++;agent.active=false;}
      }
    },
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
