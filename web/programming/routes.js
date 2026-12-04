import {escape as e,option,panel,table,badge,shortDate} from '../ui.js';
import {actions,encodeCsv,formatUID,groups,MAX_STEPS,parseCsv,parseUID,routeName} from './model.js';
import {ACTION_START,RFID_START,generatePlcPreview,gxPreview,stepAddress} from './encoder.js';
import {validateRoute} from './validation.js';
import {mountProgrammingMap} from './map.js';
import {createRfidPopover} from './rfid-popover.js';
import {actionOptions,download} from './rfid.js';

const btn=(id,label,primary=false)=>'<button id="'+id+'" type="button"'+(primary?' class="primary"':'')+'>'+label+'</button>';
const slot=id=>'<div id="'+id+'"></div>';
const body=html=>'<div class="panel-body">'+html+'</div>';
const select=(name,label,opts)=>'<label>'+label+'<select name="'+name+'">'+opts+'</select></label>';
const input=(name,label,extra='')=>'<label>'+label+'<input name="'+name+'" '+extra+'></label>';
const json=value=>JSON.stringify(value,null,2);
const val=value=>e(value??'—');
const statusNames={draft:'Chưa sử dụng',published:'Đang dùng',archived:'Lưu trữ'};
const routePath=id=>'/programming/route/'+encodeURIComponent(id);
export function mountRoutePage(host,ctx) {
  const edit=ctx.can('engineer'),publish=ctx.can('route_publish');
  let state=ctx.state,model={routes:[],mappings:{}},cards=[],route,clean='',selected,insertAt=-1;
  let dead=false,version=0,undo=[],redo=[],preview,dragIndex,previewVehicle='',saving=false;
  const enabled=button=>edit?button:'';
  host.innerHTML='<div class="map-workspace route-workspace">'+
    '<section class="panel route-toolbar"><h1>Lập trình tuyến đường</h1><div class="route-toolbar-controls">'+
    '<div class="route-toolbar-group route-selectors">'+
    select('group','Nhóm tuyến',Object.entries(groups).map(([id,item])=>option(id,item.label)).join(''))+
    select('route','Số tuyến','')+'</div><div class="route-toolbar-group">'+enabled(btn('route-new','Tạo tuyến')+btn('route-copy','Sao chép')+
      btn('route-save','Lưu tuyến',true)+btn('route-undo','Hoàn tác')+btn('route-redo','Làm lại'))+
    btn('route-check','Kiểm tra')+btn('route-preview','PLC Preview')+'</div><div class="route-toolbar-group">'+
    btn('route-play','Chạy mô phỏng')+btn('route-pause','Tạm dừng')+btn('route-stop','Dừng')+
    '<label>Tốc độ (m/s)<input type="number" name="simSpeed" min="0.05" max="20" step="any" value="1"></label></div>'+
    '<output id="route-sim-status" aria-live="polite"></output></div></section>'+
    panel('Mặt bằng và thứ tự RFID','map',slot('route-map'),'','map-panel')+'</div>'+
    '<details class="panel route-editor"><summary>Bảng lập trình · tối đa 24 bước</summary><div class="panel-body">'+
    '<div class="form-grid">'+input('name','Tên tuyến','maxlength="100"')+input('description','Mô tả','maxlength="500"')+
    input('selectorValue','Giá trị chọn tuyến','type="number" min="0" max="65535"')+
    enabled(select('card','RFID cho bước mới','')+
      btn('route-add-step','Thêm bước',true)+btn('route-insert-step','Chèn trước dòng chọn')+btn('route-use-layout','Dùng layout hiện tại')+btn('route-rebind','Đối chiếu lại UID')+
      btn('route-reverse','Đảo thứ tự')+btn('route-import','Nhập CSV / JSON')+'<input type="file" id="route-file" accept=".csv,.json" hidden>')+
    '<label><input type="checkbox" name="technical" checked> Hiện cột kỹ thuật</label>'+
    btn('route-json','Xuất JSON')+btn('route-csv','Xuất CSV')+'</div><p id="route-status"></p>'+
    slot('route-problems')+slot('route-steps')+'</div></details>'+
    panel('PLC Mapping theo nhóm','plc',body('<form id="mapping-form" class="form-grid"><fieldset class="program-fields" '+(edit?'':'disabled')+'>'+
      input('selectorDevice','Thanh ghi chọn tuyến','placeholder="Chưa xác nhận"')+
      select('wordOrder','Thứ tự word',option('','Chưa xác nhận')+option('low-high','Low Word First')+option('high-low','High Word First'))+
      select('actionType','Kiểu Action',option('','Chưa xác nhận')+option('UINT16')+option('UINT32'))+
      select('unused','Bước trống',option('','Chưa xác nhận')+option('preserve','Giữ nguyên')+option('value','Giá trị do kỹ sư xác nhận'))+
      input('unusedRfid','UID bước trống','placeholder="Decimal / HEX"')+
      input('unusedAction','Action bước trống','placeholder="Decimal / HEX"')+
      input('activeGroupValue','Mã nhóm đang thực hiện','type="number" min="0" max="65535"')+
      input('termination','Cơ chế kết thúc đã xác nhận','maxlength="500"')+
      enabled(btn('mapping-proposal','Điền cấu hình đề xuất')+'<button class="primary" type="submit">Lưu Mapping</button>')+
      '</fieldset><p class="muted">RFID UINT32 từ D'+RFID_START+' · Action từ D'+ACTION_START+' · '+MAX_STEPS+
      ' bước · 2 word mỗi bước. Đối chiếu Word Order, kiểu Action và cách kết thúc tuyến trên PLC thử trước khi lưu.</p></form>'))+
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
  const routeKey=item=>json(item?{name:item.name,description:item.description,layoutVersion:item.layoutVersion,
    selectorValue:item.selectorValue,steps:item.steps}:null);
  const currentKey=()=>routeKey(route);
  const dirty=()=>currentKey()!==clean&&Boolean(route);
  const mapHost=q('#route-map');
  const programMap=mountProgrammingMap(mapHost,state.layout,{directions:true,touchPan:true,onSelect:card=>{
    choose(card);highlightRows();
    openCardPopover(card);
  },onPoint:()=>closeCardPopover()});
  const popover=createRfidPopover(mapHost);
  let popoverCard,popoverBody;
  function closeCardPopover() {
    popover.close();popoverCard=popoverBody=undefined;
  }
  function openCardPopover(card) {
    popoverCard=card;
    popoverBody=document.createElement('div');
    popoverBody.className='rfid-popover-content';
    renderCardPopover();
    popover.show(popoverBody,card.name,()=>programMap.cardAnchor(card.id),
      popoverBody.querySelector('select:not(:disabled),button'));
  }
  function renderCardPopover() {
    if(!popoverBody) return;
    const card=popoverCard;
    const action=popoverBody.querySelector('[data-new-action]')?.value??'';
    const scroll=popoverBody.querySelector('.rfid-step-list')?.scrollTop??0;
    const full=route?.steps.length>=MAX_STEPS;
    const insert=Boolean(route?.steps[insertAt]);
    const matches=route?.steps.flatMap((step,i)=>step.rfidId===card.id?[[step,i]]:[])??[];
    const newOptions=option('','Chọn chức năng')+actionOptions();
    popoverBody.innerHTML='<strong>'+e(card.name)+'</strong><span class="muted">UID UINT32 · '+e(formatUID(card.uid))+'</span>'+
      '<p>'+e(route?.name??'Chưa chọn tuyến')+(dirty()?' · Chưa lưu':'')+'</p>'+
      '<div class="rfid-step-list">'+(matches.length?matches.map(([step,i])=>
        '<div class="rfid-step-item'+(i===insertAt?' route-row-selected':'')+'">'+
        '<button type="button" data-pop-step="'+i+'">Bước '+(i+1)+'</button>'+
        (edit?'<label>Action Code<select aria-label="Chức năng bước '+(i+1)+'" data-pop-action="'+i+'">'+newOptions+'</select></label>'+
        '<div class="route-card-popover-buttons"><button type="button" data-pop-copy="'+i+'"'+(full?' disabled':'')+
        '>Sao chép</button><button type="button" data-pop-remove="'+i+'">Xóa</button></div>':
        '<span>'+e(step.action&&actions[step.action]?step.action+' · '+actions[step.action].name:'Chưa có Action Code')+'</span>')+'</div>').join(''):
        '<p class="muted">RFID chưa được dùng trong tuyến này.</p>')+'</div>'+
      (edit?'<p>'+(full?'Đã đủ '+MAX_STEPS+' bước.':route?'Bước tiếp theo · '+(route.steps.length+1):'Chọn hoặc tạo tuyến trước khi thêm bước.')+'</p>'+
      '<label>Chức năng bước mới<select data-new-action'+(!route||full?' disabled':'')+'>'+newOptions+'</select></label>'+
      '<div class="route-card-popover-buttons">'+btn('route-card-add','Thêm bước',true)+btn('route-card-insert','Chèn trước bước chọn')+
      btn('route-card-after','Chèn sau bước chọn')+'</div>':'')+btn('route-card-cancel','Đóng');
    popoverBody.querySelector('#route-card-cancel').onclick=()=>{
      popover.close({focus:true});popoverBody=popoverCard=undefined;
    };
    if(!edit) {
      popoverBody.onclick=event=>{
        const index=event.target.closest('[data-pop-step]')?.dataset.popStep;
        if(index!==undefined) {selectRow(Number(index));renderCardPopover();}
      };
      return;
    }
    for(const [step,i] of matches) popoverBody.querySelector('[data-pop-action="'+i+'"]').value=step.action??'';
    popoverBody.querySelector('.rfid-step-list').scrollTop=scroll;
    const field=popoverBody.querySelector('[data-new-action]');
    field.value=action;
    const add=popoverBody.querySelector('#route-card-add'),before=popoverBody.querySelector('#route-card-insert'),
      after=popoverBody.querySelector('#route-card-after');
    function updateButtons() {
      add.disabled=!route||full||!Object.hasOwn(actions,field.value);
      before.disabled=after.disabled=add.disabled||!insert;
    }
    updateButtons();
    popoverBody.onchange=event=>{
      if(event.target===field) {updateButtons();return;}
      const index=Number(event.target.dataset.popAction);
      if(!route?.steps[index]) return;
      changeStep(index,{action:event.target.value?Number(event.target.value):null});
    };
    popoverBody.onclick=event=>void ctx.run(()=>{
      const button=event.target.closest('button');
      if(!button) return;
      const {popStep,popCopy,popRemove}=button.dataset;
      if(popStep!==undefined) {selectRow(Number(popStep));renderCardPopover();}
      else if(popCopy!==undefined) addStep(Number(popCopy)+1,route.steps[Number(popCopy)]);
      else if(popRemove!==undefined) removeStep(Number(popRemove));
      else if([add,before,after].includes(button)&&!button.disabled) {
        const index=button===add?route.steps.length:insertAt+Number(button===after);
        const action=Number(field.value);
        field.value='';
        addStep(index,{rfidId:card.id,action});
      }
    });
  }
  const compared=new Map();
  const validation=()=>route?validateRoute(route,state.layout,state.revision,cards,mapping(),{preview:true}):{issues:[],steps:[],paths:[]};
  const snapshot=()=>structuredClone(route);
  function checkChange() {return !dirty()||confirm('Bỏ thay đổi tuyến chưa lưu?');}
  function mark(next) {
    if(!edit||!route) return;
    undo.push(snapshot());if(undo.length>40) undo.shift();
    redo=[];route=next;preview=undefined;renderEditor();
  }
  function choose(card) {
    selected=card?.id;if(get('card'))get('card').value=selected??'';programMap.select(selected);
  }
  function syncSelectors() {
    const items=model.routes.filter(item=>item.group===group()),id=route?.id;
    const field=get('route');
    field.innerHTML=items.length?items.map(item=>option(item.id,item.name)).join(''):option('','Chưa có tuyến');
    field.disabled=!items.length;
    if(items.some(item=>item.id===id)) field.value=id;
    get('compare').innerHTML=option('','Chọn tuyến')+model.routes.filter(item=>item.id!==id).map(item=>option(item.id,item.name)).join('');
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
    programMap.route(check.steps,check.previewPaths);q('#route-sim-status').textContent='';
    const persisted=route.publishedVersion?(' · Đang dùng v'+route.publishedVersion):' · Chưa có phiên bản hợp lệ';
    q('#route-status').textContent=route.name+' · '+route.steps.length+'/24 bước · Layout r'+route.layoutVersion+
      ' · Phiên bản v'+route.revision+persisted+(dirty()?' · Chưa lưu':'');
    for(const key of ['name','description','selectorValue']) {
      const field=get(key);
      if(field!==document.activeElement) field.value=route[key]??'';
      field.readOnly=!edit||key==='selectorValue'&&route.group==='route';
    }
    const issueGroups=new Map();
    for(const item of check.issues){const key=item.severity+'/'+item.code;if(!issueGroups.has(key))issueGroups.set(key,[]);issueGroups.get(key).push(item);}
    const errors=check.issues.filter(item=>item.severity==='error').length;
    const problems=q('#route-problems'),wasOpen=problems.querySelector('details')?.open;
    problems.innerHTML=check.issues.length?'<details'+(wasOpen?' open':'')+'><summary>'+errors+' lỗi · '+(check.issues.length-errors)+
      ' cảnh báo</summary><ul class="route-checks">'+[...issueGroups.values()].map(items=>'<li class="'+
        (items[0].severity==='error'?'tone-red':'tone-amber')+'">'+items.length+' · '+e(items[0].message)+' '+
        items.filter(item=>item.step).map(item=>'<button type="button" data-jump-step="'+(item.step-1)+'">Bước '+item.step+'</button>').join('')+'</li>').join('')+
      '</ul></details>':'<p class="muted">Không có lỗi hoặc cảnh báo.</p>';
    const stepHost=q('#route-steps'),scroll=stepHost.scrollTop,side=stepHost.scrollLeft,technical=get('technical').checked;
    stepHost.innerHTML=table(['STT','Tên RFID',...(technical?['UID UINT32','Action Code']:[]),'Action Name',
      ...(technical?['Địa chỉ RFID','Địa chỉ Action']:[]),'Ghi chú','Thao tác'],check.steps.map((step,i)=>{
      const address=stepAddress(i),choices=check.choices[i+1]??[],factor=state.layout.cad?.unit==='m'?1:.001;
      const action=edit?'<select aria-label="Chức năng bước '+(i+1)+'" data-action="'+i+'">'+option('','Chọn chức năng')+actionOptions()+'</select>':val(actions[step.action]?.name);
      const card=edit?'<select aria-label="RFID bước '+(i+1)+'" data-rfid="'+i+'">'+cards.map(item=>option(item.id,item.name)).join('')+'</select>':val(step.name);
      const geometry=i&&choices.length&&(choices.length>1||check.issues.some(item=>item.step===i+1&&item.code==='choice'))?
        '<label>Đường line<select aria-label="Đường line bước '+(i+1)+'" data-path="'+i+'"'+(edit?'':' disabled')+'>'+
        option('','Xác nhận đường line')+choices.map((path,k)=>option(path.id,(k===0?'Ngắn nhất':'Đường '+(k+1))+' · '+(path.length*factor).toFixed(2)+' m')).join('')+'</select></label>':'';
      return ['<button type="button" data-step="'+i+'">'+(i+1)+'</button>',card,
        ...(technical?[val(step.uid),val(step.action)]:[]),action,
        ...(technical?['D'+address.rfid+'–D'+(address.rfid+1),'D'+address.action+(mapping().actionType==='UINT32'?'–D'+(address.action+1):'')]:[]),
        edit?'<input aria-label="Ghi chú bước '+(i+1)+'" data-note="'+i+'" value="'+e(step.note)+'" maxlength="500">':e(step.note),
        geometry+(edit?'<button type="button" data-step-copy="'+i+'">Sao chép</button><button type="button" data-step-del="'+i+'">Xóa</button>':'')];
    }),'Tuyến chưa có bước RFID.');
    stepHost.scrollTop=scroll;stepHost.scrollLeft=side;
    for(const [i,tr] of [...stepHost.querySelectorAll('tbody tr')].entries()) {
      tr.dataset.index=i;if(edit)tr.draggable=true;
      if(check.issues.some(problem=>problem.step===i+1&&problem.severity==='error')) tr.classList.add('route-row-invalid');
      for(const [field,key] of [['[data-action]','action'],['[data-rfid]','rfidId'],['[data-path]','pathKey']]) {
        const input=tr.querySelector(field);if(input)input.value=route.steps[i][key]??'';
      }
    }
    highlightRows();
    if(popover.open()) renderCardPopover();
    for(const [id,value] of [['route-undo',!undo.length],['route-redo',!redo.length],['route-save',saving],
      ['route-insert-step',insertAt<0]]) {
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
        edit?'<button type="button" data-restore-route="'+item.version+'">Khôi phục</button>':'']),'Chưa có phiên bản.');
  }
  function adopt(item) {
    closeCardPopover();
    route=item;clean=currentKey();undo=[];redo=[];insertAt=-1;preview=undefined;
    q('#route-preview-panel').hidden=true;
    if(item) get('group').value=item.group;
    syncSelectors();renderMapping();
    if(item) renderEditor();
    else {
      programMap.route([],[]);
      q('#route-status').textContent='Nhóm chưa có tuyến.';
      for(const selector of ['#route-steps','#route-problems','#route-versions','#route-sim-status']) q(selector).replaceChildren();
    }
  }
  async function open(id) {
    if(!id) return;
    const seq=++version,item=await ctx.api(routePath(id));
    if(dead||seq!==version) return;
    adopt(item);await history();
  }
  async function refreshLists() {
    model=await ctx.api('/programming');
    if(!dead) syncSelectors();
  }
  async function load() {
    const [newModel,newCards]=await Promise.all([ctx.api('/programming'),ctx.api('/rfids')]);
    if(dead) return;
    model=newModel;cards=newCards;programMap.cards(cards);
    if(get('card'))get('card').innerHTML=option('','Chọn RFID')+cards.map(card=>option(card.id,'#'+card.cardNumber+' '+card.name+' · '+card.uid)).join('');
    syncSelectors();
    const initial=model.routes.find(item=>item.group==='route');
    if(initial) await open(initial.id);
  }
  async function refreshCards() {
    const [latest,catalog]=await Promise.all([ctx.api('/rfids'),ctx.api('/programming')]);
    if(dead) return;
    model=catalog;
    closeCardPopover();
    cards=latest;programMap.cards(cards);
    if(get('card'))get('card').innerHTML=option('','Chọn RFID')+cards.map(card=>option(card.id,'#'+card.cardNumber+' '+card.name+' · '+card.uid)).join('');
    choose(cards.find(card=>card.id===selected));
    const current=catalog.routes.find(item=>item.id===route?.id);
    if(current&&current.revision>route.revision&&!dirty()&&!saving) await open(current.id);
    else {syncSelectors();renderEditor();}
  }
  get('group').onchange=()=>void ctx.run(async()=>{
    if(!checkChange()){get('group').value=route?.group??'route';return;}
    syncSelectors();
    if(get('route').value) await open(get('route').value);
    else {version++;adopt();}
  });
  get('route').onchange=()=>void ctx.run(async()=>{
    if(!checkChange()){get('route').value=route.id;return;}
    await open(get('route').value);
  });
  for(const name of ['name','description','selectorValue']) get(name).onchange=()=>{
    if(!route||!edit) return;
    const raw=get(name).value;
    mark({...route,[name]:name==='selectorValue'?(raw===''?null:Number(raw)):raw});
  };
  function adjustSteps(next) {
    const prior=new Map(route.steps.map((item,i)=>[item,route.steps[i-1]?.rfidId]));
    return next.map((item,i)=>({...item,sequence:i+1,pathKey:i&&prior.get(item)===next[i-1]?.rfidId?item.pathKey:null}));
  }
  function addStep(index=route?.steps.length,copy) {
    const card=copy?cards.find(item=>item.id===copy.rfidId):currentCard();
    if(!route||!card) throw Error('Chọn RFID cho bước mới.');
    if(route.steps.length>=MAX_STEPS) throw Error('Đã đủ 24 bước.');
    const entry={rfidId:card.id,uid:card.uid,action:copy?.action??null,note:copy?.note??'',pathKey:null};
    insertAt=index;mark({...route,steps:adjustSteps([...route.steps.slice(0,index),entry,...route.steps.slice(index)])});
  }
  function changeStep(index,change,resetFollowing=false) {
    mark({...route,steps:route.steps.map((step,i)=>i===index?{...step,...change}:
      resetFollowing&&i===index+1?{...step,pathKey:null}:step)});
  }
  function removeStep(index) {
    if(!route?.steps[index]) return;
    insertAt=insertAt===index?-1:insertAt>index?insertAt-1:insertAt;
    mark({...route,steps:adjustSteps(route.steps.filter((_,i)=>i!==index))});
  }
  function highlightRows() {
    for(const row of q('#route-steps').querySelectorAll('tr[data-index]')) {
      const i=Number(row.dataset.index);row.classList.toggle('route-row-selected',i===insertAt||Boolean(selected&&route?.steps[i]?.rfidId===selected));
    }
    const choices=route&&insertAt>=1?validation().choices[insertAt+1]:[];
    programMap.candidates(choices?.length>1?choices.map(path=>path.points):[]);
  }
  function selectRow(i,jump=false) {
    if(!route?.steps[i]) return;
    insertAt=i;choose(cards.find(card=>card.id===route.steps[i].rfidId));highlightRows();
    if(jump) q('#route-steps').querySelector('tr[data-index="'+i+'"]')?.scrollIntoView({block:'nearest'});
  }
  bind('route-add-step',()=>addStep());
  bind('route-insert-step',()=>addStep(Math.max(0,insertAt)));
  get('card')?.addEventListener('change',()=>{choose(cards.find(card=>card.id===get('card').value));highlightRows();});
  get('technical').addEventListener('change',renderEditor);
  bind('route-undo',()=>{if(undo.length){redo.push(snapshot());route=undo.pop();preview=undefined;renderEditor();}});
  bind('route-redo',()=>{if(redo.length){undo.push(snapshot());route=redo.pop();preview=undefined;renderEditor();}});
  bind('route-use-layout',()=>mark({...route,layoutVersion:state.revision}));
  bind('route-rebind',()=>{
    if(!route) return;
    const byId=new Map(cards.map(card=>[card.id,card]));
    const steps=route.steps.map(step=>{
      const card=byId.get(step.rfidId);
      return card&&card.uid!==step.uid?{...step,uid:card.uid}:step;
    });
    const changes=steps.flatMap((step,i)=>step===route.steps[i]?[]:[(i+1)+' ('+route.steps[i].uid+' → '+step.uid+')']);
    if(!changes.length) {ctx.notify('UID khớp với các RFID hiện có.');return;}
    if(confirm('Cập nhật UID theo ID thẻ tại các bước '+changes.join(', ')+'?')) mark({...route,steps});
  });
  bind('route-reverse',()=>{
    if(!route?.steps.length) return;
    if(confirm('Đảo tuyến và yêu cầu chọn lại chức năng ở từng bước?')) {
      mark({...route,steps:[...route.steps].reverse().map((step,index)=>({...step,sequence:index+1,action:null,pathKey:null}))});
      ctx.notify('Đã đảo thứ tự. Chọn lại Action cho từng bước.');
    }
  });
  q('#route-problems').onclick=event=>{const value=event.target.dataset.jumpStep;if(value!==undefined)selectRow(Number(value),true);};
  const stepsTable=q('#route-steps');
  stepsTable.onclick=event=>void ctx.run(()=>{
    if(!route)return;
    const button=event.target.closest('button');if(!button)return;
    if(button.dataset.step!==undefined)selectRow(Number(button.dataset.step));
    if(edit&&button.dataset.stepCopy!==undefined){const i=Number(button.dataset.stepCopy);addStep(i+1,route.steps[i]);}
    if(edit&&button.dataset.stepDel!==undefined) removeStep(Number(button.dataset.stepDel));
  });
  stepsTable.onchange=event=>{
    const {action,note,rfid,path}=event.target.dataset;
    if(!edit||(action??note??rfid??path)===undefined||!route)return;
    const index=Number(action??note??rfid??path),value=event.target.value,card=cards.find(item=>item.id===value);
    const change=action!==undefined?{action:value?Number(value):null}:note!==undefined?{note:value}:
      path!==undefined?{pathKey:value||null}:card?{rfidId:card.id,uid:card.uid,pathKey:null}:{};
    if(card&&rfid!==undefined) choose(card);
    changeStep(index,change,rfid!==undefined);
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
      mark({...route,steps:adjustSteps(steps)});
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
    if(!route||saving) return;
    const id=route.id,original=currentKey();
    saving=true;q('#route-save').disabled=true;
    try {
      const result=await ctx.api(routePath(id),'PUT',route);
      await refreshLists();
      if(dead||route?.id!==id) return;
      const saved=result.route;
      if(currentKey()===original) adopt(saved);
      else {
        route={...route,revision:saved.revision,publishedVersion:saved.publishedVersion,status:saved.status};
        clean=routeKey(saved);undo=[];redo=[];
      }
      await history();
      const active=saved.publishedVersion?' Đang dùng v'+saved.publishedVersion+'.':' Chưa có phiên bản đang dùng.';
      const valid=result.validation.canSavePayload;
      const errors=result.validation.issues.filter(issue=>issue.severity==='error').map(issue=>
        (issue.step?'Bước '+issue.step+' · ':'')+issue.message);
      ctx.notify(valid?(result.validation.geometryVerified?'Đã lưu tuyến.':'Đã lưu dữ liệu tuyến. Cần xác nhận hình học trước khi vận hành AGV.')+active:
        'Đã lưu bản sửa có lỗi.'+active+' '+errors.join(' '),!valid);
    } finally {saving=false;if(!dead) renderEditor();}
  });
  bind('route-check',async()=>{
    if(!route) return;
    if(!dirty()) await ctx.api(routePath(route.id)+'/validate','POST');
    const check=validation();
    ctx.notify(check.canPublish?'Tuyến hợp lệ và có thể đưa vào sử dụng khi lưu.':check.issues[0]?.message,!check.canPublish);
    q('.route-editor').open=true;
    q('#route-problems').scrollIntoView({block:'nearest'});
  });
  bind('mapping-proposal',()=>{
    const fields=q('#mapping-form').elements;
    for(const [name,value] of Object.entries({wordOrder:'low-high',actionType:'UINT32',unused:'value'})) {
      if(fields[name].value==='') fields[name].value=value;
    }
    if(fields.unused.value==='value') for(const name of ['unusedRfid','unusedAction']) {
      if(fields[name].value==='') fields[name].value='0';
    }
    ctx.notify('Đã điền đề xuất vào biểu mẫu. Kiểm tra với PLC trước khi lưu Mapping.');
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
    if(!saved||!route||!checkChange()||!confirm('Khôi phục và lưu thành phiên bản mới?')) return;
    const result=await ctx.api(routePath(route.id)+'/restore/'+saved,'POST',{revision:route.revision});
    await refreshLists();adopt(result);await history();
    ctx.notify(result.status==='published'?'Đã khôi phục và đưa tuyến vào sử dụng.':'Đã lưu phiên bản khôi phục để kiểm tra lỗi.',
      result.status!=='published');
  });
  const exported=()=>({...route,steps:validation().steps});
  bind('route-json',()=>route&&download(route.name+'.json',json(exported())));
  bind('route-csv',()=>route&&download(route.name+'.csv',encodeCsv(['sequence','rfidId','cardNumber','uid','action','note','pathKey'],exported().steps),'text/csv'));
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
      const action=step.action==null||step.action===''?null:Number(step.action);
      if(!card||action!==null&&!Object.hasOwn(actions,action)||step.sequence!==undefined&&Number(step.sequence)!==i+1) throw Error('Bước '+(i+1)+' có thứ tự, RFID hoặc Action lỗi.');
      return {sequence:i+1,rfidId:card.id,uid:card.uid,action,note:String(step.note??'').slice(0,500),pathKey:step.pathKey||null};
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
    if(!route||dirty()) throw Error('Cần lưu một phiên bản hợp lệ trước khi thử Mock.');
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
    if(!check.canSimulate) throw Error('Xác nhận hình học và Action của các bước trước khi mô phỏng.');
    if(!get('simSpeed').reportValidity()) return;
    programMap.simulate(check.previewLegs,Number(get('simSpeed').value),sequence=>{
      const step=check.steps[sequence-1];
      q('#route-sim-status').textContent=step?'Bước '+sequence+' · '+step.name+' · '+step.action+' '+actions[step.action].name:'';
    });
  });
  bind('route-pause',()=>programMap.pause());
  bind('route-stop',()=>{programMap.stop();q('#route-sim-status').textContent='';});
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
  return {update(next){
    const layoutChanged=next.revision!==state.revision;
    const cardsChanged=next.rfidRevision!==state.rfidRevision;
    state=next;populateVehicles();
    if(layoutChanged) {programMap.updateModel(next.layout);renderEditor();}
    if(layoutChanged||cardsChanged) void ctx.run(refreshCards);
  },isDirty:dirty,
    dispose(){dead=true;closeCardPopover();programMap.dispose();}};
}
