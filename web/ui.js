import {statusColor} from './status-model.js';

export const $ = id => document.getElementById(id);
export const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[char]);
const paths = {
  agv:'M5 8h14l2 4v5H3v-5l2-4Zm3 0V5h8v3M6 17v2m12-2v2M7 13h2m6 0h2',
  dashboard:'M3 3h8v8H3zM15 3h6v5h-6zM3 15h8v6H3zM15 12h6v9h-6z',
  map:'m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zm6-3v15m6-12v15',
  edit:'m4 17-1 4 4-1L20 7l-3-3L4 17Zm11-11 3 3M3 12V3h9',
  tasks:'M9 4H5v17h14V4h-4M9 3h6v4H9zM8 11h8m-8 4h8m-8 3h5',
  traffic:'M3 7h17m-4-4 4 4-4 4m5 6H4m4-4-4 4 4 4',
  charge:'M3 7h16v10H3zM21 10v4m-9-5-3 4h4l-2 3',
  alert:'M12 3 2 20h20L12 3Zm0 6v5m0 3h.01',
  plc:'M6 6h12v12H6zM9 9h6v6H9zM9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4',
  factory:'M3 21V8l6 4V8l6 4V5h4l2 16H3Zm4-4h1m3 0h1m3 0h1',
  users:'M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2m18 0v-2a4 4 0 0 0-3-4M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Zm3-3a3.5 3.5 0 0 1 0 7',
  settings:'m10 3-.6 2.5-2 .8-2.2-1.3-2 2 1.3 2.2-.8 2L1 12l2.7 1 .8 2-1.3 2.2 2 2L7.4 18l2 .8.6 2.2h3l.7-2.2 2-.8 2.2 1.3 2-2-1.3-2.2.8-2 2.6-.9-2.6-1-.8-2 1.3-2.2-2-2-2.2 1.3-2-.8L13 3h-3Z M15 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z',
  sidebar:'M3 5h18v14H3zM9 5v14', logout:'M10 3H4v18h6m-1-9h12m-4-4 4 4-4 4',
  layers:'m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5m-18 4 9 5 9-5',
  arrow:'M4 12h15m-6-6 6 6-6 6', play:'m7 4 13 8-13 8V4Z', pause:'M8 5v14m8-14v14',
  offline:'m3 3 18 18M2 9a16 16 0 0 1 3-2m4-2a16 16 0 0 1 13 4M5 13a11 11 0 0 1 4-2m5 0 3 1M8 17a6 6 0 0 1 5-1m-1 4h.01',
  plus:'M12 5v14M5 12h14', minus:'M5 12h14', fit:'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
  undo:'M4 11h10a5 5 0 0 1 0 10m-5-15-5 5 5 5', redo:'M20 11H10a5 5 0 0 0 0 10m5-15 5 5-5 5',
  upload:'M12 16V3m-4 4 4-4 4 4M4 14v6h16v-6', refresh:'M20 7v5h-5m5 0a8 8 0 1 0-2 6',
  grid:'M3 3h18v18H3zM9 3v18m6-18v18M3 9h18M3 15h18'
};
export const iconPath=name=>Object.hasOwn(paths,name)?paths[name]:paths.agv;
export function icon(name,color) {
  return '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'+(color?' color="'+statusColor(color)+'"':'')+'><path d="' + iconPath(name) + '"></path></svg>';
}
export const statuses = {
  busy:['Đang chạy','green','play'], idle:['Đang chờ','blue','pause'], charging:['Đang sạc','amber','charge'],
  fault:['Có lỗi','red','alert'], offline:['Mất kết nối','gray','offline']
};
export const taskStatus = {
  queued:['Đang chờ','blue'], simulated_assigned:['Đang chạy','green'], simulated_done:['Hoàn tất','teal'], cancelled:['Đã hủy','gray']
};
export const roles = {viewer:'Xem', engineer:'Thiết kế', operator:'Vận hành', admin:'Quản trị', plc_config:'Cấu hình thiết bị',
  route_publish:'Thử truyền Mock',plc_write:'Chuẩn bị ghi PLC'};
export const pointTypes = {point:'Điểm thường', rfid:'RFID', wait:'Điểm chờ', charger:'Trạm sạc', machine:'Máy sản xuất'};
export const badge = (label,tone = 'gray') => '<span class="status tone-' + tone + '"><i class="dot"></i>' + escape(label) + '</span>';
export function vehicleStatus(vehicle) {
  if(!vehicle.online) return {name:'Mất kết nối',tone:'gray',icon:'offline',color:'#94a3b8'};
  const state=vehicle.statusDefinition;
  if(state) return {name:state.name,color:statusColor(state.color),icon:state.icon};
  if(vehicle.source==='plc') return {name:vehicle.statusCode===undefined?'Chưa đọc trạng thái':
    'Trạng thái chưa định nghĩa ('+vehicle.statusCode+')',tone:'gray',icon:'alert',color:'#94a3b8'};
  const [name,tone,glyph]=statuses[vehicle.status]??['Chưa rõ','gray','alert'];
  return {name,tone,icon:glyph};
}
export const stateBadge=state=>'<span class="status tone-'+(state.tone??'gray')+'">'+
  icon(state.icon,state.color)+escape(state.name)+'</span>';
export const vehicleBadge=vehicle=>stateBadge(vehicleStatus(vehicle));
export const taskBadge = status => badge(...(taskStatus[status] ?? [status, 'gray']));
export const modeLabel = mode => mode === 'read-only' ? 'PLC chỉ đọc' : 'Mô phỏng';
export const shortDate = value => value ? new Intl.DateTimeFormat('vi-VN', {dateStyle:'short',timeStyle:'medium',timeZone:'Asia/Bangkok'}).format(new Date(value)) : '—';
export const option = (value,text = value) => '<option value="' + escape(value) + '">' + escape(text) + '</option>';
export const empty = text => '<p class="empty">' + escape(text) + '</p>';
export const panel = (title, symbol, html, aside = '', className = '') =>
  '<section class="panel ' + className + '"><div class="panel-head"><h2>' + icon(symbol) + escape(title) + '</h2>' + aside + '</div>' + html + '</section>';
export const link = (route, label) => '<a class="link-button" href="#' + route + '">' + escape(label) + icon('arrow') + '</a>';
export function table(headers, rows, message = 'Chưa có dữ liệu.') {
  if (!rows.length) return empty(message);
  const cells = (tag, row) => row.map(value => '<' + tag + (tag === 'th' ? ' scope="col"' : '') + '>' + value + '</' + tag + '>').join('');
  return '<div class="table-scroll"><table><thead><tr>' + cells('th',headers) + '</tr></thead><tbody>' +
    rows.map(row => '<tr>' + cells('td',row) + '</tr>').join('') + '</tbody></table></div>';
}
export const battery = value => Number.isFinite(value)
  ? '<span class="battery"><progress max="100" value="' + value + '" aria-label="Mức pin"></progress><span class="mono">' + Number(value.toFixed(1)) + '%</span></span>'
  : '—';
export const legend = '<div class="legend"><span><i class="dot tone-blue"></i>Điểm tuyến</span><span><i class="dot tone-teal"></i>RFID</span><span><i class="dot tone-amber"></i>Trạm sạc</span><span><i class="dot tone-green"></i>AGV đang chạy</span><span><i class="dot tone-gray"></i>AGV đang chờ</span></div>';
