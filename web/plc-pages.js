import {escape as e,option,panel,table,badge,shortDate,link,vehicleBadge,battery,empty} from './ui.js';
import {connectionDefaults,dataTypes,defaultPlcTags,signals} from './plc-model.js';
import {actions,groups} from './programming/model.js';

const body=content=>'<div class="panel-body">'+content+'</div>';
const note=text=>'<p class="notice">'+e(text)+'</p>';
const field=(name,label,type='text',attrs='')=>'<label>'+e(label)+'<input name="'+name+'" type="'+type+'" '+attrs+'></label>';
const select=(name,label,opts,extra='')=>'<label>'+e(label)+'<select name="'+name+'" '+extra+'>'+opts+'</select></label>';
const toggle=(name,label)=>'<label class="inline-checks"><span>'+e(label)+'</span><input name="'+name+'" type="checkbox"></label>';
const form=(id,content)=>'<form class="form-grid" id="'+id+'">'+content+'</form>';
const submit=label=>'<button type="submit" class="primary">'+e(label)+'</button>';
const statusCodes={
  connected:'TCP đã kết nối',connecting:'Đang kết nối',disconnected:'Đã ngắt TCP',waiting:'Chờ ngân sách kết nối',
  disabled:'Đã tắt',disallowed:'IP/cổng chưa được phép',unconfigured:'Chưa cấu hình',simulation:'Mô phỏng'
};
const endCode=code=>Number.isInteger(code)?'0x'+code.toString(16).toUpperCase().padStart(4,'0'):'—';
const vehicleOptions=items=>option('','Chọn AGV')+items.map(item=>option(item.id,item.id+(item.name&&item.name!==item.id?' · '+item.name:''))).join('');
const emptyDash=value=>e(value??'—');
const number=(value,precision=3)=>typeof value==='number'?e(Number(value.toFixed(precision))):emptyDash(value);
const qualities={GOOD:'green',STALE:'amber',BAD:'red'};
const toTagPath=(vehicle,id)=>'/plc/tags/'+encodeURIComponent(vehicle)+(id?'/'+encodeURIComponent(id):'');
const connectionPath=id=>'/plc/connections/'+encodeURIComponent(id);
const populate=(form,data)=>{
  for(const [key,value] of Object.entries(data)) {
    const input=form.elements.namedItem(key);
    if(!input) continue;
    if(input.type==='checkbox') input.checked=Boolean(value);
    else input.value=value??'';
  }
};
const automaticRouteFields={request:'Request · PLC yêu cầu',busy:'Busy · đang truyền',done:'Done · dữ liệu đã xác minh',error:'Error · lỗi truyền'};
const connectionNumbers={
  port:'Cổng TCP',network:'Network Number',pc:'PC Number',moduleIo:'Module I/O',station:'Station Number',
  monitoringTimer:'Monitoring Timer (× 250 ms)',pollInterval:'Chu kỳ tối thiểu (ms)',connectTimeout:'Timeout kết nối (ms)',
  readTimeout:'Timeout đọc (ms)',heartbeatTimeout:'Timeout heartbeat (ms)'
};

function mountVehicleAdmin(host,ctx) {
  if(!ctx.can('admin')) {host.innerHTML=note('Cần quyền quản trị tại nhà máy này.');return {};}
  const q=selector=>host.querySelector(selector);
  let dead=false;
  const points=option('','Điểm mặc định')+ctx.state.layout.nodes.map(point=>option(point.id,point.label||point.id)).join('');
  host.innerHTML=panel('Thêm AGV','agv',body(form('plc-vehicle-form',field('id','Mã AGV','text','required maxlength="64"')+
    field('name','Tên hiển thị','text','required maxlength="100"')+select('node','Điểm xuất phát mô phỏng',points)+
    field('battery','Pin mô phỏng (%)','number','required min="0" max="100" value="80"')+submit('Thêm AGV'))))+
    panel('AGV tại nhà máy','agv','<div id="admin-vehicles"></div>',link('plc','Kết nối PLC'));
  async function load() {
    const vehicles=await ctx.api('/vehicles');if(dead)return;
    q('#admin-vehicles').innerHTML=table(['Mã','Tên','Điểm mô phỏng'],vehicles.map(row=>[
      e(row.id),e(row.name),emptyDash(row.initial_node)
    ]),'Chưa có AGV.');
  }
  ctx.form('plc-vehicle-form',async(data,element)=>{
    await ctx.api('/vehicles','POST',{...data,battery:Number(data.battery)});
    element.reset();await load();ctx.notify('Đã thêm AGV.');
  });
  void ctx.run(load);
  return {dispose(){dead=true;}};
}

