import {anchorPanel,trackPanels,bindTableMoves} from './context-anchor'
import {languagePicker} from './code-languages'

// Adapt only Vditor-owned chrome, never Markdown or the rendered content.
const describe = {
  heading: {title:'标题属性', fields:[['标题锚点','例如：overview']]},
  a: {title:'链接属性', fields:[['显示文字',''],['链接地址','例如：#overview'],['悬停说明（可选）','']]},
  image: {title:'图片属性', fields:[['图片路径','例如：images/photo.png'],['替代文字','用于描述图片内容'],['图片标题（可选）','']]},
  table: {title:'表格设置', fields:[['行数',''],['列数','']]},
  'footnotes-ref':{title:'脚注引用',fields:[['脚注标记','例如：note-1']]},
  'link-ref':{title:'引用链接',fields:[['显示文字',''],['引用标记','例如：source']]},
  'code-block':{title:'代码块设置',fields:[['代码语言','例如：javascript']]},
} as const

function shortcutFrom(label:string) {
  const match=label.match(/^(.*?)\s*<([^<>]+)>$/)
  return match ? {text:match[1], key:match[2]} : {text:label, key:''}
}
function nameButton(b:HTMLElement){
  if(b.hasAttribute('data-lmd-native-name'))return
  const aria=b.getAttribute('aria-label')
  if(!aria)return
  const {text,key}=shortcutFrom(aria)
  if(key && text){
    b.setAttribute('aria-label',text)
    b.dataset.lmdShortcut=key
  }
  b.dataset.lmdNativeName='yes'
}

// Vditor initially places a completion list below the caret. A whole-list
// vertical flip can lose the first items above a short iframe. Size against
// the actual scrolling edit pane, keeping the caret and pinned toolbar clear.
export function fitSuggestion(hint:HTMLElement,editor:HTMLElement,y:number,lineHeight:number){
  hint.scrollTop=0
  hint.style.removeProperty('max-height')
  const pane=editor.getBoundingClientRect(), box=hint.getBoundingClientRect(), margin=4
  const below=Math.max(0,Math.min(innerHeight,pane.bottom)-margin-box.top)
  const above=Math.max(0,box.top-lineHeight-Math.max(0,pane.top)-margin*2)
  const up=box.height>below && above>below
  hint.style.maxHeight=Math.min(box.height,Math.floor(up?above:below))+'px'
  if(up)hint.style.top=(y-hint.offsetHeight-margin)+'px'
}

// One Vditor surface per sandbox. Its delayed toolbar refresh can fire after
// a host dialog already took focus (especially following a touch edit).
let focusLeftEditor=false
export function annotateContextPanel(panel:HTMLElement, target:HTMLElement, notify?:()=>void) {
  if(focusLeftEditor){panel.style.display='none';return}
  const type=target.dataset.type||''
  const kind=target.matches('h1,h2,h3,h4,h5,h6')?'heading':target.tagName==='TABLE'?'table'
    :target.tagName==='IMG'?(type==='link-ref'?'link-ref':'image'):target.tagName==='A'?(type==='link-ref'?'link-ref':'a')
    :type
  const definition=Object.hasOwn(describe,kind)?describe[kind as keyof typeof describe]:undefined
  if(definition){
    panel.dataset.lmdTitle=definition.title
    panel.setAttribute('role','group');panel.setAttribute('aria-label',definition.title)
  }else {
    delete panel.dataset.lmdTitle;panel.removeAttribute('role');panel.removeAttribute('aria-label')
  }
  for(const [index,field] of Array.from(panel.querySelectorAll<HTMLInputElement>(':scope > span > input.vditor-input')).entries()){
    const wrap=field.parentElement!
    const {text,key}=shortcutFrom(wrap.getAttribute('aria-label')||field.placeholder)
    const [label,placeholder]=definition?.fields[index]??[text,'']
    if(label){
      wrap.removeAttribute('aria-label')
      wrap.dataset.lmdField=label
      field.setAttribute('aria-label',label)
      if(placeholder)field.placeholder=placeholder
      else field.removeAttribute('placeholder')
      // This note describes existing behaviour, not a new key binding.
      if(key)wrap.dataset.lmdShortcut=key
    }
  }
  if(kind==='code-block'){
    const language=panel.querySelector<HTMLInputElement>(':scope > span > input.vditor-input')
    if(language)languagePicker(language,target)
  }
  if(kind==='table' && !panel.querySelector(':scope > .lmd-table-dimensions')){
    const rows=panel.querySelector<HTMLElement>(':scope > span[data-lmd-field="行数"]')
    const columns=panel.querySelector<HTMLElement>(':scope > span[data-lmd-field="列数"]')
    if(rows && columns){
      // Vditor inserts a literal " x " between the fields. Keep the existing
      // inputs (and their resize/Tab handlers) while removing only that spacer.
      const spacer=rows.nextSibling
      if(spacer?.nodeType===Node.TEXT_NODE && spacer.textContent?.trim()==='x')spacer.remove()
      const group=document.createElement('div')
      group.className='lmd-table-dimensions'
      rows.before(group)
      group.append(rows,columns)
    }
  }
  const actions=panel.querySelectorAll<HTMLElement>(':scope > button.vditor-icon')
  actions.forEach(nameButton)
  if(kind==='table' && notify)bindTableMoves(panel,target,notify)
  panel.toggleAttribute('data-lmd-action-strip',actions.length>0 && !panel.querySelector('input,select,textarea'))
  anchorPanel(panel,target)
}

