import {EPS,TAU,add,angle,at,bounds,containsAngle,cross,curveParts,distance,dimensionGeometry,dot,entityBounds,finitePoint,
  includesBox,boxesOverlap,mul,normalized,point,sub,unitRatio} from './model.js';

export function designerDistance(text,unit) {
  const match=/^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*(mm|m)?\s*$/i.exec(text);
  return match?Number(match[1])*unitRatio(match[2]?.toLowerCase()??'m',unit):NaN;
}

export function designerPoint(text,unit,origin,cursor,ortho=false) {
  const factor=unitRatio('m',unit);
  if(/[<,]/.test(text)) {
    const result=coordinates(text,origin&&mul(origin,1/factor),cursor&&mul(cursor,1/factor),ortho);
    return result&&mul(result,factor);
  }
  const value=designerDistance(text,unit);
  return Number.isFinite(value)?coordinates(String(value),origin,cursor,ortho):null;
}

export function linearStation(a,b,atDistance) {
  const length=distance(a,b);
  return length>EPS&&Number.isFinite(atDistance)&&atDistance>=0&&atDistance<=length?
    add(a,mul(sub(b,a),atDistance/length)):null;
}

export function coordinates(value,origin=point(0,0),cursor,ortho=false) {
  const match=/^(@)?\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([,<])\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i.exec(value);
  if(match) {
    const a=Number(match[2]),b=Number(match[4]);
    const result=match[3]==='<'?at(match[1]?origin:point(0,0),a,b*Math.PI/180):add(match[1]?origin:point(0,0),point(a,b));
    return finitePoint(result)?result:null;
  }
  if(value.trim()&&Number.isFinite(Number(value))&&cursor&&distance(origin,cursor)>EPS) {
    const target=ortho?restrictOrtho(origin,cursor):cursor;
    const result=at(origin,Number(value),angle(origin,target));
    return finitePoint(result)?result:null;
  }
  return null;
}

export function restrictOrtho(base,p) {
  return Math.abs(p.x-base.x)>=Math.abs(p.y-base.y)?point(p.x,base.y):point(base.x,p.y);
}
export function nearestLine(p,{a,b},infinite=false) {
  const v=sub(b,a),length=dot(v,v);
  if(length<EPS*EPS) return a;
  const t=dot(sub(p,a),v)/length;
  return add(a,mul(v,infinite?t:Math.max(0,Math.min(1,t))));
}
export function nearestPart(p,part) {
  if(!part.c) return nearestLine(p,part);
  const a=angle(part.c,p);
  if(containsAngle(part,a)) return at(part.c,part.r,a);
  const start=at(part.c,part.r,part.start),end=at(part.c,part.r,part.start+part.sweep);
  return distance(p,start)<=distance(p,end)?start:end;
}

export function lineIntersection(a,b) {
  const r=sub(a.b,a.a),s=sub(b.b,b.a);
  const denominator=cross(r,s);
  if(Math.abs(denominator)<=EPS*Math.hypot(r.x,r.y)*Math.hypot(s.x,s.y)) return null;
  const between=sub(b.a,a.a);
  const t=cross(between,s)/denominator;
  return {p:add(a.a,mul(r,t)),t,u:cross(between,r)/denominator};
}

function lineArc(line,arc,infinite) {
  const nearest=nearestLine(arc.c,line,true),d=distance(nearest,arc.c);
  const len=distance(line.a,line.b);
  if(len<EPS||d>arc.r+EPS) return [];
  const offset=mul(sub(line.b,line.a),Math.sqrt(Math.max(0,arc.r*arc.r-d*d))/len);
  return [add(nearest,offset),sub(nearest,offset)].filter(p=>
    containsAngle(arc,angle(arc.c,p))&&(infinite||distance(nearestLine(p,line),p)<EPS));
}
function arcArc(a,b) {
  const d=distance(a.c,b.c);
  if(d<EPS||d>a.r+b.r+EPS||d<Math.abs(a.r-b.r)-EPS) return [];
  const uv=mul(sub(b.c,a.c),1/d);
  const x=(a.r*a.r-b.r*b.r+d*d)/(2*d);
  const h=Math.sqrt(Math.max(0,a.r*a.r-x*x));
  const p=add(a.c,mul(uv,x)),q=mul(point(-uv.y,uv.x),h);
  return [add(p,q),sub(p,q)].filter(p=>containsAngle(a,angle(a.c,p))&&containsAngle(b,angle(b.c,p)));
}
export function intersections(a,b,extendFirst=false) {
  if(a.c&&b.c) return arcArc(a,b);
  if(b.c) return lineArc(a,b,extendFirst);
  if(a.c) return lineArc(b,a,false);
  const match=lineIntersection(a,b);
  const between=t=>t>=-EPS&&t<=1+EPS;
  return match&&(extendFirst||between(match.t))&&between(match.u)?[match.p]:[];
}

