import {escape as e,icon,option} from '../ui.js';
import {createCanvas} from './canvas.js';
import {defaultLayers,hexColor,makeDrawing,newId,round,sub} from './model.js';

const button=(command,label,title=label)=>'<button type="button" data-cmd="'+command+'" title="'+e(title)+'">'+e(label)+'</button>';
export const modes={grid:'Grid',snap:'Snap',ortho:'Ortho',osnap:'Osnap',graph:'Graph'};

export function mountCad(host,ctx) {
  const editable=ctx.can('engineer');
  let layout=makeDrawing(ctx.state.layout);
  let revision=ctx.state.revision;
  let current='AGV_LINE';
  let dirty=false,dead=false,full=false,pointer,cursor,screenCursor;
  const settings={grid:true,snap:false,ortho:false,osnap:true,graph:true};
  const callbacks={};
  host.innerHTML='<section class="cad-workbench'+(editable?'':' cad-hide-left')+'" aria-label="Trình thiết kế CAD">'+
    '<header class="cad-top"><div class="cad-title"><span class="cad-emblem">'+icon('edit')+'</span><div><h1>Thiết kế Layout</h1><span>'+e(ctx.factory)+' / Bản vẽ nhà máy</span></div></div>'+
    '<div class="cad-menu"><div class="map-controls" role="group" aria-label="Khung bản đồ">'+
      button('FIT','Vừa khung')+
      '<button type="button" class="map-zoom-button" data-cmd="PLUS" aria-label="Phóng to">+</button>'+
      '<button type="button" class="map-zoom-button" data-cmd="MINUS" aria-label="Thu nhỏ">−</button>'+
      '<button type="button" data-mode="grid">Lưới</button>'+button('FULL','Toàn màn hình')+'</div>'+
      '<div class="map-controls" role="group" aria-label="Công cụ hiển thị CAD">'+
      button('CANVAS','Nền sáng/tối')+(editable?button('LEFT','Thanh công cụ'):'')+button('RIGHT','Bảng thuộc tính')+'</div></div></header>'+
    '<div class="cad-ribbon" aria-label="Ribbon"><div class="cad-toolgroup" data-ribbon="draw"></div><div class="cad-toolgroup" data-ribbon="edit"></div><div class="cad-toolgroup" data-ribbon="files"></div></div>'+
    '<div class="cad-workspace"><aside class="cad-tools" aria-label="Công cụ CAD"></aside>'+
    '<div class="cad-stage"><canvas class="cad-scene" aria-hidden="true"></canvas><canvas class="cad-input" aria-label="Canvas bản vẽ CAD" tabindex="0"></canvas>'+
    '<span class="cad-paper"><i class="dot"></i> MODEL</span></div>'+
    '<aside class="cad-inspector"><section><h2>Layer Manager</h2><div class="cad-layer-toolbar"><label>Layer hiện hành<select id="cad-active-layer"></select></label>'+
    (editable?button('ADDLAYER','+','Thêm layer'):'')+'</div><div id="cad-layers"></div></section>'+
    '<section><h2>Thuộc tính</h2><div id="cad-properties" class="cad-properties"></div></section><div id="cad-extra"></div></aside></div>'+
    '<div class="cad-footer"><div class="cad-command"><output id="cad-command-output" aria-live="polite">Sẵn sàng</output>'+
    '<form id="cad-command-form"><label for="cad-command-input">Lệnh</label><input id="cad-command-input" autocomplete="off" placeholder="Nhập tên lệnh hoặc tọa độ"></form></div>'+
    '<div class="cad-status"><span id="cad-coordinates" class="mono">X 0 · Y 0</span><span id="cad-scale" class="mono"></span>'+
    Object.entries(modes).filter(([key])=>key!=='grid').map(([key,label])=>'<button type="button" data-mode="'+key+'">'+label+'</button>').join('')+
    '<button type="button" data-cmd="UNIT" title="Đổi đơn vị hiển thị" id="cad-unit"></button>'+
    '<label>Bước lưới (m) <input id="cad-grid-step" type="number" min="0.0001" max="100000" step="any" list="cad-grid-steps" placeholder="Tự động"></label>'+
    '<datalist id="cad-grid-steps"><option value="0.1"><option value="0.25"><option value="0.5"><option value="1"><option value="5"></datalist>'+
    '<span id="cad-save-status"></span></div></div></section>';
  const q=selector=>host.querySelector(selector);
  const workbench=q('.cad-workbench');
  const canvas=createCanvas(q('.cad-stage'),()=>layout,()=>({...settings,arrows:false,...callbacks.scene?.(),cursor:screenCursor}));
  const input=canvas.overlay;
  const layer=id=>layout.cad.layers.find(layer=>layer.id===id);
  const note=text=>{if(!dead) q('#cad-command-output').textContent=text;};

  function status() {
    if(dead) return;
    q('#cad-coordinates').textContent=cursor?'X '+round(cursor.x)+' · Y '+round(cursor.y):'X 0 · Y 0';
    q('#cad-scale').textContent='Zoom '+Number((canvas.zoomRatio()*100).toPrecision(4))+'%';
    q('#cad-unit').textContent=layout.cad.unit;
    q('#cad-save-status').textContent=callbacks.saveStatus?.()??(dirty?'Chưa lưu':editable?'Layout r'+revision:'Chỉ xem');
    for(const button of workbench.querySelectorAll('[data-mode]')) button.setAttribute('aria-pressed',String(settings[button.dataset.mode]));
  }
  function setDrawing(next,mark=true,details=true) {
    layout=next;
    if(!layer(current)) current=layout.cad.layers[0]?.id;
    if(mark) dirty=true;
    canvas.setLayout();
    if(details) showLayers();
    callbacks.changed?.();
    status();
  }
  function changeCad(change,details=true) {
    const next={...layout,cad:{...layout.cad,...change}};
    if(callbacks.commit) callbacks.commit(next,details);
    else setDrawing(next,true,details);
  }
  function showLayers() {
    q('#cad-active-layer').innerHTML=layout.cad.layers.map(item=>option(item.id,item.name)).join('');
    q('#cad-active-layer').value=current;
    q('#cad-layers').innerHTML=layout.cad.layers.map(item=>'<div class="cad-layer'+(item.id===current?' active':'')+'" data-layer="'+e(item.id)+'">'+
      '<input type="color" value="'+e(item.color)+'" data-layer-field="color" title="Màu layer" aria-label="Màu '+e(item.name)+'"'+(editable?'':' disabled')+'>'+
      '<button type="button" data-layer-action="active" title="Đặt layer hiện hành">'+e(item.name)+'</button>'+
      '<button type="button" data-layer-action="visible" title="'+(item.visible?'Ẩn layer':'Hiện layer')+'" aria-pressed="'+item.visible+'">'+(item.visible?'◉':'○')+'</button>'+
      '<button type="button" data-layer-action="lock" title="'+(item.locked?'Mở khóa layer':'Khóa layer')+'"'+(editable?'':' disabled')+'>'+(item.locked?'▣':'□')+'</button>'+
      (editable?'<button type="button" data-layer-action="rename" title="Đổi tên layer">✎</button><button type="button" data-layer-action="delete" title="Xóa layer">×</button>'+
        '<button type="button" data-layer-action="width" title="Độ dày nét">▰</button>':'')+'</div>').join('');
  }
  function modifyLayer(id,patch) {
    if(!editable||!layer(id)) return;
    changeCad({layers:layout.cad.layers.map(item=>item.id===id?{...item,...patch}:item)});
  }
  function chooseLayer(id) {
    if(!layer(id)) return;
    current=id;showLayers();
  }
  function nameLayer(message,initial='') {
    const name=prompt(message,initial)?.trim();
    if(!name) return;
    if(name.length>64||layout.cad.layers.some(item=>item.name.toLowerCase()===name.toLowerCase()&&item.name!==initial)) {
      note('Tên layer phải duy nhất và dài tối đa 64 ký tự.');
      return;
    }
    return name;
  }
  function addLayer() {
    if(!editable) return;
    if(layout.cad.layers.length>=256) return note('Đã đạt giới hạn 256 layer.');
    const name=nameLayer('Tên layer mới');
    if(!name) return;
    current=newId();
    changeCad({layers:[...layout.cad.layers,{id:current,name,color:'#83bacc',visible:true,locked:false}]});
  }

  function handle(name) {
    if(name==='FIT') canvas.fit();
    else if(name==='CANVAS') {settings.light=!settings.light;canvas.draw();}
    else if(name==='PLUS') canvas.zoom(null,1.25);
    else if(name==='MINUS') canvas.zoom(null,.8);
    else if(name==='FULL') {
      full=!full;workbench.classList.toggle('cad-full',full);
      const toggle=q('[data-cmd=FULL]');
      toggle.textContent=full?'Thoát toàn màn hình':'Toàn màn hình';
      toggle.setAttribute('aria-pressed',String(full));
    } else if(name==='LEFT'||name==='RIGHT') workbench.classList.toggle('cad-hide-'+name.toLowerCase());
    else if(name==='ADDLAYER') addLayer();
    else if(name==='UNIT') callbacks.units?.();
    else callbacks.command?.(name);
    status();
  }
  workbench.addEventListener('click',event=>{
    const cmd=event.target.closest('[data-cmd]')?.dataset.cmd;
    if(cmd) handle(cmd);
    const mode=event.target.closest('[data-mode]')?.dataset.mode;
    if(mode) {settings[mode]=!settings[mode];canvas.draw();status();}
    const action=event.target.closest('[data-layer-action]')?.dataset.layerAction;
    if(!action) return;
    const id=event.target.closest('[data-layer]').dataset.layer;
    const item=layer(id);
    if(action==='active') chooseLayer(id);
    else if(action==='visible'&&!editable) {
      layout={...layout,cad:{...layout.cad,layers:layout.cad.layers.map(layer=>layer.id===id?{...layer,visible:!item.visible}:layer)}};
      canvas.setLayout();showLayers();
    } else if(action==='visible') modifyLayer(id,{visible:!item.visible});
    else if(action==='lock') modifyLayer(id,{locked:!item.locked});
    else if(action==='width'&&editable&&!item.locked) {
      const value=prompt('Độ dày nét (px, 0.5–8)',String(item.width??1.5));
      if(value===null) return;
      const width=Number(value);
      if(width<.5||width>8||!Number.isFinite(width)) return note('Độ dày nét hợp lệ từ 0.5 đến 8 px.');
      modifyLayer(id,{width});
    } else if(action==='rename'&&editable) {
      const name=nameLayer('Đổi tên layer',item.name);
      if(name) modifyLayer(id,{name});
    } else if(action==='delete'&&editable) {
      if(item.locked) return note('Mở khóa layer trước khi xóa.');
      if(Object.hasOwn(defaultLayers,id)||layout.cad.entities.some(entity=>entity.layer===id)||
        layout.nodes.some(node=>node.layer===id)||layout.zones?.some(zone=>zone.layer===id)) return note('Chỉ xóa layer tùy chỉnh không còn đối tượng.');
      changeCad({layers:layout.cad.layers.filter(layer=>layer.id!==id)});
    }
  });
  q('#cad-active-layer').onchange=event=>chooseLayer(event.target.value);
  q('#cad-grid-step').onchange=event=>{
    if(!event.target.reportValidity()) return;
    settings.gridMeters=Number(event.target.value)||undefined;canvas.draw();
  };
  q('#cad-layers').onchange=event=>{
    if(event.target.dataset.layerField==='color'&&hexColor(event.target.value)) modifyLayer(event.target.closest('[data-layer]').dataset.layer,{color:event.target.value});
  };
  q('#cad-command-form').onsubmit=event=>{
    event.preventDefault();
    const field=q('#cad-command-input');
    const value=field.value.trim();
    field.value='';
    if(value) callbacks.enter?.(value);
    else callbacks.enter?.('');
  };
  input.addEventListener('contextmenu',event=>event.preventDefault());
  input.addEventListener('wheel',event=>{
    event.preventDefault();
    canvas.zoom(canvas.position(event),event.deltaY<0?1.17:1/1.17);
    status();
  },{passive:false});
  input.addEventListener('pointerdown',event=>{
    if(pointer||![0,1].includes(event.button)) return;
    event.preventDefault();
    input.focus();
    const raw=canvas.position(event),world=canvas.world(raw);
    pointer={id:event.pointerId,last:raw,raw,world,pan:event.button===1||event.altKey,shift:event.shiftKey};
    input.setPointerCapture(event.pointerId);
    if(!pointer.pan) callbacks.down?.(pointer);
    else input.classList.add('panning');
  });
  input.addEventListener('pointermove',event=>{
    const raw=canvas.position(event);
    screenCursor=raw;
    cursor=canvas.world(raw);
    if(pointer?.pan) {
      const delta=sub(raw,pointer.last);
      canvas.pan(delta.x,delta.y);
      pointer.last=raw;
      cursor=canvas.world(raw);
    } else callbacks.move?.(raw,cursor,pointer);
    canvas.paintOverlay();
    status();
  });
  const finish=(event,cancelled=false)=>{
    if(pointer?.id!==event.pointerId) return;
    const raw=canvas.position(event);
    if(!pointer.pan) callbacks.up?.(raw,canvas.world(raw),pointer,cancelled);
    pointer=undefined;input.classList.remove('panning');
    canvas.paintOverlay();
  };
  input.addEventListener('pointerup',finish);
  input.addEventListener('pointercancel',event=>finish(event,true));
  input.addEventListener('pointerleave',()=>{screenCursor=undefined;canvas.paintOverlay();});
  workbench.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&full&&!callbacks.active?.()) {handle('FULL');return;}
    callbacks.key?.(event);
  });
  q('#cad-properties').innerHTML='<p class="muted">'+(editable?'Chọn một đối tượng để xem thuộc tính.':'Tài khoản hiện chỉ có quyền xem.')+'</p>';
  showLayers();status();

  return {
    editable,ctx,q,host,button,settings,callbacks,canvas,note,handle,status,layer,chooseLayer,changeCad,setDrawing,
    layout:()=>layout,current:()=>current,cursor:()=>cursor,revision:()=>revision,dirty:()=>dirty,isDead:()=>dead,
    setRevision(next,clean=false) {revision=next;if(clean) dirty=false;status();},
    update(state) {
      ctx.state=state;
      callbacks.state?.(state);
      if(state.layout && state.revision!==revision && !callbacks.remote?.(state) && !dirty) {
        revision=state.revision;setDrawing(makeDrawing(state.layout),false);
      }
    },
    dispose() {dead=true;callbacks.dispose?.();canvas.dispose();}
  };
}
