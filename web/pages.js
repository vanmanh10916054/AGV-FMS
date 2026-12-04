import {
  $, badge, battery, empty, escape as e, icon, link, option, panel, roles,
  shortDate, statuses, table, iconPath, vehicleBadge, vehicleStatus
} from './ui.js';
import {mountRouteTransfers} from './programming/route-transfers.js';
import {mountAgvStatus} from './agv-status-page.js';
import {mountPlcSettings,mountAgvDetail,mountPlcJournal,positionLabel} from './plc-pages.js';
import {mountRfidPage} from './programming/rfid.js';
import {mountRoutePage} from './programming/routes.js';
import {mountActivity} from './programming/activity.js';
import {mountPlcMemory,mountPlcSync} from './programming/plc-sync.js';
import {mountCad} from './cad/editor.js';
import {installCommands} from './cad/commands.js';
import {installFiles} from './cad/files.js';
import {installGraph} from './cad/graph-editor.js';
import {installVersions} from './cad/versions.js';
import {installRfidPlacement} from './cad/rfid-placement.js';
import {mountDrawingArchive} from './cad/drawing-page.js';
import {mountProgrammingMap} from './programming/map.js';
import {invertY} from './cad/model.js';
import {edgeId} from './cad/navigation.js';
import {pointOnSegment} from './geometry.js';

