function along(a,b,t) {
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t};
}
const lineLength=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

export function pointOnSegment(segment,t) {
  const {a,b,control,via,arc}=segment;
  if(arc) {
    const theta=arc.start+arc.sweep*t;
    return {x:arc.c.x+arc.r*Math.cos(theta),y:arc.c.y+arc.r*Math.sin(theta)};
  }
  if(via?.length) {
    const path=[a,...via,b];
    let distance=(segment.length??segmentLength(segment))*t;
    for(let i=1;i<path.length;i++) {
      const length=lineLength(path[i-1],path[i]);
      if(distance<=length&&length) return along(path[i-1],path[i],distance/length);
      distance-=length;
    }
    return b;
  }
  if(!control) return along(a,b,t);
  const left=1-t;
  return {
    x:left*left*a.x+2*left*t*control.x+t*t*b.x,
    y:left*left*a.y+2*left*t*control.y+t*t*b.y
  };
}

export function segmentLength(segment) {
  if(segment.arc) return segment.arc.r*Math.abs(segment.arc.sweep);
  if(segment.via?.length) {
    const path=[segment.a,...segment.via,segment.b];
    return path.slice(1).reduce((sum,p,index)=>sum+lineLength(path[index],p),0);
  }
  if(!segment.control) return lineLength(segment.a,segment.b);
  let previous=segment.a;
  let length=0;
  for(let i=1;i<=32;i++) {
    const point=pointOnSegment(segment,i/32);
    length+=lineLength(point,previous);
    previous=point;
  }
  return length;
}

export function motionPosition(motion,elapsed) {
  const progress=Math.max(0,Math.min(1,elapsed/motion.duration));
  const end={x:motion.end.x,y:motion.end.y};
  if(progress===1) return end;
  const timed=motion.travelTime>0;
  let remaining=progress*(timed?motion.travelTime:motion.distance??motion.cost);
  for(const segment of motion.segments) {
    const span=timed?segment.ms:segment.length;
    if(remaining<=span) return pointOnSegment(segment,span?remaining/span:1);
    remaining-=span;
  }
  return end;
}

export function svgSegment(a,b,{arc,via,control}={}) {
  if(arc) return 'M '+a.x+' '+a.y+' A '+arc.r+' '+arc.r+' 0 '+(Math.abs(arc.sweep)>Math.PI?1:0)+' '+
    (arc.sweep>0?1:0)+' '+b.x+' '+b.y;
  if(control) return 'M '+a.x+' '+a.y+' Q '+control.x+' '+control.y+' '+b.x+' '+b.y;
  return 'M '+[a,...(via??[]),b].map(p=>p.x+' '+p.y).join(' L ');
}
