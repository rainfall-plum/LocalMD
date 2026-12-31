import {installUiHints} from '../shared/uiHints'
/** The editor's property panels can scroll. A tooltip drawn inside one
 * cannot cross its clipping boundary, even with position:fixed or z-index. */
const targetSelector=[
  '.vditor-toolbar__item > .vditor-tooltipped[aria-label]',
  '.vditor-panel--none > button.vditor-tooltipped[aria-label]',
].join(',')
const closestTarget=(value:EventTarget|null)=>value instanceof Element?value.closest<HTMLElement>(targetSelector):null
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,max))

export function installActionTooltip(root:HTMLElement) {
  installUiHints(true)
  const layer=document.createElement('div')
  layer.id='lmd-action-tooltip'
  // The button already announces its action. This extra layer is visual and
  // must never take focus, intercept a click or duplicate the accessible name.
  layer.setAttribute('aria-hidden','true')
  layer.hidden=true
  const label=document.createElement('span'), shortcut=document.createElement('kbd')
  layer.append(label,shortcut)
  document.body.append(layer)
  let hover:HTMLElement|null=null, focus:HTMLElement|null=null, active:HTMLElement|null=null
  let cursor:{x:number;y:number}|undefined
  let approach:'pointer'|'focus'='pointer'
  let dismissed:HTMLElement|null=null, frame=0
  const scope=new MutationObserver(()=>schedule())
  function hide() {
    active=null
    layer.hidden=true
    scope.disconnect()
  }
  function keyboardTarget(){
    const el=closestTarget(document.activeElement)
    return el?.matches(':focus-visible')?el:null
  }
  function candidate(target:HTMLElement|null){
    if(!target||!root.contains(target)||target===dismissed)return false
    if(target.closest('[hidden],[data-lmd-outside]'))return false
    const item=target.closest('.vditor-toolbar__item')
    if(item?.querySelector('.vditor-panel[style*="display: block"],.vditor-hint[style*="display: block"]'))return false
    if(document.querySelector('dialog[open]'))return false
    return true
  }
  function under(x:number,y:number,el:HTMLElement){
    return x>=0&&y>=0&&x<innerWidth&&y<innerHeight&&el.contains(document.elementFromPoint(x,y))
  }
  function render(){
    frame=0
    if(hover&&cursor&&!under(cursor.x,cursor.y,hover))hover=null
    const h=candidate(hover)?hover:null, f=candidate(focus)&&keyboardTarget()===focus?focus:null
    const target=approach==='focus'?(f??h):(h??f)
    if(!target)return hide()
    const b=target.getBoundingClientRect(),cx=(b.left+b.right)/2,cy=(b.top+b.bottom)/2
    if(!b.width||!b.height||!under(cx,cy,target))return hide()
    const name=target.getAttribute('aria-label')
    if(!name)return hide()
    if(target!==active){
      scope.disconnect()
      const owner=target.closest('.vditor-panel--none,.vditor-toolbar__item')
      if(owner)scope.observe(owner,{subtree:true,childList:true,attributes:true,attributeFilter:['aria-label','data-lmd-shortcut','class','hidden','style','data-lmd-outside']})
      active=target
    }
    label.textContent=name
    const key=target.dataset.lmdShortcut
    shortcut.textContent=key??''
    shortcut.hidden=!key
    if(key&&/^(?:(?:Ctrl|Alt|Shift|Meta)\+)+[A-Z0-9]$/i.test(key)){
      const standard=key.replace(/^Ctrl\+/,'Control+').replace(/\+Ctrl\+/g,'+Control+')
      if(target.getAttribute('aria-keyshortcuts')!==standard)target.setAttribute('aria-keyshortcuts',standard)
    }
    layer.hidden=false
    const gap=6, inset=7, w=layer.offsetWidth, hgt=layer.offsetHeight
    const below=b.bottom+gap, above=b.top-gap-hgt
    const toolbar=target.closest('.vditor-toolbar__item')
    const preferBelow=Boolean(toolbar)||target.className.includes('vditor-tooltipped__s')
    const fitsBelow=below+hgt<=innerHeight-inset, fitsAbove=above>=inset
    const useBelow=fitsBelow&&(preferBelow||!fitsAbove) || !fitsAbove&&innerHeight-b.bottom>=b.top
    const top=useBelow?below:above
    const left=clamp(cx-w/2,inset,innerWidth-w-inset)
    layer.dataset.side=useBelow?'below':'above'
    layer.style.left=left+'px'
    layer.style.top=clamp(top,inset,innerHeight-inset-hgt)+'px'
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(render)}

  root.addEventListener('pointerover',event=>{
    if(event.pointerType==='touch')return
    cursor={x:event.clientX,y:event.clientY}
    const target=closestTarget(event.target)
    if(!target||target===hover)return
    hover=target;approach='pointer';dismissed=null;schedule()
  },true)
  root.addEventListener('pointermove',event=>{
    if(hover&&event.pointerType!=='touch')cursor={x:event.clientX,y:event.clientY}
  },true)
  root.addEventListener('pointerout',event=>{
    if(!hover||closestTarget(event.relatedTarget)===hover)return
    hover=null;schedule()
  },true)
  root.addEventListener('focusin',()=>{
    focus=keyboardTarget()
    if(focus){approach='focus';dismissed=null}
    schedule()
  },true)
  root.addEventListener('focusout',()=>{focus=null;schedule()},true)
  function dismiss(){
    dismissed=active??hover??focus
    hide()
  }
  root.addEventListener('pointerdown',dismiss,true)
  window.addEventListener('keydown',event=>{
    // A real Escape may also close the panel or a picker. Do not cancel it or
    // consume IME candidate dismissal for a decorative tooltip.
    if(event.key==='Escape'&&!event.isComposing&&event.keyCode!==229)dismiss()
  },true)
  window.addEventListener('blur',()=>{focus=null;hover=null;dismiss()})
  window.addEventListener('resize',()=>{if(active)schedule()})
  window.addEventListener('localmd:document-layout',()=>{if(active)schedule()})
  root.addEventListener('scroll',()=>{if(active)schedule()},{capture:true,passive:true})
}