export function mountPlcSettings(route,host,ctx) {
  const q=selector=>host.querySelector(selector);
  let dead=false,vehicles=[],tags=[],templates=[],operation=0,update;
  if(route==='vehicles') return mountVehicleAdmin(host,ctx);
  const assign=async()=>{
    const data=await ctx.api('/plc/connections');
    if(!dead) vehicles=data;
  };
  if(!ctx.can('plc_config')) {
    host.innerHTML=note('Cần quyền quản trị nhà máy hoặc quyền Cấu hình thiết bị cùng quyền Thiết kế.');
    return {};
  }
  const run=action=>ctx.run(async()=>{if(!dead) await action();});
  if(route==='plc') {
    host.innerHTML=panel('Kết nối SLMP TCP Binary 3E','plc',body('<div class="stack">'+
      form('plc-connection-form',select('vehicle','AGV',vehicleOptions([]),'required')+field('host','Địa chỉ IP','text','maxlength="45"')+
        Object.entries(connectionNumbers).map(([name,label])=>field(name,label,'number','required')).join('')+
        select('mode','Chế độ AGV',option('read-only','Real Read Only')+option('simulation','Simulation')+
          option('read-write','Real Read/Write'))+
        toggle('enabled','Bật kết nối')+
        (ctx.can('plc_write')?field('writeRegions','Vùng ghi đã xác nhận','text','maxlength="700" placeholder="D200-D220,R100,M50"')+
          field('handshakeAddress','Địa chỉ PLC báo sẵn sàng (tùy chọn)','text','maxlength="9"')+
          field('handshakeValue','Giá trị sẵn sàng','number','min="0" max="65535" step="1"')+
          Object.entries(automaticRouteFields).map(([name,label])=>field('auto-'+name,label,'text','maxlength="9"')).join('')+
          toggle('isolatedBench','Xác nhận PLC bàn thử độc lập, chưa nối cơ cấu chuyển động')+
          '<p class="muted">Nếu bàn thử chưa có handshake, để trống cả bốn tín hiệu và xác nhận đủ vùng RFID và Action.</p>':'')+
        submit('Lưu kết nối')+'<button id="plc-test-tcp" type="button">Kiểm tra TCP</button>'+
        '<button id="plc-test" type="button">Kiểm tra SLMP</button>'+
        Object.entries({connect:'Kết nối',disconnect:'Ngắt kết nối',reconnect:'Kết nối lại'}).map(([id,label])=>
          '<button data-plc-operation="'+id+'" type="button">'+label+'</button>').join('')+
        '<button id="plc-delete" class="danger" type="button">Xóa kết nối</button>')+
      '<p id="plc-result" aria-live="polite" class="muted"></p><p id="plc-current-state" class="muted"></p></div>'))+
      panel('Kết nối theo AGV','agv','<div id="plc-connections"></div>',link('tags','Quản lý tag'));
    const editor=q('#plc-connection-form');
    const selection=editor.elements.namedItem('vehicle');
    function draw() {
      if(dead) return;
      const value=selection.value;
      selection.innerHTML=vehicleOptions(vehicles);selection.value=value;
      q('#plc-connections').innerHTML=table(['AGV','IP','TCP','Chế độ','Bật','Endpoint'],vehicles.map(({id,config,approved})=>[
        '<button type="button" data-conn="'+e(id)+'">'+e(id)+'</button>',emptyDash(config?.host),emptyDash(config?.port),
        config?.mode==='read-write'?'Real Read/Write':config?.mode==='read-only'?'Real Read Only':'Mô phỏng',config?.enabled?badge('Có','green'):'—',
        config?.host?badge(approved?'Nội bộ':'Ngoài chính sách mạng',approved?'green':'amber'):'—'
      ]),'Chưa có AGV.');
    }
    function loadEditor() {
      const saved=vehicles.find(item=>item.id===selection.value)?.config;
      populate(editor,{...connectionDefaults,...saved,isolatedBench:saved?.autoRoute?.isolatedBench===true,
        ...Object.fromEntries(Object.keys(automaticRouteFields).map(name=>['auto-'+name,saved?.autoRoute?.[name]??'']))});
      q('#plc-test').disabled=!saved;
      q('#plc-test-tcp').disabled=!saved;
      q('#plc-delete').disabled=!saved;
      for(const button of host.querySelectorAll('[data-plc-operation]')) button.disabled=!saved;
      q('#plc-result').textContent='';
    }
    selection.onchange=loadEditor;
    q('#plc-connections').onclick=event=>{
      const id=event.target.closest('[data-conn]')?.dataset.conn;
      if(!id) return;
      selection.value=id;loadEditor();
    };
    for(const button of host.querySelectorAll('[data-plc-operation]')) button.onclick=()=>run(async()=>{
      const id=selection.value;
      await ctx.api(connectionPath(id)+'/'+button.dataset.plcOperation,'POST');
      await assign();draw();loadEditor();ctx.notify('Đã cập nhật kết nối.');
    });
    const statePanel=refreshPanel(ctx,async alive=>{
      if(!selection.value)return;
      const id=selection.value,{vehicles}=await ctx.api('/plc/diagnostics');
      if(!alive()||selection.value!==id) return;
      const row=vehicles.find(item=>item.id===id);
      q('#plc-current-state').textContent=row?[
        statusCodes[row.state]??row.state,row.quality??'—',row.lastGood?'SLMP đã phản hồi':'SLMP chưa có phản hồi',
        'End Code '+endCode(row.lastEndCode),(row.responseMs??'—')+' ms','Timeout '+(row.timeouts??0),
        row.lastError??'','Cập nhật '+shortDate(row.lastGood)
      ].filter(Boolean).join(' · '):'';
    });
    ctx.form('plc-connection-form',async(data,element,bits)=>{
      const {vehicle,host,mode}=data;
      const config={host,mode,enabled:bits.has('enabled')};
      if(ctx.can('plc_write')) {
        const signals=Object.fromEntries(Object.keys(automaticRouteFields).map(name=>[name,data['auto-'+name]]));
        if(bits.has('isolatedBench')) signals.isolatedBench=true;
        Object.assign(config,{writeRegions:data.writeRegions,handshakeAddress:data.handshakeAddress,
          handshakeValue:Number(data.handshakeValue),autoRoute:Object.values(signals).some(Boolean)?signals:null});
      }
      for(const key of Object.keys(connectionNumbers)) config[key]=Number(data[key]);
      await ctx.api(connectionPath(vehicle),'PUT',config);
      await assign();draw();
      if(selection.value===vehicle) loadEditor();
      ctx.notify('Đã lưu kết nối.');
    });
    for(const tcp of [false,true]) q(tcp?'#plc-test-tcp':'#plc-test').onclick=()=>run(async()=>{
      const id=selection.value;
      const button=q(tcp?'#plc-test-tcp':'#plc-test');
      button.disabled=true;q('#plc-result').textContent='Đang kiểm tra…';
      try {
        const result=await ctx.api(connectionPath(id)+'/test'+(tcp?'?protocol=tcp':''),'POST');
        if(!dead&&selection.value===id) q('#plc-result').textContent=
          (tcp?'TCP '+(result.ok?(result.existing?'đang kết nối':'kết nối thành công'):result.lastError??'thất bại')+' · '+(result.responseMs??'—')+' ms':
          (result.ok?'Đọc thành công':'Đọc thất bại')+' · '+(result.responseMs??'—')+' ms · End code '+endCode(result.lastEndCode))+
          (result.d20===undefined?'':' · D20 = '+result.d20);
      } catch(error) {
        if(!dead&&selection.value===id) q('#plc-result').textContent=error.message;
        throw error;
      } finally {if(!dead&&selection.value===id) button.disabled=false;}
    });
    q('#plc-delete').onclick=()=>run(async()=>{
      const id=selection.value;
      if(!confirm('Xóa kết nối của '+id+'? Các tag và AGV được giữ lại.')) return;
      await ctx.api(connectionPath(id),'DELETE');await assign();draw();loadEditor();ctx.notify('Đã xóa kết nối.');
    });
    loadEditor();void run(async()=>{await assign();draw();});
    return {dispose(){dead=true;statePanel.dispose();}};
  } else {
    const signalOptions=Object.entries(signals).map(([value,[label]])=>option(value,label)).join('');
    host.innerHTML=panel('Tag Manager','plc',body('<div class="stack">'+
      '<div class="form-grid">'+select('tag-vehicle','AGV',vehicleOptions([]))+'</div>'+
      form('tag-form',field('id','Mã tag','text','required maxlength="64"')+field('name','Tên tag','text','required maxlength="100"')+
        field('address','Địa chỉ PLC','text','required maxlength="20"')+select('signal','Tín hiệu',signalOptions)+
        select('type','Kiểu dữ liệu',dataTypes.map(value=>option(value)).join(''))+
        select('access','Quyền tag',option('read-only','Chỉ đọc')+option('read-write','Đọc và ghi'))+
        select('wordOrder','Thứ tự Word',option('low-high','Low → High')+option('high-low','High → Low'))+
        field('scale','Scale','number','required step="any"')+field('offset','Offset','number','required step="any"')+
        field('interval','Chu kỳ đọc (ms)','number','min="100" max="60000" placeholder="Theo tín hiệu"')+
        field('unit','Đơn vị','text','maxlength="32"')+field('description','Mô tả','text','maxlength="500"')+
        field('low','Ngưỡng thấp','number','step="any"')+field('high','Ngưỡng cao','number','step="any"')+
        toggle('enabled','Đang bật')+submit('Lưu tag')+'<button id="tag-new" type="button">Tag mới</button>')+'</div>'))+
      panel('Danh sách tag','plc','<div id="plc-tags"></div>')+
      panel('Mẫu tag dùng chung','layers',body('<div class="stack">'+form('tag-template-save',field('id','Mã mẫu','text','required maxlength="64"')+
        field('name','Tên mẫu','text','required maxlength="100"')+submit('Lưu tag của AGV thành mẫu'))+
        form('tag-template-apply',select('template','Mẫu tag',option('','Chọn mẫu'),'required')+
        '<fieldset><legend>AGV nhận mẫu</legend><div id="tag-template-vehicles" class="inline-checks"></div></fieldset>'+
        submit('Áp dụng mẫu')+'<button id="tag-template-delete" type="button" class="danger">Xóa mẫu</button>')+'</div>'));
    const selection=q('[name=tag-vehicle]');
    let currentVehicles=ctx.state.vehicles;
    update=state=>{currentVehicles=state.vehicles;drawTags();};
    const editor=q('#tag-form');
    const reset=()=>{editor.reset();populate(editor,{signal:'custom',type:'UINT16',access:'read-only',scale:1,offset:0,enabled:true});
      editor.elements.interval.placeholder=signals.custom[1];};
    function drawTags() {
      if(dead) return;
      const samples=new Map(currentVehicles.find(row=>row.id===selection.value)?.telemetry?.map(sample=>[sample.id,sample]));
      q('#plc-tags').innerHTML=table(['Tên','Địa chỉ','Kiểu','Tín hiệu','Chu kỳ','Quyền','Giá trị','Cập nhật','Chất lượng','Thao tác'],tags.map(tag=>[
        e(tag.name),e(tag.address),e(tag.type),e(signals[tag.signal]?.[0]),e(tag.interval)+' ms',
        e(tag.access==='read-write'?'Đọc/ghi':'Chỉ đọc'),number(samples.get(tag.id)?.value),rowTime(samples.get(tag.id)?.timestamp),
        tag.enabled?badge(samples.get(tag.id)?.quality??'BAD',qualities[samples.get(tag.id)?.quality]??'gray'):'Đã tắt',
        '<button type="button" data-tag-edit="'+e(tag.id)+'">Sửa</button> <button type="button" class="danger" data-tag-del="'+e(tag.id)+'">Xóa</button>'+ (tag.enabled&&tag.access==='read-write'&&ctx.can('plc_write')?
          ' <button type="button" data-tag-write="'+e(tag.id)+'">Ghi</button>':'')
      ]),selection.value?'Chưa có tag.':'Chọn AGV để mở danh sách tag.');
    }
    async function loadTags() {
      const id=selection.value;
      const current=++operation;
      const rows=id?await ctx.api(toTagPath(id)):[];
      if(!dead&&current===operation) {tags=rows;drawTags();}
    }
    function drawTemplates() {
      if(dead) return;
      const input=q('#tag-template-apply').elements.template;
      const previous=input.value;
      input.innerHTML=option('','Chọn mẫu')+templates.map(item=>option(item.id,item.name+' · '+item.tags.length+' tag')).join('');
      input.value=previous;
    }
    async function loadTemplates() {templates=await ctx.api('/plc/templates');drawTemplates();}
    selection.onchange=()=>{reset();void run(loadTags);};
    editor.elements.signal.onchange=()=>{
      const selected=editor.elements.signal.value;
      editor.elements.interval.placeholder=signals[selected][1];
      const defaults=defaultPlcTags[selected];
      if(defaults) {
        for(const key of ['address','name','unit','wordOrder']) {
          if(defaults[key]!==undefined&&!editor.elements[key].value) editor.elements[key].value=defaults[key];
        }
        editor.elements.type.value=defaults.type;
      } else if(selected==='targetRfid') editor.elements.type.value='UINT32';
    };
    q('#tag-new').onclick=reset;
    q('#plc-tags').onclick=event=>{
      const edit=event.target.closest('[data-tag-edit]')?.dataset.tagEdit;
      const del=event.target.closest('[data-tag-del]')?.dataset.tagDel;
      if(edit) populate(editor,{access:'read-only',...tags.find(tag=>tag.id===edit)});
      const write=event.target.closest('[data-tag-write]')?.dataset.tagWrite;
      if(write) void run(async()=>{
        const tag=tags.find(item=>item.id===write),target=selection.value;
        const raw=window.prompt('Giá trị PLC thô cho '+tag.address+(tag.type==='BOOL'?' (0 hoặc 1)':''));
        if(raw===null) return;
        const value=Number(raw);
        if(!raw.trim()||!Number.isFinite(value)||tag.type==='BOOL'&&![0,1].includes(value)) throw Error('Giá trị không hợp lệ.');
        if(!confirm('Ghi '+value+' vào '+tag.address+' của '+target+'?')) return;
        const result=await ctx.api(toTagPath(target,write)+'/write','POST',{value:tag.type==='BOOL'?Boolean(value):value,confirm:true});
        ctx.notify(result.status==='verified'?'Đã ghi và đọc lại.':'Kết quả ghi: '+result.status,result.status!=='verified');
      });
      if(del) void run(async()=>{
        if(!confirm('Xóa tag '+del+'?')) return;
        await ctx.api(toTagPath(selection.value,del),'DELETE');await loadTags();
      });
    };
    ctx.form('tag-form',async(data,element,bits)=>{
      if(!selection.value) throw Error('Chọn AGV trước khi lưu tag.');
      const {id,...tag}=data;
      for(const key of ['scale','offset','low','high','interval']) tag[key]=tag[key]===''?null:Number(tag[key]);
      tag.enabled=bits.has('enabled');
      await ctx.api(toTagPath(selection.value,id),'PUT',tag);await loadTags();ctx.notify('Đã lưu tag.');
    });
    ctx.form('tag-template-save',async({id,name})=>{
      if(!tags.length) throw Error('Chọn AGV có tag để tạo mẫu.');
      await ctx.api('/plc/templates/'+encodeURIComponent(id),'PUT',{name,tags});
      await loadTemplates();ctx.notify('Đã lưu mẫu tag.');
    });
    ctx.form('tag-template-apply',async({template},element,bits)=>{
      const vehicles=bits.getAll('vehicles');
      if(!vehicles.length) throw Error('Chọn AGV nhận mẫu.');
      if(!confirm('Áp dụng mẫu cho '+vehicles.length+' AGV? Mẫu sẽ cập nhật các tag trùng mã.')) return;
      await ctx.api('/plc/templates/'+encodeURIComponent(template)+'/apply','POST',{vehicles});
      await loadTags();ctx.notify('Đã áp dụng mẫu.');
    });
    q('#tag-template-delete').onclick=()=>run(async()=>{
      const id=q('#tag-template-apply').elements.template.value;
      if(!id||!confirm('Xóa mẫu '+id+'?')) return;
      await ctx.api('/plc/templates/'+encodeURIComponent(id),'DELETE');await loadTemplates();ctx.notify('Đã xóa mẫu tag.');
    });
    reset();
    void run(async()=>{
      await Promise.all([assign(),loadTemplates()]);
      if(dead) return;
      selection.innerHTML=vehicleOptions(vehicles);
      q('#tag-template-vehicles').innerHTML=vehicles.map(item=>'<label><input type="checkbox" name="vehicles" value="'+e(item.id)+'">'+e(item.id)+'</label>').join('');
      drawTags();
    });
  }
  return {update,dispose(){dead=true;}};
}

