// Floating selection UI is a separate, ephemeral view. The settled gesture
// uses one cached source model; extended type choices are proved on demand.
// Browser context menus and native ClipboardEvent handling are untouched.
import {buildBlockModel,blockWitnesses,BLOCK_LIMITS,type BlockModel} from './block-model'
import {describeWindow,selectionPlanningWindow,type SelectionWindow} from './selection-planning-window'
import {mapListSource} from './list-item-move'
import {selectionBlockTypes,selectionConversions,selectionClearFormat,clearLeafPlan,clearProbe,prepareInlineRows,planRowFormatting,planPlainListExit,type InlineRowPick,type RowAction,type Pick,type Conversion} from './selection-conversion'
import type {BlockControlsOwner} from './block-controls'
import {selectionIcon as glyph,type SelectionIcon} from './selection-icons'
import {planWysInlineCode} from './inline-code-selection'
import {placeSelectionPair,placeTypeMenu,type PopupRect} from './selection-obstacle'
import {panelGuardRects} from './context-anchor'
type Identity={pane:HTMLElement;mode:Owner['mode'];epoch:number;domain:string}
type Host=BlockControlsOwner&{gestureIdentity:()=>Identity|undefined;settleNative:(pane:HTMLElement,force:boolean,discard?:boolean)=>void;serializeInlineProbe:(html:string)=>string|undefined;canNativeFormat:(name:string)=>boolean;nativeOwnerCurrent:(owner:Owner)=>boolean;prepareNativeFormat:(owner:Owner)=>boolean;finishNativeFormat:(owner:Owner)=>void}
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
const ignoredSelectionText='.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type="html-inline"],[contenteditable="false"]'
type Retention={scope?:HTMLElement;inlineClear?:boolean;pane:HTMLElement;text:string;start:number;end:number;backward:boolean;source:boolean}
type VisibleLeaf={node:Text;start:number;end:number}
const selectionChars=(s:string)=>s.replace(/[\u200b\r\n]/g,'')
// Capture logical, positional text coordinates. They are used only across
// the synchronous command on this editor, never to search another document
// for the same spelling. The bound also limits work on very large notes.
function visibleProjection(pane:HTMLElement){
 const leaves:VisibleLeaf[]=[],parts:string[]=[],walk=document.createTreeWalker(pane,NodeFilter.SHOW_TEXT)
 let length=0,count=0
 for(let n=walk.nextNode();n;n=walk.nextNode()){
  if(++count>8192)return
  if(!(n instanceof Text)||n.parentElement?.closest(ignoredSelectionText))continue
  const part=selectionChars(n.data)
  if(!part.length)continue
  if(length+part.length>131072)return
  leaves.push({node:n,start:length,end:length+part.length});parts.push(part);length+=part.length
 }
 return {text:parts.join(''),leaves}
}
function visibleOffsets(s:Extract<Selected,{range:Range}>,projection:NonNullable<ReturnType<typeof visibleProjection>>){
 let start:number|undefined,end:number|undefined
 for(const leaf of projection.leaves){
  const n=leaf.node
  if(!s.range.intersectsNode(n))continue
  const a=n===s.startNode?s.startOffset:0,b=n===s.endNode?s.endOffset:n.length
  if(a>=b)continue
  const lo=leaf.start+selectionChars(n.data.slice(0,a)).length,hi=leaf.start+selectionChars(n.data.slice(0,b)).length
  if(lo===hi)continue
  start??=lo;end=hi
 }
 if(start===undefined||end===undefined||start>=end||projection.text.slice(start,end)!==selectedText(s.range))return
 return {start,end}
}
function retainSelection(s:Selected,local=false):Retention|undefined{
 if(!belongs(s))return
 if(!('range' in s))return {pane:s.pane,text:s.value,start:s.start,end:s.end,backward:s.direction==='backward',source:true}
 const block=local&&topBlock(s,s.startNode)
 // A native mark within one ordinary paragraph does not need a walk of
 // every other paragraph. Never re-find a detached block by its text.
 const scope=block instanceof HTMLElement&&block.matches('p')&&block.contains(s.endNode)?block:undefined
 const projection=visibleProjection(scope??s.pane),points=projection&&visibleOffsets(s,projection)
 if(!projection||!points)return
 return {pane:s.pane,scope,text:projection.text,...points,backward:s.backward,source:false}
}
function retainedOffsets(w:Retention,next:string){
 const {text,start,end}=w
 if(next===text)return {start,end}
 const prefix=text.slice(0,start),suffix=text.slice(end),chosen=text.slice(start,end)
 // A changed region is only eligible if both surrounding witnesses are
 // byte-exact. Never locate an equal label elsewhere in the document.
 if(next.startsWith(prefix)&&next.endsWith(suffix)&&next.length>=prefix.length+suffix.length){
  const middle=next.slice(prefix.length,next.length-suffix.length),offset=middle.indexOf(chosen)
  if(offset>=0&&middle.indexOf(chosen,offset+1)<0)return {start:start+offset,end:start+offset+chosen.length}
  // Source mode explicitly displays syntax: an exact replaced range may
  // now contain formatting delimiters rather than the previous literal.
  if(w.source&&middle.trim())return {start,end:start+middle.length}
 }
 // Removing Markdown delimiters can change the source just outside the
 // selected label. Restrict recovery to the exact changed span bounded
 // by the unchanged prefix and suffix, never the entire new document.
 if(w.inlineClear&&!w.source){
  // IR briefly shows freshly inserted Markdown markers in ordinary Text
  // nodes. Clearing the proved source removes those markers, not the word.
  // Keep only an exact positional match bounded by those same delimiters.
  for(let n=1;n<=8&&n<=start&&n<=text.length-end;n++){
   const left=text.slice(start-n,start),right=text.slice(end,end+n)
   if(!/^[*_~\x60]+$/.test(left)||Array.from(left).reverse().join('')!==right)continue
   if(text.slice(0,start-n)+chosen+text.slice(end+n)===next)return {start:start-n,end:end-n}
  }
 }
 if(w.source){
  let a=0,b=text.length,c=next.length
  while(a<b&&a<c&&text[a]===next[a])a++
  while(b>a&&c>a&&text[b-1]===next[c-1]){b--;c--}
  if(start>=a&&end<=b){
   const middle=next.slice(a,c),offset=middle.indexOf(chosen)
   if(offset>=0&&middle.indexOf(chosen,offset+1)<0)return {start:a+offset,end:a+offset+chosen.length}
  }
 }
}
function logicalPoint(leaves:VisibleLeaf[],at:number,forward:boolean):[Text,number]|undefined{
 for(const leaf of leaves){
  if(forward?at<leaf.start||at>=leaf.end:at<=leaf.start||at>leaf.end)continue
  let seen=leaf.start
  for(let i=0;i<leaf.node.length;i++){
   if(/[\u200b\r\n]/.test(leaf.node.data[i]))continue
   if(forward&&seen===at)return [leaf.node,i]
   if(!forward&&++seen===at)return [leaf.node,i+1]
   if(forward)seen++
  }
 }
}
function restoreRetained(w:Retention){
 const pane=w.pane
 if(!pane.isConnected||document.activeElement!==pane)return false
 if(pane instanceof HTMLTextAreaElement){
  const offsets=retainedOffsets(w,pane.value);if(!offsets)return false
  const a=pane.selectionStart,b=pane.selectionEnd,old=w.text.slice(w.start,w.end).trim()
  const already=a>=offsets.start&&b<=offsets.end&&a<b&&pane.value.slice(a,b).trim()===old
  pane.setSelectionRange(already?a:offsets.start,already?b:offsets.end,w.backward?'backward':'forward')
  return pane.selectionStart!==pane.selectionEnd
 }
 if(w.scope&&w.scope.parentElement!==pane)return false
 const projection=visibleProjection(w.scope??pane),offsets=projection&&retainedOffsets(w,projection.text)
 if(!projection||!offsets)return false
 const live=capture(pane),actual=live&&'range' in live?visibleOffsets(live,projection):undefined
 // Native bold/italic can trim edge whitespace; keep its proven, narrower
 // range so the next operation sees the actual marks rather than spaces.
 const old=w.text.slice(w.start,w.end).trim()
 const p=actual&&actual.start>=offsets.start&&actual.end<=offsets.end&&projection.text.slice(actual.start,actual.end).trim()===old?actual:offsets
 const anchor=logicalPoint(projection.leaves,w.backward?p.end:p.start,!w.backward),focus=logicalPoint(projection.leaves,w.backward?p.start:p.end,w.backward)
 const sel=document.getSelection()
 if(!anchor||!focus||!sel)return false
 sel.setBaseAndExtent(...anchor,...focus)
 const restored=capture(pane)
 return !!restored&&'range' in restored&&selectedText(restored.range)===projection.text.slice(p.start,p.end)
}

