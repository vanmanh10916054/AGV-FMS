import {routeGeometry} from './route-geometry.js';
import {actions,MAX_STEPS,validUID} from './model.js';

const cache=new WeakMap();
function getGeometry(layout,cards) {
  let environments=cache.get(layout);
  if(!environments) {environments=new WeakMap();cache.set(layout,environments);}
  if(!environments.has(cards)) environments.set(cards,routeGeometry(layout,cards));
  return environments.get(cards);
}

export function validateRoute(route,layout,layoutVersion,cards,mapping={}) {
  const issues=[],paths=[],legs=[],edgeIds=new Set();
  const issue=(code,message,step=null,severity='error')=>issues.push({code,message,step,severity});
  const {steps=[]}=route;
  if(!steps.length) issue('empty','Tuyến chưa có bước RFID.');
  if(steps.length>MAX_STEPS) issue('count','Tối đa 24 bước RFID.');
  if(route.layoutVersion!==layoutVersion) issue('layout','Tuyến cần kiểm tra lại trên layout công bố hiện tại.');
  if(!mapping.selectorDevice||!Number.isInteger(route.selectorValue)||
    route.group==='route'&&(route.number>60||route.selectorValue!==route.number)) issue('selector','Chưa xác nhận thanh ghi hoặc giá trị chọn tuyến.');
  if(!['low-high','high-low'].includes(mapping.wordOrder)) issue('word','Chưa chọn thứ tự word.');
  if(!['UINT16','UINT32'].includes(mapping.actionType)) issue('mapping','Chưa chọn kiểu Action.');
  if(!['preserve','value'].includes(mapping.unused)) issue('unused','Chưa xác định xử lý bước trống.');
  if(!mapping.termination?.trim()) issue('termination','Chưa xác nhận cơ chế kết thúc tuyến.');
  const byId=new Map(cards.map(card=>[card.id,card])),uids=new Set(),duplicate=new Set();
  for(const card of cards) {if(uids.has(card.uid)) duplicate.add(card.uid);uids.add(card.uid);}
  const choices={};
  let previous;
  const output=steps.map((step,index)=>{
    const sequence=index+1,card=byId.get(step.rfidId);
    if(step.sequence!==undefined&&step.sequence!==sequence) issue('order','Thứ tự bước không hợp lệ.',sequence);
    if(!validUID(step.uid)) issue('uid','UID không phải UINT32.',sequence);
    if(!Number.isInteger(step.action)||!Object.hasOwn(actions,step.action)) issue('action','Chưa xác nhận mã Action từ 1 đến 14.',sequence);
    if(!card||card.factory!==route.factory) issue('foreign','RFID không tồn tại hoặc thuộc nhà máy khác.',sequence);
    else if(card.uid!==step.uid||duplicate.has(card.uid)) issue('binding','UID đã thay đổi hoặc bị trùng.',sequence);
    else if(!card.active) issue('inactive','RFID đang tạm tắt.',sequence);
    if(previous&&card) {
      const {items,limited}=getGeometry(layout,cards)(previous,card);
      choices[sequence]=items.map(({id,length,points})=>({id,length,points}));
      const confirmed=items.find(item=>item.id===step.pathKey)??(!step.pathKey&&!limited&&items.length===1?items[0]:null);
      if(confirmed) {
        legs.push({sequence,points:confirmed.points});
        if(confirmed.points.length>1) paths.push(confirmed.points);
        for(const id of confirmed.edgeIds) edgeIds.add(id);
      } else if(items.length) issue('choice','Cần xác nhận một trong các đường line khả dụng.',sequence);
      else issue('path','Không tìm thấy đường line nối hai RFID.',sequence);
    }
    previous=card;
    return {...step,cardNumber:card?.cardNumber??step.cardNumber,name:card?.name??step.name,nodeId:card?.nodeId};
  });
  return {issues,paths,legs,choices,edgeIds:[...edgeIds],steps:output,
    canSimulate:legs.length===steps.length-1&&paths.length>0&&!issues.some(item=>['layout','foreign','binding','inactive','action'].includes(item.code)),
    canPublish:!issues.some(item=>item.severity==='error')};
}