export function positionLabel(vehicle) {
  if(vehicle.source!=='plc') return vehicle.node??'Chưa có vị trí';
  if(vehicle.positionUnknown) return 'Vị trí chưa xác định · RFID '+(vehicle.currentRfid??'—')+
    (vehicle.node?' · cuối xác nhận '+vehicle.node:'');
  if(!vehicle.node) return vehicle.mappedRfid?
    (vehicle.positionQuality==='GOOD'?'RFID ':'RFID cuối xác nhận ')+vehicle.mappedRfid.uid:'Vị trí chưa xác định';
  return (vehicle.positionQuality==='GOOD'?'Điểm ':'Cuối xác nhận ')+vehicle.node;
}

export function mountAgvDetail(host,ctx) {
  host.innerHTML=panel('Xe đang xem','agv',body('<div class="form-grid">'+select('detail-vehicle','AGV',vehicleOptions([]))+'</div>'),
    link('map','Mở bản đồ'))+panel('Vị trí và trạng thái','map','<div id="detail-location"></div>')+
    panel('Tag realtime','plc','<div id="detail-tags"></div>',link('history','Xem lịch sử'));
  const picker=host.querySelector('[name=detail-vehicle]');
  const location=host.querySelector('#detail-location');
  const tags=host.querySelector('#detail-tags');
  let state=ctx.state,signature;
  function draw() {
    const vehicles=state.vehicles??[];
    const opts=vehicleOptions(vehicles);
    if(opts!==signature) {signature=opts;picker.innerHTML=opts;}
    const preferred=ctx.vehiclePreference();
    const vehicle=vehicles.find(item=>item.id===preferred)??vehicles[0];
    picker.value=vehicle?.id??'';
    if(!vehicle) {
      location.innerHTML=empty('Nhà máy chưa có AGV.');
      tags.innerHTML=empty('Chưa có dữ liệu tag.');
      return;
    }
    const values=[
      ['Trạng thái',vehicleBadge(vehicle)],
      ['Nguồn',vehicle.source==='plc'?'PLC chỉ đọc':'Mô phỏng'],
      ['Vị trí',e(positionLabel(vehicle))],
      ['Kết nối',e({online:'Online',offline:'Offline',stale:'Stale',simulation:'Simulation'}[vehicle.connectionQuality]??'—')],
      ['RFID cuối xác nhận',emptyDash(vehicle.lastRfid?.uid??vehicle.lastPosition?.rfid)],
      ['UID RFID hiện tại',vehicle.currentRfid===undefined?'—':e(vehicle.currentRfid)],
      ['Thời điểm xác nhận',e(shortDate(vehicle.lastRfid?.confirmedAt??vehicle.lastPosition?.confirmedAt))],
      ['Đích',e(vehicle.targetNode??(vehicle.targetRfid!==undefined?'RFID '+vehicle.targetRfid:'—'))],
      ['Hướng',Number.isFinite(vehicle.heading)?number(vehicle.heading)+'°':'—'],
      ['Tuyến đã xác nhận',vehicle.confirmedRoute?e(vehicle.confirmedRoute.code+' · '+vehicle.confirmedRoute.from+' → '+vehicle.confirmedRoute.to):'—'],
      ['Route_ID',emptyDash(vehicle.selectedRoute)],
      ['Nhóm / Tuyến đang chạy',vehicle.activeRoute?e((groups[vehicle.activeRoute.group]?.label??vehicle.activeRoute.group)+' · '+vehicle.activeRoute.name):'—'],
      ['Bước hiện tại',vehicle.activeRoute?.step?e(vehicle.activeRoute.step+'/'+vehicle.activeRoute.count+
        (vehicle.activeRoute.basis==='plc'?' · PLC xác nhận':' · Ước tính theo RFID')):'—'],
      ['Action hiện tại',vehicle.activeRoute?.activeAction?e(vehicle.activeRoute.activeAction+' · '+actions[vehicle.activeRoute.activeAction].name):'—'],
      ['Action đã lập trình',vehicle.activeRoute?.plannedAction?e(vehicle.activeRoute.plannedAction+' · '+actions[vehicle.activeRoute.plannedAction].name):'—'],
      ['RFID tiếp theo',emptyDash(vehicle.activeRoute?.nextRfid)],
      ['Đích đã lập trình',emptyDash(vehicle.activeRoute?.destination)],
      ['Vị trí trong tuyến',vehicle.activeRoute?.positionPercent==null?'—':e(vehicle.activeRoute.positionPercent+'%')],
      ['Pin',battery(vehicle.battery)],
      ['Phản hồi PLC gần nhất',e(shortDate(vehicle.lastUpdate))]
    ];
    location.innerHTML='<dl class="plc-kv">'+values.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+value+'</dd></div>').join('')+'</dl>';
    tags.innerHTML=table(['Tên tag','Tín hiệu','Giá trị','Đơn vị','Quality','Timestamp'],(vehicle.telemetry??[]).map(tag=>[
      e(tag.name),e(signals[tag.signal]?.[0]??tag.signal),
      typeof tag.value==='boolean'?(tag.value?'ON':'OFF'):number(tag.value),emptyDash(tag.unit||null),
      badge(tag.quality,qualities[tag.quality]),e(shortDate(tag.timestamp))
    ]),'Chưa có tag đang bật trong chế độ PLC.');
  }
  picker.onchange=()=>{if(picker.value) ctx.openVehicle(picker.value,false);draw();};
  draw();
  return {update(next){state=next;draw();}};
}

