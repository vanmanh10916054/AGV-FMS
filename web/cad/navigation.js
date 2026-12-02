import {segmentLength} from '../geometry.js';
import {TAU,at,bounds,curveParts,distance,entityBounds,invertY,point,unitRatio} from './model.js';

export const navTypes={
  point:'Điểm tuyến',rfid:'RFID Node',wait:'Điểm chờ',charger:'Trạm sạc',pickup:'Điểm lấy hàng',dropoff:'Điểm giao hàng',
  machine:'Máy sản xuất',call:'Nút gọi',lane:'Điểm chuyển làn',intersection:'Giao điểm'
};
const geometryPoint=node=>({id:node.id,x:node.x,y:node.y});
export const edgeId=(edge,index)=>edge.id??'legacy-'+(index+1);

export function navigationGraph(layout,{speed=75}={}) {
  const nodes=new Map(layout.nodes.map(node=>[node.id,node]));
  const links=new Map(layout.nodes.map(node=>[node.id,[]]));
  const factor=unitRatio(layout.cad?.unit??'mm','mm');
  let heuristicScale=Infinity;
  for(const [index,edge] of layout.edges.entries()) {
    if(edge.enabled===false) continue;
    const from=nodes.get(edge.from),to=nodes.get(edge.to);
    if(!from||!to||from===to) continue;
    const a=geometryPoint(from),b=geometryPoint(to);
    const shape={a,b,control:edge.control,arc:edge.arc,via:edge.via,id:edgeId(edge,index),index};
    const length=segmentLength(shape);
    if(!Number.isFinite(length)) continue;
    const cost=edge.cost??length*factor;
    const ms=length*factor/Math.min(speed,edge.maxSpeed??speed)*1000;
    const segment={...shape,length,cost,ms};
    const straight=distance(a,b);
    if(straight>0) heuristicScale=Math.min(heuristicScale,cost/straight);
    links.get(a.id).push(segment);
    if(!edge.oneWay) links.get(b.id).push({...segment,a:b,b:a,via:edge.via?.slice().reverse(),
      arc:edge.arc&&{...edge.arc,start:edge.arc.start+edge.arc.sweep,sweep:-edge.arc.sweep}});
  }
  return {nodes,links,heuristicScale:Number.isFinite(heuristicScale)?heuristicScale:0};
}

class MinQueue {
  items=[];
  push(item) {
    let i=this.items.length;
    this.items.push(item);
    while(i>0) {
      const parent=(i-1)>>1;
      if(this.items[parent].priority<=item.priority) break;
      this.items[i]=this.items[parent];
      i=parent;
    }
    this.items[i]=item;
  }
  pop() {
    const first=this.items[0],last=this.items.pop();
    if(!this.items.length) return first;
    let i=0;
    while(i*2+1<this.items.length) {
      const left=i*2+1,right=left+1;
      const child=right<this.items.length&&this.items[right].priority<this.items[left].priority?right:left;
      if(this.items[child].priority>=last.priority) break;
      this.items[i]=this.items[child];
      i=child;
    }
    this.items[i]=last;
    return first;
  }
}

export function findPath(network,start,end,{algorithm='dijkstra',blocked=new Set()}={}) {
  const {nodes,links,heuristicScale}=network;
  if(!nodes.has(start)||!nodes.has(end)||blocked.has(start)||blocked.has(end)) return null;
  const goal=nodes.get(end);
  const estimate=id=>algorithm==='astar'?distance(nodes.get(id),goal)*heuristicScale:0;
  const pending=new MinQueue(),costs=new Map([[start,0]]),previous=new Map();
  pending.push({id:start,priority:estimate(start),cost:0});
  while(pending.items.length) {
    const next=pending.pop();
    if(next.cost!==costs.get(next.id)) continue;
    if(next.id===end) {
      const segments=[];
      let current=end;
      while(previous.has(current)) {
        const segment=previous.get(current);
        segments.push(segment);
        current=segment.a.id;
      }
      segments.reverse();
      return {segments,path:[start,...segments.map(segment=>segment.b.id)],links:segments.map(segment=>segment.index),
        cost:next.cost,length:segments.reduce((length,segment)=>length+segment.length,0),
        travelTime:segments.reduce((time,segment)=>time+segment.ms,0)};
    }
    for(const segment of links.get(next.id)) {
      const id=segment.b.id,cost=next.cost+segment.cost;
      if(blocked.has(id)||cost>=(costs.get(id)??Infinity)) continue;
      previous.set(id,segment);costs.set(id,cost);
      pending.push({id,cost,priority:cost+estimate(id)});
    }
  }
  return null;
}

