// Lives inside the sandbox iframe. Keep the editor selection while the filter owns focus.
const commands = [
  ['一级标题','h1 biaoti','#','# 标题'], ['二级标题','h2 biaoti','##','## 标题'],
  ['三级标题','h3 biaoti','###','### 标题'], ['引用','quote yinyong','>','> 引用'],
  ['代码','code daima','```','```text\n代码\n```'], ['表格','table biaoge','| |','| 列一 | 列二 |\n| --- | --- |\n| 内容 | 内容 |'],
  ['任务','task renwu','[ ]','- [ ] 任务'], ['折叠','toggle zhedie','▸','- `lmd:toggle` 标题\n  - 内容'],
  ['公式','math gongshi','$$','$$\nx^2\n$$'], ['图表','mermaid tubiao','mermaid','```mermaid\ngraph LR\nA --> B\n```'],
  ['分隔线','divider fengexian','---','---'],
] as const

export function installSlashCommands(root:HTMLElement, canEdit:()=>boolean, insert:(text:string)=>void) {
  const menu=document.createElement('div'), field=document.createElement('label'), query=document.createElement('input')
  const list=document.createElement('div'), empty=document.createElement('div'), hint=document.createElement('div')
  menu.className='lmd-slash';menu.hidden=true
  field.className='lmd-slash-search'
  query.type='text';query.autocomplete='off';query.spellcheck=false;query.placeholder='搜索块类型'
  query.setAttribute('role','combobox');query.setAttribute('aria-label','搜索块类型')
  query.setAttribute('aria-autocomplete','list');query.setAttribute('aria-controls','lmd-slash-options')
  const icon=document.createElementNS('http://www.w3.org/2000/svg','svg')
  icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true')
  const lens=document.createElementNS(icon.namespaceURI,'path')
  lens.setAttribute('d','M16 16l4.5 4.5M18 10.8a7.2 7.2 0 1 1-14.4 0 7.2 7.2 0 0 1 14.4 0z');icon.append(lens)
  list.id='lmd-slash-options';list.setAttribute('role','listbox');list.setAttribute('aria-label','块类型')
  empty.className='lmd-slash-empty';empty.setAttribute('role','status');empty.textContent='没有匹配的块类型'
  hint.className='lmd-slash-hint';hint.id='lmd-slash-help';hint.textContent='Esc 输入 /';query.setAttribute('aria-describedby',hint.id)
  field.append(icon,query);menu.append(field,list,empty,hint);document.body.append(menu)

  let selected=0,items:ReadonlyArray<(typeof commands)[number]>=[],anchor:HTMLElement|null=null,saved:Range|null=null
  let placement:'above'|'below'='below',session:AbortController|undefined
  function close(restore=false, text?:string) {
    session?.abort();session=undefined;menu.hidden=true;query.setAttribute('aria-expanded','false')
    const paragraph=anchor, range=saved;anchor=null;saved=null
    if (!restore||!paragraph?.isConnected||!range?.startContainer.isConnected||!canEdit()) return
    paragraph.closest<HTMLElement>('[contenteditable=true]')?.focus({preventScroll:true})
    const selection=getSelection();selection?.removeAllRanges();selection?.addRange(range)
    if(text)insert(text)
  }
  function activate(index:number,scroll=false) {
    if (!items.length) {query.removeAttribute('aria-activedescendant');return}
    selected=(index+items.length)%items.length
    for(let i=0;i<list.children.length;i++)list.children[i].setAttribute('aria-selected',String(i===selected))
    const option=list.children[selected] as HTMLElement
    query.setAttribute('aria-activedescendant',option.id)
    if(scroll)option.scrollIntoView({block:'nearest'})
  }
  function draw() {
    items=commands.filter(([label,keys])=>(label+' '+keys).includes(query.value.trim().toLowerCase()))
    list.replaceChildren();list.scrollTop=0;empty.hidden=items.length>0
    items.forEach(([label,,pattern,markdown],index)=>{
      const option=document.createElement('button'),symbol=document.createElement('span')
      option.type='button';option.tabIndex=-1;option.id='lmd-slash-option-'+index;option.setAttribute('role','option')
      option.append(label);symbol.textContent=pattern;symbol.setAttribute('aria-hidden','true');option.append(symbol)
      option.onpointermove=e=>{if(e.pointerType==='mouse'&&index!==selected)activate(index)}
      option.onmousedown=e=>e.preventDefault()
      option.onclick=()=>close(true,markdown)
      list.append(option)
    })
    activate(0)
  }
  // Choose a side using the actual menu height. Keep it when typing narrows the list.
  function place(choose=false) {
    if (!anchor?.isConnected) {close();return}
    const box=anchor.getBoundingClientRect()
    const margin=8,gap=5,below=innerHeight-margin-box.bottom-gap,above=box.top-gap-margin
    if (box.bottom<0||box.top>innerHeight) {close();return}
    if(choose){
      menu.style.removeProperty('max-height')
      const wanted=menu.offsetHeight
      placement=below>=wanted||below>=above?'below':'above'
    }
    const space=Math.max(0,placement==='below'?below:above)
    menu.style.maxHeight=Math.min(innerHeight-2*margin,Math.max(112,space))+'px'
    menu.style.left=Math.max(margin,Math.min(box.left,innerWidth-margin-menu.offsetWidth))+'px'
    const ideal=placement==='below'?box.bottom+gap:box.top-gap-menu.offsetHeight
    menu.style.top=Math.max(margin,Math.min(ideal,innerHeight-margin-menu.offsetHeight))+'px'
  }
  query.oninput=()=>{draw();place()}
  query.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229)return
    switch(e.key){
      case 'ArrowDown':activate(selected+1,true);break
      case 'ArrowUp':activate(selected-1,true);break
      case 'Escape':close(true,'/');break
      case 'Enter':if(items[selected])close(true,items[selected][3]);break
      case 'Tab':close(true);return
      default:return
    }
    e.preventDefault();e.stopPropagation()
  }
  window.addEventListener('keydown',e=>{
    if(e.defaultPrevented||e.isComposing||e.keyCode===229||!menu.hidden||e.key!=='/'||e.ctrlKey||e.metaKey||e.altKey||!canEdit())return
    const selection=getSelection()
    const node=selection?.focusNode, el=node instanceof Element?node:node?.parentElement
    const paragraph=el?.closest('p')
    if(!paragraph||!root.contains(paragraph)||paragraph.textContent?.replace(/\u200b/g,'').trim()||!paragraph.isContentEditable||!selection?.isCollapsed||!selection.rangeCount)return
    e.preventDefault();e.stopImmediatePropagation()
    anchor=paragraph;saved=selection.getRangeAt(0).cloneRange();query.value='';menu.hidden=false
    query.setAttribute('aria-expanded','true');draw();place(true);query.focus({preventScroll:true})
    session=new AbortController()
    const opts={signal:session.signal}
    window.addEventListener('pointerdown',ev=>{if(!menu.contains(ev.target as Node))close()},{capture:true,...opts})
    window.addEventListener('blur',()=>close(),opts)
    window.addEventListener('resize',()=>place(true),opts)
    root.addEventListener('scroll',()=>place(true),{capture:true,passive:true,...opts})
  },true)
}
