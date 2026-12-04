import {SpatialIndex,at,bounds,curveParts,dimensionGeometry,distance,drawingBounds,extentsCamera,gridStep,
  invertY,layerFor,point,TAU,toScreen,toWorld,zoomAt,unitRatio} from './model.js';
import {pointOnSegment} from '../geometry.js';
import {paintPdf,referenceBounds} from './reference.js';

function configure(canvas,ratio,width,height) {
  canvas.width=Math.round(width*ratio);
  canvas.height=Math.round(height*ratio);
  const ctx=canvas.getContext('2d');
  ctx.setTransform(ratio,0,0,ratio,0,0);
  return ctx;
}

export function createCanvas(host,model,update) {
  const scene=host.querySelector('.cad-scene');
  const overlay=host.querySelector('.cad-input');
  let width=1,height=1,base,over,ratio,camera={x:0,y:0,scale:1},first=true,fitScale=1;
  let layout=model(),index=new SpatialIndex(layout.cad.entities),layerMap=new Map();
  let baseFrame=0,overlayFrame=0;
  const images=new Map();
  let dead=false;
  const setLayers=()=>{layerMap=new Map(layout.cad.layers.map(layer=>[layer.id,layer]));};
  setLayers();
  const visible=entity=>layerMap.get(entity.layer)?.visible;
  const selectable=entity=>visible(entity)&&!layerMap.get(entity.layer)?.locked;
  const nodeLayer=node=>node.layer??layerFor[node.type??'point']??'AGV_LINE';
  const screen=p=>toScreen(camera,p);
  const world=p=>toWorld(camera,p);
  const worldBox=()=>bounds([world(point(0,0)),world(point(width,height))]);
  const position=event=>{
    const rect=overlay.getBoundingClientRect();
    return point(event.clientX-rect.left,event.clientY-rect.top);
  };
  const grid=()=>update().gridMeters?update().gridMeters*unitRatio('m',layout.cad.unit):gridStep(camera.scale,layout.cad.unit);
  function stroke(ctx,points,color,lineWidth=1.5) {
    if (!points.length) return;
    ctx.beginPath();
    for (const [i,p] of points.entries()) {
      const s=screen(p);
      if (i) ctx.lineTo(s.x,s.y);
      else ctx.moveTo(s.x,s.y);
    }
    ctx.strokeStyle=color;
    ctx.lineWidth=lineWidth;
    ctx.stroke();
  }
  function drawGrid(ctx,settings) {
    if (!settings.grid) return;
    const snap=grid(),box=worldBox(),step=snap*Math.max(1,Math.ceil(7/(camera.scale*snap)));
    for (let x=Math.ceil(box.minX/step);x*step<=box.maxX;x++) {
      const s=screen(point(x*step,0)).x;
      ctx.fillStyle=x===0?'#385670':x%5===0?'#263c50':'#182939';
      ctx.fillRect(Math.round(s),0,1,height);
    }
    for (let y=Math.ceil(box.minY/step);y*step<=box.maxY;y++) {
      const s=screen(point(0,y*step)).y;
      ctx.fillStyle=y===0?'#385670':y%5===0?'#263c50':'#182939';
      ctx.fillRect(0,Math.round(s),width,1);
    }
  }
  function drawEntity(ctx,entity,color,lineWidth=1.5) {
    if (!entity) return;
    if (entity.type==='text') {
      const p=screen(entity.p);
      const size=Math.max(2,entity.height*camera.scale);
      ctx.save();ctx.translate(p.x,p.y);ctx.rotate(-(entity.rotation??0));
      ctx.fillStyle=color;ctx.font=size+'px Segoe UI, sans-serif';ctx.textBaseline='alphabetic';
      entity.text.split('\n').forEach((line,i)=>ctx.fillText(line,0,i*size*1.2));
      ctx.restore();
      return;
    }
    if (entity.type==='dimension') {
      const [a,b,da,db]=dimensionGeometry(entity);
      stroke(ctx,[a,da,db,b],color);
      const m=screen(point((da.x+db.x)/2,(da.y+db.y)/2));
      ctx.font='12px Consolas, monospace';ctx.fillStyle=color;
      ctx.fillText(Number(distance(a,b).toFixed(3))+' '+layout.cad.unit,m.x+4,m.y-6);
      return;
    }
    ctx.lineWidth=lineWidth;
    ctx.strokeStyle=color;
    ctx.beginPath();
    for (const part of curveParts(entity)) {
      if (part.c) {
        const c=screen(part.c);
        const radius=part.r*camera.scale;
        if (!(radius>0)) continue;
        const p=screen(at(part.c,part.r,part.start));
        ctx.moveTo(p.x,p.y);
        ctx.arc(c.x,c.y,radius,-part.start,-part.start-part.sweep,part.sweep>0);
      } else {
        const a=screen(part.a),b=screen(part.b);
        ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
      }
    }
    ctx.stroke();
  }

  function raster(data,x,y,w,h) {
    if (!images.has(data)) {
      const img=new Image();
      img.onload=draw;
      img.src=data;
      images.set(data,img);
    }
    const image=images.get(data);
    if (image.complete&&image.naturalWidth) {
      const p=screen(point(x,y+h));
      base.drawImage(image,p.x,p.y,w*camera.scale,h*camera.scale);
    }
  }
  function backgrounds() {
    base.save();base.globalAlpha=.58;
    if (layout.cad.legacyVisible!==false && layout.background) {
      const bg=layout.background;
      if (bg.data) raster(bg.data,bg.x,-bg.y-bg.height,bg.width,bg.height);
      else if (bg.paths) {
        base.translate(camera.x,camera.y);base.scale(camera.scale,camera.scale);
        base.strokeStyle='#83a6b4';base.lineWidth=1/camera.scale;
        for (const d of bg.paths) base.stroke(new Path2D(d));
        base.setTransform(ratio,0,0,ratio,0,0);
      }
    }
    for (const image of layout.cad.rasters) if (image.visible!==false) raster(image.data,image.x,image.y,image.width,image.height);
    base.restore();
  }
  function drawGraph(ctx,settings,excluded) {
    if (!settings.graph) return;
    const nodes=new Map(layout.nodes.map(node=>[node.id,node]));
    if (layerMap.get('AGV_LINE')?.visible!==false) {
      for (const [i,edge] of layout.edges.entries()) {
        const a=nodes.get(edge.from),b=nodes.get(edge.to);
        if (!a||!b||excluded?.has('edge:'+i)) continue;
        const path=settings.route?.links?.includes(i),width=path?3:layerMap.get('AGV_LINE')?.width??1.8;
        const color=path?'#ffe082':edge.enabled===false?'#647381':layerMap.get('AGV_LINE')?.color??'#35bea6';
        if (edge.arc) drawEntity(ctx,{type:'arc',c:invertY(edge.arc.c),r:edge.arc.r,start:-edge.arc.start,sweep:-edge.arc.sweep},color,width);
        else if (edge.control) {
          const p=screen(invertY(a)),q=screen(invertY(b)),c=screen(invertY(edge.control));
          ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.quadraticCurveTo(c.x,c.y,q.x,q.y);
          ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();
        } else stroke(ctx,[invertY(a),...(edge.via??[]).map(invertY),invertY(b)],color,width);
        if(edge.oneWay&&settings.arrows!==false) {
          const p=screen(invertY(pointOnSegment({...edge,a,b},.78)));
          const q=screen(invertY(pointOnSegment({...edge,a,b},.8)));
          const theta=Math.atan2(q.y-p.y,q.x-p.x);
          ctx.beginPath();ctx.moveTo(q.x,q.y);
          ctx.lineTo(q.x-9*Math.cos(theta-.43),q.y-9*Math.sin(theta-.43));
          ctx.lineTo(q.x-9*Math.cos(theta+.43),q.y-9*Math.sin(theta+.43));
          ctx.closePath();ctx.fillStyle=color;ctx.fill();
        }
      }
    }
    for (const node of layout.nodes) if (!settings.rfidOverlayIds?.has(node.id)&&layerMap.get(nodeLayer(node))?.visible!==false) drawNode(ctx,node);
    for (const zone of layout.zones??[]) if (layerMap.get(zone.layer??'TRAFFIC_ZONE')?.visible!==false) {
      drawEntity(ctx,{type:'polyline',points:zone.points.map(invertY),closed:true},'#e38866');
    }
  }
  function drawNode(ctx,node,selected=false) {
    const p=screen(invertY(node));
    if (p.x < -50 || p.x > width+50 || p.y < -30 || p.y > height+30) return;
    if(node.rfid!==undefined||node.type==='rfid') {
      drawRfid(ctx,p,{active:true,selected,label:node.label||node.id});
      return;
    }
    const color=selected?'#fff0aa':layerMap.get(nodeLayer(node))?.color??'#67bcff';
    ctx.fillStyle='#123442';ctx.strokeStyle=color;ctx.lineWidth=1.7;
    ctx.beginPath();
    if (['machine','charger','call'].includes(node.type)) ctx.rect(p.x-5,p.y-5,10,10);
    else ctx.arc(p.x,p.y,4,0,TAU);
    ctx.fill();ctx.stroke();ctx.fillStyle=color;ctx.font='11px Consolas, monospace';
    ctx.fillText(node.label||node.id,p.x+9,p.y-8);
  }
  function drawRouteArrow(ctx,path) {
    const points=path.map(screen);
    let total=0;
    const spans=points.slice(1).map((b,i)=>{
      const a=points[i],length=distance(a,b),offset=total;
      total+=length;
      return {a,b,length,offset};
    });
    if(total<8) return;
    const center=total*.62;
    const {a,b,length,offset}=spans.find(span=>span.length&&center<span.offset+span.length);
    const fraction=(center-offset)/length,angle=Math.atan2(b.y-a.y,b.x-a.x);
    const x=a.x+(b.x-a.x)*fraction,y=a.y+(b.y-a.y)*fraction;
    const size=Math.min(11,total*.35);
    ctx.fillStyle='#ffe094';ctx.beginPath();ctx.moveTo(x,y);
    ctx.lineTo(x-size*Math.cos(angle-.48),y-size*Math.sin(angle-.48));
    ctx.lineTo(x-size*Math.cos(angle+.48),y-size*Math.sin(angle+.48));
    ctx.closePath();ctx.fill();
  }
  function drawRfid(ctx,p,mark) {
    if(p.x < -90||p.x>width+90||p.y < -55||p.y>height+55) return;
    ctx.beginPath();ctx.arc(p.x,p.y,mark.selected?8:5,0,TAU);
    ctx.fillStyle=mark.active?'#0e3949':'#283440';
    ctx.strokeStyle=mark.highlight?'#f9c768':mark.selected?'#bcfbf3':'#69c6df';
    ctx.lineWidth=mark.selected?2.3:1.5;
    ctx.fill();ctx.stroke();
    if(mark.label) {
      ctx.font='12px Consolas, monospace';ctx.lineWidth=3;ctx.strokeStyle='#0b1521';
      ctx.strokeText(mark.label,p.x+10,p.y-9);ctx.fillStyle=mark.highlight?'#f8d784':'#b8e2ee';
      ctx.fillText(mark.label,p.x+10,p.y-9);
    }
  }
  function drawBase() {
    baseFrame=0;
    if (!base||dead) return;
    const s=update();
    base.clearRect(0,0,width,height);
    if(s.light){base.fillStyle='#e8eef2';base.fillRect(0,0,width,height);}
    if(s.reference) {
      const {meta}=s.reference;
      base.fillStyle=meta.background;base.fillRect(0,0,width,height);
      if(s.reference.kind==='pdf'&&s.reference.page) {
        const sample=paintPdf(s.reference,layout.cad.unit,screen,camera.scale,width,height,ratio,draw);
        if(sample) {
          base.save();base.globalAlpha=meta.opacity;base.filter='brightness('+meta.brightness+')';
          base.drawImage(sample.image,sample.x,sample.y,sample.w,sample.h);base.restore();
        }
      }
    }
    drawGrid(base,s);
    backgrounds();
    for (const entity of index.search(worldBox())) {
      if (visible(entity)&&!s.excluded?.has(entity.id)) {
        const layer=layerMap.get(entity.layer);
        base.save();
        if(entity.reference) {
          base.globalAlpha=s.reference.meta.opacity;
          base.filter='brightness('+s.reference.meta.brightness+')';
        }
        if(/dash|hidden|center/i.test(entity.lineType??layer.lineType??'')) base.setLineDash([7,4]);
        drawEntity(base,entity,entity.color??layer.color,layer.width);base.restore();
      }
    }
    drawGraph(base,s,s.excluded);
    drawOverlay();
  }
  function drawOverlay() {
    overlayFrame=0;
    if (!over||dead) return;
    const s=update();
    over.clearRect(0,0,width,height);
    for (const entity of s.selected??[]) drawEntity(over,entity,'#8be8fa');
    if (s.selectedNode) drawNode(over,s.selectedNode,true);
    if (s.selectedEdge) {
      const edge=s.selectedEdge;
      const a=layout.nodes.find(node=>node.id===edge.from),b=layout.nodes.find(node=>node.id===edge.to);
      if (a&&b) {
        if (edge.arc) drawEntity(over,{type:'arc',c:invertY(edge.arc.c),r:edge.arc.r,start:-edge.arc.start,sweep:-edge.arc.sweep},'#8be8fa');
        else if(edge.control) {
          const p=screen(invertY(a)),q=screen(invertY(b)),c=screen(invertY(edge.control));
          over.strokeStyle='#8be8fa';over.lineWidth=2;
          over.beginPath();over.moveTo(p.x,p.y);over.quadraticCurveTo(c.x,c.y,q.x,q.y);over.stroke();
          over.strokeRect(c.x-4,c.y-4,8,8);
        } else stroke(over,[invertY(a),...(edge.via??[]).map(invertY),invertY(b)],'#8be8fa',2);
      }
    }
    if (s.preview) drawEntity(over,s.preview,'#fff0a0');
    if (s.guide?.length) stroke(over,s.guide,'#b7cbdf',1);
    if (s.route?.target) {
      const p=screen(s.route.target);
      over.strokeStyle='#ffe082';over.lineWidth=2;over.beginPath();over.arc(p.x,p.y,9,0,TAU);over.stroke();
    }
    for(const candidate of s.candidatePaths??[]) {
      over.save();over.setLineDash([5,5]);stroke(over,candidate,'#77a9c1',2);over.restore();
    }
    for(const path of s.programPaths??[]) stroke(over,path,'#f9c768',3);
    for(const path of s.programPaths??[]) drawRouteArrow(over,path);
    for(const path of s.illustrationPaths??[]) {
      over.save();over.setLineDash([7,5]);stroke(over,path,'#ffc660',2.5);over.restore();
      if(s.directions&&path.length>1) {
        const a=screen(path[0]),b=screen(path[1]),x=(a.x+b.x)/2,y=(a.y+b.y)/2,d=Math.atan2(b.y-a.y,b.x-a.x);
        over.fillStyle='#ffc660';over.beginPath();over.moveTo(x,y);
        over.lineTo(x-10*Math.cos(d-.45),y-10*Math.sin(d-.45));
        over.lineTo(x-10*Math.cos(d+.45),y-10*Math.sin(d+.45));over.closePath();over.fill();
      }
    }
    for(const path of s.verifiedPaths??[]) stroke(over,path,'#ffc660',3);
    for(const mark of s.programMarkers??[]) {
      const p=screen(mark);
      drawRfid(over,p,mark);
    }
    for(const vehicle of s.vehicles??[]) {
      const p=screen(vehicle);
      over.beginPath();over.arc(p.x,p.y,10,0,TAU);
      over.fillStyle=vehicle.statusColor??(vehicle.stale?'#687888':'#12c6ad');over.fill();
      over.strokeStyle='#102432';over.lineWidth=2;over.stroke();
      if(vehicle.statusPath) {
        over.save();over.translate(p.x-6,p.y-6);over.scale(.5,.5);
        over.lineWidth=2.6;over.lineCap='round';over.lineJoin='round';
        over.stroke(new Path2D(vehicle.statusPath));over.restore();
      }
      if(Number.isFinite(vehicle.heading)) {
        const d=-vehicle.heading*Math.PI/180,x=p.x+24*Math.cos(d),y=p.y+24*Math.sin(d);
        over.strokeStyle='#bdfcf4';over.beginPath();
        over.moveTo(p.x+10*Math.cos(d),p.y+10*Math.sin(d));over.lineTo(x,y);
        over.lineTo(x-7*Math.cos(d-.5),y-7*Math.sin(d-.5));
        over.moveTo(x,y);over.lineTo(x-7*Math.cos(d+.5),y-7*Math.sin(d+.5));over.stroke();
      }
      over.font='12px Consolas, monospace';over.lineWidth=3;
      over.strokeText(vehicle.label,p.x+13,p.y+14);over.fillStyle='#e4ffff';
      over.fillText(vehicle.label,p.x+13,p.y+14);
    }
    if (s.box) {
      const {a,b}=s.box;
      over.save();over.strokeStyle=b.x>=a.x?'#68a9ff':'#42e2ab';
      over.fillStyle=b.x>=a.x?'#4779c531':'#46b08330';
      over.setLineDash(b.x>=a.x?[]:[6,3]);
      over.fillRect(a.x,a.y,b.x-a.x,b.y-a.y);over.strokeRect(a.x,a.y,b.x-a.x,b.y-a.y);over.restore();
    }
    if (s.cursor) {
      const p=s.cursor;
      over.strokeStyle='#65859d';over.lineWidth=1;
      over.beginPath();over.moveTo(p.x-11,p.y);over.lineTo(p.x+11,p.y);
      over.moveTo(p.x,p.y-11);over.lineTo(p.x,p.y+11);over.stroke();
      if (s.osnapPoint) {
        const snap=screen(s.osnapPoint);
        over.strokeStyle='#fff078';over.strokeRect(snap.x-5,snap.y-5,10,10);
      }
    }
  }
  function draw() {if (!baseFrame&&!dead) baseFrame=requestAnimationFrame(drawBase);}
  function paintOverlay() {if (!overlayFrame&&!dead) overlayFrame=requestAnimationFrame(drawOverlay);}
  function fit() {
    const box=drawingBounds(layout);
    const ref=referenceBounds(update().reference,layout.cad.unit);
    if(ref) {
      box.minX=Math.min(box.minX,ref.minX);box.maxX=Math.max(box.maxX,ref.maxX);
      box.minY=Math.min(box.minY,ref.minY);box.maxY=Math.max(box.maxY,ref.maxY);
    }
    for(const p of update().programMarkers??[]) {
      box.minX=Math.min(box.minX,p.x);box.maxX=Math.max(box.maxX,p.x);
      box.minY=Math.min(box.minY,p.y);box.maxY=Math.max(box.maxY,p.y);
    }
    camera=extentsCamera(box,width,height);fitScale=camera.scale;draw();
  }
  function resize() {
    const rect=host.getBoundingClientRect();
    if (!rect.width||!rect.height) return;
    const old=world(point(width/2,height/2));
    width=rect.width;height=rect.height;ratio=window.devicePixelRatio||1;
    base=configure(scene,ratio,width,height);over=configure(overlay,ratio,width,height);
    if (first) {first=false;fit();}
    else {camera={...camera,x:width/2-old.x*camera.scale,y:height/2+old.y*camera.scale};draw();}
  }
  const observer=new ResizeObserver(resize);
  observer.observe(host);
  return {
    overlay,position,screen,world,fit,grid,draw,paintOverlay,visible,selectable,
    scale:()=>camera.scale, zoomRatio:()=>camera.scale/fitScale,
    center(p) {camera={...camera,x:width/2-p.x*camera.scale,y:height/2+p.y*camera.scale};draw();},
    search:box=>index.search(box),
    setLayout() {
      const next=model();
      if (layout.cad.entities!==next.cad.entities) index=new SpatialIndex(next.cad.entities);
      if(layout.cad.rasters!==next.cad.rasters||layout.background!==next.background) {
        const active=new Set([next.background?.data,...next.cad.rasters.map(image=>image.data)]);
        for(const data of images.keys()) if(!active.has(data)) images.delete(data);
      }
      layout=next;setLayers();draw();
    },
    zoom(p,factor) {camera=zoomAt(camera,p??point(width/2,height/2),factor);draw();},
    pan(dx,dy) {camera={...camera,x:camera.x+dx,y:camera.y+dy};draw();},
    dispose() {dead=true;observer.disconnect();cancelAnimationFrame(baseFrame);cancelAnimationFrame(overlayFrame);}
  };
}
