// Lives inside the sandbox iframe. Keep the editor selection while the filter owns focus.
// Descriptions and monochrome icons are presentation only; the Markdown
// template, existing search keys and order remain the editing contract.
const commands = [
  ['一级标题','h1 biaoti','#','# 标题','文章主标题','M4 5v14M12 5v14M4 12h8M16 10l3-2v11M16 19h6'],
  ['二级标题','h2 biaoti','##','## 标题','章节小标题','M4 5v14M12 5v14M4 12h8M16 10c0-4 6-4 6 0 0 3-6 5-6 9h6'],
  ['三级标题','h3 biaoti','###','### 标题','章节内的分层标题','M4 5v14M12 5v14M4 12h8M16 8h3c4 0 4 5 0 5h-1 1c4 0 4 6 0 6h-3'],
  ['引用','quote yinyong','>','> 引用','突出引述或补充说明','M4 5h6v8H4zM10 13l-3 6M14 5h6v8h-6zM20 13l-3 6'],
  ['代码','code daima','```','```text\n代码\n```','独立代码块','M8 6l-6 6 6 6M16 6l6 6-6 6M14 4l-4 16'],
  ['表格','table biaoge','| |','| 列一 | 列二 |\n| --- | --- |\n| 内容 | 内容 |','按行列整理信息','M3 4h18v16H3zM3 10h18M3 15h18M12 4v16'],
  ['任务','task renwu','[ ]','- [ ] 任务','可勾选的待办项','M4 4h16v16H4zM7 12l3 3 7-7'],
  ['折叠','toggle zhedie','▸','- `lmd:toggle` 标题\n  - 内容','展开或收起详细内容','M5 5v14l8-7zM16 9h5M16 15h5'],
  ['公式','math gongshi','$$','$$\nx^2\n$$','数学公式块','M19 5H5l8 7-8 7h14M19 5v3M19 19v-3'],
  ['图表','mermaid tubiao','mermaid','```mermaid\ngraph LR\nA --> B\n```','Mermaid 流程图','M3 3h7v6H3zM14 15h7v6h-7zM10 6h8v5M15 8l3 3 3-3'],
  ['分隔线','divider fengexian','---','---','分隔不同章节','M3 12h18M6 7h12M6 17h12'],
] as const