const formatLabels={bold:'加粗',italic:'斜体',strike:'删除线',link:'链接','inline-code':'行内代码'} as const
type NativeFormat=keyof typeof formatLabels
const formatTags:Record<NativeFormat,string>={bold:'strong,b',italic:'em,i',strike:'s,strike,del',link:'a,[data-type="a"]','inline-code':'code'}
function liveSelection(s:Selected){
 if(!('range' in s))return s.pane.selectionStart===s.start&&s.pane.selectionEnd===s.end&&s.pane.selectionDirection===s.direction
 const sel=document.getSelection()
 if(!sel||sel.rangeCount!==1||sel.isCollapsed)return false
 const r=sel.getRangeAt(0)
 return r.startContainer===s.startNode&&r.endContainer===s.endNode&&r.startOffset===s.startOffset&&r.endOffset===s.endOffset&&
  (sel.anchorNode===r.endContainer&&sel.anchorOffset===r.endOffset)===s.backward
}
function markAt(s:Selected,name:NativeFormat){
 if(!('range' in s))return
 const mark=parent(s.startNode)?.closest(formatTags[name])
 return mark&&s.pane.contains(mark)&&mark.contains(s.endNode)?mark:undefined
}
function localBlock(s:Selected,n:Node){
 const e=parent(n)?.closest('p,h1,h2,h3,h4,h5,h6,li,td,th')
 return e&&s.pane.contains(e)?e:undefined
}
function topBlock(s:Selected,n:Node){
 let e=parent(n)
 while(e&&e.parentElement!==s.pane)e=e.parentElement
 return e
}
// Basic marks retain the native editor's supported range semantics. Do not
// send a range which is structurally unsafe to the link/code commands (or an
// IR insertion that flattens selected inline nodes). The toolbar is useful
// even when one particular command cannot operate on the current selection.
function nativeSafe(s:Selected,name:NativeFormat,mode:Owner['mode']){
 if(!('range' in s)){
  const text=s.value.slice(s.start,s.end)
  if(name==='link'&&/[\r\n]/.test(text)||name==='inline-code'&&/\n[ \t]*\n/.test(text))return false
  if(name==='inline-code'&&text.includes('\x60'))return false
  // The source cross-paragraph adapter owns blank-line runs. Don't turn
  // separate list/code/heading lines into a single inline delimiter span.
  if(/(?:^|\n) {0,3}(?:[-+*] |\d{1,9}[.)] |#{1,6} |>|[\x60~]{3,})/.test(text)&&/\n/.test(text))return false
  return true
 }
 const r=s.range,el=parent(s.startNode),end=parent(s.endNode)
 if(!el||!end)return false
 const frag=r.cloneContents(),text=r.toString()
 const protectedSelector='pre,[data-type="code-block"],img,input,textarea,[contenteditable=false],[data-lmd-fold-token]'
 const protectedAt=(n:Element)=>{const owner=n.closest(protectedSelector);return owner&&owner!==s.pane&&s.pane.contains(owner)}
 if(protectedAt(el)||protectedAt(end)||frag.querySelector(protectedSelector))return false
 const mark=markAt(s,name),a=localBlock(s,s.startNode),b=localBlock(s,s.endNode),inline=name==='inline-code',link=name==='link'
 if(el.closest('code')||end.closest('code')){
  if(!inline||!mark||text.replace(/[\u200b]/g,'')!==mark.textContent?.replace(/[\u200b]/g,''))return false
 }
 if(inline||link){
  if(!a||a!==b)return false
  if(link&&s.startNode!==s.endNode&&!mark&&(el!==end||frag.querySelector('*')))return false
  if(mode==='ir'&&(s.startNode!==s.endNode&&!mark&&frag.querySelector('.vditor-ir__node,strong,b,em,i,s,strike,del,a,code,.vditor-ir__marker')||/[<>&]/.test(text)))return false
  if(mark&&text.replace(/[\u200b]/g,'')!==mark.textContent?.replace(/[\u200b]/g,''))return false
  if(inline&&mode==='wysiwyg'&&!mark){
   const decision=planWysInlineCode(s.pane,r,document.getSelection())
   if(decision.kind==='protect')return false
   if(decision.kind==='whole')return true
   if(!(r.startContainer instanceof Text))return false
   // Native Range.surroundContents cannot partially contain an Element.
   const common=r.commonAncestorContainer
   for(const endpoint of [r.startContainer,r.endContainer])
    for(let n:Node|null=endpoint;n&&n!==common;n=n.parentNode)if(n instanceof Element)return false
  }
  return true
 }
 if(mode==='wysiwyg')return true
 // IR's native same-block insertion consumes selected DOM text. Leave
 // mixed inline nodes alone; the existing cross-paragraph plan safely
 // handles separate plain paragraphs, including partial end points.
 if(mark&&text.replace(/[\u200b]/g,'')!==mark.textContent?.replace(/[\u200b]/g,''))return false
 if(/[<>&]/.test(text))return false
 return topBlock(s,s.startNode)!==topBlock(s,s.endNode)||s.startNode===s.endNode||
  !frag.querySelector('.vditor-ir__node,strong,b,em,i,s,strike,del,a,code,.vditor-ir__marker,br')
}

// Chromium may leave an endpoint on LI/UL, the next line at offset zero,
// or an IR marker. For inline commands compare the actual selected visible
// text nodes; never mistake those structural endpoints for a second label.
function inlineRange(s:Extract<Selected,{range:Range}>){
 const range=s.range,doc=s.pane.ownerDocument,common=range.commonAncestorContainer
 const ignored='.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type="html-inline"],[contenteditable=false]'
 const denied='pre,[data-type="code-block"],img,textarea,br,[contenteditable=false]:not(input)'
 const inProtectedChild=(node:Node)=>{const el=parent(node)?.closest(denied);return !!el&&el!==s.pane&&s.pane.contains(el)}
 if(inProtectedChild(s.startNode)||inProtectedChild(s.endNode))return
 if(common instanceof Element&&range.cloneContents().querySelector(denied))return
 const walker=doc.createTreeWalker(common,NodeFilter.SHOW_TEXT)
 walker.currentNode=range.startContainer
 let n:Node|null=range.startContainer
 const leaves:{node:Text;a:number;b:number}[]=[]
 for(let steps=0;n&&steps++<2048;n=walker.nextNode()){
  if(n instanceof Text){
   if(range.comparePoint(n,0)>0)break
   if(!range.intersectsNode(n)||n.parentElement?.closest(ignored))continue
   let a=n===s.startNode?s.startOffset:0,b=n===s.endNode?s.endOffset:n.length
   while(a<b&&/[\u200b\r\n]/.test(n.data[a]))a++
   while(b>a&&/[\u200b\r\n]/.test(n.data[b-1]))b--
   if(b>a)leaves.push({node:n,a,b})
  }
  if(n===range.endContainer&&n instanceof Text)break
 }
 const first=leaves[0],last=leaves.at(-1)
 if(!first||!last)return
 const r=range.cloneRange();r.setStart(first.node,first.a);r.setEnd(last.node,last.b)
 // If the traversal budget ended early or a meaningful boundary was omitted,
 // reject instead of silently applying the format to a shorter selection.
 const visible=leaves.map(v=>v.node.data.slice(v.a,v.b)).join('').replace(/[\u200b\r\n]/g,'')
 if(visible!==selectedText(range))return
 return {leaves,selection:{...s,range:r,startNode:first.node,endNode:last.node,startOffset:first.a,endOffset:last.b}}
}
function richRowPicks(s:Extract<Selected,{range:Range}>,hit:ReturnType<typeof inlineRange>,m:BlockModel,host:Host):InlineRowPick[]|undefined{
 if(!hit)return
 const groups:{el:Element;first:typeof hit.leaves[number];last:typeof hit.leaves[number]}[]=[]
 for(const leaf of hit.leaves){
  const el=leaf.node.parentElement?.closest('p,li')
  if(!el||!s.pane.contains(el))return
  // A loose list's label paragraph still belongs to the list item, not
  // to a standalone top-level paragraph with the same spelling.
  const li=el.closest('li'),owner=li??el
  if(groups.at(-1)?.el===owner)groups.at(-1)!.last=leaf
  else groups.push({el:owner,first:leaf,last:leaf})
  if(groups.length>128)return
 }
 const roots=new Map<Element,{index:number;items:Element[]}>(),out:InlineRowPick[]=[]
 for(const {el,first,last} of groups){
  const top=topBlock(s,el);if(!top)return
  let rec=roots.get(top)
  if(!rec){
   const index=host.index(top,m);if(index===undefined)return
   rec={index,items:top.matches('ul,ol')?Array.from(top.querySelectorAll('li')):[]};roots.set(top,rec)
  }
  const item=el.matches('li')?rec.items.indexOf(el):-1
  if(item<0&&!(top===el&&el.matches('p')))return
  const label=el.firstElementChild?.matches('p')?el.firstElementChild:el
  const whole=document.createRange();whole.selectNodeContents(label)
  if(label===el&&item>=0){const child=Array.from(el.children).find(c=>c.matches('ul,ol,blockquote,pre,div,table'));if(child)whole.setEndBefore(child)}
  if(whole.comparePoint(first.node,first.a)!==0||whole.comparePoint(last.node,last.b)!==0)return
  const pre=whole.cloneRange();pre.setEnd(first.node,first.a)
  const tail=whole.cloneRange();tail.setEnd(last.node,last.b)
  const observed=selectedText(whole)
  out.push({index:rec.index,item,start:selectedText(pre).length,end:selectedText(tail).length,observed})
 }
 return out
}

// Only a genuinely styled visible leaf is offered through the native fallback.
// The expensive ownership check runs on an explicit clear, not on hover/open.
// It edits a detached copy with a unique text witness, never the live DOM.
function richClearLeaf(s:Extract<Selected,{range:Range}>,live:Owner){
 let direct=s
 if(s.startNode!==s.endNode||!(s.startNode instanceof Text)){
  const hit=inlineRange(s)
  if(!hit)return
  const outsideSpace=(v:typeof hit.leaves[number])=>/^[ \t\u00a0]+$/.test(v.node.data.slice(v.a,v.b))&&
    !v.node.parentElement?.closest('b,strong,em,i,s,strike,del,code,a,[data-type="a"]')
  let i=0,j=hit.leaves.length-1
  while(i<j&&outsideSpace(hit.leaves[i]))i++
  while(j>i&&outsideSpace(hit.leaves[j]))j--
  if(i!==j)return
  const leaf=hit.leaves[i];direct={...s,startNode:leaf.node,startOffset:leaf.a,endNode:leaf.node,endOffset:leaf.b}
 }
 if(!(direct.startNode instanceof Text))return
 const el=direct.startNode.parentElement
 const protectedEl=el?.closest(ignoredSelectionText+',pre,[data-type="code-block"]')
 if(!el||protectedEl&&protectedEl!==direct.pane&&direct.pane.contains(protectedEl))return
 const mark=el.closest('b,strong,em,i,s,strike,del,code,a,[data-type="a"]')
 if(!mark||!direct.pane.contains(mark)){
  // IR can temporarily leave **中文** as a single text node after its
  // toolbar command. Prove the local source instead of requiring <strong>.
  if(live.mode!=='ir'||!Array.from(el.childNodes).every(n=>n instanceof Text||n instanceof HTMLElement&&n.tagName==='WBR'))return
  const raw=el.textContent??''
  if(raw.length>4096)return
  const before=document.createRange();before.selectNodeContents(el);before.setEnd(direct.startNode,direct.startOffset)
  const a=before.toString().length,b=a+direct.endOffset-direct.startOffset
  if(!/[*_~\x60\[]/.test(raw.slice(0,a))||!/[*_~\x60\]]/.test(raw.slice(b))||
     !clearLeafPlan(raw,live.revision,a,b,live.render))return
 }
 let a=direct.startOffset,b=direct.endOffset
 // Vditor inserts a leading caret-only ZWSP inside WYS inline code.
 // Chromium can include it on a drag from the text's visible left edge.
 if(mark?.matches('code')&&live.mode==='wysiwyg'&&a===0&&direct.startNode.data.startsWith('\u200b'))a++
 const value=direct.startNode.data.slice(a,b)
 if(!value||value.length>4096||/[\r\n\u200b]/.test(value))return
 return {node:direct.startNode,start:a,end:b,value}
}
function sourceProbeOffset(raw:string,probe:string,chosen:string,table:boolean){
 const trim=(v:string)=>v.replace(/\n+$/,'')
 raw=trim(raw);probe=trim(probe)
 const at=probe.indexOf(clearProbe)
 if(at<0||probe.indexOf(clearProbe,at+1)>=0||raw.includes(clearProbe))return
 if(probe.slice(0,at)+chosen+probe.slice(at+clearProbe.length)===raw)return at
 if(!table)return
 // GFM may repad every cell when our witness changes a column's width.
 // Trust only a proven table sibling, same rows/cells and unchanged labels.
 // Never split escaped/inline pipes; leave ambiguous input untouched.
 const aa=raw.split('\n'),bb=probe.split('\n')
 if(aa.length!==bb.length||aa.length<2||aa.some(l=>l.includes('\\|')))return
 let offset=0,result:number|undefined
 for(let r=0;r<aa.length;r++){
  const as=aa[r].split('|'),bs=bb[r].split('|');if(as.length!==bs.length)return
  let col=0
  for(let c=0;c<as.length;c++){
   const old=as[c].trim(),next=bs[c].trim(),j=next.indexOf(clearProbe)
   if(j>=0){
    if(r===1||next.slice(0,j)+chosen+next.slice(j+clearProbe.length)!==old||result!==undefined)return
    result=offset+col+(as[c].length-as[c].trimStart().length)+j
   }else if(old!==next&&!(r===1&&/^:?-+:?$/.test(old)&&old.replace(/-+/,'-')===next.replace(/-+/,'-')))return
   col+=as[c].length+1
  }
  offset+=aa[r].length+1
 }
 return result
}
function clearUnknownAllowed(source:string){
 return source.length<=128*1024&&!/^\uFEFF?(---|\+\+\+)[ \t]*\r?\n/.test(source)&&
  !/<!--\s*localmd:|\x60lmd:toggle\x60|<(?:details|summary)\b/i.test(source)
}
function sourceLineClearable(s:Extract<Selected,{value:string}>,live:Owner){
 if(s.end-s.start>4096||s.value.slice(s.start,s.end).includes('\n'))return false
 const a=s.value.lastIndexOf('\n',Math.max(0,s.start-1))+1,z=s.value.indexOf('\n',s.end),lineEnd=z<0?s.value.length:z
 if(lineEnd-a>4096||!/[*_~\x60\[]/.test(s.value.slice(a,s.start))||!/[*_~\x60\]]/.test(s.value.slice(s.end,lineEnd)))return false
 return !!clearLeafPlan(s.value.slice(a,lineEnd),live.revision,s.start-a,s.end-a,live.render)
}
function clearScopeAllowed(b:BlockModel['blocks'][number]|undefined,source:string){
 return b?!b.protected||b.movable&&b.type==='NodeList':clearUnknownAllowed(source)
}
function clearNativeLeaf(live:Owner,s:Selected,host:Host,model?:BlockModel):Conversion|undefined{
 let start:number,end:number,from=0,to=live.source.length,index=-1
 if('range' in s){
  const leaf=richClearLeaf(s,live);if(!leaf)return
  const top=topBlock(s,leaf.node);if(!top)return
  const idx=model?host.index(top,model):undefined,b=idx===undefined?undefined:model!.blocks[idx]
  if(!clearScopeAllowed(b,live.source))return
  const root=b?top:s.pane
  if(b){from=b.start;to=b.end;index=b.index}
  if(to-from>128*1024)return
  const path:number[]=[]
  for(let n:Node=leaf.node;n!==root;){const p=n.parentNode;if(!p)return;path.unshift(Array.prototype.indexOf.call(p.childNodes,n));n=p}
  const copy=root.cloneNode(true) as HTMLElement
  let n:Node=copy;for(const i of path)n=n.childNodes[i]
  if(!(n instanceof Text)||n.data!==leaf.node.data)return
  n.replaceData(leaf.start,leaf.end-leaf.start,clearProbe)
  const serialized=host.serializeInlineProbe(b?copy.outerHTML:copy.innerHTML)
  if(serialized===undefined)return
  const off=sourceProbeOffset(live.source.slice(from,to),serialized,leaf.value,b?.type==='NodeTable')
  if(off===undefined)return
  start=from+off;end=start+leaf.value.length
 }else{
  start=s.start;end=s.end
  const b=model?.blocks.find(b=>start>=b.start&&end<=b.end)
  if(!clearScopeAllowed(b,live.source))return
  if(b){from=b.start;to=b.end;index=b.index}
 }
 return clearLeafPlan(live.source,live.revision,start,end,live.render,from,to,model&&index>=0?{model,index}:undefined)
}

function blockName(s:Selected,model?:BlockModel,pick?:Pick){
 if(!('range' in s)){
  if(!model||!pick)return '源码'
  const a=model.blocks.findIndex(b=>pick.start>=b.start&&pick.start<b.end),b=model.blocks.findIndex(z=>pick.end>z.start&&pick.end<=z.end)
  const nodes=blockWitnesses(model)
  if(a<0||b<0||!nodes)return '源码'
  if(a!==b&&model.blocks.slice(a,b+1).some(z=>z.type!==model.blocks[a].type))return '多种块'
  const n=nodes[a]
  return n.Type==='NodeHeading'?'H'+n.HeadingLevel:n.Type==='NodeList'?(n.ListData as {Typ?:number})?.Typ===1?'有序列表':(n.ListData as {Typ?:number})?.Typ===3?'任务列表':'无序列表':n.Type==='NodeBlockquote'?'引用':n.Type==='NodeTable'?'表格':n.Type==='NodeCodeBlock'?'代码块':'正文'
 }
 const label=(node:Node)=>{
  const el=parent(node)?.closest('li,blockquote,h1,h2,h3,h4,h5,h6,pre,[data-type="code-block"],td,th,p')
  if(!el||el===s.pane||!s.pane.contains(el))return '正文'
  const li=el.closest('li')
  if(li&&s.pane.contains(li)){
   if(li.hasAttribute('data-lmd-fold'))return '折叠列表'
   if(li.querySelector(':scope > input[type=checkbox],:scope > p > input[type=checkbox]'))return '任务列表'
   return li.parentElement?.matches('ol')?'有序列表':'无序列表'
  }
  if(el.matches('h1,h2,h3,h4,h5,h6'))return el.tagName.toUpperCase()
  if(el.matches('pre,[data-type="code-block"]'))return '代码块'
  if(el.matches('td,th'))return '表格'
  if(el.closest('blockquote'))return '引用'
  return '正文'
 }
 const a=label(s.startNode),b=label(s.endNode)
 return a===b?a:'多种块'
}
type Bounds={left:number;right:number;top:number;bottom:number;width:number;height:number}
function sourceBounds(s:Extract<Selected,{value:string}>,point?:{x:number;y:number}):Bounds[]{
 const p=s.pane,box=p.getBoundingClientRect()
 // Textarea has no Range geometry. Use the bounded mirror for stable
 // forward/reverse selection geometry; retain a cheap large-file fallback.
 if(s.value.length>64*1024){
  if(point&&point.x>=box.left&&point.x<=box.right&&point.y>=box.top&&point.y<=box.bottom)
   return [{left:point.x,right:point.x,top:point.y-12,bottom:point.y+12,width:0,height:24}]
  return [box]
 }
 const mirror=document.createElement('div'),style=getComputedStyle(p)
 mirror.style.cssText='position:fixed;visibility:hidden;pointer-events:none;left:-100000px;top:0;box-sizing:border-box;border:0;margin:0;height:auto;'
 for(const key of ['font-family','font-size','font-weight','font-style','font-variant','line-height','letter-spacing','word-spacing','tab-size','padding-top','padding-right','padding-bottom','padding-left','word-break','overflow-wrap','direction','text-indent'])mirror.style.setProperty(key,style.getPropertyValue(key))
 mirror.style.width=p.clientWidth+'px';mirror.style.whiteSpace=p.wrap==='off'?'pre':'pre-wrap'
 const span=document.createElement('span');span.textContent=s.value.slice(s.start,s.end)
 mirror.append(s.value.slice(0,s.start),span,s.value.slice(s.end)||'\u200b');document.body.append(mirror)
 try{
  const b=mirror.getBoundingClientRect()
  return Array.from(span.getClientRects(),r=>{
   const left=box.left+p.clientLeft+r.left-b.left-p.scrollLeft,top=box.top+p.clientTop+r.top-b.top-p.scrollTop
   return {left,top,right:left+r.width,bottom:top+r.height,width:r.width,height:r.height}
  })
 }finally{mirror.remove()}
}
const clamp=(x:number,min:number,max:number)=>Math.max(min,Math.min(x,max))
const typeGlyph:Record<Conversion['id'],SelectionIcon>={
 clear:'clear',paragraph:'paragraph',heading:'h3',h1:'h1',h2:'h2',h4:'h4',h5:'h5',h6:'h6',bullet:'bullet',ordered:'ordered',quote:'quote',inline:'inline-code',fence:'fence',fold:'fold'
}
const currentTypeIcons:Record<string,SelectionIcon>={
 正文:'paragraph',源码:'inline-code',无序列表:'bullet',有序列表:'ordered',折叠列表:'fold',任务列表:'task',引用:'quote',表格:'table',代码块:'fence',H1:'h1',H2:'h2',H3:'h3',H4:'h4',H5:'h5',H6:'h6'
}
export function installSelectionToolbar(root:HTMLElement,host:Host){
 const toolbar=document.createElement('div'),types=document.createElement('div')
 toolbar.className='lmd-selection-toolbar';toolbar.hidden=true;toolbar.setAttribute('role','toolbar');toolbar.setAttribute('aria-label','选区编辑工具栏')
 toolbar.setAttribute('aria-keyshortcuts','Alt+Shift+F')
 types.className='lmd-selection-types';types.id='lmd-selection-types';types.hidden=true;types.setAttribute('role','menu');types.setAttribute('aria-label','转换选中内容')
 // The two strokes are portals, never editable nodes or hit targets.
 // Drawing them on a common fixed device-pixel grid avoids Chromium
 // separately rasterizing the real window's translated border.
 const edgePalette=document.createElement('div'),edgeNative=document.createElement('div')
 edgePalette.className='lmd-pair-edgeline lmd-pair-edgeline--palette';edgeNative.className='lmd-pair-edgeline lmd-pair-edgeline--native'
 for(const edge of [edgePalette,edgeNative]){edge.setAttribute('aria-hidden','true');edge.hidden=true}
 document.body.append(toolbar,types,edgePalette,edgeNative)
 type Proof={live:Owner;model:BlockModel;pick:Pick;base:Conversion[];types?:Conversion[];window?:SelectionWindow;windowBase?:Conversion[]}
 let cache:{live:Owner;model:BlockModel|undefined;last?:Proof;inlineKey?:string;inlinePlans?:Map<RowAction,ReturnType<typeof planRowFormatting>>}|undefined,proof:Proof|undefined,viewOwner:Owner|undefined
 let enabled=true,selected:Selected|undefined,owner:Owner|undefined,pointerId:number|undefined,composing=false,point:{x:number;y:number}|undefined
 let settledFrame=0,settledGeneration=0,cancelledKey:Identity|undefined
 function cancelSettled(){settledGeneration++;cancelAnimationFrame(settledFrame);settledFrame=0}
 let refreshFrame=0,refreshTask=0,pendingRefresh:Selected|undefined,formatting=false
 let initialProof=false,initialText:string|undefined,gesture:Identity|undefined,gestureGeneration=0
 let inertPress:{pointer:number;button:HTMLButtonElement}|undefined
 function sameGesture(id:Identity|undefined){
  const live=host.gestureIdentity()
  return !!id&&!!live&&live.epoch===id.epoch&&live.mode===id.mode&&live.domain===id.domain&&live.pane===id.pane
 }
 // A settled gesture already flushed this exact source. A one-shot DOM
 // witness makes its native-command preflight reusable only until the
 // first edit, DOM replacement, attribute change or permission/revision
 // boundary. takeRecords() also sees synchronous unobserved mutations.
 let observed:Owner|undefined
 const changed=new MutationObserver(stopWatching)
 function stopWatching(){observed=undefined;changed.disconnect()}
 function watch(live:Owner){
  stopWatching();observed=live
  if(live.mode!=='sv')changed.observe(live.pane,{subtree:true,attributes:true,characterData:true,childList:true})
 }
 function unchangedView(live:Owner){
  if(!observed||observed.pane!==live.pane||observed.source!==live.source||observed.revision!==live.revision||
     observed.epoch!==live.epoch||observed.domain!==live.domain||observed.mode!==live.mode)return false
  if(changed.takeRecords().length||!host.nativeOwnerCurrent(live)||
     (live.pane instanceof HTMLTextAreaElement&&live.pane.value!==live.source)){stopWatching();return false}
  return true
 }
 function beforeNative(s:Selected,name:NativeFormat){
  const old=viewOwner
  if(name!=='link'&&old?.pane===s.pane&&unchangedView(old))return old
  stopWatching();return host.sample()
 }
 const buttons=new Map<string,HTMLButtonElement>()
 function cancelRefresh(){cancelAnimationFrame(refreshFrame);clearTimeout(refreshTask);refreshFrame=refreshTask=0;pendingRefresh=undefined;initialProof=false;initialText=undefined;toolbar.removeAttribute('aria-busy')}
 let typeButton:HTMLButtonElement|undefined
 let menuOrigin:'hover'|'explicit'|undefined
 let triggerInside=false,hoverBlocked=false,hoverOpenTimer=0,hoverCloseTimer=0
 let hoverIntent:{button:HTMLButtonElement;selection:Selected;since:number}|undefined
 type HoverPoint={x:number;y:number}
 let transit:{start:HoverPoint;last:HoverPoint;box:DOMRect;to:HTMLElement;pointer:number;since:number;toward:number}|undefined
 const hoverDwell=80,hoverGrace=350,hoverLimit=600,hoverMotionFresh=125
 function cancelHoverOpen(){clearTimeout(hoverOpenTimer);hoverOpenTimer=0;hoverIntent=undefined}
 function cancelHoverClose(){
  clearTimeout(hoverCloseTimer);hoverCloseTimer=0
  if(transit){document.removeEventListener('pointermove',trackTransit,true);transit=undefined}
 }
 function resetTypeHover(){cancelHoverOpen();cancelHoverClose();menuOrigin=undefined}
 function promoteTypeMenu(){menuOrigin='explicit';cancelHoverOpen();cancelHoverClose()}
 function withinTypes(node:EventTarget|null){
  return node instanceof Node&&(types.contains(node)||typeButton?.contains(node))
 }
 // Directional triangle to either submenu edge (right/left/up/down).
 // Only the short gap-traversal listener uses this cached geometry.
 function towardEdge(start:HoverPoint,p:HoverPoint,box:DOMRect){
  const dx=start.x<box.left?box.left-start.x:start.x>box.right?box.right-start.x:0
  const dy=start.y<box.top?box.top-start.y:start.y>box.bottom?box.bottom-start.y:0
  const horizontal=Math.abs(dx)>=Math.abs(dy),span=horizontal?dx:dy
  if(!span)return
  const a=horizontal?start.x:start.y,b=horizontal?p.x:p.y,c=horizontal?start.y:start.x,d=horizontal?p.y:p.x
  const lo=horizontal?box.top:box.left,hi=horizontal?box.bottom:box.right
  const progress=(b-a)*Math.sign(span),slop=18,t=Math.max(0,Math.min(1,progress/Math.abs(span)))
  if(progress< -3||progress>Math.abs(span)+slop||
     d<c+(Math.min(c,lo)-c)*t-slop||d>c+(Math.max(c,hi)-c)*t+slop)return
  return {horizontal,sign:Math.sign(span)}
 }
 function trackTransit(e:PointerEvent){
  const job=transit
  if(!job||job.pointer!==e.pointerId)return
  if(withinTypes(e.target)){cancelHoverClose();return}
  const p={x:e.clientX,y:e.clientY},axis=towardEdge(job.start,p,job.box)
  const step=axis&&(axis.horizontal?p.x-job.last.x:p.y-job.last.y)*axis.sign
  if(axis&&step!==undefined&&step>.5)job.toward=performance.now()
  else if(!axis||step!==undefined&&step< -2)job.toward=-Infinity
  job.last=p
 }
 function leaveTypes(e:PointerEvent,fromTrigger:boolean){
  if(menuOrigin!=='hover'||e.pointerType!=='mouse'||withinTypes(e.relatedTarget)||hoverCloseTimer)return
  const to=fromTrigger?types:typeButton
  if(to){
   const start={x:e.clientX,y:e.clientY},box=to.getBoundingClientRect()
   transit={start,last:start,box,to,pointer:e.pointerId,since:performance.now(),toward:-Infinity}
   document.addEventListener('pointermove',trackTransit,{capture:true,passive:true})
  }
  const expire=()=>{
   if(menuOrigin!=='hover'){cancelHoverClose();return}
   if(!selected||!valid(selected)){close();return}
   if(inUi(document.activeElement)){promoteTypeMenu();return}
   const now=performance.now(),job=transit
   const remaining=job?hoverLimit-(now-job.since):0
   if(job&&remaining>0&&now-job.toward<hoverMotionFresh){
    hoverCloseTimer=window.setTimeout(expire,Math.min(remaining,hoverMotionFresh));return
   }
   closeType()
  }
  hoverCloseTimer=window.setTimeout(expire,hoverGrace)
 }
 function queueHoverOpen(){
  const intent=hoverIntent
  if(!intent||hoverOpenTimer||hoverBlocked||!triggerInside||!types.hidden||intent.button!==typeButton||
     intent.button.disabled||pendingRefresh||selected!==intent.selection||!valid(intent.selection))return
  const fire=()=>{
   hoverOpenTimer=0
   if(hoverIntent!==intent||hoverBlocked||!triggerInside||!types.hidden||intent.button!==typeButton||
      intent.button.disabled||pendingRefresh||selected!==intent.selection||
      !intent.button.matches(':hover')||!valid(intent.selection))return
   cancelHoverOpen();openTypes('hover')
  }
  hoverOpenTimer=window.setTimeout(fire,Math.max(0,hoverDwell-(performance.now()-intent.since)))
 }
 function bindTypeHover(b:HTMLButtonElement){
  triggerInside=false;hoverBlocked=false
  b.addEventListener('pointerenter',e=>{
   if(e.pointerType==='mouse'&&b===typeButton){triggerInside=true;cancelHoverClose()}
  })
  b.addEventListener('pointermove',e=>{
   if(!e.isTrusted||e.pointerType!=='mouse'||e.buttons||b!==typeButton)return
   triggerInside=true;cancelHoverClose()
   const s=selected
   if(!hoverBlocked&&types.hidden&&s&&valid(s)&&!hoverIntent)hoverIntent={button:b,selection:s,since:performance.now()}
   queueHoverOpen()
  })
  b.addEventListener('pointerleave',e=>{
   if(e.pointerType!=='mouse'||b!==typeButton)return
   triggerInside=false;hoverBlocked=false;cancelHoverOpen();leaveTypes(e,true)
  })
 }
 types.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')cancelHoverClose()})
 types.addEventListener('pointerleave',e=>leaveTypes(e,false))
 let frame=0
 // Cache only view geometry for the life of the gesture. A textarea mirror
 // must not be rebuilt (or the Markdown sampled) for each wheel event.
 let sourceLayout:{width:number;x:number;y:number;rects:Bounds[]}|undefined
 let clipAncestors:{el:HTMLElement;x:boolean;y:boolean}[]=[]
 // Observe only the reused WYS property panel, only during a live selection.
 // Vditor can finish positioning it after the selection palette opens.
 let propertyPanel:HTMLElement|null=null,propertyObstacle:PopupRect|undefined,deltaX=0,deltaY=0
 let selectionBox:{left:number;right:number;top:number;bottom:number}|undefined
 let pairPaint:{axis:'top'|'right';palette:PopupRect;native:PopupRect}|undefined
 const panelChanges=new MutationObserver(()=>{
  if(propertyPanel&&(propertyPanel.style.display!=='block'||propertyPanel.hasAttribute('data-lmd-outside')))clearPairEdges()
  scheduleLayout()
 }),panelSize=new ResizeObserver(()=>scheduleLayout())
 function clearPairEdges(){
  toolbar.removeAttribute('data-lmd-pair-edge');propertyPanel?.removeAttribute('data-lmd-pair-edge')
  if(!edgePalette.hidden)edgePalette.hidden=true;if(!edgeNative.hidden)edgeNative.hidden=true
 }
 function paintPairEdges(){
  if(!pairPaint||!propertyPanel||propertyPanel.style.display!=='block'||
     propertyPanel.hasAttribute('data-lmd-outside')||propertyPanel.hasAttribute('data-lmd-pair-deferred')||
     propertyPanel.hasAttribute('data-lmd-menu-deferred')||toolbar.hasAttribute('data-lmd-menu-drilldown'))return clearPairEdges()
  const {axis,palette,native}=pairPaint,scale=Number.isFinite(devicePixelRatio)&&devicePixelRatio>0?devicePixelRatio:1,snap=(coord:number)=>Math.round(coord*scale)/scale
  // This modifies only a decorative stroke. Never round the actual
  // placement/hit boxes into another control or the selected text.
  const common=snap((palette[axis]+native[axis])/2)
  const draw=(edge:HTMLElement,box:PopupRect)=>{
   const r={left:snap(box.left),right:snap(box.right),top:snap(box.top),bottom:snap(box.bottom)}
   r[axis]=common
   const values={left:r.left,top:r.top,width:Math.max(0,r.right-r.left),height:Math.max(0,r.bottom-r.top)}
   for(const [key,value] of Object.entries(values)){
    const next=value+'px';if(edge.style.getPropertyValue(key)!==next)edge.style.setProperty(key,next)
   }
   if(edge.hidden)edge.hidden=false
  }
  draw(edgePalette,palette);draw(edgeNative,native)
  toolbar.toggleAttribute('data-lmd-pair-edge',true);propertyPanel.toggleAttribute('data-lmd-pair-edge',true)
 }
 function pairOffset(x=0,y=0){
  // Individual translate never feeds back into the native intrinsic size,
  // room, or its own (independently tracked) anchor position.
  if(x||y?Math.abs(x-deltaX)<.02&&Math.abs(y-deltaY)<.02:!deltaX&&!deltaY)return
  deltaX=x;deltaY=y
  if(!propertyPanel)return
  if(x||y)propertyPanel.style.setProperty('--lmd-pair-shift',x+'px '+y+'px')
  else propertyPanel.style.removeProperty('--lmd-pair-shift')
 }
 function clearPair(){
  pairOffset();propertyPanel?.removeAttribute('data-lmd-pair-deferred')
  propertyPanel?.removeAttribute('data-lmd-menu-deferred')
  clearPairEdges();pairPaint=undefined;toolbar.removeAttribute('data-lmd-pair');propertyObstacle=undefined
 }
 function forgetPanel(){
  panelChanges.disconnect();panelSize.disconnect();clearPair()
  propertyPanel=null;selectionBox=undefined
 }
 function nativeObstacle():PopupRect|undefined{
  const panel=propertyPanel
  if(!panel?.isConnected||!panel.hasAttribute('data-lmd-anchor')||panel.hasAttribute('data-lmd-outside')||panel.style.display!=='block')return
  if(!panel.hasAttribute('data-lmd-action-strip')&&!panel.querySelector(':scope > button:is([data-type=up],[data-type=down])'))return
  const box=panel.getBoundingClientRect()
  if(!box.width||!box.height)return
  return {left:box.left-deltaX,right:box.right-deltaX,top:box.top-deltaY,bottom:box.bottom-deltaY}
 }
 function startGeometry(pane:HTMLElement){
  clipAncestors=[]
  const wys=pane.parentElement
  propertyPanel=wys?.matches('.vditor-wysiwyg')?wys.querySelector<HTMLElement>(':scope > .vditor-panel--none'):null
  if(propertyPanel){
   panelChanges.observe(propertyPanel,{childList:true,attributes:true,attributeFilter:['style','data-lmd-outside','data-lmd-anchor','data-lmd-action-strip']})
   panelSize.observe(propertyPanel)
  }
  for(let el=pane.parentElement;el&&el!==document.documentElement;el=el.parentElement){
   const css=getComputedStyle(el),x=css.overflowX!=='visible',y=css.overflowY!=='visible'
   if(x||y)clipAncestors.push({el,x,y})
  }
 }
 const inUi=(t:EventTarget|null)=>t instanceof Node&&(toolbar.contains(t)||types.contains(t))
 function closeType(){resetTypeHover();const open=!types.hidden;propertyPanel?.removeAttribute('data-lmd-menu-deferred');toolbar.removeAttribute('data-lmd-menu-drilldown');owner=undefined;types.hidden=true;types.replaceChildren();typeButton?.setAttribute('aria-expanded','false');if(open){if(typeButton&&!typeButton.disabled)typeButton.title='转换块类型';scheduleLayout()}}
 function close(){gestureGeneration++;gesture=undefined;inertPress=undefined;triggerInside=hoverBlocked=false;stopWatching();cancelRefresh();buttons.clear();forgetPanel();cancelAnimationFrame(frame);frame=0;sourceLayout=undefined;clipAncestors=[];toolbar.style.visibility=types.style.visibility='';pointerId=undefined;point=undefined;selected=undefined;proof=undefined;viewOwner=undefined;closeType();typeButton=undefined;toolbar.hidden=true;toolbar.replaceChildren()}
 function valid(s:Selected|undefined){return !!s&&enabled&&!composing&&host.current()&&host.pane()===s.pane&&(!gesture||sameGesture(gesture))&&belongs(s)&&(inUi(document.activeElement)||liveSelection(s))}
 function fresh(saved:Owner|undefined){
  if(!saved||!host.current())return false
  if(unchangedView(saved))return true
  const live=host.sample()
  return !!live&&live.source===saved.source&&live.revision===saved.revision&&live.mode===saved.mode&&live.epoch===saved.epoch&&live.domain===saved.domain&&live.pane===saved.pane
 }
 function selectionProof(s:Selected,gestureHost:Host){
  const live=host.sample()
  if(!live||live.pane!==s.pane||selected!==s||!valid(s))return
  viewOwner=live;watch(live)
  if(!cache||cache.live.source!==live.source||cache.live.revision!==live.revision||cache.live.epoch!==live.epoch||cache.live.mode!==live.mode||cache.live.domain!==live.domain||cache.live.pane!==live.pane){
   // host.index requires equal root counts and a valid block model has at
   // most BLOCK_LIMITS.blocks. Don't pay a full parse to discover the
   // guaranteed rich-selection mapping failure; native text tools remain.
   const tested='range' in s&&s.pane.childElementCount>BLOCK_LIMITS.blocks?undefined:buildBlockModel(live.source,live.revision,live.render,true)
   cache={live,model:tested?.ok?tested.model:undefined}
  }
  const model=cache.model;if(!model)return
  const pick='range' in s?richPick(live,model,gestureHost,s.range):{start:s.start,end:s.end}
  if(!pick)return
  // Cache at most one exact Markdown pick per document revision. Remap the
  // DOM endpoints on every gesture; never reuse a native Range or permissions.
  const prior=cache.last
  if(prior&&prior.pick.start===pick.start&&prior.pick.end===pick.end&&prior.pick.exactText===pick.exactText)return prior
  const window=selectionPlanningWindow(model,pick,live.render)
  const windowBase=window&&selectionConversions(window.model,window.pick,live.render,'toolbar')
  const base=window&&windowBase?describeWindow(model,window,windowBase):selectionConversions(model,pick,live.render,'toolbar')
  return cache.last={live,model,pick,base,window,windowBase}
 }
 // Keep the actual palette and pointer target. The next frame is reserved
 // for the real DOM mark; run source-dependent capability proofs in a later
 // task, not in the rAF immediately before painting the edit.
 function settleRefresh(){
  const s=pendingRefresh,first=initialProof,witness=initialText;cancelRefresh()
  if(s&&selected===s&&valid(s))show(s,first,witness);else if(first)close()
 }
 function afterFormat(s:Selected){
  stopWatching();selected=s;proof=undefined;viewOwner=undefined;closeType();sourceLayout=undefined
  cancelRefresh();pendingRefresh=s
  for(const name of ['bold','italic','strike','inline-code'] as const){
   const b=buttons.get(name==='inline-code'?'转为行内代码':formatLabels[name])
   b?.setAttribute('aria-pressed',String(!!markAt(s,name)))
  }
  // A just-created single mark can be cleared immediately. The actual
  // operation always demands a fresh exact source proof before any write.
  const canClearNow='range' in s
   ?s.startNode===s.endNode&&s.startNode instanceof Text&&!!(markAt(s,'bold')||markAt(s,'italic')||markAt(s,'strike'))
   :cache?.live.pane===s.pane&&clearUnknownAllowed(s.value)&&sourceLineClearable(s,cache.live)
  if(canClearNow){
   const b=buttons.get('清除格式');if(b){b.disabled=false;b.title='清除格式'}
  }
  refreshFrame=requestAnimationFrame(()=>{refreshFrame=requestAnimationFrame(()=>{refreshFrame=0;refreshTask=window.setTimeout(settleRefresh,0)})})
 }
 function reopen(w:Retention|undefined,native?:{pane:HTMLElement;text:string},keep=false){
  if(!host.current()){if(keep)close();return}
  const restored=()=>{const p=host.pane(),s=p&&capture(p);if(keep&&s&&!toolbar.hidden){afterFormat(s);return}show()}
  if(w&&host.pane()===w.pane&&restoreRetained(w)){restored();return}
  // On a very large note or an unsupported projection, honor a genuine
  // post-command native range in the same pane rather than guessing one.
  if(!native||host.pane()!==native.pane||document.activeElement!==native.pane){if(keep)close();return}
  const s=capture(native.pane)
  if(s&&('range' in s?selectedText(s.range):s.value.slice(s.start,s.end)).trim()===native.text&&native.text&&(!w?.scope||'range' in s&&topBlock(s,s.startNode)===w.scope&&w.scope.contains(s.endNode)))restored();else if(keep)close()
 }
 function holdPalette(){
  if(toolbar.hidden){close();return false}
  cancelRefresh();closeType();selected=undefined;proof=undefined;viewOwner=undefined
  return true
 }
 function choose(command:Conversion){
  const saved=owner,s=selected
  if(!valid(s)||!s){close();return}
  const w=retainSelection(s)
  if(w&&command.id==='clear'&&saved?.mode==='ir')w.inlineClear=true
  const keep=holdPalette()
  let ok=false
  try{formatting=keep;ok=!!saved&&fresh(saved)&&host.apply(saved,command.plan,command.id==='fold'?'selected-fold':'selected-content')}
  finally{formatting=false}
  if(ok)reopen(w,undefined,keep);else{close();host.notice('未更改原文：请重新选择内容，或在分屏源码中操作。')}
 }
 function chooseStructural(command:Conversion){
  const p=proof
  if(!p||owner!==p.live||!valid(selected))return close()
  if(p.window){
   const c=command.id
   const base=selectionConversions(p.model,p.pick,p.live.render,'all',c)
   const full=base.find(v=>v.id===c)??selectionBlockTypes(p.model,p.pick,p.live.render,[],false,c).find(v=>v.id===c)
   if(!full||full.plan.expectedText!==command.plan.expectedText||full.plan.start!==command.plan.start||
      full.plan.end!==command.plan.end){host.notice('未更改原文：当前文档不支持此转换。');return}
   choose(full);return
  }
  choose(command)
 }
 function inline(adjusted?:Selected){
  const s=selected
  if(!valid(s)||!s){close();return}
  const command=proof?.base.find(c=>c.id==='inline')
  owner=proof?.live
  if(command)chooseStructural(command);else format('inline-code',adjusted)
 }
 function copy(){
  const s=selected
  if(!valid(s)||!s||!unchangedInitialSelection(s)){close();return}
  const w=retainSelection(s)
  close()
  if(!restore(s))return
  try{if(!document.execCommand('copy'))host.notice('未取得剪贴板权限，请按 Ctrl+C。')}
  catch{host.notice('未取得剪贴板权限，请按 Ctrl+C。')}
  reopen(w)
 }
 function nativeAvailable(s:Selected,name:NativeFormat,mode:Owner['mode']){
  const native=root.querySelector<HTMLButtonElement>('.vditor-toolbar button[data-type="'+name+'"]')
  return !!native&&!native.disabled&&!native.classList.contains('vditor-menu--disabled')&&nativeSafe(s,name,mode)&&host.canNativeFormat(name)
 }
 function format(name:NativeFormat,adjusted?:Selected){
  const s=selected
  if(!valid(s)||!s||!unchangedInitialSelection(s)){close();return}
  const native=root.querySelector<HTMLButtonElement>('.vditor-toolbar button[data-type="'+name+'"]')
  const live=beforeNative(s,name)
  if(!live||live.pane!==s.pane||selected!==s||!valid(s)){close();return}
  const target=adjusted??s
  if(!belongs(target)||!native||!nativeAvailable(target,name,live.mode)){
   host.notice('当前选区无法安全执行此操作，原文未修改。请缩小选区或切到分屏源码。');close();return
  }
  const active=!!markAt(target,name),w=retainSelection(target,live.mode==='wysiwyg'&&name!=='link'),nativeText=('range' in target?selectedText(target.range):target.value.slice(target.start,target.end)).trim()
  const keep=name!=='link'&&holdPalette()
  if(!keep)close()
  if(!restore(target)||!host.current()||name!=='link'&&!host.prepareNativeFormat(live)){close();return}
  stopWatching() // the checked native command now owns this synchronous edit
  native.classList.toggle('vditor-menu--current',active)
  // Reuse the existing Vditor toolbar and LocalMD's cross-format, history,
  // permission, and link-popover handlers; do not reconstruct DOM content.
  try{formatting=keep;native.click()}finally{formatting=false}
  // Opening a native link field intentionally transfers focus; never
  // steal that focus or reopen on a different selection.
  if(name!=='link'){host.finishNativeFormat(live);reopen(w,{pane:target.pane,text:nativeText},keep)}
 }
 // Keep keyboard focus visible without asking the browser to scroll the
 // editor, its iframe, or the selected text underneath this floating menu.
 function focusTypeItem(button:HTMLButtonElement|undefined|null){
  if(!button)return
  button.focus({preventScroll:true})
  if(types.scrollHeight<=types.clientHeight)return
  const box=button.getBoundingClientRect(),top=types.getBoundingClientRect().top+types.clientTop,bottom=top+types.clientHeight
  if(box.top<top)types.scrollTop-=Math.ceil(top-box.top)
  else if(box.bottom>bottom)types.scrollTop+=Math.ceil(box.bottom-bottom)
 }
 function menuPosition(){
  if(types.hidden||!typeButton)return
  const inset=6,view={left:inset,right:innerWidth-inset,top:inset,bottom:innerHeight-inset}
  const w=types.offsetWidth,h=Math.min(556,types.scrollHeight+types.offsetHeight-types.clientHeight)
  const measure=(obstacle?:PopupRect)=>placeTypeMenu(toolbar.getBoundingClientRect(),typeButton!.getBoundingClientRect(),w,h,view,selectionBox,obstacle)
  toolbar.removeAttribute('data-lmd-menu-drilldown')
  let menu=measure(propertyObstacle),defer=false
  if(!menu){
   menu=measure()
   if(!menu){
    // Smallest windows: drill into block types, keeping the trigger as a
    // back button; ordinary action cells return immediately on dismissal.
    toolbar.setAttribute('data-lmd-menu-drilldown','')
    menu=measure(propertyObstacle)
    if(!menu){menu=measure();defer=!!propertyObstacle}
   }else defer=!!propertyObstacle
  }
  propertyPanel?.toggleAttribute('data-lmd-menu-deferred',defer)
  if(menu){
   types.style.maxHeight=menu.h+'px';types.style.left=menu.x+'px';types.style.top=menu.y+'px';types.dataset.side=menu.side
  }else{
   // Even a trigger and one menu row do not fit; Escape, a choice or a
   // click outside still restores the normal palette.
   toolbar.dataset.lmdMenuDrilldown='replace'
   types.style.maxHeight=Math.max(1,innerHeight-inset*2)+'px'
   types.style.left=inset+'px';types.style.top=inset+'px';types.dataset.side='inside'
  }
 }
 function toggleTypes(){
  cancelHoverOpen()
  if(!types.hidden){
   // A click after automatic opening is meaningful: keep the menu open
   // and hand it to the existing explicit click/keyboard interaction.
   if(menuOrigin==='hover'){promoteTypeMenu();return}
   const inside=triggerInside;closeType();hoverBlocked=inside;return
  }
  openTypes('explicit')
 }
 function openTypes(origin:'hover'|'explicit'){
  if(pendingRefresh){
   if(origin==='hover')return // a hover may not force pending source proof
   settleRefresh()
  }
  if(!types.hidden)return
  const s=selected
  if(!s||!valid(s)){close();return}
  let options:Conversion[]=[]
  try{
   const saved=proof
   if(saved&&fresh(saved.live)&&selected===s){
    owner=saved.live
    if(!saved.types){
     const w=saved.window
     if(w?.types){
      const extras=selectionConversions(w.model,w.pick,saved.live.render,'typeExtras')
      const base=saved.windowBase!
      saved.types=describeWindow(saved.model,w,selectionBlockTypes(w.model,w.pick,saved.live.render,[...base,...extras]))
     }else{
      const extras=selectionConversions(saved.model,saved.pick,saved.live.render,'typeExtras')
      saved.types=selectionBlockTypes(saved.model,saved.pick,saved.live.render,[...saved.base,...extras])
     }
    }
    options=saved.types
   }
  }catch{/* leave the original range and Markdown untouched */}
  if(selected!==s||!valid(s))return close()
  const definitions:readonly [Conversion['id'],string,string][]=[
   ['paragraph','普通文本','正文'],['h1','一级标题','H1'],['h2','二级标题','H2'],['heading','三级标题','H3'],['h4','四级标题','H4'],['h5','五级标题','H5'],['h6','六级标题','H6'],
   ['bullet','无序列表','无序列表'],['ordered','有序列表','有序列表'],['quote','引用','引用'],['fence','代码块 · txt','代码块'],['fold','折叠列表（整项）','折叠列表']
  ]
  const current=blockName(s,proof?.model,proof?.pick)
  for(const [id,label,type] of definitions){
   const command=options.find(c=>c.id===id),isCurrent=current===type
   const b=document.createElement('button');b.type='button';b.setAttribute('role','menuitem');b.dataset.convert=id
   b.disabled=!command
   b.append(glyph(typeGlyph[id]),document.createTextNode(label))
   if(isCurrent){
    b.dataset.current='true';b.setAttribute('aria-current','true')
    const mark=glyph('check');mark.classList.add('lmd-selection-current');b.append(mark)
   }
   b.title=command?command.label:isCurrent?'当前类型':'此选区不适用'
   if(command)b.onclick=()=>chooseStructural(command)
   types.append(b)
  }
  menuOrigin=origin;types.hidden=false;typeButton?.removeAttribute('title');typeButton?.setAttribute('aria-expanded','true');layout()
 }
 function position(s:Selected){
  const pane=s.pane.getBoundingClientRect(),inset=6,gapX=16,gapY=14
  let l=Math.max(0,pane.left),r=Math.min(innerWidth,pane.right),t=Math.max(0,pane.top),b=Math.min(innerHeight,pane.bottom)
  for(const clip of clipAncestors){
   const rect=clip.el.getBoundingClientRect()
   if(clip.x){const left=rect.left+clip.el.clientLeft;l=Math.max(l,left);r=Math.min(r,left+clip.el.clientWidth)}
   if(clip.y){const top=rect.top+clip.el.clientTop;t=Math.max(t,top);b=Math.min(b,top+clip.el.clientHeight)}
  }
  if(b<=t||r<=l)return false
  let all:Bounds[]
  if('range' in s)all=Array.from(s.range.getClientRects())
  else{
   const x=pane.left-s.pane.scrollLeft,y=pane.top-s.pane.scrollTop,width=s.pane.clientWidth
   if(!sourceLayout||width!==sourceLayout.width)sourceLayout={width,x,y,rects:sourceBounds(s,point)}
   const dx=x-sourceLayout.x,dy=y-sourceLayout.y
   all=sourceLayout.rects.map(c=>({...c,left:c.left+dx,right:c.right+dx,top:c.top+dy,bottom:c.bottom+dy}))
  }
  const rects=all.filter(c=>c.height>0&&c.bottom>t&&c.top<b&&c.right>=l&&c.left<=r)
  if(!rects.length)return false
  const top=Math.max(t,rects.reduce((y,r)=>Math.min(y,r.top),Infinity)),bottom=Math.min(b,rects.reduce((y,r)=>Math.max(y,r.bottom),-Infinity))
  const minX=Math.max(l,rects.reduce((v,r)=>Math.min(v,r.left),Infinity))
  const maxX=Math.min(r,rects.reduce((v,r)=>Math.max(v,r.right),-Infinity))
  const lineHeight=rects.reduce((v,r)=>Math.max(v,r.height),1)
  const {width:w,height:h}=toolbar.getBoundingClientRect()
  const maxY=Math.max(inset,innerHeight-inset-h),minY=Math.min(maxY,Math.max(inset,t))
  const maxLeft=Math.max(inset,innerWidth-inset-w)
  const wide=bottom-top>lineHeight*1.4||(maxX-minX)>Math.max(w*2,pane.width*.55)
  const right=maxX+gapX,left=minX-gapX-w
  const above=top-gapY-h,below=bottom+gapY
  const endpointX=clamp(right,inset,maxLeft)
  let x=endpointX,y:number,side:string
  // Wide/multiline selections get a dedicated side lane, away from all
  // selected lines, not merely the last line. Short selections use the
  // geometric right edge regardless of the direction of the mouse drag.
  if(wide&&right<=maxLeft){x=Math.max(right,innerWidth-w-gapX);y=top-12;side='right'}
  else if(wide&&left>=inset){x=left;y=top-12;side='left'}
  else if(below+h<=innerHeight-inset){y=below;side='below'}
  else if(above>=minY){y=above;side='above'}
  else if(right<=maxLeft){x=right;y=top-12;side='right'}
  else if(left>=inset){x=left;y=top-12;side='left'}
  else if(top-minY>=innerHeight-bottom){y=above;side='above'}
  else{y=below;side='below'}
  selectionBox={left:minX,right:maxX,top,bottom}
  let p={x:clamp(x,inset,maxLeft),y:clamp(y,minY,maxY)}
  pairPaint=undefined
  const n=nativeObstacle()
  if(n&&propertyPanel){
   const result=placeSelectionPair(p,{w,h},{left:inset,right:maxLeft+w,top:minY,bottom:maxY+h},selectionBox,n,
    panelGuardRects(propertyPanel),wide&&(side==='left'||side==='right')?side:undefined)
   p=result.palette
   const deferred=result.kind==='defer',dx=result.native.x-n.left,dy=result.native.y-n.top
   pairOffset(dx,dy)
   toolbar.dataset.lmdPair=result.kind
   // Never hide a property input while it owns focus.
   if(deferred&&propertyPanel.contains(document.activeElement)){clearPair();return false}
   propertyPanel.toggleAttribute('data-lmd-pair-deferred',deferred)
   propertyObstacle=deferred?undefined:{left:n.left+deltaX,right:n.right+deltaX,top:n.top+deltaY,bottom:n.bottom+deltaY}
   if(propertyObstacle){
    const pal={left:p.x,right:p.x+w,top:p.y,bottom:p.y+h}
    if(result.kind==='row'&&Math.abs(pal.top-propertyObstacle.top)<.03)pairPaint={axis:'top',palette:pal,native:propertyObstacle}
    if(result.kind==='stack'&&Math.abs(pal.right-propertyObstacle.right)<.03)pairPaint={axis:'right',palette:pal,native:propertyObstacle}
   }
  }else clearPair()
  toolbar.dataset.side=side
  toolbar.style.left=p.x+'px';toolbar.style.top=p.y+'px';return true
 }
 // Only a layout pass: never flush input, rebuild proof, apply a command,
 // change focus or restore the selection in response to scrolling.
 function layout(){
  cancelAnimationFrame(frame);frame=0
  const s=selected
  if(!s||!valid(s))return close()
  if(!types.hidden)toolbar.removeAttribute('data-lmd-menu-drilldown')
  const visible=position(s)
  toolbar.style.visibility=types.style.visibility=visible?'':'hidden'
  if(visible){
   menuPosition();paintPairEdges()
   if(transit)transit.box=transit.to.getBoundingClientRect()
  }else{
   clearPair()
   if(menuOrigin==='hover')closeType()
   else cancelHoverOpen()
  }
 }
 function scheduleLayout(){if(selected&&!frame)frame=requestAnimationFrame(layout)}
 // The first shell uses exactly the final controls and fixed dimensions.
 // No AST parsing, source serialization or speculative structural command
 // takes place before the final selection's first visible frame.
 function button(label:string,icon:SelectionIcon,run:()=>void,available:boolean,container:HTMLElement){
  let b=buttons.get(label)
  if(!b){b=document.createElement('button');b.type='button';b.setAttribute('aria-label',label);b.append(glyph(icon));container.append(b);buttons.set(label,b)}
  b.title=available?label:label+' · 此选区不适用';b.disabled=!available;b.onclick=()=>{if(!b!.disabled)run()};return b
 }
 function typeControl(current:string,pending=false){
  const key=currentTypeIcons[current]??'mixed',caption=current==='正文'?'普通文本':current
  const previous=typeButton
  typeButton=button('转换块类型',key,toggleTypes,!pending,toolbar);typeButton.className='lmd-selection-type-button'
  if(typeButton!==previous)bindTypeHover(typeButton)
  if(pending)typeButton.title='转换块类型 · 正在检查选区'
  if(typeButton.textContent!==caption){
   const title=document.createElement('span');title.className='lmd-selection-type-label';title.textContent=caption
   const icon=glyph(key);icon.classList.add('lmd-selection-type-icon')
   const arrow=glyph('chevron');arrow.classList.add('lmd-selection-type-arrow')
   typeButton.replaceChildren(icon,title,arrow)
  }
  typeButton.setAttribute('aria-haspopup','menu');typeButton.setAttribute('aria-expanded','false');typeButton.setAttribute('aria-controls',types.id)
 }
 function actionsGroup(){
  const actions=document.createElement('div')
  actions.className='lmd-selection-actions';actions.setAttribute('role','group');actions.setAttribute('aria-label','文字格式')
  return actions
 }
 function simpleNative(s:Selected,id:Identity|undefined){
  return id?.mode==='wysiwyg'&&'range' in s&&s.startNode===s.endNode&&s.startNode instanceof Text&&
   s.endOffset-s.startOffset<=4096&&parent(s.startNode)?.closest('p')?.parentElement===s.pane
 }
 const chosenText=(s:Selected)=>'range' in s?selectedText(s.range):s.value.slice(s.start,s.end)
 function unchangedInitialSelection(s:Selected){return !initialProof||initialText===chosenText(s)}
 function firstPaint(s:Selected,pane:HTMLElement,witness:string){
  const id=gesture
  if(!id||!sameGesture(id))return close()
  const current='range' in s&&topBlock(s,s.startNode)!==topBlock(s,s.endNode)?'多种块':blockName(s)
  typeControl(current,true)
  const actions=actionsGroup()
  toolbar.append(actions);toolbar.setAttribute('aria-busy','true')
  const direct=simpleNative(s,id)
  for(const name of ['bold','italic','strike','link'] as const){
   const available=!!direct&&nativeAvailable(s,name,id.mode)
   const b=button(formatLabels[name],name,()=>format(name),available,actions);b.dataset.format=name
   if(!available)b.title=formatLabels[name]+' · 正在检查选区'
   if(name!=='link')b.setAttribute('aria-pressed',String(!!markAt(s,name)))
  }
  const code=button('转为行内代码','inline-code',()=>{},false,actions);code.dataset.convert='inline';code.title='正在检查选区'
  code.setAttribute('aria-pressed',String(!!markAt(s,'inline-code')))
  const clear=button('清除格式','clear',()=>{},false,actions);clear.dataset.quickConvert='clear';clear.title='正在检查选区'
  for(const [name,label] of [['fold','收进折叠列表（整项）'],['ordered','转为有序列表'],['bullet','转为无序列表']] as const){
   const b=button(label,typeGlyph[name],()=>{},false,actions);b.dataset.quickConvert=name;b.title='正在检查选区'
  }
  button('复制选中内容','copy',copy,true,actions).dataset.clipboard='copy'
  toolbar.hidden=false;startGeometry(pane);layout()
  if(selected!==s||!valid(s))return
  pendingRefresh=s;initialProof=true;initialText=witness
  // This rAF is in the *following* frame. Queue the proof as a task after
  // that rAF, so the painted shell cannot be delayed by the full parse.
  refreshFrame=requestAnimationFrame(()=>{refreshFrame=0;refreshTask=window.setTimeout(settleRefresh,0)})
 }
 function show(refresh?:Selected,fromShell=false,witness?:string){
  const pane=host.pane(),lastPoint=point
  if(!enabled||composing||!host.current()||!pane||!pane.contains(document.activeElement)&&!(refresh&&inUi(document.activeElement)))return close()
  const s=refresh??capture(pane)
  const chosen=s?chosenText(s):''
  if(!s||!chosen.trim()||fromShell&&witness!==chosen)return close()
  if(refresh){if(refresh!==selected||!valid(refresh)||toolbar.hidden)return close()}
  else{if(selected&&valid(selected)&&liveSelection(selected)&&!toolbar.hidden)return;close();selected=s;point=lastPoint;gesture=host.gestureIdentity();firstPaint(s,pane,chosen);return}
  // During a settled gesture a root may own both endpoints and several
  // list items. Do not serialize the same root once per label or control.
  const indices=new Map<Element,number|undefined>()
  const gestureHost:Host={...host,index(n,m){if(!indices.has(n))indices.set(n,host.index(n,m));return indices.get(n)}}
  try{proof=selectionProof(s,gestureHost)}catch{}
  if(selected!==s||!valid(s))return close()
  // Maintain a consistent, compact tool order even when some operations
  // do not apply. The current selection (not a stale toolbar icon) is the
  // authority for disabling controls.
  const actions=toolbar.querySelector<HTMLDivElement>('.lmd-selection-actions')??actionsGroup()
  const btn=(label:string,icon:SelectionIcon,run:()=>void,available=true,container:HTMLElement=actions)=>button(label,icon,run,available,container)
  const current=blockName(s,proof?.model,proof?.pick)
  typeControl(current)
  if(!actions.isConnected)toolbar.append(actions)
  const saved=cache
  let rowParts:ReturnType<typeof prepareInlineRows>,adjusted=s
  try{
   const m=saved?.model
   if('range' in s){
    const sameText=s.startNode===s.endNode&&s.startNode instanceof Text
    const hit=(!sameText||parent(s.startNode)?.closest('li'))?inlineRange(s):undefined
    adjusted=hit?.selection??s
    const start=parent(hit?.selection.startNode??s.startNode)
    const needsRows=!!start?.closest('li')||!!('range' in adjusted&&parent(adjusted.endNode)?.closest('li'))||
      topBlock(s,s.startNode)!==topBlock(s,s.endNode)
    if(m&&needsRows){
     const picks=richRowPicks(s,hit,m,gestureHost)
     if(picks)rowParts=prepareInlineRows(m,picks)
    }
   }else if(m&&m.blocks.some(b=>b.start<s.end&&b.end>s.start&&b.type==='NodeList')){
    rowParts=prepareInlineRows(m,{start:s.start,end:s.end})
    // Home+Shift+Down in source can include the numeric marker and trailing
    // EOL. Scope native inline tools to the exact plain label, not the marker.
    const part=rowParts?.length===1?rowParts[0]:undefined
    if(part&&part.item>=0&&m.source.slice(part.row.from,part.row.to)===part.row.visible)
     adjusted={...s,start:part.row.from+part.a,end:part.row.from+part.b}
   }
  }catch{/* preserve native safe commands if source ownership cannot be proved */}
  const rowPlans=new Map<RowAction,ReturnType<typeof planRowFormatting>>()
  const rowPlan=(name:RowAction)=>{
   if(!rowPlans.has(name)&&rowParts&&saved?.model){
    const key=JSON.stringify(rowParts.map(p=>[p.index,p.item,p.a,p.b]))
    if(saved.inlineKey!==key){saved.inlineKey=key;saved.inlinePlans=new Map()}
    const ready=saved.inlinePlans!
    if(!ready.has(name))ready.set(name,planRowFormatting(saved.model,rowParts,name,saved.live.render,true)??
     (name==='clear'?planPlainListExit(saved.model,rowParts,saved.live.render,true):undefined))
    rowPlans.set(name,ready.get(name))
   }
   return rowPlans.get(name)
  }
  // Use one source transaction for multiple list labels: toggling one native
  // Selection can otherwise concatenate siblings or copy visible IR markers.
  const segmented=!!rowParts&&rowParts.length>1
  const runRow=(plan:NonNullable<ReturnType<typeof planRowFormatting>>,action:RowAction)=>{
   if(!saved?.model||!rowParts||cache!==saved||!valid(selected))return close()
   const owner=saved.live,w=retainSelection(selected!),keep=holdPalette()
   if(!fresh(owner))return close()
   const full=planRowFormatting(saved.model,rowParts,action,owner.render)??(action==='clear'?planPlainListExit(saved.model,rowParts,owner.render):undefined)
   let ok=false
   try{formatting=keep;ok=!!full&&full.expectedText===plan.expectedText&&host.apply(owner,full,'selected-content')}
   finally{formatting=false}
   if(ok)reopen(w,undefined,keep);else{close();host.notice('未更改原文，请重新选择内容。')}
  }
  for(const name of ['bold','italic','strike','link'] as const){
   const plan=segmented&&name!=='link'?rowPlan(name):undefined
   const available=!!plan||(!segmented||name==='link')&&!!viewOwner&&nativeAvailable(adjusted,name,viewOwner.mode)
   const b=btn(formatLabels[name],name,()=>plan&&name!=='link'?runRow(plan,name):format(name,adjusted),available);b.dataset.format=name
   if(name!=='link')b.setAttribute('aria-pressed',String(!!markAt(adjusted,name)))
  }
  const codeAvailable=!!proof?.base.some(c=>c.id==='inline')||!!viewOwner&&nativeAvailable(adjusted,'inline-code',viewOwner.mode)
  const code=btn('转为行内代码','inline-code',()=>inline(adjusted),codeAvailable);code.dataset.convert='inline'
  code.setAttribute('aria-pressed',String(!!markAt(s,'inline-code')))
  // Direct shortcuts reuse the existing revision-checked source transactions.
  // An unproved selection is disabled individually, never flattened.
  let clear:Conversion|undefined,confirmClear:(()=>Conversion|undefined)|undefined
  function paragraphClear(m:BlockModel,index:number,p:Pick,observed?:string){
   if(!saved)return
   const render=saved.live.render,b=m.blocks[index]
   const w=proof?.window??selectionPlanningWindow(m,{start:b.start,end:b.end},render)
   const localIndex=w?.model.blocks.findIndex(v=>v.start+w.offset===b.start&&v.end+w.offset===b.end)??-1
   if(!w||localIndex<0)return selectionClearFormat(m,index,p,render,observed)
   const localPick=observed===undefined?{...p,start:p.start-w.offset,end:p.end-w.offset}:p
   const result=selectionClearFormat(w.model,localIndex,localPick,render,observed)
   if(!result)return
   const described=describeWindow(m,w,[result])[0]
   confirmClear=()=>{
    const full=selectionClearFormat(m,index,p,render,observed)
    return full&&full.plan.expectedText===described.plan.expectedText&&full.plan.start===described.plan.start&&
      full.plan.end===described.plan.end?full:undefined
   }
   return described
  }
  try{
   if(saved?.model&&viewOwner&&saved.live.source===viewOwner.source&&saved.live.revision===viewOwner.revision){
    const m=saved.model
    if('range' in s){
     const a=topBlock(s,s.startNode),b=topBlock(s,s.endNode)
     if(a&&a===b&&a.matches('p')){
      const index=gestureHost.index(a,m)
      if(index!==undefined){
       const prefix=document.createRange(),whole=document.createRange()
       prefix.selectNodeContents(a);prefix.setEnd(s.startNode,s.startOffset);whole.selectNodeContents(a)
       const start=selectedText(prefix).length
       clear=paragraphClear(m,index,{start,end:start+selectedText(s.range).length},selectedText(whole))
      }
     }
    }else{
     const index=m.blocks.findIndex(b=>s.start>=b.start&&s.end<=b.end)
     if(index>=0)clear=paragraphClear(m,index,{start:s.start,end:s.end})
    }
   }
  }catch{/* leave selection unchanged */}
  const clearRows=rowParts?rowPlan('clear'):undefined
  const canClearLeaf=!!viewOwner&&!clear&&!clearRows&&('range' in s?(()=>{
   const leaf=richClearLeaf(s,viewOwner!);if(!leaf)return false
   const top=topBlock(s,leaf.node),m=saved?.model
   const i=top&&m&&s.pane.children.length===m.blocks.length?Array.prototype.indexOf.call(s.pane.children,top):-1
   return clearScopeAllowed(m?.blocks[i],viewOwner!.source)
  })():(()=>{
   const b=saved?.model?.blocks.find(b=>s.start>=b.start&&s.end<=b.end)
   if(!clearScopeAllowed(b,s.value)||b&&!['NodeParagraph','NodeList','NodeHeading','NodeBlockquote','NodeTable'].includes(b.type))return false
   return sourceLineClearable(s,viewOwner!)
  })())
  const clearButton=btn('清除格式','clear',()=>{
   if(clearRows)return runRow(clearRows,'clear')
   if(canClearLeaf&&viewOwner&&valid(s)&&fresh(viewOwner)){
    const plan=clearNativeLeaf(viewOwner,s,gestureHost,saved?.model)
    if(!plan){host.notice('无法确认当前选区的格式范围，未修改原文。');return}
    owner=viewOwner;choose(plan);return
   }
   if(!saved||!clear||cache!==saved||!valid(selected))return close()
   const confirmed=confirmClear?confirmClear():clear
   if(!confirmed){host.notice('未更改原文：无法确认清除格式后的结构。');return}
   owner=saved.live;choose(confirmed)
  },!!clear||!!clearRows||canClearLeaf);clearButton.dataset.quickConvert='clear'
  for(const [id,label] of [['fold','收进折叠列表（整项）'],['ordered','转为有序列表'],['bullet','转为无序列表']] as const){
   const saved=proof,command=saved?.base.find(c=>c.id===id)
   const b=btn(label,typeGlyph[id],()=>{
    if(!saved||!command||proof!==saved||!valid(selected))return close()
    owner=saved.live;chooseStructural(command)
   },!!command)
   b.dataset.quickConvert=id
   if(currentTypeIcons[current]===typeGlyph[id])b.setAttribute('aria-current','true');else b.removeAttribute('aria-current')
  }
  btn('复制选中内容','copy',copy).dataset.clipboard='copy'
  toolbar.hidden=false
  toolbar.removeAttribute('aria-busy')
  // The first shell already installed geometry for these dimensions. Its
  // proven action state changes no sizes; after-format still relayouts.
  if(!fromShell)layout()
  // A real mouse hover may have started while the first shell was pending.
  // The completed proof owns these options; don't require another movement.
  queueHoverOpen()
 }
 function schedule(p?:{x:number;y:number},force=false){
  if(composing)return
  const id=host.gestureIdentity()
  if(!id)return
  cancelSettled();point=p
  const nativeGeneration=settledGeneration,generation=++gestureGeneration
  // Native refresh is not a side effect of a palette being enabled or
  // having nonempty text. A compact caret strip gets this same real
  // gesture's frame even when the palette was closed in the interim.
  settledFrame=requestAnimationFrame(()=>{
   settledFrame=0
   if(nativeGeneration!==settledGeneration||!sameGesture(id)||composing||!id.pane.contains(document.activeElement))return
   host.settleNative(id.pane,force)
   // Native auto-context-disabled and explicit property input logic settle
   // in a microtask; don't pair the palette with a temporary native panel.
   queueMicrotask(()=>{
    if(nativeGeneration===settledGeneration&&generation===gestureGeneration&&sameGesture(id)&&enabled&&!composing)show()
   })
  })
 }
 // Closing on pointerdown must not move a native button out from under the
 // pointer before its real click fires. Hold only the visual translation,
 // not the menu state, native selection, event propagation or the edit.
 let releasePress:(()=>void)|undefined
 function holdNativePress(target:EventTarget|null){
  releasePress?.()
  const panel=propertyPanel
  if(!panel||!deltaX&&!deltaY||!(target instanceof Node)||!panel.contains(target))return
  panel.style.setProperty('--lmd-pressed-pair-shift',deltaX+'px '+deltaY+'px')
  let raf=0
  const done=()=>{
   cancelAnimationFrame(raf);panel.style.removeProperty('--lmd-pressed-pair-shift');releasePress=undefined
   document.removeEventListener('click',done,true);window.removeEventListener('pointerup',finish,true)
   window.removeEventListener('pointercancel',done,true);window.removeEventListener('blur',done)
   window.removeEventListener('pagehide',done)
  }
  const finish=()=>{raf=requestAnimationFrame(done)}
  releasePress=done
  document.addEventListener('click',done,true);window.addEventListener('pointerup',finish,true)
  window.addEventListener('pointercancel',done,true);window.addEventListener('blur',done);window.addEventListener('pagehide',done)
 }
 document.addEventListener('pointerdown',e=>{
  cancelledKey=undefined;inertPress=undefined;cancelSettled()
  if(inUi(e.target)){
   const b=e.target instanceof Element?e.target.closest<HTMLButtonElement>('button'):undefined
   // Chromium suppresses the disabled button's mousedown, so our normal
   // mousedown preventDefault never fires. Don't let a still-unproved
   // control blur the editor before the deferred proof inspects it.
   if(initialProof&&e.isPrimary&&e.button===0&&b?.disabled){
    inertPress={pointer:e.pointerId,button:b};e.preventDefault()
   }
   return
  }
  holdNativePress(e.target);close()
  const pane=host.pane()
  if(e.isPrimary&&e.button===0&&pane&&e.target instanceof Node&&pane.contains(e.target))pointerId=e.pointerId
 },true)
 document.addEventListener('pointerup',e=>{
  if(inertPress?.pointer===e.pointerId){e.preventDefault();return}
  if(pointerId!==e.pointerId)return
  pointerId=undefined
  if(e.button===0&&e.isTrusted)schedule({x:e.clientX,y:e.clientY},true)
 },true)
 // A click completes the native WYS handler that queued the 200ms callback.
 // Coalesce with pointerup, including mouse drag ending on an ancestor.
 root.addEventListener('click',e=>{
  const pane=host.pane()
  if(e.isTrusted&&e.button===0&&pane&&e.target instanceof Node&&pane.contains(e.target)&&!composing)
   schedule({x:e.clientX,y:e.clientY},true)
 })
 const cancelGesture=()=>{cancelSettled();close()}
 document.addEventListener('pointercancel',cancelGesture,true)
 // Deliberately no preventDefault or stopPropagation on right clicks.
 document.addEventListener('contextmenu',cancelGesture,true)
 document.addEventListener('selectionchange',()=>{
  if(selected&&!inUi(document.activeElement)&&!liveSelection(selected))close()
 })
 root.addEventListener('compositionstart',()=>{composing=true;cancelGesture()},true)
 root.addEventListener('compositionend',()=>{composing=false;cancelGesture()},true)
 const onInput=()=>{if(!formatting)cancelGesture()}
 root.addEventListener('beforeinput',onInput,true);root.addEventListener('input',onInput,true)
 document.addEventListener('focusin',e=>{
  if(inUi(e.target)){if(menuOrigin==='hover')promoteTypeMenu();return}
  if(!(e.target instanceof Node&&host.pane()?.contains(e.target)))close()
 },true)
 const isSelectionKey=(e:KeyboardEvent)=>e.shiftKey&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End','PageUp','PageDown'].includes(e.key)||(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='a'
 root.addEventListener('keyup',e=>{
  const pane=host.pane()
  if(e.isTrusted&&!e.isComposing&&e.keyCode!==229&&isSelectionKey(e)&&pane&&e.target instanceof Node&&pane.contains(e.target))schedule(undefined,true)
 },true)
 // Escape may precede the very first settled frame. Discard only that
 // gesture's already queued native work, including its native keyup pass;
 // do not change the ordinary typing/IME debounce or property Escape logic.
 root.addEventListener('keyup',e=>{
  if(!cancelledKey)return
  const id=cancelledKey;cancelledKey=undefined
  if((e.key==='Escape'||e.key==='ContextMenu'||e.key==='F10')&&sameGesture(id))host.settleNative(id.pane,false,true)
 })
 document.addEventListener('keydown',e=>{
  if(e.isComposing||e.keyCode===229||composing)return
  const dismiss=e.key==='Escape'||e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'
  if(dismiss&&settledFrame){
   const id=host.gestureIdentity()
   if(id){host.settleNative(id.pane,false,true);cancelledKey=id}
   cancelSettled()
  }else if(!dismiss)cancelledKey=undefined
  if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){close();return}
  if(e.altKey&&e.shiftKey&&!e.ctrlKey&&!e.metaKey&&e.code==='KeyF'&&selected&&!toolbar.style.visibility&&valid(selected)){
   e.preventDefault();e.stopPropagation()
   if(pendingRefresh)settleRefresh()
   if(valid(selected)&&!toolbar.hidden)toolbar.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true})
   return
  }
  if(toolbar.hidden)return
  if(['Alt','Shift','Control','Meta','AltGraph'].includes(e.key))return
  if(e.key==='Escape'){
   if(inUi(e.target)){e.preventDefault();e.stopPropagation()
    if(!types.hidden){const inside=triggerInside;closeType();hoverBlocked=inside;typeButton?.focus({preventScroll:true})}
    else{const s=selected;close();if(s&&host.current()&&host.pane()===s.pane)restore(s)}
   }else close()
   return
  }
  if(!inUi(e.target)){close();return}
  if(e.key==='Tab'){const s=selected;close();if(s&&host.current()&&host.pane()===s.pane)restore(s);return}
  const list=Array.from((types.contains(e.target as Node)?types:toolbar).querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
  if((e.key==='ArrowDown'||e.key==='ArrowRight')&&e.target===typeButton){
   e.preventDefault();e.stopPropagation();if(types.hidden)toggleTypes();else promoteTypeMenu()
   focusTypeItem(types.querySelector<HTMLButtonElement>('button:not(:disabled)'));return
  }
  if((e.key==='ArrowUp'||e.key==='ArrowDown')&&e.target instanceof HTMLButtonElement&&e.target.closest('.lmd-selection-actions')){
   const row=Array.from(toolbar.querySelectorAll<HTMLButtonElement>('.lmd-selection-actions button')),i=row.indexOf(e.target)
   if(i>=0){
    // The action group has two equal visual rows at every breakpoint.
    // Include disabled cells in the column calculation, but never focus one.
    const columns=Math.ceil(row.length/2),col=i%columns
    const start=(Math.floor(i/columns)+(e.key==='ArrowUp'?-1:1))*columns
    e.preventDefault();e.stopPropagation()
    let next:HTMLButtonElement|undefined
    if(start>=0&&start<row.length){
     let distance=columns
     for(let j=start;j<Math.min(start+columns,row.length);j++){
      const d=Math.abs(j-start-col)
      if(!row[j].disabled&&d<distance){next=row[j];distance=d}
     }
    }
    ;(next??typeButton)?.focus({preventScroll:true});return
   }
  }
  const i=list.indexOf(document.activeElement as HTMLButtonElement),next=['ArrowRight','ArrowDown'].includes(e.key)?(i+1)%list.length:['ArrowLeft','ArrowUp'].includes(e.key)?(i+list.length-1)%list.length:e.key==='Home'?0:e.key==='End'?list.length-1:undefined
  if(next!==undefined){e.preventDefault();e.stopPropagation();if(types.contains(e.target as Node))focusTypeItem(list[next]);else list[next]?.focus({preventScroll:true})}
 },true)
 // If a second gesture lands before deferred proofs, never dispatch with
 // the previous revision's closures. Simple same-text native marks already
 // recheck selection, authority and Vditor command safety on this click.
 toolbar.addEventListener('click',e=>{
  const b=e.target instanceof Element?e.target.closest<HTMLButtonElement>('button'):null
  // A disabled press remains a no-op even if its capability becomes
  // available between pointerdown and the eventual click.
  if(e.detail>0&&inertPress?.button===b){inertPress=undefined;e.preventDefault();e.stopImmediatePropagation();return}
  if(!pendingRefresh)return
  const s=selected
  const name=b?.dataset.format
  if(b?.dataset.clipboard==='copy')return
  if(initialProof&&b?.disabled){e.stopImmediatePropagation();return}
  if(s&&'range' in s&&s.startNode===s.endNode&&s.startNode instanceof Text&&
    parent(s.startNode)?.closest('p')?.parentElement===s.pane&&
    (name==='bold'||name==='italic'||name==='strike')){
   e.stopImmediatePropagation();format(name);return
  }
  settleRefresh()
 },true)
 for(const el of [toolbar,types])el.addEventListener('mousedown',e=>{if(e.button===0)e.preventDefault()})
 window.addEventListener('resize',scheduleLayout);window.addEventListener('localmd:document-layout',scheduleLayout);window.addEventListener('blur',cancelGesture);window.addEventListener('pagehide',()=>{cache=undefined;cancelGesture()})
 window.addEventListener('scroll',e=>{if(!inUi(e.target))scheduleLayout()},{capture:true,passive:true})
 return {close:cancelGesture,invalidate(){cache=undefined;cancelGesture()},setEnabled(value:boolean){if(enabled===value)return;enabled=value;cache=undefined;close()}}
}
