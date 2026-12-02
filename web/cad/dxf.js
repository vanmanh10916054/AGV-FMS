import {EPS,TAU,angle,at,curveParts,dimensionGeometry,distance,finitePoint,hexColor,makeDrawing,normalized,point,unitRatio}
  from './model.js';

const identity=[1,0,0,1,0,0];
const degrees=a=>a*180/Math.PI;
const radians=a=>a*Math.PI/180;
const palette=['#9ab0c2','#f04c60','#e7c756','#62d28a','#49d4dd','#6595f5','#cf72ef','#e5edf5','#8190a0','#b9c7d8'];
const get=(pairs,code)=>pairs.find(pair=>pair[0]===code)?.[1];
const num=(pairs,code,fallback=NaN)=>Number(get(pairs,code)??fallback);
const pos=(pairs,code=10)=>point(num(pairs,code),num(pairs,code+10));
const decode=text=>text.replace(/\\U\+([a-f\d]{4})/gi,(_,code)=>String.fromCharCode(parseInt(code,16)));
const apply=([a,b,c,d,x,y],p)=>point(a*p.x+c*p.y+x,b*p.x+d*p.y+y);
function multiply([a,b,c,d,x,y],[e,f,g,h,u,v]) {
  return [a*e+c*f,b*e+d*f,a*g+c*h,b*g+d*h,a*u+c*v+x,b*u+d*v+y];
}
function insertion(pivot,base,sx,sy,rotation,offset) {
  const cos=Math.cos(rotation),sin=Math.sin(rotation);
  const matrix=[cos*sx,sin*sx,-sin*sy,cos*sy,0,0];
  const p=apply(matrix,base);
  matrix[4]=pivot.x-p.x+cos*offset.x-sin*offset.y;
  matrix[5]=pivot.y-p.y+sin*offset.x+cos*offset.y;
  return matrix;
}

function records(source) {
  if(source.startsWith('AutoCAD Binary DXF')||source.includes('\0')) throw Error('Tệp cần ở định dạng DXF ASCII.');
  const lines=source.replace(/^\uFEFF/,'').trimEnd().split(/\r?\n/);
  if(lines.length%2) throw Error('DXF có cặp mã/giá trị chưa hoàn chỉnh.');
  const sections=new Map();
  let section,current;
  for(let i=0;i<lines.length;i+=2) {
    const code=Number(lines[i].trim()),value=code===1||code===3?lines[i+1].trimEnd():lines[i+1].trim();
    if(!/^\d+$/.test(lines[i].trim())) throw Error('Mã nhóm DXF không hợp lệ tại dòng '+(i+1)+'.');
    if(code===0&&value==='SECTION') {
      if(lines[i+2]?.trim()!=='2') throw Error('DXF thiếu tên section.');
      const name=lines[i+3]?.trim();
      section=sections.get(name)??[];
      sections.set(name,section);
      current={type:'HEADER',pairs:[]};section.push(current);i+=2;
    } else if(code===0&&value==='ENDSEC') {
      section=undefined;current=undefined;
    } else if(section&&code===0) {
      current={type:value.toUpperCase(),pairs:[]};section.push(current);
    } else if(current) current.pairs.push([code,value]);
  }
  if(!sections.has('ENTITIES')) throw Error('DXF thiếu section ENTITIES.');
  return sections;
}