const alarmNames={PLC_OFFLINE:'PLC mất kết nối',PLC_TIMEOUT:'PLC timeout',RFID_UNKNOWN:'RFID chưa ánh xạ',
  BATTERY_LOW:'Pin thấp',BATTERY_VOLTAGE:'Điện áp pin bất thường',MOTOR_OVERLOAD:'Quá tải động cơ',
  EMERGENCY_STOP:'Dừng khẩn',RS485_ERROR:'Lỗi RS485',PLC_ERROR_CODE:'Mã lỗi PLC',HEARTBEAT_TIMEOUT:'Heartbeat timeout',
  PLC_DATA:'Dữ liệu PLC không hợp lệ'};
const eventNames={CONNECTED:'Kết nối có phản hồi',OFFLINE:'Mất phản hồi',READ_TIMEOUT:'Timeout đọc',
  CONNECT_TIMEOUT:'Timeout kết nối',END_CODE:'PLC trả end code',TRANSPORT:'Lỗi TCP',DISCONNECTED:'TCP đã ngắt',FRAME:'Frame không hợp lệ'};
const rowTime=value=>e(shortDate(value));
function refreshPanel(ctx,load) {
  let dead=false,busy=false;
  const refresh=()=>ctx.run(async()=>{
    if(dead||busy) return;
    busy=true;
    try {await load(()=>!dead);}
    finally {busy=false;}
  });
  const timer=setInterval(()=>void refresh(),2500);
  void refresh();
  return {refresh,dispose(){dead=true;clearInterval(timer);}};
}

