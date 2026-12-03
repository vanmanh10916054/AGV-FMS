import {tagSample,staleAfter} from './polling.js';
import {edgeId} from '../../web/cad/navigation.js';

export const keyFor=(factory,id)=>JSON.stringify([factory,id]);
const isNumeric=value=>typeof value==='number'&&Number.isFinite(value);
export const isOn=value=>value===true||(isNumeric(value)&&value!==0);

export function plcVehicle(agent,layout,now=Date.now()) {
  const {row,items,client,lastOK,position,config}=agent;
  const verified=client?.connected&&agent.verifiedConnection===client.diagnostics().connections;
  const online=Boolean(agent.active&&(verified||agent.waiting)&&lastOK&&now-lastOK<=Math.max(2500,
    ...items.map(item=>staleAfter(item.interval))));
  const telemetry=items.map(item=>tagSample(item,online,now));
  const bySignal=new Map(telemetry.filter(tag=>tag.signal!=='custom').map(tag=>[tag.signal,tag]));
  const good=signal=>{const item=bySignal.get(signal);return item?.quality==='GOOD'?item.value:undefined;};
  const current=bySignal.get('rfid');
  const rfid=good('rfid'),targetRfid=good('targetRfid'),heading=good('heading'),code=good('routeCode');
  const nodes=layout?.nodes??[];
  const resolve=tag=>{
    if(!Number.isInteger(tag)||tag<0) return;
    const explicit=nodes.find(node=>node.rfid===tag);
    return explicit??(config?.legacyRfid?nodes.find(node=>node.id==='P'+tag):undefined);
  };
  const at=resolve(rfid),target=resolve(targetRfid);
  if(Number.isInteger(rfid)) agent.lastRfid={uid:rfid,confirmedAt:current.timestamp};
  const mapped=layout?.rfids?.[rfid];
  if(mapped) agent.mappedRfid=agent.lastRfid;
  if(at) agent.position={node:at.id,rfid,confirmedAt:current.timestamp};
  const confirmed=agent.position??position;
  let status='unknown';
  const rawState=good('status');
  const state=typeof rawState==='boolean'?Number(rawState):rawState;
  const soc=good('soc');
  const fault=bySignal.get('soc')?.quality==='BAD'&&bySignal.get('soc')?.timestamp;
  if(!online) status='offline';
  else if(isOn(good('emergencyStop'))||isOn(good('overload'))||isOn(good('errorCode'))||fault||state===config.statusFault) status='fault';
  else if(isOn(good('charging'))||state===config.statusCharging) status='charging';
  else if(isOn(good('running'))||state===config.statusRunning||(config.legacyRfid&&isNumeric(state)&&state!==0)) status='busy';
  else if(isOn(good('stopped'))||isOn(good('waiting'))||state===config.statusIdle) status='idle';
  const edges=layout?.edges??[];
  const routeIndex=Number.isInteger(code)&&code>=0?edges.findIndex(edge=>edge.plcCode===code&&edge.enabled!==false):-1;
  const route=edges[routeIndex];
  return {
    id:row.id,factory:row.factory,name:row.name,source:'plc',online,status,plcMode:config?.mode,
    connectionQuality:online?(current?.quality==='STALE'?'stale':'online'):lastOK&&client?.connected?'stale':'offline',
    lastRfid:agent.lastRfid,
    mappedRfid:layout?.rfids?.[agent.mappedRfid?.uid]?agent.mappedRfid:undefined,
    battery:isNumeric(soc)?soc:undefined,telemetry,
    node:confirmed&&nodes.some(node=>node.id===confirmed.node)?confirmed.node:undefined,
    lastPosition:confirmed,
    positionUnknown:isNumeric(rfid)&&!at&&!mapped,
    currentRfid:current?.value??undefined,
    positionQuality:current?.quality??'BAD',
    targetRfid:bySignal.get('targetRfid')?.value??undefined,targetNode:target?.id,
    heading:isNumeric(heading)?heading:undefined,
    confirmedRoute:route?{code,id:edgeId(route,routeIndex),from:route.from,to:route.to}:undefined,
    lastUpdate:lastOK??undefined
  };
}