function vertices(pairs) {
  const points=[],bulges=[];
  for(const [code,value] of pairs) {
    const last=points.at(-1);
    if(code===10) {points.push(point(Number(value),NaN));bulges.push(0);}
    else if(code===20&&last) last.y=Number(value);
    else if(code===42&&last) bulges[bulges.length-1]=Number(value);
  }
  return {points,bulges};
}
function dxfLayer(pairs) {
  const name=decode(get(pairs,2)??'0');
  const index=num(pairs,62,7),rgb=num(pairs,420,-1);
  const color=rgb>=0&&rgb<=0xffffff?'#'+rgb.toString(16).padStart(6,'0'):palette[Math.abs(index)%10];
  const flags=num(pairs,70,0);
  return {name,color,lineType:get(pairs,6)??'CONTINUOUS',visible:index>=0&&!(flags&1),locked:Boolean(flags&4)};
}
function declaredUnit(header) {
  const pairs=header?.[0]?.pairs??[];
  const index=pairs.findIndex(([code,value])=>code===9&&value==='$INSUNITS');
  return index<0?0:Number(pairs[index+1]?.[1]);
}

function splinePoints(pairs) {
  const degree=num(pairs,71),control=vertices(pairs).points;
  const knots=pairs.filter(([code])=>code===40).map(([,value])=>Number(value));
  const weights=pairs.filter(([code])=>code===41).map(([,value])=>Number(value));
  const n=control.length;
  if(!Number.isInteger(degree)||degree<1||degree>10||n<=degree||n>1024||knots.length!==n+degree+1||
    knots.some((value,i)=>!Number.isFinite(value)||(i>0&&value<knots[i-1]))||!control.every(finitePoint)||
    (weights.length&&(weights.length!==n||weights.some(value=>!Number.isFinite(value)||value<=0)))||
    knots[degree]>=knots[n]) return;
  let span=degree;
  const count=Math.min(1024,Math.max(32,n*8));
  return Array.from({length:count+1},(_,i)=>{
    const t=knots[degree]+(knots[n]-knots[degree])*i/count;
    while(span<n-1&&t>=knots[span+1]) span++;
    const work=Array.from({length:degree+1},(_,j)=>{
      const index=span-degree+j,w=weights[index]??1;
      return [control[index].x*w,control[index].y*w,w];
    });
    for(let k=1;k<=degree;k++) for(let j=degree;j>=k;j--) {
      const index=span-degree+j,b=knots[index+degree+1-k],a=knots[index];
      const alpha=b===a?0:(t-a)/(b-a);
      work[j]=work[j].map((value,axis)=>value*alpha+work[j-1][axis]*(1-alpha));
    }
    const [x,y,w]=work[degree];
    return point(x/w,y/w);
  });
}

