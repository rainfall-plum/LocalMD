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
  panel.querySelectorAll<HTMLElement>(':scope > button.vditor-icon').forEach(nameButton)
}

export function installNativePopovers(root:HTMLElement) {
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