export function mountPlcJournal(route,host,ctx) {
  const q=selector=>host.querySelector(selector);
  if(route==='diagnostics') {
    if(!ctx.can('plc_config')) {host.innerHTML=note('Cần quyền cấu hình thiết bị để xem thông tin mạng PLC.');return {};}
    host.innerHTML=panel('Tình trạng kết nối SLMP','plc','<div id="plc-diagnostics"></div>')+
      panel('Sự kiện truyền thông gần đây','tasks','<div id="plc-events"></div>');
    let last;
    return refreshPanel(ctx,async(alive)=>{
      const payload=await ctx.api('/plc/diagnostics');
      if(!alive()) return;
      const signature=JSON.stringify(payload);
      if(signature===last) return;
      last=signature;
      q('#plc-diagnostics').innerHTML=table(['AGV','IP','Cổng','Nguồn','Chất lượng','TCP','SLMP','Phản hồi (ms)','Đọc OK','Đọc lỗi','Ghi OK','Ghi lỗi','Timeout','Reconnect',
        'End code','Mẫu gần nhất','Cập nhật','Lỗi gần nhất'],payload.vehicles.map(row=>[
        e(row.id),emptyDash(row.host),emptyDash(row.port),e(row.mode==='simulation'?'Simulation':'Real'),e({online:'Online',offline:'Offline',stale:'Stale',simulation:'Simulation'}[row.quality]??'—'),
        badge(statusCodes[row.state]??row.state,row.state==='connected'?'green':row.state==='waiting'?'amber':'gray'),
        badge(row.slmpConnected?'Đã xác nhận':'Chưa xác nhận',row.slmpConnected?'green':'gray'),
        number(row.responseMs,1),emptyDash(row.successfulReads),emptyDash(row.failedReads),emptyDash(row.successfulWrites),
        emptyDash(row.failedWrites),emptyDash(row.timeouts),emptyDash(row.reconnects),
        endCode(row.lastEndCode),row.lastSample?e(row.lastSample.tag+' = '+(row.lastSample.value??'—')):'—',
        rowTime(row.lastUpdate??row.lastGood),e(eventNames[row.lastError]??row.lastError??'—')
      ]),'Nhà máy chưa có AGV.');
      q('#plc-events').innerHTML=table(['Thời điểm','AGV','Sự kiện','End code'],payload.events.map(event=>[
        rowTime(event.occurred_at),e(event.vehicle_id),e(eventNames[event.code]??event.code),endCode(event.end_code)
      ]),'Chưa có sự kiện truyền thông.');
    });
  }
  if(route==='faults') {
    host.innerHTML=panel('Cảnh báo PLC và lịch sử','alert','<div id="alarm-live"></div>')+
      '<div id="alarm-legacy" hidden></div>';
    let last;
    const view=refreshPanel(ctx,async(alive)=>{
      const [alarms,legacy]=await Promise.all([ctx.api('/plc/alarms'),ctx.api('/faults')]);
      if(!alive()) return;
      const signature=JSON.stringify([alarms,legacy]);
      if(signature===last) return;
      last=signature;
      const canAck=ctx.can('operator');
      const ack=(date,username,id,source)=>date?e(username)+' · '+rowTime(date):
        canAck?'<button type="button" data-ack="'+e(id)+'" data-source="'+source+'">Xác nhận</button>':'Chưa xác nhận';
      const span=ended=>ended?badge('Đã kết thúc','gray'):badge('Đang xảy ra','red');
      const columns=['AGV','Cảnh báo','Chi tiết','Bắt đầu','Kết thúc','Trạng thái','Xác nhận'];
      q('#alarm-live').innerHTML=table(columns,alarms.map(row=>[e(row.vehicle_id),e(alarmNames[row.code]??row.code),
        e(row.detail),rowTime(row.started_at),rowTime(row.ended_at),span(row.ended_at),
        ack(row.acknowledged_at,row.acknowledged_by,row.id,'live')]),'Chưa ghi nhận cảnh báo PLC.');
      q('#alarm-legacy').hidden=!legacy.length;
      if(legacy.length) q('#alarm-legacy').innerHTML=panel('Lịch sử V0.3','alert',table(columns,legacy.map(row=>[
        e(row.vehicle),e(alarmNames[row.code]??row.code),e(row.detail),rowTime(row.created),rowTime(row.cleared),span(row.cleared),
        ack(row.acknowledged,row.acknowledged_by,row.id,'legacy')
      ])));
    });
    host.onclick=event=>{
      const button=event.target.closest('[data-ack]');
      if(!button) return;
      button.disabled=true;
      void ctx.run(async()=>{
        try {
          const url=(button.dataset.source==='live'?'/plc/alarms/':'/faults/')+encodeURIComponent(button.dataset.ack)+'/ack';
          await ctx.api(url,'POST');
          await view.refresh();
          ctx.notify('Đã xác nhận cảnh báo.');
        } finally {button.disabled=false;}
      });
    };
    return view;
  }
  return mountHistory(host,ctx);
}

