import {createRfidPopover,mapPointAnchor} from '../programming/rfid-popover.js';
import {nextCardNumber,parseUID,validUID} from '../programming/model.js';
import {designerDistance,linearStation,nearestLine} from './edit.js';
import {distance,finitePoint,invertY,point,round,unitRatio} from './model.js';

export function physicalStraight(layout) {
  const nodes=new Map(layout.nodes.map(node=>[node.id,node]));
  const paths=layout.cad.entities.filter(entity=>entity.layer==='AGV_LINE'&&['line','polyline'].includes(entity.type));
  const edges=layout.edges.filter(edge=>!edge.arc&&!edge.control&&nodes.has(edge.from)&&nodes.has(edge.to)).map(edge=>({
    points:[nodes.get(edge.from),...(edge.via??[]),nodes.get(edge.to)].map(invertY)
  }));
  return [...paths,...edges].flatMap(path=>path.points.slice(1).flatMap((b,i)=>
    path.bulges?.[i]?[]:[{a:path.points[i],b}]));
}

export function closestStraight(layout,p,tolerance) {
  if(layout.cad.layers.find(layer=>layer.id==='AGV_LINE')?.visible===false) return;
  let closest,d=tolerance;
  for(const segment of physicalStraight(layout)) {
    const placed=nearestLine(p,segment),dist=distance(placed,p);
    if(dist<=d) {closest={...segment,placed};d=dist;}
  }
  return closest;
}

export function installRfidPlacement(editor,commands) {
  const {editable,ctx,q,button,layout,canvas,note,callbacks}=editor;
  if(!editable) return;
  let session,cardList=[],disposed=false,cardsUnit=ctx.state.layout.cad?.unit??'mm',saving=false;
  const popover=createRfidPopover(q('.cad-workbench'),{discard:()=>!saving});
  q('[data-ribbon=draw]').insertAdjacentHTML('beforeend',button('R','Thêm RFID','R · Thêm RFID trên đường AGV'));
  function show(pointValue,segment,api) {
    const token=session,form=document.createElement('form');
    form.id='cad-rfid-form';form.className='rfid-popover-content';
    const toMeters=unitRatio(layout().cad.unit,'m');
    form.innerHTML='<h3>Thêm RFID</h3>'+
      '<label>UID Decimal / HEX<input name="uid" required autocomplete="off"></label>'+
      '<label>X (m)<input name="x" type="number" step="any" value="'+round(pointValue.x*toMeters)+'" required></label>'+
      '<label>Y (m)<input name="y" type="number" step="any" value="'+round(pointValue.y*toMeters)+'" required></label>'+
      (segment?'<label>Khoảng cách từ đầu đoạn (m)<input name="station" type="number" min="0" step="any" max="'+
        round(distance(segment.a,segment.b)*toMeters)+'"></label>':'')+
      '<label>Ghi chú<input name="notes" maxlength="500"></label>'+
      '<div class="route-card-popover-buttons"><button class="primary" type="submit">Lưu RFID</button><button type="button">Hủy</button></div>';
    form.querySelector('[type=button]').onclick=()=>popover.close({focus:true});
    if(!mapPointAnchor(canvas,pointValue)) canvas.center(pointValue);
    popover.show(form,'Thêm RFID',()=>mapPointAnchor(canvas,pointValue),form.elements.uid);
    form.onsubmit=event=>{
      event.preventDefault();
      const submit=form.querySelector('button');
      if(saving) return;
      saving=true;submit.disabled=true;
      void ctx.run(async()=>{
        const data=Object.fromEntries(new FormData(form));
        const uid=parseUID(data.uid);
        if(!validUID(uid)) throw Error('UID phải là UINT32 từ 0 đến 4294967295.');
        const [current,next]=await Promise.all([ctx.api('/rfids'),ctx.api('/rfids-next-number')]);
        if(disposed||session!==token) return;
        const factor=unitRatio('m',layout().cad.unit);
        const target=data.station!==undefined&&data.station!==''?
          linearStation(segment.a,segment.b,designerDistance(data.station,layout().cad.unit)):
          point(Number(data.x)*factor,Number(data.y)*factor);
        if(!finitePoint(target)) throw Error('Tọa độ hoặc khoảng cách dọc đường line không hợp lệ.');
        if(current.some(card=>card.uid===uid)||layout().nodes.some(node=>node.rfid===uid)) throw Error('UID đã tồn tại tại nhà máy.');
        const number=layout().nodes.reduce((next,node)=>Math.max(next,1+(Number(/^R(\d+)$/.exec(node.label??'')?.[1])||0)),Math.max(next,nextCardNumber(current)));
        const storedUnits=unitRatio(layout().cad.unit,ctx.state.layout.cad?.unit??'mm');
        const position=invertY({x:target.x*storedUnits,y:target.y*storedUnits});
        const card=await ctx.api('/rfids','POST',{cardNumber:number,name:'R'+number,uid,...position,notes:data.notes,layer:'RFID'});
        if(disposed) return;
        cardList=[...current,card];cardsUnit=ctx.state.layout.cad?.unit??'mm';canvas.paintOverlay();
        if(session===token) {
          popover.close({force:true,focus:true});
          api.properties();note('Đã lưu '+card.name+' · '+card.uid+' · chọn điểm tiếp theo hoặc ESC.');
        }
      }).finally(()=>{saving=false;submit.disabled=false;});
    };
  }
  commands.register('R',{edit:true,prompts:['Chọn vị trí trên đường AGV hoặc nhập X,Y theo mét.'],
    run(){session=Symbol();},
    cancel(){session=undefined;popover.close({force:true});},
    point(p,api){
      if(popover.open()) return note('Nhập UID và lưu thẻ hiện tại trước khi chọn điểm khác.');
      const segment=closestStraight(layout(),p,18/canvas.scale());
      show(segment?.placed??p,segment,api);
    }
  });
  const previousScene=callbacks.extraScene;
  callbacks.extraScene=()=>{
    const scene=previousScene?.()??{},layer=editor.layer('RFID');
    const factor=unitRatio(cardsUnit,layout().cad.unit);
    return {...scene,programMarkers:layer?.visible===false?[]:cardList.filter(card=>card.active&&!card.nodeId)
      .map(card=>({x:card.x*factor,y:-card.y*factor,active:true,label:card.name}))};
  };
  const previousDispose=callbacks.dispose;
  callbacks.dispose=()=>{disposed=true;popover.close({force:true});previousDispose?.();};
  let revision=ctx.state.rfidRevision;
  const load=()=>ctx.run(async()=>{
    const cards=await ctx.api('/rfids');
    if(!disposed) {cardList=cards;cardsUnit=ctx.state.layout.cad?.unit??'mm';canvas.paintOverlay();}
  });
  const previousState=callbacks.state;
  callbacks.state=state=>{
    previousState?.(state);
    if(revision!==state.rfidRevision) {revision=state.rfidRevision;void load();}
  };
  void load();
}
