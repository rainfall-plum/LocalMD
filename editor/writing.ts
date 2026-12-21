import { documentHeadings, resolveHeading, revealHeading } from './document-anchors'

const commands = [
  ['一级标题 h1 biaoti','# 标题'],['二级标题 h2 biaoti','## 标题'],['三级标题 h3 biaoti','### 标题'],
  ['引用 quote yinyong','> 引用'],['代码 code daima','\x60\x60\x60text\n代码\n\x60\x60\x60'],
  ['表格 table biaoge','| 列一 | 列二 |\n| --- | --- |\n| 内容 | 内容 |'],
  ['任务 task renwu','- [ ] 任务'],['折叠 toggle zhedie','- \x60lmd:toggle\x60 标题\n  - 内容'],
  ['公式 math gongshi','$$\nx^2\n$$'],['图表 mermaid tubiao','\x60\x60\x60mermaid\ngraph LR\nA --> B\n\x60\x60\x60'],
  ['分隔线 divider fengexian','---']
]
export function spreadsheet(value:string){
  const lines=value.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n')
  if(lines.length<2 || lines.length>1000 || !lines[0].includes('\t'))return
  const cells=lines.map(line=>line.split('\t'))
  if(!cells.every(row=>row.length===cells[0].length))return
  cells.splice(1,0,cells[0].map(()=>'---'))
  return cells.map(row=>'| '+row.map(v=>v.replace(/[\\|*_<>\[\]\x60]/g,'\\$&')).join(' | ')+' |').join('\n')
}

