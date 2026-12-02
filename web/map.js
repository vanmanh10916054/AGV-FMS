import {motionPosition,svgSegment} from './geometry.js';
import {edgeId,graphBounds} from './cad/navigation.js';
import {convertUnit} from './cad/files.js';
import {navTypes} from './cad/navigation.js';
import {importBackground} from './import-layout.js';
import {escape, icon, legend, option, pointTypes} from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const GRID = 20;
const svg = (name, attributes = {}, label) => {
  const element = document.createElementNS(NS, name);
  for (const [key,value] of Object.entries(attributes)) element.setAttribute(key,value);
  if (label !== undefined) element.textContent = label;
  return element;
};
const toolButton = (id, label, symbol) =>
  '<button type="button" data-map="' + id + '" title="' + label + '" aria-label="' + label + '" data-icon>' + icon(symbol) + '</button>';
const zoomButtons = '<div class="map-buttons">' + toolButton('zoom-in','Phóng to','plus') +
  toolButton('zoom-out','Thu nhỏ','minus') + toolButton('fit','Vừa khung','fit') + '</div>';
const toolOptions = [['select','Chọn / Kéo thả'],['pan','Di chuyển khung'],['line','Đường thẳng'],['curve','Đường cong'],...Object.entries(pointTypes)];
const HINTS = {
  select:'Kéo điểm hoặc tay nắm của đường cong. Dùng bánh xe để zoom.',
  pan:'Kéo để di chuyển khung nhìn.',
  line:'Chọn lần lượt hai điểm để nối đường thẳng.',
  curve:'Chọn hai điểm, sau đó kéo tay nắm để chỉnh độ cong.'
};
let sequence = 0;
const edgeKey = (from,to,control) => JSON.stringify([[from,to].sort(),control?.x,control?.y]);

function bounds(layout) {
  let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
  const extend = (x,y) => { l = Math.min(l,x); r = Math.max(r,x); t = Math.min(t,y); b = Math.max(b,y); };
  const graph=graphBounds(layout);
  if(Number.isFinite(graph.minX)) {extend(graph.minX,graph.minY);extend(graph.maxX,graph.maxY);}
  if (layout.background) {
    const {x,y,width,height} = layout.background;
    extend(x,y);
    extend(x+width,y+height);
  }
  if (!Number.isFinite(l)) return {x:0,y:0,width:600,height:360};
  return {x:l-68,y:t-65,width:Math.max(r-l+136,170),height:Math.max(b-t+130,150)};
}

function markerShape(node) {
  const type = node.type ?? 'point';
  const className = 'point-shape point-' + type;
  if (type === 'rfid') return svg('path',{d:'M 0 -7 L 7 0 L 0 7 L -7 0 Z',class:className});
  if (type === 'charger' || type === 'machine') return svg('rect',{x:-7,y:-7,width:14,height:14,rx:2,class:className});
  return svg('circle',{r:type === 'wait' ? 6 : 5.5,class:className});
}

