import {navigationGraph,findPath} from '../cad/navigation.js';
import {pointOnSegment} from '../geometry.js';
import {invertY} from '../cad/model.js';
import {actions,MAX_STEPS,validUID} from './model.js';

export function validateRoute(route,layout,layoutVersion,cards,mapping={},background) {
  const issues=[],paths=[],illustrations=[],edgeIds=new Set();
  const issue=(code,message,step=null,severity='error')=>issues.push({code,message,step,severity});
  const {steps=[]}=route;
  if(!steps.length) issue('empty','Tuyến chưa có bước RFID.');
  if(steps.length>MAX_STEPS) issue('count','Tối đa 24 bước RFID.');
  if(route.layoutVersion!==layoutVersion) issue('layout','Tuyến cần kiểm tra lại trên layout công bố hiện tại.');
  if(!mapping.selectorDevice||!Number.isInteger(route.selectorValue)||
    route.group==='route'&&(route.number>60||route.selectorValue!==route.number)) issue('selector','Chưa xác nhận thanh ghi hoặc giá trị chọn tuyến.');
  if(!['low-high','high-low'].includes(mapping.wordOrder)||!['UINT16','UINT32'].includes(mapping.actionType)) issue('mapping','Chưa chọn thứ tự word và kiểu Action.');
  if(!['preserve','value'].includes(mapping.unused)) issue('unused','Chưa xác định xử lý bước trống.');
  if(!mapping.termination?.trim()) issue('termination','Chưa xác nhận cơ chế kết thúc tuyến.');
  const cardMap=new Map(cards.map(card=>[card.id,card]));
  const uidMap=new Map(),duplicate=new Set();
  for(const card of cards) {
    if(uidMap.has(card.uid)) duplicate.add(card.uid);
    else uidMap.set(card.uid,card);
  }
  const network=navigationGraph(layout);
  const manualGeometry=background?.kind==='pdf'||layout.cad?.entities.some(entity=>
    entity.layer==='AGV_LINE'&&['line','polyline','arc'].includes(entity.type));
  let previous,previousCard;
  const output=[];
  for(const [index,step] of steps.entries()) {
    const sequence=index+1,card=cardMap.get(step.rfidId);
    if(step.sequence!==undefined&&step.sequence!==sequence) issue('order','Thứ tự bước không hợp lệ.',sequence);
    if(!validUID(step.uid)) issue('uid','UID không phải UINT32.',sequence);
    if(!Number.isInteger(step.action)||!Object.hasOwn(actions,step.action)) issue('action','Mã Action phải từ 1 đến 14.',sequence);
    if(!card||card.factory!==route.factory) issue('foreign','RFID không tồn tại hoặc thuộc nhà máy khác.',sequence);
    else if(card.uid!==step.uid||duplicate.has(card.uid)) issue('binding','UID đã thay đổi hoặc bị trùng.',sequence);
    else if(!card.active) issue('inactive','RFID đang tạm tắt.',sequence);
    const node=card?.nodeId?network.nodes.get(card.nodeId):undefined;
    if(card&&(!node||node.rfid!==step.uid)) issue('graph',
      manualGeometry?'Chưa kiểm chứng hình học. Đường nối RFID chỉ để minh họa.':'RFID chưa có trên Navigation Graph công bố.',
      sequence,manualGeometry&&!card.nodeId?'warning':'error');
    if(manualGeometry&&card&&previousCard&&(!node||!previous)) illustrations.push([invertY(previousCard),invertY(card)]);
    if(node&&previous) {
      const route=findPath(network,previous.id,node.id);
      if(!route) issue('path','Không có đường đi đúng chiều từ '+previous.id+' đến '+node.id+'.',sequence);
      else {
        const points=[];
        for(const segment of route.segments) {
          edgeIds.add(segment.id);
          const count=segment.arc||segment.control?18:segment.via?.length?Math.min(40,segment.via.length+2):1;
          for(let i=0;i<count;i++) points.push(invertY(pointOnSegment(segment,i/count)));
        }
        points.push(invertY(node));
        if(points.length>1) paths.push(points);
      }
    }
    if(node&&!network.links.get(node.id)?.length&&steps.length===1) issue('isolated','RFID không có tuyến đi ra.',sequence,'warning');
    previous=node;
    previousCard=card;
    output.push({...step,cardNumber:card?.cardNumber??step.cardNumber,name:card?.name??step.name,nodeId:node?.id});
  }
  return {issues,paths,illustrations,edgeIds:[...edgeIds],steps:output,canPublish:!issues.some(item=>item.severity==='error')};
}
