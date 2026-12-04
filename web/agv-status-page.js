import {badge,empty,escape as e,option,panel,shortDate,stateBadge,table} from './ui.js';
import {statusGroups,statusIcons} from './status-model.js';

const opts=(items,selected)=>Object.entries(items).map(([key,name])=>
  '<option value="'+e(key)+'"'+(key===selected?' selected':'')+'>'+e(name)+'</option>').join('');
const sourceNames={global:'Toàn hệ thống',factory:'Nhà máy',vehicle:'AGV'};
const operationNames={save:'Lưu',restore:'Khôi phục mặc định',inherit:'Dùng cấu hình cấp trên'};
const rowMarkup=row=>'<tr><td><input aria-label="Mã" name="code" type="number" min="0" max="65535" step="1" required value="'+e(row.code)+'"></td>'+
  '<td><input aria-label="Tên" name="name" maxlength="100" required value="'+e(row.name)+'"></td>'+
  '<td><input aria-label="Màu" name="color" type="color" value="'+e(row.color)+'"></td>'+
  '<td><select aria-label="Biểu tượng" name="icon">'+opts(statusIcons,row.icon)+'</select></td>'+
  '<td><select aria-label="Nhóm Dashboard" name="group">'+opts(statusGroups,row.group)+'</select></td>'+
  '<td><input aria-label="Đang bật" name="enabled" type="checkbox"'+(row.enabled?' checked':'')+'></td>'+
  '<td><button type="button" data-delete-status>Xóa</button></td></tr>';