function historyChart(points,unit) {
  const values=points.filter(item=>Number.isFinite(item.value));
  if(!values.length) return empty('Khoảng này chưa có mẫu GOOD.');
  const min=Math.min(...values.map(item=>item.min)),max=Math.max(...values.map(item=>item.max));
  const start=Date.parse(values[0].time),end=Date.parse(values.at(-1).time);
  const x=time=>72+(Date.parse(time)-start)/Math.max(end-start,1)*785;
  const y=value=>213-(value-min)/Math.max(max-min,Math.abs(max)*1e-9,1e-9)*166;
  const coordinates=values.map(item=>x(item.time).toFixed(2)+','+y(item.value).toFixed(2));
  const axis=[0,.25,.5,.75,1].map(t=>{
    const value=min+(max-min)*t;
    const pos=213-t*166;
    return '<path d="M72 '+pos+'H857" class="trend-grid"/><text x="64" y="'+(pos+4)+'" text-anchor="end">'+
      number(value,2)+'</text>';
  }).join('');
  return '<svg class="trend-svg" viewBox="0 0 900 260" role="img" aria-label="Biểu đồ telemetry trung bình theo thời gian">'+
    axis+'<polyline points="'+coordinates.join(' ')+'" class="trend-line"/>'+
    '<circle cx="'+x(values.at(-1).time)+'" cy="'+y(values.at(-1).value)+'" r="4" class="trend-dot"/>'+
    '<text x="72" y="20">'+e(unit||'Giá trị')+'</text>'+
    '<text x="72" y="244">'+rowTime(values[0].time)+'</text>'+
    '<text x="857" y="244" text-anchor="end">'+rowTime(values.at(-1).time)+'</text></svg>';
}

