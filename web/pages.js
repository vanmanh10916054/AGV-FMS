import {
  $, badge, battery, empty, escape as e, icon, link, modeLabel, option, panel, pointTypes, roles,
  shortDate, statuses, table, taskBadge, vehicleStatus
} from './ui.js';
import {mountMap} from './map.js';
import {mountPlcSettings,mountAgvDetail,mountPlcJournal,positionLabel} from './plc-pages.js';
import {mountRfidPage} from './programming/rfid.js';
import {mountRoutePage} from './programming/routes.js';
import {mountActivity} from './programming/activity.js';
import {mountCad} from './cad/editor.js';
import {installCommands} from './cad/commands.js';
import {installFiles} from './cad/files.js';
import {installGraph} from './cad/graph-editor.js';
import {installVersions} from './cad/versions.js';
import {mountDrawingManager,watchDrawing} from './cad/drawing-page.js';
import {mountProgrammingMap} from './programming/map.js';
import {invertY,newId} from './cad/model.js';
import {edgeId} from './cad/navigation.js';
import {pointOnSegment} from './geometry.js';

export const groups = [
  ['Giám sát',[
    ['overview','Tổng quan','dashboard','Theo dõi đội xe và hoạt động tại nhà máy hiện tại.'],
    ['fleet','Giám sát Realtime','agv','Theo dõi vị trí, mức pin và kết nối từng xe.'],
    ['map','Bản đồ Realtime','map','Theo dõi vị trí RFID đã xác nhận và tuyến của AGV.'],
    ['agv-detail','Chi tiết AGV','agv','Vị trí, trạng thái và chất lượng từng tag.'],
    ['layout','Thiết kế Layout','edit','Thiết kế điểm tuyến, trạm sạc, máy sản xuất và nền mặt bằng.'],
    ['rfids','Danh mục RFID','map','Quản lý UID UINT32 và vị trí trên mặt bằng.'],
    ['programming','Lập trình tuyến','traffic','Thiết kế thứ tự RFID, Action và đối chiếu bộ nhớ PLC.']
  ]],
  ['Vận hành',[
    ['tasks','Quản lý nhiệm vụ','tasks','Tạo và theo dõi nhiệm vụ vận chuyển mô phỏng.'],
    ['traffic','Điều phối giao thông','traffic','Theo dõi các điểm được giữ cho xe đang chạy.'],
    ['charging','Quản lý trạm sạc','charge','Theo dõi trạm sạc và đưa AGV về sạc trong mô phỏng.'],
    ['faults','Lịch sử cảnh báo','alert','Theo dõi cảnh báo PLC, thời gian kết thúc và xác nhận.'],
    ['history','Xu hướng lịch sử','dashboard','Xem dữ liệu telemetry đã lấy mẫu theo thời gian.'],
    ['kpi','Báo cáo KPI','dashboard','Theo dõi kết nối, chất lượng tag và cảnh báo 24 giờ.'],
    ['maintenance','Bảo trì','settings','Lập lịch và ghi nhận công việc bảo trì theo nhà máy.']
  ]],
  ['Quản trị',[
    ['plc','Kết nối PLC','plc','Cấu hình kết nối Mitsubishi FX5U theo từng AGV.'],
    ['tags','Quản lý tag PLC','layers','Ánh xạ thanh ghi, chu kỳ đọc và mẫu tag theo nhà máy.'],
    ['diagnostics','Chẩn đoán truyền thông','traffic','Theo dõi kết nối TCP, độ trễ, timeout và end code.'],
    ['factories','Quản lý nhà máy','factory','Xem các nhà máy bạn có quyền truy cập.'],
    ['accounts','Quản lý tài khoản','users','Cấp và thu hồi quyền tại từng nhà máy.'],
    ['settings','Cài đặt hệ thống','settings','Quản lý chế độ hoạt động và tốc độ mô phỏng.']
  ]]
];
export const pages = new Map(groups.flatMap(([,items]) => items.map(([id,...meta]) => [id,meta])));
const mono = value => '<span class="mono">' + e(value ?? '—') + '</span>';
const slot = id => '<div id="' + id + '"></div>';
const body = html => '<div class="panel-body">' + html + '</div>';
const note = text => '<p class="notice">' + e(text) + '</p>';
const submit = label => '<button type="submit" class="primary">' + e(label) + '</button>';
const field = (label,name,attributes = '') => '<label>' + e(label) + '<input name="' + name + '" ' + attributes + '></label>';
const select = (label,name,options,required = true) => '<label>' + e(label) + '<select name="' + name + '"' + (required ? ' required' : '') + '>' + options + '</select></label>';
const form = (id,html) => '<form id="' + id + '" class="form-grid">' + html + '</form>';
const mark = vehicle => badge(...vehicleStatus(vehicle).slice(0,2));
const targetOptions = (layout,kind) => layout.nodes.filter(node => kind === 'charge' ? node.type === 'charger' : true)
  .map(node => option(node.id,node.label ? node.id + ' · ' + node.label : node.id)).join('');
