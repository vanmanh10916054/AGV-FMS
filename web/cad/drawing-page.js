import {openReference,referencePage,freshReference,referenceDxf,scaleFromPoints} from './reference.js';
import {escape as e,option} from '../ui.js';
import {mountProgrammingMap} from '../programming/map.js';
import {unitRatio} from './model.js';

async function showPage(reference,meta) {
  const page=reference.kind==='pdf'?await referencePage(reference,meta):undefined;
  reference.render?.task.cancel();reference.render=undefined;
  Object.assign(reference,{meta,page});
}

export function watchDrawing(ctx,map) {
  let current,reference,dead=false;
  function update(drawing) {
    if(dead||drawing?.id===current) return;
    current=drawing?.id;
    const id=current;
    map.reference(undefined,false);reference?.dispose?.();reference=undefined;
    if(!id) return;
    void ctx.run(async()=>{
      try {
        const response=await ctx.file('/drawings/'+id+'/file');
        const loaded=await openReference(await response.blob(),drawing.kind,drawing.meta);
        try {
          await showPage(loaded,drawing.meta);
          if(dead||id!==current) return;
          loaded.onError=message=>ctx.notify(message,true);
          reference=loaded;map.reference(loaded);
        } finally {if(reference!==loaded) loaded.dispose?.();}
      } catch(error) {if(!dead&&current===id) throw error;}
    });
  }
  update(ctx.state.drawing);
  return {update,dispose(){dead=true;reference?.dispose?.();}};
}

