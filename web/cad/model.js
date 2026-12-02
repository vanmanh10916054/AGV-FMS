export const TAU = 2 * Math.PI;
export const EPS = 1e-8;
export const point = (x,y) => ({x,y});
export const add = (a,b) => point(a.x+b.x,a.y+b.y);
export const sub = (a,b) => point(a.x-b.x,a.y-b.y);
export const mul = (p,k) => point(p.x*k,p.y*k);
export const dot = (a,b) => a.x*b.x+a.y*b.y;
export const cross = (a,b) => a.x*b.y-a.y*b.x;
export const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
export const angle = (a,b) => Math.atan2(b.y-a.y,b.x-a.x);
export const at = (c,r,a) => add(c,point(r*Math.cos(a),r*Math.sin(a)));
export const normalized = a => (a%TAU+TAU)%TAU;
export const round = value => Number(value.toFixed(6));
export const invertY = p => point(p.x,-p.y);
export const newId = () => globalThis.crypto.randomUUID();
export const hexColor = color => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
export const finitePoint = p => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Math.max(Math.abs(p.x),Math.abs(p.y)) <= 1e9;
export const unitRatio = (from,to) => (from === 'm' ? 1000 : 1)/(to === 'm' ? 1000 : 1);

export const defaultLayers = {
  WALL:'#899db2', COLUMN:'#a6bada', MACHINE:'#ba9af4', AGV_LINE:'#45dac5', RFID:'#67bcff',
  WAITING:'#7e9ff7', CHARGER:'#eeb666', CALL_BUTTON:'#f782a2', TRAFFIC_ZONE:'#e38866', DIMENSION:'#a6bbcd'
};

export function makeDrawing(layout) {
  const layers=layout.cad?.layers??Object.entries(defaultLayers).map(([id,color])=>({id,name:id,color,visible:true,locked:false}));
  const extras=[['ANNOTATION','Ghi chú','#b5abbf'],['AGV_REALTIME','AGV Realtime','#34cec0']]
    .filter(([id,name])=>!layers.some(layer=>layer.id===id||layer.name.toLowerCase()===name.toLowerCase()))
    .slice(0,Math.max(0,256-layers.length)).map(([id,name,color])=>({id,name,color,visible:true,locked:false}));
  return {...layout,cad:{unit:'mm',entities:[],rasters:[],...layout.cad,layers:[...layers,...extras]}};
}

export const layerFor = {
  point:'AGV_LINE', rfid:'RFID', wait:'WAITING', charger:'CHARGER', pickup:'AGV_LINE', dropoff:'AGV_LINE',
  machine:'MACHINE', call:'CALL_BUTTON', lane:'AGV_LINE', intersection:'AGV_LINE', zone:'TRAFFIC_ZONE'
};

export function arcThrough(a,m,b) {
  const u = sub(m,a);
  const v = sub(b,a);
  const denominator = 2*cross(u,v);
  if (Math.abs(denominator)<EPS) return null;
  const c = add(a,point((dot(u,u)*v.y-dot(v,v)*u.y)/denominator,(u.x*dot(v,v)-v.x*dot(u,u))/denominator));
  const start = angle(c,a);
  const sweep = normalized(angle(c,b)-start);
  return {c,r:distance(c,a),start,sweep:normalized(angle(c,m)-start)<=sweep+EPS?sweep:sweep-TAU};
}

export function arcFromBulge(a,b,bulge) {
  const chord = distance(a,b);
  if (!bulge || chord<EPS) return null;
  const offset=(1-bulge*bulge)/(4*bulge);
  const c=add(mul(add(a,b),.5),mul(point(a.y-b.y,b.x-a.x),offset));
  return {c,r:distance(c,a),start:angle(c,a),sweep:4*Math.atan(bulge)};
}

export function curveParts(entity) {
  if (entity.type==='arc') return [entity];
  if (entity.type==='circle') return [{...entity,start:0,sweep:TAU}];
  const vertices = entity.points ?? [];
  const parts = [];
  for (let i=0;i<vertices.length-(entity.closed?0:1);i++) {
    const a=vertices[i];
    const b=vertices[(i+1)%vertices.length];
    parts.push(arcFromBulge(a,b,entity.bulges?.[i]) ?? {a,b});
  }
  return parts;
}

export function containsAngle(arc,a) {
  return Math.abs(arc.sweep)>=TAU-EPS || (arc.sweep>=0?normalized(a-arc.start):normalized(arc.start-a))<=Math.abs(arc.sweep)+EPS;
}

export function bounds(points) {
  const result={minX:Infinity,minY:Infinity,maxX:-Infinity,maxY:-Infinity};
  for (const p of points) {
    result.minX=Math.min(result.minX,p.x);result.minY=Math.min(result.minY,p.y);
    result.maxX=Math.max(result.maxX,p.x);result.maxY=Math.max(result.maxY,p.y);
  }
  return result;
}

export function boxesOverlap(a,b) {
  return a.minX<=b.maxX && b.minX<=a.maxX && a.minY<=b.maxY && b.minY<=a.maxY;
}
export function includesBox(a,b) {
  return a.minX<=b.minX && a.minY<=b.minY && a.maxX>=b.maxX && a.maxY>=b.maxY;
}
export function boxAround(p,t) {return {minX:p.x-t,minY:p.y-t,maxX:p.x+t,maxY:p.y+t};}