// This is navigation, not an insertion template. Opening the block panel
// must not materialize "/" or push a second editing/undo transaction.
const blockAction=['管理已有块','block kuai 块操作','…',null,'选择、移动和整理文档块','M3 5h3v3H3zM3 11h3v3H3zM3 17h3v3H3zM10 6.5h11M10 12.5h11M10 18.5h11'] as const
function glyph(path:string) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true')
  const line=document.createElementNS(svg.namespaceURI,'path')
  line.setAttribute('d',path);svg.append(line);return svg
}
export type SlashBlockActions={enabled:()=>boolean;open:()=>void}
export function installSlashCommands(root:HTMLElement, canEdit:()=>boolean, insert:(text:string)=>void, blocks?:SlashBlockActions) {
  const menu=document.createElement('div'), query=document.createElement('input')
  const list=document.createElement('div'), caption=document.createElement('div'), empty=document.createElement('div')
  menu.className='lmd-slash';menu.hidden=true
  // Keep one real text-input owner for native composition/typeahead, but
  // show only command rows on opening. The selected row paints keyboard
  // focus; the input takes no layout space or additional Tab stop.
  query.className='lmd-slash-input';query.tabIndex=-1
  query.type='text';query.autocomplete='off';query.spellcheck=false
  query.setAttribute('role','combobox');query.setAttribute('aria-label','搜索块类型')
  query.setAttribute('aria-autocomplete','list');query.setAttribute('aria-controls','lmd-slash-options')
  query.setAttribute('aria-description','输入关键字筛选，方向键选择，回车确认，Esc 输入斜杠')
  list.id='lmd-slash-options';list.setAttribute('role','listbox');list.setAttribute('aria-label','块类型')
  caption.className='lmd-slash-caption';caption.hidden=true;caption.setAttribute('aria-hidden','true')
  empty.className='lmd-slash-empty';empty.setAttribute('role','status');empty.textContent='没有匹配的块类型'
  menu.append(query,caption,list,empty);document.body.append(menu)

  let selected=0,items:ReadonlyArray<(typeof commands)[number]|typeof blockAction>=[],anchor:HTMLElement|null=null,saved:Range|null=null
  let blockContext=false
  let placement:'above'|'below'='below',session:AbortController|undefined
  const canOpenBlocks=(p:HTMLElement|null)=>!!(blockContext&&blocks?.enabled()&&canEdit()&&p?.isConnected&&
    p.isContentEditable&&root.contains(p)&&!p.textContent?.replace(/\u200b/g,'').trim()&&
    p.parentElement?.matches('.vditor-wysiwyg > .vditor-reset,.vditor-ir > .vditor-reset'))
  function close(restore=false, text?:string, openBlocks=false) {
    const mayOpen=openBlocks&&canOpenBlocks(anchor)
    session?.abort();session=undefined;menu.hidden=true;query.setAttribute('aria-expanded','false')
    const paragraph=anchor, range=saved;anchor=null;saved=null;blockContext=false
    if (!restore||!paragraph?.isConnected||!range?.startContainer.isConnected||!canEdit()) return
    paragraph.closest<HTMLElement>('[contenteditable=true]')?.focus({preventScroll:true})
    const selection=getSelection();selection?.removeAllRanges();selection?.addRange(range)
    if(mayOpen){if(paragraph.contains(range.startContainer)&&paragraph.contains(range.endContainer))blocks?.open()}
    else if(text)insert(text)
  }
  function choose(index:number) {
    const item=items[index]
    if(item)close(true,item[3]??undefined,item[3]===null)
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
    // Keep the initial Enter action (insert heading) unchanged.
    const choices=canOpenBlocks(anchor)?[commands[0],blockAction,...commands.slice(1)]:commands
    items=choices.filter(([label,keys])=>(label+' '+keys).includes(query.value.trim().toLowerCase()))
    list.replaceChildren();list.scrollTop=0;list.hidden=!items.length;empty.hidden=items.length>0
    const term=query.value.trim()
    caption.hidden=!term;caption.textContent=term?'筛选 · '+term:''
    items.forEach(([label,,pattern,,description,path],index)=>{
      const option=document.createElement('button'),mark=document.createElement('span'),copy=document.createElement('span')
      const title=document.createElement('span'),detail=document.createElement('span'),symbol=document.createElement('span')
      option.type='button';option.tabIndex=-1;option.id='lmd-slash-option-'+index;option.setAttribute('role','option')
      option.setAttribute('aria-label',label);option.setAttribute('aria-description',description)
      mark.className='lmd-slash-icon';mark.setAttribute('aria-hidden','true');mark.append(glyph(path))
      copy.className='lmd-slash-copy';title.className='lmd-slash-label';title.textContent=label
      detail.className='lmd-slash-detail';detail.textContent=description;copy.append(title,detail)
      symbol.className='lmd-slash-pattern';symbol.textContent=pattern;symbol.setAttribute('aria-hidden','true')
      option.append(mark,copy,symbol)
      option.onpointermove=e=>{if(e.pointerType==='mouse'&&index!==selected)activate(index)}
      option.onmousedown=e=>e.preventDefault()
      option.onclick=()=>choose(index)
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
      case 'Enter':choose(selected);break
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
    // Preserve the existing insertion menu. Offer block management only
    // from a genuinely focused, direct editable paragraph, never from
    // retained selection in a popover, list, code, table or preview.
    blockContext=!!(e.target instanceof Node&&paragraph.parentElement?.contains(e.target))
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
