import {escape as e,option,panel,shortDate,table} from '../ui.js';
import {dataTypes} from '../plc-model.js';

function setOptions(select,html) {
  if(select.dataset.options===html) return;
  const current=select.value;
  select.innerHTML=html;
  select.dataset.options=html;
  select.value=Array.from(select.options).some(item=>item.value===current)?current:'';
}
const resultNames={verified:'Đã ghi và xác minh bằng đọc lại',mismatch:'Dữ liệu đọc lại không khớp',
  unverified:'Có thể đã ghi một phần hoặc toàn bộ, chưa xác minh được',failed:'Thất bại trước khi gửi lệnh ghi',started:'Đang thực hiện hoặc chưa có kết quả'};
const writeResult=result=>(resultNames[result.status]??result.status)+
  (result.failure?' · '+result.failure.code+(result.failure.endCode?' · End Code 0x'+result.failure.endCode.toString(16):''):'')+
  (result.auditId?' · Nhật ký #'+result.auditId:'');
function memoryPanel(ctx) {
  return panel('PLC Monitor','plc','<div class="panel-body"><form id="plc-memory-form" class="form-grid">'+
    '<label>AGV<select name="vehicle" required></select></label><label>Địa chỉ bắt đầu<input name="address" required maxlength="9" placeholder="D20"></label>'+
    '<label>Số giá trị<input name="quantity" type="number" min="1" max="64" value="1" required></label>'+
    '<label>Kiểu<select name="type">'+['UINT16',...dataTypes.filter(type=>type!=='UINT16')].map(type=>option(type)).join('')+'</select></label>'+
    '<label>Word Order<select name="wordOrder"><option value="">Chọn cho kiểu 32 bit</option><option value="low-high">Low → High</option>'+
    '<option value="high-low">High → Low</option></select></label>'+
    '<label>Giá trị ghi, cách nhau bằng dấu phẩy<input name="value"></label>'+
    (ctx.can('plc_config')?'<button type="submit">Đọc một lần</button><button type="button" id="plc-read-start">Đọc liên tục</button><button type="button" id="plc-read-stop" disabled>Dừng đọc</button>':'')+
    (ctx.can('plc_write')?'<button type="button" id="plc-memory-write">Ghi và đọc lại</button>':'')+
    '</form><p class="muted" data-memory-result aria-live="polite"></p><div data-memory-values></div>'+
    (ctx.can('plc_write')?'<button type="button" id="plc-memory-history">Xem lịch sử ghi</button><div data-memory-history></div>':'')+
    '</div>');
}
function bindMemory(ctx,form,q,disposed) {
  const result=q('[data-memory-result]');
  const write=q('#plc-memory-write');
  const history=q('#plc-memory-history');
  const bodyFrom=data=>({address:data.address,type:data.type,wordOrder:data.wordOrder,quantity:Number(data.quantity)});
  const start=q('#plc-read-start'),stop=q('#plc-read-stop');
  let epoch=0,timer,reading=false;
  const cancel=()=>{epoch++;clearTimeout(timer);if(start) start.disabled=false;if(stop) stop.disabled=true;};
  const path=vehicle=>'/plc/memory/'+encodeURIComponent(vehicle);
  async function read(data,mine) {
    if(reading) return;
    reading=true;
    try {
      const reply=await ctx.api(path(data.vehicle)+'/read','POST',bodyFrom(data));
      if(disposed()||mine!==epoch) return;
      result.textContent=reply.status==='read'?'Đã đọc PLC · '+reply.responseMs+' ms':'Đọc PLC thất bại · '+(reply.failure?.code??reply.status);
      q('[data-memory-values]').innerHTML=reply.values?table(['Thiết bị','Decimal','HEX (word PLC)'],
        reply.values.map(entry=>[e(entry.address),e(entry.value??'—'),e(entry.hex)])):'';
    } finally {reading=false;}
  }
  ctx.form('plc-memory-form',async data=>{if(ctx.can('plc_config')) {cancel();await read(data,epoch);}});
  form.addEventListener('change',event=>{if(event.target.name!=='value') cancel();});
  if(start) start.onclick=()=>{
    if(!form.reportValidity()) return;
    cancel();start.disabled=true;stop.disabled=false;
    const mine=epoch,data=Object.fromEntries(new FormData(form));
    async function cycle() {
      if(disposed()||mine!==epoch) return;
      try {await read(data,mine);} catch(error) {
        if(mine===epoch&&!disposed()) result.textContent=error.message;
      }
      if(!disposed()&&mine===epoch) timer=setTimeout(cycle,1000);
    }
    void cycle();
  };
  if(stop) stop.onclick=cancel;
  if(write) write.onclick=()=>ctx.run(async()=>{
    if(!form.reportValidity()) return;
    const data=Object.fromEntries(new FormData(form));
    const list=data.value.split(',').map(item=>item.trim());
    const values=list.map(item=>Number(item));
    if(list.some(item=>!item)||values.some(value=>!Number.isFinite(value)||data.type==='BOOL'&&![0,1].includes(value))) {
      result.textContent='Nhập giá trị hợp lệ. BOOL nhận 0 hoặc 1.';
      return;
    }
    if(!window.confirm('Ghi '+data.value+' vào '+data.address+' trên '+data.vehicle+'?')) return;
    cancel();write.disabled=true;
    try {
      const reply=await ctx.api(path(data.vehicle)+'/write','POST',
        {...bodyFrom(data),values:data.type==='BOOL'?values.map(Boolean):values,confirm:true});
      if(!disposed()) {
        result.textContent=writeResult(reply);
        q('[data-memory-values]').innerHTML=table(['Thiết bị bắt đầu','Word yêu cầu','Word đọc lại','HEX đọc lại'],
          reply.entries.map(entry=>[e(entry.address),e(entry.requested?.join(' ')),e(entry.after?.join(' ')??'—'),
            e(entry.after?.map(word=>word.toString(16).toUpperCase().padStart(4,'0')).join(' ')??'—')]));
      }
    } finally {if(!disposed()) write.disabled=false;}
  });
  if(history) history.onclick=()=>ctx.run(async()=>{
    const rows=await ctx.api('/plc/memory-history');
    if(disposed()) return;
    q('[data-memory-history]').innerHTML=table(['Thời gian','AGV','Người ghi','Kết quả','Vùng nhớ'],rows.map(row=>[
      e(shortDate(row.createdAt)),e(row.vehicle),e(row.actor),e(writeResult(row.details)),
      e(row.details.entries.map(entry=>entry.address+' '+JSON.stringify(entry.before)+' → '+JSON.stringify(entry.requested)+
        ' → '+JSON.stringify(entry.after??null)).join(' · '))
    ]),'Chưa có lượt ghi.');
  });
  return cancel;
}

