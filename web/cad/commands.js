import {escape as e,option} from '../ui.js';
import {add,angle,arcThrough,at,bounds,boxAround,distance,entityBounds,finitePoint,includesBox,invertY,mul,newId,point,round,sub,unitRatio} from './model.js';
import {designerDistance,designerPoint,cutLine,filletLines,hitDistance,intersectsBox,nearestLine,objectSnap,offsetEntity,restrictOrtho,snapModes,transform} from './edit.js';

const draw={
  LINE:['Đường thẳng','L'],POLYLINE:['Đa tuyến','PL'],ARC:['Cung tròn','A'],CIRCLE:['Đường tròn','C'],
  RECTANGLE:['Hình chữ nhật','REC'],DIMENSION:['Kích thước','DIM']
};
const edit={
  MOVE:['Di chuyển','M'],COPY:['Sao chép','CO'],ROTATE:['Xoay','RO'],MIRROR:['Đối xứng','MI'],SCALE:['Tỷ lệ','SC'],
  OFFSET:['Song song','O'],FILLET:['Bo góc','F'],TRIM:['Cắt','TR'],EXTEND:['Kéo dài','EX'],DELETE:['Xóa','E']
};
const aliases=Object.fromEntries(Object.entries({...draw,...edit}).flatMap(([key,[,short]])=>[[key,key],[short,key]]));
Object.assign(aliases,{DEL:'DELETE',PLINE:'POLYLINE',RECTANG:'RECTANGLE',ERASE:'DELETE',U:'UNDO',Z:'FIT',ZE:'FIT',SELECT:'SELECT',ZOOM:'FIT',ZOOMEXTENTS:'FIT'});
const transforms=new Set(['MOVE','COPY','ROTATE','MIRROR','SCALE']);
const modify=new Set(['FILLET','TRIM','EXTEND','OFFSET']);
const commandHelp={
  LINE:['Điểm đầu · nhập X,Y theo m','Điểm tiếp theo · nhập mét, dùng phím mũi tên hoặc chuột · ESC kết thúc'],POLYLINE:['Điểm đầu','Điểm tiếp theo / C để đóng / Enter để kết thúc'],
  MEASURE:['Điểm đầu phép đo','Điểm cuối phép đo'],
  ARC:['Điểm đầu','Điểm đi qua','Điểm cuối'],CIRCLE:['Tâm','Bán kính hoặc điểm trên đường tròn'],
  RECTANGLE:['Góc đầu','Góc đối diện'],DIMENSION:['Điểm đầu','Điểm cuối','Vị trí đường kích thước'],
  MOVE:['Điểm gốc','Điểm đích'],COPY:['Điểm gốc','Điểm đích'],ROTATE:['Tâm xoay','Góc xoay (độ) hoặc điểm hướng'],
  MIRROR:['Điểm đầu trục đối xứng','Điểm cuối trục đối xứng'],SCALE:['Tâm tỷ lệ','Hệ số tỷ lệ hoặc khoảng cách'],
  FILLET:['Bán kính bo (>0)','Chọn đoạn thẳng thứ nhất','Chọn đoạn thẳng thứ hai'],
  TRIM:['Chọn đường/cung biên','Chọn đầu phần đoạn thẳng cần cắt'],EXTEND:['Chọn đường/cung biên','Chọn đầu đoạn thẳng cần kéo dài'],
  OFFSET:['Khoảng cách lệch (>0)','Chọn hình để tạo bản song song','Chọn phía đặt bản song song']
};
const roundPoint=p=>point(round(p.x),round(p.y));
const validShape=entity=>entity?.c?finitePoint(entity.c)&&entity.r>1e-8&&entity.r<=1e9:
  entity?.p?finitePoint(entity.p)&&entity.height>0:entity?.points?.every(finitePoint);
const plural=(n)=>n+' đối tượng';

