import {routeGeometry} from './route-geometry.js';
import {actions,MAX_STEPS,validUID} from './model.js';

const cache=new WeakMap();
function getGeometry(layout,cards) {
  let environments=cache.get(layout);
  if(!environments) {environments=new WeakMap();cache.set(layout,environments);}
  if(!environments.has(cards)) environments.set(cards,routeGeometry(layout,cards));
  return environments.get(cards);
}

export function validateRoute(route,layout,layoutVersion,cards,mapping={}, {payloadOnly=false,preview=false}={}) {
  const issues=[],paths=[],legs=[],previewPaths=[],previewLegs=[],edgeIds=new Set();
  const issue=(code,message,step=null,severity='error')=>issues.push({code,message,step,severity,category:'plc'});
  const geometry=(code,message,step=null)=>issues.push({code,message,step,severity:'warning',category:'geometry'});
  const {steps=[]}=route;
  if(!steps.length) issue('empty','Tuyến chưa có bước RFID.');
  if(steps.length>MAX_STEPS) issue('count','Tối đa 24 bước RFID.');
  if(!payloadOnly&&route.layoutVersion!==layoutVersion) geometry('layout','Tuyến cần kiểm tra lại trên layout công bố hiện tại.');
  if(!mapping.selectorDevice||!Number.isInteger(route.selectorValue)||
    route.group==='route'&&(route.number>60||route.selectorValue!==route.number)) issue('selector','Chưa xác nhận thanh ghi hoặc giá trị chọn tuyến.');
  if(!['low-high','high-low'].includes(mapping.wordOrder)) issue('word','Chưa chọn thứ tự word.');
  if(!['UINT16','UINT32'].includes(mapping.actionType)) issue('mapping','Chưa chọn kiểu Action.');
  if(!['preserve','value'].includes(mapping.unused)) issue('unused','Chưa xác định xử lý bước trống.');
  else if(route.group==='route'&&steps.length>0&&steps.length<MAX_STEPS&&mapping.unused!=='value') {
    issue('unused','Route dưới 24 bước cần giá trị lấp đầy để xóa dữ liệu cũ ở cuối tuyến.');
  }
  if(!mapping.termination?.trim()) issue('termination','Chưa xác nhận cơ chế kết thúc tuyến.');
  const factoryCards=cards.filter(card=>card.factory===route.factory);
  const byId=new Map(factoryCards.map(card=>[card.id,card]));
  const byUid=new Map(),duplicate=new Set();
  for(const card of byId.values()) {
    if(byUid.has(card.uid)) duplicate.add(card.uid);
    byUid.set(card.uid,card.id);
  }
  const choices={};
  let previous;
  const output=steps.map((step,index)=>{
    const sequence=index+1,card=byId.get(step.rfidId);
    if(step.sequence!==undefined&&step.sequence!==sequence) issue('order','Thứ tự bước không hợp lệ.',sequence);
    if(!validUID(step.uid)) issue('uid','UID không phải UINT32.',sequence);
    if(!Number.isInteger(step.action)||!Object.hasOwn(actions,step.action)) issue('action','Chưa xác nhận mã Action từ 1 đến 14.',sequence);
    if(!card||card.factory!==route.factory) issue('foreign','RFID không tồn tại hoặc thuộc nhà máy khác.',sequence);
    else if(duplicate.has(card.uid)) issue('duplicateUID','UID trùng giữa các thẻ RFID vật lý trong nhà máy.',sequence);
    else if(card.uid!==step.uid) issue('binding','UID lưu ở bước này khác UID hiện tại của thẻ '+(card.name??card.id)+'.',sequence);
    else if(!card.active) issue('inactive','RFID đang tạm tắt.',sequence);
    if(!payloadOnly&&previous&&card) {
      const {items,limited,preferred}=getGeometry(layout,cards)(previous,card);
      const options=preview&&preferred?[preferred,...items.filter(item=>item.id!==preferred.id)]:items;
      choices[sequence]=options.map(({id,length,points})=>({id,length,points}));
      const confirmed=items.find(item=>item.id===step.pathKey)??(preferred?.id===step.pathKey?preferred:null)??
        (!step.pathKey&&!limited&&items.length===1?items[0]:null);
      if(confirmed) {
        legs.push({sequence,points:confirmed.points});
        if(confirmed.points.length>1) paths.push(confirmed.points);
        for(const id of confirmed.edgeIds) edgeIds.add(id);
      } else if(preferred||items.length) {
        geometry('choice',preview?'Cần xác nhận đường line. Bản đồ và mô phỏng đang dùng đường ngắn nhất.':
          'Cần xác nhận một trong các đường line khả dụng.',sequence);
      } else geometry('path','Không tìm thấy đường line nối hai RFID.',sequence);
      if(preview&&(confirmed||preferred)) {
        const points=(confirmed??preferred).points;
        previewLegs.push({sequence,points});
        if(points.length>1) previewPaths.push(points);
      }
    }
    previous=card;
    return {...step,cardNumber:card?.cardNumber??step.cardNumber,name:card?.name??step.name,nodeId:card?.nodeId};
  });
  const canSavePayload=!issues.some(item=>item.severity==='error');
  const geometryVerified=!issues.some(item=>item.category==='geometry');
  return {issues,paths,legs,choices,edgeIds:[...edgeIds],steps:output,canSavePayload,geometryVerified,
    ...(preview&&{previewPaths,previewLegs}),
    canSimulate:(preview?previewLegs:legs).length===steps.length-1&&(preview?previewPaths:paths).length>0&&!issues.some(item=>
      (!preview&&item.code==='layout')||['foreign','binding','duplicateUID','inactive','action'].includes(item.code)),
    canPublish:canSavePayload&&geometryVerified};
}
