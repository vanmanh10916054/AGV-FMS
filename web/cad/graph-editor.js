import {escape as e,option} from '../ui.js';
import {parseUID} from '../programming/model.js';
import {pointOnSegment,segmentLength} from '../geometry.js';
import {hitDistance} from './edit.js';
import {appendRoutes,diagnoseGraph,edgeId,navTypes} from './navigation.js';
import {at,arcThrough,distance,finitePoint,invertY,layerFor,newId,point,round} from './model.js';

const keys={
  RFID:'rfid',WAIT:'wait',CHARGER:'charger',PICKUP:'pickup',DROPOFF:'dropoff',MACHINE:'machine',
  CALLBUTTON:'call',LANECHANGE:'lane',INTERSECTION:'intersection',NODE:'point'
};
const LABELS={ROUTE:'Tuyến AGV',CURVEROUTE:'Tuyến cong',ASROUTE:'Đổi CAD thành tuyến'};
const formField=(label,name,value,type='text',attrs='')=>
  '<label>'+e(label)+'<input type="'+type+'" name="'+name+'" value="'+e(value??'')+'" '+attrs+'></label>';
const num=(label,name,value,attrs='')=>formField(label,name,value,'number','step="any" '+attrs);
const check=(label,name,checked)=>'<label><input type="checkbox" name="'+name+'"'+(checked?' checked':'')+'>'+e(label)+'</label>';
const idPattern=/^[A-Za-z0-9_.-]{1,64}$/;
const toNumber=value=>String(value??'').trim()===''?undefined:Number(value);