function uploadHeader(value) {
  const bytes=new TextEncoder().encode(JSON.stringify(value));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

export function mountDrawingManager(host,ctx,addToCad) {
  const edit=ctx.can('engineer');
  const unit=ctx.state.layout.cad?.unit??'mm';
  let item,meta=freshReference(unit),file,reference,dead=false,dirty=false,generation=0,calibration,versions=[];
  host.innerHTML='<details><summary>Bản đồ PDF / DXF</summary><div class="panel-body form-grid">'+
    '<label>Bản vẽ<select id="drawing-version"></select></label>'+
    (edit?'<div class="program-actions"><button data-kind="pdf">Import PDF</button><button data-kind="dxf">Import DXF</button>'+
      '<input id="drawing-file" type="file" hidden><button id="drawing-original">Tải file gốc</button>'+
      '<button id="drawing-restore">Tạo nháp từ phiên bản</button><button id="drawing-archive">Lưu trữ</button></div>'+
      '<form id="drawing-form" class="form-grid"><label>Tên bản vẽ<input name="title" maxlength="180"></label>'+
      '<label>Trang PDF<input name="page" type="number" min="1" max="500" required></label>'+
      '<label>Đơn vị<select name="unit"><option>mm</option><option>m</option></select></label>'+
      '<label>Tỷ lệ<input name="scale" type="number" min="0.000000001" max="1000000000" step="any" required></label>'+
      '<label>X gốc<input name="x" type="number" step="any" required></label><label>Y gốc<input name="y" type="number" step="any" required></label>'+
      '<label>Góc xoay<select name="rotation">'+[0,90,180,270].map(value=>option(value,value+'°')).join('')+'</select></label>'+
      '<label>Độ sáng<input type="range" name="brightness" min=".2" max="3" step=".05"></label>'+
      '<label>Độ trong suốt<input type="range" name="opacity" min="0" max="1" step=".05"></label>'+
      '<label>Màu Canvas<input type="color" name="background"></label><label><input type="checkbox" name="locked"> Khóa bản vẽ nền</label>'+
      '<label>Khoảng cách thực<input name="distance" type="number" min=".000001" step="any"></label>'+
      '<label>Đơn vị đo<select name="distanceUnit"><option>mm</option><option>m</option></select></label>'+
      '<button id="drawing-calibrate" type="button">Hiệu chỉnh hai điểm</button>'+
      '<button id="drawing-save" type="submit">Lưu bản nháp</button><button id="drawing-publish" type="button">Công bố</button></form>'+
      '<details><summary>Layer Manager</summary><label>Tìm layer<input id="drawing-layer-search"></label>'+
      '<label>Layer đường AGV<select id="drawing-agv-layer"></select></label>'+
      '<div id="drawing-layers" class="drawing-layers"></div><button id="drawing-to-cad">Đưa layer AGV vào nháp CAD</button></details>':'')+
    '<p id="drawing-state" role="status"></p><div id="drawing-map"></div></div></details>';
  const q=selector=>host.querySelector(selector);
  const drawStatus=message=>{q('#drawing-state').textContent=message;};
  const map=mountProgrammingMap(q('#drawing-map'),ctx.state.layout,{onPoint(p){
    if(!calibration) return;
    if(!calibration.a) {calibration.a=p;drawStatus('Chọn điểm thứ hai.');return;}
    void ctx.run(async()=>{
      const {a,distance,unit:distanceUnit}=calibration;
      calibration=undefined;meta=scaleFromPoints(meta,unit,a,p,distance,distanceUnit);
      dirty=true;fill();await preview(false);drawStatus('Đã hiệu chỉnh, điểm đầu giữ nguyên tọa độ.');
    });
  }});
  const version=q('#drawing-version'), form=q('#drawing-form');
  const metaFields=['page','unit','scale','x','y','rotation','brightness','opacity','background','locked'];
  function fill() {
    if(!edit) return;
    for(const key of metaFields) {
      const el=form.elements[key];
      if(key==='locked') el.checked=meta.locked;else el.value=meta[key];
    }
    form.elements.page.max=reference?.pages??1;
    form.elements.page.disabled=reference?.kind!=='pdf'||item?.status!=='draft'&&Boolean(item);
    if(form.elements.page.disabled&&reference?.kind!=='pdf') form.elements.page.value=1;
    const locked=Boolean(item&&item.status!=='draft');
    for(const key of metaFields.filter(key=>key!=='page')) form.elements[key].disabled=locked;
    form.elements.title.disabled=Boolean(item);
    q('#drawing-save').disabled=locked||!reference;
    q('#drawing-publish').disabled=item?.status!=='draft';
    q('#drawing-calibrate').disabled=locked||!reference;
    q('#drawing-original').disabled=!item;q('#drawing-restore').disabled=!item;
    q('#drawing-archive').disabled=!item||item.status==='archived';
    const layers=reference?.data?.layers??[];
    q('#drawing-agv-layer').innerHTML=option('','Chọn layer đường AGV')+layers.map(layer=>option(layer.name,layer.name)).join('');
    q('#drawing-agv-layer').value=meta.agvLayer??'';
    q('#drawing-agv-layer').disabled=locked;
    q('#drawing-to-cad').disabled=!meta.agvLayer||!addToCad;
    redrawLayers();
  }
  function redrawLayers() {
    const term=q('#drawing-layer-search').value.toLocaleLowerCase('vi');
    q('#drawing-layers').innerHTML=meta.layers.filter(layer=>layer.name.toLocaleLowerCase('vi').includes(term)).map(layer=>
      '<div class="row"><strong>'+e(layer.name)+'</strong><label><input type="checkbox" data-layer="'+e(layer.name)+
      '" data-layer-field="visible" '+(layer.visible?'checked':'')+'>Hiện</label><label><input type="checkbox" data-layer="'+e(layer.name)+
      '" data-layer-field="locked" '+(layer.locked?'checked':'')+'>Khóa</label></div>').join('');
    if(item?.status&&item.status!=='draft') for(const el of q('#drawing-layers').querySelectorAll('input')) el.disabled=true;
  }
  async function preview(fit=true) {
    if(!reference) return;
    const active=reference,stamp=++generation;
    const page=active.kind==='pdf'?await referencePage(active,meta):undefined;
    if(dead||stamp!==generation) return;
    active.render?.task.cancel();active.render=undefined;Object.assign(active,{page,meta:{...meta}});
    map.reference(active,fit);
    active.onError=drawStatus;
  }
  async function install(fileToRead,kind) {
    const stamp=++generation;
    drawStatus('Đang mở bản vẽ…');
    const opened=await openReference(fileToRead,kind,meta);
    if(dead||stamp!==generation) {opened.dispose?.();return;}
    reference?.dispose?.();reference=opened;
    if(kind==='dxf') {
      const prior=new Map(meta.layers.map(layer=>[layer.name,layer]));
      meta={...meta,layers:opened.data.layers.map(layer=>prior.get(layer.name)??{name:layer.name,visible:layer.visible,locked:layer.locked})};
      if(!meta.layers.some(layer=>layer.name===meta.agvLayer)) meta.agvLayer=null;
    }
    await preview();fill();
    drawStatus(kind==='dxf'?(opened.data.entities.length+' đối tượng. '+opened.data.warnings.join(' ')):(opened.pages+' trang PDF.'));
  }
  async function select(id) {
    ++generation;file=undefined;dirty=false;calibration=undefined;
    item=versions.find(row=>row.id===id);
    map.reference(undefined,false);reference?.dispose?.();reference=undefined;
    if(!item) {fill();return;}
    meta={...item.meta};
    if(edit) form.elements.title.value=item.name;
    const active=item.id;
    drawStatus('Đang tải tệp gốc…');
    const response=await ctx.file('/drawings/'+id+(edit?'/original':'/file'));
    const blob=await response.blob();
    if(!dead&&item?.id===active) await install(blob,item.kind);
  }
  async function load(preferred) {
    versions=await ctx.api('/drawings'+(edit?'/versions':''));
    if(dead) return;
    version.innerHTML=option('','Chọn bản vẽ')+versions.map(row=>option(row.id,'v'+row.version+' · '+row.name+' · '+
      ({draft:'Nháp',published:'Công bố',archived:'Lưu trữ'}[row.status]))).join('');
    version.value=preferred??versions.find(row=>row.status==='published')?.id??versions[0]?.id??'';
    await select(version.value);
  }
  version.onchange=()=>void ctx.run(()=>select(version.value));
  if(edit) {
    const input=q('#drawing-file');
    for(const button of host.querySelectorAll('[data-kind]')) button.onclick=()=>{
      input.accept='.'+button.dataset.kind;input.value='';input.click();
    };
    input.onchange=()=>void ctx.run(async()=>{
      const next=input.files[0];if(!next)return;
      const kind=next.name.toLowerCase().endsWith('.pdf')?'pdf':next.name.toLowerCase().endsWith('.dxf')?'dxf':null;
      if(!kind) throw Error('Chọn tệp PDF hoặc DXF.');
      const old=item?.meta??meta;
      map.reference(undefined,false);reference?.dispose?.();reference=undefined;
      item=undefined;file=next;version.value='';dirty=true;calibration=undefined;
      meta={...freshReference(unit),...old,page:1,locked:true};
      form.elements.title.value=next.name.replace(/\.[^.]+$/,'');
      fill();
      await install(next,kind);
    });
    form.onchange=event=>void ctx.run(async()=>{
      const key=event.target.name;
      if(!metaFields.includes(key)||!reference||!form.reportValidity()) return;
      const raw=event.target.value;
      const previous=meta;
      meta={...previous,[key]:key==='locked'?event.target.checked:['unit','background'].includes(key)?raw:Number(raw)};
      if(key==='unit') {
        const ratio=unitRatio(previous.unit,meta.unit);
        meta={...meta,x:previous.x*ratio,y:previous.y*ratio,
          scale:reference.kind==='pdf'?previous.scale*ratio:previous.scale};
        fill();
      }
      if(key==='unit'&&reference.kind==='dxf') {
        const active=file??await (await ctx.file('/drawings/'+item.id+'/original')).blob();
        await install(active,'dxf');
      } else await preview(['page','rotation','unit'].includes(key));
      dirty=true;
    });
    form.onsubmit=event=>{
      event.preventDefault();
      const button=q('#drawing-save');
      if(button.disabled) return;
      button.disabled=true;
      void ctx.run(async()=>{
        if(file) {
          const headers={'X-AGV-Drawing':uploadHeader({name:form.elements.title.value.trim(),originalName:file.name,
            meta:{...meta,layers:[]}})};
          const result=await ctx.api('/drawings','POST',file,headers);
          if(meta.layers.length) await ctx.api('/drawings/'+result.id,'PUT',meta);
          await load(result.id);
        } else if(item) {
          await ctx.api('/drawings/'+item.id,'PUT',meta);await load(item.id);
        }
        drawStatus('Đã lưu bản nháp.');
      }).finally(()=>{if(!dead) fill();});
    };
    q('#drawing-calibrate').onclick=()=>{
      const distance=Number(form.elements.distance.value);
      if(!(distance>0)) {drawStatus('Nhập khoảng cách thực đã đo.');return;}
      calibration={distance,unit:form.elements.distanceUnit.value};
      drawStatus('Chọn điểm thứ nhất trên bản vẽ.');
    };
    q('#drawing-layer-search').oninput=redrawLayers;
    q('#drawing-agv-layer').onchange=()=>{meta={...meta,agvLayer:q('#drawing-agv-layer').value||null};dirty=true;void ctx.run(async()=>{await preview(false);fill();});};
    q('#drawing-layers').onchange=event=>{
      const {layer,layerField}=event.target.dataset;
      if(!layer) return;
      meta={...meta,layers:meta.layers.map(row=>row.name===layer?{...row,[layerField]:event.target.checked}:row)};
      dirty=true;void ctx.run(()=>preview(false));
    };
    q('#drawing-to-cad').onclick=()=>void ctx.run(async()=>{
      if(!reference?.data||!meta.agvLayer) return;
      const parsed=referenceDxf(reference.data,meta,unit);
      const entities=parsed.entities.filter(entity=>entity.layer==='REF:'+meta.agvLayer&&['line','polyline','arc'].includes(entity.type));
      if(!entities.length) throw Error('Layer không có Line, Polyline hoặc Arc phù hợp.');
      addToCad(entities);ctx.notify('Đã đưa hình học vào nháp CAD. Chọn đối tượng và dùng công cụ chuyển Navigation Graph.');
    });
    for(const action of ['publish','archive','restore']) q('#drawing-'+action).onclick=()=>void ctx.run(async()=>{
      if(!item) return;
      if(action==='publish'&&dirty) throw Error('Lưu bản nháp trước khi công bố.');
      const result=await ctx.api('/drawings/'+item.id+'/'+action,'POST');
      await load(result.id);
      const message=action==='publish'?'Đã công bố bản vẽ.':'Đã cập nhật phiên bản bản vẽ.';
      drawStatus(message);ctx.notify(message);
      await ctx.refresh();
    });
    q('#drawing-original').onclick=()=>void ctx.run(async()=>{
      const selected=item;if(!selected)return;
      const response=await ctx.file('/drawings/'+selected.id+'/original');
      const url=URL.createObjectURL(await response.blob());
      const a=document.createElement('a');a.href=url;a.download=selected.originalName;a.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
  }
  fill();void ctx.run(load);
  void ctx.run(async()=>{const cards=await ctx.api('/rfids');if(!dead) map.cards(cards);});
  return {map,dirty:()=>dirty,dispose(){dead=true;reference?.dispose?.();map.dispose();}};
}
