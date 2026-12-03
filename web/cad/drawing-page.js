import {openReference,referencePage} from './reference.js';
import {option} from '../ui.js';
import {mountProgrammingMap} from '../programming/map.js';

export function watchDrawing(ctx,map) {
  let current,reference,closed=false;
  function update(drawing,original=false) {
    if(closed||drawing?.id===current) return;
    current=drawing?.id;
    const id=current;
    map.reference(undefined,false);
    reference?.dispose?.();reference=undefined;
    if(!id) return;
    void ctx.run(async()=>{
      const response=await ctx.file('/drawings/'+id+(original?'/original':'/file'));
      const loaded=await openReference(await response.blob(),drawing.kind,drawing.meta);
      try {
        if(loaded.kind==='pdf') loaded.page=await referencePage(loaded,drawing.meta);
        if(closed||id!==current) return;
        loaded.onError=message=>ctx.notify(message,true);
        reference=loaded;
        map.reference(reference);
      } finally {if(loaded!==reference) loaded.dispose?.();}
    });
  }
  return {update,dispose(){closed=true;reference?.dispose?.();}};
}

export function mountDrawingArchive(host,ctx) {
  const engineer=ctx.can('engineer');
  host.innerHTML='<details><summary>Bản vẽ PDF/DXF đã lưu</summary><div class="panel-body form-grid">'+
    '<label>Phiên bản<select data-legacy-drawing></select></label><button type="button" data-download disabled>Tải file gốc</button>'+
    '<div data-legacy-map></div></div></details>';
  const details=host.querySelector('details');
  const picker=host.querySelector('[data-legacy-drawing]');
  const download=host.querySelector('[data-download]');
  let map,watch,versions=[],closed=false;
  picker.onchange=()=>{
    const row=versions.find(item=>item.id===picker.value);
    download.disabled=!row;
    watch?.update(row,engineer);
  };
  details.ontoggle=()=>{
    if(!details.open||watch||closed) return;
    map=mountProgrammingMap(host.querySelector('[data-legacy-map]'),ctx.state.layout);
    watch=watchDrawing(ctx,map);
    void ctx.run(async()=>{
      versions=await ctx.api('/drawings'+(engineer?'/versions':''));
      if(closed) return;
      picker.innerHTML=option('',versions.length?'Chọn phiên bản':'Chưa có bản vẽ cũ')+
        versions.map(item=>option(item.id,'v'+item.version+' · '+item.name));
    });
  };
  download.onclick=()=>void ctx.run(async()=>{
    const row=versions.find(item=>item.id===picker.value);
    if(!row) return;
    const response=await ctx.file('/drawings/'+row.id+(engineer?'/original':'/file'));
    const url=URL.createObjectURL(await response.blob());
    const a=document.createElement('a');a.href=url;a.download=row.originalName;a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  return {dispose(){closed=true;watch?.dispose();map?.dispose();}};
}