export function readCadDxf(source,{unit='mm',assume=unit}={}) {
  const sections=records(source),layers=new Map(),blocks=new Map(),warnings=new Set(),entities=[];
  const from=declaredUnit(sections.get('HEADER'));
  if(from&&![4,6].includes(from)) throw Error('Đơn vị DXF chưa hỗ trợ (INSUNITS '+from+'). Hãy xuất lại bằng mm hoặc m.');
  const native=from===4?'mm':from===6?'m':assume;
  if(!from) warnings.add('DXF không khai báo đơn vị. Dùng '+native+'.');
  const ratio=unitRatio(native,unit);
  for(const record of sections.get('TABLES')??[]) if(record.type==='LAYER') {
    const layer=dxfLayer(record.pairs);
    layers.set(layer.name,layer);
  }
  let block;
  for(const record of sections.get('BLOCKS')??[]) {
    if(record.type==='BLOCK') {
      const name=get(record.pairs,2);
      let base=pos(record.pairs);
      if(!finitePoint(base)) base=point(0,0);
      block={base,records:[]};
      blocks.set(name,block);
    } else if(record.type==='ENDBLK') block=undefined;
    else if(block) block.records.push(record);
  }
  let operations=0,verticesUsed=0;
  const sample=(part,matrix)=>{
    const length=Math.max(3,Math.ceil(Math.abs(part.sweep)/(Math.PI/48)));
    return Array.from({length:length+1},(_,i)=>apply(matrix,at(part.c,part.r,part.start+part.sweep*i/length)));
  };
  function push(entity,layer,matrix) {
    if(entities.length>=20000) throw Error('DXF vượt giới hạn 20.000 đối tượng sau khi mở block.');
    const [a,b,c,d]=matrix;
    const xScale=Math.hypot(a,b),yScale=Math.hypot(c,d);
    const uniform=Math.abs(xScale-yScale)<=EPS*Math.max(xScale,yScale)&&Math.abs(a*c+b*d)<=EPS*xScale*yScale;
    const reflected=a*d-b*c<0;
    let result;
    if(entity.c) {
      const c=apply(matrix,entity.c);
      if(uniform) result={...entity,c,r:entity.r*xScale,
        ...(entity.type==='arc'&&{start:angle(c,apply(matrix,at(entity.c,entity.r,entity.start))),sweep:entity.sweep*(reflected?-1:1)})};
      else {
        warnings.add('Cung/tròn trong block có tỷ lệ X/Y khác nhau được xấp xỉ bằng đa tuyến.');
        result={type:'polyline',points:sample(curveParts(entity)[0],matrix),closed:entity.type==='circle'};
        if(result.closed) result.points.pop();
      }
    } else if(entity.type==='text') {
      const p=apply(matrix,entity.p);
      result={...entity,p,height:entity.height*yScale,rotation:angle(p,apply(matrix,at(entity.p,1,entity.rotation)))};
      if(!uniform||reflected) warnings.add('Văn bản trong block với biến đổi không đều phản ánh vị trí và hướng, dùng chữ thường thay cho kéo giãn hoặc lật chữ.');
    } else if(entity.bulges?.some(Boolean)&&!uniform) {
      warnings.add('Cung của đa tuyến trong block có tỷ lệ X/Y khác nhau được xấp xỉ bằng đoạn thẳng.');
      result={type:'polyline',closed:entity.closed,points:curveParts(entity).flatMap((part,i)=>{
        const list=part.c?sample(part,matrix):[apply(matrix,part.a),apply(matrix,part.b)];
        return i?list.slice(1):list;
      })};
      if(result.closed) result.points.pop();
    } else result={...entity,points:entity.points.map(p=>apply(matrix,p)),
      ...(entity.bulges&&reflected&&{bulges:entity.bulges.map(value=>-value)})};
    const valid=result.points?result.points.length<=5000&&result.points.every(finitePoint):
      result.c?finitePoint(result.c)&&Number.isFinite(result.r)&&result.r>EPS&&result.r<=1e9:
        finitePoint(result.p)&&Number.isFinite(result.height)&&result.height>EPS;
    if(!valid) {warnings.add('Bỏ qua hình học bị lỗi, quá lớn hoặc vượt phạm vi tọa độ.');return;}
    verticesUsed+=result.points?.length??1;
    if(verticesUsed>400000) throw Error('DXF vượt ngân sách 400.000 điểm hình học.');
    if(!layers.has(layer)) layers.set(layer,{name:decode(layer),color:'#9ab0c2',visible:true,locked:false});
    entities.push({...result,layer});
  }
  function walk(rows,matrix,parent,path=[]) {
    for(let i=0;i<rows.length;i++) {
      if(++operations>120000) throw Error('DXF mở rộng quá nhiều đối tượng hoặc block.');
      const {type,pairs}=rows[i];
      if(type==='HEADER') continue;
      const sourceLayer=decode(get(pairs,8)??'0');
      const layer=sourceLayer==='0'&&parent?parent:sourceLayer;
      if(Math.abs(num(pairs,210,0))>EPS||Math.abs(num(pairs,220,0))>EPS||Math.abs(num(pairs,230,1)-1)>EPS||num(pairs,67,0)===1) {
        warnings.add(type+' dùng mặt phẳng khác XY hoặc Paper Space.');continue;
      }
      if(type==='INSERT') {
        const name=get(pairs,2);
        const found=blocks.get(name),pivot=pos(pairs);
        if(!found||path.includes(name)||path.length>=12||!finitePoint(pivot)) {
          warnings.add('INSERT bỏ qua block '+(name??'?')+' (thiếu, lặp hoặc quá sâu).');continue;
        }
        const sx=num(pairs,41,1),sy=num(pairs,42,1),rotation=radians(num(pairs,50,0));
        const columns=num(pairs,70,1),lines=num(pairs,71,1);
        if(!Number.isFinite(sx*sy*rotation)||!sx||!sy||!Number.isInteger(columns)||!Number.isInteger(lines)||
          columns<1||lines<1||columns*lines>5000) {warnings.add('INSERT có hệ số hoặc mảng không hợp lệ.');continue;}
        for(let row=0;row<lines;row++) for(let column=0;column<columns;column++) {
          const offset=point(column*num(pairs,44,0),row*num(pairs,45,0));
          walk(found.records,multiply(matrix,insertion(pivot,found.base,sx,sy,rotation,offset)),layer,[...path,name]);
        }
        continue;
      }
      if(type==='DIMENSION') {
        const name=get(pairs,2),block=blocks.get(name);
        if(block&&!path.includes(name)&&path.length<12) {
          walk(block.records,matrix,layer,[...path,name]);
          warnings.add('DIMENSION dùng block hiển thị và không giữ ràng buộc kích thước.');
        } else warnings.add('DIMENSION thiếu block hiển thị hoặc tham chiếu lặp.');
        continue;
      }
      let entity;
      if(type==='LINE') entity={type:'line',points:[pos(pairs),pos(pairs,11)]};
      else if(type==='CIRCLE'||type==='ARC') {
        const start=radians(num(pairs,50,0)),end=radians(num(pairs,51,0));
        const sweep=normalized(end-start);
        if(type==='ARC'&&(!Number.isFinite(sweep)||sweep<EPS)) {warnings.add('ARC có góc bằng 0 hoặc không hợp lệ.');continue;}
        entity={type:type.toLowerCase(),c:pos(pairs),r:num(pairs,40),...(type==='ARC'&&{start,sweep})};
      } else if(type==='ELLIPSE') {
        const c=pos(pairs),major=pos(pairs,11),ratio=num(pairs,40),start=num(pairs,41,0),end=num(pairs,42,2*Math.PI);
        if(!finitePoint(c)||!finitePoint(major)||!Number.isFinite(ratio)||ratio<=0||
          !(Math.hypot(major.x,major.y)>EPS)||!Number.isFinite(start+end)) {warnings.add('ELLIPSE không hợp lệ.');continue;}
        const delta=end-start,sweep=Math.abs(delta)>=2*Math.PI-EPS?2*Math.PI:normalized(delta);
        if(sweep<EPS) continue;
        const closed=sweep>=2*Math.PI-EPS,count=Math.max(8,Math.ceil(sweep*24));
        entity={type:'polyline',closed,sourceType:type,points:Array.from({length:count+(closed?0:1)},(_,i)=>{
          const angle=start+i*sweep/count;
          return point(c.x+major.x*Math.cos(angle)-ratio*major.y*Math.sin(angle),
            c.y+major.y*Math.cos(angle)+ratio*major.x*Math.sin(angle));
        })};
      } else if(type==='SPLINE') {
        const points=splinePoints(pairs);
        if(!points) {warnings.add('SPLINE thiếu dữ liệu điểm điều khiển hoặc nút hợp lệ.');continue;}
        entity={type:'polyline',points,closed:Boolean(num(pairs,70,0)&1),sourceType:type};
      } else if(type==='HATCH') {
        const boundaries=[];
        for(const pair of pairs) {
          if(pair[0]===92) boundaries.push([]);
          if(boundaries.length) boundaries.at(-1).push(pair);
        }
        for(const boundary of boundaries) {
          if(!(num(boundary,92,0)&2)) continue;
          const start=boundary.findIndex(([code])=>code===93),count=num(boundary,93,0);
          if(start<0||!Number.isInteger(count)||count<2||count>5000) continue;
          const list=boundary.slice(start+1);
          const end=list.findIndex(([code])=>![10,20,42].includes(code));
          const {points,bulges}=vertices(end<0?list:list.slice(0,end));
          if(points.length===count) push({type:'polyline',points,bulges,closed:num(boundary,73,1)===1},layer,matrix);
        }
        warnings.add('HATCH chỉ hiển thị biên đa tuyến. Pattern và biên dạng edge chưa hỗ trợ.');
        continue;
      } else if(type==='LWPOLYLINE') entity={type:'polyline',...vertices(pairs),closed:Boolean(num(pairs,70,0)&1)};
      else if(type==='POLYLINE') {
        const points=[],bulges=[];
        while(rows[i+1]?.type==='VERTEX') {
          const info=rows[++i].pairs;
          points.push(pos(info));bulges.push(num(info,42,0));
        }
        if(rows[i+1]?.type==='SEQEND') i++;
        const flags=num(pairs,70,0);
        if(flags&88) {warnings.add('POLYLINE 3D hoặc mesh.');continue;}
        entity={type:'polyline',points,bulges,closed:Boolean(flags&1)};
      } else if(type==='TEXT'||type==='MTEXT') {
        const raw=pairs.filter(([code])=>code===1||code===3).map(([,value])=>value).join('');
        if(!raw) continue;
        const rotation=type==='TEXT'?radians(num(pairs,50,0)):get(pairs,11)!==undefined?Math.atan2(num(pairs,21,0),num(pairs,11)):num(pairs,50,0);
        const alignment=type==='TEXT'&&(num(pairs,72,0)!==0||num(pairs,73,0)!==0);
        if(alignment || /\\[A-Za-z][^\\;]+;/.test(raw)) warnings.add('Định dạng/căn lề nâng cao của TEXT/MTEXT được đơn giản hóa.');
        const p=alignment&&finitePoint(pos(pairs,11))?pos(pairs,11):pos(pairs);
        const text=decode(raw).replace(/\\P/gi,'\n').replace(/\\[ACFHQTW][^;]*;/gi,'').replace(/[{}]/g,'').slice(0,4000);
        entity={type:'text',text,p,height:num(pairs,40,2.5),rotation,sourceType:type};
      } else {
        warnings.add('Entity chưa hỗ trợ: '+type+'.');
        continue;
      }
      if(entity.points&&entity.points.length<2) {warnings.add(type+' thiếu điểm.');continue;}
      const rgb=num(pairs,420,-1),aci=num(pairs,62,256),lineType=get(pairs,6);
      if(rgb>=0&&rgb<=0xffffff) entity.color='#'+rgb.toString(16).padStart(6,'0');
      else if(aci>0&&aci<256) entity.color=palette[aci%10];
      if(lineType&&!/^(bylayer|byblock)$/i.test(lineType)) entity.lineType=lineType;
      push(entity,layer,matrix);
    }
  }
  walk(sections.get('ENTITIES'),multiply(identity,[ratio,0,0,ratio,0,0]));
  if(!entities.length&&!warnings.size) throw Error('DXF không chứa đối tượng trong Model Space.');
  return {entities,layers:[...layers.values()],warnings:[...warnings],nativeUnit:native};
}

