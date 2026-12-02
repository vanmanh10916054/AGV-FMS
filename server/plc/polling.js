import {maxRead} from '../slmp.js';
import {tagAddress} from './config.js';

const critical=new Set(['rfid','targetRfid','status','errorCode','emergencyStop','heartbeat','charging','heading','routeCode']);
const familyKey=item=>item.device.family+'|'+item.device.mode;
export function buildBatches(due) {
  const groups=new Map();
  for(const item of due) {
    const key=familyKey(item);
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(item);
  }
  const result=[];
  for(const items of groups.values()) {
    items.sort((a,b)=>a.device.address-b.device.address);
    let batch;
    for(const item of items) {
      const {family,mode,address,count}=item.device;
      const end=address+count;
      if(!batch||address>batch.end||Math.max(batch.end,end)-batch.address>maxRead[mode]) {
        batch={family,mode,address,end,items:[]};result.push(batch);
      }
      batch.end=Math.max(batch.end,end);
      batch.items.push(item);
    }
  }
  return result.map(batch=>({...batch,count:batch.end-batch.address})).sort((a,b)=>batchRank(a)-batchRank(b));
}
// Promote old groups over faster critical groups so a busy PLC still samples slower tags.
function batchRank(batch) {
  return Math.min(...batch.items.map(item=>item.due-(critical.has(item.tag.signal)?60:0)));
}
export const staleAfter=interval=>Math.max(700,interval*3);
export function tagSample(item,online,now=Date.now()) {
  const sample=item.sample;
  const quality=!sample?.timestamp?'BAD':sample.quality==='BAD'?'BAD':
    !online||item.failed||now-sample.timestamp>staleAfter(item.interval)?'STALE':'GOOD';
  const {id,name,signal,unit}=item.tag;
  return {id,name,signal,unit,value:sample?.value??null,timestamp:sample?.timestamp??null,quality};
}

function stagger(seed,interval) {
  let hash=5381;
  for(const char of seed) hash=(hash*33+char.charCodeAt(0))>>>0;
  return hash%Math.min(interval,250);
}
export function prepareTags(tags,config,seed,old,now=Date.now()) {
  const prior=new Map((old??[]).map(item=>[item.tag.id,item]));
  return tags.filter(tag=>tag.enabled).map(tag=>{
    const interval=Math.max(tag.interval,config?.pollInterval??200);
    const previous=prior.get(tag.id);
    if(previous&&interval===previous.interval&&JSON.stringify(tag)===JSON.stringify(previous.tag)) return previous;
    return {tag,device:tagAddress(tag.address,tag.type),interval,due:now+stagger(seed,interval)};
  });
}
export function advance(item,now) {
  const elapsed=Math.max(0,now-item.due);
  item.due+=Math.max(1,Math.floor(elapsed/item.interval)+1)*item.interval;
}
