import {escape as e} from '../ui.js';
import {exportCadDxf} from './dxf.js';
import {TAU,at,curveParts,dimensionGeometry,distance,drawingBounds,invertY,newId,point,round,unitRatio} from './model.js';

const MAX_FILE=12*1024*1024;
const MAX_RASTER=3500000;
const asMm=unit=>unit==='m'?1000:1;
const xml=value=>e(value);
const pair=(x,y)=>round(x)+' '+round(y);
const xy=p=>pair(p.x,-p.y);

function dxfInWorker(file,unit) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./dxf-worker.js',import.meta.url),{type:'module'});
    const timer=setTimeout(()=>finish(Error('DXF mất quá nhiều thời gian để xử lý.')),25000);
    function finish(error,drawing) {
      clearTimeout(timer);worker.terminate();
      if(error) reject(error);else resolve(drawing);
    }
    worker.onmessage=({data})=>finish(data.error?Error(data.error):null,data.drawing);
    worker.onerror=()=>finish(Error('Không thể mở trình xử lý DXF.'));
    worker.postMessage({file,unit});
  });
}

function svgBounds(source,unit) {
  if(/<!DOCTYPE|<!ENTITY/i.test(source)) throw Error('SVG chứa khai báo XML không hỗ trợ.');
  const document=new DOMParser().parseFromString(source,'image/svg+xml');
  const root=document.documentElement;
  if(root.localName!=='svg'||root.namespaceURI!=='http://www.w3.org/2000/svg'||document.querySelector('parsererror')) throw Error('SVG không hợp lệ.');
  const view=root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const physical=key=>{
    const match=/^([\d.]+)\s*(mm|cm|m|in|pt|pc)$/i.exec(root.getAttribute(key)??'');
    const factor={mm:1,cm:10,m:1000,in:25.4,pt:25.4/72,pc:25.4/6};
    return match?Number(match[1])*factor[match[2].toLowerCase()]/asMm(unit):undefined;
  };
  const width=physical('width'),height=physical('height');
  if(view?.length===4&&view.every(Number.isFinite)&&view[2]>0&&view[3]>0) {
    const sx=width?width/view[2]:height?height/view[3]:1;
    const sy=height?height/view[3]:sx;
    return {x:view[0]*sx,y:(-view[1]-view[3])*sy,width:view[2]*sx,height:view[3]*sy};
  }
  if(width&&height) return {x:0,y:-height,width,height};
}
async function rasterize(file,unit) {
  const isSvg=/\.svg$/i.test(file.name);
  const bounds=isSvg?svgBounds(await file.text(),unit):null;
  const url=URL.createObjectURL(isSvg?new Blob([file],{type:'image/svg+xml'}):file);
  try {
    const image=new Image();
    image.src=url;
    await image.decode();
    const {naturalWidth:w,naturalHeight:h}=image;
    if(!w||!h||w*h>80000000) throw Error('Kích thước ảnh không hợp lệ hoặc quá lớn.');
    const ratio=Math.min(1,2400/Math.max(w,h));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(w*ratio));canvas.height=Math.max(1,Math.round(h*ratio));
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
    let data=canvas.toDataURL('image/webp',.88);
    if(data.length>MAX_RASTER) data=canvas.toDataURL('image/webp',.6);
    if(data.length>MAX_RASTER) throw Error('Ảnh nền vượt giới hạn lưu trữ sau khi chuyển đổi.');
    const base=bounds??{x:0,y:0,width:w,height:h};
    const scale=isSvg?1:1/asMm(unit);
    const geometry=Object.fromEntries(Object.entries(base).map(([key,value])=>[key,value*scale]));
    if(!Object.values(geometry).every(value=>Number.isFinite(value)&&Math.abs(value)<=1e9)) throw Error('Kích thước SVG vượt phạm vi tọa độ.');
    return {...geometry,id:newId(),name:file.name.slice(0,100),data,locked:true,visible:true};
  } finally {URL.revokeObjectURL(url);}
}

export function convertUnit(layout,unit) {
  const ratio=unitRatio(layout.cad.unit,unit);
  if(ratio===1) return layout;
  const p=({x,y,...rest})=>({...rest,x:x*ratio,y:y*ratio});
  const rectangle=image=>({...p(image),height:image.height*ratio,width:image.width*ratio});
  const background=layout.background&&rectangle(layout.background);
  if(background?.paths) background.paths=background.paths.map(path=>path.replace(/[+-]?(?:\d+\.\d+|\d+|\.\d+)/g,value=>String(round(Number(value)*ratio))));
  const entities=layout.cad.entities.map(entity=>entity.c?{...entity,c:p(entity.c),r:entity.r*ratio}:
    entity.p?{...entity,p:p(entity.p),height:entity.height*ratio}:{...entity,points:entity.points.map(p)});
  const edges=layout.edges.map(edge=>({...edge,...(edge.control&&{control:p(edge.control)}),...(edge.via&&{via:edge.via.map(p)}),
    ...(edge.arc&&{arc:{...edge.arc,c:p(edge.arc.c),r:edge.arc.r*ratio}})}));
  return {...layout,nodes:layout.nodes.map(p),edges, ...(background&&{background}),
    ...(layout.zones&&{zones:layout.zones.map(zone=>({...zone,points:zone.points.map(p)}))}),
    cad:{...layout.cad,unit,entities,rasters:layout.cad.rasters.map(rectangle)}};
}