function parts(entity) {
  if(entity.type==='dimension') {
    const [a,b,c,d]=dimensionGeometry(entity);
    return [{a,b:c},{a:c,b:d},{a:d,b}];
  }
  return curveParts(entity);
}
export function hitDistance(entity,p) {
  if(entity.type==='text') {
    const box=entityBounds(entity);
    const x=Math.max(box.minX,Math.min(box.maxX,p.x));
    const y=Math.max(box.minY,Math.min(box.maxY,p.y));
    return distance(point(x,y),p);
  }
  return Math.min(Infinity,...parts(entity).map(part=>distance(nearestPart(p,part),p)));
}
export function intersectsBox(entity,box) {
  const extents=entityBounds(entity);
  if(!boxesOverlap(extents,box)) return false;
  if(includesBox(box,extents)||entity.type==='text') return true;
  const corners=[point(box.minX,box.minY),point(box.maxX,box.minY),point(box.maxX,box.maxY),point(box.minX,box.maxY)];
  return parts(entity).some(part=>{
    const a=part.c?at(part.c,part.r,part.start):part.a;
    const b=part.c?at(part.c,part.r,part.start+part.sweep):part.b;
    return includesBox(box,bounds([a]))||includesBox(box,bounds([b]))||
      corners.some((c,i)=>intersections(part,{a:c,b:corners[(i+1)%4]}).length);
  });
}

export const snapModes={endpoint:'Endpoint',midpoint:'Midpoint',center:'Center',intersection:'Intersection',nearest:'Nearest'};
export function objectSnap(p,entities,tolerance,modes,extra=[]) {
  let primary,secondary,nearest;
  function pick(candidate,best) {
    const delta=distance(p,candidate);
    return delta<=tolerance&&(!best||delta<best.delta)?{p:candidate,delta}:best;
  }
  const nearby=[];
  if(modes.endpoint) for(const candidate of extra) primary=pick(candidate,primary);
  for(const entity of entities) {
    for(const part of parts(entity)) {
      const close=nearestPart(p,part);
      if(modes.nearest) nearest=pick(close,nearest);
      if(modes.intersection&&distance(p,close)<=tolerance&&nearby.length<200) {
        for(const prior of nearby) for(const candidate of intersections(part,prior)) primary=pick(candidate,primary);
        nearby.push(part);
      }
      if(part.c) {
        if(modes.center) secondary=pick(part.c,secondary);
        if(Math.abs(part.sweep)<TAU-EPS) {
          if(modes.endpoint) for(const a of [part.start,part.start+part.sweep]) primary=pick(at(part.c,part.r,a),primary);
          if(modes.midpoint) secondary=pick(at(part.c,part.r,part.start+part.sweep/2),secondary);
        }
      } else {
        if(modes.endpoint) {primary=pick(part.a,primary);primary=pick(part.b,primary);}
        if(modes.midpoint) secondary=pick(mul(add(part.a,part.b),.5),secondary);
      }
    }
  }
  if(primary&&secondary) return primary.delta<=secondary.delta?primary.p:secondary.p;
  return (primary??secondary??nearest)?.p;
}

export function transform(entity,fn,scale=1,flip=false) {
  if(entity.c) {
    const c=fn(entity.c);
    const next={...entity,c,r:entity.r*Math.abs(scale)};
    if(entity.type==='arc') {
      next.start=angle(c,fn(at(entity.c,entity.r,entity.start)));
      next.sweep=flip?-entity.sweep:entity.sweep;
    }
    return next;
  }
  if(entity.type==='text') {
    const p=fn(entity.p);
    return {...entity,p,height:entity.height*Math.abs(scale),rotation:angle(p,fn(at(entity.p,1,entity.rotation??0)))};
  }
  return {...entity,points:entity.points.map(fn),...(flip&&entity.bulges&&{bulges:entity.bulges.map(value=>-value)})};
}

