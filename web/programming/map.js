import {createCanvas} from '../cad/canvas.js';
import {makeDrawing,point,sub,distance,invertY,unitRatio} from '../cad/model.js';
import {escape as e} from '../ui.js';
import {formatUID} from './model.js';
import {mapPointAnchor} from './rfid-popover.js';
import {mergeReference,nearestReference} from '../cad/reference.js';
import {objectSnap,snapModes} from '../cad/edit.js';

export function mountProgrammingMap(host,initial,options={}) {
  let model=makeDrawing(initial);
  let hidden=new Set(),layout=model,cards=[],rfidOverlayIds=new Set(),steps=[],paths=[],selected,draft,gesture,position,animation,reference;
  let simulation,candidatePaths=[],realtime=[],illustrations=[],verifiedPaths=[],highlights=new Set(),referenceVisibility=new Map();
  const settings={grid:true,snap:false,osnap:'',graph:true,names:false,numbers:true,uids:false,hex:false};
  host.innerHTML='<div class="program-map-toolbar">'+
    '<div class="map-controls" role="group" aria-label="Khung bản đồ">'+
    '<button type="button" data-zoom="fit">Vừa khung</button>'+
    '<button type="button" class="map-zoom-button" data-zoom="in" aria-label="Phóng to">+</button>'+
    '<button type="button" class="map-zoom-button" data-zoom="out" aria-label="Thu nhỏ">−</button>'+
    '<button type="button" data-map-grid aria-pressed="true">Lưới</button>'+
    '<button type="button" data-map-full aria-pressed="false">Toàn màn hình</button></div>'+
    '<div class="map-controls" role="group" aria-label="Hiển thị bản đồ">'+
    Object.entries({snap:'Bắt lưới',names:'Tên',numbers:'Số thẻ',uids:'UID',hex:'HEX'}).map(([key,label])=>
      '<label><input type="checkbox" data-map-flag="'+key+'"'+(settings[key]?' checked':'')+'>'+label+'</label>').join('')+
    '<label>Object Snap<select data-map-osnap><option value="">Tắt</option>'+
    Object.entries(snapModes).filter(([id])=>id!=='center').map(([id,label])=>'<option value="'+id+'">'+label+'</option>').join('')+
    '</select></label><details><summary>Layer</summary><div class="program-layers"></div></details></div></div>'+
    '<div class="cad-stage program-stage"><canvas class="cad-scene" aria-hidden="true"></canvas>'+
      '<canvas class="cad-input" aria-label="Mặt bằng và điểm RFID" tabindex="0"></canvas></div>';
  host.classList.add('map-shell');
  const full=host.querySelector('[data-map-full]');
  function toggleFull() {
    const active=host.classList.toggle('map-expanded');full.textContent=active?'Thoát toàn màn hình':'Toàn màn hình';
    full.setAttribute('aria-pressed',String(active));
  }
  full.onclick=toggleFull;
  host.addEventListener('keydown',event=>{if(event.key==='Escape'&&host.classList.contains('map-expanded'))toggleFull();});
  const layers=host.querySelector('.program-layers');
  function redrawLayers() {
    layers.innerHTML=layout.cad.layers.map(layer=>'<label><input type="checkbox" data-map-layer="'+e(layer.id)+'"'+
      (layer.visible&&!hidden.has(layer.id)?' checked':'')+'>'+e(layer.name)+'</label>').join('');
  }
  function updateModel(next) {
    model=makeDrawing(next);
    applyLayers();redrawLayers();
  }
  function applyLayers() {
    const combined=mergeReference(model,reference);
    layout={...combined,cad:{...combined.cad,layers:combined.cad.layers.map(layer=>({...layer,
      visible:layer.id.startsWith('REF:')?(referenceVisibility.get(layer.id)??layer.visible):!hidden.has(layer.id)}))}};
    canvas.setLayout();
  }
  const cardVisible=card=>layout.cad.layers.find(layer=>layer.id===card.layer)?.visible!==false;
  const effective=card=>draft?.id===card.id?{...card,...draft}:card;
  function overlays() {
    const stepsByCard=new Map();
    for(const [index,step] of steps.entries()) {
      if(!stepsByCard.has(step.rfidId)) stepsByCard.set(step.rfidId,[]);
      stepsByCard.get(step.rfidId).push((index+1)+'/'+(step.action??'—'));
    }
    return {...settings,arrows:false,reference,rfidOverlayIds,
      vehicles:layout.cad.layers.find(layer=>layer.id==='AGV_REALTIME')?.visible===false?[]:realtime,
      illustrationPaths:illustrations,verifiedPaths,candidatePaths,directions:options.directions,
      route:position?{target:position}:undefined,
      programPaths:paths,programMarkers:cards.filter(cardVisible).map(card=>{
      const value=effective(card),numbers=stepsByCard.get(card.id);
      return {...invertY(value),active:card.active,selected:card.id===selected,highlight:Boolean(numbers)||highlights.has(card.uid),
        label:[numbers?.join(', '),settings.numbers?'#'+card.cardNumber:'',settings.names?card.name:'',
          settings.uids?formatUID(card.uid,settings.hex):''].filter(Boolean).join(' · ')};
    })};
  }
  const canvas=createCanvas(host.querySelector('.program-stage'),()=>layout,overlays);
  const target=canvas.overlay;
  function snap(p) {
    if(settings.osnap) {
      const tolerance=12/canvas.scale();
      const features=reference?.kind==='dxf'?nearestReference(canvas,p,tolerance,reference.meta.agvLayer):
        canvas.search({minX:p.x-tolerance,minY:p.y-tolerance,maxX:p.x+tolerance,maxY:p.y+tolerance})
          .filter(entity=>entity.layer==='AGV_LINE'&&canvas.visible(entity));
      const found=objectSnap(p,features.slice(0,64),tolerance,{[settings.osnap]:true});
      if(found) return invertY(found);
    }
    const q=invertY(p),step=canvas.grid();
    const snapped=options.onSnap?.(q,15/canvas.scale());
    if(snapped&&snapped!==q) return snapped;
    return settings.snap?point(Math.round(q.x/step)*step,Math.round(q.y/step)*step):q;
  }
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
    gesture={id:event.pointerId,at,last:at,start:p,card:event.button===0&&!event.altKey&&!options.placing?.()?closest(p):null,
      pan:event.button===1||event.altKey,touchPan:options.touchPan&&event.pointerType==='touch'};
    target.setPointerCapture(event.pointerId);
  });
  target.addEventListener('pointermove',event=>{
    if(!gesture||gesture.id!==event.pointerId) return;
    const at=canvas.position(event);
    if(distance(at,gesture.at)>4) gesture.moved=true;
    if(gesture.pan||gesture.touchPan&&gesture.moved&&(!gesture.card||!options.onDrag)) {
      const delta=sub(at,gesture.last);
      canvas.pan(delta.x,delta.y);
    } else if(gesture.moved&&gesture.card&&options.onDrag&&
      !layout.cad.layers.find(layer=>layer.id===gesture.card.layer)?.locked) {
      draft={id:gesture.card.id,...snap(canvas.world(at))};
      gesture.draggedCard=true;
      canvas.paintOverlay();
    }
    gesture.last=at;
  });
  target.addEventListener('pointerup',event=>{
    if(!gesture||gesture.id!==event.pointerId) return;
    const vehicle=!gesture.moved&&!gesture.pan&&options.onVehicle&&
      realtime.find(item=>distance(item,gesture.start)<=12/canvas.scale());
    if(vehicle) options.onVehicle(vehicle.id);
    else if(gesture.card&&!gesture.pan&&options.onSelect) {
      if(gesture.draggedCard&&draft&&options.onDrag) options.onDrag(gesture.card,draft);
      else if(!gesture.moved) options.onSelect?.(gesture.card);
    } else if(!gesture.moved&&!gesture.pan&&event.button===0) {
      options.onPoint?.(snap(gesture.start));
    }
    gesture=undefined;
  });
  target.addEventListener('pointercancel',()=>{gesture=undefined;draft=undefined;canvas.paintOverlay();});
  host.addEventListener('change',event=>{
    if('mapOsnap' in event.target.dataset) settings.osnap=event.target.value;
    const flag=event.target.dataset.mapFlag,key=event.target.dataset.mapLayer;
    if(flag) {settings[flag]=event.target.checked;canvas.draw();}
    else if(key) {
      if(key.startsWith('REF:')) referenceVisibility.set(key,event.target.checked);
      else if(event.target.checked) hidden.delete(key);else hidden.add(key);
      applyLayers();
    }
  });
  host.addEventListener('click',event=>{
    const toggle=event.target.closest('[data-map-grid]');
    if(toggle) {
      settings.grid=!settings.grid;
      toggle.setAttribute('aria-pressed',String(settings.grid));canvas.draw();
    }
    const key=event.target.closest('[data-zoom]')?.dataset.zoom;
    if(key==='fit') canvas.fit();
    else if(key) canvas.zoom(null,key==='in'?1.25:.8);
  });
  hidden=new Set(model.cad.layers.filter(layer=>!layer.visible).map(layer=>layer.id));
  redrawLayers();
  function stop(){cancelAnimationFrame(animation);simulation=undefined;position=undefined;canvas.paintOverlay();}
  function pause(){if(simulation){cancelAnimationFrame(animation);simulation.paused=true;}}
  function simulate(legs,speed,onStep) {
    if(simulation?.paused) {simulation.paused=false;simulation.speed=speed;simulation.last=performance.now();animation=requestAnimationFrame(frame);return;}
    stop();const spans=[],arrivals=[];let total=0;
    for(const leg of legs) {
      for(let i=1;i<leg.points.length;i++) {
        const a=leg.points[i-1],b=leg.points[i],length=distance(a,b);
        if(!length) continue;
        spans.push({a,b,length,offset:total});total+=length;
      }
      arrivals.push({sequence:leg.sequence,offset:total});
    }
    if(!spans.length)return;
    simulation={spans,arrivals,total,onStep,speed,travelled:0,last:performance.now(),nextArrival:0,paused:false};
    onStep(1);animation=requestAnimationFrame(frame);
  }
  function frame(now) {
    const run=simulation;if(!run||run.paused)return;
    run.travelled=Math.min(run.total,run.travelled+(now-run.last)*run.speed*unitRatio('m',layout.cad.unit)/1000);run.last=now;
    const span=run.spans.find(item=>run.travelled<=item.offset+item.length)??run.spans.at(-1);
    const ratio=(run.travelled-span.offset)/span.length;
    position=point(span.a.x+(span.b.x-span.a.x)*ratio,span.a.y+(span.b.y-span.a.y)*ratio);
    while(run.arrivals[run.nextArrival]?.offset<=run.travelled) {
      run.onStep(run.arrivals[run.nextArrival++].sequence);
    }
    canvas.paintOverlay();
    if(run.travelled<run.total) animation=requestAnimationFrame(frame);else simulation=undefined;
  }
  function pointAnchor(value) {
    return mapPointAnchor(canvas,invertY(value));
  }
  return {updateModel, cards(value){
    cards=value;
    rfidOverlayIds=new Set(cards.map(card=>card.nodeId).filter(Boolean));
    canvas.draw();
  },
    reference(value,fit=true){
      if(reference!==value) referenceVisibility=new Map();
      reference?.render?.task.cancel();reference=value;applyLayers();redrawLayers();if(fit) canvas.fit();
    },
    route(value,newPaths,illustration=[]){stop();steps=value;paths=newPaths;illustrations=illustration;canvas.paintOverlay();},
    live(vehicles,routePaths,uids,verified=[]){
      realtime=vehicles;illustrations=routePaths;verifiedPaths=verified;highlights=new Set(uids);canvas.paintOverlay();
    },
    select(id){selected=id;if(draft?.id!==id) draft=undefined;canvas.paintOverlay();},
    cardAnchor(id){
      const card=cards.find(item=>item.id===id);
      if(!card||!cardVisible(card)) return;
      return pointAnchor(effective(card));
    },
    pointAnchor,
    preview(value){draft=value;canvas.paintOverlay();},
    center(card){canvas.center(invertY(card));},scale:canvas.scale,
    simulate,pause,stop,candidates(value){candidatePaths=value;canvas.paintOverlay();},dispose(){reference?.render?.task.cancel();cancelAnimationFrame(animation);canvas.dispose();}
  };
}