export function graphShapes(layout) {
  const nodes=new Map(layout.nodes.map(node=>[node.id,node]));
  return layout.edges.flatMap(edge=>{
    const a=nodes.get(edge.from),b=nodes.get(edge.to);
    if(!a||!b) return [];
    if(edge.arc) return [{type:'arc',layer:'AGV_LINE',c:invertY(edge.arc.c),r:edge.arc.r,start:-edge.arc.start,sweep:-edge.arc.sweep}];
    const p=invertY(a),q=invertY(b);
    if(edge.control) {
      const c=invertY(edge.control);
      return [{type:'polyline',layer:'AGV_LINE',quadratic:c,points:Array.from({length:33},(_,i)=>{
        const t=i/32,left=1-t;
        return point(left*left*p.x+2*left*t*c.x+t*t*q.x,left*left*p.y+2*left*t*c.y+t*t*q.y);
      })}];
    }
    return [{type:edge.via?.length?'polyline':'line',layer:'AGV_LINE',points:[p,...(edge.via??[]).map(invertY),q]}];
  });
}

export function exportCadSvg(layout) {
  const box=drawingBounds(layout);
  const margin=Math.max(box.maxX-box.minX,box.maxY-box.minY,1)*.04;
  const width=box.maxX-box.minX+2*margin,height=box.maxY-box.minY+2*margin;
  const view=[box.minX-margin,-box.maxY-margin,width,height].map(round).join(' ');
  const layerMap=new Map(layout.cad.layers.map(layer=>[layer.id,layer]));
  const output=['<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+view+'" width="'+round(width*asMm(layout.cad.unit))+
    'mm" height="'+round(height*asMm(layout.cad.unit))+'mm">'];
  const image=(x,y,w,h,data)=>'<image x="'+round(x)+'" y="'+round(y)+'" width="'+round(w)+'" height="'+round(h)+
    '" href="'+xml(data)+'"/>';
  const bg=layout.background;
  if(bg&&layout.cad.legacyVisible!==false) {
    if(bg.data) output.push(image(bg.x,bg.y,bg.width,bg.height,bg.data));
    else for(const d of bg.paths) output.push('<path d="'+xml(d)+'" fill="none" stroke="#526776"/>');
  }
  for(const raster of layout.cad.rasters) if(raster.visible!==false) output.push(image(raster.x,-raster.y-raster.height,raster.width,raster.height,raster.data));
  const stroke=(d,c)=>'<path d="'+d+'" fill="none" stroke="'+xml(c)+'" vector-effect="non-scaling-stroke"/>';
  function shape(entity) {
    const layer=layerMap.get(entity.layer);
    if(!layer?.visible) return;
    const color=layer.color;
    if(entity.type==='text') {
      const height=entity.height;
      const lines=entity.text.split('\n').map((line,i)=>'<tspan x="0" dy="'+(i?round(height*1.15):0)+'">'+xml(line)+'</tspan>').join('');
      output.push('<text transform="translate('+xy(entity.p)+') rotate('+round(-(entity.rotation??0)*180/Math.PI)+
        ')" font-size="'+round(height)+'" fill="'+xml(color)+'">'+lines+'</text>');
    } else if(entity.type==='dimension') {
      const [a,b,c,d]=dimensionGeometry(entity);
      output.push(stroke('M '+[a,c,d,b].map(xy).join(' L '),color));
      shape({type:'text',layer:entity.layer,p:c,height:Math.max(margin/4,layout.cad.unit==='m'?.0001:.1),
        text:round(distance(a,b))+' '+layout.cad.unit});
    } else {
      const paths=[];
      for(const part of curveParts(entity)) {
        if(part.c) {
          const start=at(part.c,part.r,part.start),end=at(part.c,part.r,part.start+part.sweep);
          const circum='A '+pair(part.r,part.r)+' 0 ';
          const flag=part.sweep>=0?0:1;
          if(Math.abs(part.sweep)>=TAU-1e-8) {
            const mid=at(part.c,part.r,part.start+part.sweep/2);
            paths.push('M '+xy(start)+' '+circum+'0 '+flag+' '+xy(mid)+' '+circum+'0 '+flag+' '+xy(start));
          } else paths.push('M '+xy(start)+' '+circum+(Math.abs(part.sweep)>Math.PI?1:0)+' '+flag+' '+xy(end));
        } else paths.push('M '+xy(part.a)+' L '+xy(part.b));
      }
      output.push(stroke(paths.join(' '),color));
    }
  }
  for(const entity of layout.cad.entities) shape(entity);
  for(const entity of graphShapes(layout)) shape(entity);
  for(const node of layout.nodes) {
    const color=layerMap.get(node.layer??'AGV_LINE')?.color??'#45dac5';
    const size=Math.max(margin/7,layout.cad.unit==='m'?.0001:.1);
    output.push('<circle cx="'+round(node.x)+'" cy="'+round(node.y)+'" r="'+round(size)+'" fill="'+xml(color)+'"/>');
    output.push('<text x="'+round(node.x+size*1.6)+'" y="'+round(node.y-size)+'" font-size="'+round(size*3)+
      '" fill="'+xml(color)+'">'+xml(node.label||node.id)+'</text>');
  }
  output.push('</svg>');
  return output.join('\n');
}