export function mountAgvStatus(host,ctx) {
  const canEdit=ctx.can('admin');
  host.innerHTML=(canEdit?panel('Cài đặt trạng thái AGV','settings','<div class="panel-body stack">'+
    '<div class="form-grid"><label>Phạm vi<select id="agv-status-scope">'+
    (ctx.user.systemAdmin?option('global','Toàn hệ thống'):'')+option('factory','Nhà máy '+ctx.factory)+
    option('vehicle','AGV')+'</select></label><label id="agv-status-target-label">AGV<select id="agv-status-target"></select></label></div>'+
    '<p id="agv-status-source" aria-live="polite"></p>'+
    '<form id="agv-status-form" class="stack"><div class="table-scroll"><table><thead><tr>'+
    ['Mã','Tên','Màu','Biểu tượng','Nhóm Dashboard','Bật','Thao tác'].map(name=>'<th scope="col">'+name+'</th>').join('')+
    '</tr></thead><tbody></tbody></table></div><div class="inline-checks">'+
    '<button type="button" id="agv-status-add">Thêm trạng thái</button><button type="submit" class="primary">Lưu cấu hình</button>'+
    '<button type="button" id="agv-status-restore">Khôi phục mặc định</button>'+
    '<button type="button" id="agv-status-inherit">Dùng cấu hình cấp trên</button></div>'+
    '<label id="agv-status-all-label"><input id="agv-status-all" type="checkbox"> Áp dụng cho tất cả AGV và bỏ cấu hình riêng</label>'+
    '</form></div>'):'')+
    panel('Lịch sử trạng thái từ PLC','tasks','<div class="panel-body stack"><button type="button" id="agv-status-refresh">Làm mới lịch sử</button>'+
    '<div id="agv-status-history"></div></div>')+
    (canEdit?panel('Nhật ký cấu hình','tasks','<div id="agv-status-audit"></div>'):'');
  const q=selector=>host.querySelector(selector);
  const scope=q('#agv-status-scope'),target=q('#agv-status-target'),form=q('#agv-status-form');
  let dead=false,sequence=0,saved;
  const scopePath=()=>scope.value==='vehicle'?'/agv-status/vehicle/'+encodeURIComponent(target.value):'/agv-status';
  const request=(path,method,body)=>scope.value==='global'?ctx.global(path,method,body):ctx.api(path,method,body);

  async function history() {
    const rows=await ctx.api('/agv-status/history');
    if(dead) return;
    q('#agv-status-history').innerHTML=table(['Thời gian','AGV','Mã','Trạng thái'],rows.map(row=>[
      e(shortDate(row.observedAt)),e(row.vehicle),e(row.code),row.definition?stateBadge(row.definition):badge('Trạng thái chưa định nghĩa')
    ]),'Chưa ghi nhận thay đổi trạng thái.');
  }
  q('#agv-status-refresh').onclick=()=>ctx.run(history);
  void ctx.run(history);
  if(!canEdit) return {dispose(){dead=true;}};

  function show(catalog) {
    saved=catalog;
    const inherited=catalog.scope!==catalog.source;
    q('#agv-status-source').innerHTML=badge((inherited?'Kế thừa · ':'Đang áp dụng · ')+sourceNames[catalog.source],'teal');
    form.querySelector('tbody').innerHTML=catalog.states.map(rowMarkup).join('');
    q('#agv-status-inherit').disabled=inherited||catalog.scope==='global';
    q('#agv-status-all').checked=false;
    form.hidden=false;
  }
  async function catalog() {
    const mine=++sequence;
    q('#agv-status-target-label').hidden=scope.value!=='vehicle';
    q('#agv-status-all-label').hidden=scope.value!=='global';
    form.hidden=true;saved=null;
    const audit=request('/agv-status/audit');
    const current=scope.value==='vehicle'&&!target.value?null:request(scopePath());
    const [catalog,logs]=await Promise.all([current,audit]);
    if(dead||mine!==sequence) return;
    if(catalog) show(catalog);
    else q('#agv-status-source').innerHTML=empty('Chọn một AGV trong nhà máy.');
    q('#agv-status-audit').innerHTML=table(['Thời gian','Phạm vi','Người chỉnh sửa','Thao tác'],logs.map(row=>[
      e(shortDate(row.at)),e([sourceNames[row.scope],row.factory,row.vehicle].filter(Boolean).join(' · ')),
      e(row.actor),e(operationNames[row.operation]??row.operation)
    ]),'Chưa chỉnh sửa cấu hình.');
  }
  async function save(operation) {
    if(!saved) return;
    if(operation==='save'&&!form.reportValidity()) return;
    const all=scope.value==='global'&&q('#agv-status-all').checked;
    if(all&&!confirm('Áp dụng cấu hình chung và gỡ mọi cấu hình riêng của nhà máy và AGV?')) return;
    if(operation==='restore'&&!confirm('Khôi phục bảng trạng thái mặc định cho phạm vi đang chọn?')) return;
    const states=[...form.querySelectorAll('tbody tr')].map(row=>{
      const value=name=>row.querySelector('[name='+name+']').value;
      return {code:Number(value('code')),name:value('name'),color:value('color'),icon:value('icon'),
        group:value('group'),enabled:row.querySelector('[name=enabled]').checked};
    });
    const mine=sequence;
    await request(scopePath(),'PUT',{operation,all,states,revision:saved.revision});
    if(dead||mine!==sequence) return;
    ctx.notify('Đã cập nhật trạng thái AGV.');
    await catalog();
  }
  scope.onchange=target.onchange=()=>ctx.run(catalog);
  q('#agv-status-add').onclick=()=>{
    const tbody=form.querySelector('tbody');
    tbody.insertAdjacentHTML('beforeend',rowMarkup({color:'#94a3b8',icon:'agv',group:'other',enabled:true}));
    tbody.lastElementChild.querySelector('[name=code]').focus();
  };
  form.onclick=event=>event.target.closest('[data-delete-status]')?.closest('tr').remove();
  ctx.form('agv-status-form',()=>save('save'));
  q('#agv-status-restore').onclick=()=>ctx.run(()=>save('restore'));
  q('#agv-status-inherit').onclick=()=>ctx.run(()=>save('inherit'));
  target.innerHTML=option('','Chọn AGV')+ctx.state.vehicles.map(vehicle=>option(vehicle.id,vehicle.name??vehicle.id)).join('');
  target.value=ctx.vehiclePreference()??'';
  void ctx.run(catalog);
  return {dispose(){dead=true;}};
}
