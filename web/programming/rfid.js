import {escape as e,option,panel,table,badge} from '../ui.js';
import {navTypes} from '../cad/navigation.js';
import {makeDrawing} from '../cad/model.js';
import {actions,encodeCsv,formatUID,parseCsv,parseUID} from './model.js';
import {mountProgrammingMap} from './map.js';
import {watchDrawing} from '../cad/drawing-page.js';

const columns=['id','cardNumber','name','uid','x','y','heading','layer','type','notes','active'];
export function download(name,content,type='application/json') {
  const url=URL.createObjectURL(new Blob([content],{type}));
  const link=document.createElement('a');
  link.href=url;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function actionOptions() {
  return Object.entries(actions).map(([code,item])=>option(code,code+' · '+item.icon+' '+item.name)).join('');
}
const textInput=(name,label,extra='')=>'<label>'+label+'<input name="'+name+'" '+extra+'></label>';
export function mountRfidPage(host,ctx) {
  const edit=ctx.can('engineer');
  const layout=makeDrawing(ctx.state.layout);
  const layerOptions=layout.cad.layers.map(layer=>option(layer.id,layer.name)).join('');
  host.innerHTML='<div class="program-grid">'+panel('Mặt bằng RFID','map','<div id="rfid-map"></div>')+
    panel('Thuộc tính RFID','edit','<div class="panel-body"><form id="rfid-form" class="form-grid"><fieldset '+(edit?'':'disabled')+
    ' class="program-fields">'+textInput('cardNumber','Số thẻ','type="number" min="1" required')+
    textInput('name','Tên thẻ','required maxlength="100"')+textInput('uid','UID Decimal / HEX','required')+
    textInput('x','X bản đồ','type="number" step="any" required')+textInput('y','Y bản đồ','type="number" step="any" required')+
    textInput('heading','Góc hướng','type="number" step="any" min="-360" max="360"')+
    '<label>Layer<select name="layer">'+layerOptions+'</select></label><label>Loại điểm<select name="type">'+
    Object.entries(navTypes).filter(([key])=>key!=='call').map(([key,label])=>option(key,label)).join('')+'</select></label>'+
    textInput('notes','Ghi chú','maxlength="500"')+'<label class="inline-checks"><input type="checkbox" name="active" checked>Hoạt động</label>'+
    (edit?'<div class="program-actions"><button class="primary" type="submit">Lưu RFID</button><button id="rfid-new" type="button">Thẻ mới</button>'+
      '<button id="rfid-copy" type="button">Sao chép</button><button id="rfid-undo" type="button">Hoàn tác</button>'+
      '<button id="rfid-redo" type="button">Làm lại</button><label><input id="rfid-place" type="checkbox"> Đặt RFID trên bản đồ</label>'+
      '<button id="rfid-cad" type="button">Đưa vào nháp CAD</button><button id="rfid-delete" type="button">Xóa</button></div>':'')+
    '</fieldset></form><p id="rfid-linked" class="muted"></p></div>')+'</div>'+
    panel('Danh mục RFID','agv','<div class="panel-body form-grid"><label>Tìm theo số, tên hoặc UID<input id="rfid-search"></label>'+
      '<button id="rfid-export-json">Xuất JSON</button><button id="rfid-export-csv">Xuất CSV</button>'+
      (edit?'<button id="rfid-import">Nhập JSON / CSV</button><input id="rfid-file" type="file" accept=".json,.csv" hidden>':'')+
      '</div><div id="rfid-table"></div>')+
    panel('Thư viện 14 chức năng','layers',table(['Mã','Biểu tượng','Tên','Mô tả'],Object.entries(actions).map(([code,item])=>
      [e(code),e(item.icon),e(item.name),e(item.description)])));
  const q=s=>host.querySelector(s);
  const form=q('#rfid-form');
  let cards=[],selected,dead=false,rev=ctx.state.revision,dirty=false;
  let undo=[],redo=[];
  const fields=()=>Object.fromEntries(new FormData(form));
  const snapshot=()=>({card:selected,data:{...fields(),active:form.elements.active.checked}});
  function record() {undo.push(snapshot());redo=[];}
  function apply(values) {
    for(const key of columns) {
      const input=form.elements.namedItem(key);
      if(!input) continue;
      if(key==='active') input.checked=Boolean(values[key]);
      else input.value=values[key]??'';
    }
  }
  const map=mountProgrammingMap(q('#rfid-map'),layout,{onSelect:card=>choose(card),placing:()=>edit&&q('#rfid-place').checked,
    onPoint:edit?p=>{
      if(!q('#rfid-place').checked) return;
      record();choose(undefined,false,true);dirty=true;
      form.elements.x.value=p.x.toFixed(5);form.elements.y.value=p.y.toFixed(5);
      form.elements.uid.focus();
    }:undefined,onDrag:edit?(card,value)=>{
    record();choose(card,false,true);dirty=true;
    form.elements.x.value=Number(value.x.toFixed(5));form.elements.y.value=Number(value.y.toFixed(5));
    map.preview(value);
  }:undefined});
  const drawing=watchDrawing(ctx,map);
  function choose(card,center=false,keepHistory=false) {
    if(!keepHistory) {undo=[];redo=[];}
    selected=card;dirty=false;
    map.select(card?.id);
    const place=q('#rfid-place'),continuous=place?.checked;
    form.reset();
    if(place) place.checked=continuous;
    const values=card??{cardNumber:Math.max(0,...cards.map(card=>card.cardNumber))+1,name:'',uid:'',x:0,y:0,
      heading:0,layer:'RFID',type:'rfid',notes:'',active:true};
    apply(values);
    q('#rfid-linked').textContent=card?.nodeId?'Điểm CAD công bố: '+card.nodeId:'Chưa gắn điểm CAD công bố.';
    if(edit) {q('#rfid-delete').disabled=!card;q('#rfid-cad').disabled=!card;}
    if(center&&card) map.center(card);
  }
  function render() {
    const term=q('#rfid-search').value.trim().toLocaleLowerCase('vi');
    const rows=cards.filter(card=>[card.cardNumber,card.name,card.uid,formatUID(card.uid,true)].some(value=>
      String(value).toLocaleLowerCase('vi').includes(term)));
    q('#rfid-table').innerHTML=table(['Số thẻ','Tên','UID','Layer','Trạng thái','CAD'],rows.map(card=>[
      '<button type="button" data-card="'+e(card.id)+'">'+e(card.cardNumber)+'</button>',e(card.name),e(card.uid),
      e(card.layer),badge(card.active?'Hoạt động':'Tạm tắt',card.active?'green':'gray'),e(card.nodeId??'—')
    ]),'Chưa có RFID phù hợp.');
  }
  async function load() {
    const rows=await ctx.api('/rfids');
    if(dead) return;
    cards=rows;map.cards(rows);render();
    choose(rows.find(card=>card.id===selected?.id));
  }
  q('#rfid-search').oninput=render;
  q('#rfid-table').onclick=event=>{
    const id=event.target.closest('[data-card]')?.dataset.card;
    const card=cards.find(card=>card.id===id);
    if(card) choose(card,true);
  };
  q('#rfid-export-json').onclick=()=>download(ctx.factory+'-rfid.json',JSON.stringify(cards,null,2));
  q('#rfid-export-csv').onclick=()=>download(ctx.factory+'-rfid.csv',encodeCsv(columns,cards),'text/csv;charset=utf-8');
  if(edit) {
    form.oninput=()=>{dirty=true;};
    ctx.form('rfid-form',async(data,element,fields)=>{
      const payload={...data,uid:parseUID(data.uid),cardNumber:Number(data.cardNumber),x:Number(data.x),y:Number(data.y),
        heading:Number(data.heading),active:fields.has('active'),updatedAt:selected?.updatedAt};
      if(!Number.isFinite(payload.uid)) throw Error('UID phải từ 0 đến 4294967295.');
      selected=await ctx.api('/rfids'+(selected?'/'+selected.id:''),selected?'PUT':'POST',payload);
      await load();ctx.notify('Đã lưu RFID.');
      if(q('#rfid-place').checked) choose();
    });
    q('#rfid-new').onclick=()=>choose();
    q('#rfid-copy').onclick=()=>{
      const values=fields();record();choose(undefined,false,true);
      apply({...values,active:true,uid:'',cardNumber:Math.max(0,...cards.map(card=>card.cardNumber))+1});
      dirty=true;form.elements.uid.focus();
    };
    for(const action of ['undo','redo']) q('#rfid-'+action).onclick=()=>{
      const [source,destination]=action==='undo'?[undo,redo]:[redo,undo];
      const value=source.pop();if(!value) return;
      destination.push(snapshot());
      choose(value.card,false,true);apply(value.data);dirty=true;
      if(selected) map.preview({id:selected.id,x:Number(value.data.x),y:Number(value.data.y)});
    };
    q('#rfid-cad').onclick=()=>void ctx.run(async()=>{
      if(!selected||dirty) throw Error('Lưu thuộc tính RFID trước khi đưa vào nháp CAD.');
      await ctx.api('/rfids/'+selected.id+'/cad-draft','POST');
      ctx.notify('Đã đưa RFID vào nháp chung. Mở Layout Editor để kiểm tra và công bố.');
    });
    q('#rfid-delete').onclick=()=>void ctx.run(async()=>{
      if(!selected||!confirm('Xóa thẻ '+selected.cardNumber+'?')) return;
      await ctx.api('/rfids/'+selected.id,'DELETE');selected=undefined;await load();
    });
    q('#rfid-import').onclick=()=>q('#rfid-file').click();
    q('#rfid-file').onchange=event=>void ctx.run(async()=>{
      const file=event.target.files[0];event.target.value='';
      if(!file||file.size>3500000) throw Error('Tệp RFID vượt giới hạn hoặc không tồn tại.');
      const source=await file.text();
      const rows=/\.csv$/i.test(file.name)?parseCsv(source):JSON.parse(source);
      if(!Array.isArray(rows)||!rows.length) throw Error('Cần danh sách RFID.');
      const items=rows.map(row=>({...row,id:cards.some(card=>card.id===row.id)?row.id:undefined,
        x:Number(row.x),y:Number(row.y),heading:Number(row.heading??0),active:row.active!==false&&row.active!=='false'}));
      await ctx.api('/rfids/import','POST',{items});await load();ctx.notify('Đã nhập RFID.');
    });
  }
  choose();void ctx.run(load);
  return {update(state){drawing.update(state.drawing);if(state.revision!==rev){rev=state.revision;map.updateModel(state.layout);void ctx.run(load);}},
    isDirty:()=>dirty,dispose(){dead=true;drawing.dispose();map.dispose();}};
}