/** Adapt keyboard access without reimplementing Vditor's heading commands. */
type HeadingSelection =
  | {surface:HTMLTextAreaElement; start:number; end:number; direction:'forward'|'backward'|'none'; line:string; value:string}
  | {surface:HTMLElement; range:Range; start:Node; end:Node; line:string}

function installHeadingKeyboard(root:HTMLElement) {
  const toolbarHeading='button[data-type=headings]', menuSelector='.vditor-hint:has(>button[data-tag=h1])'
  let prior:HeadingSelection|undefined
  let open:{trigger:HTMLButtonElement;menu:HTMLElement;selection:HeadingSelection;buttons:HTMLButtonElement[]}|undefined
  let observed:HTMLElement|undefined, observer:MutationObserver|undefined
  const locked=()=>root.classList.contains('locked')||document.documentElement.dataset.reading==='yes'||Boolean(document.querySelector('dialog[open]'))
  function surface(){
    return root.querySelector<HTMLElement>({wysiwyg:'.vditor-wysiwyg > .vditor-reset',ir:'.vditor-ir > .vditor-reset',sv:'textarea.vditor-sv'}[document.documentElement.dataset.mode??'']??'.vditor-wysiwyg > .vditor-reset')
  }
  function current():HeadingSelection|undefined {
    const el=surface()
    if(!el)return
    if(el instanceof HTMLTextAreaElement){
      const start=el.selectionStart,end=el.selectionEnd
      const line=el.value.slice(el.value.lastIndexOf('\n',Math.max(0,start-1))+1).match(/^(#{1,6})\s/)?.[1]
      return {surface:el,start,end,direction:el.selectionDirection,line:line?'h'+line.length:'',value:el.value}
    }
    const sel=getSelection()
    if(!sel?.rangeCount)return
    const range=sel.getRangeAt(0)
    const start=range.startContainer,end=range.endContainer
    if(!el.contains(start)||!el.contains(end))return
    const tag=(start instanceof Element?start:start.parentElement)?.closest('h1,h2,h3,h4,h5,h6')?.tagName.toLowerCase()||''
    return {surface:el,range:range.cloneRange(),start,end,line:tag}
  }
  function valid(selection:HeadingSelection|undefined):selection is HeadingSelection {
    if(!selection||selection.surface!==surface()||!selection.surface.isConnected)return false
    return 'range' in selection?(selection.surface.contains(selection.start)&&selection.surface.contains(selection.end)):selection.surface.value===selection.value
  }
  document.addEventListener('selectionchange',()=>{if(!open)prior=current()??prior})
  root.addEventListener('focusout',e=>{
    if(!open&&surface()===e.target)prior=current()??prior
  },true)
  function restore(selection:HeadingSelection) {
    const el=selection.surface
    el.focus({preventScroll:true})
    if('range' in selection){
      const sel=getSelection()
      sel?.removeAllRanges()
      sel?.addRange(selection.range)
    }else if(el instanceof HTMLTextAreaElement)el.setSelectionRange(selection.start,selection.end,selection.direction)
  }
  function reset(hide=false) {
    const old=open
    open=undefined
    if(!old)return
    if(hide)old.menu.style.display='none'
    old.buttons.forEach(row=>row.removeAttribute('tabindex'))
  }
  function sync(menu:HTMLElement,trigger:HTMLButtonElement){
    const expanded=menu.style.display==='block'
    trigger.setAttribute('aria-expanded',String(expanded))
    if(!expanded&&open?.menu===menu)reset()
  }
  function decorate(){
    const trigger=root.querySelector<HTMLButtonElement>(toolbarHeading)
    const menu=trigger?.parentElement?.querySelector<HTMLElement>(menuSelector)
    if(!trigger||!menu||observed===menu)return
    observer?.disconnect();observed=menu
    menu.id='lmd-heading-levels';menu.setAttribute('role','menu');menu.setAttribute('aria-label','标题级别')
    trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-controls',menu.id)
    menu.querySelectorAll('button[data-tag]').forEach(row=>row.setAttribute('role','menuitem'))
    observer=new MutationObserver(()=>sync(menu,trigger))
    observer.observe(menu,{attributes:true,attributeFilter:['style']})
    sync(menu,trigger)
  }
  function focusRow(index:number) {
    const rows=open!.buttons
    rows.forEach((row,i)=>row.tabIndex=i===index?0:-1)
    rows[index].focus({preventScroll:true});rows[index].scrollIntoView({block:'nearest',inline:'nearest'})
  }
  // A host lock or mode switch can arrive while the keyboard menu is open.
  const contextualMode=new MutationObserver(()=>{
    if(open&&(locked()||!valid(open.selection)))reset(true)
  })
  contextualMode.observe(root,{attributes:true,attributeFilter:['class']})
  contextualMode.observe(document.documentElement,{attributes:true,attributeFilter:['data-mode','data-reading']})
  root.addEventListener('focusin',e=>{
    if(open && e.target!==open.trigger && !open.menu.contains(e.target as Node))reset(true)
  },true)
  root.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||locked())return
    if(!(e.target instanceof Element))return
    const trigger=e.target.closest<HTMLButtonElement>(toolbarHeading)
    if(trigger&&['Enter',' ','ArrowDown','ArrowUp'].includes(e.key)){
      if(trigger.classList.contains('vditor-menu--disabled')||trigger.disabled)return
      const menu=trigger.parentElement?.querySelector<HTMLElement>(menuSelector)
      const buttons=Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[data-tag]')??[])
      const selection=current()??prior
      if(!menu||!buttons.length||!valid(selection))return
      e.preventDefault();e.stopImmediatePropagation()
      if(e.repeat)return
      root.querySelectorAll<HTMLElement>('.vditor-toolbar .vditor-hint').forEach(other=>{if(other!==menu)other.style.display='none'})
      open={trigger,menu,buttons,selection}
      menu.style.display='block';sync(menu,trigger)
      const level=buttons.findIndex(btn=>btn.dataset.tag===selection.line)
      focusRow(level>=0?level:e.key==='ArrowUp'?buttons.length-1:0)
      return
    }
    const session=open
    if(!session||!session.menu.contains(e.target))return
    const idx=session.buttons.findIndex(b=>b===e.target)
    if(idx<0)return
    const count=session.buttons.length
    const next=e.key==='ArrowDown'?(idx+1)%count:e.key==='ArrowUp'?(idx+count-1)%count:e.key==='Home'?0:e.key==='End'?count-1:undefined
    if(next!==undefined){e.preventDefault();e.stopImmediatePropagation();focusRow(next)}
  },true)
  root.addEventListener('click',e=>{
    const session=open
    if(!session||!(e.target instanceof Element))return
    const option=e.target.closest<HTMLButtonElement>('button[data-tag]')
    if(!option||!session.buttons.includes(option))return
    const selection=session.selection
    reset()
    if(locked()||!valid(selection)){
      session.menu.style.display='none'
      e.preventDefault();e.stopImmediatePropagation();return
    }
    // Refocus the original document selection before the native option click.
    // The selected level itself is a no-op, preserving existing anchor IDs.
    restore(selection)
    if(option.dataset.tag===selection.line){
      session.menu.style.display='none'
      e.preventDefault();e.stopImmediatePropagation()
    }else if(navigator.userAgent.includes('iPhone')&&e.detail===0){
      option.dispatchEvent(new Event('touchstart',{bubbles:true,cancelable:true}))
    }
  },true)
  return {decorate, reset}
}

