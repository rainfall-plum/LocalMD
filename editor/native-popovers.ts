import {authorLinkTarget} from '../shared/websiteAddress'
import {installActionTooltip} from './action-tooltip'
import {anchorPanel,trackPanels,bindTableMoves,forgetPanel} from './context-anchor'
import {nativeRangeProof,ownsNativeTarget,sameRawRange,structuralPane,type NativeRangeProof} from './native-structural-range'
import {languagePicker} from './code-languages'
import type {HeadingAction} from './heading-levels'

// Adapt only Vditor-owned chrome, never Markdown or the rendered content.
const describe = {
  heading: {title:'标题属性', fields:[['标题锚点','例如：overview']]},
  a: {title:'链接属性', fields:[['显示文字',''],['链接地址','网址、文档路径或标题锚点'],['悬停说明（可选）','']]},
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
let focusLeftEditor=false, automatic=true
const propertyPanel='.vditor-wysiwyg > .vditor-panel--none[data-top]'
const propertyTarget=new WeakMap<HTMLElement,HTMLElement>()
let requested:WeakRef<HTMLElement>|undefined
function focusProperty(panel:HTMLElement,target:HTMLElement){
  const anchor=target.closest<HTMLElement>('table')??target
  // Use the existing native property controls, never recreate the input
  // or change the editing selection on a simple click.
  const control=panel.querySelector<HTMLElement>('button.lmd-code-rule')??panel.querySelector<HTMLInputElement>('input.vditor-input')
  if(!control)return
  panel.style.display='block';anchorPanel(panel,anchor);control.focus({preventScroll:true})
  if(control instanceof HTMLInputElement)control.select()
}
function presentProperty(panel:HTMLElement,target:HTMLElement,actual:HTMLElement){
  if(automatic){anchorPanel(panel,target);return}
  propertyTarget.set(panel,actual)
  if(requested?.deref()===actual&&actual.contains(getSelection()?.focusNode??null)){
    requested=undefined;focusProperty(panel,actual);return
  }
  // Native toolbar commands open the link form and focus its field in the
  // same event. Ordinary clicks leave focus in the editing surface. Decide
  // before paint, without hiding fields before explicit commands focus them.
  queueMicrotask(()=>{
    if(automatic||!panel.isConnected||propertyTarget.get(panel)!==actual)return
    if(!focusLeftEditor&&panel.contains(document.activeElement))anchorPanel(panel,target)
    else panel.style.display='none'
  })
}
let canEditNative=()=>false
type Grant={panel:HTMLElement;target:HTMLElement;proof:NativeRangeProof}
let live:Grant|undefined
const structuralButton='button:is([data-type="up"],[data-type="down"],[data-type="remove"],[data-type="insertRow"],[data-type="deleteRow"],[data-type="insertColumn"],[data-type="deleteColumn"],[data-type="left"],[data-type="center"],[data-type="right"])'
function revoke(panel:HTMLElement){
  if(live?.panel===panel)live=undefined
  propertyTarget.delete(panel);requested=undefined
  forgetPanel(panel);panel.style.display='none'
}
function canAct(grant:Grant){
  if(live!==grant||focusLeftEditor||!grant.panel.isConnected||!canEditNative())return false
  const {proof:p,target}=grant,sel=getSelection()
  if(!sel||sel.rangeCount!==1||!sameRawRange(p,sel.getRangeAt(0)))return false
  const current=nativeRangeProof(p.pane,sel)
  return !!current&&current.unit===p.unit&&current.cell===p.cell&&ownsNativeTarget(current,target)
}
// An individual capture listener also covers a programmatically clicked,
// detached button: its upstream onclick closure survives its removal.
type ButtonGrant={grant:Grant;dir:string|undefined;sibling?:Element|null}
const buttonGrants=new WeakMap<HTMLButtonElement,ButtonGrant|null>()
// Vditor's first-position undo record splits the start Text with a temporary
// caret span *inside* a structural shortcut, before calling button.click().
// Authenticate that single synchronous dispatch and the exact reversible
// Text split. Never relax an arbitrary click, a changed selection, or undo.
type KeyActivation={event:WeakRef<KeyboardEvent>;grant:WeakRef<Grant>;button:WeakRef<HTMLButtonElement>;text:string}
let keyActivation:KeyActivation|undefined
function recordedCaretSplit(grant:Grant,b:HTMLButtonElement){
  const k=keyActivation,p=grant.proof,s=getSelection()
  const event=k?.event.deref()
  if(!k||!event||event.eventPhase===Event.NONE||k.grant.deref()!==grant||k.button.deref()!==b||live!==grant||!canEditNative()
    ||focusLeftEditor||!grant.panel.isConnected||!grant.target.isConnected||s?.rangeCount!==1)return false
  const r=s.getRangeAt(0),left=p.start,right=left.nextSibling
  if(!(left instanceof Text)||!(right instanceof Text)||!p.unit.contains(left)||!p.unit.contains(right)
    ||r.startContainer!==left||r.startOffset!==p.from||left.length!==p.from
    ||k.text.length!==left.length+right.length||!k.text.startsWith(left.data)||!k.text.endsWith(right.data))return false
  const empty=p.start===p.end&&p.from===p.to
  const equivalent=empty&&r.endContainer===left.parentNode&&r.endContainer.childNodes[r.endOffset-1]===left
    ||p.start===p.end&&r.endContainer===right&&r.endOffset===p.to-p.from
    ||p.start!==p.end&&r.endContainer===p.end&&r.endOffset===p.to
  if(!equivalent)return false
  const now=empty?p:nativeRangeProof(p.pane,s)
  return !!now&&now.unit===p.unit&&now.cell===p.cell&&ownsNativeTarget(now,grant.target)
}
function checkButton(this:HTMLButtonElement,e:Event){
  const entry=buttonGrants.get(this)
  if(entry&&!this.disabled&&entry.grant.panel.contains(this)&&(canAct(entry.grant)||!e.isTrusted&&recordedCaretSplit(entry.grant,this))){
    const {dir,grant,sibling}=entry
    if(sibling===undefined||(dir==='up'?grant.target.previousElementSibling:grant.target.nextElementSibling)===sibling)return
  }
  if(e.cancelable)e.preventDefault()
  e.stopImmediatePropagation()
}
// Resizing by input can destroy cells too. Once focus moves into a number
// field Chrome can drop the DOM range: in that case the already-open,
// focused property control itself is the explicit table target. Never
// authorize a detached field, or a live range that selects another cell.
const fieldGrants=new WeakMap<HTMLInputElement,Grant|null>()
function checkDimension(this:HTMLInputElement,e:Event){
  const grant=fieldGrants.get(this)
  if(grant&&live===grant&&!focusLeftEditor&&canEditNative()&&grant.panel.contains(this)
    &&grant.panel.isConnected&&grant.target.isConnected&&grant.proof.cell?.isConnected){
    const s=getSelection()
    if(s?.rangeCount===1&&grant.proof.pane.contains(s.getRangeAt(0).startContainer)){
      const p=nativeRangeProof(grant.proof.pane,s)
      if(p&&p.cell===grant.proof.cell&&ownsNativeTarget(p,grant.target))return
    }else if(document.activeElement===this)return
  }
  if(e.cancelable)e.preventDefault()
  e.stopImmediatePropagation()
}
function guardButtons(panel:HTMLElement,grant:Grant|undefined){
  for(const f of panel.querySelectorAll<HTMLInputElement>('input.vditor-input[type=number]')){
    if(!fieldGrants.has(f))f.addEventListener('input',checkDimension,true)
    fieldGrants.set(f,grant?.target instanceof HTMLTableElement?grant:null)
  }
  for(const b of panel.querySelectorAll<HTMLButtonElement>(structuralButton)){
    const dir=b.dataset.type
    const sibling=grant&&grant.target.tagName!=='TABLE'?(dir==='up'?grant.target.previousElementSibling:dir==='down'?grant.target.nextElementSibling:undefined):undefined
    if(!buttonGrants.has(b))b.addEventListener('click',checkButton,true)
    buttonGrants.set(b,grant?{grant,dir,sibling}:null)
  }
}
export function annotateContextPanel(panel:HTMLElement, target:HTMLElement, notify?:()=>void,actual:HTMLElement=target) {
  live=undefined;propertyTarget.delete(panel)
  const pane=structuralPane(actual),proof=pane&&nativeRangeProof(pane)
  if(focusLeftEditor||!canEditNative()||!proof||!ownsNativeTarget(proof,actual)){
    guardButtons(panel,undefined);revoke(panel);return
  }
  const grant:Grant={panel,target:actual,proof}
  live=grant
  const type=actual.dataset.type||''
  const kind=actual.matches('h1,h2,h3,h4,h5,h6')?'heading':actual.tagName==='TABLE'?'table'
    :actual.tagName==='IMG'?(type==='link-ref'?'link-ref':'image'):actual.tagName==='A'?(type==='link-ref'?'link-ref':'a')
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
  if(kind==='a'){
    const field=panel.querySelector<HTMLInputElement>(':scope > span[data-lmd-field="链接地址"] > input')
    if(field&&!field.hasAttribute('data-lmd-link-commit')){
      field.dataset.lmdLinkCommit='yes'
      // Only normalize when the edit is committed, never halfway through a
      // URL or IME composition. Reuse Vditor's existing update/undo pipeline.
      const commit=()=>{
        const value=authorLinkTarget(field.value)
        if(value!==field.value){field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}))}
      }
      field.addEventListener('change',commit)
      field.addEventListener('keydown',e=>{if(!e.isComposing&&(e.key==='Enter'||e.key==='Tab'||(e.key.toLowerCase()==='s'&&(e.ctrlKey||e.metaKey))))commit()},true)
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
      // Upstream initializes these inputs when opening the panel, but its
      // own row/column commands mutate the table without reopening it.
      // Run after the original synchronous button handler; no DOM observer,
      // polling, selection reset, synthetic input, or extra history entry.
      if(target instanceof HTMLTableElement){
        const fields=group.querySelectorAll<HTMLInputElement>('input')
        const sync=()=>{
          if(!target.isConnected||!target.rows[0])return
          fields[0].value=String(target.rows.length)
          fields[1].value=String(target.rows[0].cells.length)
        }
        for(const button of panel.querySelectorAll('button:is([data-type=insertRow],[data-type=deleteRow],[data-type=insertColumn],[data-type=deleteColumn])'))
          button.addEventListener('click',sync)
      }
    }
  }
  const actions=panel.querySelectorAll<HTMLElement>(':scope > button.vditor-icon')
  actions.forEach(nameButton)
  if(kind==='table' && notify)bindTableMoves(panel,target,notify)
  guardButtons(panel,grant)
  panel.toggleAttribute('data-lmd-action-strip',actions.length>0 && !panel.querySelector('input,select,textarea'))
  presentProperty(panel,target,actual)
}