function mountHistory(host,ctx) {
  host.innerHTML=panel('Khoảng thời gian','dashboard',body(form('plc-history-form',
    select('vehicle','AGV',vehicleOptions([]),'required')+select('tag','Tag',option('','Chọn tag'),'required')+
    select('hours','Khoảng xem',[1,6,24,72,168].map(h=>option(h,h+' giờ')).join(''))+submit('Xem lịch sử'))))+
    panel('Biểu đồ telemetry','dashboard','<div id="history-chart"></div>')+
    panel('Mẫu tổng hợp','tasks','<div id="history-rows"></div>');
  const editor=host.querySelector('#plc-history-form');
  const vehicles=editor.elements.vehicle,tags=editor.elements.tag;
  const chart=host.querySelector('#history-chart'),rows=host.querySelector('#history-rows');
  editor.elements.hours.value='24';
  let dead=false,signature,sequence=0,query=0,available=[];
  chart.innerHTML=empty('Chọn AGV và tag để xem lịch sử.');
  async function loadTags() {
    const id=vehicles.value;
    const version=++sequence;
    query++;
    const values=id?await ctx.api('/plc/history/'+encodeURIComponent(id)+'/tags'):[];
    if(dead||version!==sequence) return;
    available=values;
    tags.innerHTML=option('','Chọn tag')+available.map(tag=>option(tag.id,tag.name??tag.id)).join('');
  }
  vehicles.onchange=()=>void ctx.run(loadTags);
  ctx.form('plc-history-form',async data=>{
    const version=++query;
    const response=await ctx.api('/plc/history/'+encodeURIComponent(data.vehicle)+'?tag='+encodeURIComponent(data.tag)+'&hours='+data.hours);
    if(dead||version!==query) return;
    const info=available.find(tag=>tag.id===data.tag);
    chart.innerHTML=historyChart(response.points,info?.unit);
    rows.innerHTML=table(['Thời điểm','Trung bình','Thấp nhất','Cao nhất','Số mẫu'],response.points.slice(-80).reverse().map(item=>[
      rowTime(item.time),number(item.value),number(item.min),number(item.max),e(item.samples)
    ]),'Chưa có mẫu lịch sử.');
  });
  function update(state) {
    const opts=vehicleOptions(state.vehicles??[]);
    if(opts===signature) return;
    signature=opts;
    const previous=vehicles.value;
    vehicles.innerHTML=opts;
    vehicles.value=previous||ctx.vehiclePreference()||'';
    if(vehicles.value!==previous||!sequence) void ctx.run(loadTags);
  }
  update(ctx.state);
  return {update,dispose(){dead=true;}};
}