export function installCommands(editor) {
  const {editable,q,host,button,settings,callbacks,canvas,note,layer,setDrawing,layout,current}=editor;
  let pending,selection=new Set(),undo=[],redo=[],gesture,preview,guide,selectionBox,osnapPoint;
  let modes={endpoint:true,midpoint:true,center:true,intersection:true,nearest:false};
  const commandInput=q('#cad-command-input');
  const extensions=new Map();
  const meters=value=>round(value*unitRatio(layout().cad.unit,'m'))+' m';
  const directions={ArrowRight:0,ArrowUp:Math.PI/2,ArrowLeft:Math.PI,ArrowDown:-Math.PI/2};
  function setDirection(key) {
    if(!pending?.points.length||!['LINE','POLYLINE','ARC'].includes(pending.name)) return false;
    pending.direction=directions[key];
    commandInput.focus();
    return true;
  }
  let previousEntities,entityById=new Map();
  function entities() {return layout().cad.entities;}
  const selected=()=>{
    const current=entities();
    if(current!==previousEntities) {previousEntities=current;entityById=new Map(current.map(entity=>[entity.id,entity]));}
    return [...selection].map(id=>entityById.get(id)).filter(Boolean);
  };
  const available=()=>selected().filter(entity=>canvas.selectable(entity));
  const tool=(id)=>editor.handle(id);
  function commit(next,details=true) {
    undo.push(layout());
    if(undo.length>35) undo.shift();
    redo=[];
    setDrawing(next,true,details);
  }
  const patchEntities=(updated,added=[])=>{
    if(![...updated.values(),...added].filter(Boolean).every(validShape)) return note('Hình học vượt phạm vi tọa độ của bản vẽ.');
    const next=entities().map(entity=>updated.has(entity.id)?updated.get(entity.id):entity).filter(Boolean).concat(added);
    if(next.length>20000) return note('Bản vẽ giới hạn 20.000 đối tượng CAD.');
    commit({...layout(),cad:{...layout().cad,entities:next}},false);
    return true;
  };
  function history(direction) {
    const source=direction<0?undo:redo, target=direction<0?redo:undo;
    if(!source.length) return note(direction<0?'Hết bước hoàn tác.':'Hết bước làm lại.');
    target.push(layout());
    clear(false);selection.clear();
    setDrawing(source.pop(),true);
    note(direction<0?'Đã hoàn tác.':'Đã làm lại.');
    callbacks.selection?.(selection);
  }
  function clear(show=true) {
    pending?.extension?.cancel?.();
    pending=undefined;gesture=undefined;preview=undefined;guide=undefined;
    selectionBox=undefined;osnapPoint=undefined;
    if(show) note('Chọn đối tượng hoặc nhập lệnh. Shift để thêm/bớt lựa chọn.');
    for(const element of host.querySelectorAll('[data-cmd]')) element.classList.remove('active');
    canvas.draw();
  }
  function say() {
    if(!pending) return;
    const {name,points=[],picks=[],value}=pending;
    const prompts=commandHelp[name]??pending.prompts??[];
    const index=modify.has(name)?picks.length+(value!==undefined?1:0):Math.min(points.length,prompts.length-1);
    note(name+' · '+(prompts[index]??'Chọn điểm hoặc nhập giá trị.')+
      (name==='LINE'&&pending.total!==undefined?' · Tổng '+meters(pending.total):''));
  }
  function selectIds(ids,extend=false) {
    if(!extend) selection.clear();
    for(const id of ids) {
      if(extend&&selection.has(id)) selection.delete(id);
      else selection.add(id);
    }
    callbacks.selection?.(selection);
    properties();
    canvas.paintOverlay();
  }
  function hit(p,includeLocked=false) {
    const tolerance=8/canvas.scale();
    let best,minimum=tolerance;
    for(const entity of canvas.search(boxAround(p,tolerance))) {
      if(!(includeLocked?canvas.visible(entity):canvas.selectable(entity))) continue;
      const relative=hitDistance(entity,p);
      if(relative<=minimum) {best=entity;minimum=relative;}
    }
    return best;
  }
  function snap(p,origin=pending?.points?.at(-1)) {
    const tolerance=10/canvas.scale();
    const graph=callbacks.snapNodes?.(p,tolerance)??[];
    const target=settings.osnap?objectSnap(p,canvas.search(boxAround(p,tolerance)).filter(canvas.visible),tolerance,modes,graph):null;
    osnapPoint=target??undefined;
    if(target) return settings.ortho&&origin&&['LINE','POLYLINE'].includes(pending?.name)?restrictOrtho(origin,target):target;
    const step=canvas.grid();
    const next=settings.snap?point(round(Math.round(p.x/step)*step),round(Math.round(p.y/step)*step)):p;
    return settings.ortho&&origin?restrictOrtho(origin,next):next;
  }
  function shape(name,points) {
    const [a,b,c]=points;
    if(name==='ARC') {
      const arc=arcThrough(a,b,c);
      return arc?{type:'arc',...arc}:null;
    }
    if(name==='CIRCLE') {
      const r=typeof b==='number'?b:distance(a,b);
      return r>1e-8?{type:'circle',c:a,r}:null;
    }
    if(name==='RECTANGLE') {
      if(Math.abs(a.x-b.x)<1e-8||Math.abs(a.y-b.y)<1e-8) return null;
      return {type:'rectangle',closed:true,points:[a,point(b.x,a.y),b,point(a.x,b.y)]};
    }
    if(name==='DIMENSION') {
      return distance(a,b)>1e-8?{type:'dimension',points:[a,b,c]}:null;
    }
    if(points.length<2||!points.some(p=>distance(a,p)>1e-8)) return null;
    return {type:name==='LINE'?'line':'polyline',points};
  }
  function create(entity) {
    if(!entity) return note('Hình học không hợp lệ. Kiểm tra các điểm hoặc bán kính.');
    const destination=pending?.name==='DIMENSION'?'DIMENSION':current();
    const layerItem=layer(destination);
    if(!layerItem?.visible||layerItem.locked) return note('Chọn layer đang hiện và mở khóa để vẽ.');
    const added={...entity,id:newId(),layer:destination};
    if(!patchEntities(new Map(),[added])) return;
    if(pending?.name==='LINE') {
      const length=distance(...entity.points);
      pending.points=[entity.points[1]];pending.total=(pending.total??0)+length;
      preview=guide=undefined;canvas.draw();
      note('LINE · Đoạn '+meters(length)+' · Tổng '+meters(pending.total)+' · nhập đoạn tiếp hoặc ESC.');
      return true;
    }
    selectIds([added.id]);clear(false);
    note(entity.type==='arc'?'ARC · R '+meters(entity.r)+' · Góc '+round(entity.sweep*180/Math.PI)+
      '° · Cung '+meters(Math.abs(entity.sweep)*entity.r):'Đã vẽ '+entity.type.toUpperCase()+'.');
    return true;
  }
  function modeProperties() {
    return '<details><summary>Chế độ Osnap</summary><div class="checks">'+Object.entries(snapModes).map(([key,label])=>
      '<label><input type="checkbox" data-osnap="'+key+'"'+(modes[key]?' checked':'')+'>'+label+'</label>').join('')+'</div></details>';
  }
  function properties() {
    if(callbacks.overrideProperties?.()) return;
    const list=selected();
    const side=q('#cad-properties');
    if(!list.length) {
      side.innerHTML='<p class="muted">'+(editable?'Chọn hình CAD hoặc điểm AGV trên bản vẽ.':'Tài khoản hiện chỉ có quyền xem.')+'</p>'+modeProperties();
      return;
    }
    const entity=list[0],box=entityBounds(entity);
    side.innerHTML='<p><strong>'+e(list.length===1?entity.type.toUpperCase():plural(list.length))+'</strong></p>'+
      (list.length===1?'<p class="mono muted">'+e(entity.id.slice(0,12))+'</p><p>X '+round(box.minX)+' → '+round(box.maxX)+
      '<br>Y '+round(box.minY)+' → '+round(box.maxY)+'</p>':'')+
      (entity.type==='line'&&list.length===1?'<p>Góc '+round(angle(...entity.points)*180/Math.PI)+'°</p><label>Chiều dài (m)'+
        '<input id="cad-line-length" type="number" min="0.000001" step="any" value="'+round(distance(...entity.points)*unitRatio(layout().cad.unit,'m'))+
        '"'+(available().length?'':' disabled')+'></label>':'')+
      (entity.type==='arc'&&list.length===1?'<p>R '+meters(entity.r)+' · '+round(entity.sweep*180/Math.PI)+'° · '+meters(entity.r*Math.abs(entity.sweep))+'</p>':'')+
      (editable?'<label>Layer của đối tượng<select id="cad-object-layer">'+layout().cad.layers.filter(item=>item.visible&&!item.locked||item.id===entity.layer)
        .map(item=>option(item.id,item.name)).join('')+'</select></label>':'')+modeProperties();
    const field=q('#cad-object-layer');
    const lengthField=q('#cad-line-length');
    if(lengthField) lengthField.onchange=()=>{
      if(!available().length||!lengthField.reportValidity()) return;
      const [a,b]=entity.points;
      patchEntities(new Map([[entity.id,{...entity,points:[a,roundPoint(at(a,designerDistance(lengthField.value,layout().cad.unit),angle(a,b))) ]}]]));
    };
    if(field) {
      field.value=entity.layer;
      field.onchange=()=>{
        const destination=layer(field.value);
        if(!destination||destination.locked||!destination.visible) return;
        patchEntities(new Map(available().map(entity=>[entity.id,{...entity,layer:destination.id}])));
      };
    }
  }
  function transformSelection(base,to,value) {
    const {name}=pending;
    let fn,scale=1,flip=false;
    if(name==='MOVE'||name==='COPY') fn=p=>add(p,sub(to,base));
    if(name==='ROTATE') {
      const a=Number.isFinite(value)?value*Math.PI/180:angle(base,to);
      fn=p=>at(base,distance(base,p),angle(base,p)+a);
    }
    if(name==='SCALE') {
      scale=Number.isFinite(value)?value:distance(base,to);
      if(!(scale>0&&scale<=1e6)) return note('Hệ số tỷ lệ phải lớn hơn 0.');
      fn=p=>add(base,mul(sub(p,base),scale));
    }
    if(name==='MIRROR') {
      if(distance(base,to)<1e-8) return note('Hai điểm trục phải khác nhau.');
      fn=p=>sub(mul(nearestLine(p,{a:base,b:to},true),2),p);
      flip=true;
    }
    const originals=available();
    const transformed=originals.map(entity=>transform(entity,fn,scale,flip));
    if(name==='COPY') {
      const instances=transformed.map(entity=>({...entity,id:newId()}));
      if(!patchEntities(new Map(),instances)) return;
      selectIds(instances.map(entity=>entity.id));
    } else if(!patchEntities(new Map(transformed.map(entity=>[entity.id,entity])))) return;
    clear(false);note('Đã thực hiện '+name+' cho '+plural(originals.length)+'.');
  }
  function modifyAt(p) {
    const {name,picks,value}=pending;
    if((name==='FILLET'||name==='OFFSET')&&value===undefined) return note('Nhập '+(name==='FILLET'?'bán kính.':'khoảng cách.'));
    if(name==='OFFSET'&&picks.length===1) {
      const entity=offsetEntity(picks[0].entity,p,value);
      if(!entity) return note('Không thể offset hình đã chọn với khoảng cách này.');
      const instance={...entity,id:newId()};
      if(!patchEntities(new Map(),[instance])) return;
      selectIds([instance.id]);clear(false);note('Đã tạo đường song song.');
      return;
    }
    const entity=hit(p,name==='TRIM'||name==='EXTEND'?picks.length===0:false);
    if(!entity||picks.some(pick=>pick.entity.id===entity.id)) return note('Chọn một hình khác gần con trỏ.');
    if(name==='FILLET'&&entity.type!=='line') return note('FILLET cần hai đoạn thẳng.');
    picks.push({entity,p});
    if(picks.length===1) return say();
    if(name==='FILLET') {
      const result=filletLines(picks[0],picks[1],value);
      if(!result) {picks.pop();return note('Bán kính hoặc hai đoạn không tạo được tiếp tuyến. Chọn đoạn khác.');}
      const arc={...result.arc,id:newId(),layer:result.a.layer};
      if(!patchEntities(new Map([[result.a.id,result.a],[result.b.id,result.b]]),[arc])) return;
      selectIds([arc.id]);
    } else {
      const updated=cutLine(entity,p,picks[0].entity,name==='EXTEND');
      if(!updated) {picks.pop();return note('Không tìm được giao điểm hợp lệ ở đầu đoạn đã chọn.');}
      if(!patchEntities(new Map([[entity.id,updated]]))) return;
      selectIds([entity.id]);
    }
    clear(false);note('Đã thực hiện '+name+'.');
  }

  function atPoint(p) {
    if(!pending||!finitePoint(p)) return;
    const {name,points}=pending;
    if(pending.extension) return pending.extension.point?.(p,api);
    if(modify.has(name)) return modifyAt(p);
    if(transforms.has(name)&&points.length===1) return transformSelection(points[0],p);
    if(name==='MEASURE'&&points.length) {
      const start=points[0];clear(false);
      return note('Khoảng cách '+meters(distance(start,p))+' · Góc '+round(angle(start,p)*180/Math.PI)+'°.');
    }
    points.push(p);
    const need={LINE:2,ARC:3,CIRCLE:2,RECTANGLE:2,DIMENSION:3};
    if(points.length===need[name]) {
      const entity=shape(name,points);
      if(!entity) {points.pop();return note('Chọn điểm khác để tạo '+name+'.');}
      create(entity);
    } else say();
  }

  function run(name) {
    const normalized=aliases[name]??name;
    if(normalized==='SELECT') {clear();return;}
    if(['FIT','PLUS','MINUS','FULL','LEFT','RIGHT','UNIT'].includes(normalized)) return tool(normalized);
    if(normalized==='UNDO'||normalized==='REDO') {
      if(editable) history(normalized==='UNDO'?-1:1);
      return;
    }
    const extension=extensions.get(normalized);
    if(extension&&!extension.point) {
      if(extension.edit&&!editable) return note('Cần quyền thiết kế để dùng lệnh này.');
      return extension.run(api);
    }
    if(!editable&&normalized!=='MEASURE'&&(!extension||extension.edit)) return note('Tài khoản hiện chỉ có quyền xem.');
    if(normalized==='DELETE') {
      const items=available();
      if(!items.length&&callbacks.deleteSelection?.()) return;
      if(!items.length) return note('Chọn đối tượng có layer đang mở khóa.');
      if(patchEntities(new Map(items.map(entity=>[entity.id,null])))) {
        selectIds([]);clear(false);note('Đã xóa '+plural(items.length)+'.');
      }
      return;
    }
    if(!commandHelp[normalized]&&!extension) return note('Lệnh không nhận dạng: '+name+'.');
    if(transforms.has(normalized)&&!available().length) return note('Chọn một hoặc nhiều hình CAD trước khi '+normalized+'.');
    if(draw[normalized]&&normalized!=='DIMENSION'&&(!layer(current())?.visible||layer(current())?.locked)) {
      return note('Chọn layer đang hiện và mở khóa để vẽ.');
    }
    clear(false);
    pending={name:normalized,points:[],picks:[],extension,prompts:extension?.prompts};
    if(!transforms.has(normalized)) selectIds([]);
    extension?.run?.(api);
    for(const item of host.querySelectorAll('[data-cmd="'+normalized+'"]')) item.classList.add('active');
    say();
  }
  function enter(value) {
    const trimmed=value.trim();
    const command=trimmed.toUpperCase();
    if(pending?.name==='POLYLINE'&&(!command||command==='C'||command==='CLOSE')) {
      const closed=Boolean(command);
      if(pending.points.length<(closed?3:2)) return note('Cần ít nhất '+(closed?'ba':'hai')+' điểm.');
      return create({...shape('POLYLINE',pending.points),closed});
    }
    if(pending?.extension?.enter?.(trimmed,api)) return;
    if(pending?.name==='LINE'&&!command&&pending.points.length) return clear();
    if(!command) return;
    if(aliases[command]||extensions.has(command)||['UNDO','REDO','FIT','FULL','SELECT'].includes(command)) return run(command);
    if(!pending) return run(command);
    if(modify.has(pending.name)&&['OFFSET','FILLET'].includes(pending.name)&&pending.value===undefined) {
      const value=designerDistance(trimmed,layout().cad.unit);
      if(!(value>0&&Number.isFinite(value))) return note('Nhập khoảng cách hoặc bán kính lớn hơn 0.');
      pending.value=value;return say();
    }
    const origin=pending.points.at(-1);
    if(pending.name==='ARC'&&origin&&pending.points.length===1) {
      const numeric=/^([^;]+);\s*([+-]?(?:\d+\.?\d*|\.\d+))$/.exec(trimmed);
      if(numeric) {
        const r=designerDistance(numeric[1],layout().cad.unit),sweep=Number(numeric[2])*Math.PI/180;
        if(!(r>0&&Math.abs(sweep)>1e-8&&Math.abs(sweep)<Math.PI*2)) return note('Nhập bán kính và góc hợp lệ, ví dụ 1.5m;90.');
        const direction=pending.direction??(editor.cursor()&&distance(origin,editor.cursor())>1e-8?angle(origin,editor.cursor()):0);
        const start=direction-Math.sign(sweep)*Math.PI/2;
        return create({type:'arc',c:roundPoint(at(origin,r,start+Math.PI)),r,start,sweep});
      }
    }
    if(origin&&Number.isFinite(Number(trimmed))) {
      const value=Number(trimmed);
      if(pending.name==='CIRCLE') return create(shape('CIRCLE',[origin,designerDistance(trimmed,layout().cad.unit)]));
      if(['ROTATE','SCALE'].includes(pending.name)) return transformSelection(origin,undefined,value);
    }
    const length=designerDistance(trimmed,layout().cad.unit);
    if(pending.name==='CIRCLE'&&origin&&Number.isFinite(length)) return create(shape('CIRCLE',[origin,length]));
    const cursor=origin&&pending.direction!==undefined?at(origin,1,pending.direction):editor.cursor();
    let p=designerPoint(trimmed,layout().cad.unit,origin,cursor,settings.ortho);
    if(p&&origin&&settings.ortho&&['LINE','POLYLINE'].includes(pending.name)) p=restrictOrtho(origin,p);
    if(!p) return note('Dùng X,Y, @dX,dY, @dài<góc hoặc nhập giá trị theo lệnh.');
    atPoint(p);
  }

  callbacks.scene=()=>{
    const items=selected();
    const entityPreview=gesture?.hidden&&gesture.delta?items.map(entity=>
      gesture.hidden.has(entity.id)?transform(entity,p=>add(p,gesture.delta)):entity):items;
    return {selected:entityPreview,preview,guide,box:selectionBox,osnapPoint,excluded:gesture?.hidden, ...callbacks.extraScene?.()};
  };
  callbacks.commit=commit;
  callbacks.changed=()=>properties();
  callbacks.command=run;
  callbacks.enter=enter;
  callbacks.active=()=>Boolean(pending);
  callbacks.down=press=>{
    if(pending) return;
    const special=callbacks.hitSpecial?.(press.world);
    gesture={hit:special?null:hit(press.world),special,anchor:press.raw,world:press.world};
  };
  callbacks.move=(raw,p,press)=>{
    if(pending) {
      const snapped=snap(p);
      const points=[...pending.points,snapped];
      const last=pending.points.at(-1);
      preview=undefined;guide=undefined;
      if(pending.name==='ARC'&&points.length===3) preview=shape('ARC',points);
      if(pending.name==='RECTANGLE'&&points.length===2) preview=shape('RECTANGLE',points);
      if(pending.name==='CIRCLE'&&points.length===2) preview=shape('CIRCLE',points);
      if(pending.name==='DIMENSION'&&points.length===3) preview=shape('DIMENSION',points);
      if(last&&!preview) guide=[last,snapped];
      if(last&&['LINE','MEASURE'].includes(pending.name)) note(pending.name+' · '+meters(distance(last,snapped))+
        (pending.name==='LINE'?' · Tổng '+meters((pending.total??0)+distance(last,snapped)):''));
      return;
    }
    if(!gesture||!press||distance(raw,gesture.anchor)<4&&!gesture.moved) return;
    if(!gesture.moved) {
      gesture.moved=true;
      if(gesture.hit&&editable) {
        if(!selection.has(gesture.hit.id)) selectIds([gesture.hit.id],press.shift);
        gesture.hidden=new Set(available().map(entity=>entity.id));canvas.draw();
      }
    }
    if(gesture.hit&&editable) gesture.delta=sub(snap(p,gesture.world),gesture.world);
    else if(gesture.special&&editable) callbacks.dragSpecial?.(gesture.special,snap(p,gesture.world));
    else selectionBox={a:gesture.anchor,b:raw};
  };
  callbacks.up=(raw,p,press,cancelled)=>{
    if(cancelled) {
      callbacks.endSpecial?.(true);
      gesture=undefined;selectionBox=undefined;preview=undefined;guide=undefined;canvas.draw();return;
    }
    if(pending) {
      atPoint(modify.has(pending.name)?p:snap(p));
      return;
    }
    if(!gesture) return;
    const {hit:clicked,special,moved,anchor,delta,hidden}=gesture;
    gesture=undefined;selectionBox=undefined;
    if(moved&&hidden&&delta) {
      if(distance(delta,point(0,0))>1e-8) {
        const changed=available().map(entity=>transform(entity,p=>roundPoint(add(p,delta))));
        patchEntities(new Map(changed.map(entity=>[entity.id,entity])));
      }
    } else if(special) {
      selectIds([]);callbacks.selectSpecial?.(special,moved);
    } else if(moved) {
      const window=bounds([canvas.world(anchor),p]);
      const crossing=raw.x<anchor.x;
      const matches=canvas.search(window).filter(entity=>canvas.selectable(entity)&&
        (crossing?intersectsBox(entity,window):includesBox(window,entityBounds(entity))));
      selectIds(matches.map(entity=>entity.id),press.shift);
      note(plural(selection.size)+' · '+(crossing?'Crossing':'Window'));
    } else selectIds(clicked?[clicked.id]:[],press.shift);
    canvas.draw();
  };
  callbacks.key=event=>{
    if(event.key==='Escape') {event.preventDefault();clear();selectIds([]);canvas.overlay.focus();return;}
    const inField=event.target.closest('input,select,textarea');
    if(Object.hasOwn(directions,event.key)&&(!inField||event.target===commandInput)&&setDirection(event.key)) {
      event.preventDefault();return;
    }
    if(inField&&event.target!==commandInput) return;
    if(event.key==='Delete') {event.preventDefault();run('DELETE');}
    else if(event.ctrlKey&&event.key.toLowerCase()==='s') {event.preventDefault();run('SAVE');}
    else if(event.ctrlKey&&event.key==='0') {event.preventDefault();run('FULL');}
    else if(event.ctrlKey&&event.key.toLowerCase()==='z') {event.preventDefault();run(event.shiftKey?'REDO':'UNDO');}
    else if(event.ctrlKey&&event.key.toLowerCase()==='y') {event.preventDefault();run('REDO');}
    else if(event.key==='F8'||event.key==='F7'||event.key==='F9'||event.key==='F3') {
      event.preventDefault();
      q('[data-mode='+({F8:'ortho',F7:'grid',F9:'snap',F3:'osnap'}[event.key])+']').click();
    } else if(event.key==='Enter'&&pending?.name==='POLYLINE') {event.preventDefault();enter('');}
    else if(!inField&&event.key.length===1&&!event.ctrlKey&&!event.altKey&&!event.metaKey) {
      event.preventDefault();commandInput.focus();commandInput.value=event.key;
    }
  };
  host.addEventListener('change',event=>{
    if(event.target.dataset.osnap) modes={...modes,[event.target.dataset.osnap]:event.target.checked};
  });

  const renderGroup=(list)=>Object.entries(list).map(([name,[label,short]])=>button(name,label,name+' · '+short)).join('');
  if(editable) {
    q('[data-ribbon=draw]').innerHTML=renderGroup(draw);
    q('[data-ribbon=edit]').innerHTML=button('UNDO','Hoàn tác')+button('REDO','Làm lại')+renderGroup(edit);
    q('.cad-tools').insertAdjacentHTML('beforeend',button('SELECT','SEL','Chọn đối tượng')+
      Object.entries({...draw,...edit}).map(([name,[label,short]])=>button(name,short,label+' · '+name)).join(''));
    q('.cad-status').insertAdjacentHTML('beforeend','<div class="cad-directions" aria-label="Hướng vẽ">'+
      Object.entries({ArrowLeft:'←',ArrowUp:'↑',ArrowDown:'↓',ArrowRight:'→'}).map(([key,glyph])=>
        '<button type="button" data-draw-direction="'+key+'" aria-label="Hướng '+glyph+'">'+glyph+'</button>').join('')+'</div>');
    q('.cad-directions').onclick=event=>{
      const key=event.target.dataset.drawDirection;
      if(key&&!setDirection(key)) note('Chọn điểm đầu của LINE, POLYLINE hoặc ARC để chọn hướng.');
    };
  }
  q('[data-ribbon=draw]').insertAdjacentHTML('beforeend',button('MEASURE','Đo khoảng cách'));
  const api={run,clear,commit,properties,selected,selectIds,patchEntities,atPoint,
    pending:()=>pending,changePending(fn){if(pending){fn(pending);say();}},
    register(name,definition){extensions.set(name,definition);},
    reset(){undo=[];redo=[];clear(false);selectIds([]);}
  };
  properties();
  return api;
}
