import { documentHeadings, resolveHeading, revealHeading } from './document-anchors'

import {websiteAddress} from '../shared/websiteAddress'
import { installSlashCommands, type SlashBlockActions } from './slash-commands'
import { clearSearchMatch, revealSearchMatch } from './search-position'

export function spreadsheet(value:string){
  const lines=value.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n')
  if(lines.length<2 || lines.length>1000 || !lines[0].includes('\t'))return
  const cells=lines.map(line=>line.split('\t'))
  if(!cells.every(row=>row.length===cells[0].length))return
  cells.splice(1,0,cells[0].map(()=>'---'))
  return cells.map(row=>'| '+row.map(v=>v.replace(/[\\|*_<>\[\]\x60]/g,'\\$&')).join(' | ')+' |').join('\n')
}

export function writing(root:HTMLElement,send:(event:object)=>void,canEdit:()=>boolean,insert:(s:string)=>void,source:()=>string,renderRich:(value:string)=>string|undefined,blocks?:SlashBlockActions){
  installSlashCommands(root,canEdit,insert,blocks)
  for(const type of ['pointerdown','keydown','beforeinput'] as const)root.addEventListener(type,clearSearchMatch,true)
  window.addEventListener('keydown',e=>{
    if(!e.isComposing && !(e.target instanceof Element && e.target.closest('.lmd-slash')) && (e.ctrlKey||e.metaKey)&&e.shiftKey&&e.key.toLowerCase()==='f'){
      // Vditor uses the same shortcut to insert a table row. A handled search
      // must not reach its native editor hotkey or mutate the document.
      e.preventDefault();e.stopImmediatePropagation();send({type:'fullSearch'})
    }
  },true)
  function clickedHref(el:Element|null){
    if(!el||!root.contains(el))return
    return el.closest('a[href]')?.getAttribute('href')??el.closest('[data-type="a"]')?.querySelector('.vditor-ir__marker--link')?.textContent
  }
  const modifierClick=(e:MouseEvent,el:Element|null)=>!!(e.isTrusted&&e.button===0&&(e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&el?.closest('.vditor-reset')&&!el.closest('code,pre:not(.vditor-reset),[data-type^="html-"]'))
  // Guard the press before the native editor moves the caret or replaces an
  // inactive IR link with its source markers. Opening remains on the real click.
  window.addEventListener('mousedown',e=>{
    const el=e.target instanceof Element?e.target:null,href=clickedHref(el)
    if(document.hasFocus()&&modifierClick(e,el)&&href&&(websiteAddress(href)||/^([^:/?#]+\/)*[^:/?#]+\.(md|markdown)(#.*)?$/i.test(href)))e.preventDefault()
  },true)
  window.addEventListener('click',e=>{
    const el=e.target instanceof Element?e.target:null
    const href=clickedHref(el)
    if(!href||!el)return
    const web=websiteAddress(href)
    if(web){
      // Never let an authored or synthetic click navigate the sandbox. The
      // editor stays offline until a real, unambiguous modifier-left-click.
      e.preventDefault()
      if(modifierClick(e,el)){
        e.stopImmediatePropagation();send({type:'openWebsite',href:web})
      }
      return
    }
    if(!/^([^:/?#]+\/)*[^:/?#]+\.(md|markdown)(#.*)?$/i.test(href))return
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
  return (data:{type:string;offset?:number;ratio:number;length:number;match?:string;anchor?:string;caret?:{path:number[];offset:number}})=>{
    requestAnimationFrame(()=>{
      const el=pane()
      if(!el)return
      if(data.type==='jump')clearSearchMatch()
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
        if(data.match!==undefined&&el.value.slice(data.offset,data.offset+data.length)!==data.match){send({type:'error',message:'内容已发生变化，请重新搜索。'});return}
        el.focus();el.setSelectionRange(data.offset,data.offset+data.length)
        const shadow=document.createElement('div')
        const style=getComputedStyle(el)
        Object.assign(shadow.style,{position:'fixed',visibility:'hidden',whiteSpace:'pre-wrap',overflowWrap:'anywhere',
          font:style.font,lineHeight:style.lineHeight,width:(el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight))+'px'})
        shadow.textContent=el.value.slice(0,data.offset)+'|'
        document.body.append(shadow)
        el.scrollTop=Math.max(0,shadow.offsetHeight-el.clientHeight/2)
        shadow.remove()
      } else if(data.offset!==undefined&&data.match!==undefined) {
        const md=source()
        if(md.slice(data.offset,data.offset+data.length)!==data.match){send({type:'error',message:'内容已发生变化，请重新搜索。'});return}
        if(!revealSearchMatch(el,md,data.offset,data.length,renderRich))
          send({type:'error',message:'当前模式无法直接选中这段 Markdown 原文，已定位附近内容；可切换分屏预览查看。'})
      }
    })
  }
}
