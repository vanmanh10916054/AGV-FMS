import {actions,validUID} from '../../web/programming/model.js';

export function projectRoute(vehicle,programs,layoutRevision) {
  const present=new Map((vehicle.telemetry??[]).filter(item=>item.quality==='GOOD').map(item=>[item.signal,item.value]));
  const selector=present.get('routeSelector');
  const selectedRoute=Number.isInteger(selector)&&selector>=1&&selector<=60?selector:undefined;
  const groupCode=present.get('activeGroup'),number=present.get('activeRoute');
  const candidates=Number.isInteger(groupCode)&&Number.isInteger(number)?programs.filter(route=>
    route.layoutVersion===layoutRevision&&route.number===number&&route.mapping.activeGroupValue===groupCode):[];
  if(candidates.length!==1) return {selectedRoute};
  const route=candidates[0];
  const rfid=present.get('rfid');
  const explicit=present.get('activeStep');
  let index=-1,basis;
  if(Number.isInteger(explicit)&&explicit>=1&&explicit<=route.steps.length) {
    if(!validUID(rfid)||route.steps[explicit-1].uid===rfid) {index=explicit-1;basis='plc';}
  } else if(explicit===undefined&&validUID(rfid)) {
    const hits=route.steps.flatMap((step,i)=>step.uid===rfid?[i]:[]);
    if(hits.length===1) {index=hits[0];basis='rfid';}
  }
  const next=index>=0?route.steps[index+1]:undefined;
  const action=present.get('activeAction');
  return {selectedRoute,activeRoute:{id:route.id,group:route.group,number:route.number,name:route.name,edgeIds:route.edgeIds,
    geometryPaths:route.geometryPaths,
    uids:route.steps.map(step=>step.uid),
    step:index<0?null:index+1,count:route.steps.length,plannedAction:index<0?null:route.steps[index].action,
    activeAction:Number.isInteger(action)&&Object.hasOwn(actions,action)?action:null,
    basis:basis??null,nextRfid:next?.uid??null,nextNode:next?.nodeId??null,destination:route.steps.at(-1)?.nodeId??null,
    positionPercent:index<0?null:Math.round(index*100/route.steps.length)}};
}
export async function loadPrograms(db) {
  const {rows}=await db.query(`SELECT v.factory_id,v.snapshot FROM route_versions v
    JOIN factories f ON f.code=v.factory_id WHERE v.state='published' AND (f.mode='read-only' OR EXISTS (
      SELECT 1 FROM plc_connections c WHERE c.factory_id=f.code AND c.config->>'mode' IN ('read-only','read-write')))`);
  const result=new Map();
  for(const {factory_id,snapshot} of rows) {
    if(!snapshot.mapping) continue;
    if(!result.has(factory_id)) result.set(factory_id,[]);
    result.get(factory_id).push(snapshot);
  }
  return result;
}