export function installGraph(editor,commands) {
  const {q,button,editable,settings,callbacks,layout,canvas,note,layer}=editor;
  let focus,drag;
  q('[data-ribbon=edit]').insertAdjacentHTML('afterend','<div class="cad-toolgroup" data-ribbon="agv">'+
    (editable?Object.entries(LABELS).map(([command,label])=>button(command,label,command)).join('')+
      '<label><span class="sr-only">Đối tượng AGV</span><select id="cad-agv-type">'+Object.entries(keys).map(([command,type])=>option(command,navTypes[type])).join('')+'</select></label>'+
      button('PLACEAGV','Đặt điểm'):'')+button('CHECKGRAPH','Kiểm tra graph')+'</div>');
  q('#cad-extra').insertAdjacentHTML('beforeend','<section><h2>Kiểm tra mạng line</h2><p id="cad-graph-output" class="cad-message muted" aria-live="polite"></p></section>');
  const graphOutput=q('#cad-graph-output');
  const navLayer=node=>node.layer??layerFor[node.type]??'AGV_LINE';
  const unlocked=id=>editable&&layer(id)?.visible!==false&&!layer(id)?.locked;
  const visible=id=>layer(id)?.visible!==false;
  const readFocus=()=>focus?.type==='node'?layout().nodes.find(node=>node.id===focus.id):
      focus?.type==='handle'||focus?.type==='edge'?layout().edges.find((edge,index)=>edgeId(edge,index)===focus.id):undefined;
  const pointNear=(p,tolerance)=>{
    let best,delta=tolerance;
    for(const node of layout().nodes) if(visible(navLayer(node))) {
      const d=distance(invertY(node),p);
      if(d<=delta) {delta=d;best=node;}
    }
    return best;
  };
  function routeNear(p) {
    const byId=new Map(layout().nodes.map(node=>[node.id,node]));
    let best,d=8/canvas.scale();
    for(const [index,edge] of layout().edges.entries()) {
      const a=byId.get(edge.from),b=byId.get(edge.to);
      if(!a||!b) continue;
      let diff;
      if(edge.arc) diff=hitDistance({type:'arc',c:invertY(edge.arc.c),r:edge.arc.r,start:-edge.arc.start,sweep:-edge.arc.sweep},p);
      else if(edge.control) {
        const points=Array.from({length:25},(_,i)=>invertY(pointOnSegment({...edge,a,b},i/24)));
        diff=hitDistance({type:'polyline',points},p);
      } else diff=hitDistance({type:'polyline',points:[invertY(a),...(edge.via??[]).map(invertY),invertY(b)]},p);
      if(diff<=d) {d=diff;best={type:'edge',id:edgeId(edge,index)};}
    }
    return best;
  }
  function special(p) {
    if(!settings.graph) return null;
    const active=readFocus();
    if(focus?.type==='edge'&&active?.control&&unlocked('AGV_LINE')&&distance(invertY(active.control),p)<7/canvas.scale()) return {...focus,type:'handle'};
    const node=pointNear(p,8/canvas.scale());
    if(node) return {type:'node',id:node.id};
    return visible('AGV_LINE')?routeNear(p):null;
  }
  function finish(message) {commands.clear(false);note(message);canvas.draw();}
  function ids(layout) {
    const used=new Set(layout.nodes.map(node=>node.id));let n=1;
    while(used.has('P'+n)) n++;
    return 'P'+n;
  }
  function addNode(type,p) {
    const id=ids(layout());
    const group=layerFor[type];
    if(!unlocked(group)) return note('Mở khóa và hiện layer '+group+' để thêm điểm.');
    if(layout().nodes.length>=5000) return note('Graph giới hạn 5.000 điểm.');
    const node={id,type,layer:group,...invertY(p)};
    if(type==='rfid') node.label='RFID '+id;
    if(type==='call') Object.assign(node,{buttonCode:id,priority:0});
    commands.commit({...layout(),nodes:[...layout().nodes,node]},false);
    focus={id,type:'node'};commands.properties();finish('Đã đặt '+navTypes[type]+' '+id+'.');
  }
  for(const [command,type] of Object.entries(keys)) {
    commands.register(command,{edit:true,prompts:['Vị trí '+navTypes[type]],point:p=>addNode(type,p)});
  }
  commands.register('PLACEAGV',{edit:true,run:()=>commands.run(q('#cad-agv-type').value)});
  function linkPoint(p,curved) {
    if(!unlocked('AGV_LINE')) return note('Mở khóa và hiện layer AGV_LINE.');
    const pending=commands.pending();
    if(curved&&pending.points.length===2) {
      const [from,to]=pending.nodes;
      const a=layout().nodes.find(node=>node.id===from),b=layout().nodes.find(node=>node.id===to);
      const arc=arcThrough(invertY(a),p,invertY(b));
      if(!arc) return note('Chọn một điểm ngoài đường thẳng hoặc dùng ROUTE.');
      return addLink(from,to,{arc:{c:invertY(arc.c),r:arc.r,start:-arc.start,sweep:-arc.sweep}});
    }
    const selected=pointNear(p,12/canvas.scale());
    if(!selected) return note('Chọn một điểm AGV đã có trên bản vẽ.');
    if(pending.nodes?.includes(selected.id)) return note('Điểm đầu và điểm cuối phải khác nhau.');
    if(!curved&&pending.nodes?.length) return addLink(pending.nodes[0],selected.id);
    commands.changePending(data=>{
      data.nodes=[...(data.nodes??[]),selected.id];
      data.points=[...data.points,invertY(selected)];
    });
  }
  function addLink(from,to,geometry={}) {
    if(layout().edges.length>=10000) return note('Graph giới hạn 10.000 tuyến.');
    const id=newId();
    const edge={id,from,to,...geometry,enabled:true,oneWay:false};
    commands.commit({...layout(),edges:[...layout().edges,edge]},false);
    focus={type:'edge',id};commands.properties();finish('Đã tạo tuyến AGV '+from+' → '+to+'.');
  }
  commands.register('ROUTE',{edit:true,prompts:['Chọn điểm đầu','Chọn điểm cuối'],point:p=>linkPoint(p,false)});
  commands.register('CURVEROUTE',{edit:true,prompts:['Chọn điểm đầu','Chọn điểm cuối','Chọn điểm đi qua của cung'],point:p=>linkPoint(p,true)});
  commands.register('ASROUTE',{edit:true,run:()=>{
    if(!unlocked('AGV_LINE')) return note('Mở khóa và hiện layer AGV_LINE.');
    const picked=commands.selected().filter(object=>canvas.visible(object));
    if(!picked.length) return note('Chọn đường CAD, đa tuyến, cung hoặc tròn trước.');
    const result=appendRoutes(layout(),picked,newId);
    if(!result.added) return note('Các đối tượng đã chọn không có đoạn dùng cho tuyến.');
    if(result.layout.nodes.length>5000||result.layout.edges.length>10000) return note('Chuyển đổi vượt giới hạn Navigation Graph.');
    commands.commit(result.layout,false);commands.selectIds([]);
    finish('Đã thêm '+result.added+' đoạn tuyến. Hình CAD gốc được giữ lại.');
  }});
  function graphSelection() {
    const target=readFocus();
    if(!target) return false;
    const side=q('#cad-properties');
    if(focus.type==='node') {
      const enabled=unlocked(navLayer(target));
      const coords=invertY(target);
      let form='<p class="mono muted">'+e(target.id)+'</p><div class="row">'+num('X','x',round(coords.x),'required')+
        num('Y','y',round(coords.y),'required')+'</div>'+
        formField('Tên điểm','label',target.label,'text','maxlength="100"')+
        '<label>Loại điểm<select name="type">'+Object.entries(navTypes).map(([key,label])=>option(key,label)).join('')+'</select></label>'+
        '<div class="row">'+formField('RFID UINT32','rfid',target.rfid,'text','maxlength="10"')+'</div>';
      if(target.type==='call') form+=formField('Mã nút nhấn','buttonCode',target.buttonCode,'text','maxlength="64"')+
        '<label>Điểm gọi<select name="callPoint"><option value="">Chọn điểm AGV</option>'+layout().nodes.filter(node=>node.id!==target.id)
          .map(node=>option(node.id,node.label||node.id)).join('')+'</select></label>'+
        formField('Địa chỉ PLC · khai báo','plcAddress',target.plcAddress,'text','maxlength="64"')+
        num('Độ ưu tiên','priority',target.priority??0,'min="0" max="100"');
      form+='<label>Ghi chú<textarea name="notes" maxlength="500">'+e(target.notes??'')+'</textarea></label>';
      side.innerHTML='<form id="cad-nav-properties"><h3>'+e(navTypes[target.type??'point'])+'</h3><fieldset'+(enabled?'':' disabled')+'>'+
        form+'<div class="row"><button type="submit">Áp dụng</button>'+button('DELETE','Xóa điểm')+'</div></fieldset></form>';
      const fields=q('#cad-nav-properties').elements;
      fields.type.value=target.type??'point';
      if(fields.callPoint) fields.callPoint.value=target.callPoint??'';
    } else {
      const a=layout().nodes.find(node=>node.id===target.from),b=layout().nodes.find(node=>node.id===target.to);
      const length=segmentLength({...target,a,b});
      side.innerHTML='<form id="cad-nav-properties"><h3>Đường line AGV</h3><p>'+e(target.from)+' ↔ '+e(target.to)+' · '+round(length)+' '+layout().cad.unit+
        '</p><fieldset'+(unlocked('AGV_LINE')?'':' disabled')+'>'+num('Tốc độ tối đa (mm/s)','maxSpeed',target.maxSpeed,'min="0.001" max="1000000"')+
        num('Chi phí di chuyển','cost',target.cost,'min="0" max="1000000000"')+
        num('Mã tuyến PLC (tùy chọn)','plcCode',target.plcCode,'min="0" max="4294967295"')+
        '<div class="row">'+check('Cho phép','enabled',target.enabled!==false)+'</div>'+
        '<div class="row"><button type="submit">Áp dụng</button>'+button('DELETE','Xóa tuyến')+'</div></fieldset></form>';
    }
    q('#cad-nav-properties').onsubmit=applyProperties;
    return true;
  }

  function relocated(id,p) {
    const source=layout(),nodes=source.nodes.map(node=>node.id===id?{...node,...invertY(p)}:node);
    const byId=new Map(nodes.map(node=>[node.id,node]));
    const edges=source.edges.map(edge=>{
      if(!edge.arc||(edge.from!==id&&edge.to!==id)) return edge;
      const a=byId.get(edge.from),b=byId.get(edge.to);
      const midpoint=at(edge.arc.c,edge.arc.r,edge.arc.start+edge.arc.sweep/2);
      const arc=arcThrough(a,midpoint,b);
      if(!arc) return {...edge,arc:undefined,control:midpoint};
      return {...edge,arc:{c:arc.c,r:arc.r,start:arc.start,sweep:arc.sweep}};
    });
    return {...source,nodes,edges};
  }
  function applyProperties(event) {
    event.preventDefault();
    const target=readFocus();
    if(!target) return;
    const data=new FormData(event.target);
    const fields=Object.fromEntries(data);
    if(focus.type==='node') {
      if(!unlocked(navLayer(target))) return;
      const p=point(Number(fields.x),Number(fields.y));
      const type=fields.type,rfid=fields.rfid?.trim()?parseUID(fields.rfid):undefined;
      if(!finitePoint(p)||!Object.hasOwn(navTypes,type)||rfid!==undefined&&!Number.isFinite(rfid)) return note('Kiểm tra tọa độ và RFID.');
      if(rfid!==undefined&&layout().nodes.some(node=>node.id!==target.id&&node.rfid===rfid)) return note('Mã RFID đã có tại nhà máy.');
      const destination=type===target.type?navLayer(target):layerFor[type];
      if(!unlocked(destination)) return note('Layer đích cần hiện và mở khóa.');
      const priority=Number(fields.priority??0);
      const buttonCode=(fields.buttonCode??target.buttonCode??target.id).trim();
      if(type==='call'&&(!idPattern.test(buttonCode)||!Number.isInteger(priority)||priority<0||priority>100||
        layout().nodes.some(node=>node.id!==target.id&&node.type==='call'&&node.buttonCode===buttonCode))) {
        return note('Mã nút gọi phải hợp lệ và duy nhất. Ưu tiên là số nguyên 0–100.');
      }
      const next=relocated(target.id,p);
      next.nodes=next.nodes.map(node=>node.id===target.id?{
        ...node,type,layer:destination,rfid,label:fields.label,notes:fields.notes,
        ...(type==='call'?{buttonCode,priority,callPoint:fields.callPoint||undefined,plcAddress:fields.plcAddress??''}:
          {buttonCode:undefined,priority:undefined,callPoint:undefined,plcAddress:undefined})
      }:node);
      commands.commit(next,false);
    } else {
      if(!unlocked('AGV_LINE')) return;
      const cost=toNumber(fields.cost),maxSpeed=toNumber(fields.maxSpeed);
      const plcCode=toNumber(fields.plcCode);
      if(cost!==undefined&&(!Number.isFinite(cost)||cost<0||cost>1e9)||maxSpeed!==undefined&&(!Number.isFinite(maxSpeed)||maxSpeed<=0||maxSpeed>1e6)) return note('Chi phí hoặc tốc độ không hợp lệ.');
      if(plcCode!==undefined&&(!Number.isInteger(plcCode)||plcCode<0||plcCode>4294967295||
        layout().edges.some(edge=>edge!==target&&edge.plcCode===plcCode))) return note('Mã tuyến PLC phải là số nguyên duy nhất.');
      commands.commit({...layout(),edges:layout().edges.map(edge=>edge===target?{...edge,id:focus.id,cost,maxSpeed,plcCode,
        enabled:data.has('enabled')}:edge)},false);
    }
    note('Đã cập nhật thuộc tính.');
  }

  function removeFocus() {
    const target=readFocus();
    if(!target) return false;
    const source=layout();
    if(focus.type==='node') {
      if(!unlocked(navLayer(target))) {note('Layer đang khóa hoặc ẩn.');return true;}
      const removed=new Set(source.edges.flatMap((edge,index)=>edge.from===target.id||edge.to===target.id?[edgeId(edge,index)]:[]));
      commands.commit({...source,nodes:source.nodes.filter(node=>node!==target).map(node=>node.callPoint===target.id?{...node,callPoint:undefined}:node),
        edges:source.edges.flatMap((edge,index)=>removed.has(edgeId(edge,index))?[]:[{...edge,id:edgeId(edge,index)}]),
        ...(source.zones&&{zones:source.zones.map(zone=>({...zone,routes:zone.routes.filter(id=>!removed.has(id))}))})},false);
    } else {
      if(!unlocked('AGV_LINE')) return true;
      const id=focus.id;
      commands.commit({...source,edges:source.edges.flatMap((edge,index)=>edge===target?[]:[{...edge,id:edgeId(edge,index)}]),
        ...(source.zones&&{zones:source.zones.map(zone=>({...zone,routes:zone.routes.filter(route=>route!==id)}))})},false);
    }
    focus=undefined;commands.properties();canvas.paintOverlay();note('Đã xóa đối tượng AGV.');
    return true;
  }

  commands.register('CHECKGRAPH',{run:()=>{
    const {errors,warnings}=diagnoseGraph(layout());
    const message=[...errors,...warnings].join(' ')||'Không phát hiện lỗi kết nối.';
    graphOutput.textContent=message;
    note(message);
  }});

  callbacks.hitSpecial=special;
  callbacks.snapNodes=(p,tolerance)=>settings.graph?layout().nodes.filter(node=>visible(navLayer(node))&&distance(invertY(node),p)<tolerance).map(invertY):[];
  callbacks.overrideProperties=graphSelection;
  callbacks.selection=()=>{focus=undefined;};
  callbacks.selectSpecial=(item,moved)=>{
    const saved=drag;
    focus={...item,type:item.type==='handle'?'edge':item.type};
    if(moved&&saved?.id===item.id) {
      if(item.type==='node') commands.commit(relocated(item.id,saved.p),false);
      else if(item.type==='handle') {
        commands.commit({...layout(),edges:layout().edges.map((edge,index)=>edgeId(edge,index)===item.id?{...edge,control:invertY(saved.p)}:edge)},false);
      }
    }
    drag=undefined;commands.properties();canvas.paintOverlay();
  };
  callbacks.dragSpecial=(item,p)=>{
    const node=layout().nodes.find(node=>node.id===item.id);
    if(item.type==='node'&&node&&unlocked(navLayer(node))||item.type==='handle'&&unlocked('AGV_LINE')) drag={id:item.id,type:item.type,p};
  };
  callbacks.endSpecial=()=>{drag=undefined;};
  callbacks.extraScene=()=>{
    const target=readFocus();
    const moving=drag?.type==='node'?layout().nodes.find(node=>node.id===drag.id):null;
    const activeEdge=focus?.type==='edge'?target:undefined;
    return {selectedNode:moving?{...moving,...invertY(drag.p)}:focus?.type==='node'?target:undefined,
      selectedEdge:drag?.type==='handle'&&activeEdge?{...activeEdge,control:invertY(drag.p)}:activeEdge};
  };
  callbacks.deleteSelection=removeFocus;
}