const safeName=name=>name.replace(/[<>\/\\":;?*|,=\x00-\x1f]/g,'_').slice(0,64)||'0';
const ascii=text=>Array.from(text,character=>character.codePointAt(0)>126?
  character.split('').map(code=>'\\U+'+code.charCodeAt(0).toString(16).padStart(4,'0')).join(''):
  character).join('').replace(/\r?\n/g,'\\P');
export function exportCadDxf(layout,includeGraph=[]) {
  const pairs=[];
  const emit=(...values)=>pairs.push(...values);
  let handle=256;
  const nextHandle=()=> (handle++).toString(16).toUpperCase();
  const xy=(p,code=10)=>emit(code,p.x,code+10,p.y,code+20,0);
  const layerNames=new Map();
  const used=new Set();
  for(const layer of layout.cad.layers) {
    const base=safeName(layer.name);
    let name=base,i=2;
    while(used.has(name.toUpperCase())) name=base.slice(0,55)+'_'+i++;
    used.add(name.toUpperCase());layerNames.set(layer.id,ascii(name));
  }
  emit(0,'SECTION',2,'HEADER',9,'$ACADVER',1,'AC1027',9,'$INSUNITS',70,layout.cad.unit==='m'?6:4,0,'ENDSEC');
  const layerTable=nextHandle();
  emit(0,'SECTION',2,'TABLES',0,'TABLE',2,'LAYER',5,layerTable,330,'0',100,'AcDbSymbolTable',70,layout.cad.layers.length);
  for(const layer of layout.cad.layers) {
    emit(0,'LAYER',5,nextHandle(),330,layerTable,100,'AcDbSymbolTableRecord',100,'AcDbLayerTableRecord',2,layerNames.get(layer.id),70,layer.locked?4:0,
      62,layer.visible?7:-7,420,hexColor(layer.color)?parseInt(layer.color.slice(1),16):0xffffff,6,'CONTINUOUS');
  }
  emit(0,'ENDTAB',0,'ENDSEC',0,'SECTION',2,'ENTITIES');
  function entity(shape) {
    const layer=layerNames.get(shape.layer)??layerNames.get('AGV_LINE')??'0';
    const start=(type,subclass)=>emit(0,type,5,nextHandle(),100,'AcDbEntity',8,layer,100,subclass);
    if(shape.type==='line') {start('LINE','AcDbLine');xy(shape.points[0]);xy(shape.points[1],11);}
    else if(shape.type==='circle'||shape.type==='arc') {
      start(shape.type.toUpperCase(),'AcDbCircle');xy(shape.c);emit(40,shape.r);
      if(shape.type==='arc') {
        const a=shape.sweep<0?shape.start+shape.sweep:shape.start;
        emit(100,'AcDbArc',50,degrees(normalized(a)),51,degrees(normalized(a+Math.abs(shape.sweep))));
      }
    } else if(shape.type==='text') {
      const text=ascii(shape.text),multi=shape.sourceType==='MTEXT'||text.includes('\\P')||text.length>249;
      if(multi) {
        start('MTEXT','AcDbMText');xy(shape.p);emit(40,shape.height,71,1);
        const direction=at(point(0,0),1,shape.rotation??0);
        xy(direction,11);
        const chunks=text.match(/.{1,248}/g)??[''];
        for(const [i,chunk] of chunks.entries()) emit(i===chunks.length-1?1:3,chunk);
      } else {
        start('TEXT','AcDbText');xy(shape.p);emit(40,shape.height,1,text,50,degrees(shape.rotation??0),100,'AcDbText',73,0);
      }
    } else if(shape.type==='dimension') {
      const [a,b,c,d]=dimensionGeometry(shape);
      for(const points of [[a,c],[c,d],[d,b]]) entity({type:'line',layer:shape.layer,points});
      entity({type:'text',layer:shape.layer,p:c,height:layout.cad.unit==='m'?.15:150,text:distance(a,b).toFixed(3)+' '+layout.cad.unit});
    } else {
      start('LWPOLYLINE','AcDbPolyline');emit(90,shape.points.length,70,shape.closed?1:0);
      for(const [i,p] of shape.points.entries()) {
        emit(10,p.x,20,p.y);
        if(shape.bulges?.[i]) emit(42,shape.bulges[i]);
      }
    }
  }
  for(const shape of [...layout.cad.entities,...includeGraph]) entity(shape);
  emit(0,'ENDSEC',0,'EOF');
  return pairs.join('\r\n')+'\r\n';
}
