import {bounds,point,round,unitRatio} from './model.js';

export const referenceLimit=12*1024*1024;
export const freshReference=(unit='mm')=>({unit,scale:1,x:0,y:0,rotation:0,page:1,opacity:.8,brightness:1,
  background:'#111c29',locked:true,layers:[],agvLayer:null});
const dxfLayer=layer=>'REF:'+layer;
export function referenceTransform(meta,unit) {
  const factor=meta.scale*unitRatio(meta.unit,unit);
  const angle=meta.rotation*Math.PI/180;
  const c=round(Math.cos(angle)),s=round(Math.sin(angle));
  const origin=point(meta.x*unitRatio(meta.unit,unit),meta.y*unitRatio(meta.unit,unit));
  return {factor,angle,origin,project:({x,y})=>point(origin.x+factor*(c*x-s*y),origin.y+factor*(s*x+c*y))};
}

export function referenceDxf(parsed,meta,unit) {
  const {factor,angle,project}=referenceTransform(meta,unit);
  const overrides=new Map(meta.layers.map(layer=>[layer.name,layer]));
  const layers=parsed.layers.map(layer=>{
    const settings=overrides.get(layer.name);
    return {...layer,...settings,id:dxfLayer(layer.name),locked:meta.locked||Boolean(settings?.locked)};
  });
  const entities=parsed.entities.map((entity,index)=>{
    const base={...entity,id:'REF:'+index,layer:dxfLayer(entity.layer),reference:true,lineType:entity.lineType};
    if(entity.c) return {...base,c:project(entity.c),r:entity.r*factor,
      ...(entity.start!==undefined&&{start:entity.start+angle})};
    if(entity.p) return {...base,p:project(entity.p),height:entity.height*factor,rotation:entity.rotation+angle};
    return {...base,points:entity.points.map(project)};
  });
  return {layers,entities};
}

export function mergeReference(layout,reference) {
  if(reference?.kind!=='dxf') return layout;
  const {layers,entities}=referenceDxf(reference.data,reference.meta,layout.cad.unit);
  return {...layout,cad:{...layout.cad,layers:[...layout.cad.layers,...layers],entities:[...layout.cad.entities,...entities]}};
}

export function scaleFromPoints(meta,unit,a,b,actual,actualUnit) {
  const measured=Math.hypot(a.x-b.x,a.y-b.y);
  const next=meta.scale*actual*unitRatio(actualUnit,unit)/measured;
  if(!Number.isFinite(next)||next<1e-9||next>1e9) throw Error('Khoảng cách hoặc tỷ lệ hiệu chỉnh không hợp lệ.');
  const r=next/meta.scale,anchor=unitRatio(unit,meta.unit);
  return {...meta,scale:next,x:a.x*anchor+(meta.x-a.x*anchor)*r,y:a.y*anchor+(meta.y-a.y*anchor)*r};
}

async function parseDxf(file,unit) {
  const worker=new Worker(new URL('./dxf-worker.js',import.meta.url),{type:'module'});
  try {
    return await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Quá thời gian phân tích DXF.')),20000);
      worker.onmessage=({data})=>{clearTimeout(timer);if(data.error) reject(Error(data.error));else resolve(data.drawing);};
      worker.onerror=()=>{clearTimeout(timer);reject(Error('Không thể phân tích DXF.'));};
      worker.postMessage({file,unit});
    });
  } finally {worker.terminate();}
}