export function mountPlcMemory(host,ctx) {
  if(!ctx.can('plc_config')&&!ctx.can('plc_write')) {
    host.textContent='Cần quyền cấu hình thiết bị hoặc quyền ghi PLC.';
    return {};
  }
  host.innerHTML=memoryPanel(ctx);
  const q=selector=>host.querySelector(selector),form=q('#plc-memory-form');
  let disposed=false;
  const cancel=bindMemory(ctx,form,q,()=>disposed);
  function update(state) {
    setOptions(form.elements.vehicle,option('','Chọn AGV')+state.vehicles.filter(row=>row.source==='plc')
      .map(row=>option(row.id,row.name)).join(''));
  }
  update(ctx.state);
  return {update,dispose(){disposed=true;cancel();}};
}

const value=item=>e(item??'—');
const eventLabel={PLC_READBACK:'Đọc đối chiếu',PLC_READ_FAILED:'Đọc thất bại',PLC_WRITE_BLOCKED:'Ghi bị khóa',PLC_DEV_WRITE:'Ghi tuyến',PLC_WRITE:'Ghi tuyến',PLC_IMPORT:'Tải dữ liệu PLC vào nháp',MOCK_TRANSFER:'Thử Mock'};

export function mountPlcSync(host,ctx,history=false) {
  let disposed=false,loaded=false,writing=false,preview,observed;
  const canWrite=ctx.can('plc_write');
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
    '<label>AGV<select name="vehicle"></select></label>'+
    '<button type="submit" disabled>Xem trước / đọc đối chiếu</button>'+
    '<button type="button" id="plc-route-write" disabled>Ghi tuyến và đọc lại</button>'+
    (ctx.can('engineer')?'<label>Số bước cần tải<input type="number" name="count" value="1" min="1" max="24"></label>'+
      '<button type="button" id="plc-route-import" disabled>Tải từ PLC vào bản nháp</button>':'')+'</form>'+
    '<p class="notice">Ghi tuyến yêu cầu vùng nhớ đã xác nhận trong Kết nối PLC. D20 được ghi riêng trong PLC Monitor.</p>'+
    '<p data-sync-time class="muted" aria-live="polite"></p><div data-sync-result></div></div>');
  const form=q('#sync-read'),vehicle=form.elements.vehicle,write=q('#plc-route-write');
  const importButton=q('#plc-route-import');
  let currentVehicles=ctx.state.vehicles;
  const setWrite=()=>{write.disabled=writing||!canWrite||!preview||preview.route!==form.elements.route.value||
    !currentVehicles.some(row=>row.id===vehicle.value&&row.plcMode==='read-write');};
  function setImport() {if(importButton) importButton.disabled=!observed||observed.vehicle!==vehicle.value||observed.route!==form.elements.route.value;}
  form.elements.route.onchange=()=>{preview=null;observed=null;setWrite();setImport();};
  vehicle.onchange=()=>{setWrite();setImport();};
  if(importButton) importButton.onclick=()=>ctx.run(async()=>{
    const count=Number(form.elements.count.value);
    if(!observed||!form.elements.count.reportValidity()||!confirm('Tải '+count+' bước từ '+observed.vehicle+' vào bản nháp tuyến?')) return;
    const {route,...payload}=observed;
    importButton.disabled=true;
    await ctx.api('/programming/route/'+encodeURIComponent(route)+'/import-plc','POST',{...payload,count,confirm:true});
    if(disposed) return;
    preview=null;observed=null;setWrite();setImport();
    q('[data-sync-time]').textContent='Đã lưu dữ liệu đọc từ PLC vào bản nháp.';
  });
  write.onclick=()=>ctx.run(async()=>{
    if(write.disabled) return;
    const target=vehicle.value,plan=preview;
    if(!window.confirm('Ghi tuyến phiên bản '+plan.revision+' lên '+target+' tại '+plan.ranges.join(', ')+'?')) return;
    writing=true;setWrite();
    try {
      const result=await ctx.api('/programming/route/'+encodeURIComponent(plan.route)+'/write','POST',
        {vehicle:target,revision:plan.revision,previewKey:plan.key,confirm:true});
      if(!disposed) q('[data-sync-time]').textContent=writeResult(result);
    } finally {writing=false;if(!disposed) setWrite();}
  });
  function refresh(state) {
    currentVehicles=state.vehicles;
    const next=option('','Chỉ xem dữ liệu Website')+state.vehicles.filter(row=>row.source==='plc').map(row=>option(row.id,row.name)).join('');
    setOptions(vehicle,next);
    setWrite();setImport();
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
    const plan=result.writePlan;
    observed=result.readKey?{readKey:result.readKey,revision:result.revision,route:data.route,vehicle:data.vehicle}:null;
    setImport();
    preview=plan?.key?{...plan,route:data.route}:null;
    setWrite();
    q('[data-sync-time]').textContent=(result.readbackAt?'Đọc PLC lúc '+shortDate(result.readbackAt)+' · D20 = '+result.d20:'Bản xem trước trên Website')+
      (plan?.error?' · '+plan.error:plan?.ranges?' · Địa chỉ ghi '+plan.ranges.join(', '):'');
    q('[data-sync-result]').innerHTML=table(['Bước','RFID','Action','UID Website','UID PLC','Action Website','Action PLC','Đối chiếu'],
      result.rows.map(row=>[row.sequence,value(row.rfidAddress),value(row.actionAddress),value(row.serverRfid),value(row.plcRfid),
        value(row.serverAction),value(row.plcAction),value(({Unknown:'Chưa đối chiếu',Match:'Khớp',Mismatch:'Sai khác'})[row.status])]));
  });
  return {update:refresh,dispose(){disposed=true;}};
}
