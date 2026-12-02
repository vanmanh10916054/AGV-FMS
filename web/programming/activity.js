import {escape as e,option,panel,table,badge,shortDate} from '../ui.js';

export function mountActivity(host,ctx,kind) {
  const canEdit=ctx.can('engineer'),q=selector=>host.querySelector(selector);
  let dead=false,sequence=0;
  if(kind==='kpi') {
    host.innerHTML=panel('Chỉ số giám sát theo nhà máy','dashboard','<div class="panel-body" id="activity-kpi"></div>');
    const load=()=>ctx.run(async()=>{
      const data=await ctx.api('/activity/kpi');
      if(dead) return;
      const metrics=[['Nguồn',data.mode==='simulation'?'Simulation':'PLC chỉ đọc'],
        ['AGV online',data.online+' / '+data.total],['Tag GOOD',data.tags?data.good+' / '+data.tags:'—'],
        ['Cảnh báo đang mở',data.alarms],['Cảnh báo 24 giờ',data.alarms24h],
        ['Mất phản hồi 24 giờ',data.outages24h],['Bảo trì đến hạn',data.due]];
      q('#activity-kpi').innerHTML='<dl class="plc-kv">'+metrics.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+e(value)+'</dd></div>').join('')+'</dl>';
    });
    void load();
    const timer=setInterval(load,5000);
    return {dispose(){dead=true;clearInterval(timer);}};
  }
  host.innerHTML=(canEdit?panel('Lập lịch bảo trì','plus','<div class="panel-body"><form id="maintenance-form" class="form-grid">'+
    '<label>AGV<select name="vehicle"></select></label><label>Tiêu đề<input name="title" required maxlength="100"></label>'+
    '<label>Ngày hẹn<input name="dueDate" type="date" required></label><label>Ghi chú<input name="notes" maxlength="500"></label>'+
    '<button class="primary" type="submit">Lưu lịch</button></form></div>'):'')+
    panel('Lịch bảo trì','settings','<div id="maintenance-rows"></div>');
  function updateVehicles(state) {
    const select=q('[name=vehicle]');
    if(!select) return;
    const opts=option('','Cấp nhà máy')+state.vehicles.map(vehicle=>option(vehicle.id,vehicle.name)).join('');
    if(select.dataset.options!==opts) {
      const value=select.value;select.innerHTML=opts;select.value=value;select.dataset.options=opts;
    }
  }
  async function load() {
    const current=++sequence;
    const data=await ctx.api('/activity/maintenance');
    if(dead||current!==sequence) return;
    q('#maintenance-rows').innerHTML=table(['Ngày hẹn','AGV','Công việc','Ghi chú','Trạng thái','Hoàn tất',''],data.map(row=>[
      e(row.dueDate),e(row.vehicle??'Cấp nhà máy'),e(row.title),e(row.notes),
      badge(row.status==='completed'?'Đã hoàn tất':'Đã lên lịch',row.status==='completed'?'green':'amber'),
      row.completedAt?e(row.completedBy)+' · '+e(shortDate(row.completedAt)):'—',
      canEdit&&row.status==='planned'?'<button type="button" data-complete="'+e(row.id)+'">Hoàn tất</button>':''
    ]),'Chưa có lịch bảo trì.');
  }
  ctx.form('maintenance-form',async(data,form)=>{
    await ctx.api('/activity/maintenance','POST',data);form.reset();await load();ctx.notify('Đã lập lịch bảo trì.');
  });
  q('#maintenance-rows').onclick=event=>void ctx.run(async()=>{
    const id=event.target.closest('[data-complete]')?.dataset.complete;
    if(!id||!confirm('Xác nhận hoàn tất công việc bảo trì?')) return;
    await ctx.api('/activity/maintenance/'+id+'/complete','POST');await load();
  });
  updateVehicles(ctx.state);void ctx.run(load);
  return {update:updateVehicles,dispose(){dead=true;}};
}