const vehicleOptions = (vehicles,first = 'Tự động chọn xe') => option('',first) + vehicles.map(vehicle => option(vehicle.id,vehicle.name === vehicle.id ? vehicle.id : vehicle.id + ' · ' + vehicle.name)).join('');
const waitReason = {charger:'Trạm sạc đang có xe',traffic:'Chờ tuyến khả dụng',route:'Chờ xe hoặc tuyến phù hợp'};

function taskTable(state, operate = false, limit = 100, kind) {
  return table(['Mã','Điểm đến','Loại','Trạng thái','AGV','Thời gian',...(operate ? ['Thao tác'] : [])], state.tasks.filter(task =>
    !kind || task.kind === kind).slice(0,limit).map(task => [
    mono('#'+task.id),mono(task.target), task.kind === 'charge' ? 'Sạc pin' : 'Vận chuyển',taskBadge(task.status),
    mono(task.assignment?.vehicle ?? task.vehicle),e(shortDate(task.created)),
    ...(operate ? [task.status === 'queued' ? '<button type="button" data-task="' + e(task.id) + '">Hủy</button>' : '—'] : [])
  ]), 'Chưa có nhiệm vụ.');
}

function addTaskForm(ctx,kind) {
  if (!ctx.can('operator')) return note('Cần quyền vận hành để tạo nhiệm vụ.');
  if (ctx.state.mode !== 'simulation') return note('Nhà máy đang ở chế độ PLC chỉ đọc.');
  const targets = targetOptions(ctx.state.layout,kind);
  if (!targets) return note(kind === 'charge' ? 'Thêm trạm sạc trong trang Thiết kế Layout.' : 'Thêm điểm đến trong trang Thiết kế Layout.');
  return form('task-form',select(kind === 'charge' ? 'Trạm sạc' : 'Điểm đến','target',targets) +
    select('AGV','vehicle',vehicleOptions(ctx.state.vehicles),false) + submit(kind === 'charge' ? 'Tạo yêu cầu sạc' : 'Tạo nhiệm vụ'));
}

function wireTaskForm(ctx,kind) {
  ctx.form('task-form',async data => {
    await ctx.api('/tasks','POST',{target:data.target,vehicle:data.vehicle || null,kind});
    ctx.notify('Đã đưa nhiệm vụ vào hàng chờ.');
    await ctx.refresh();
  });
  const tasks = $('tasks-table');
  if (tasks) tasks.onclick = event => {
    const id = event.target.closest('[data-task]')?.dataset.task;
    if (id) ctx.run(async () => {
      await ctx.api('/tasks/'+id+'/cancel','POST');
      ctx.notify('Đã hủy nhiệm vụ #' + id + '.');
      await ctx.refresh();
    });
  };
}

function roleChecks(names, selected = [], disabled = false, allowAdmin = true) {
  return '<span class="inline-checks">' + Object.entries(roles).filter(([key]) => allowAdmin || key !== 'admin').map(([key,label]) =>
    '<label><input type="checkbox" name="' + e(names) + '" value="' + key + '"' + (selected.includes(key) ? ' checked' : '') +
    (disabled ? ' disabled' : '') + '>' + label + '</label>').join('') + '</span>';
}