/** Adapt keyboard access without reimplementing Vditor's heading commands. */
type HeadingSelection =
  | {surface:HTMLTextAreaElement; start:number; end:number; direction:'forward'|'backward'|'none'; line:string; value:string}
  | {surface:HTMLElement; range:Range; start:Node; end:Node; line:string}

function installHeadingKeyboard(root:HTMLElement, runHeading:(action:HeadingAction)=>void) {
  let showActions=true,busy=false
  const actions:readonly [HeadingAction,string,string][]=[['promote','标题升档','升档'],['demote','标题降档','降档'],['reset','重置标题级别','重置']]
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
    trigger.setAttribute('aria-expanded',String(expanded));trigger.parentElement?.querySelector('.lmd-heading-expand')?.setAttribute('aria-expanded',String(expanded))
    if(expanded){
      const box=menu.getBoundingClientRect(),parent=trigger.parentElement?.getBoundingClientRect()
      const max=Math.max(32,Math.floor(innerHeight-box.top-8))+'px'
      if(menu.style.maxHeight!==max)menu.style.maxHeight=max
      if(parent){const left=Math.max(8-parent.left,Math.min(0,innerWidth-8-parent.left-box.width))+'px';if(menu.style.left!==left)menu.style.left=left}
    }
    if(!expanded&&open?.menu===menu)reset()
  }
  const visibleRows=(menu:HTMLElement)=>Array.from(menu.querySelectorAll<HTMLButtonElement>('button[data-tag],button[data-lmd-heading-action]')).filter(b=>!b.hidden&&!b.disabled)
  function updateOptions(){
    const group=root.querySelector<HTMLElement>('.lmd-heading-actions'),expand=root.querySelector<HTMLButtonElement>('.lmd-heading-expand')
    if(group){group.hidden=!showActions;group.querySelectorAll('button').forEach(b=>{b.hidden=!showActions;b.disabled=busy})}
    if(expand){expand.hidden=!showActions;expand.disabled=locked()}
    if(open){if(!showActions&&open.buttons.some(b=>b===document.activeElement&&b.hasAttribute('data-lmd-heading-action'))){open.trigger.focus({preventScroll:true});reset(true)}else open.buttons=visibleRows(open.menu)}
  }
  function openMenu(trigger:HTMLButtonElement,menu:HTMLElement,keyboard=false){
    if(locked())return false
    let selection=current()??prior
    if(!valid(selection)){
      const el=surface();if(!el)return false
      el.focus({preventScroll:true})
      if(!(el instanceof HTMLTextAreaElement)){const r=document.createRange();r.selectNodeContents(el);r.collapse(true);getSelection()?.removeAllRanges();getSelection()?.addRange(r)}
      selection=current()
    }
    if(!valid(selection))return false
    const buttons=visibleRows(menu)
    if(!buttons.length)return false
    root.querySelectorAll<HTMLElement>('.vditor-toolbar .vditor-hint').forEach(other=>{if(other!==menu)other.style.display='none'})
    open={trigger,menu,buttons,selection};menu.style.display='block';sync(menu,trigger)
    if(keyboard){const level=buttons.findIndex(btn=>btn.dataset.tag===selection.line);focusRow(level>=0?level:0)}
    return true
  }
  function decorate(){
    const trigger=root.querySelector<HTMLButtonElement>(toolbarHeading)
    const menu=trigger?.parentElement?.querySelector<HTMLElement>(menuSelector)
    if(!trigger||!menu||observed===menu)return
    observer?.disconnect();observed=menu
    menu.id='lmd-heading-levels';menu.setAttribute('role','menu');menu.setAttribute('aria-label','标题级别')
    trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-controls',menu.id)
    menu.querySelectorAll('button[data-tag]').forEach(row=>row.setAttribute('role','menuitem'))
    const group=document.createElement('div');group.className='lmd-heading-actions';group.setAttribute('role','group');group.setAttribute('aria-label','全文标题级别')
    for(const [action,label,short] of actions){
      const b=document.createElement('button');b.type='button';b.dataset.lmdHeadingAction=action;b.setAttribute('role','menuitem')
      b.setAttribute('aria-label',label)
      const full=document.createElement('span');full.className='lmd-heading-action-full';full.textContent=label
      const compact=document.createElement('span');compact.className='lmd-heading-action-short';compact.textContent=short;compact.setAttribute('aria-hidden','true')
      b.append(full,compact);group.append(b)
    }
    menu.append(group)
    // Preserve H's existing remove-heading action while an ordinary adjacent
    // chevron makes its menu reachable from the middle of any heading.
    const expand=document.createElement('button');expand.type='button';expand.className='lmd-heading-expand';expand.setAttribute('aria-label','展开标题级别菜单');expand.setAttribute('aria-haspopup','menu');expand.setAttribute('aria-controls',menu.id)
    const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('aria-hidden','true');icon.setAttribute('viewBox','0 0 16 16')
    const chevron=document.createElementNS(icon.namespaceURI,'path');chevron.setAttribute('d','m4 6 4 4 4-4');chevron.setAttribute('fill','none');chevron.setAttribute('stroke','currentColor');chevron.setAttribute('stroke-width','1.5');chevron.setAttribute('stroke-linecap','round');chevron.setAttribute('stroke-linejoin','round');icon.append(chevron);expand.append(icon)
    menu.after(expand);expand.addEventListener('mousedown',e=>e.preventDefault())
    expand.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();if(menu.style.display==='block'){reset(true);menu.style.display='none'}else openMenu(trigger,menu,e.detail===0)})
    updateOptions()
    observer=new MutationObserver(()=>sync(menu,trigger))
    observer.observe(menu,{attributes:true,attributeFilter:['style']})
    sync(menu,trigger)
  }
  window.addEventListener('resize',()=>{const trigger=root.querySelector<HTMLButtonElement>(toolbarHeading),menu=trigger?.parentElement?.querySelector<HTMLElement>(menuSelector);if(trigger&&menu?.style.display==='block')sync(menu,trigger)})
  function focusRow(index:number) {
    const rows=open!.buttons
    rows.forEach((row,i)=>row.tabIndex=i===index?0:-1)
    rows[index].focus({preventScroll:true});rows[index].scrollIntoView({block:'nearest',inline:'nearest'})
  }
  // A host lock or mode switch can arrive while the keyboard menu is open.
  const contextualMode=new MutationObserver(()=>{
    if(open&&(locked()||!valid(open.selection)))reset(true)
    updateOptions()
  })
  contextualMode.observe(root,{attributes:true,attributeFilter:['class']})
  contextualMode.observe(document.documentElement,{attributes:true,attributeFilter:['data-mode','data-reading']})
  root.addEventListener('focusin',e=>{
    if(open && e.target!==open.trigger && !(e.target instanceof Element&&e.target.closest('.lmd-heading-expand')) && !open.menu.contains(e.target as Node))reset(true)
  },true)
  root.addEventListener('keydown',e=>{
    if(e.isComposing||e.keyCode===229||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||locked())return
    if(!(e.target instanceof Element))return
    const expander=e.target.closest<HTMLButtonElement>('.lmd-heading-expand')
    if(expander&&['ArrowDown','ArrowUp'].includes(e.key)){
      const trigger=expander.parentElement?.querySelector<HTMLButtonElement>(toolbarHeading),menu=trigger?.parentElement?.querySelector<HTMLElement>(menuSelector)
      if(trigger&&menu&&openMenu(trigger,menu,true)){e.preventDefault();e.stopImmediatePropagation()};return
    }
    const trigger=e.target.closest<HTMLButtonElement>(toolbarHeading)
    if(trigger&&['Enter',' ','ArrowDown','ArrowUp'].includes(e.key)){
      if(trigger.classList.contains('vditor-menu--disabled')||trigger.disabled)return
      const menu=trigger.parentElement?.querySelector<HTMLElement>(menuSelector)
      const buttons=menu?visibleRows(menu):[]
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
    if(!(e.target instanceof Element))return
    const global=e.target.closest<HTMLButtonElement>('button[data-lmd-heading-action]')
    if(global){
      e.preventDefault();e.stopImmediatePropagation()
      if(locked()||busy||!showActions||global.disabled||global.hidden)return
      const selection=open?.selection??current()??prior, menu=global.closest<HTMLElement>(menuSelector)
      if(menu?.style.display!=='block')return
      reset();menu.style.display='none'
      if(valid(selection))restore(selection)
      const action=global.dataset.lmdHeadingAction as HeadingAction
      if(actions.some(([a])=>a===action))runHeading(action)
      return
    }
    const session=open
    if(!session)return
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
  return {decorate, reset, update(show:boolean,pending:boolean){showActions=show;busy=pending;updateOptions()}}
}

export function installNativePopovers(root:HTMLElement,selectSuggestion:(e:KeyboardEvent)=>boolean,runHeading:(action:HeadingAction)=>void,editable:()=>boolean) {
  canEditNative=()=>editable()&&document.documentElement.dataset.mode==='wysiwyg'&&document.documentElement.dataset.reading!=='yes'&&!root.classList.contains('locked')
  const headingKeyboard=installHeadingKeyboard(root,runHeading)
  function setAutomatic(enabled:boolean){
    if(automatic===enabled)return
    automatic=enabled;requested=undefined
    const panel=root.querySelector<HTMLElement>(propertyPanel)
    if(!enabled&&panel)panel.style.display='none'
  }
  root.addEventListener('pointerdown',()=>{requested=undefined},true)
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
    focusLeftEditor=true;requested=undefined
    for(const popup of root.querySelectorAll<HTMLElement>(':scope > .vditor-content > .vditor-wysiwyg > .vditor-panel--none, :scope > .vditor-content > .vditor-hint, :scope > .vditor-toolbar .vditor-hint')){
      if(popup.style.display==='block')popup.style.display='none'
    }
  })
  const selectedOwnerChanged=()=>{
    const g=live
    if(!g||g.panel.contains(document.activeElement))return
    const sel=getSelection()
    if(sel?.rangeCount===1&&sameRawRange(g.proof,sel.getRangeAt(0)))return
    const now=nativeRangeProof(g.proof.pane,sel)
    if(!now||now.unit!==g.proof.unit||!ownsNativeTarget(now,g.target))revoke(g.panel)
  }
  trackPanels(root,selectedOwnerChanged)
  root.addEventListener('pointerup',selectedOwnerChanged,true)
  root.addEventListener('keydown',e=>{
    if(e.isComposing||e.altKey||!(e.ctrlKey||e.metaKey)||!(e.target instanceof HTMLElement))return
    const key=e.key.toLowerCase()
    const structural=e.shiftKey&&['u','d','x'].includes(key)
    const tableKey=['=','+','-','_'].includes(key)||e.shiftKey&&['f','g','l','c','r'].includes(key)
    if(!structural&&!tableKey)return
    const pane=structuralPane(e.target)??(tableKey?e.target.closest<HTMLElement>('.vditor-ir > .vditor-reset'):null)
    if(!pane)return
    const s=getSelection()
    if(!s?.rangeCount)return
    const r=s.getRangeAt(0),raw=r.startContainer instanceof Element?r.startContainer:r.startContainer.parentElement
    if(!structural&&!raw?.closest('td,th'))return
    const now=nativeRangeProof(pane,s)
    if(editable()&&now&&(structural||now.cell&&now.cell===raw?.closest('td,th'))){
      if(structural&&e.isTrusted&&live&&now.start instanceof Text&&canAct(live)){
        const action=key==='u'?'up':key==='d'?'down':'remove'
        const button=live.panel.querySelector<HTMLButtonElement>('button[data-type="'+action+'"]')
        // Trusted browser events can run microtasks *between* listeners.
        // Weak references avoid keeping an old DOM alive without clearing
        // the witness before Vditor's later synchronous target listener.
        if(button)keyActivation={event:new WeakRef(e),grant:new WeakRef(live),button:new WeakRef(button),text:now.start.data}
      }
      return
    }
    if(e.cancelable)e.preventDefault();e.stopImmediatePropagation()
  },true)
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
  installActionTooltip(root)

  // Vditor normally jumps from a code block to the text input on Alt+Enter.
  // The compact selector is the visible control unless manual entry is active.
  root.addEventListener('keydown',e=>{
    if(e.key!=='Enter'||!e.altKey||e.shiftKey||e.ctrlKey||e.metaKey||e.isComposing||e.keyCode===229)return
    if(!(e.target instanceof Element)||!e.target.closest('.vditor-wysiwyg .vditor-reset'))return
    const selection=getSelection()?.anchorNode
    const anchor=selection instanceof Element?selection:selection?.parentElement
    const activePane=structuralPane(e.target)
    if(!activePane||!canEditNative()||!nativeRangeProof(activePane)){
      e.preventDefault();e.stopImmediatePropagation();return
    }
    if(!automatic){
      const target=anchor?.closest<HTMLElement>('h1,h2,h3,h4,h5,h6,a,[data-type=code-block],[data-type=footnotes-ref],[data-type=link-ref]')
      const pane=target?.closest<HTMLElement>('.vditor-wysiwyg > .vditor-reset')
      if(!target||!pane?.isContentEditable||root.classList.contains('locked'))return
      // Do not let Vditor use fields for the previous block during its
      // debounced toolbar refresh. Only open controls for this exact target.
      e.preventDefault();e.stopImmediatePropagation()
      const panel=root.querySelector<HTMLElement>(propertyPanel)
      if(panel&&propertyTarget.get(panel)===target){requested=undefined;focusProperty(panel,target)}
      else requested=new WeakRef(target)
      return
    }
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
    const trigger=menu.parentElement?.querySelector('button[data-type=headings]')
    // Move focus out before hiding the focused option. Hiding first can
    // make Chromium restore its prior editable focus on a zoomed IR frame.
    if(trigger instanceof HTMLElement)trigger.focus({preventScroll:true})
    headingKeyboard.reset()
    menu.style.display='none'
  },true)
  return {decorate,setAutomatic,updateHeadingOptions:headingKeyboard.update}
}