export const groups = [
  ['Tổng quan',[
    ['overview','Tổng quan nhà máy','dashboard','Theo dõi đội xe và hoạt động tại nhà máy hiện tại.'],
    ['fleet','Giám sát Realtime','agv','Theo dõi vị trí, mức pin và kết nối từng xe.'],
    ['map','Bản đồ Realtime','map','Theo dõi vị trí RFID đã xác nhận và tuyến của AGV.'],
    ['agv-detail','Chi tiết AGV','agv','Vị trí, trạng thái và chất lượng từng tag.'],
  ]],
  ['Thiết kế và lập trình',[
    ['layout','Layout Designer','edit','Vẽ mặt bằng vật lý, đường AGV và điểm dừng.'],
    ['rfids','Quản lý RFID','map','Quản lý UID UINT32 và vị trí trên mặt bằng.'],
    ['programming','Lập trình tuyến đường','traffic','Thiết kế thứ tự RFID, Action và đối chiếu bộ nhớ PLC.']
  ]],
  ['PLC',[
    ['plc','Kết nối PLC','plc','Cấu hình kết nối Mitsubishi FX5U theo từng AGV.'],
    ['route-transfers','Cấp tuyến tự động','traffic','Theo dõi yêu cầu D20 và kết quả truyền tuyến từ backend.'],
    ['plc-sync','PLC Read/Write','plc','Xem trước và đọc đối chiếu dữ liệu tuyến.'],
    ['sync-history','Lịch sử đồng bộ','tasks','Kết quả đọc đối chiếu và thử Mock theo nhà máy.'],
    ['tags','Quản lý tag PLC','layers','Ánh xạ thanh ghi, chu kỳ đọc và mẫu tag theo nhà máy.'],
    ['diagnostics','Chẩn đoán truyền thông','traffic','Theo dõi kết nối TCP, độ trễ, timeout và end code.'],
    ['plc-monitor','PLC Monitor','plc','Đọc và ghi bộ nhớ theo AGV.']
  ]],
  ['Quản lý',[
    ['faults','Nhật ký lỗi','alert','Theo dõi cảnh báo PLC và xác nhận.'],
    ['history','Xu hướng lịch sử','dashboard','Xem dữ liệu telemetry theo thời gian.'],
    ['kpi','Báo cáo KPI','dashboard','Theo dõi kết nối và chất lượng tag.'],
    ['maintenance','Bảo trì','settings','Lập lịch và ghi nhận bảo trì theo nhà máy.'],
    ['vehicles','Quản lý AGV','agv','Thêm AGV và quản lý thiết bị theo nhà máy.'],
    ['factories','Quản lý nhà máy','factory','Xem các nhà máy bạn có quyền truy cập.'],
    ['accounts','Quản lý tài khoản','users','Cấp và thu hồi quyền tại từng nhà máy.'],
    ['agv-status','Cài đặt trạng thái AGV','settings','Bảng mã PLC và lịch sử trạng thái theo AGV.'],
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
const mark = vehicleBadge;
function roleChecks(names, selected = [], disabled = false, allowAdmin = true) {
  return '<span class="inline-checks">' + Object.entries(roles).filter(([key]) => allowAdmin || key !== 'admin').map(([key,label]) =>
    '<label><input type="checkbox" name="' + e(names) + '" value="' + key + '"' + (selected.includes(key) ? ' checked' : '') +
    (disabled ? ' disabled' : '') + '>' + label + '</label>').join('') + '</span>';
}

export function renderPage(id,ctx) {
  const [title,symbol,description] = pages.get(id);
  const content = $('content');
  const heading = '<div class="page-heading"><div><h1>' + title + '</h1><p>' + description + '</p></div></div>';
  let html, map, onUpdate, onEnter;
  const noAccess = note('Cần quyền quản trị tại nhà máy đang chọn.');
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
    installRfidPlacement(cad,commands);
    const target=document.createElement('section');
    target.className='panel drawing-manager';
    content.append(target);
    const drawings=mountDrawingArchive(target,ctx);
    return {update:cad.update,isDirty:cad.dirty,dispose(){drawings.dispose();cad.dispose();}};
  }
  if(id==='rfids') {
    content.innerHTML=slot('program-page');
    return mountRfidPage($('program-page'),ctx,heading);
  }
  if(id==='programming') {
    content.innerHTML=slot('program-page');
    return mountRoutePage($('program-page'),ctx);
  }
  if(id==='route-transfers') {
    content.innerHTML=heading+slot('route-transfer-page');
    return mountRouteTransfers($('route-transfer-page'),ctx);
  }
  if(id==='agv-status') {
    content.innerHTML=heading+slot('agv-status-page');
    return mountAgvStatus($('agv-status-page'),ctx);
  }
  if(id==='plc-monitor') {
    content.innerHTML=heading+slot('sync-page');
    return mountPlcMemory($('sync-page'),ctx);
  }
  if(id==='plc-sync'||id==='sync-history') {
    content.innerHTML=heading+slot('sync-page');
    return mountPlcSync($('sync-page'),ctx,id==='sync-history');
  }
  if(id==='kpi'||id==='maintenance') {
    content.innerHTML=heading+slot('program-page');
    return mountActivity($('program-page'),ctx,id);
  }
  if (id==='plc'||id==='tags'||id==='vehicles') {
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

  function mountLiveMap() {
        const scene=mountProgrammingMap($('map-host'),ctx.state.layout,{onVehicle:ctx.openVehicle});
        let layoutRevision=ctx.state.revision,rfidRevision=ctx.state.rfidRevision,cards=[],dead=false;
        const loadCards=()=>ctx.run(async()=>{
          const loaded=await ctx.api('/rfids');if(!dead) {cards=loaded;scene.cards(cards);}
        });
        void loadCards();
        map={
          updateLayout(layout,revision,cardRevision){
            const layoutChanged=layoutRevision!==revision;
            if(layoutChanged) {layoutRevision=revision;scene.updateModel(layout);}
            if(layoutChanged||rfidRevision!==cardRevision) {rfidRevision=cardRevision;void loadCards();}
          },
          updateFleet(vehicles){
            const byUid=new Map(cards.filter(card=>card.active).map(card=>[card.uid,card]));
            const live=[],highlightedPaths=[],highlights=[],activeEdges=new Set();
            for(const vehicle of vehicles) {
              const {source,currentRfid,positionQuality,activeRoute,selectedRoute}=vehicle;
              const point=source==='plc'?byUid.get(vehicle.mappedRfid?.uid??vehicle.lastRfid?.uid)??ctx.state.layout.nodes.find(node=>node.id===vehicle.node):
                vehicle.position??ctx.state.layout.nodes.find(node=>node.id===vehicle.node);
              const status=vehicleStatus(vehicle);
              if(point) live.push({...invertY(point),id:vehicle.id,statusColor:status.color,statusPath:source==='plc'?iconPath(status.icon):null,
                stale:source==='plc'&&(positionQuality!=='GOOD'||vehicle.positionUnknown),
                heading:source==='plc'&&positionQuality==='GOOD'&&!vehicle.positionUnknown?vehicle.heading:undefined,
                label:vehicle.name+(source==='plc'?' · '+status.name:'')+(vehicle.battery===undefined?'':' · '+vehicle.battery+'%')+
                  (activeRoute?' · '+activeRoute.name:selectedRoute?' · Route '+selectedRoute:'')});
              if(positionQuality==='GOOD'&&byUid.has(currentRfid)) highlights.push(currentRfid);
              if(activeRoute?.geometryPaths?.length) highlightedPaths.push(...activeRoute.geometryPaths);
              else if(activeRoute?.edgeIds?.length) activeRoute.edgeIds.forEach(id=>activeEdges.add(id));
            }
            const {nodes,edges}=ctx.state.layout;
            const nodeMap=new Map(nodes.map(node=>[node.id,node])),verified=[...highlightedPaths];
            for(const [index,edge] of edges.entries()) {
              if(!activeEdges.has(edgeId(edge,index))) continue;
              const a=nodeMap.get(edge.from),b=nodeMap.get(edge.to);
              if(!a||!b) continue;
              const count=edge.control||edge.arc?24:edge.via?.length?Math.min(40,edge.via.length+2):1;
              verified.push(Array.from({length:count+1},(_,i)=>invertY(pointOnSegment({...edge,a,b},i/count))));
            }
            scene.live(live,[],highlights,verified);
          },
          isDirty:()=>false,dispose(){dead=true;scene.dispose();}
        };

  }

  switch (id) {
    case 'overview':
      html = '<div class="metrics" id="metrics"></div><div class="dashboard-grid">' +
        panel('Sơ đồ nhà máy','map',slot('map-host'),link('map','Mở bản đồ')) +
        panel('Trạng thái đội xe','agv',slot('fleet-preview'),link('fleet','Xem tất cả'))+'</div>';
      onEnter = mountLiveMap;
      onUpdate = state => {
        const counts = {...Object.fromEntries(Object.keys(statuses).map(key => [key,0])),other:0};
        for (const vehicle of state.vehicles) {
          if(!vehicle.online) counts.offline++;
          else if(Object.hasOwn(counts,vehicle.status)) counts[vehicle.status]++;
          else counts.other++;
        }
        const cards = [['Tổng số xe','teal','agv',state.vehicles.length],...Object.entries(statuses).map(([key,values]) => [...values,counts[key]]),
          ...(counts.other?[['Khác / chưa định nghĩa','gray','alert',counts.other]]:[])];
        $('metrics').innerHTML = cards.map(([label,tone,glyph,count]) => '<article class="metric"><span>' + label +
          '</span><strong>' + String(count).padStart(2,'0') + '</strong><span class="metric-icon tone-'+tone+'">'+icon(glyph)+'</span></article>').join('');
        $('fleet-preview').innerHTML = state.vehicles.length ? '<div class="fleet-stack">' + state.vehicles.slice(0,6).map(vehicle =>
          '<div class="fleet-row"><span class="unit">'+icon('agv')+'</span><div><strong title="'+e(vehicle.id)+'">'+e(vehicle.id)+
          '</strong><small>'+e(positionLabel(vehicle))+' · '+(vehicle.battery ?? '—')+
          (vehicle.battery === undefined ? '' : '%')+'</small></div>'+mark(vehicle)+'</div>').join('')+'</div>' : empty('Nhà máy chưa có AGV.');
      };
      break;
    case 'fleet':
      html = panel('Danh sách AGV','agv',slot('fleet-table'),ctx.can('admin') ? link('vehicles','Thêm AGV') : '');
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
      html = '<div class="map-workspace">'+heading+panel('Sơ đồ tuyến và vị trí AGV','map',slot('map-host'),'','map-panel')+'</div>'+
        panel('Vị trí từng AGV','agv',slot('map-positions'));
      onEnter = mountLiveMap;
      onUpdate=state=>{
        const html=table(['AGV','Vị trí','RFID hiện tại','RFID tiếp theo','Tuyến','Pin','Trạng thái','Mã lỗi','Kết nối'],state.vehicles.map(vehicle=>[
          mono(vehicle.id),e(positionLabel(vehicle)),mono(vehicle.currentRfid),mono(vehicle.activeRoute?.nextRfid??vehicle.targetRfid??vehicle.targetNode),
          e(vehicle.activeRoute?.name??(vehicle.selectedRoute?'Route '+vehicle.selectedRoute:'—')),battery(vehicle.battery),
          mark(vehicle),mono(vehicle.telemetry?.find(tag=>tag.signal==='errorCode'&&tag.quality==='GOOD')?.value),
          e({online:'Online',offline:'Offline',stale:'Stale',simulation:'Simulation'}[vehicle.connectionQuality]??'—')
        ]),'Chưa có AGV.');
        const target=$('map-positions');
        if(target.dataset.contentSeed!==html) {target.dataset.contentSeed=html;target.innerHTML=html;}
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
        $('factory-list').innerHTML = table(['Mã','Tên','Thao tác'],ctx.factories().map(factory => [
          mono(factory.code),e(factory.name),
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
          field('Tốc độ mô phỏng (đơn vị bản đồ/giây)','speed','type="number" min="20" max="250" required') + submit('Lưu cài đặt')) +
        note('Chế độ mô phỏng hoặc PLC thật được đặt tại Kết nối PLC cho từng AGV.') + '</div>')) +
        panel('Dịch vụ','layers',body('<div class="inline-checks"><span>AGV FMS V0.4.4</span><span>PostgreSQL</span><span>WebSocket</span></div>'));
      onEnter = () => {
        const target = $('settings-form');
        target.elements.name.value = ctx.factories().find(item => item.code === ctx.factory)?.name ?? ctx.factory;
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

  content.innerHTML = (id==='map'?'':heading) + html;
  onEnter?.();
  const update = state => {
    ctx.state = state;
    if (map && state.layout) {
      map.updateLayout(state.layout,state.revision,state.rfidRevision);
      map.updateFleet(state.vehicles);
    }
    onUpdate?.(state);
  };
  return {update, isDirty:() => map?.isDirty(), dispose:() => map?.dispose()};
}
