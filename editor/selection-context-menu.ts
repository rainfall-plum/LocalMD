// Every active text selection can use clipboard commands. Specialized
// transformations are offered only when their source and AST can be proved.
// Menu markup is never placed inside the editable DOM.
import {buildBlockModel,blockWitnesses,type BlockModel} from './block-model'
import {mapListSource} from './list-item-move'
import {selectionConversions,type Pick,type Conversion} from './selection-conversion'
import type {BlockControlsOwner} from './block-controls'
type Host=BlockControlsOwner
type Owner=NonNullable<ReturnType<Host['sample']>>
const parent=(node:Node)=>node instanceof Element?node:node.parentElement
// DOM Range offsets count every childNode, not just elements. Chromium can
// place the selection endpoint on a list container between two items.
function elementAtBoundary(host:Element,at:number,end:boolean){
 for(let i=end?at-1:at;i>=0&&i<host.childNodes.length;i+=end?-1:1){
  const child=host.childNodes[i]
  if(child instanceof Element)return child
  if(child.nodeType===Node.TEXT_NODE&&child.textContent?.replace(/[\u200b\s]/g,''))return
 }
}
function selectedText(r:Range){
 const copy=r.cloneContents()
 copy.querySelectorAll('.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type="html-inline"],[contenteditable="false"]').forEach(n=>n.remove())
 return (copy.textContent??'').replace(/[\u200b\r\n]/g,'')
}
function listPoint(owner:Owner,m:BlockModel,index:number,top:Element,node:Node,offset:number,end:boolean):{offset:number;exact:boolean}|undefined{
 if(node instanceof Element&&node.matches('ol,ul')){
  const child=elementAtBoundary(node,offset,end)
  if(!child?.matches('li'))return
  node=child;offset=end?child.childNodes.length:0
 }
 const li=parent(node)?.closest('li')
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
  const before=document.createRange(),after=document.createRange()
  before.selectNodeContents(li);after.selectNodeContents(li)
  before.setEnd(node,offset);after.setStart(node,offset)
  const prefix=selectedText(before),suffix=selectedText(after)
  // Ending exactly before the next label or starting after the prior label
  // does not select that row. Do not include an unselected boundary item.
  if(end&&!prefix.trim())return {offset:block.start+row.start,exact:false}
  if(!end&&!suffix.trim())return {offset:block.start+row.end,exact:false}
  const side=end?suffix:prefix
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
   const child=elementAtBoundary(pane,offset,end);if(!child)return
   const i=host.index(child,m);return i===undefined?undefined:(end?m.blocks[i].end:m.blocks[i].start)
  }
  let e=parent(node);while(e&&e.parentElement!==pane)e=e.parentElement
  if(!e)return
  const i=host.index(e,m)
  if(i===undefined)return
  const b=m.blocks[i],raw=owner.source.slice(b.start,b.end)
  if(e.matches('ul,ol')){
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
type Selected={pane:HTMLElement;range:Range;backward:boolean;startNode:Node;startOffset:number;endNode:Node;endOffset:number}|
 {pane:HTMLTextAreaElement;start:number;end:number;direction:'forward'|'backward'|'none';value:string}
function capture(pane:HTMLElement):Selected|undefined{
 if(pane instanceof HTMLTextAreaElement){
  if(pane.selectionStart!==pane.selectionEnd)return {pane,start:pane.selectionStart,end:pane.selectionEnd,direction:pane.selectionDirection,value:pane.value}
  return
 }
 const sel=document.getSelection()
 if(sel?.rangeCount!==1||sel.isCollapsed)return
 const r=sel.getRangeAt(0)
 if(!pane.contains(r.commonAncestorContainer))return
 return {pane,range:r.cloneRange(),backward:sel.anchorNode===r.endContainer&&sel.anchorOffset===r.endOffset,
  startNode:r.startContainer,startOffset:r.startOffset,endNode:r.endContainer,endOffset:r.endOffset}
}
function belongs(s:Selected){
 return s.pane.isConnected&&('range' in s?s.pane.contains(s.range.commonAncestorContainer)&&!s.range.collapsed&&
  s.range.startContainer===s.startNode&&s.range.endContainer===s.endNode&&s.range.startOffset===s.startOffset&&s.range.endOffset===s.endOffset:
  s.pane.value===s.value&&s.end<=s.pane.value.length&&s.start<s.end)
}
function restore(s:Selected){
 if(!belongs(s))return false
 s.pane.focus({preventScroll:true})
 if('range' in s){
  const sel=document.getSelection();if(!sel)return false
  sel.removeAllRanges();sel.addRange(s.range)
  if(s.backward)sel.setBaseAndExtent(s.range.endContainer,s.range.endOffset,s.range.startContainer,s.range.startOffset)
 }else s.pane.setSelectionRange(s.start,s.end,s.direction)
 return true
}
// Selections include visual rows, not only painted glyphs: list bullets,
// indentation and the blank remainder of a selected line are common menu
// targets. Do not intercept a different row or a neighbouring table cell.
function near(s:Selected,e:MouseEvent){
 if(e.button!==2||!e.clientX&&!e.clientY)return true
 if(!('range' in s))return true // native textarea retains its own selection
 const target=e.target instanceof Element?e.target:undefined
 const cell=target?.closest('td,th')
 if(cell&&!s.range.intersectsNode(cell))return false
 const row=target?.closest('li,p,h1,h2,h3,h4,h5,h6,blockquote,pre,td,th')
 if(row&&s.pane.contains(row)&&!s.range.intersectsNode(row))return false
 const a=s.pane.getBoundingClientRect()
 if(e.clientX<a.left||e.clientX>a.right||e.clientY<a.top||e.clientY>a.bottom)return false
 const rects=Array.from(s.range.getClientRects()).filter(r=>r.height>0&&e.clientY>=r.top-3&&e.clientY<=r.bottom+3)
 if(!rects.length)return false
 if(rects.some(r=>e.clientX>=r.left-3&&e.clientX<=r.right+3))return true
 // A different word on the same line is not a marker/blank-area click.
 const point=document.caretRangeFromPoint?.(e.clientX,e.clientY)
 if(point?.startContainer.nodeType===Node.TEXT_NODE){
  const node=point.startContainer,start=point.startOffset,len=node.textContent?.length??0
  const probe=document.createRange()
  for(const i of [start-1,start]){
   if(i<0||i>=len)continue
   probe.setStart(node,i);probe.setEnd(node,i+1)
   if(Array.from(probe.getClientRects()).some(r=>e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom))return s.range.comparePoint(node,i)===0
  }
 }
 return true
}
export function installSelectionContextMenu(root:HTMLElement,host:Host){
 const menu=document.createElement('div')
 menu.className='lmd-selection-menu';menu.hidden=true;menu.setAttribute('role','menu');menu.setAttribute('aria-label','转换选中内容')
 document.body.append(menu)
 let owner:Owner|undefined,selected:Selected|undefined,pending:Selected|undefined
 function close(){owner=undefined;selected=undefined;pending=undefined;menu.hidden=true;menu.replaceChildren()}
 function fresh(saved:Owner|undefined){
  if(!saved||!host.current())return false
  const live=host.sample()
  return !!live&&live.source===saved.source&&live.revision===saved.revision&&live.mode===saved.mode&&live.epoch===saved.epoch&&live.domain===saved.domain&&live.pane===saved.pane
 }
 function choose(command:Conversion){
  const saved=owner;close()
  if(!saved||!fresh(saved)||!host.apply(saved,command.plan,command.id==='fold'?'selected-fold':'selected-content'))host.notice('未更改原文：请重新选择内容，或在分屏源码中操作。')
 }
 function clipboard(action:'copy'|'cut'|'paste'){
  const saved=owner,s=selected;close()
  if(!s||!host.current()||host.pane()!==s.pane||saved&&!fresh(saved)||action==='cut'&&!saved||!restore(s)){
   host.notice('文档已变化，请重新选择内容。');return
  }
  // Native clipboard events use the existing Markdown/image adapters.
  // Vditor's cut handler invokes execCommand('delete'); nesting it inside
  // another execCommand('cut') fails in Chromium. Never issue a separate
  // synthetic delete that could bypass protected fold/fence cut guards.
  if(action==='cut'){host.notice('请按 Ctrl+X 剪切，或按住 Shift 右键使用浏览器菜单。');return}
  // An opaque iframe cannot read arbitrary clipboard data, either.
  if(action==='paste'){host.notice('请按 Ctrl+V 粘贴，或按住 Shift 右键使用浏览器菜单。');return}
  try{if(!document.execCommand('copy'))host.notice('未取得剪贴板权限，请按 Ctrl+C。')}
  catch{host.notice('未取得剪贴板权限，请按 Ctrl+C。')}
 }
 // Chromium may collapse the selection on a right mousedown before the
 // contextmenu event, especially beside a list marker or trailing text. Keep
 // that exact earlier range for this gesture only, not a remembered old one.
 root.addEventListener('mousedown',e=>{
  pending=undefined
  const pane=host.pane()
  if(e.button!==2||e.shiftKey||!host.current()||!pane||!(e.target instanceof Node)||!pane.contains(e.target))return
  const s=capture(pane)
  // Let textarea manage its native selection/caret on a right click.
  if(!s||!('range' in s)||!near(s,e))return
  pending=s;e.preventDefault()
 },true)
 root.addEventListener('contextmenu',e=>{
  const prior=pending;close()
  if(!e.cancelable||e.shiftKey||!host.current())return
  const pane=host.pane()
  if(!pane||!(e.target instanceof Node)||!pane.contains(e.target))return
  const s=prior?.pane===pane&&belongs(prior)&&near(prior,e)?prior:capture(pane)
  if(!s||!near(s,e))return
  const live=host.sample()
  let options:Conversion[]=[]
  if(!belongs(s)||host.pane()!==pane||!host.current())return
  if(live?.pane===pane)try{
   const tested=buildBlockModel(live.source,live.revision,live.render)
   if(tested.ok){
    const pick='range' in s?richPick(live,tested.model,host,s.range):{start:s.start,end:s.end}
    if(pick)options=selectionConversions(tested.model,pick,live.render)
   }
  }catch{/* Native clipboard commands still work when structure cannot be mapped. */}
  e.preventDefault();e.stopPropagation();owner=live;selected=s
  const box='range' in s?s.range.getBoundingClientRect():pane.getBoundingClientRect()
  const item=(label:string,icon:string,run:()=>void,shortcut?:string)=>{
   const btn=document.createElement('button');btn.type='button';btn.setAttribute('role','menuitem')
   const glyph=document.createElement('span');glyph.ariaHidden='true';glyph.textContent=icon
   btn.append(glyph,document.createTextNode(label))
   if(shortcut){const key=document.createElement('kbd');key.textContent=shortcut;key.ariaHidden='true';btn.append(key)}
   btn.addEventListener('click',run);menu.append(btn)
   return btn
  }
  for(const cmd of options)item(cmd.label,{heading:'H₃',inline:'‹›',fence:'{ }',fold:'▸'}[cmd.id],()=>choose(cmd)).dataset.convert=cmd.id
  if(options.length){
   const line=document.createElement('hr');line.setAttribute('role','separator');menu.append(line)
  }
  item('复制','C',()=>clipboard('copy'),'Ctrl+C').dataset.clipboard='copy'
  if(live)item('返回编辑区剪切','X',()=>clipboard('cut'),'Ctrl+X').dataset.clipboard='cut'
  item('返回编辑区粘贴','V',()=>clipboard('paste'),'Ctrl+V').dataset.clipboard='paste'
  const hint=document.createElement('small')
  hint.textContent=options.length?'Shift + 右键打开浏览器菜单':'此选区暂无安全转换；Shift + 右键打开浏览器菜单'
  menu.append(hint);menu.hidden=false
  const left=e.clientX||box.left,top=e.clientY||box.bottom
  menu.style.left=Math.max(4,Math.min(left,innerWidth-menu.offsetWidth-4))+'px'
  menu.style.top=Math.max(4,Math.min(top,innerHeight-menu.offsetHeight-4))+'px'
  ;(menu.querySelector('button') as HTMLButtonElement).focus({preventScroll:true})
 },true)
 menu.addEventListener('mousedown',e=>e.preventDefault())
 menu.addEventListener('keydown',e=>{
  const all=Array.from(menu.querySelectorAll('button')),i=all.indexOf(document.activeElement as HTMLButtonElement)
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();const s=selected;close();if(s&&host.pane()===s.pane&&host.current())restore(s);return}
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
