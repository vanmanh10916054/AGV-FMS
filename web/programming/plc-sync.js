import {escape as e,option,panel,shortDate,table} from '../ui.js';

const value=item=>e(item??'—');
const eventLabel={PLC_READBACK:'Đọc đối chiếu',PLC_READ_FAILED:'Đọc thất bại',PLC_WRITE_BLOCKED:'Ghi bị khóa',MOCK_TRANSFER:'Thử Mock'};

export function mountPlcSync(host,ctx,history=false) {
  let disposed=false,loaded=false;
  const q=selector=>host.querySelector(selector);
  if(history) {
    host.innerHTML=panel('Nhật ký đồng bộ PLC','tasks','<div class="panel-body"><button type="button" data-sync-refresh>Làm mới</button>'+
      '<div data-sync-result></div></div>');
    const load=()=>ctx.run(async()=>{
      const rows=await ctx.api('/programming/sync-history');
      if(disposed) return;
      q('[data-sync-result]').innerHTML=table(['Thời gian','Tuyến','Người thực hiện','Sự kiện','Kết quả'],rows.map(row=>[
        value(shortDate(row.createdAt)),value(row.routeId),value(row.actor),value(eventLabel[row.event]??row.event),value(JSON.stringify(row.details))
      ]),'Chưa có sự kiện đồng bộ.');
    });
    q('[data-sync-refresh]').onclick=load;
    if(ctx.can('engineer')) void load();
    else q('[data-sync-result]').textContent='Cần quyền thiết kế tại nhà máy.';
    q('[data-sync-refresh]').disabled=!ctx.can('engineer');
    return {dispose(){disposed=true;}};
  }
  host.innerHTML=panel('PLC Read/Write','plc','<div class="panel-body">'+
    '<form id="sync-read" class="form-grid"><label>Tuyến<select name="route" required></select></label>'+
    '<label>AGV chỉ đọc<select name="vehicle"></select></label>'+
    '<button type="submit" disabled>Xem trước / đọc đối chiếu</button>'+
    '<button type="button" disabled title="Chưa xác nhận vùng staging và handshake">Ghi PLC · Đang khóa</button></form>'+
    '<p class="notice">Cần xác nhận vùng staging, điều kiện cho phép, tuyến đang chạy và handshake trước khi kích hoạt ghi.</p>'+
    '<p data-sync-time class="muted"></p><div data-sync-result></div></div>');
  const form=q('#sync-read'),vehicle=form.elements.vehicle;
  function refresh(state) {
    const next=option('','Chỉ xem dữ liệu Website')+state.vehicles.filter(row=>row.source==='plc').map(row=>option(row.id,row.name)).join('');
    if(vehicle.innerHTML===next) return;
    const current=vehicle.value;vehicle.innerHTML=next;vehicle.value=Array.from(vehicle.options).some(item=>item.value===current)?current:'';
  }
  refresh(ctx.state);
  void ctx.run(async()=>{
    const {routes}=await ctx.api('/programming');
    if(disposed) return;
    form.elements.route.innerHTML=routes.map(route=>option(route.id,route.name)).join('');
    loaded=Boolean(routes.length);
    form.querySelector('[type=submit]').disabled=!loaded;
  });
  ctx.form('sync-read',async data=>{
    if(!loaded) return;
    const result=await ctx.api('/programming/route/'+encodeURIComponent(data.route)+'/preview','POST',
      data.vehicle?{vehicle:data.vehicle}:{});
    if(disposed) return;
    q('[data-sync-time]').textContent=result.readbackAt?'Đọc PLC lúc '+shortDate(result.readbackAt):'Bản xem trước trên Website';
    q('[data-sync-result]').innerHTML=table(['Bước','RFID','Action','UID Website','UID PLC','Action Website','Action PLC','Đối chiếu'],
      result.rows.map(row=>[row.sequence,value(row.rfidAddress),value(row.actionAddress),value(row.serverRfid),value(row.plcRfid),
        value(row.serverAction),value(row.plcAction),value(({Unknown:'Chưa đối chiếu',Match:'Khớp',Mismatch:'Sai khác'})[row.status])]));
  });
  return {update:refresh,dispose(){disposed=true;}};
}