export function offsetEntity(entity,p,d) {
  if(!(d>EPS)) return null;
  if(entity.c) {
    const r=entity.r+(distance(p,entity.c)>=entity.r?d:-d);
    return r>EPS?{...entity,r}:null;
  }
  if(!['line','polyline','rectangle'].includes(entity.type)||entity.bulges?.some(Boolean)) return null;
  const lines=curveParts(entity);
  const nearest=lines.reduce((best,line)=>!best||distance(p,nearestPart(p,line))<distance(p,nearestPart(p,best))?line:best,null);
  if(!nearest||distance(nearest.a,nearest.b)<EPS) return null;
  const side=Math.sign(cross(sub(nearest.b,nearest.a),sub(p,nearest.a)))||1;
  const shifted=lines.map(line=>{
    const v=sub(line.b,line.a),len=Math.hypot(v.x,v.y);
    const off=mul(point(-v.y,v.x),side*d/Math.max(len,EPS));
    return {a:add(line.a,off),b:add(line.b,off)};
  });
  const points=shifted.map((line,i)=>{
    const prior=i>0?shifted[i-1]:entity.closed?shifted.at(-1):null;
    return prior?lineIntersection(prior,line)?.p??line.a:line.a;
  });
  if(!entity.closed) points.push(shifted.at(-1).b);
  return {...entity,points};
}

export function cutLine(entity,side,cutter,extend) {
  if(entity.type!=='line') return null;
  const a=entity.points[0],b=entity.points[1],line={a,b};
  const ends=distance(side,b)<distance(side,a)?1:0;
  const tOf=p=>dot(sub(p,a),sub(b,a))/dot(sub(b,a),sub(b,a));
  const candidates=parts(cutter).flatMap(part=>intersections(line,part,extend))
    .filter(p=>{
      const t=tOf(p);
      return extend?ends===0?t<-EPS:t>1+EPS:t>EPS&&t<1-EPS;
    });
  if(!candidates.length) return null;
  const start=ends===0?a:b;
  candidates.sort((a,b)=>distance(start,a)-distance(start,b));
  return {...entity,points:ends===0?[candidates[0],b]:[a,candidates[0]]};
}

export function filletLines(first,second,radius) {
  if(first.entity.type!=='line'||second.entity.type!=='line'||!(radius>EPS)) return null;
  const asLine=({entity:{points:[a,b]}})=>({a,b});
  const l=asLine(first),m=asLine(second),junction=lineIntersection(l,m)?.p;
  if(!junction) return null;
  function ray(line,p) {
    const axis=mul(sub(line.b,line.a),1/distance(line.a,line.b));
    const direction=mul(axis,Math.sign(dot(sub(p,junction),axis))||1);
    const end=dot(sub(line.a,junction),direction)>dot(sub(line.b,junction),direction)?0:1;
    return {direction,end,reach:dot(sub(end===0?line.a:line.b,junction),direction)};
  }
  const a=ray(l,first.p),b=ray(m,second.p);
  const theta=Math.acos(Math.max(-1,Math.min(1,dot(a.direction,b.direction))));
  if(theta<EPS||Math.PI-theta<EPS) return null;
  const length=radius/Math.tan(theta/2);
  if(length>=a.reach-EPS||length>=b.reach-EPS) return null;
  const bisector=add(a.direction,b.direction);
  const center=add(junction,mul(bisector,radius/(Math.sin(theta/2)*Math.hypot(bisector.x,bisector.y))));
  const tangent1=add(junction,mul(a.direction,length)),tangent2=add(junction,mul(b.direction,length));
  const start=angle(center,tangent1);
  const sweep=normalized(angle(center,tangent2)-start);
  const withTangent=(entity,ray,p)=>({...entity,points:ray.end===0?[entity.points[0],p]:[p,entity.points[1]]});
  return {a:withTangent(first.entity,a,tangent1),b:withTangent(second.entity,b,tangent2),
    arc:{type:'arc',c:center,r:radius,start,sweep:sweep>Math.PI?sweep-TAU:sweep}};
}