export function diagnoseGraph(layout,origin) {
  const network=navigationGraph(layout);
  const marks=new Map(),errors=[],warnings=[];
  const nodes=network.nodes;
  const connected=new Set();
  for(const node of layout.nodes) {
    if(node.rfid===undefined) {
      if(node.type==='rfid') warnings.push('Điểm '+node.id+' chưa có mã RFID.');
      continue;
    }
    if(marks.has(node.rfid)) errors.push('Mã RFID '+node.rfid+' trùng tại '+marks.get(node.rfid)+' và '+node.id+'.');
    marks.set(node.rfid,node.id);
  }
  for(const [i,edge] of layout.edges.entries()) {
    const a=nodes.get(edge.from),b=nodes.get(edge.to),id=edgeId(edge,i);
    if(!a||!b||edge.from===edge.to) {errors.push('Tuyến '+id+' bị đứt hoặc nối trùng điểm.');continue;}
    if(segmentLength({...edge,a,b})<=1e-8) {errors.push('Tuyến '+id+' có chiều dài bằng 0.');continue;}
    if(edge.enabled!==false) {connected.add(edge.from);connected.add(edge.to);}
  }
  const start=nodes.has(origin)?origin:layout.nodes.find(node=>node.rfid!==undefined)?.id??layout.nodes[0]?.id;
  const reached=new Set(start?[start]:[]);
  const queue=start?[start]:[];
  for(let i=0;i<queue.length;i++) for(const edge of network.links.get(queue[i])) if(!reached.has(edge.b.id)) {
    reached.add(edge.b.id);queue.push(edge.b.id);
  }
  const isolated=layout.nodes.filter(node=>!connected.has(node.id)).map(node=>node.id);
  const unreachable=layout.nodes.filter(node=>!reached.has(node.id)).map(node=>node.id);
  if(isolated.length) warnings.push(isolated.length+' điểm rời: '+isolated.slice(0,20).join(', ')+'.');
  if(unreachable.length) warnings.push(unreachable.length+' điểm không thể đến từ '+start+': '+unreachable.slice(0,20).join(', ')+'.');
  return {errors,warnings};
}

export function appendRoutes(layout,entities,id,layer='AGV_LINE') {
  const nodes=[...layout.nodes],edges=[...layout.edges],used=new Set(nodes.map(node=>node.id));
  let sequence=1,added=0;
  const grid=new Map(),epsilon=layout.cad?.unit==='m'?1e-8:1e-5;
  const cell=(p)=>[Math.floor(p.x/epsilon),Math.floor(p.y/epsilon)];
  const index=node=>{
    const [x,y]=cell(node),key=x+','+y;
    if(!grid.has(key)) grid.set(key,[]);
    grid.get(key).push(node);
  };
  for(const node of nodes) index(node);
  function endpoint(p) {
    const xy=invertY(p),[x,y]=cell(xy);
    for(let j=-1;j<=1;j++) for(let i=-1;i<=1;i++) {
      const found=grid.get((x+i)+','+(y+j))?.find(node=>distance(node,xy)<=epsilon);
      if(found) return found.id;
    }
    while(used.has('P'+sequence)) sequence++;
    const node={...xy,id:'P'+sequence,type:'point',layer};
    used.add(node.id);nodes.push(node);index(node);
    return node.id;
  }
  for(const entity of entities) {
    if(!['line','polyline','rectangle','arc','circle'].includes(entity.type)) continue;
    const pieces=entity.type==='circle'?
      Array.from({length:4},(_,i)=>({...entity,start:i*TAU/4,sweep:TAU/4})):curveParts(entity);
    for(const piece of pieces) {
      const a=piece.c?at(piece.c,piece.r,piece.start):piece.a;
      const b=piece.c?at(piece.c,piece.r,piece.start+piece.sweep):piece.b;
      if(distance(a,b)<=epsilon) continue;
      const from=endpoint(a),to=endpoint(b);
      if(from===to) continue;
      edges.push({id:id(),from,to,enabled:true,oneWay:false,
        ...(piece.c&&{arc:{c:invertY(piece.c),r:piece.r,start:-piece.start,sweep:-piece.sweep}})});
      added++;
    }
  }
  return {layout:{...layout,nodes,edges},added};
}

export function graphBounds(layout) {
  const points=layout.nodes.map(node=>point(node.x,node.y));
  const extras=layout.edges.flatMap(edge=>{
    if(edge.arc) {
      const box=entityBounds({type:'arc',...edge.arc});
      return [point(box.minX,box.minY),point(box.maxX,box.maxY)];
    }
    return edge.control?[edge.control]:edge.via??[];
  });
  return bounds([...points,...extras]);
}