export function writing(root:HTMLElement,send:(event:object)=>void,canEdit:()=>boolean,insert:(s:string)=>void){
  const menu=document.createElement('div')
  menu.className='lmd-slash'
  menu.hidden=true
  document.body.append(menu)
  const query=document.createElement('input')
  query.placeholder='搜索块类型 · Esc 输入 /'
  query.setAttribute('aria-label','搜索块类型')
  const list=document.createElement('div')
  menu.append(query,list)
  let selected=0
  let target:HTMLElement|null=null
  let saved:Range|undefined
  function finish(value?:string){
    menu.hidden=true
    if(!target?.isConnected || !canEdit())return
    target.focus({preventScroll:true})
    if(saved && saved.startContainer.isConnected){
      const s=getSelection()
      s?.removeAllRanges();s?.addRange(saved)
    }
    if(value)insert(value)
  }
  function draw(){
    list.replaceChildren()
    const items=commands.filter(c=>c[0].includes(query.value.toLowerCase()))
    selected=(selected+items.length)%Math.max(1,items.length)
    items.forEach(([label,text],i)=>{
      const b=document.createElement('button')
      b.textContent=label.split(' ')[0]
      b.setAttribute('aria-selected',String(i===selected))
      b.onmousedown=e=>e.preventDefault()
      b.onclick=()=>finish(text)
      list.append(b)
    })
    list.children[selected]?.scrollIntoView({block:'nearest'})
  }
  query.oninput=()=>{selected=0;draw()}
  query.onkeydown=e=>{
    if(e.isComposing)return
    if(e.key==='Escape')finish('/')
    else if(e.key==='Enter')(list.children[selected] as HTMLElement)?.click()
    else if(['ArrowDown','ArrowUp'].includes(e.key)){selected+=e.key==='ArrowDown'?1:-1;draw()}
    else return
    e.preventDefault();e.stopPropagation()
  }
  window.addEventListener('pointerdown',e=>{if(!menu.contains(e.target as Node))menu.hidden=true},true)
  window.addEventListener('keydown',e=>{
    if(e.isComposing||!menu.hidden)return
    if((e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==='f'){
      e.preventDefault();send({type:'fullSearch'});return
    }
    if(e.key!=='/'||!canEdit()||e.ctrlKey||e.metaKey||e.altKey)return
    const s=getSelection()
    const el=s?.focusNode instanceof Element?s.focusNode:s?.focusNode?.parentElement
    const p=el?.closest('p')
    if(!p||!root.contains(p)||p.textContent?.replace(/\u200b/g,'').trim()||!p.isContentEditable||!s?.isCollapsed||!s.rangeCount)return
    e.preventDefault();e.stopImmediatePropagation()
    saved=s.getRangeAt(0).cloneRange()
    target=p.closest('[contenteditable=true]')
    const rect=p.getBoundingClientRect()
    menu.hidden=false
    menu.style.left=Math.max(6,Math.min(rect.left,innerWidth-224))+'px'
    menu.style.top=Math.max(6,Math.min(rect.bottom,innerHeight-296))+'px'
    selected=0;query.value='';draw();query.focus()
  },true)
  window.addEventListener('click',e=>{
    const el=e.target as Element
    const href=el.closest?.('a')?.getAttribute('href')??el.closest?.('[data-type="a"]')?.querySelector('.vditor-ir__marker--link')?.textContent
    if(!href||!root.contains(el)||!/^([^:/?#]+\/)*[^:/?#]+\.(md|markdown)(#.*)?$/i.test(href))return
    if(!e.ctrlKey&&!e.metaKey&&!el.closest('.vditor-preview')&&!root.classList.contains('locked'))return
    e.preventDefault();e.stopImmediatePropagation()
    send({type:'follow',href})
  },true)

  const tint=document.createElement('div')
  tint.id='lmd-line-tint';tint.hidden=true;document.body.append(tint)
  function shade(){
    tint.hidden=true
    if(!root.classList.contains('highlight-line')||!canEdit())return
    const block=getSelection()?.focusNode?.parentElement?.closest('p,h1,h2,h3,h4,h5,h6,td,li')
    if(!block||!root.contains(block))return
    const box=block.getBoundingClientRect()
    const paneBox=block.closest('.vditor-reset')?.getBoundingClientRect()
    if(!paneBox||box.top<paneBox.top||box.bottom>paneBox.bottom)return
    Object.assign(tint.style,{top:box.top+'px',left:box.left+'px',height:box.height+'px',width:box.width+'px'})
    tint.hidden=false
  }
  document.addEventListener('selectionchange',shade)
  new MutationObserver(shade).observe(root,{attributeFilter:['class']})
  window.addEventListener('resize',shade)
  let timer=0
  function pane(){
    return [...root.querySelectorAll<HTMLElement>('.vditor-preview,.vditor-wysiwyg > .vditor-reset,.vditor-ir > .vditor-reset,textarea.vditor-sv')]
      .filter(e=>e.clientHeight>0).sort((a,b)=>Number(b instanceof HTMLTextAreaElement)-Number(a instanceof HTMLTextAreaElement))[0]
  }
  // Store only DOM indices and a character offset, never paragraph text.
  function caretPath(el:HTMLElement){
    const s=getSelection()
    if(!s?.focusNode||!el.isContentEditable||!el.contains(s.focusNode))return
    let node=s.focusNode
    const path:number[]=[]
    while(node!==el && node.parentNode && path.length<48){
      path.unshift(Array.prototype.indexOf.call(node.parentNode.childNodes,node))
      node=node.parentNode
    }
    if(node===el)return {path,offset:s.focusOffset}
  }
  function position(){
    if(!tint.hidden || root.classList.contains('highlight-line'))shade()
    clearTimeout(timer)
    timer=window.setTimeout(()=>{
      const el=pane()
      if(el)send({type:'position',caret:caretPath(el),ratio:el.scrollTop/Math.max(1,el.scrollHeight-el.clientHeight),offset:el instanceof HTMLTextAreaElement?el.selectionStart:undefined})
    },120)
  }
  root.addEventListener('scroll',position,true)
  root.addEventListener('keyup',position)
  root.addEventListener('pointerup',position)
  return (data:{type:string;offset?:number;ratio:number;length:number;anchor?:string;caret?:{path:number[];offset:number}})=>{
    requestAnimationFrame(()=>{
      const el=pane()
      if(!el)return
      if(data.anchor){
        const head=resolveHeading(data.anchor,documentHeadings(el instanceof HTMLTextAreaElement?root.querySelector('.vditor-preview'):el))
        if(head)revealHeading(head)
        else send({type:'error',message:'未找到链接中的标题。'})
        return
      }
      if(data.type==='position') {
        const caret=data.caret
        if(el.isContentEditable && Array.isArray(caret?.path) && caret.path.length<=48){
          let node:Node|undefined=el
          for(const i of caret.path)node=node?.childNodes[i]
          if(node && Number.isInteger(caret.offset) && caret.offset>=0 &&
            caret.offset<=(node instanceof Text?node.length:node.childNodes.length)){
            const point=node
            const restore=()=>{
              if(point.isConnected && el.contains(point))getSelection()?.collapse(point,caret.offset)
            }
            if(el.contains(document.activeElement))restore()
            else {
              const cancel=()=>el.removeEventListener('focus',restore)
              el.addEventListener('focus',restore,{once:true})
              el.addEventListener('pointerdown',cancel,{once:true,capture:true})
              el.addEventListener('beforeinput',cancel,{once:true})
            }
          }
        }
        if(Number.isFinite(data.ratio))el.scrollTop=data.ratio*Math.max(0,el.scrollHeight-el.clientHeight)
        if(data.offset!==undefined && el instanceof HTMLTextAreaElement)el.setSelectionRange(data.offset,data.offset)
      } else if(el instanceof HTMLTextAreaElement && data.offset!==undefined){
        el.focus();el.setSelectionRange(data.offset,data.offset+data.length)
        const shadow=document.createElement('div')
        const style=getComputedStyle(el)
        Object.assign(shadow.style,{position:'fixed',visibility:'hidden',whiteSpace:'pre-wrap',overflowWrap:'anywhere',
          font:style.font,lineHeight:style.lineHeight,width:(el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight))+'px'})
        shadow.textContent=el.value.slice(0,data.offset)+'|'
        document.body.append(shadow)
        el.scrollTop=Math.max(0,shadow.offsetHeight-el.clientHeight/2)
        shadow.remove()
      }
    })
  }
}