export async function openReference(file,kind,meta) {
  if(!file.size||file.size>referenceLimit) throw Error('Bản vẽ phải có dung lượng tối đa 12 MiB.');
  if(kind==='dxf') return {kind,meta,data:await parseDxf(file,meta.unit)};
  const pdf=await import('/vendor/pdf/pdf.min.mjs');
  pdf.GlobalWorkerOptions.workerSrc='/vendor/pdf/pdf.worker.min.mjs';
  const job=pdf.getDocument({data:new Uint8Array(await file.arrayBuffer()),cMapUrl:'/vendor/pdf/cmaps/',
    standardFontDataUrl:'/vendor/pdf/standard_fonts/',wasmUrl:'/vendor/pdf/wasm/',cMapPacked:true,
    isEvalSupported:false,enableXfa:false,maxImageSize:28000000,canvasMaxAreaInBytes:112000000,stopAtErrors:true});
  const timer=setTimeout(()=>void job.destroy().catch(()=>{}),20000);
  try {
    const doc=await job.promise;
    if(doc.numPages>500) throw Error('PDF vượt giới hạn 500 trang.');
    return {kind,meta,doc,pages:doc.numPages,dispose:()=>void job.destroy().catch(()=>{})};
  } catch {
    await job.destroy().catch(()=>{});
    throw Error('Không thể mở PDF. Kiểm tra định dạng, mật khẩu hoặc giới hạn dung lượng/trang.');
  } finally {clearTimeout(timer);}
}

export async function referencePage(reference,meta) {
  const page=await reference.doc.getPage(meta.page);
  const rotation=(page.rotate+meta.rotation)%360;
  const viewport=page.getViewport({scale:1,rotation});
  if(Math.max(viewport.width,viewport.height)>1000000||!(viewport.width>0&&viewport.height>0)) throw Error('Kích thước trang PDF vượt giới hạn.');
  return {page,rotation,width:viewport.width,height:viewport.height};
}

export function referenceBounds(ref,unit) {
  if(ref?.kind!=='pdf'||!ref.page) return;
  const {origin,factor}=referenceTransform(ref.meta,unit);
  return bounds([origin,point(origin.x+ref.page.width*factor,origin.y+ref.page.height*factor)]);
}

// Renders only the visible part of the page at the current zoom.
export function paintPdf(ref,unit,screen,scale,canvasWidth,canvasHeight,dpr,draw) {
  const {origin,factor}=referenceTransform(ref.meta,unit);
  const {page,rotation,width,height}=ref.page;
  const top=screen(point(origin.x,origin.y+height*factor));
  const zoom=scale*factor;
  const left=Math.max(0,Math.floor(top.x)),right=Math.min(canvasWidth,Math.ceil(top.x+width*zoom));
  const y=Math.max(0,Math.floor(top.y)),bottom=Math.min(canvasHeight,Math.ceil(top.y+height*zoom));
  if(right<=left||bottom<=y) return;
  const w=right-left,h=bottom-y;
  const pixelRatio=Math.min(dpr,Math.sqrt(6000000/(w*h)),8192/Math.max(w,h));
  const key=[top.x,top.y,zoom,w,h,pixelRatio].join('/');
  if(ref.render?.key===key) return ref.render.image&&{image:ref.render.image,x:left,y,w,h};
  ref.render?.task.cancel();
  const image=document.createElement('canvas');
  image.width=Math.ceil(w*pixelRatio);image.height=Math.ceil(h*pixelRatio);
  const task=page.render({canvas:image,viewport:page.getViewport({scale:zoom*pixelRatio,rotation}),
    transform:[1,0,0,1,(top.x-left)*pixelRatio,(top.y-y)*pixelRatio],annotationMode:0});
  const render={key,task};
  ref.render=render;
  task.promise.then(()=>{if(ref.render===render) {render.image=image;draw();}},error=>{
    if(ref.render===render&&error.name!=='RenderingCancelledException') ref.onError?.('Không thể hiển thị trang PDF.');
  });
}

export function nearestReference(canvas,p,limit,layer) {
  const candidates=canvas.search({minX:p.x-limit,minY:p.y-limit,maxX:p.x+limit,maxY:p.y+limit})
    .filter(entity=>entity.reference&&canvas.visible(entity)&&(!layer||entity.layer===dxfLayer(layer)));
  return candidates;
}