export function dimensionGeometry(entity) {
  const [a,b,p]=entity.points;
  const direction=mul(sub(b,a),1/Math.max(distance(a,b),EPS));
  const normal=point(-direction.y,direction.x);
  const offset=mul(normal,dot(sub(p,a),normal));
  return [a,b,add(a,offset),add(b,offset)];
}

export function entityBounds(entity) {
  if (entity.type==='text') {
    const {p,text,height,rotation=0}=entity;
    const lines=text.split('\n');
    const width=Math.max(...lines.map(line=>line.length),1)*height*.68;
    return bounds([p,add(at(p,width,rotation),sub(at(p,-lines.length*height,rotation+Math.PI/2),p)),at(p,width,rotation),at(p,-lines.length*height,rotation+Math.PI/2)]);
  }
  if (entity.type==='dimension') return bounds(dimensionGeometry(entity));
  const points=[];
  for (const part of curveParts(entity)) {
    if (!part.c) {points.push(part.a,part.b);continue;}
    points.push(at(part.c,part.r,part.start),at(part.c,part.r,part.start+part.sweep));
    for (const a of [0,Math.PI/2,Math.PI,Math.PI*1.5]) if (containsAngle(part,a)) points.push(at(part.c,part.r,a));
  }
  return bounds(points);
}

export function drawingBounds(layout) {
  const boxes=layout.cad.entities.filter(entity=>layout.cad.layers.find(layer=>layer.id===entity.layer)?.visible).map(entityBounds);
  for (const node of layout.nodes) boxes.push(boxAround(invertY(node),0));
  for (const edge of layout.edges) {
    if (edge.control) boxes.push(boxAround(invertY(edge.control),0));
    if (edge.via) boxes.push(bounds(edge.via.map(invertY)));
    if (edge.arc) boxes.push(entityBounds({type:'arc',c:invertY(edge.arc.c),r:edge.arc.r,start:-edge.arc.start,sweep:-edge.arc.sweep}));
  }
  for (const image of layout.cad.rasters) if (image.visible!==false) boxes.push({minX:image.x,minY:image.y,maxX:image.x+image.width,maxY:image.y+image.height});
  const bg=layout.background;
  if (bg && layout.cad.legacyVisible!==false) boxes.push({minX:bg.x,minY:-bg.y-bg.height,maxX:bg.x+bg.width,maxY:-bg.y});
  const useful=boxes.filter(box=>Number.isFinite(box.minX));
  return useful.length?bounds(useful.flatMap(box=>[point(box.minX,box.minY),point(box.maxX,box.maxY)])):
    {minX:-200,minY:-140,maxX:200,maxY:140};
}

export class SpatialIndex {
  constructor(entities) {
    const items=entities.map(entity=>({entity,box:entityBounds(entity)})).filter(item=>Number.isFinite(item.box.minX));
    this.items=items;
    this.cells=new Map();
    this.large=[];
    const extents=bounds(items.flatMap(({box})=>[point(box.minX,box.minY),point(box.maxX,box.maxY)]));
    this.size=Math.max(1e-5,Math.max(extents.maxX-extents.minX,extents.maxY-extents.minY)/Math.max(1,Math.sqrt(items.length)));
    for (const item of items) {
      const range=this.range(item.box);
      if (this.count(range)>64) {this.large.push(item);continue;}
      for (let x=range[0];x<=range[2];x++) for (let y=range[1];y<=range[3];y++) {
        const key=x+','+y;
        if (!this.cells.has(key)) this.cells.set(key,[]);
        this.cells.get(key).push(item);
      }
    }
  }
  range(box) {return [box.minX,box.minY,box.maxX,box.maxY].map(value=>Math.floor(value/this.size));}
  count([l,b,r,t]) {return (r-l+1)*(t-b+1);}
  search(box) {
    const range=this.range(box);
    if (!this.cells.size || this.count(range)>this.cells.size*2) return this.items.filter(item=>boxesOverlap(item.box,box)).map(item=>item.entity);
    const result=new Set(this.large);
    for (let x=range[0];x<=range[2];x++) for (let y=range[1];y<=range[3];y++) {
      for (const item of this.cells.get(x+','+y)??[]) result.add(item);
    }
    return [...result].filter(item=>boxesOverlap(item.box,box)).map(item=>item.entity);
  }
}

export const toScreen = (camera,p) => point(p.x*camera.scale+camera.x,camera.y-p.y*camera.scale);
export const toWorld = (camera,p) => point((p.x-camera.x)/camera.scale,(camera.y-p.y)/camera.scale);
export function zoomAt(camera,p,factor) {
  const anchor=toWorld(camera,p);
  const scale=Math.max(1e-8,Math.min(1e6,camera.scale*factor));
  return {scale,x:p.x-anchor.x*scale,y:p.y+anchor.y*scale};
}
export function extentsCamera(box,width,height) {
  const scale=Math.min(Math.max(40,width-100)/Math.max(box.maxX-box.minX,.0001),
    Math.max(40,height-100)/Math.max(box.maxY-box.minY,.0001),1e6);
  return {scale,x:width/2-(box.maxX+box.minX)*scale/2,y:height/2+(box.maxY+box.minY)*scale/2};
}
export function gridStep(scale,unit) {
  const preferred=unit==='m'?.02:20;
  return preferred*10**Math.ceil(Math.log10(14/(scale*preferred)));
}