export function renderPage(id,ctx) {
  const [title,symbol,description] = pages.get(id);
  const content = $('content');
  const heading = '<div class="page-heading"><div><h1>' + title + '</h1><p>' + description + '</p></div>' +
    (ctx.factory && ctx.state.mode ? '<span id="page-mode" class="pill tone-teal">' + icon('layers') + e(modeLabel(ctx.state.mode)) + '</span>' : '') + '</div>';
  let html, map, onUpdate, onEnter;
  const noAccess = note('Cần quyền quản trị tại nhà máy đang chọn.');
  const mount = (options = {}) => {
    map = mountMap($('map-host'),ctx.state.layout,{revision:ctx.state.revision,onVehicle:ctx.openVehicle,...options});
    return map;
  };
  if (!ctx.factory && id !== 'factories' && id !== 'accounts') {
    content.innerHTML = heading + note('Tài khoản chưa có quyền truy cập nhà máy.');
    return {};
  }
  if (ctx.factory && !ctx.state.layout && id !== 'factories' && id !== 'accounts') {
    content.innerHTML = heading + note('Đang tải dữ liệu nhà máy…');
    return {};
  }
  if (id === 'layout') {
    const cad = mountCad(content,ctx);
    const commands = installCommands(cad);
    installFiles(cad,commands);
    installGraph(cad,commands);
    installVersions(cad,commands);
    const target=document.createElement('section');
    target.className='panel drawing-manager';
    content.prepend(target);
    const drawings=mountDrawingManager(target,ctx,cad.editable?entities=>{
      const layout=cad.layout(),existing=layout.cad.entities;
      if(existing.length+entities.length>10000) throw Error('Nháp CAD giới hạn 10.000 đối tượng.');
      commands.commit({...layout,cad:{...layout.cad,entities:[...existing,...entities.map(entity=>{
        const {reference,lineType,color,...geometry}=entity;
        return {...geometry,id:newId(),layer:'AGV_LINE'};
      })]}});
      cad.canvas.fit();
    }:undefined);
    return {update:cad.update,isDirty:()=>cad.dirty()||drawings.dirty(),dispose(){drawings.dispose();cad.dispose();}};
  }
  if(id==='rfids') {
    content.innerHTML=heading+slot('program-page');
    return mountRfidPage($('program-page'),ctx);
  }
  if(id==='programming') {
    content.innerHTML=heading+slot('program-page');
    return mountRoutePage($('program-page'),ctx);
  }
  if(id==='kpi'||id==='maintenance') {
    content.innerHTML=heading+slot('program-page');
    return mountActivity($('program-page'),ctx,id);
  }
  if (id==='plc'||id==='tags') {
    content.innerHTML=heading+slot('plc-page');
    return mountPlcSettings(id,$('plc-page'),ctx);
  }
  if(id==='agv-detail') {
    content.innerHTML=heading+slot('plc-page');
    return mountAgvDetail($('plc-page'),ctx);
  }
  if(['faults','diagnostics','history'].includes(id)) {
    content.innerHTML=heading+slot('plc-page');
    return mountPlcJournal(id,$('plc-page'),ctx);
  }

  switch (id) {
    case 'overview':
      html = '<div class="metrics" id="metrics"></div><div class="dashboard-grid">' +
        panel('Sơ đồ nhà máy','map',slot('map-host'),link('map','Mở bản đồ')) +
        panel('Trạng thái đội xe','agv',slot('fleet-preview'),link('fleet','Xem tất cả')) +
        panel('Nhiệm vụ gần đây','tasks',slot('recent'),link('tasks','Xem nhiệm vụ'),'wide') + '</div>';
      onEnter = () => mount({compact:true});
      onUpdate = state => {
        const counts = Object.fromEntries(Object.keys(statuses).map(key => [key,0]));
        for (const vehicle of state.vehicles) {
          if(!vehicle.online) counts.offline++;
          else if(Object.hasOwn(counts,vehicle.status)) counts[vehicle.status]++;
        }
        const cards = [['Tổng số xe','teal','agv',state.vehicles.length],...Object.entries(statuses).map(([key,values]) => [...values,counts[key]])];
        $('metrics').innerHTML = cards.map(([label,tone,glyph,count]) => '<article class="metric"><span>' + label +
          '</span><strong>' + String(count).padStart(2,'0') + '</strong><span class="metric-icon tone-'+tone+'">'+icon(glyph)+'</span></article>').join('');
        $('fleet-preview').innerHTML = state.vehicles.length ? '<div class="fleet-stack">' + state.vehicles.slice(0,6).map(vehicle =>
          '<div class="fleet-row"><span class="unit">'+icon('agv')+'</span><div><strong title="'+e(vehicle.id)+'">'+e(vehicle.id)+
          '</strong><small>'+e(positionLabel(vehicle))+' · '+(vehicle.battery ?? '—')+
          (vehicle.battery === undefined ? '' : '%')+'</small></div>'+mark(vehicle)+'</div>').join('')+'</div>' : empty('Nhà máy chưa có AGV.');
        $('recent').innerHTML = taskTable(state,false,5);
      };
      break;
    case 'fleet':
      html = panel('Danh sách AGV','agv',slot('fleet-table'),ctx.can('admin') ? link('plc','Thêm AGV') : '');
      onEnter=()=>{
        $('fleet-table').onclick=event=>{
          const id=event.target.closest('[data-vehicle]')?.dataset.vehicle;
          if(id) ctx.openVehicle(id);
        };
      };
      onUpdate = state => {
        const html=table(['AGV','Tên','Mức pin','Vị trí','Trạng thái','Kết nối','Nguồn'],
          state.vehicles.map(vehicle => ['<button type="button" class="mono" data-vehicle="'+e(vehicle.id)+'">'+e(vehicle.id)+'</button>',
            e(vehicle.name),battery(vehicle.battery),e(positionLabel(vehicle)),mark(vehicle),
            vehicle.online ? badge('Trực tuyến','green') : badge('Ngoại tuyến','gray'),
            vehicle.source==='plc'?'PLC chỉ đọc':'Mô phỏng']),'Nhà máy chưa có AGV.');
        const target=$('fleet-table');
        if(target.dataset.contentSeed!==html) {target.dataset.contentSeed=html;target.innerHTML=html;}
      };
      break;
    case 'map':
      html = panel('Sơ đồ tuyến và vị trí AGV','map',slot('map-host'))+
        panel('Vị trí từng AGV','agv',slot('map-positions'));
      onEnter = () => {
        if(!ctx.state.drawing) return mount();
        const scene=mountProgrammingMap($('map-host'),ctx.state.layout,{onVehicle:ctx.openVehicle});
        const drawing=watchDrawing(ctx,scene);
        let layoutRevision=ctx.state.revision,drawingId=ctx.state.drawing.id,cards=[],dead=false;
        const loadCards=()=>ctx.run(async()=>{
          const loaded=await ctx.api('/rfids');if(!dead) {cards=loaded;scene.cards(cards);}
        });
        void loadCards();
        map={
          updateLayout(layout,revision){
            if(layoutRevision!==revision) {layoutRevision=revision;scene.updateModel(layout);}
            drawing.update(ctx.state.drawing);
            if(drawingId!==ctx.state.drawing?.id) {drawingId=ctx.state.drawing?.id;void loadCards();}
          },
          updateReserved(){},
          updateFleet(vehicles){
            const byUid=new Map(cards.filter(card=>card.active).map(card=>[card.uid,card]));
            const live=[],paths=[],highlights=[],activeEdges=new Set();
            for(const vehicle of vehicles) {
              const {source,currentRfid,positionQuality,activeRoute,selectedRoute}=vehicle;
              const point=source==='plc'?byUid.get(vehicle.mappedRfid?.uid??vehicle.lastRfid?.uid)??ctx.state.layout.nodes.find(node=>node.id===vehicle.node):
                vehicle.position??ctx.state.layout.nodes.find(node=>node.id===vehicle.node);
              if(point) live.push({...invertY(point),id:vehicle.id,stale:source==='plc'&&(positionQuality!=='GOOD'||vehicle.positionUnknown),
                label:vehicle.name+(vehicle.battery===undefined?'':' · '+vehicle.battery+'%')+
                  (activeRoute?' · '+activeRoute.name:selectedRoute?' · D20 '+selectedRoute:'')});
              if(positionQuality==='GOOD'&&byUid.has(currentRfid)) highlights.push(currentRfid);
              if(activeRoute?.edgeIds?.length) activeRoute.edgeIds.forEach(id=>activeEdges.add(id));
              else {
                const routePoints=(activeRoute?.uids??[]).map(uid=>byUid.get(uid));
                for(let i=1;i<routePoints.length;i++) if(routePoints[i-1]&&routePoints[i]) {
                  paths.push([invertY(routePoints[i-1]),invertY(routePoints[i])]);
                }
              }
            }
            const {nodes,edges}=ctx.state.layout;
            const nodeMap=new Map(nodes.map(node=>[node.id,node])),verified=[];
            for(const [index,edge] of edges.entries()) {
              if(!activeEdges.has(edgeId(edge,index))) continue;
              const a=nodeMap.get(edge.from),b=nodeMap.get(edge.to);
              if(!a||!b) continue;
              const count=edge.control||edge.arc?24:edge.via?.length?Math.min(40,edge.via.length+2):1;
              verified.push(Array.from({length:count+1},(_,i)=>invertY(pointOnSegment({...edge,a,b},i/count))));
            }
            scene.live(live,paths,highlights,verified);
          },
          isDirty:()=>false,dispose(){dead=true;drawing.dispose();scene.dispose();}
        };
        $('map-host').insertAdjacentHTML('afterbegin','<p class="muted">Nét đứt nối RFID minh họa thứ tự thẻ. Điểm màu xám là vị trí đã xác nhận trước đó.</p>');
      };
      onUpdate=state=>{
        const html=table(['AGV','Vị trí','RFID tiếp theo','Tuyến','Pin','Kết nối'],state.vehicles.map(vehicle=>[
          mono(vehicle.id),e(positionLabel(vehicle)),mono(vehicle.activeRoute?.nextRfid??vehicle.targetRfid??vehicle.targetNode),
          e(vehicle.activeRoute?.name??(vehicle.selectedRoute?'D20 · '+vehicle.selectedRoute:'—')),battery(vehicle.battery),
          e({online:'Online',offline:'Offline',stale:'Stale',simulation:'Simulation'}[vehicle.connectionQuality]??'—')
        ]),'Chưa có AGV.');
        const target=$('map-positions');
        if(target.dataset.contentSeed!==html) {target.dataset.contentSeed=html;target.innerHTML=html;}
      };
      break;
    case 'tasks':
    case 'charging': {
      const charging = id === 'charging';
      const kind = charging ? 'charge' : 'transport';
      html = (charging ? panel('Trạng thái trạm sạc','charge',slot('chargers')) : '') +
        panel(charging ? 'Yêu cầu sạc' : 'Tạo nhiệm vụ','plus',body(slot('task-input'))) +
        panel(charging ? 'Nhiệm vụ sạc' : 'Danh sách nhiệm vụ','tasks',slot('tasks-table'));
      let formSignature;
      onEnter = () => wireTaskForm(ctx,kind);
      onUpdate = state => {
        $('tasks-table').innerHTML = taskTable(state,ctx.can('operator'),100,charging ? 'charge' : undefined);
        if (charging) $('chargers').innerHTML = table(['Trạm','Tên','Trạng thái','Đang sạc','Pin'],
          state.layout.nodes.filter(node => node.type === 'charger').map(node => {
            const vehicle = state.vehicles.find(vehicle => vehicle.node === node.id && vehicle.status === 'charging');
            const reserved = state.traffic.reserved.includes(node.id);
            const status = vehicle ? badge('Đang sạc','amber') : reserved ? badge('Đã giữ chỗ','blue') : badge('Chưa có xe sạc','green');
            return [mono(node.id),e(node.label || pointTypes.charger),status,mono(vehicle?.id),battery(vehicle?.battery)];
          }),'Chưa có trạm sạc trên layout.');
        const signature = state.revision + '/' + state.mode + '/' + state.vehicles.map(vehicle => vehicle.id).join(',');
        if (signature !== formSignature) {
          formSignature = signature;
          ctx.state = state;
          $('task-input').innerHTML = addTaskForm(ctx,kind);
          wireTaskForm(ctx,kind);
        }
      };
      break;
    }
    case 'traffic':
      html = panel('Điểm giữ chỗ','traffic',slot('traffic-status')) + panel('Tuyến điều phối','map',slot('map-host'));
      onEnter = () => mount();
      onUpdate = state => {
        const {reserved,waiting} = state.traffic;
        const status = state.mode === 'read-only' ? 'Đang theo dõi PLC ở chế độ chỉ đọc.' :
          waiting ? 'Nhiệm vụ #' + waiting.id + ' đến ' + waiting.target + ' · ' + waitReason[waiting.reason] :
            'Không có nhiệm vụ bị giữ ở đầu hàng đợi.';
        $('traffic-status').innerHTML = body('<div class="stack">' + note(status) +
          table(['AGV','Tuyến đang giữ','Điểm đến'], state.vehicles.filter(vehicle => vehicle.motion).map(vehicle => [
            mono(vehicle.id),mono([...new Set([vehicle.motion.segments[0]?.a.id, ...vehicle.motion.segments.map(segment => segment.b.id),vehicle.motion.end.id].filter(Boolean))].join(' → ')),
            mono(vehicle.motion.end.id)
          ]),'Chưa có điểm được giữ.') + (reserved.length ? '<small>Điểm đang giữ · ' + e(reserved.join(' · ')) + '</small>' : '') + '</div>');
      };
      break;
    case 'factories':
      html = (ctx.user.systemAdmin ? panel('Thêm nhà máy','plus',body(form('factory-form',
        field('Mã nhà máy','code','required maxlength="16" placeholder="NM10"') +
        field('Tên nhà máy','name','required maxlength="100"') + submit('Thêm nhà máy')))) : '') +
        panel('Nhà máy khả dụng','factory',slot('factory-list'));
      onEnter = () => {
        ctx.form('factory-form',async (data,element) => {
          await ctx.global('/factories','POST',{code:data.code.trim().toUpperCase(),name:data.name});
          element.reset();
          ctx.notify('Đã thêm nhà máy.');
          await ctx.reloadIdentity();
        });
        $('factory-list').onclick = event => {
          const code = event.target.closest('[data-factory]')?.dataset.factory;
          if (code) ctx.selectFactory(code);
        };
      };
      onUpdate = () => {
        $('factory-list').innerHTML = table(['Mã','Tên','Chế độ','Thao tác'],ctx.factories().map(factory => [
          mono(factory.code),e(factory.name),badge(modeLabel(factory.mode),'teal'),
          factory.code === ctx.factory ? badge('Đang xem','blue') : '<button type="button" data-factory="' + e(factory.code) + '">Chọn nhà máy</button>'
        ]),'Chưa có nhà máy.');
      };
      break;
    case 'accounts': {
      if (!ctx.user.systemAdmin && !ctx.can('admin')) {html = noAccess; break;}
      const admin = ctx.user.systemAdmin;
      html = panel('Tạo tài khoản','plus',body(form('account-form',field('Tên tài khoản','username','required maxlength="64" autocomplete="off"') +
        field('Mật khẩu (từ 12 ký tự)','password','type="password" required minlength="12" autocomplete="new-password"') +
        (admin ? ctx.factories().map(factory => '<fieldset><legend>'+e(factory.code)+'</legend>'+roleChecks('access-'+factory.code)+'</fieldset>').join('') :
          '<fieldset><legend>'+e(ctx.factory)+'</legend>'+roleChecks('roles',[],false,false)+'</fieldset>') + submit('Tạo tài khoản')))) +
        (admin && ctx.factory ? panel('Cấp hoặc thu hồi quyền','settings',body(form('grant-form',
          select('Tài khoản','username',option('','Chọn tài khoản')) +
          '<fieldset><legend>'+e(ctx.factory)+'</legend>'+roleChecks('roles')+'</fieldset>' + submit('Lưu quyền')))) : '') +
        panel(admin ? 'Tài khoản hệ thống' : 'Tài khoản tại ' + ctx.factory,'users',slot('account-list'));
      onEnter = () => {
        ctx.form('account-form',async ({username,password},element,fields) => {
          if (admin) {
            const access = Object.fromEntries(ctx.factories().map(factory => [factory.code,fields.getAll('access-'+factory.code)])
              .filter(([,assigned]) => assigned.length));
            await ctx.global('/users','POST',{username,password,access});
          } else await ctx.api('/users','POST',{username,password,roles:fields.getAll('roles')});
          element.reset();
          ctx.notify('Đã tạo tài khoản.');
          await ctx.refresh();
        });
        ctx.form('grant-form',async ({username},element,fields) => {
          await ctx.api('/users/'+encodeURIComponent(username),'PUT',{roles:fields.getAll('roles')});
          ctx.notify('Đã cập nhật quyền tại ' + ctx.factory + '.');
          await ctx.refresh();
        });
        if ($('grant-form')) $('grant-form').elements.username.onchange = () => ctx.fillRoles();
        $('account-list').onsubmit = event => {
          event.preventDefault();
          const form = event.target.closest('[data-account]');
          if (form) ctx.run(async () => {
            await ctx.api('/users/'+encodeURIComponent(form.dataset.account),'PUT',{roles:new FormData(form).getAll('roles')});
            ctx.notify('Đã cập nhật quyền tại ' + ctx.factory + '.');
            await ctx.refresh();
          });
        };
      };
      onUpdate = state => {
        const users = state.accounts ?? [];
        const grant = $('grant-form');
        if (grant) {
          const options = option('','Chọn tài khoản') + users.filter(user => !user.systemAdmin).map(user => option(user.username)).join('');
          if (grant.dataset.options !== options) {
            const value = grant.elements.username.value;
            grant.elements.username.innerHTML = options;
            grant.dataset.options = options;
            grant.elements.username.value = users.some(user => user.username === value) ? value : '';
          }
        }
        const area = $('account-list');
        const text = JSON.stringify(users);
        if (area.dataset.users === text) return;
        area.dataset.users = text;
        area.innerHTML = table(admin ? ['Tài khoản','Quyền theo nhà máy'] : ['Tài khoản','Quyền tại nhà máy'],
          users.map(user => [mono(user.username),user.systemAdmin ? badge('Quản trị hệ thống','teal') :
            admin ? Object.entries(user.access).map(([factory,assigned]) => e(factory) + ' · ' + assigned.map(role => e(roles[role])).join(', ')).join('<br>') || 'Chưa cấp quyền' :
              user.roles.includes('admin') ? badge('Quản trị nhà máy','teal') :
                '<form data-account="' + e(user.username)+'" class="inline-checks">' + roleChecks('roles',user.roles,false,false) +
                  '<button type="submit">Lưu quyền</button></form>'
          ]),'Chưa có tài khoản.');
      };
      break;
    }
    case 'settings':
      if (!ctx.can('admin')) {html = noAccess; break;}
      html = panel('Cài đặt nhà máy','settings',body('<div class="stack">' +
        form('settings-form',field('Tên nhà máy','name','required maxlength="100"') +
          select('Chế độ','mode',option('simulation','Mô phỏng')+option('read-only','PLC chỉ đọc')) +
          field('Tốc độ mô phỏng (đơn vị bản đồ/giây)','speed','type="number" min="20" max="250" required') + submit('Lưu cài đặt')) +
        note('Chế độ mô phỏng xử lý hàng đợi và hiển thị chuyển động. Chế độ PLC chỉ đọc lấy dữ liệu pin, RFID và trạng thái xe.') + '</div>')) +
        panel('Dịch vụ','layers',body('<div class="inline-checks"><span>AGV FMS V0.4.2</span><span>PostgreSQL</span><span>WebSocket</span></div>'));
      onEnter = () => {
        const target = $('settings-form');
        target.elements.name.value = ctx.factories().find(item => item.code === ctx.factory)?.name ?? ctx.factory;
        target.elements.mode.value = ctx.state.mode;
        target.elements.speed.value = ctx.state.speed;
        ctx.form('settings-form',async data => {
          await ctx.api('/settings','PUT',{...data,speed:Number(data.speed)});
          ctx.notify('Đã lưu cài đặt nhà máy.');
          await ctx.reloadIdentity();
          await ctx.refresh();
        });
      };
      break;
  }

  content.innerHTML = heading + html;
  onEnter?.();
  const update = state => {
    ctx.state = state;
    if ($('page-mode')) $('page-mode').innerHTML = icon('layers') + e(modeLabel(state.mode));
    if (map && state.layout) {
      map.updateLayout(state.layout,state.revision);
      map.updateReserved(state.traffic.reserved,state.vehicles);
      map.updateFleet(state.vehicles);
    }
    onUpdate?.(state);
  };
  return {update, isDirty:() => map?.isDirty(), dispose:() => map?.dispose()};
}
