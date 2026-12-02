import {escape as e,option,panel,table,badge,shortDate} from '../ui.js';
import {actions,encodeCsv,formatUID,groups,MAX_STEPS,parseCsv,parseUID,routeName} from './model.js';
import {generatePlcPreview,gxPreview,stepAddress} from './encoder.js';
import {validateRoute} from './validation.js';
import {mountProgrammingMap} from './map.js';
import {actionOptions,download} from './rfid.js';

const btn=(id,label,primary=false)=>'<button id="'+id+'" type="button"'+(primary?' class="primary"':'')+'>'+label+'</button>';
const slot=id=>'<div id="'+id+'"></div>';
const body=html=>'<div class="panel-body">'+html+'</div>';
const select=(name,label,opts)=>'<label>'+label+'<select name="'+name+'">'+opts+'</select></label>';
const input=(name,label,extra='')=>'<label>'+label+'<input name="'+name+'" '+extra+'></label>';
const json=value=>JSON.stringify(value,null,2);
const val=value=>e(value??'—');
const statusNames={draft:'Nháp',published:'Công bố',archived:'Lưu trữ'};
const routePath=id=>'/programming/route/'+encodeURIComponent(id);
export function mountRoutePage(host,ctx) {
  const edit=ctx.can('engineer'),publish=ctx.can('route_publish');
  let state=ctx.state,model={routes:[],mappings:{}},cards=[],route,clean='',selected,insertAt=-1;
  let dead=false,version=0,undo=[],redo=[],preview,dragIndex,previewVehicle='';
  const enabled=button=>edit?button:'';
  host.innerHTML=panel('Lập trình tuyến','traffic',body('<div class="form-grid">'+
    select('group','Nhóm tuyến',Object.entries(groups).map(([id,item])=>option(id,item.label)).join(''))+
    select('route','Số tuyến','')+enabled(btn('route-new','Tạo tuyến')+btn('route-copy','Sao chép')+
      btn('route-save','Lưu nháp',true)+btn('route-undo','Hoàn tác')+btn('route-redo','Làm lại'))+
    btn('route-check','Kiểm tra')+(publish?btn('route-publish','Publish'):'')+btn('route-preview','PLC Preview')+
    btn('route-play','Mô phỏng tuyến')+'</div>'))+
    '<div class="program-route-grid">'+panel('Danh mục tuyến','tasks',slot('route-list'))+
    panel('Mặt bằng và thứ tự RFID','map',slot('route-map'))+
    panel('RFID và chức năng','edit',body('<div class="form-grid">'+select('card','Thẻ RFID','')+
      '<p id="route-card"></p>'+enabled(select('action','Chức năng',actionOptions())+
      '<label><input type="checkbox" name="appendByClick"> Thêm bước khi bấm RFID</label>'+
      btn('route-add-step','Thêm bước',true)+btn('route-insert-step','Chèn tại dòng chọn'))+'</div>'))+'</div>'+
    panel('Bảng lập trình · tối đa 24 bước','tasks',body('<div class="form-grid">'+input('name','Tên tuyến','maxlength="100"')+
    input('description','Mô tả','maxlength="500"')+input('selectorValue','Giá trị chọn tuyến','type="number" min="0" max="65535"')+
    enabled(btn('route-use-layout','Dùng layout hiện tại')+btn('route-reverse','Đảo thứ tự')+btn('route-import','Nhập CSV / JSON')+
      '<input type="file" id="route-file" accept=".csv,.json" hidden>')+btn('route-json','Xuất JSON')+
    btn('route-csv','Xuất CSV')+'</div><p id="route-status" class="muted"></p>')+slot('route-problems')+slot('route-steps'))+
    panel('PLC Mapping theo nhóm','plc',body('<form id="mapping-form" class="form-grid"><fieldset class="program-fields" '+(edit?'':'disabled')+'>'+
      input('selectorDevice','Thanh ghi chọn tuyến','placeholder="Chưa xác nhận"')+
      select('wordOrder','Thứ tự word',option('','Chưa xác nhận')+option('low-high','Low Word First')+option('high-low','High Word First'))+
      select('actionType','Kiểu Action',option('','Chưa xác nhận')+option('UINT16')+option('UINT32'))+
      select('unused','Bước trống',option('','Chưa xác nhận')+option('preserve','Giữ nguyên')+option('value','Giá trị do kỹ sư xác nhận'))+
      input('unusedRfid','UID bước trống','placeholder="Decimal / HEX"')+
      input('unusedAction','Action bước trống','placeholder="Decimal / HEX"')+
      input('activeGroupValue','Mã nhóm đang thực hiện','type="number" min="0" max="65535"')+
      input('termination','Cơ chế kết thúc đã xác nhận','maxlength="500"')+
      (edit?'<button class="primary" type="submit">Lưu Mapping</button>':'')+'</fieldset></form>'))+
    '<div id="route-preview-panel" hidden>'+panel('PLC Data Preview · 24 bước','plc',body('<div class="form-grid">'+
      select('previewVehicle','AGV để đọc đối chiếu',option('','Chọn AGV theo nhà máy'))+
      btn('route-readback','Đọc SLMP')+(publish?btn('route-mock','Thử Mock Transfer')+
        select('mockScenario','Kịch bản Mock',option('ok','Thành công')+option('mismatch','Readback sai')+
          option('disconnect','Mất kết nối')+option('busy','Xe đang chạy')+option('stale','Dữ liệu cũ')+option('not-ready','Chưa cho phép')):'')+
      btn('preview-csv','Xuất CSV')+btn('preview-json','Xuất JSON')+btn('preview-gx','Xuất MOV/DMOV')+'</div>'+
      '<p class="muted" id="preview-state"></p>')+slot('preview-table'))+'</div>'+
    panel('Phiên bản và nhật ký','layers',body('<div class="form-grid">'+select('compare','Tuyến đối chiếu',option('','Chọn tuyến'))+
      btn('route-compare','Thêm tuyến so sánh')+btn('route-clear-compare','Xóa so sánh')+
      (edit?btn('route-audit','Xem Audit Log'):'')+'</div>')+slot('route-versions')+slot('route-comparison')+slot('route-audit-log'));
  const q=s=>host.querySelector(s);
  const get=key=>q('[name="'+key+'"]');
  const bind=(id,fn)=>{const button=q('#'+id);if(button) button.onclick=()=>void ctx.run(fn);};
  const group=()=>get('group').value;
  const mapping=()=>model.mappings[route?.group??group()]??{};
  const currentCard=()=>cards.find(item=>item.id===selected);
  const currentKey=()=>json(route?{name:route.name,description:route.description,layoutVersion:route.layoutVersion,
    selectorValue:route.selectorValue,steps:route.steps}:null);
  const dirty=()=>currentKey()!==clean&&Boolean(route);
  const programMap=mountProgrammingMap(q('#route-map'),state.layout,{directions:true,onSelect:card=>{
    choose(card);
    if(edit&&get('appendByClick')?.checked) void ctx.run(()=>addStep());
  }});
  const compared=new Map();
  const validation=()=>route?validateRoute(route,state.layout,state.revision,cards,mapping(),state.drawing):{issues:[],steps:[],paths:[]};
  const snapshot=()=>structuredClone(route);
  function checkChange() {return !dirty()||confirm('Bỏ thay đổi tuyến chưa lưu?');}
  function mark(next) {
    if(!edit||!route) return;
    undo.push(snapshot());if(undo.length>40) undo.shift();
    redo=[];route=next;preview=undefined;renderEditor();
  }
  function choose(card) {
    selected=card?.id;get('card').value=selected??'';programMap.select(selected);
    q('#route-card').textContent=card?'#'+card.cardNumber+' · '+card.name+' · '+card.uid+' ('+formatUID(card.uid,true)+') · '+card.x+', '+card.y:'Chọn RFID trên mặt bằng hoặc trong danh sách.';
  }
  function syncRows() {
    const items=model.routes.filter(item=>item.group===group()),id=route?.id;
    get('route').innerHTML=items.map(item=>option(item.id,item.name)).join('');
    if(id) get('route').value=id;
    get('compare').innerHTML=option('','Chọn tuyến')+model.routes.filter(item=>item.id!==id).map(item=>option(item.id,item.name)).join('');
    q('#route-list').innerHTML=Object.entries(groups).map(([key,info])=>'<details'+(key===group()?' open':'')+'>'+
      '<summary>'+e(info.label)+' · '+model.routes.filter(item=>item.group===key).length+'</summary><div class="program-route-list">'+
      model.routes.filter(item=>item.group===key).map(item=>'<button type="button" data-route="'+e(item.id)+'"'+
        (item.id===id?' aria-current="true"':'')+'><span>'+e(item.name)+'</span><small>'+e(item.stepCount)+' bước · v'+item.revision+
        ' · '+(statusNames[item.status]??'')+'</small></button>').join('')+'</div></details>').join('');
  }
  function renderMapping() {
    const fields=q('#mapping-form').elements;
    for(const name of ['selectorDevice','wordOrder','actionType','unused','unusedRfid','unusedAction','activeGroupValue','termination']) {
      fields[name].value=mapping()[name]??'';
    }
    fields.selectorDevice.readOnly=group()==='route';
  }
  function renderEditor() {
    if(!route||dead) return;
    const check=validation();
    programMap.route(check.steps,check.paths,check.illustrations);
    const persisted=route.publishedVersion?(' · Công bố v'+route.publishedVersion):'';
    q('#route-status').textContent=route.name+' · '+route.steps.length+'/24 bước · Layout r'+route.layoutVersion+
      ' · Phiên bản v'+route.revision+persisted+(dirty()?' · Chưa lưu':'');
    for(const key of ['name','description','selectorValue']) {
      const field=get(key);
      if(field!==document.activeElement) field.value=route[key]??'';
      field.readOnly=!edit||key==='selectorValue'&&route.group==='route';
    }
    q('#route-problems').innerHTML=check.issues.length?'<ul class="route-checks">'+check.issues.map(item=>
      '<li class="'+(item.severity==='error'?'tone-red':'tone-amber')+'">'+(item.step?'Bước '+item.step+' · ':'')+e(item.message)+'</li>').join('')+'</ul>':'';
    q('#route-steps').innerHTML=table(['STT','Số thẻ','Tên RFID','UID UINT32','Action Code','Action Name','Địa chỉ RFID','Địa chỉ Action','Ghi chú',''],
      check.steps.map((step,i)=>{
        const address=stepAddress(i);
        const action=e(actions[step.action]?.name??'—');
        const controls=edit?'<select aria-label="Chức năng bước '+(i+1)+'" data-action="'+i+'">'+actionOptions()+'</select>':e(step.action);
        return ['<button type="button" data-step="'+i+'">'+(i+1)+'</button>',val(step.cardNumber),val(step.name),val(step.uid),controls,action,
          'D'+address.rfid+'–D'+(address.rfid+1),'D'+address.action+(mapping().actionType==='UINT32'?'–D'+(address.action+1):''),
          edit?'<input aria-label="Ghi chú bước '+(i+1)+'" data-note="'+i+'" value="'+e(step.note)+'" maxlength="500">':e(step.note),
          edit?'<button type="button" data-step-del="'+i+'">Xóa</button>':''];
      }),'Tuyến chưa có bước RFID.');
    for(const [i,tr] of [...q('#route-steps').querySelectorAll('tbody tr')].entries()) {
      tr.dataset.index=i;
      if(edit) tr.draggable=true;
      if(i===insertAt) tr.classList.add('route-row-selected');
      if(check.issues.some(problem=>problem.step===i+1&&problem.severity==='error')) tr.classList.add('route-row-invalid');
      const field=tr.querySelector('[data-action]');
      if(field) field.value=route.steps[i].action;
    }
    for(const [id,value] of [['route-undo',!undo.length],['route-redo',!redo.length],['route-save',!dirty()],
      ['route-insert-step',insertAt<0],['route-publish',dirty()||!check.canPublish||route.status==='published']]) {
      if(q('#'+id)) q('#'+id).disabled=value;
    }
  }
  async function history() {
    const id=route?.id;
    if(!id) return;
    const entries=await ctx.api(routePath(id)+'/versions');
    if(dead||route?.id!==id) return;
    q('#route-versions').innerHTML=table(['Phiên bản','Trạng thái','Người sửa','Thời điểm',''],entries.map(item=>
      [val(item.version),val(statusNames[item.state]),e(item.author),e(shortDate(item.createdAt)),
        edit?'<button type="button" data-restore-route="'+item.version+'">Khôi phục nháp</button>':'']),'Chưa có phiên bản.');
  }
  function adopt(item) {
    route=item;clean=currentKey();undo=[];redo=[];insertAt=-1;preview=undefined;
    q('#route-preview-panel').hidden=true;
    if(item) get('group').value=item.group;
    syncRows();renderMapping();renderEditor();
  }
  async function open(id) {
    if(!id) return;
    const seq=++version,item=await ctx.api(routePath(id));
    if(dead||seq!==version) return;
    adopt(item);await history();
  }
  async function refreshLists() {
    model=await ctx.api('/programming');
    if(!dead) syncRows();
  }
  async function load() {
    const [newModel,newCards]=await Promise.all([ctx.api('/programming'),ctx.api('/rfids')]);
    if(dead) return;
    model=newModel;cards=newCards;programMap.cards(cards);
    get('card').innerHTML=option('','Chọn RFID')+cards.map(card=>option(card.id,'#'+card.cardNumber+' '+card.name+' · '+card.uid)).join('');
    syncRows();
    const initial=model.routes.find(item=>item.group==='route');
    if(initial) await open(initial.id);
  }
  async function refreshCards() {
    const latest=await ctx.api('/rfids');
    if(dead) return;
    cards=latest;programMap.cards(cards);
    get('card').innerHTML=option('','Chọn RFID')+cards.map(card=>option(card.id,'#'+card.cardNumber+' '+card.name+' · '+card.uid)).join('');
    choose(cards.find(card=>card.id===selected));renderEditor();
  }
  get('group').onchange=()=>void ctx.run(async()=>{
    if(!checkChange()){get('group').value=route?.group??'route';return;}
    await open(model.routes.find(item=>item.group===group())?.id);
  });
  get('route').onchange=()=>void ctx.run(async()=>{
    if(!checkChange()){get('route').value=route.id;return;}
    await open(get('route').value);
  });
  q('#route-list').onclick=event=>void ctx.run(async()=>{
    const id=event.target.closest('[data-route]')?.dataset.route;
    if(id&&checkChange()) await open(id);
  });
  get('card').onchange=()=>choose(cards.find(card=>card.id===get('card').value));
  for(const name of ['name','description','selectorValue']) get(name).onchange=()=>{
    if(!route||!edit) return;
    const raw=get(name).value;
    mark({...route,[name]:name==='selectorValue'?(raw===''?null:Number(raw)):raw});
  };
  function addStep(index=route?.steps.length) {
    const card=currentCard(),choice=Number(get('action')?.value);
    if(!route||!card||!Object.hasOwn(actions,choice)) throw Error('Chọn RFID và chức năng.');
    if(route.steps.length>=MAX_STEPS) throw Error('Đã đủ 24 bước.');
    mark({...route,steps:[...route.steps.slice(0,index),{rfidId:card.id,uid:card.uid,action:choice,note:''},...route.steps.slice(index)]
      .map((step,i)=>({...step,sequence:i+1}))});
  }
  bind('route-add-step',()=>addStep());
  bind('route-insert-step',()=>addStep(Math.max(0,insertAt)));
  bind('route-undo',()=>{if(undo.length){redo.push(snapshot());route=undo.pop();preview=undefined;renderEditor();}});
  bind('route-redo',()=>{if(redo.length){undo.push(snapshot());route=redo.pop();preview=undefined;renderEditor();}});
  bind('route-use-layout',()=>mark({...route,layoutVersion:state.revision}));
  bind('route-reverse',()=>{
    if(!route?.steps.length) return;
    if(confirm('Đảo thứ tự thành nháp và kiểm tra lại từng chức năng?')) {
      mark({...route,steps:[...route.steps].reverse().map((step,index)=>({...step,sequence:index+1}))});
      ctx.notify('Đã đảo thứ tự. Kiểm tra lại Action trước khi duyệt.');
    }
  });
  const stepsTable=q('#route-steps');
  stepsTable.onclick=event=>{
    if(!route) return;
    const button=event.target.closest('button');
    if(!button) return;
    if(button.dataset.step!==undefined) {
      insertAt=Number(button.dataset.step);
      const card=cards.find(card=>card.id===route.steps[insertAt]?.rfidId);
      choose(card);if(card) programMap.center(card);renderEditor();
    }
    if(edit&&button.dataset.stepDel!==undefined) {
      const index=Number(button.dataset.stepDel);
      mark({...route,steps:route.steps.filter((_,i)=>i!==index).map((step,i)=>({...step,sequence:i+1}))});
    }
  };
  stepsTable.onchange=event=>{
    const {action,note}=event.target.dataset;
    if(!edit||(action??note)===undefined||!route) return;
    const index=Number(action??note),key=action===undefined?'note':'action';
    mark({...route,steps:route.steps.map((step,i)=>i===index?{...step,[key]:key==='action'?Number(event.target.value):event.target.value}:step)});
  };
  stepsTable.ondragstart=event=>{
    if(!edit) return;
    dragIndex=Number(event.target.closest('tr')?.dataset.index);
    if(Number.isInteger(dragIndex)) event.dataTransfer.setData('text/plain',String(dragIndex));
  };
  stepsTable.ondragover=event=>{if(edit&&Number.isInteger(dragIndex)) event.preventDefault();};
  stepsTable.ondrop=event=>{
    if(!edit||!route||!Number.isInteger(dragIndex)) return;
    event.preventDefault();
    const end=Number(event.target.closest('tr')?.dataset.index);
    if(Number.isInteger(end)&&end!==dragIndex) {
      const steps=route.steps.slice();const [step]=steps.splice(dragIndex,1);steps.splice(end,0,step);
      mark({...route,steps:steps.map((item,index)=>({...item,sequence:index+1}))});
    }
    dragIndex=undefined;
  };
  stepsTable.ondragend=()=>{dragIndex=undefined;};
  const create=async copy=>{
    if(!checkChange()) return;
    const current=group();
    const guess=Math.max(0,...model.routes.filter(item=>item.group===current).map(item=>item.number))+1;
    const entered=prompt('Số tuyến mới trong nhóm '+groups[current].label,guess);
    if(entered===null) return;
    const result=await ctx.api('/programming/route','POST',{group:current,number:Number(entered),copyFrom:copy?route.id:undefined});
    await refreshLists();adopt(result);await history();
  };
  bind('route-new',()=>create(false));
  bind('route-copy',()=>route&&create(true));
  bind('route-save',async()=>{
    if(!route) return;
    const result=await ctx.api(routePath(route.id),'PUT',route);
    await refreshLists();adopt(result.route);await history();ctx.notify('Đã lưu nháp tuyến.');
  });
  bind('route-check',async()=>{
    if(!route) return;
    if(!dirty()) await ctx.api(routePath(route.id)+'/validate','POST');
    const check=validation();
    ctx.notify(check.canPublish?'Đủ điều kiện công bố trên server.':check.issues[0]?.message,!check.canPublish);
    q('#route-problems').scrollIntoView({block:'nearest'});
  });
  bind('route-publish',async()=>{
    if(!route||dirty()) throw Error('Lưu bản nháp trước khi Publish.');
    if(!confirm('Công bố phiên bản trên server?')) return;
    const saved=await ctx.api(routePath(route.id)+'/publish','POST',{revision:route.revision});
    await refreshLists();adopt(saved);await history();ctx.notify('Đã công bố tuyến trên server.');
  });
  ctx.form('mapping-form',async data=>{
    const target=group(),payload={...data};
    for(const key of Object.keys(payload)) if(payload[key]==='') payload[key]=null;
    for(const key of ['unusedRfid','unusedAction']) if(payload[key]!==null) {
      payload[key]=parseUID(payload[key]);
      if(!Number.isFinite(payload[key])) throw Error('Giá trị bước trống phải là UINT32.');
    }
    if(payload.activeGroupValue!==null) payload.activeGroupValue=Number(payload.activeGroupValue);
    model.mappings[target]=await ctx.api('/programming/mapping/'+target,'PUT',payload);
    renderMapping();renderEditor();ctx.notify('Đã lưu PLC Mapping.');
  });
  q('#route-versions').onclick=event=>void ctx.run(async()=>{
    const saved=event.target.closest('[data-restore-route]')?.dataset.restoreRoute;
    if(!saved||!route||!checkChange()||!confirm('Khôi phục thành bản nháp mới?')) return;
    const result=await ctx.api(routePath(route.id)+'/restore/'+saved,'POST',{revision:route.revision});
    await refreshLists();adopt(result);await history();
  });
  const exported=()=>({...route,steps:validation().steps});
  bind('route-json',()=>route&&download(route.name+'.json',json(exported())));
  bind('route-csv',()=>route&&download(route.name+'.csv',encodeCsv(['sequence','rfidId','cardNumber','uid','action','note'],exported().steps),'text/csv'));
  bind('route-import',()=>q('#route-file').click());
  if(edit) q('#route-file').onchange=event=>void ctx.run(async()=>{
    const file=event.target.files[0];event.target.value='';
    if(!file||file.size>1000000||!route) throw Error('Tệp tuyến vượt giới hạn hoặc chưa chọn tuyến.');
    const source=await file.text(),csv=/\.csv$/i.test(file.name),content=csv?parseCsv(source):JSON.parse(source);
    const steps=Array.isArray(content)?content:content.steps;
    if(!Array.isArray(steps)||steps.length>MAX_STEPS) throw Error('Mỗi tuyến tối đa 24 bước.');
    const prepared=steps.map((step,i)=>{
      const uid=parseUID(step.uid);
      const card=cards.find(card=>card.id===step.rfidId)??cards.find(card=>card.uid===uid);
      const action=Number(step.action);
      if(!card||!Object.hasOwn(actions,action)||step.sequence!==undefined&&Number(step.sequence)!==i+1) throw Error('Bước '+(i+1)+' có thứ tự, RFID hoặc Action lỗi.');
      return {sequence:i+1,rfidId:card.id,uid:card.uid,action,note:String(step.note??'').slice(0,500)};
    });
    mark({...route,steps:prepared});
  });
  function drawPreview(rows,gx,when) {
    preview={rows,gx};
    q('#route-preview-panel').hidden=false;
    q('#preview-state').textContent=when?'Đọc PLC: '+shortDate(when):'Xem trước trên server. Ô chưa xác nhận giữ nguyên.';
    const label=value=>value?value.join(' / '):'—';
    q('#preview-table').innerHTML=table(['Bước','Thẻ','UID Decimal','UID HEX','Low','High','Địa chỉ RFID','Địa chỉ Action',
      'Server UID','Server Action','Word PLC dự kiến','PLC UID','PLC Action','Đối chiếu'],rows.map(row=>[
      val(row.sequence),val(row.cardNumber),val(row.uid),e(row.hex),val(row.low),val(row.high),e(row.rfidAddress),e(row.actionAddress),
      val(row.serverRfid),val(row.serverAction),e(label(row.rfidWords)+' · '+label(row.actionWords)),val(row.plcRfid),val(row.plcAction),
      badge(row.status,row.status==='Match'?'green':row.status==='Mismatch'?'red':'gray')
    ]));
    q('#route-preview-panel').scrollIntoView({block:'nearest'});
  }
  bind('route-preview',()=>{
    if(!route) return;
    const rows=generatePlcPreview(validation().steps,mapping());
    drawPreview(rows,gxPreview(rows),null);
  });
  bind('route-readback',async()=>{
    if(!route||dirty()||!get('previewVehicle').value) throw Error('Lưu tuyến và chọn AGV để đọc đối chiếu.');
    const result=await ctx.api(routePath(route.id)+'/preview','POST',{vehicle:get('previewVehicle').value});
    drawPreview(result.rows,result.gx,result.readbackAt);
  });
  bind('route-mock',async()=>{
    if(!route||dirty()) throw Error('Cần công bố phiên bản đã lưu trước khi thử Mock.');
    const result=await ctx.api(routePath(route.id)+'/mock-transfer','POST',{revision:route.revision,scenario:get('mockScenario').value});
    q('#preview-state').textContent='Mock · '+result.status+' · '+result.phases.join(' → ');
    if(result.rows) drawPreview(result.rows,gxPreview(result.rows),null);
    q('#preview-state').textContent='Mock · '+result.status+' · '+result.phases.join(' → ');
  });
  bind('preview-json',()=>preview&&download(route.name+'-PLC.json',json(preview.rows)));
  bind('preview-csv',()=>preview&&download(route.name+'-PLC.csv',encodeCsv(['sequence','cardNumber','uid','hex','low','high','rfidAddress',
    'action','actionAddress','serverRfid','serverAction','plcRfid','plcAction','status'],preview.rows),'text/csv'));
  bind('preview-gx',()=>preview&&download(route.name+'-GX-Works3.txt',preview.gx,'text/plain'));
  bind('route-play',()=>{
    if(!route) return;
    const check=validation();
    if(check.issues.some(issue=>['graph','path','layout','foreign','binding'].includes(issue.code))) throw Error('Kiểm tra graph trước khi mô phỏng.');
    programMap.simulate(check.paths);
  });
  function showCompare() {
    const items=[route,...compared.values()].filter(Boolean);
    const size=Math.max(0,...items.map(item=>item.steps.length));
    q('#route-comparison').innerHTML=items.length<2?'':table(['Bước',...items.map(item=>e(item.name))],
      Array.from({length:size},(_,i)=>[e(i+1),...items.map(item=>item.steps[i]?e(item.steps[i].uid+' / '+item.steps[i].action):'—')]));
  }
  bind('route-compare',async()=>{
    const id=get('compare').value;
    if(!id||compared.size>=5) return;
    compared.set(id,await ctx.api(routePath(id)));showCompare();
  });
  bind('route-clear-compare',()=>{compared.clear();showCompare();});
  bind('route-audit',async()=>{
    const rows=await ctx.api('/programming/audit');
    q('#route-audit-log').innerHTML=table(['Thời gian','Tuyến','Người thực hiện','Sự kiện','Chi tiết'],
      rows.map(row=>[e(shortDate(row.createdAt)),val(row.routeId),e(row.actor),e(row.event),e(JSON.stringify(row.details))]));
  });
  function populateVehicles() {
    const field=get('previewVehicle');
    previewVehicle=field.value;
    const options=option('','Chọn AGV theo nhà máy')+state.vehicles.filter(vehicle=>vehicle.source==='plc')
      .map(vehicle=>option(vehicle.id,vehicle.name)).join('');
    if(field.dataset.options!==options) {
      field.innerHTML=options;field.dataset.options=options;field.value=previewVehicle;
    }
  }
  populateVehicles();void ctx.run(load);
  return {update(next){const changed=next.revision!==state.revision;
    const referenceChanged=next.drawing?.id!==state.drawing?.id;
    state=next;populateVehicles();if(referenceChanged) renderEditor();
    if(changed){programMap.updateModel(next.layout);renderEditor();void ctx.run(refreshCards);}},isDirty:dirty,
    dispose(){dead=true;programMap.dispose();}};
}
