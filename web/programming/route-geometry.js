import {navigationGraph} from '../cad/navigation.js';
import {at,curveParts,distance,invertY,point,TAU,unitRatio} from '../cad/model.js';
import {lineIntersection,nearestLine} from '../cad/edit.js';
import {pointOnSegment} from '../geometry.js';

const serialize=points=>points.map(p=>p.x.toFixed(5)+','+p.y.toFixed(5)).join('|');
function keyFor(path) {
  let hash=14695981039346656037n;
  for(const c of path) hash=BigInt.asUintN(64,(hash^BigInt(c.charCodeAt(0)))*1099511628211n);
  return hash.toString(16).padStart(16,'0');
}

function cadNetwork(layout,cards) {
  const world=unitRatio('mm',layout.cad?.unit??'mm');
  const grid=.1*world,snap=5*world;
  const nodeKey=p=>Math.round(p.x/grid)+','+Math.round(p.y/grid);
  const lines=[];
  for(const entity of layout.cad?.entities??[]) {
    if(entity.layer!=='AGV_LINE'||!['line','polyline','arc'].includes(entity.type)) continue;
    for(const item of curveParts(entity)) {
      if(item.c) {
        const n=Math.max(2,Math.ceil(Math.abs(item.sweep)/(TAU/180)));
        for(let i=0;i<n;i++) lines.push({a:at(item.c,item.r,item.start+item.sweep*i/n),b:at(item.c,item.r,item.start+item.sweep*(i+1)/n)});
      } else lines.push({a:item.a,b:item.b});
      if(lines.length>2400) return null;
    }
  }
  if(!lines.length) return null;
  const records=lines.filter(line=>distance(line.a,line.b)>grid).map(line=>({...line,breaks:[line.a,line.b],
    x0:Math.min(line.a.x,line.b.x),x1:Math.max(line.a.x,line.b.x),y0:Math.min(line.a.y,line.b.y),y1:Math.max(line.a.y,line.b.y)}));
  records.sort((a,b)=>a.x0-b.x0);
  for(let i=0;i<records.length;i++) {
    const a=records[i];
    for(let j=i+1;j<records.length;j++) {
      const b=records[j];
      if(b.x0>a.x1+grid) break;
      if(a.y1+grid<b.y0||b.y1+grid<a.y0) continue;
      const cross=lineIntersection(a,b)?.p;
      if(cross&&distance(nearestLine(cross,a),cross)<=grid&&distance(nearestLine(cross,b),cross)<=grid) {
        a.breaks.push(cross);b.breaks.push(cross);
      } else {
        for(const p of [a.a,a.b]) if(distance(nearestLine(p,b),p)<=grid/2) b.breaks.push(p);
        for(const p of [b.a,b.b]) if(distance(nearestLine(p,a),p)<=grid/2) a.breaks.push(p);
      }
    }
  }
  const byCard=new Map(),links=new Map();
  for(const card of cards) {
    const p=invertY(card);
    let best,delta=snap;
    for(const line of records) {
      if(p.x<line.x0-snap||p.x>line.x1+snap||p.y<line.y0-snap||p.y>line.y1+snap) continue;
      const projected=nearestLine(p,line),d=distance(p,projected);
      if(d<=delta) {delta=d;best={line,projected};}
    }
    if(best) {best.line.breaks.push(best.projected);byCard.set(card.id,nodeKey(best.projected));}
  }
  const add=(from,to,points)=>{
    if(from===to) return;
    if(!links.has(from)) links.set(from,[]);
    if(!links.get(from).some(edge=>edge.to===to)) links.get(from).push({to,points});
  };
  for(const line of records) {
    const unique=new Map(line.breaks.map(p=>[nodeKey(p),p]));
    const entries=[...unique].sort((a,b)=>distance(line.a,a[1])-distance(line.a,b[1]));
    for(let i=1;i<entries.length;i++) {
      const [ak,a]=entries[i-1],[bk,b]=entries[i];
      add(ak,bk,[a,b]);add(bk,ak,[b,a]);
    }
  }
  return {links,byCard};
}

function legacyNetwork(layout) {
  const {links}=navigationGraph(layout);
  return new Map([...links].map(([id,segments])=>[id,segments.map(segment=>{
    const count=segment.arc||segment.control?32:segment.via?.length?Math.min(96,segment.via.length*3+1):1;
    const points=!segment.arc&&!segment.control&&segment.via?.length?[segment.a,...segment.via,segment.b].map(invertY):
      Array.from({length:count+1},(_,i)=>invertY(pointOnSegment(segment,i/count)));
    return {to:segment.b.id,edgeId:segment.id,points};
  })]));
}

function alternatives(links,start,end) {
  if(!start||!end) return {items:[],limited:false};
  if(start===end) return {items:[{id:'same',edgeIds:[],points:[],length:0}],limited:false};
  const items=[],seen=new Set([start]),stack=[{at:start,index:0}],path=[];
  let limit=18000;
  while(stack.length&&limit--&&items.length<7) {
    const frame=stack.at(-1),edges=links.get(frame.at)??[];
    if(frame.at===end) {
      const points=path.flatMap((edge,i)=>i?edge.points.slice(1):edge.points);
      const id=keyFor(path.map(edge=>edge.edgeId??'').join('/')+serialize(points));
      if(!items.some(item=>item.id===id)) items.push({id,edgeIds:path.flatMap(edge=>edge.edgeId?[edge.edgeId]:[]),
        points,length:points.slice(1).reduce((total,p,i)=>total+distance(points[i],p),0)});
      frame.index=edges.length;
    }
    const next=edges[frame.index++];
    if(!next) {seen.delete(frame.at);stack.pop();path.pop();continue;}
    if(seen.has(next.to)) continue;
    seen.add(next.to);path.push(next);stack.push({at:next.to,index:0});
  }
  return {items,limited:items.length>6||limit<0};
}

export function routeGeometry(layout,cards) {
  const cad=cadNetwork(layout,cards),legacy=legacyNetwork(layout),memo=new Map();
  return (from,to)=>{
    const key=JSON.stringify([from.id,to.id]);
    if(!memo.has(key)) {
      const a=cad?.byCard.get(from.id),b=cad?.byCard.get(to.id);
      const candidates=a&&b?alternatives(cad.links,a,b):alternatives(legacy,from.nodeId,to.nodeId);
      memo.set(key,candidates);
    }
    return memo.get(key);
  };
}