export function installNativePopovers(root:HTMLElement,selectSuggestion:(e:KeyboardEvent)=>boolean) {
  const headingKeyboard=installHeadingKeyboard(root)
  // Chromium can collapse clicks on a narrow superscript just outside it.
  // Keep an ordinary, collapsed click on the actual footnote inside the mark.
  root.addEventListener('click',e=>{
    if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||root.classList.contains('locked'))return
    if(!(e.target instanceof Element))return
    const mark=e.target.closest<HTMLElement>('.vditor-wysiwyg .vditor-reset [data-type=footnotes-ref]')
    const selection=getSelection()
    if(!mark||!selection?.rangeCount||!selection.isCollapsed||mark.contains(selection.focusNode))return
    const range=document.createRange()
    range.selectNodeContents(mark);range.collapse(false)
    selection.removeAllRanges();selection.addRange(range)
  },true)
  // Focus leaving the sandbox does not bubble a click/focusin to the editor.
  // Dismiss only Vditor-owned transient chrome, not Markdown, undo or selection.
  window.addEventListener('focus',()=>{focusLeftEditor=false})
  window.addEventListener('blur',()=>{
    focusLeftEditor=true
    for(const popup of root.querySelectorAll<HTMLElement>(':scope > .vditor-content > .vditor-wysiwyg > .vditor-panel--none, :scope > .vditor-content > .vditor-hint, :scope > .vditor-toolbar .vditor-hint')){
      if(popup.style.display==='block')popup.style.display='none'
    }
  })
  trackPanels(root)
  // There is no emoji toolbar button in LocalMD, so upstream doesn't route
  // the keys even when its own completion list is visible. Use its existing
  // selector/fill handler; never steal modified arrows or IME candidate keys.
  root.addEventListener('keydown',e=>{
    if(!['ArrowDown','ArrowUp','Enter'].includes(e.key)||e.altKey||e.metaKey||e.ctrlKey||e.shiftKey||e.isComposing||e.keyCode===229)return
    if(!(e.target instanceof Element)||!e.target.closest('[contenteditable="true"]'))return
    const list=root.querySelector<HTMLElement>('.vditor-hint:not(.vditor-panel--arrow):has(>button[data-value])')
    if(!list||!list.offsetHeight||!selectSuggestion(e))return
    e.stopImmediatePropagation()
    const row=list.querySelector<HTMLElement>('.vditor-hint--current')
    if(!row||!list.offsetHeight)return
    const a=row.getBoundingClientRect(),b=list.getBoundingClientRect()
    if(a.top<b.top+2)list.scrollTop+=a.top-b.top-2
    else if(a.bottom>b.bottom-2)list.scrollTop+=a.bottom-b.bottom+2
  },true)
  function decorate(){
    headingKeyboard.decorate()
    for(const trigger of root.querySelectorAll<HTMLElement>('.vditor-toolbar__item > [aria-label]'))nameButton(trigger)
    for(const btn of root.querySelectorAll<HTMLButtonElement>('.vditor-toolbar__item .vditor-hint > button[data-tag]')){
      if(btn.hasAttribute('data-lmd-native-name'))continue
      const {text,key}=shortcutFrom(btn.textContent?.trim()||'')
      if(!key)continue
      const label=document.createElement('span')
      label.textContent=text
      const kbd=document.createElement('kbd')
      kbd.textContent=key;kbd.setAttribute('aria-hidden','true')
      btn.setAttribute('aria-label',text)
      btn.dataset.lmdNativeName='yes'
      btn.replaceChildren(label,kbd)
    }
  }
  // Keep tooltip bubbles inside the opaque frame after toolbar wrapping,
  // browser zoom, or opening a right-aligned contextual panel.
  const positionTip=(event:Event)=>{
    if(!(event.target instanceof Element))return
    const anchor=event.target.closest<HTMLElement>('.vditor-tooltipped[aria-label]')
    if(!anchor||!root.contains(anchor))return
    const box=anchor.getBoundingClientRect()
    anchor.style.setProperty('--lmd-tip-x', (box.left+box.width/2)+'px')
  }
  root.addEventListener('pointerover',positionTip,true)
  root.addEventListener('focusin',positionTip,true)

  // Vditor normally jumps from a code block to the text input on Alt+Enter.
  // The compact selector is the visible control unless manual entry is active.
  root.addEventListener('keydown',e=>{
    if(e.key!=='Enter'||!e.altKey||e.shiftKey||e.ctrlKey||e.metaKey||e.isComposing||e.keyCode===229)return
    if(!(e.target instanceof Element)||!e.target.closest('.vditor-wysiwyg .vditor-reset'))return
    const selection=getSelection()?.anchorNode
    const anchor=selection instanceof Element?selection:selection?.parentElement
    if(!anchor?.closest('[data-type="code-block"]'))return
    const trigger=root.querySelector<HTMLButtonElement>('[data-lmd-title="代码块设置"] button.lmd-code-rule')
    if(!trigger||!trigger.getClientRects().length)return
    e.preventDefault();e.stopImmediatePropagation();trigger.focus({preventScroll:true})
  },true)
  // Bind only the toolbar dropdown; contextual input/range handling remains
  // upstream. Escape must not consume a Chinese IME's candidate dismissal.
  window.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||e.isComposing||e.keyCode===229||root.classList.contains('locked')||document.querySelector('dialog[open]'))return
    const menu=root.querySelector<HTMLElement>('.vditor-toolbar__item > .vditor-hint:has(>button[data-tag])')
    if(menu?.style.display!=='block')return
    e.preventDefault()
    e.stopImmediatePropagation()
    const trigger=menu.previousElementSibling
    // Move focus out before hiding the focused option. Hiding first can
    // make Chromium restore its prior editable focus on a zoomed IR frame.
    if(trigger instanceof HTMLElement)trigger.focus({preventScroll:true})
    headingKeyboard.reset()
    menu.style.display='none'
  },true)
  return {decorate}
}
