import {escape as e,shortDate} from '../ui.js';
import {makeDrawing} from './model.js';

const label={draft:'Nháp',published:'Công bố',archived:'Lưu trữ'};

export function installVersions(editor,commands) {
  const {ctx,q,button,editable,callbacks,layout,note}=editor;
  if(!editable) return;
  let published=editor.revision(),base=published,draft=0,hasDraft=false;
  let timer,loading=true,saving,busy=false,staleBase=false,conflict=false,list=[],savedAt,author,lastError;
  let hasOlder=false;
  q('.cad-menu').insertAdjacentHTML('afterbegin','<div class="cad-version-actions">'+
    button('SAVE','Lưu nháp')+button('PUBLISH','Công bố')+button('RELOADCAD','Tải lại bản vẽ')+'</div>');
  q('#cad-extra').insertAdjacentHTML('afterbegin','<section><h2>Phiên bản layout</h2><div id="cad-versions" class="cad-properties"></div></section>');
  const versions=q('#cad-versions');
  const tag=()=>({'If-Match':'"d'+draft+'"'});
  const writable=()=>!loading&&!busy&&!conflict&&!editor.isDead();
  const isConflict=error=>error.status===409&&/kỹ sư khác|dựa trên phiên bản cũ/i.test(error.message);

  function updateButtons() {
    if(editor.isDead()) return;
    const draftButton=q('[data-cmd=SAVE]');
    draftButton.disabled=!writable()||Boolean(saving)||!editor.dirty()&&!staleBase;
    q('[data-cmd=PUBLISH]').disabled=!writable()||Boolean(saving)||staleBase||!hasDraft&&!editor.dirty();
    q('[data-cmd=RELOADCAD]').disabled=loading||busy||Boolean(saving);
    editor.status();
  }
  function render() {
    if(editor.isDead()) return;
    const info=(hasDraft?'<p><strong>Nháp d'+draft+'</strong> '+(author?'· '+e(author):'')+
      ' · gốc r'+base+'</p><p class="muted">'+e(shortDate(savedAt))+'</p>':'')+
      (staleBase?'<p class="cad-warning">Nháp dựa trên bản công bố cũ. Hãy đối chiếu với bản hiện hành trước khi lưu lại.</p>':'')+
      (conflict?'<p class="cad-warning">Có thay đổi từ phiên khác. Xuất JSON để giữ phần đang sửa, rồi tải lại.</p>':'')+
      (lastError?'<p class="cad-warning">'+e(lastError)+'</p>':'');
    versions.innerHTML=info+list.map(version=>'<div class="cad-version-row"><div><strong>r'+version.revision+
      ' · '+label[version.state]+'</strong><small>'+e(shortDate(version.published))+
      (version.author?' · '+e(version.author):'')+'</small></div>'+
      (version.state==='archived'?'<button type="button" data-restore="'+version.revision+'"'+
        (loading||busy||saving||conflict?' disabled':'')+'>Khôi phục</button>':'')+'</div>').join('')+
      (hasOlder?'<button type="button" data-cad-older>Các phiên bản cũ hơn</button>':'');
    updateButtons();
  }
  function setMetadata(data) {
    published=data.publishedRevision;
    base=data.baseRevision;
    draft=data.draftRevision;
    hasDraft=data.state==='draft';
    savedAt=data.updated;
    author=data.author;
    staleBase=hasDraft&&base!==published;
  }
  function loadDrawing(data) {
    setMetadata(data);
    conflict=false;
    lastError=undefined;
    editor.setRevision(published,true);
    editor.setDrawing(makeDrawing(data.layout),false);
    commands.reset();
    editor.canvas.fit();
  }
  async function history(older=false) {
    const page=await ctx.api('/cad/versions'+(older?'?before='+list.at(-1).revision:''));
    list=older?[...list,...page]:page;
    hasOlder=page.length===100;
    render();
  }
  function schedule() {
    clearTimeout(timer);
    if(writable()&&!staleBase&&editor.dirty()) timer=setTimeout(()=>{void saveDraft();},1700);
  }
  function fail(error,operation) {
    if(editor.isDead()) return;
    if(isConflict(error)||operation==='save'&&error.status===409) conflict=true;
    lastError=error.message;
    note(error.message);
    render();
    if(error.status===401||error.status===403) void ctx.reloadIdentity().catch(()=>{});
  }
  async function read(options={}) {
    if(loading&&!options.initial||busy||saving) return;
    if(!options.initial&&!options.remote&&editor.dirty()&&!confirm('Bỏ thay đổi chưa lưu và mở bản nháp chung mới nhất?')) return;
    clearTimeout(timer);
    loading=true;render();
    try {
      const data=await ctx.api('/cad');
      if(editor.isDead()) return;
      if((options.initial||options.remote)&&editor.dirty()) {
        if(data.state==='draft'||data.publishedRevision!==published) {
          conflict=true;
          note('Phát hiện thay đổi từ phiên khác. Xuất JSON hoặc tải lại bản vẽ.');
          return;
        }
        setMetadata(data);
      } else {
        loadDrawing(data);
        if(!options.initial) note(hasDraft?'Đã mở bản nháp chung.':'Đã mở bản công bố r'+published+'.');
      }
      await history();
    } catch(error){fail(error,'read');}
    finally {loading=false;render();schedule();}
  }

  async function saveDraft(force=false) {
    if(saving) return saving;
    if(!writable()) return false;
    if(!editor.dirty()&&!staleBase) return true;
    if(staleBase&&(!force||!confirm('Lưu bản nháp đang mở dựa trên bản công bố hiện tại?'))) return false;
    clearTimeout(timer);
    const snapshot=layout();
    const job=(async()=>{
      try {
        const data=await ctx.api('/cad/draft','PUT',{layout:snapshot,baseRevision:published},tag());
        if(editor.isDead()) return false;
        setMetadata(data);
        lastError=undefined;
        editor.setRevision(published,snapshot===layout());
        return true;
      } catch(error) {fail(error,'save');return false;}
    })();
    saving=job;render();
    const success=await job;
    saving=undefined;
    render();
    if(success) schedule();
    return success;
  }

  async function publish() {
    if(!writable()||staleBase) return;
    if(saving&&!await saving) return;
    if(!editor.isDead()&&editor.dirty()&&!await saveDraft()) return;
    if(!writable()||!hasDraft||editor.dirty()) return;
    if(!confirm('Công bố bản nháp cho '+ctx.factory+'? Bản công bố hiện tại sẽ được lưu trữ.')) return;
    busy=true;clearTimeout(timer);lastError=undefined;render();
    const snapshot=layout();
    try {
      const data=await ctx.api('/cad/publish','POST',{baseRevision:published},tag());
      if(editor.isDead()) return;
      setMetadata(data);
      editor.setRevision(published,snapshot===layout());
      note('Đã công bố layout r'+published+'.');
      await Promise.all([history(),ctx.refresh()]);
    } catch(error){fail(error,'publish');}
    finally {busy=false;render();schedule();}
  }

  async function restore(revision) {
    if(!writable()||saving) return;
    if(!confirm('Khôi phục r'+revision+' thành bản nháp chung? Bản công bố hiện tại sẽ giữ nguyên đến khi công bố.')) return;
    busy=true;clearTimeout(timer);render();
    const snapshot=layout();
    try {
      const data=await ctx.api('/cad/versions/'+revision+'/restore','POST',{baseRevision:published},tag());
      if(editor.isDead()) return;
      if(snapshot!==layout()) {
        conflict=true;
        note('Bản nháp đã được khôi phục trên máy chủ. Xuất JSON để giữ các thay đổi vừa nhập hoặc tải lại.');
        return;
      }
      loadDrawing(data);
      note('Đã khôi phục r'+revision+' thành bản nháp.');
    } catch(error){fail(error,'restore');}
    finally {busy=false;render();schedule();}
  }

  callbacks.saveStatus=()=>conflict?'Xung đột phiên bản':loading?'Đang tải layout…':saving?'Đang lưu nháp…':
    busy?'Đang xử lý…':staleBase?'Nháp cần đối chiếu':editor.dirty()?'Thay đổi chưa lưu':
      hasDraft?'Đã lưu nháp d'+draft:'Công bố r'+published;
  const previousChanged=callbacks.changed;
  callbacks.changed=()=>{previousChanged?.();updateButtons();schedule();};
  callbacks.remote=state=>{
    if(state.revision<=published) return true;
    if(editor.dirty()||saving||busy) {
      conflict=true;clearTimeout(timer);render();
    } else if(!loading&&!conflict) void read({remote:true});
    return true;
  };
  const previousDispose=callbacks.dispose;
  callbacks.dispose=()=>{clearTimeout(timer);previousDispose?.();};
  commands.register('SAVE',{edit:true,run:async()=>{if(await saveDraft(true)) note('Đã lưu bản nháp.');}});
  commands.register('PUBLISH',{edit:true,run:publish});
  commands.register('RELOADCAD',{edit:true,run:()=>read()});
  versions.addEventListener('click',event=>{
    const revision=event.target.closest('[data-restore]')?.dataset.restore;
    if(revision!==undefined) void restore(Number(revision));
    if(event.target.closest('[data-cad-older]')) {
      event.target.disabled=true;
      void history(true).catch(error=>fail(error,'history'));
    }
  });
  render();
  void read({initial:true});
}
