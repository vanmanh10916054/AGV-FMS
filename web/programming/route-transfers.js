import {badge,escape as e,panel,shortDate,table} from '../ui.js';

const phases={
  offline:'Chưa kết nối PLC','read-only':'Chỉ đọc',waiting:'Chờ yêu cầu tuyến',received:'Đã nhận yêu cầu tuyến',
  missing:'Không tìm thấy Route',invalid:'Tuyến chưa hợp lệ',unconfirmed:'Chưa xác nhận cấu hình ghi',
  'waiting-request':'Chờ tín hiệu Request',preparing:'Kiểm tra điều kiện nhận tuyến','writing-rfid':'Đang ghi RFID',
  'writing-action':'Đang ghi Action',verifying:'Đang đọc lại',matched:'Dữ liệu đã khớp',success:'Truyền thành công',failed:'Truyền thất bại'
};
const tones={success:'green',failed:'red',preparing:'blue',verifying:'blue','writing-rfid':'blue','writing-action':'blue'};
const value=data=>e(data??'—');
const endCode=code=>Number.isInteger(code)?'0x'+code.toString(16).toUpperCase().padStart(4,'0'):'—';
function transferCells(row) {
  return [value(row.route??(row.d20>=1&&row.d20<=60?'Route '+String(row.d20).padStart(2,'0'):null)),
    value(row.version??(row.draftRevision==null?null:'Nháp '+row.draftRevision)),value(row.steps),badge(row.phase==='success'&&row.skippedPayload?'Dữ liệu đã khớp':phases[row.phase]??'Chưa nhận mẫu D20',tones[row.phase]??'gray'),
    value(row.transport==='isolated-bench'?'PLC bàn thử':row.transport==='handshake'?'Handshake':null),value(row.writtenWords),
    value(row.durationMs==null?null:row.durationMs+' ms'),endCode(row.endCode),
    value(row.readback==='matched'||['matched','success'].includes(row.phase)?'Khớp':row.readback==='mismatch'?'Không khớp':null),value(row.error)];
}

export function mountRouteTransfers(host,ctx) {
  host.innerHTML=panel('Trạng thái tự động cấp tuyến','plc','<div id="route-transfer-live"></div>')+
    panel('Lịch sử truyền tuyến','tasks','<div class="panel-body stack"><button type="button" id="route-transfer-refresh">Làm mới</button>'+
      '<div id="route-transfer-history"></div></div>');
  const q=selector=>host.querySelector(selector);
  const fields=['Tuyến yêu cầu','Phiên bản','RFID','Trạng thái','Chế độ truyền','Word đã ghi','Thời gian','End Code','Đọc lại','Lỗi gần nhất'];
  let dead=false,signature,lastFinished='';
  const history=()=>ctx.run(async()=>{
    const rows=await ctx.api('/plc/route-transfers');
    if(dead) return;
    q('#route-transfer-history').innerHTML=table(['Thời điểm','AGV','D20',...fields],
      rows.map(row=>[value(shortDate(row.occurredAt)),value(row.vehicle),value(row.details.d20),...transferCells(row.details)]),
      'Chưa ghi nhận lượt truyền.');
  });
  function update(state) {
    const rows=state.vehicles.filter(vehicle=>vehicle.source==='plc').map(vehicle=>{
      const row=vehicle.routeTransfer??{};
      const cells=transferCells(row);
      return {cells:[value(vehicle.id),value(row.host),value(row.selector),...cells,
        row.online===false?badge('Offline','gray'):row.online===true?badge('Online','green'):'—'],finished:row.finishedAt};
    });
    const html=table(['AGV','IP PLC','D20',...fields,'Kết nối'],rows.map(row=>row.cells),'Chưa cấu hình AGV dùng PLC.');
    if(html!==signature) {signature=html;q('#route-transfer-live').innerHTML=html;}
    const finished=rows.map(row=>row.finished).join('|');
    if(finished!==lastFinished) {lastFinished=finished;void history();}
  }
  q('#route-transfer-refresh').onclick=history;
  update(ctx.state);void history();
  return {update,dispose(){dead=true;}};
}
