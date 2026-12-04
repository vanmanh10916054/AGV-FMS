export function mapPointAnchor(canvas,value) {
  const {x,y}=canvas.screen(value),bounds=canvas.overlay.getBoundingClientRect();
  if(x<0||y<0||x>bounds.width||y>bounds.height) return;
  return {x:bounds.left+x,y:bounds.top+y,bounds};
}

export function createRfidPopover(mapHost,{discard=()=>true,onClose=()=>{}}={}) {
  const dialog=document.createElement('section');
  dialog.className='route-card-popover';
  dialog.setAttribute('popover','manual');
  dialog.setAttribute('role','dialog');
  let anchor,frame,content;
  const open=()=>Boolean(anchor);
  function close({force=false,focus=false}={}) {
    if(!open()) return true;
    if(!force&&!discard()) return false;
    anchor=undefined;
    cancelAnimationFrame(frame);
    dialog.hidePopover();dialog.remove();
    document.removeEventListener('pointerdown',dismiss,true);
    document.removeEventListener('keydown',dismiss,true);
    onClose(content);content=undefined;
    if(focus) mapHost.querySelector('.cad-input')?.focus({preventScroll:true});
    return true;
  }
  function dismiss(event) {
    if(event.type==='keydown') {
      if(event.key!=='Escape') return;
      event.preventDefault();event.stopPropagation();
      close({focus:true});
    } else if(!dialog.contains(event.target)&&event.target!==mapHost.querySelector('.cad-input')&&
      !mapHost.contains(event.target.closest?.('[data-map-full],[data-map-grid],[data-zoom],[data-cmd=FULL],[data-cmd=FIT],[data-cmd=PLUS],[data-cmd=MINUS],[data-mode=grid]'))) {
      if(!close()) {event.preventDefault();event.stopPropagation();}
    }
  }
  function position() {
    const point=anchor();
    dialog.style.visibility=point?'visible':'hidden';
    if(point) {
      const {x,y,bounds}=point,gap=12,margin=8;
      const {clientWidth,clientHeight}=document.documentElement;
      const {width,height}=dialog.getBoundingClientRect();
      const fitsRight=x+gap+width<=Math.min(clientWidth-margin,bounds.right);
      const fitsLeft=x-gap-width>=Math.max(margin,bounds.left);
      const side=fitsRight||fitsLeft;
      const left=side?(fitsRight?x+gap:x-gap-width):x-width/2;
      const top=side?y-24:y+gap+height<=clientHeight-margin?y+gap:y-gap-height;
      const nextLeft=Math.max(margin,Math.min(left,clientWidth-width-margin))+'px';
      const nextTop=Math.max(margin,Math.min(top,clientHeight-height-margin))+'px';
      if(dialog.style.left!==nextLeft) dialog.style.left=nextLeft;
      if(dialog.style.top!==nextTop) dialog.style.top=nextTop;
    }
    frame=requestAnimationFrame(position);
  }
  return {open,close,show(element,label,locate,focus) {
    if(!close()) return false;
    content=element;anchor=locate;dialog.setAttribute('aria-label',label);
    dialog.replaceChildren(element);mapHost.append(dialog);dialog.showPopover();
    position();
    document.addEventListener('pointerdown',dismiss,true);
    document.addEventListener('keydown',dismiss,true);
    focus?.focus({preventScroll:true});
    return true;
  }};
}