function download(text,type,name) {
  const url=URL.createObjectURL(new Blob([text],{type}));
  const a=document.createElement('a');
  a.href=url;a.download=name;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export function installFiles(editor,commands) {
  const {ctx,q,button,layout,changeCad,editable,canvas,note,callbacks}=editor;
  let busy=false;
  q('[data-ribbon=files]').innerHTML=(editable?button('IMPORT','Nhập tệp','DXF, SVG, PNG, JPG')+
    '<input id="cad-import-file" type="file" accept=".dxf,.svg,.png,.jpg,.jpeg,.webp" hidden>':'')+
    button('EXPORTJSON','JSON')+button('EXPORTSVG','SVG')+button('EXPORTDXF','DXF');
  q('#cad-extra').insertAdjacentHTML('beforeend','<section><h2>Bản vẽ nền</h2><div id="cad-refs" class="cad-properties"></div></section>');
  const refs=q('#cad-refs');
  function render() {
    const {cad,background}=layout();
    refs.innerHTML=(background?'<div class="row"><span>Nền V0.2</span><button data-ref-legacy type="button">'+
      (cad.legacyVisible===false?'Hiện':'Ẩn')+'</button><span class="muted">Đã khóa</span></div>':'')+
      cad.rasters.map(image=>'<div class="cad-dock-form" data-ref="'+e(image.id)+'"><strong>'+e(image.name)+'</strong>'+
        '<div class="row"><button type="button" data-ref-action="view">'+(image.visible===false?'Hiện':'Ẩn')+'</button>'+
        (editable?'<button type="button" data-ref-action="lock">'+(image.locked?'Mở khóa':'Khóa')+'</button>'+
          '<button type="button" data-ref-action="delete"'+(image.locked?' disabled':'')+'>Xóa</button>':'')+'</div>'+
        (editable&&!image.locked?'<form data-ref-geometry class="cad-dock-form"><div class="row">'+
          [['x','X'],['y','Y'],['width','Rộng'],['height','Cao']].map(([key,label])=>'<label>'+label+
            '<input type="number" step="any" name="'+key+'" value="'+e(round(image[key]))+'" required></label>').join('')+
          '</div><button>Lưu kích thước/vị trí</button></form>':'')+'</div>').join('')+
      (!background&&!cad.rasters.length?'<p class="muted">Chưa có tệp nền dạng ảnh.</p>':'')+
      '<div id="cad-import-warnings" role="status" hidden></div>';
  }
  let warnings=[];
  function showWarnings() {
    const target=q('#cad-import-warnings');
    target.hidden=!warnings.length;
    target.textContent=warnings.join(' ');
  }
  const previous=callbacks.changed;
  callbacks.changed=()=>{previous?.();render();showWarnings();};
  refs.addEventListener('click',event=>{
    const {dataset}=event.target;
    if(Object.hasOwn(dataset,'refLegacy')) {
      if(!editable) return note('Nền đang khóa.');
      return changeCad({legacyVisible:layout().cad.legacyVisible===false});
    }
    const image=layout().cad.rasters.find(item=>item.id===event.target.closest('[data-ref]')?.dataset.ref);
    if(!image||!editable) return;
    const action=dataset.refAction;
    if(action==='delete'&&!image.locked) changeCad({rasters:layout().cad.rasters.filter(item=>item!==image)});
    else if(action==='view'||action==='lock') {
      const key=action==='view'?'visible':'locked';
      changeCad({rasters:layout().cad.rasters.map(item=>item===image?{...image,[key]:!(image[key]!==false)}:item)});
    }
  });
  refs.onsubmit=event=>{
    event.preventDefault();
    const image=layout().cad.rasters.find(item=>item.id===event.target.closest('[data-ref]')?.dataset.ref);
    if(!editable||!image||image.locked) return;
    const fields=Object.fromEntries([...new FormData(event.target)].map(([name,value])=>[name,Number(value)]));
    if(fields.width<=0||fields.height<=0||Object.values(fields).some(value=>!Number.isFinite(value)||Math.abs(value)>1e9)) return note('Nhập kích thước và tọa độ hợp lệ.');
    changeCad({rasters:layout().cad.rasters.map(item=>item===image?{...image,...fields}:item)});
  };
  function mergeDxf(parsed) {
    const existing=layout().cad;
    if(existing.entities.length+parsed.entities.length>20000) throw Error('Bản vẽ giới hạn 20.000 đối tượng CAD.');
    const layers=[...existing.layers];
    const layerIds=new Map();
    for(const item of parsed.layers) {
      let name=item.name.trim().slice(0,64)||'DXF 0',suffix=2;
      const base=name;
      while(layers.some(layer=>layer.name.toLowerCase()===name.toLowerCase())) name=base.slice(0,56)+' · DXF '+suffix++;
      const id=newId();
      layers.push({...item,name,id,locked:true});
      layerIds.set(item.name,id);
    }
    if(layers.length>256) throw Error('Bản vẽ giới hạn 256 layer.');
    const mapped=parsed.entities.map(entity=>({...entity,id:newId(),layer:layerIds.get(entity.layer)}));
    changeCad({layers,entities:[...existing.entities,...mapped]});
  }
  commands.register('IMPORT',{edit:true,run:()=>q('#cad-import-file')?.click()});
  if(editable) q('#cad-import-file').onchange=async event=>{
    const file=event.target.files[0];
    event.target.value='';
    if(!file||busy) return;
    if(file.size>MAX_FILE) return note('Tệp nhập tối đa 12 MB.');
    busy=true;
    q('[data-cmd=IMPORT]').disabled=true;
    note('Đang đọc '+file.name+'…');
    try {
      const unit=layout().cad.unit;
      const dxf=/\.dxf$/i.test(file.name);
      if(!dxf&&!/\.(svg|png|jpe?g|webp)$/i.test(file.name)) throw Error('Chỉ hỗ trợ DXF, SVG, PNG, JPG hoặc WebP.');
      const result=await (dxf?dxfInWorker(file,unit):rasterize(file,unit));
      if(editor.isDead()) return;
      if(unit!==layout().cad.unit) throw Error('Đơn vị bản vẽ đã thay đổi. Nhập lại tệp.');
      warnings=dxf?result.warnings:[];
      if(dxf) mergeDxf(result);
      else {
        const rasters=layout().cad.rasters;
        if(rasters.length>=10||rasters.reduce((sum,image)=>sum+image.data.length,result.data.length)>6500000) throw Error('Dung lượng ảnh nền đã đạt giới hạn.');
        changeCad({rasters:[...rasters,result]});
      }
      showWarnings();canvas.fit();editor.status();
      note(dxf?'Đã nhập '+result.entities.length+' đối tượng. '+(warnings.length?warnings.join(' '):'Layer nhập được khóa.'):
        'Đã nhập ảnh nền khóa. Có thể chỉnh vị trí hoặc kích thước trong Bản vẽ nền.');
    } catch(error){note(error.message);}
    finally {busy=false;if(!editor.isDead()) q('[data-cmd=IMPORT]').disabled=false;}
  };
  callbacks.units=()=>{
    if(!editable) return note('Chỉ kỹ sư hoặc quản trị được đổi đơn vị.');
    const next=layout().cad.unit==='mm'?'m':'mm';
    commands.commit(convertUnit(layout(),next));canvas.fit();editor.status();
    note('Đã đổi sang '+next+' và giữ nguyên kích thước thực.');
  };
  const save=(extension,text,type)=>download(text,type,ctx.factory+'-layout.'+extension);
  commands.register('EXPORTJSON',{run:()=>save('json',JSON.stringify({factory:ctx.factory,version:'0.3',layout:layout()},null,2),'application/json')});
  commands.register('EXPORTSVG',{run:()=>save('svg',exportCadSvg(layout()),'image/svg+xml')});
  commands.register('EXPORTDXF',{run:()=>{
    save('dxf',exportCadDxf(layout(),graphShapes(layout())),'application/dxf');
    note('Đã xuất hình học DXF. Ảnh nền chỉ có trong JSON và SVG.');
  }});
  render();
}
