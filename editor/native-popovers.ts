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

// Vditor's upstream -21px offset assumes its original, shorter action icons.
// Position our larger button-only strip beside the block or clear of its
// edited line. Property forms and their keyboard/range handlers stay native.
const actionTargets=new WeakMap<HTMLElement,HTMLElement>()
function positionActions(panel:HTMLElement,target:HTMLElement){
  if(!panel.isConnected||panel.style.display!=='block')return
  const area=target.closest<HTMLElement>('.vditor-wysiwyg > .vditor-reset')
  if(!area)return
  const bounds=area.getBoundingClientRect(), block=target.getBoundingClientRect(), gap=6
  const top=Math.max(0,bounds.top)+gap, bottom=Math.min(innerHeight,bounds.bottom)-gap
  const width=panel.offsetWidth,height=panel.offsetHeight
  if(!width||!height)return
  const sel=getSelection()
  const range=sel?.rangeCount&&target.contains(sel.focusNode)?sel.getRangeAt(0):undefined
  const point=range?.cloneRange()
  point?.collapse(sel?.focusNode===range?.startContainer && sel?.focusOffset===range?.startOffset)
  const caret=point?.getBoundingClientRect(), line=caret?.height?caret:block
  const outside=line.bottom<top-gap||line.top>bottom+gap
  panel.toggleAttribute('data-lmd-outside',outside)
  if(outside)return
  const maxX=innerWidth-width-gap, clamp=(n:number,a:number,b:number)=>Math.max(a,Math.min(n,b))
  let x=maxX, y=clamp((line.top+line.bottom-height)/2,top,bottom-height)
  if(block.right+gap<=maxX)x=block.right+gap
  else if(block.left>=width+gap*2+32)x=block.left-width-gap-32
  else if(line.top-height-gap>=top)y=line.top-height-gap
  else if(line.bottom+height+gap<=bottom)y=line.bottom+gap
  else {
    // A tall non-text block may fill the frame: put its actions at the far
    // edge, rather than on the editable text at the near edge.
    x=maxX;y=clamp(line.bottom+gap,top,bottom-height)
  }
  panel.style.setProperty('--lmd-strip-x',clamp(x,gap,maxX)+'px')
  panel.style.setProperty('--lmd-strip-y',y+'px')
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

export function annotateContextPanel(panel:HTMLElement, target:HTMLElement) {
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
  const strip=actions.length>0 && !panel.querySelector('input,select,textarea')
  panel.toggleAttribute('data-lmd-action-strip',strip)
  if(strip){
    actionTargets.set(panel,target)
    positionActions(panel,target)
  }else {
    actionTargets.delete(panel)
    panel.removeAttribute('data-lmd-outside')
  }
}

export function installNativePopovers(root:HTMLElement,selectSuggestion:(e:KeyboardEvent)=>boolean) {
  let scheduled=0
  function refreshActions(){
    if(scheduled)return
    const panel=root.querySelector<HTMLElement>('.vditor-panel--none[data-lmd-action-strip]')
    const target=panel&&actionTargets.get(panel)
    if(!panel||!target||panel.style.display!=='block')return
    scheduled=requestAnimationFrame(()=>{
      scheduled=0
      if(panel.isConnected && actionTargets.get(panel)===target)positionActions(panel,target)
    })
  }
  root.addEventListener('scroll',refreshActions,{capture:true,passive:true})
  window.addEventListener('resize',refreshActions)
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
    menu.style.display='none'
    const trigger=menu.previousElementSibling
    if(trigger instanceof HTMLElement)trigger.focus({preventScroll:true})
    e.preventDefault()
    e.stopImmediatePropagation()
  },true)
  return {decorate}
}
