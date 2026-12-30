// The native menu remains native for collapsed, read-only or unsupported
// selections. Menu state/markup is never placed inside the editable DOM.
import {buildBlockModel,blockWitnesses,type BlockModel} from './block-model'
import {mapListSource} from './list-item-move'
import {selectionConversions,type Pick,type Conversion} from './selection-conversion'
import type {BlockControlsOwner} from './block-controls'
type Host=BlockControlsOwner
type Owner=NonNullable<ReturnType<Host['sample']>>
const parent=(node:Node)=>node instanceof Element?node:node.parentElement
function listPoint(owner:Owner,m:BlockModel,index:number,top:Element,node:Node,offset:number,end:boolean):{offset:number;exact:boolean}|undefined{
 let li=parent(node)?.closest('li')
 if(!li||!top.contains(li))return
 const steps:{item:number;group:number}[]=[]
 for(let target:Element|null=li;target&&top.contains(target);){
  const list:Element|null=target.parentElement
  if(!list?.matches('ol,ul'))return
  const item=Array.from(list.children).indexOf(target)
  if(list===top){steps.unshift({item,group:0});break}
  const ancestor:Element|null=list.parentElement;if(!ancestor?.matches('li'))return
  const group=Array.from(ancestor.children).filter(e=>e.matches('ul,ol')).indexOf(list)
  if(group<0)return
  steps.unshift({item,group});target=ancestor
 }
 const block=m.blocks[index],ast=blockWitnesses(m)?.[index];if(!ast)return
 const raw=owner.source.slice(block.start,block.end),tree=mapListSource(ast,raw)
 let group=tree
 for(let k=0;group&&k<steps.length;k++){
  const row:NonNullable<typeof tree>['items'][number]|undefined=group.items[steps[k].item]
  if(!row)return
  if(k+1<steps.length){group=row.children[steps[k+1].group];continue}
  const range=document.createRange();range.selectNodeContents(li)
  if(end)range.setStart(node,offset);else range.setEnd(node,offset)
  const side=range.toString().replace(/[\u200b\r\n]/g,'')
  const firstLineEnd=raw.indexOf('\n',row.start),lineEnd=firstLineEnd>=0&&firstLineEnd<row.end?firstLineEnd:row.end
  const head=li.firstElementChild?.matches('p')?li.firstElementChild:li
  const textRange=document.createRange();textRange.selectNodeContents(head)
  if(head===li){const nested=Array.from(li.children).find(c=>c.matches('ul,ol,blockquote,pre,div,table'));if(nested)textRange.setEndBefore(nested)}
  const labelStart=row.start+row.indent+row.marker.length+row.pad.length
  if(textRange.comparePoint(node,offset)===0&&textRange.toString()===raw.slice(labelStart,lineEnd)){
   textRange.setEnd(node,offset)
   return {offset:block.start+labelStart+textRange.toString().length,exact:true}
  }
  if(!end)return {offset:block.start+row.start+(side.trim()?row.indent+row.marker.length+row.pad.length+1:0),exact:false}
  if(!side.trim())return {offset:block.start+row.end,exact:false}
  return {offset:block.start+Math.max(row.start+1,lineEnd-1),exact:false}
 }
}
// Never search for selected text by its spelling: equal labels may occur in
// different branches. Map exact rendered siblings to the revision-local AST.
function richPick(owner:Owner,m:BlockModel,host:Host,r:Range):Pick|undefined{
 const pane=owner.pane
 const point=(node:Node,offset:number,end:boolean)=>{
  if(node===pane){
   const child=pane.children[end?offset-1:offset];if(!child)return
   const i=host.index(child,m);return i===undefined?undefined:(end?m.blocks[i].end:m.blocks[i].start)
  }
  let e=parent(node);while(e&&e.parentElement!==pane)e=e.parentElement
  if(!e)return
  const i=host.index(e,m)
  if(i===undefined)return
  const b=m.blocks[i],raw=owner.source.slice(b.start,b.end)
  if(e.matches('ul,ol')){
   if(node===e){
    const child=e.children[end?offset-1:offset];if(!child)return
    return listPoint(owner,m,i,e,child,end?child.childNodes.length:0,end)
   }
   return listPoint(owner,m,i,e,node,offset,end)
  }
  const before=document.createRange(),after=document.createRange()
  before.selectNodeContents(e);after.selectNodeContents(e);before.setEnd(node,offset);after.setStart(node,offset)
  const prefix=before.toString(),suffix=after.toString()
  if(!prefix.replace(/[\u200b\r\n]/g,''))return b.start
  if(!suffix.replace(/[\u200b\r\n]/g,''))return b.end
  if(prefix+suffix===raw||prefix+suffix===raw+'\n')return b.start+prefix.length
 }
 const start=point(r.startContainer,r.startOffset,false),end=point(r.endContainer,r.endOffset,true)
 if(start===undefined||end===undefined)return
 const a=typeof start==='number'?start:start.offset,b=typeof end==='number'?end:end.offset
 if(a>=b)return
 return {start:a,end:b,exactText:(typeof start==='number'||start.exact)&&(typeof end==='number'||end.exact)}
}
export function installSelectionContextMenu(root:HTMLElement,host:Host){
 const menu=document.createElement('div')
 menu.className='lmd-selection-menu';menu.hidden=true;menu.setAttribute('role','menu');menu.setAttribute('aria-label','转换选中内容')
 document.body.append(menu)
 let owner:Owner|undefined,commands:Conversion[]=[]
 function close(){owner=undefined;commands=[];menu.hidden=true;menu.replaceChildren()}
 function choose(index:number){
  const saved=owner,command=commands[index];close()
  if(!saved||!command)return
  const live=host.current()&&host.sample()
  if(!live||live.source!==saved.source||live.revision!==saved.revision||live.mode!==saved.mode||live.epoch!==saved.epoch||live.domain!==saved.domain||live.pane!==saved.pane||
     !host.apply(saved,command.plan,'selected-content'))host.notice('未更改原文：请重新选择内容，或在分屏源码中操作。')
 }
 root.addEventListener('contextmenu',e=>{
  close()
  if(!e.cancelable||e.shiftKey||!host.current())return
  const pane=host.pane()
  if(!pane||!(e.target instanceof Node)||!pane.contains(e.target))return
  const sel=document.getSelection(),r=sel?.rangeCount===1&&!sel.isCollapsed?sel.getRangeAt(0):undefined
  if(pane instanceof HTMLTextAreaElement){if(pane.selectionStart===pane.selectionEnd)return}
  else if(!r||!pane.contains(r.commonAncestorContainer))return
  // Right-clicking outside an old range must not capture the native menu.
  else if(e.button===2&&(e.clientX||e.clientY)&&!Array.from(r.getClientRects()).some(a=>e.clientX>=a.left-1&&e.clientX<=a.right+1&&e.clientY>=a.top-1&&e.clientY<=a.bottom+1))return
  const live=host.sample();if(!live||live.pane!==pane)return
  const tested=buildBlockModel(live.source,live.revision,live.render)
  if(!tested.ok)return
  const pick=pane instanceof HTMLTextAreaElement?{start:pane.selectionStart,end:pane.selectionEnd}:richPick(live,tested.model,host,r!)
  if(!pick)return
  const options=selectionConversions(tested.model,pick,live.render)
  if(!options.length)return
  e.preventDefault();e.stopPropagation();owner=live;commands=options
  const box=r?.getBoundingClientRect()??pane.getBoundingClientRect()
  for(const [i,cmd] of commands.entries()){
   const btn=document.createElement('button');btn.type='button';btn.setAttribute('role','menuitem');btn.dataset.convert=cmd.id
   const icon=document.createElement('span');icon.ariaHidden='true';icon.textContent={heading:'H₃',inline:'‹›',fence:'{ }',fold:'▸'}[cmd.id]
   btn.append(icon,document.createTextNode(cmd.label));btn.addEventListener('click',()=>choose(i));menu.append(btn)
  }
  menu.hidden=false
  const left=e.clientX||box.left,top=e.clientY||box.bottom
  menu.style.left=Math.max(4,Math.min(left,innerWidth-menu.offsetWidth-4))+'px'
  menu.style.top=Math.max(4,Math.min(top,innerHeight-menu.offsetHeight-4))+'px'
  ;(menu.firstElementChild as HTMLButtonElement).focus({preventScroll:true})
 },true)
 menu.addEventListener('mousedown',e=>e.preventDefault())
 menu.addEventListener('keydown',e=>{
  const all=Array.from(menu.querySelectorAll('button')),i=all.indexOf(document.activeElement as HTMLButtonElement)
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();const pane=owner?.pane;close();pane?.focus({preventScroll:true});return}
  if(e.key==='Tab'){close();return}
  const next=e.key==='ArrowDown'?(i+1)%all.length:e.key==='ArrowUp'?(i+all.length-1)%all.length:e.key==='Home'?0:e.key==='End'?all.length-1:undefined
  if(next!==undefined){e.preventDefault();all[next]?.focus({preventScroll:true})}
 })
 document.addEventListener('pointerdown',e=>{if(!menu.hidden&&e.target instanceof Node&&!menu.contains(e.target))close()},true)
 document.addEventListener('focusin',e=>{if(!menu.hidden&&e.target instanceof Node&&!menu.contains(e.target))close()},true)
 window.addEventListener('resize',close);window.addEventListener('blur',close);window.addEventListener('pagehide',close)
 document.addEventListener('scroll',e=>{if(!menu.hidden&&e.target instanceof Node&&!menu.contains(e.target))close()},true)
 return {close}
}
