import {createCanvas} from '../cad/canvas.js';
import {makeDrawing,point,sub,distance,invertY} from '../cad/model.js';
import {escape as e} from '../ui.js';
import {formatUID} from './model.js';

export function mountProgrammingMap(host,initial,options={}) {
  let model=makeDrawing(initial);
  let hidden=new Set(),layout=model,cards=[],steps=[],paths=[],selected,draft,gesture,position,animation;
  const settings={grid:true,snap:false,graph:true,names:false,numbers:true,uids:false,hex:false};
  host.innerHTML='<div class="program-map-toolbar">'+
    '<button type="button" data-zoom="fit">Vừa khung</button><button type="button" data-zoom="in">+</button><button type="button" data-zoom="out">−</button>'+
    Object.entries({grid:'Lưới',snap:'Bắt lưới',names:'Tên',numbers:'Số thẻ',uids:'UID',hex:'HEX'}).map(([key,label])=>
      '<label><input type="checkbox" data-map-flag="'+key+'"'+(settings[key]?' checked':'')+'>'+label+'</label>').join('')+
    '<details><summary>Layer</summary><div class="program-layers"></div></details></div>'+
    '<div class="cad-stage program-stage"><canvas class="cad-scene" aria-hidden="true"></canvas>'+
      '<canvas class="cad-input" aria-label="Mặt bằng và điểm RFID" tabindex="0"></canvas></div>';
  const layers=host.querySelector('.program-layers');
  function redrawLayers() {
    layers.innerHTML=model.cad.layers.map(layer=>'<label><input type="checkbox" data-map-layer="'+e(layer.id)+'"'+
      (layer.visible&&!hidden.has(layer.id)?' checked':'')+'>'+e(layer.name)+'</label>').join('');
  }
  function updateModel(next) {
    model=makeDrawing(next);
    applyLayers();redrawLayers();
  }
  function applyLayers() {
    layout={...model,cad:{...model.cad,layers:model.cad.layers.map(layer=>({...layer,visible:!hidden.has(layer.id)}))}};
    canvas.setLayout();
  }
  const cardVisible=card=>layout.cad.layers.find(layer=>layer.id===card.layer)?.visible!==false;
  const effective=card=>draft?.id===card.id?{...card,...draft}:card;
  function overlays() {
    const stepsByCard=new Map();
    for(const [index,step] of steps.entries()) {
      if(!stepsByCard.has(step.rfidId)) stepsByCard.set(step.rfidId,[]);
      stepsByCard.get(step.rfidId).push((index+1)+'/'+step.action);
    }
    return {...settings,route:position?{target:position}:undefined,programPaths:paths,programMarkers:cards.filter(cardVisible).map(card=>{
      const value=effective(card),numbers=stepsByCard.get(card.id);
      return {...invertY(value),active:card.active,selected:card.id===selected,highlight:Boolean(numbers),
        label:[numbers?.join(', '),settings.numbers?'#'+card.cardNumber:'',settings.names?card.name:'',
          settings.uids?formatUID(card.uid,settings.hex):''].filter(Boolean).join(' · ')};
    })};
  }
  const canvas=createCanvas(host.querySelector('.program-stage'),()=>layout,overlays);
  const target=canvas.overlay;
  function closest(p) {
    let nearest,range=10/canvas.scale();
    for(const card of cards) if(cardVisible(card)) {
      const delta=distance(p,invertY(effective(card)));
      if(delta<range) {nearest=card;range=delta;}
    }
    return nearest;
  }
  target.addEventListener('wheel',event=>{
    event.preventDefault();canvas.zoom(canvas.position(event),event.deltaY<0?1.16:1/1.16);
  },{passive:false});
  target.oncontextmenu=event=>event.preventDefault();
  target.addEventListener('pointerdown',event=>{
    if(![0,1].includes(event.button)||gesture) return;
    const at=canvas.position(event),p=canvas.world(at);
    gesture={id:event.pointerId,at,last:at,start:p,card:event.button===0&&!event.altKey?closest(p):null,
      pan:event.button===1||event.altKey};
    target.setPointerCapture(event.pointerId);
  });
  target.addEventListener('pointermove',event=>{
    if(!gesture||gesture.id!==event.pointerId) return;
    const at=canvas.position(event);
    if(distance(at,gesture.at)>4) gesture.moved=true;
    if(gesture.pan) {
      const delta=sub(at,gesture.last);
      canvas.pan(delta.x,delta.y);
    } else if(gesture.moved&&gesture.card&&options.onDrag&&
      !layout.cad.layers.find(layer=>layer.id===gesture.card.layer)?.locked) {
      const p=invertY(canvas.world(at)),step=canvas.grid();
      draft={id:gesture.card.id,x:settings.snap?Math.round(p.x/step)*step:p.x,
        y:settings.snap?Math.round(p.y/step)*step:p.y};
      gesture.draggedCard=true;
      canvas.paintOverlay();
    }
    gesture.last=at;
  });
  target.addEventListener('pointerup',event=>{
    if(!gesture||gesture.id!==event.pointerId) return;
    if(gesture.card&&!gesture.pan) {
      if(gesture.draggedCard&&draft&&options.onDrag) options.onDrag(gesture.card,draft);
      else if(!gesture.moved) options.onSelect?.(gesture.card);
    }
    gesture=undefined;
  });
  target.addEventListener('pointercancel',()=>{gesture=undefined;draft=undefined;canvas.paintOverlay();});
  host.addEventListener('change',event=>{
    const flag=event.target.dataset.mapFlag,key=event.target.dataset.mapLayer;
    if(flag) {settings[flag]=event.target.checked;canvas.draw();}
    else if(key) {
      if(event.target.checked) hidden.delete(key);else hidden.add(key);
      applyLayers();
    }
  });
  host.addEventListener('click',event=>{
    const key=event.target.closest('[data-zoom]')?.dataset.zoom;
    if(key==='fit') canvas.fit();
    else if(key) canvas.zoom(null,key==='in'?1.25:.8);
  });
  hidden=new Set(model.cad.layers.filter(layer=>!layer.visible).map(layer=>layer.id));
  redrawLayers();
  function simulate(lines) {
    cancelAnimationFrame(animation);
    if(!lines.length) {position=undefined;canvas.paintOverlay();return;}
    const spans=[];
    let total=0;
    for(const line of lines) for(let i=1;i<line.length;i++) {
      const length=distance(line[i-1],line[i]);
      if(!length) continue;
      spans.push({a:line[i-1],b:line[i],offset:total,length});
      total+=length;
    }
    if(!spans.length) return;
    const duration=Math.min(10000,Math.max(1000,total*10)),start=performance.now();
    function frame(now) {
      const amount=Math.min(1,(now-start)/duration)*total;
      const span=spans.find(item=>amount<=item.offset+item.length)??spans.at(-1);
      const ratio=(amount-span.offset)/span.length;
      position=point(span.a.x+(span.b.x-span.a.x)*ratio,span.a.y+(span.b.y-span.a.y)*ratio);
      canvas.paintOverlay();
      if(amount<total) animation=requestAnimationFrame(frame);
    }
    animation=requestAnimationFrame(frame);
  }
  return {updateModel, cards(value){
    const initial=!cards.length&&value.length>0;
    cards=value;
    if(initial) canvas.fit();
    else canvas.paintOverlay();
  },
    route(value,newPaths){cancelAnimationFrame(animation);position=undefined;steps=value;paths=newPaths;canvas.paintOverlay();},
    select(id){selected=id;if(draft?.id!==id) draft=undefined;canvas.paintOverlay();},
    preview(value){draft=value;canvas.paintOverlay();},
    center(card){canvas.center(invertY(card));},
    simulate,dispose(){cancelAnimationFrame(animation);canvas.dispose();}
  };
}