export function mountMap(container, initial, options = {}) {
  const editable = Boolean(options.save);
  const compact = Boolean(options.compact);
  const id = 'map-' + ++sequence;
  const tools = editable ? '<div class="map-tools"><label><span class="muted">Công cụ </span><select data-map="tool">' +
    toolOptions.map(([value,label]) => option(value,label)).join('') + '</select></label>' +
    '<label class="map-check"><input data-map="grid" type="checkbox" checked>Lưới</label><label class="map-check"><input data-map="snap" type="checkbox" checked>Bắt lưới</label><span class="tool-separator"></span>' +
    toolButton('undo','Hoàn tác','undo') + toolButton('redo','Làm lại','redo') +
    '<button type="button" data-map="import">Nhập mặt bằng</button><input type="file" data-map="file" accept=".dxf,.svg,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif" hidden>' +
    '<button type="button" data-map="clear-bg" hidden>Xóa nền</button><button type="button" data-map="reload">Tải lại</button><button type="button" class="primary" data-map="save">Lưu layout</button></div>' : '';
  container.innerHTML = tools +
    '<div class="map-frame' + (compact ? ' compact' : '') + '"><svg class="map-canvas" role="'+(options.onVehicle?'group':'img')+'" aria-label="Sơ đồ tuyến AGV"></svg>' +
    (compact ? '' : zoomButtons) + '<span class="map-empty" hidden>Layout chưa có điểm tuyến.</span></div>' +
    (editable ? '<div class="editor-inspector" hidden></div><div class="editor-foot"><span></span><b></b></div>' : '') + legend;
  const canvas = container.querySelector('.map-canvas');
  const by = key => container.querySelector('[data-map="' + key + '"]');
  const defs = svg('defs');
  const pattern = svg('pattern',{id:id+'-grid',width:GRID,height:GRID,patternUnits:'userSpaceOnUse'});
  pattern.append(svg('path',{d:'M '+GRID+' 0 H0 V'+GRID,fill:'none',stroke:'#294158','stroke-width':'.65'}));
  const arrow = svg('marker',{id:id+'-arrow',markerWidth:8,markerHeight:8,refX:8,refY:4,orient:'auto',markerUnits:'userSpaceOnUse'});
  arrow.append(svg('path',{d:'M 0 0 L 8 4 L 0 8 Z',fill:'#97b4d1'}));
  defs.append(pattern,arrow);
  const grid = svg('rect',{fill:'url(#'+id+'-grid)',class:'map-grid'});
  const backdrop = svg('g',{class:'map-background'});
  const geometry = svg('g');
  const fleet = svg('g',{'pointer-events':'none'});
  canvas.append(defs,grid,backdrop,geometry,fleet);
  const inMillimeters = value => value.cad?.unit === 'm' ? convertUnit({...value,cad:{...value.cad,entities:[],rasters:[]}},'mm') : value;
  let unit = initial.cad?.unit;
  let layout = inMillimeters(initial);
  let tool = editable ? 'select' : 'pan';
  let view = bounds(layout);
  let undo = [], redo = [];
  let revision = options.revision;
  let selection = null, first = null, pointer = null;
  let dirty = false, busy = false, dead = false;
  let background;
  let vehicles = [];
  let markers = [];
  const fleetGroups=new Map();
  let reserved = new Set();
  let destinations = new Set();
  let activeEdges = new Set();
  let confirmedEdges = new Set();
  let animation = 0;
  canvas.dataset.tool = tool;

  function applyView() {
    canvas.setAttribute('viewBox',[view.x,view.y,view.width,view.height].join(' '));
    for (const [key,value] of Object.entries({x:view.x-view.width*3,y:view.y-view.height*3,width:view.width*7,height:view.height*7})) grid.setAttribute(key,value);
  }

  function drawBackground() {
    if (background === layout.background) return;
    background = layout.background;
    backdrop.replaceChildren();
    if (!background) return;
    const {x,y,width,height,data,paths} = background;
    if (data) backdrop.append(svg('image',{x,y,width,height,href:data}));
    else for (const d of paths ?? []) backdrop.append(svg('path',{d,class:'dx-background'}));
  }

  function drawGeometry() {
    drawBackground();
    geometry.replaceChildren();
    const nodes = new Map(layout.nodes.map(node => [node.id,node]));
    const shapes = document.createDocumentFragment();
    for (const [index,edge] of layout.edges.entries()) {
      const a = nodes.get(edge.from);
      const b = nodes.get(edge.to);
      if (!a || !b) continue;
      const active = selection?.edge === index;
      const d = svgSegment(a,b,edge);
      const dashed = activeEdges.has(edgeId(edge,index)) || activeEdges.has(edgeKey(a.id,b.id,edge.control));
      const confirmed=confirmedEdges.has(edgeId(edge,index));
      shapes.append(svg('path',{d,class:'edge' + (active || dashed ? ' active':'') + (confirmed?' edge-confirmed':''),
        ...(edge.oneWay && {'marker-end':'url(#'+id+'-arrow)'}), ...(dashed && {'stroke-dasharray':'7 5'})}));
      if (editable) shapes.append(svg('path',{d,class:'edge-hit','data-edge':index}));
    }
    for (const node of layout.nodes) {
      const group = svg('g',{transform:'translate('+node.x+' '+node.y+')','data-node':node.id,
        class:selection?.node === node.id || first === node.id || reserved.has(node.id) ? 'active' : ''});
      group.append(svg('title',{}, node.label || navTypes[node.type] || node.id), markerShape(node),
        svg('text',{x:10,y:4,'font-size':11},node.label || node.id));
      if(destinations.has(node.id)) group.prepend(svg('circle',{r:11,class:'vehicle-destination'}));
      shapes.append(group);
    }
    const control = layout.edges[selection?.edge]?.control;
    if (control) shapes.append(svg('circle',{cx:control.x,cy:control.y,r:6,class:'curve-handle','data-control':''}));
    geometry.append(shapes);
    container.querySelector('.map-empty').hidden = Boolean(layout.nodes.length || layout.background);
  }

  function renderFleet(items) {
    vehicles = items;
    cancelAnimationFrame(animation);
    markers = [];
    const points = new Map(layout.nodes.map(node => [node.id,node]));
    const overlap = new Map();
    const current=new Set();
    for (const vehicle of vehicles) {
      const node = points.get(vehicle.node);
      if ((!vehicle.online && vehicle.source!=='plc')||(!node && !vehicle.motion)) continue;
      current.add(vehicle.id);
      const moving = !!vehicle.motion;
      const slot = moving ? 0 : overlap.get(vehicle.node) ?? 0;
      if (!moving) overlap.set(vehicle.node,slot+1);
      const label = vehicle.id.split('-AGV-').at(-1);
      const width = Math.min(118, Math.max(28, label.length * 7 + 14));
      let entry=fleetGroups.get(vehicle.id);
      if(!entry) {
        const group=svg('g',{class:'vehicle-shadow',...(options.onVehicle&&{'data-open-vehicle':'',tabindex:0,role:'button','pointer-events':'bounding-box'})});
        if(options.onVehicle) {
          group.onclick=event=>{event.stopPropagation();options.onVehicle(vehicle.id);};
          group.onkeydown=event=>{if(event.key==='Enter'||event.key===' ') {event.preventDefault();options.onVehicle(vehicle.id);}};
        }
        entry={group,signature:''};
        fleetGroups.set(vehicle.id,entry);
        fleet.append(group);
      }
      const {group}=entry;
      const last=vehicle.source==='plc'&&(!vehicle.online||vehicle.positionUnknown||vehicle.positionQuality!=='GOOD');
      const style=vehicle.online?vehicle.status:'offline';
      const signature=JSON.stringify([style,last,vehicle.heading]);
      if(signature!==entry.signature) {
        entry.signature=signature;
        const caption=vehicle.id+(last?' · Vị trí RFID cuối đã xác nhận':'');
        group.setAttribute('aria-label',caption);
        group.replaceChildren(svg('title',{},caption),svg('line',{x1:0,y1:-8,x2:0,y2:0,class:'vehicle-stem'}),
          svg('rect',{x:-width/2,y:-29,width,height:21,rx:4,class:'vehicle-box vehicle-'+style+(last?' vehicle-last':'')}),
          svg('text',{x:0,y:-18,class:'vehicle-label'},label.length > 14 ? label.slice(0,13)+'…' : label));
        if(Number.isFinite(vehicle.heading)) group.append(svg('path',{d:'M 5 0 H 24 M 18 -4 L 24 0 L 18 4',
          transform:'rotate('+(-vehicle.heading)+')',class:'vehicle-heading'}));
      }
      const base = performance.now();
      const elapsed = vehicle.motion ? (vehicle.sampledAt ?? Date.now()) - vehicle.motion.start : 0;
      markers.push({vehicle,group,node,slot,base,elapsed});
    }
    for(const [id,entry] of fleetGroups) if(!current.has(id)) {entry.group.remove();fleetGroups.delete(id);}
    animate(performance.now());
  }
  function animate(now) {
    if (dead) return;
    let moving = false;
    for (const {vehicle,group,node,slot,base,elapsed} of markers) {
      const motion = vehicle.motion;
      const age = elapsed + now - base;
      let point = motion ? motionPosition(motion,age) : node;
      if(motion && unit === 'm') point = {x:point.x*1000,y:point.y*1000};
      group.setAttribute('transform','translate('+(point.x+slot*15)+' '+(point.y-slot*9)+')');
      if (motion && age < motion.duration && !matchMedia('(prefers-reduced-motion: reduce)').matches) moving = true;
    }
    if (moving) animation = requestAnimationFrame(animate);
  }

  function inspector() {
    if (!editable) return;
    const element = container.querySelector('.editor-inspector');
    const node = layout.nodes.find(point => point.id === selection?.node);
    const edge = layout.edges[selection?.edge];
    element.hidden = !node && !edge;
    if (node) {
      element.innerHTML = '<div class="form-grid"><label>Mã điểm<input value="' + escape(node.id) + '" readonly></label>' +
        '<label>Tên hiển thị<input data-property="label" maxlength="100" value="' + escape(node.label ?? '') + '"></label>' +
        '<label>Loại điểm<select data-property="type">' + Object.entries(pointTypes).map(([value,label]) => option(value,label)).join('') + '</select></label>' +
        '<label>Mã RFID (0–65535)<input data-property="rfid" type="number" min="0" max="65535" value="' + escape(node.rfid ?? '') + '"></label>' +
        '<button type="button" class="danger" data-property="delete">Xóa điểm</button></div>';
      element.querySelector('[data-property=type]').value = node.type ?? 'point';
    } else if (edge) {
      element.innerHTML = '<div class="form-grid"><strong>' + escape(edge.from) + ' → ' + escape(edge.to) + '</strong>' +
        '<label class="inline-checks"><span>Một chiều</span><input data-property="oneWay" type="checkbox"' + (edge.oneWay ? ' checked' : '') + '></label>' +
        '<button type="button" class="danger" data-property="delete">Xóa tuyến</button></div>';
    } else element.replaceChildren();
  }

  function status() {
    if (!editable) return;
    by('undo').disabled = busy || !undo.length;
    by('redo').disabled = busy || !redo.length;
    by('save').disabled = busy || !dirty;
    by('reload').disabled = busy;
    by('import').disabled = busy;
    by('clear-bg').disabled = busy;
    by('clear-bg').hidden = !layout.background;
    const footer = container.querySelector('.editor-foot');
    footer.firstElementChild.textContent = HINTS[tool] ?? 'Nhấn lên bản đồ để đặt ' + pointTypes[tool].toLowerCase() + '.';
    footer.lastElementChild.textContent = dirty ? 'Có thay đổi chưa lưu' : 'Phiên bản ' + revision;
  }

  function redraw() {
    drawGeometry();
    renderFleet(vehicles);
    inspector();
    status();
  }

  function record(next) {
    undo.push(layout);
    if (undo.length > 35) undo.shift();
    redo = [];
    dirty = true;
    layout = next;
    redraw();
  }

  function history(direction) {
    const from = direction < 0 ? undo : redo;
    const to = direction < 0 ? redo : undo;
    if (!from.length) return;
    to.push(layout);
    layout = from.pop();
    dirty = true;
    first = null;
    selection = null;
    redraw();
  }

  function screenPoint(clientX,clientY) {
    const matrix = canvas.getScreenCTM();
    return matrix ? new DOMPoint(clientX,clientY).matrixTransform(matrix.inverse()) : null;
  }
  function zoom(scale, center) {
    if (view.width * scale < 55 || view.width * scale > 220000) return;
    const x = center?.x ?? view.x + view.width / 2;
    const y = center?.y ?? view.y + view.height / 2;
    view = {x:x+(view.x-x)*scale,y:y+(view.y-y)*scale,width:view.width*scale,height:view.height*scale};
    applyView();
  }
  function coord(pos) {
    const step = by('snap')?.checked ? GRID : 1;
    return {x:Math.max(-100000,Math.min(100000,Math.round(pos.x/step)*step)),
      y:Math.max(-100000,Math.min(100000,Math.round(pos.y/step)*step))};
  }

  canvas.addEventListener('wheel', event => {
    if (compact) return;
    event.preventDefault();
    zoom(event.deltaY > 0 ? 1.15 : .87, screenPoint(event.clientX,event.clientY));
  }, {passive:false});
  canvas.addEventListener('pointerdown',event => {
    if(event.button===0&&event.target.closest('[data-open-vehicle]')) return;
    if (compact || busy || pointer || ![0,1].includes(event.button)) return;
    const matrix = canvas.getScreenCTM();
    if (!matrix) return;
    const node = event.target.closest('[data-node]')?.dataset.node;
    const edge = event.target.closest('[data-edge]')?.dataset.edge;
    const control = event.target.hasAttribute('data-control');
    const pan = tool === 'pan' || event.button === 1 || event.altKey;
    const selected = control ? layout.edges[selection?.edge]?.control : layout.nodes.find(point => point.id === node);
    const move = !pan && tool === 'select' && selected;
    pointer = {id:event.pointerId,x:event.clientX,y:event.clientY,start:view,scale:matrix.a,node,edge,pan,move,control,selected,original:layout};
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove',event => {
    if (!pointer || pointer.id !== event.pointerId) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (!pointer.dragged && Math.hypot(dx,dy) < 4) return;
    pointer.dragged = true;
    if (pointer.pan) {
      canvas.classList.add('dragging');
      view = {...pointer.start,x:pointer.start.x-dx/pointer.scale,y:pointer.start.y-dy/pointer.scale};
      applyView();
    } else if (pointer.move) {
      const {selected,original} = pointer;
      const pos = coord({x:selected.x+dx/pointer.scale,y:selected.y+dy/pointer.scale});
      if (pointer.control) {
        layout = {...original,edges:original.edges.map((edge,index) => index === selection.edge ? {...edge,control:pos} : edge)};
      } else {
        selection = {node:pointer.node};
        layout = {...original,nodes:original.nodes.map(node => node.id === pointer.node ? {...node,...pos} : node)};
      }
      drawGeometry();
      renderFleet(vehicles);
    }
  });
  function finish(event, cancelled = false) {
    if (!pointer || pointer.id !== event.pointerId) return;
    const gesture = pointer;
    pointer = null;
    canvas.classList.remove('dragging');
    if (!editable || gesture.pan) return;
    if (gesture.move && gesture.dragged) {
      const next = layout;
      layout = gesture.original;
      if (!cancelled) record(next);
      else redraw();
      return;
    }
    if (cancelled || gesture.dragged) return;
    const {node,edge,control} = gesture;
    if (tool === 'select') {
      if (!control) selection = node !== undefined ? {node} : edge !== undefined ? {edge:Number(edge)} : null;
      redraw();
    } else if (tool === 'line' || tool === 'curve') {
      if (node === undefined) return;
      if (first === null || first === node) {
        first = first === node ? null : node;
        drawGeometry();
        return;
      }
      if (layout.edges.length >= 10000) return options.notify('Layout đã đạt giới hạn đường tuyến.', true);
      const a = layout.nodes.find(point => point.id === first);
      const b = layout.nodes.find(point => point.id === node);
      const newEdge = {from:first,to:node};
      if (tool === 'curve') newEdge.control = coord({x:(a.x+b.x)/2-(b.y-a.y)*.32,y:(a.y+b.y)/2+(b.x-a.x)*.32});
      first = null;
      selection = {edge:layout.edges.length};
      record({...layout,edges:[...layout.edges,newEdge]});
      if (tool === 'curve') {
        tool = 'select';
        by('tool').value = tool;
        canvas.dataset.tool = tool;
        status();
      }
    } else {
      const position = screenPoint(event.clientX,event.clientY);
      if (!position) return;
      if (layout.nodes.length >= 5000) return options.notify('Layout đã đạt giới hạn điểm tuyến.', true);
      const ids = new Set(layout.nodes.map(point => point.id));
      let number = 1;
      while (ids.has('P'+number)) number++;
      const next = {id:'P'+number,...coord(position),type:tool};
      selection = {node:next.id};
      record({...layout,nodes:[...layout.nodes,next]});
    }
  }
  canvas.addEventListener('pointerup',finish);
  canvas.addEventListener('pointercancel',event => finish(event,true));
  by('zoom-in')?.addEventListener('click',() => zoom(.8));
  by('zoom-out')?.addEventListener('click',() => zoom(1.25));
  by('fit')?.addEventListener('click',() => {view = bounds(layout); applyView();});

  function install(newLayout, newRevision) {
    unit = newLayout.cad?.unit;
    layout = inMillimeters(newLayout);
    revision = newRevision;
    dirty = false;
    undo = [];
    redo = [];
    selection = null;
    first = null;
    view = bounds(layout);
    applyView();
    redraw();
  }

  if (editable) {
    by('tool').onchange = event => {
      tool = event.target.value;
      canvas.dataset.tool = tool;
      first = null;
      selection = null;
      redraw();
    };
    by('grid').onchange = event => { grid.style.display = event.target.checked ? '' : 'none'; };
    by('undo').onclick = () => history(-1);
    by('redo').onclick = () => history(1);
    by('clear-bg').onclick = () => record({...layout,background:null});
    by('import').onclick = () => by('file').click();
    by('file').onchange = async event => {
      const file = event.target.files[0];
      event.target.value = '';
      if (!file || busy) return;
      busy = true;
      status();
      try {
        const box = layout.nodes.length ? bounds({...layout,background:null}) : {x:0,y:0,width:600,height:360};
        const imported = await importBackground(file,box);
        if (!dead) {
          record({...layout,background:imported});
          view = bounds(layout);
          applyView();
        }
      } catch (error) { if (!dead) options.notify(error.message,true); }
      finally { busy = false; if (!dead) status(); }
    };
    by('save').onclick = async () => {
      busy = true;
      status();
      try {
        const result = await options.save(layout,revision);
        if (dead) return;
        revision = result;
        dirty = false;
        options.notify('Đã lưu layout.');
      } catch (error) { if (!dead) options.notify(error.message,true); }
      finally { busy = false; if (!dead) status(); }
    };
    by('reload').onclick = async () => {
      if (dirty && !confirm('Bỏ thay đổi chưa lưu và tải lại layout?')) return;
      busy = true;
      status();
      try {
        const data = await options.reload();
        if (!dead) install(data.layout,data.revision);
      } catch (error) { if (!dead) options.notify(error.message,true); }
      finally { busy = false; if (!dead) status(); }
    };
    const area = container.querySelector('.editor-inspector');
    area.addEventListener('change',event => {
      if (busy || !event.target.dataset.property) return;
      const key = event.target.dataset.property;
      if (selection?.node !== undefined) {
        const current = layout.nodes.find(node => node.id === selection.node);
        const value = event.target.value;
        const next = {...current};
        if (key === 'rfid') {
          const number = Number(value);
          if (value && (!Number.isInteger(number) || number < 0 || number > 65535 ||
            layout.nodes.some(node => node.id !== current.id && node.rfid === number))) {
            options.notify('Nhập mã RFID duy nhất trong khoảng 0–65535.',true);
            inspector();
            return;
          }
          if (value) next.rfid = number;
          else delete next.rfid;
        } else next[key] = value;
        record({...layout,nodes:layout.nodes.map(node => node.id === current.id ? next : node)});
      } else {
        record({...layout,edges:layout.edges.map((edge,index) => index === selection?.edge ? {...edge,oneWay:event.target.checked} : edge)});
      }
    });
    area.addEventListener('click',event => {
      if (busy || event.target.dataset.property !== 'delete') return;
      const {node,edge} = selection;
      selection = null;
      record(node !== undefined ? {...layout,nodes:layout.nodes.filter(point => point.id !== node),
        edges:layout.edges.filter(item => item.from !== node && item.to !== node)} :
        {...layout,edges:layout.edges.filter((_,index) => index !== edge)});
    });
  }
  applyView();
  redraw();

  return {
    isDirty: () => dirty,
    updateLayout(next,nextRevision) {
      if (!dirty && !busy && nextRevision !== revision) install(next,nextRevision);
    },
    updateFleet:renderFleet,
    updateReserved(points,vehicles) {
      const edges = vehicles.flatMap(vehicle => (vehicle.motion?.segments ?? []).map(segment =>
        segment.id??edgeKey(segment.a.id,segment.b.id,segment.control)));
      const targets=vehicles.flatMap(vehicle=>vehicle.targetNode?[vehicle.targetNode]:[]);
      const confirmed=vehicles.flatMap(vehicle=>[...(vehicle.confirmedRoute?[vehicle.confirmedRoute.id]:[]),...(vehicle.activeRoute?.edgeIds??[])]);
      const signature=set=>[...new Set(set)].sort().join('\n');
      if (signature(points)===signature(reserved)&&signature(edges)===signature(activeEdges)&&
        signature(targets)===signature(destinations)&&signature(confirmed)===signature(confirmedEdges)) return;
      reserved = new Set(points);
      activeEdges = new Set(edges);
      destinations=new Set(targets);
      confirmedEdges=new Set(confirmed);
      drawGeometry();
    },
    dispose() { dead = true; cancelAnimationFrame(animation); }
  };
}
