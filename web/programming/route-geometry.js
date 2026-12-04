import {findPath,navigationGraph} from '../cad/navigation.js';
import {at,curveParts,distance,invertY,point,TAU,unitRatio} from '../cad/model.js';
import {lineIntersection,nearestLine} from '../cad/edit.js';
import {pointOnSegment} from '../geometry.js';

const serialize=points=>points.map(p=>p.x.toFixed(5)+','+p.y.toFixed(5)).join('|');
const pathLength=points=>points.slice(1).reduce((total,p,i)=>total+distance(points[i],p),0);
function keyFor(path) {
  let hash=14695981039346656037n;
  for(const c of path) hash=BigInt.asUintN(64,(hash^BigInt(c.charCodeAt(0)))*1099511628211n);
  return hash.toString(16).padStart(16,'0');
}

function pathItem(path) {
  const points=path.flatMap((edge,i)=>i?edge.points.slice(1):edge.points);
  return {id:keyFor(path.map(edge=>edge.edgeId??'').join('/')+serialize(points)),
    edgeIds:[...new Set(path.flatMap(edge=>edge.edgeId?[edge.edgeId]:[]))],points,length:pathLength(points)};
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

function legacyNetwork(layout,cards) {
  const graph=navigationGraph(layout);
  const byCard=new Map(),links=new Map(),records=[];
  const snap=5*unitRatio('mm',layout.cad?.unit??'mm');
  for(const segments of graph.links.values()) for(const segment of segments) {
    const edge=layout.edges[segment.index];
    if(edge.from!==segment.a.id) continue;
    const count=segment.arc||segment.control?32:1;
    const points=count===1?[segment.a,...(segment.via??[]),segment.b].map(invertY):
      Array.from({length:count+1},(_,i)=>invertY(pointOnSegment(segment,i/count)));
    const pieces=[];
    let offset=0;
    for(let i=1;i<points.length;i++) {
      const a=points[i-1],b=points[i],length=distance(a,b);
      if(length) pieces.push({a,b,offset,index:i-1});
      offset+=length;
    }
    records.push({segment,edge,points,pieces,length:offset,stops:[
      {key:segment.a.id,distance:0,p:points[0],index:0},
      {key:segment.b.id,distance:offset,p:points.at(-1),index:points.length-2}
    ]});
  }
  for(const card of cards) {
    if(graph.nodes.has(card.nodeId)) {byCard.set(card.id,card.nodeId);continue;}
    const p=invertY(card);
    let nearest,delta=snap;
    for(const record of records) for(const piece of record.pieces) {
      const projected=nearestLine(p,piece),gap=distance(p,projected);
      if(gap>delta) continue;
      delta=gap;nearest={record,p:projected,distance:piece.offset+distance(piece.a,projected),index:piece.index};
    }
    if(!nearest) continue;
    const {record,distance:station}=nearest;
    let stop=record.stops.find(entry=>Math.abs(entry.distance-station)<=snap/50);
    if(!stop) {
      stop={key:Symbol(),p:nearest.p,distance:station,index:nearest.index};
      record.stops.push(stop);
    }
    byCard.set(card.id,stop.key);
  }
  const add=(from,to,edge)=> {
    if(!links.has(from)) links.set(from,[]);
    links.get(from).push({...edge,to});
  };
  for(const {segment,edge,points,stops} of records) {
    stops.sort((a,b)=>a.distance-b.distance);
    for(let i=1;i<stops.length;i++) {
      const a=stops[i-1],b=stops[i];
      const path=[a.p,...points.slice(a.index+1,b.index+1),b.p];
      const clean=path.filter((p,j)=>j===0||distance(p,path[j-1])>1e-10);
      if(clean.length<2) continue;
      add(a.key,b.key,{points:clean,edgeId:segment.id});
      if(!edge.oneWay) add(b.key,a.key,{points:clean.slice().reverse(),edgeId:segment.id});
    }
  }
  return {byCard,links};
}

function shortestNetwork(links) {
  const nodes=new Map(),segments=new Map();
  for(const [id,edges] of links) {
    nodes.set(id,null);
    segments.set(id,edges.map(edge=>{
      nodes.set(edge.to,null);
      const length=pathLength(edge.points);
      return {...edge,a:{id},b:{id:edge.to},length,cost:length,ms:0};
    }));
  }
  for(const id of nodes.keys()) if(!segments.has(id)) segments.set(id,[]);
  return {nodes,links:segments};
}

function routesOn(network,start,end) {
  const choices=alternatives(network.links,start,end);
  if(!choices.limited&&choices.items.length===1) return {...choices,preferred:choices.items[0]};
  if(!start||!end) return choices;
  const shortest=findPath(network.shortest,start,end);
  return {...choices,preferred:shortest?pathItem(shortest.segments):undefined};
}

function alternatives(links,start,end) {
  if(!start||!end) return {items:[],limited:false};
  if(start===end) return {items:[{id:'same',edgeIds:[],points:[],length:0}],limited:false};
  const items=[],seen=new Set([start]),stack=[{at:start,index:0}],path=[];
  let limit=18000;
  while(stack.length&&limit--&&items.length<7) {
    const frame=stack.at(-1),edges=links.get(frame.at)??[];
    if(frame.at===end) {
      const item=pathItem(path);
      if(!items.some(other=>other.id===item.id)) items.push(item);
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
  const cad=cadNetwork(layout,cards),legacy=legacyNetwork(layout,cards),memo=new Map();
  for(const network of [cad,legacy]) if(network) network.shortest=shortestNetwork(network.links);
  return (from,to)=>{
    const key=JSON.stringify([from.id,to.id]);
    if(!memo.has(key)) {
      const a=cad?.byCard.get(from.id),b=cad?.byCard.get(to.id);
      const physical=a&&b?routesOn(cad,a,b):null;
      memo.set(key,physical?.preferred?physical:routesOn(legacy,legacy.byCard.get(from.id),legacy.byCard.get(to.id)));
    }
    return memo.get(key);
  };
}
