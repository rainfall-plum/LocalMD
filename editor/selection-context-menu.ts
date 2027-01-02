// Floating selection UI is a separate, ephemeral view. The settled gesture
// uses one cached source model; extended type choices are proved on demand.
// Browser context menus and native ClipboardEvent handling are untouched.
import {buildBlockModel,blockWitnesses,readBlockNodes,sameBlockAst,BLOCK_LIMITS,isManagedBlock,type BlockModel} from './block-model'
import {describeWindow,selectionPlanningWindow,type SelectionWindow} from './selection-planning-window'
import {provedPlainWindow,rebasePlainPlan,plainPlanWithinSourceBudget,type PlainWindow} from './selection-plain-window'
import {sourceInlineUnitAllowed} from './selection-inline-unit'
import {mapListSource} from './list-item-move'
import {selectionBlockTypes,selectionConversions,selectionClearFormat,clearLeafPlan,clearProbe,prepareInlineRows,planRowFormatting,planPlainListExit,rowSelectionAfter,rowFormattingPressed,rowFormattingNoop,rowFormattingComplete,rowFormattingSelectedRows,rowFormattingNeedsExactProjection,rowFormattingPartialClearAllowed,isMarkdownEscapePunctuation,type InlineRowPick,type RowAction,type Pick,type Conversion} from './selection-conversion'
import {planSelectionStructuralRules,structuralSelectionAfter,structuralSelectionRequiresWitness} from './selection-structural-rules'
import type {AstJsonObject} from './ast-view'
import type {BlockControlsOwner,InlineSelectionProof} from './block-controls'
import {selectionIcon as glyph,type SelectionIcon} from './selection-icons'
import {planWysInlineCode} from './inline-code-selection'
import {placeSelectionPair,placeTypeMenu,type PopupRect} from './selection-obstacle'
import {panelGuardRects} from './context-anchor'
type Identity={pane:HTMLElement;mode:Owner['mode'];epoch:number;domain:string}
// Presentation identity is read-only evidence, never command authority.
type PresentationIdentity=Identity&{source:string;revision:number}
type Host=BlockControlsOwner&{gestureIdentity:()=>Identity|undefined;presentationIdentity:()=>PresentationIdentity|undefined;exactInlineBase:(owner:Owner)=>boolean;exactInlineProjection:(owner:Owner)=>boolean;exactInlineCandidate:(owner:Owner,next:string)=>boolean;exactAliasObserved?:(raw:string,observed:string)=>boolean;settleNative:(pane:HTMLElement,force:boolean,discard?:boolean)=>void;serializeInlineProbe:(html:string)=>string|undefined;canNativeFormat:(name:string)=>boolean;nativeOwnerCurrent:(owner:Owner)=>boolean;prepareNativeFormat:(owner:Owner)=>boolean;finishNativeFormat:(owner:Owner)=>void}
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
// The pinned WYS renderer exposes the hidden syntax slash as a plain
// first SPAN; IR additionally tags it as a marker. Neither is a glyph.
function escapeParts(el:Element){
 if(!el.matches('span[data-type="backslash"]')||el.childNodes.length!==2)return
 const [marker,content]=Array.from(el.childNodes)
 if(!(marker instanceof HTMLSpanElement)||marker.childNodes.length!==1||!(marker.firstChild instanceof Text)||
    marker.firstChild.data!=='\\'||!(content instanceof Text)||!isMarkdownEscapePunctuation(content.data))return
 return {marker,content}
}
function escapeSyntax(n:Node){
 const marker=n instanceof Element?n:n.parentElement,el=marker?.parentElement
 return !!el&&escapeParts(el)?.marker===marker
}
function stripEscapeSyntax(copy:DocumentFragment){
 for(const marker of copy.querySelectorAll('span[data-type="backslash"] > span:first-child'))
  if(marker.childNodes.length===1&&marker.firstChild instanceof Text&&marker.firstChild.data==='\\')marker.remove()
}
function selectedText(r:Range,escapes=false){
 const copy=r.cloneContents()
 if(escapes)stripEscapeSyntax(copy)
 copy.querySelectorAll('.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type="html-inline"],[contenteditable="false"]').forEach(n=>n.remove())
 return (copy.textContent??'').replace(/[\u200b\r\n]/g,'')
}
// Exact LF/BR provenance, used only by the extended mark planner, never
// the native/structural paths. A browser placeholder BR is not a break.
function breakProjection(r:Range,escapes=false){
 const copy=r.cloneContents()
 if(escapes)stripEscapeSyntax(copy)
 copy.querySelectorAll('.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type="html-inline"],[contenteditable="false"]').forEach(n=>n.remove())
 const walk=document.createTreeWalker(copy,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT)
 let text='',breaks='',count=0
 for(let n=walk.nextNode();n;n=walk.nextNode()){
  if(++count>2048)return
  if(n instanceof Text){
   const data=n.data.replace(/[\u200b]/g,'')
   text+=data;breaks+=(data.match(/\n/g)??[]).map(()=> 'S').join('')
  }else if(n instanceof Element&&n.matches('br')){
   if(n.getAttribute('data-lmd-hard-break')!=='1')return
   text+='\n';breaks+='H'
  }
  if(text.length>16384)return
 }
 return {text,breaks}
}
// Collect positions from *real* ordered DOM wrappers; never find a matching
// punctuation occurrence by text. Full source AST validates the same atoms.
function labelEscapeWitness(label:Element,whole:Range){
 const positions:{at:number;char:string}[]=[]
 for(const el of label.querySelectorAll('span[data-type="backslash"]')){
  if(!whole.intersectsNode(el))continue
  const pair=escapeParts(el)
  if(!pair||positions.length>=32)return
  const before=whole.cloneRange();before.setEndBefore(el)
  positions.push({at:selectedText(before,true).length,char:pair.content.data})
 }
 return positions
}
function directHardBreak(br:Element){
 const p=br.parentElement
 return br.matches('br[data-lmd-hard-break="1"]')&&!!p&&p.matches('li,li > p')&&p.isContentEditable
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
  if((name==='link'||name==='inline-code')&&/[\r\n]/.test(text))return false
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
  if(!a||a!==b||frag.querySelector('p,blockquote,ul,ol,li,h1,h2,h3,h4,h5,h6,table,tr,td,th,hr,br,details'))return false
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
function inlineRange(s:Extract<Selected,{range:Range}>,skip?:ReadonlySet<Element>,hardLists=false,escapes=false){
 const r=s.range,common=r.commonAncestorContainer
 const denied='pre,[data-type="code-block"],img,textarea,'+(hardLists?'':'br,')+'hr,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type="html-inline"],[hidden],[contenteditable=false]:not(input[type=checkbox])'
 const protectedAt=(n:Node)=>{const e=parent(n)?.closest(denied);return e&&e!==s.pane&&s.pane.contains(e)}
 if(protectedAt(s.startNode)||protectedAt(s.endNode)||hardLists&&[s.startNode,s.endNode].some(n=>n instanceof Element&&n.matches('br'))||
    escapes&&[s.startNode,s.endNode].some(escapeSyntax))return
 const next=(node:Node):Node|null=>{while(node!==common&&node.parentNode){if(node.nextSibling)return node.nextSibling;node=node.parentNode}return null}
 let n:Node|null=s.startNode instanceof Text?s.startNode:s.startNode.childNodes[s.startOffset]??next(s.startNode),steps=0
 const leaves:{node:Text;a:number;b:number}[]=[],accounted:string[]=[]
 let skipped=0,skippedChars=0
 for(;n;){
  if(++steps>2048)return // strict failure; matching prefixes are not completeness
  if(r.comparePoint(n,0)>0)break
  if(n instanceof Element){
   if(skip?.has(n)){
    const whole=document.createRange();whole.selectNode(n)
    // Account for the exact intervening root including any duplicate
    // rendered code preview. Never treat unrelated protected text as
    // ignorable; only the separately authenticated whole root may skip.
    const visible=selectedText(whole);skippedChars+=visible.length
    if(skippedChars>131072)return
    accounted.push(visible);skipped++;n=next(n);continue
   }
   if(r.intersectsNode(n)&&(n.matches(denied)||hardLists&&n.matches('br')&&!directHardBreak(n)))return
   if(escapes&&r.intersectsNode(n)&&n.matches('span[data-type="backslash"]')&&!escapeParts(n))return
   if(n.matches('.vditor-ir__marker,input[type=checkbox]')||escapes&&escapeSyntax(n)){n=next(n);continue}
  }else if(n instanceof Text&&r.intersectsNode(n)&&!n.parentElement?.closest(ignoredSelectionText)){
   let a=n===s.startNode?s.startOffset:0,b=n===s.endNode?s.endOffset:n.length
   while(a<b&&/[\u200b\r\n]/.test(n.data[a]))a++
   while(b>a&&/[\u200b\r\n]/.test(n.data[b-1]))b--
   if(b>a){leaves.push({node:n,a,b});accounted.push(n.data.slice(a,b))}
  }
  n=n.firstChild??next(n)
 }
 const first=leaves[0],last=leaves.at(-1)
 if(!first||!last)return
 const selected=r.cloneRange();selected.setStart(first.node,first.a);selected.setEnd(last.node,last.b)
 if(skipped!==(skip?.size??0)||accounted.join('').replace(/[\u200b\r\n]/g,'')!==selectedText(r,escapes))return
 return {leaves,selection:{...s,range:selected,startNode:first.node,endNode:last.node,startOffset:first.a,endOffset:last.b}}
}

// A fenced root may be excluded only when the genuine selection begins and
// ends in different other roots, covers the complete code root, and the
// exact DOM sibling is proved against that immutable source block.
function skippedFencedRoots(s:Extract<Selected,{range:Range}>,m:BlockModel,host:Host){
 const a=topBlock(s,s.startNode),b=topBlock(s,s.endNode)
 if(!a||!b||a===b||s.pane.childElementCount!==m.blocks.length)return
 const roots=Array.from(s.pane.children),first=roots.indexOf(a),last=roots.indexOf(b)
 if(first<0||last<=first+1||last-first>128)return
 const nodes=new Set<Element>(),indices=new Set<number>()
 for(let i=first+1;i<last;i++){
  const block=m.blocks[i],node=roots[i]
  if(block.type!=='NodeCodeBlock')continue
  const parent=node.parentNode;if(!parent)return
  const at=Array.prototype.indexOf.call(parent.childNodes,node)
  if(at<0||node.parentElement!==s.pane||
     s.range.comparePoint(parent,at)!==0||s.range.comparePoint(parent,at+1)!==0||host.index(node,m)!==i)return
  nodes.add(node);indices.add(i)
 }
 return nodes.size?{nodes,indices}:undefined
}
// Return the owner's label, not the whole LI (which can contain another
// list). Table cells use a physical row/column address, never their text.
// A loose item may expose multiple direct P children. Do not count nested
// paragraphs, or accept a paragraph after a non-primary subtree.
function directListParagraphs(li:Element):Element[]|undefined{
 const paragraphs=Array.from(li.children).filter(c=>c.matches('p'))
 if(!paragraphs.length)return []
 let nested=false
 for(const c of Array.from(li.children)){
  if(c.matches('ol,ul'))nested=true
  else if(!c.matches('wbr')&&(!c.matches('p')||nested))return
 }
 if(Array.from(li.childNodes).some(n=>n instanceof Text&&n.data.replace(/[\u200b\r\n]/g,'').trim()!==''))return
 return paragraphs
}
function rowLabel(top:Element,p:InlineRowPick):Element|undefined{
 if(p.cell){
  const table=top instanceof HTMLTableElement?top:top.querySelector(':scope > table')
  if(!(table instanceof HTMLTableElement))return
  return table.rows[p.cell.row]?.cells[p.cell.column]
 }
 if(p.path){
  let n=top
  for(const i of p.path){
   if(!n.matches('blockquote'))return
   const child=Array.from(n.children).filter(c=>c.matches('p,h1,h2,h3,h4,h5,h6,blockquote'))[i];if(!child)return
   n=child
  }
  return n.matches('p,h1,h2,h3,h4,h5,h6')?n:undefined
 }
 if(p.item<0)return top.matches('p,h1,h2,h3,h4,h5,h6')?top:undefined
 if(!top.matches('ol,ul'))return
 const li=top.querySelectorAll('li')[p.item]
 if(p.paragraphOrdinal!==undefined){
  if(!li)return
  const ps=directListParagraphs(li)
  if(!ps||p.paragraphCount!==(ps.length||1))return
  return ps.length?ps[p.paragraphOrdinal]:p.paragraphOrdinal===0?li:undefined
 }
 return li?.firstElementChild?.matches('p')?li.firstElementChild:li
}
function labelRange(label:Element){
 const whole=document.createRange();whole.selectNodeContents(label)
 if(label.matches('li')){
  const nested=Array.from(label.children).find(c=>c.matches('ul,ol,blockquote,pre,div,table'))
  if(nested)whole.setEndBefore(nested)
 }
 return whole
}
function richRowPicks(s:Extract<Selected,{range:Range}>,hit:ReturnType<typeof inlineRange>,m:BlockModel,host:Host,extended=false,escapes=false):InlineRowPick[]|undefined{
 if(!hit)return
 const groups:{el:Element;first:typeof hit.leaves[number];last:typeof hit.leaves[number]}[]=[]
 for(const leaf of hit.leaves){
  const el=leaf.node.parentElement?.closest('p,h1,h2,h3,h4,h5,h6,li,td,th')
  if(!el||!s.pane.contains(el))return
  const li=el.closest('li'),cell=el.closest('td,th')
  if(extended&&li&&!cell&&el!==li&&(!el.matches('p')||el.parentElement!==li))return
  const owner=cell??(extended&&li&&el.matches('p')&&el.parentElement===li?el:li)??el
  if(groups.at(-1)?.el===owner)groups.at(-1)!.last=leaf
  else groups.push({el:owner,first:leaf,last:leaf})
  if(groups.length>128)return
 }
 const roots=new Map<Element,{index:number;items:Map<Element,number>}>(),out:InlineRowPick[]=[]
 for(const {el,first,last} of groups){
  const top=topBlock(s,el);if(!top)return
  let rec=roots.get(top)
  if(!rec){
   const index=host.index(top,m);if(index===undefined)return
   rec={index,items:new Map(top.matches('ul,ol')?Array.from(top.querySelectorAll('li'),(e,i)=>[e,i]):[])};roots.set(top,rec)
  }
  const itemEl=el.matches('li')?el:extended&&el.matches('p')&&el.parentElement?.matches('li')?el.parentElement:undefined
  const item=itemEl?rec.items.get(itemEl)??-1:-1
  let paragraphOrdinal:number|undefined,paragraphCount:number|undefined
  if(extended&&itemEl){
   if(item<0)return
   const ps=directListParagraphs(itemEl);if(!ps)return
   paragraphOrdinal=ps.length?ps.indexOf(el):el===itemEl?0:-1
   paragraphCount=ps.length||1
   if(paragraphOrdinal<0)return
  }
  const row=el.parentElement
  const cell=el instanceof HTMLTableCellElement&&row instanceof HTMLTableRowElement?{row:row.rowIndex,column:el.cellIndex}:undefined
  let path:number[]|undefined
  if(top!==el&&item<0&&!cell&&top.matches('blockquote')){
   path=[]
   for(let n=el;n!==top;){
    const quote=n.parentElement;if(!quote?.matches('blockquote'))return
    const children=Array.from(quote.children)
    // The quote index is an AST child ordinal, not an index amongst
    // only paragraphs: deny mixed wrappers rather than guessing.
    if(children.some(c=>!c.matches('p,h1,h2,h3,h4,h5,h6,blockquote')))return
    const i=children.indexOf(n);if(i<0)return;path.unshift(i);n=quote
   }
  }
  const pick:InlineRowPick={index:rec.index,item,cell,path,start:0,end:0,paragraphOrdinal,paragraphCount}
  const label=extended&&item>=0?rowLabel(top,pick):el.matches('li')?(el.firstElementChild?.matches('p')?el.firstElementChild:el):el
  if(!label||extended&&item>=0&&label!==el)return
  if(cell||path?rowLabel(top,pick)!==el:item<0&&!(top===el&&el.matches('p,h1,h2,h3,h4,h5,h6')))return
  const whole=labelRange(label)
  if(whole.comparePoint(first.node,first.a)!==0||whole.comparePoint(last.node,last.b)!==0)return
  const pre=whole.cloneRange();pre.setEnd(first.node,first.a)
  const tail=whole.cloneRange();tail.setEnd(last.node,last.b)
  pick.observed=selectedText(whole,escapes);pick.start=selectedText(pre,escapes).length;pick.end=selectedText(tail,escapes).length
  if(escapes){
   const atoms=labelEscapeWitness(label,whole);if(!atoms)return
   pick.observedEscapes=atoms
  }
  if(extended&&(item>=0||!cell&&label.matches('p'))&&(label.textContent?.includes('\n')||label.querySelector('br'))){
    // Only real direct Text soft breaks can authorize a new ordinary/quote
    // paragraph witness. IR markers, nested wrappers and BRs are not guessed.
    if(item<0&&(label.querySelector('br')||Array.from(label.children).some(n=>n.textContent?.includes('\n'))))return
   if(Array.from(label.querySelectorAll('br')).some(n=>whole.intersectsNode(n)&&(!directHardBreak(n)||n.parentElement!==label)))return
   const lf=breakProjection(whole,escapes),startLF=breakProjection(pre,escapes),endLF=breakProjection(tail,escapes)
   if(!lf||!startLF||!endLF)return
   pick.observedLF=lf.text;pick.observedBreaks=lf.breaks
   pick.startLF=startLF.text.length;pick.endLF=endLF.text.length
   // If a real endpoint included an unselectable LF seam that the generic
   // visible collector trimmed away, its direction cannot be restored
   // with exact coordinates by this initial implementation.
   if(pick.observedLF.includes('\n')&&(
     first===hit.leaves[0]&&(s.startNode!==first.node||s.startOffset!==first.a)||
     last===hit.leaves.at(-1)&&(s.endNode!==last.node||s.endOffset!==last.b)))return
  }
  out.push(pick)
 }
 return out
}

type Decision='native'|'prove'|'refuse'
function markDecision(s:Selected,mode:Owner['mode'],command:RowAction,cheap=false):Decision{
 if(!('range' in s)){
  if(cheap)return 'prove'
  const line=s.value.lastIndexOf('\n',s.start-1)+1,lf=s.value.indexOf('\n',s.end)
  const raw=s.value.slice(line,lf<0?s.value.length:lf)
  // No blank-line heuristic: adjacent source cells/items can also be
  // structural. Route source syntax and all multiline ranges to proof.
  if(raw.includes('\n')||/[|\\\x60\[\]<>]/.test(raw)||/^\s*(?:#{1,6}(?:\s|$)|[-+*]\s|\d+[.)]\s|>)/.test(raw))return 'prove'
  return 'native'
 }
 const a=localBlock(s,s.startNode),b=localBlock(s,s.endNode)
 if(!a||a!==b||topBlock(s,s.startNode)!==topBlock(s,s.endNode))return 'prove'
 if(a.closest('table')||a.matches('h1,h2,h3,h4,h5,h6')||a.closest('li'))return 'prove'
 if(s.startNode!==s.endNode&&a===a.closest('li,blockquote'))return 'prove'
 const protectedInline='a,[data-type="a"],code,[data-type="code"],[data-type="link-ref"],pre,[contenteditable=false]'
 // The editable Vditor surface is itself a PRE. Only an embedded
 // protected node may veto the ordinary same-block fast path.
 const protectedAt=(node:Node)=>{const e=parent(node)?.closest(protectedInline);return !!e&&e!==s.pane&&s.pane.contains(e)}
 if(protectedAt(s.startNode)||protectedAt(s.endNode))return 'prove'
 // A partial mark is not a native toggle of its complete wrapper.
 const existing=parent(s.startNode)?.closest('strong,b,em,i,s,strike,del')
 if(existing&&s.pane.contains(existing)&&s.range.toString()!==existing.textContent)return 'prove'
 if(s.startNode!==s.endNode&&cheap)return 'prove' // no detached cloning on first paint
 if(s.startNode!==s.endNode&&s.range.cloneContents().querySelector('strong,b,em,i,s,strike,del,a,code,li,p,h1,h2,h3,h4,h5,h6,td,th,img,br,pre,[contenteditable=false]'))return 'prove'
 return cheap||command==='clear'||nativeSafe(s,command,mode)?'native':'prove'
}
function selectionWitness(s:Selected,picks:InlineRowPick[]|undefined,after:Pick|undefined,nextPicks?:InlineRowPick[],requireExact=false):InlineSelectionProof|undefined{
 if(!('range' in s)){
  if(!after)return
  return {kind:'inline-marks',...(requireExact?{requireExact:true as const}:{}),verify(pane,isNext,apply){
   if(!(pane instanceof HTMLTextAreaElement))return false
   const {start,end}=isNext?after:s
   if(start<0||start>=end||end>pane.value.length)return false
   if(apply){pane.focus({preventScroll:true});pane.setSelectionRange(start,end,s.direction)}
   return !apply||pane.selectionStart===start&&pane.selectionEnd===end&&pane.selectionDirection===s.direction
  }}
 }
 if(!picks?.length)return
 const picksCopy=picks.map(p=>({...p}))
 return {kind:'inline-marks',...(requireExact?{requireExact:true as const}:{}),verify(pane,isNext,apply){
  const endpoints=isNext&&nextPicks?.length?nextPicks:picksCopy
  const ends:[Text,number][]=[]
  for(const p of [endpoints[0],endpoints[endpoints.length-1]]){
   const root=pane.children[p.index],label=root&&rowLabel(root,p)
   if(!label)return false
   const escapes=p.observedEscapes!==undefined
   const whole=labelRange(label),leaves:VisibleLeaf[]=[],walk=document.createTreeWalker(label,NodeFilter.SHOW_TEXT)
   let count=0,text=''
   for(let n=walk.nextNode();n;n=walk.nextNode()){
    if(++count>2048)return false
    if(!(n instanceof Text)||!whole.intersectsNode(n)||n.parentElement?.closest(ignoredSelectionText)||escapes&&escapeSyntax(n))continue
    const v=selectionChars(n.data);if(!v)continue
    leaves.push({node:n,start:text.length,end:text.length+v.length});text+=v
   }
   if(text!==p.observed)return false
   if(escapes&&JSON.stringify(labelEscapeWitness(label,whole))!==JSON.stringify(p.observedEscapes))return false
   if(p.observedLF!==undefined){
    if(Array.from(label.querySelectorAll('br')).some(n=>whole.intersectsNode(n)&&(n.getAttribute('data-lmd-hard-break')!=='1'||n.parentElement!==label)))return false
    const projection=breakProjection(whole,escapes)
    if(projection?.text!==p.observedLF||projection.breaks!==p.observedBreaks)return false
   }
   const start=ends.length===0,point=logicalPoint(leaves,start?p.start:p.end,start);if(!point)return false
   if(p.observedLF!==undefined){
    const before=whole.cloneRange();before.setEnd(...point)
    if(breakProjection(before,escapes)?.text.length!==(start?p.startLF:p.endLF))return false
   }
   ends.push(point)
  }
  if(apply){const sel=pane.ownerDocument.getSelection();if(!sel)return false
   pane.focus({preventScroll:true});const [a,b]=ends,anchor=s.backward?b:a,focus=s.backward?a:b
   sel.setBaseAndExtent(...anchor,...focus)
   return sel.rangeCount===1&&!sel.isCollapsed&&sel.anchorNode===anchor[0]&&sel.anchorOffset===anchor[1]&&sel.focusNode===focus[0]&&sel.focusOffset===focus[1]}
  return true
 }}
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
 // Clearing a whole link/code label is intentional. Clearing just its
 // middle would split one opaque node into two independently linked nodes.
 const opaque=el.closest('a,code,[data-type="a"],[data-type="code"]')
 if(opaque&&selectedText(labelRange(opaque))!==value)return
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
 let cache:{live:Owner;model:BlockModel|undefined;last?:Proof;nativeLeaf?:{start:number;end:number;ok:boolean};plainKey?:string;plain?:PlainWindow;inlineKey?:string;inlinePlans?:Map<RowAction,ReturnType<typeof planRowFormatting>>;structuralKey?:string;structuralPlans?:Map<StructuralAction,StructuralChoice|undefined>;structuralWindow?:SelectionWindow;structuralWindowChecked?:boolean}|undefined,proof:Proof|undefined,viewOwner:Owner|undefined
 let enabled=true,selected:Selected|undefined,owner:Owner|undefined,pointerId:number|undefined,composing=false,point:{x:number;y:number}|undefined
 let settledFrame=0,settledGeneration=0,cancelledKey:Identity|undefined
 function cancelSettled(){settledGeneration++;cancelAnimationFrame(settledFrame);settledFrame=0}
 type PaletteState='hidden'|'preparing'|'ready'|'suspended'
 type DisplayWitness={selection:Selected;identity:PresentationIdentity;text:string}
 type Preparation=DisplayWitness&{kind:'gesture'|'format'|'resume'}
 let paletteState:PaletteState='hidden',display:DisplayWitness|undefined
 let suspension:'routine'|'selection'|undefined,selectionFrame=0,focusedOnReady=false,activationGeneration=0
 let refreshFrame=0,refreshTask=0,refreshGeneration=0,pendingRefresh:Preparation|undefined,formatting=false
 let gesture:Identity|undefined,gestureGeneration=0
 function setPaletteState(next:PaletteState){
  if(paletteState!==next)activationGeneration++
  paletteState=next;toolbar.dataset.lmdSelectionState=next
  const busy=next==='preparing'||next==='suspended'
  toolbar.toggleAttribute('data-lmd-selection-pending',busy)
  if(busy){toolbar.setAttribute('aria-busy','true');toolbar.setAttribute('aria-disabled','true')}
  else{toolbar.removeAttribute('aria-busy');toolbar.removeAttribute('aria-disabled')}
 }
 setPaletteState('hidden')
 function samePresentation(id:PresentationIdentity){
  const live=host.presentationIdentity()
  return !!live&&live.pane===id.pane&&live.mode===id.mode&&live.epoch===id.epoch&&live.domain===id.domain&&
   live.revision===id.revision&&live.source===id.source
 }
 function displayMatches(d:DisplayWitness,requireRange=true){
  const s=d.selection
  return selected===s&&belongs(s)&&samePresentation(d.identity)&&chosenText(s)===d.text&&(!requireRange||liveSelection(s))
 }
 // A newly selected range or a known just-committed edit may precede
 // Vditor's deferred input flush. Re-sample that exact visible range on
 // the same pane instead of treating its own new revision as revocation.
 // A resumed display witness, on the other hand, must remain byte-exact.
 function preparationMatches(job:Preparation){
  const s=job.selection,id=job.identity,live=host.presentationIdentity()
  return !!live&&selected===s&&belongs(s)&&liveSelection(s)&&chosenText(s)===job.text&&
   live.pane===id.pane&&live.mode===id.mode&&live.epoch===id.epoch&&live.domain===id.domain&&
   (job.kind!=='resume'&&live.revision>=id.revision||live.revision===id.revision&&live.source===id.source)
 }
 function cancelSelectionProbe(){cancelAnimationFrame(selectionFrame);selectionFrame=0}
 let inertPress:{pointer:number;button:HTMLButtonElement}|undefined
 let uiPress:{button:HTMLButtonElement;generation:number}|undefined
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
 function cancelRefresh(){refreshGeneration++;cancelAnimationFrame(refreshFrame);clearTimeout(refreshTask);refreshFrame=refreshTask=0;pendingRefresh=undefined}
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
     intent.button.disabled||paletteState!=='ready'||selected!==intent.selection||!valid(intent.selection))return
  const fire=()=>{
   hoverOpenTimer=0
   if(hoverIntent!==intent||hoverBlocked||!triggerInside||!types.hidden||intent.button!==typeButton||
      intent.button.disabled||paletteState!=='ready'||selected!==intent.selection||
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
 function close(){setPaletteState('hidden');display=undefined;suspension=undefined;focusedOnReady=false;cancelSelectionProbe();clearTop();gestureGeneration++;gesture=undefined;inertPress=undefined;triggerInside=hoverBlocked=false;stopWatching();cancelRefresh();buttons.clear();forgetPanel();cancelAnimationFrame(frame);frame=0;sourceLayout=undefined;clipAncestors=[];toolbar.style.visibility=types.style.visibility='';pointerId=undefined;point=undefined;selected=undefined;proof=undefined;viewOwner=undefined;closeType();typeButton=undefined;toolbar.hidden=true;toolbar.replaceChildren()}
 function liveOrMenu(s:Selected){return liveSelection(s)||'range' in s&&inUi(document.activeElement)&&!!document.getSelection()?.isCollapsed}
 function valid(s:Selected|undefined){return !!s&&enabled&&!composing&&host.current()&&host.pane()===s.pane&&(!gesture||sameGesture(gesture))&&belongs(s)&&liveOrMenu(s)}
 function fresh(saved:Owner|undefined){
  if(!saved||!host.current())return false
  if(unchangedView(saved))return true
  const live=host.sample()
  return !!live&&live.source===saved.source&&live.revision===saved.revision&&live.mode===saved.mode&&live.epoch===saved.epoch&&live.domain===saved.domain&&live.pane===saved.pane
 }
 function modelFor(s:Selected,live:Owner){
  if(!cache||cache.live.source!==live.source||cache.live.revision!==live.revision||cache.live.epoch!==live.epoch||cache.live.mode!==live.mode||cache.live.domain!==live.domain||cache.live.pane!==live.pane){
   // host.index requires equal root counts and a valid block model has at
   // most BLOCK_LIMITS.blocks. Don't pay a full parse to discover the
   // guaranteed rich-selection mapping failure; native text tools remain.
   const tested='range' in s&&s.pane.childElementCount>BLOCK_LIMITS.blocks?undefined:host.model(live,true)
   cache={live,model:tested?.ok?tested.model:undefined}
  }
  return cache
 }
 function selectionProof(s:Selected,gestureHost:Host){
  const live=host.sample();if(!live||live.pane!==s.pane||selected!==s||!valid(s))return
  viewOwner=live;watch(live)
  const cache=modelFor(s,live),model=cache.model;if(!model)return
  const pick='range' in s?richPick(live,model,gestureHost,s.range):{start:s.start,end:s.end}
  if(!pick)return
  // Cache at most one exact Markdown pick per document revision. Remap the
  // DOM endpoints on every gesture; never reuse a native Range or permissions.
  const prior=cache.last
  if(prior&&prior.pick.start===pick.start&&prior.pick.end===pick.end&&prior.pick.exactText===pick.exactText)return prior
  const window=selectionPlanningWindow(model,pick,live.render)
  // List/fold capability now belongs to the logical-row planner below.
  // Do not parse the same candidate again under the old raw-range rules.
  const windowBase=window&&selectionConversions(window.model,window.pick,live.render,'toolbar','inline')
  const base=window&&windowBase?describeWindow(model,window,windowBase):selectionConversions(model,pick,live.render,'toolbar','inline')
  return cache.last={live,model,pick,base,window,windowBase}
 }
 // The native strip and editor paint keep their independent frame.
 // A new palette stays hidden until all button states have been proved.
 // An existing palette retains the same targets, but cannot dispatch while busy.
 function prepare(s:Selected,kind:Preparation['kind']='resume'){
  cancelRefresh();cancelSelectionProbe();suspension=undefined
  const identity=host.presentationIdentity(),text=chosenText(s)
  if(!identity||!text.trim()||!valid(s)||!liveSelection(s))return close()
  const job:Preparation={selection:s,identity,text,kind}
  display=job;pendingRefresh=job;setPaletteState('preparing')
  const generation=refreshGeneration
  refreshFrame=requestAnimationFrame(()=>{
   refreshFrame=0
   refreshTask=window.setTimeout(()=>{
    if(generation!==refreshGeneration||pendingRefresh!==job||paletteState!=='preparing')return
    refreshTask=0;finishPreparation(job)
   },0)
  })
 }
 function finishPreparation(job:Preparation){
  if(pendingRefresh!==job||paletteState!=='preparing')return
  if(!preparationMatches(job)||!valid(job.selection))return close()
  cancelRefresh()
  try{publish(job.selection,job)}catch{close()}
 }
 function afterFormat(s:Selected,marks?:Readonly<Record<Mark,boolean>>){
  stopWatching();selected=s;proof=undefined;viewOwner=undefined;closeType();sourceLayout=undefined
  // Immediate feedback is derived only from the actual restored DOM or
  // the successfully committed segmented transaction, never from guesses.
  for(const name of ['bold','italic','strike','inline-code'] as const)
   buttons.get(name==='inline-code'?'转为行内代码':formatLabels[name])?.setAttribute('aria-pressed',
    String(marks&&name!=='inline-code'?marks[name]:!!markAt(s,name)))
  prepare(s,'format')
 }
 function suspend(reason:'routine'|'selection'){
  const d=display
  // Never show a new unproved selection just to suspend it.
  if(!d||toolbar.hidden||!displayMatches(d,false))return close()
  if(reason==='routine'&&paletteState==='suspended'&&suspension==='routine')return
  cancelRefresh();cancelSelectionProbe();stopWatching();cache=undefined;proof=undefined;viewOwner=undefined
  closeType();suspension=reason;setPaletteState('suspended')
  // Resume only on positive proof of the original live range. Do not
  // restore a selection, or turn a timeout into command permission.
  if(reason==='selection'||!liveSelection(d.selection)){
   selectionFrame=requestAnimationFrame(()=>{
    selectionFrame=0
    if(paletteState!=='suspended'||display!==d)return
    if(!displayMatches(d))return close()
    if(suspension==='selection'&&host.current())prepare(d.selection)
   })
  }
 }
 function resumeRoutine(){
  const d=display
  if(paletteState!=='suspended'||suspension!=='routine'||!d||!host.current()||
     !displayMatches(d)||!host.pane()?.contains(document.activeElement)&&!inUi(document.activeElement))return close()
  gesture=host.gestureIdentity();prepare(d.selection)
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
  cancelRefresh();cancelSelectionProbe();display=undefined;setPaletteState('preparing');closeType();selected=undefined;proof=undefined;viewOwner=undefined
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
  if(paletteState!=='ready'||!valid(s)||!s){close();return}
  const w=retainSelection(s)
  close()
  if(!restore(s))return
  try{if(!document.execCommand('copy'))host.notice('未取得剪贴板权限，请按 Ctrl+C。')}
  catch{host.notice('未取得剪贴板权限，请按 Ctrl+C。')}
  reopen(w)
 }
 function richTableRange(s:Selected){return 'range' in s&&!!(parent(s.startNode)?.closest('td,th')||parent(s.endNode)?.closest('td,th'))}
 function auxAllowed(s:Selected,name:'link'|'inline-code',mode:Owner['mode']){
  // Vditor's rich native inline insertion reserializes table padding and
  // separator spelling even in one cell. No exact AST inline conversion
  // currently exists for that cell; don't mistake a unique target for a
  // lossless command. Existing caret/link-property commands are separate.
  if(richTableRange(s)||!nativeSafe(s,name,mode)||!host.canNativeFormat(name))return false
  if('range' in s)return true
  // In source mode even a *single physical line* may contain multiple
  // cells or syntax-only spans. Prove the real inline source owner.
  const saved=cache
  if(!saved||saved.live.pane!==s.pane||saved.live.source!==s.value||!host.nativeOwnerCurrent(saved.live))return false
  const m=saved.model
  if(m&&sourceInlineUnitAllowed(m,s.start,s.end,name))return true
  if(!m){const w=plainWindow(s,saved.live,saved);if(w&&sourceInlineUnitAllowed(w.model,s.start-w.offset,s.end-w.offset,name))return true}
  // A previously proved literal leaf in a paragraph or simple quote may
  // share that paragraph with media which the row model does not support.
  return !/[\x60\\\[\]<>]/.test(s.value.slice(s.start,s.end))&&decision(s,mode,'bold')==='native'
 }
 function nativeAvailable(s:Selected,name:NativeFormat,mode:Owner['mode']){
  const native=root.querySelector<HTMLButtonElement>('.vditor-toolbar button[data-type="'+name+'"]')
  return !!native&&!native.disabled&&!native.classList.contains('vditor-menu--disabled')&&
   (name==='link'||name==='inline-code'?auxAllowed(s,name,mode):nativeSafe(s,name,mode)&&host.canNativeFormat(name))
 }
 function format(name:NativeFormat,adjusted?:Selected){
  const s=selected
  if(paletteState!=='ready'||!valid(s)||!s){close();return}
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
  if(paletteState!=='ready')return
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
  const live=viewOwner,stored=cache,state=live&&stored?markState(s,live,gestureIndexer(),stored):undefined
  for(const [id,label,type] of definitions){
   const rule=id==='ordered'||id==='bullet'||id==='fold'?id:undefined
   const resolved=rule&&state&&stored&&live?previewStructure(state,live,stored,rule):undefined
   const command=rule?undefined:options.find(c=>c.id===id),isCurrent=current===type
   const b=document.createElement('button');b.type='button';b.setAttribute('role','menuitem');b.dataset.convert=id
   b.disabled=!command&&!resolved
   b.append(glyph(typeGlyph[id]),document.createTextNode(label))
   if(isCurrent){
    b.dataset.current='true';b.setAttribute('aria-current','true')
    const mark=glyph('check');mark.classList.add('lmd-selection-current');b.append(mark)
   }
   b.title=command?command.label:resolved?label:isCurrent?'当前类型':'此选区不适用'
   if(command)b.onclick=()=>chooseStructural(command)
   else if(rule&&resolved&&live&&stored)b.onclick=()=>{
    if(!valid(s)||!fresh(live)||cache!==stored)return close()
    const current=markState(s,live,gestureIndexer(),stored)
    if(!applyStructural(s,live,current,rule,resolved))host.notice('当前选区无法安全转换，原文未修改。')
   }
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
  if(toolbar.hidden)return
  if(paletteState==='suspended'){
   if(!display||!s||!displayMatches(display,false))return close()
   if(!liveSelection(s))return
  }else if(!s||!valid(s))return close()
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
 function scheduleLayout(){if(selected&&!toolbar.hidden&&!frame)frame=requestAnimationFrame(layout)}
 // Preserve action identity. Availability updates occur within one publish.
 function button(label:string,icon:SelectionIcon,run:()=>void,available:boolean,container:HTMLElement){
  let b=buttons.get(label)
  if(!b){b=document.createElement('button');b.type='button';b.setAttribute('aria-label',label);b.append(glyph(icon));container.append(b);buttons.set(label,b)}
  b.title=available?label:label+' · 此选区不适用';b.disabled=!available;b.onclick=()=>{if(paletteState==='ready'&&!b!.disabled)run()};return b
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
 const chosenText=(s:Selected)=>'range' in s?selectedText(s.range):s.value.slice(s.start,s.end)
 const quickListLabels=[['fold','收进折叠列表（整项）'],['ordered','转为有序列表'],['bullet','转为无序列表']] as const
 type StructuralAction='ordered'|'bullet'|'fold'|'clear'
 type StructuralChoice={plan:NonNullable<ReturnType<typeof planSelectionStructuralRules>>;inline?:boolean}|{noop:true}
 type Mark='bold'|'italic'|'strike'
 const markNames:readonly Mark[]=['bold','italic','strike']
 const topControls=()=>root.querySelectorAll<HTMLButtonElement>('.vditor-toolbar button[data-type="bold"],.vditor-toolbar button[data-type="italic"],.vditor-toolbar button[data-type="strike"]')
 const auxControls=()=>root.querySelectorAll<HTMLButtonElement>('.vditor-toolbar button[data-type="link"],.vditor-toolbar button[data-type="inline-code"]')
 const decoratedTop=new Map<HTMLButtonElement,{disabled:string|null;pressed:string|null}>()
 function restoreTopButton(b:HTMLButtonElement){
  const was=decoratedTop.get(b);if(!was)return
  b.removeAttribute('data-lmd-range-mark');b.removeAttribute('data-lmd-range-pressed')
  for(const [name,value] of [['aria-disabled',was.disabled],['aria-pressed',was.pressed]] as const)
   if(value===null)b.removeAttribute(name);else b.setAttribute(name,value)
  decoratedTop.delete(b)
 }
 function clearTop(){for(const b of decoratedTop.keys())restoreTopButton(b)}
 function paintAux(s:Selected,mode:Owner['mode']){
  for(const b of auxControls()){
   const name=b.dataset.type as 'link'|'inline-code'
   const blocked=!auxAllowed(s,name,mode)
   // Preserve the existing whole-literal/backtick protection and its tip.
   // It is already guarded by the native WYS bridge before any write.
   const existingEscape=name==='inline-code'&&mode==='wysiwyg'&&'range' in s&&!richTableRange(s)&&
    localBlock(s,s.startNode)===localBlock(s,s.endNode)&&
    planWysInlineCode(s.pane,s.range,document.getSelection()).kind==='protect'
   if(blocked&&!existingEscape)setTop(b,false);else restoreTopButton(b)
  }
 }
 function setTop(b:HTMLButtonElement,on:boolean){if(!decoratedTop.has(b))decoratedTop.set(b,{disabled:b.getAttribute('aria-disabled'),pressed:b.getAttribute('aria-pressed')})
  b.dataset.lmdRangeMark=on?'enabled':'disabled';b.setAttribute('aria-disabled',String(!on))}
 function paintTop(b:HTMLButtonElement,state:ReturnType<typeof markState>){
  const name=b.dataset.type as Mark
  setTop(b,!!state.preview(name))
  b.dataset.lmdRangePressed=String(state.pressed(name));b.setAttribute('aria-pressed',b.dataset.lmdRangePressed)
 }
 function restoreNativeTop(){
  clearTop()
  // A known lossy opening alias can reject even an ordinary native range.
  if(!host.canNativeFormat('bold'))for(const b of topControls())setTop(b,false)
 }
 function pendingTop(){for(const b of topControls()){setTop(b,false);b.removeAttribute('data-lmd-range-pressed');b.removeAttribute('aria-pressed')}}
 function decision(s:Selected,mode:Owner['mode'],name:RowAction,cheap=false):Decision{
  const route=markDecision(s,mode,name,cheap)
  if('range' in s||cheap)return route
  // Source text can look plain inside a fence, table or HTML block.
  const saved=cache,model=saved?.model
  if(!model||model.source!==s.value||s.end-s.start>4096)return 'prove'
  const b=model.blocks.find(b=>b.start<=s.start&&s.end<=b.end)
  if(!b||!['NodeParagraph','NodeBlockquote'].includes(b.type))return 'prove'
  // The literal-word fallback may not override the source owner's protection.
  if(isManagedBlock(model,b.index))return 'refuse'
  const raw=s.value.slice(b.start,b.end),chosen=s.value.slice(s.start,s.end)
  if(/[\r\n]/.test(chosen))return 'prove'
  if(route==='native'&&!b.protected&&b.type==='NodeParagraph'&&!/[\r\n*~_\\\x60\[\]<>]/.test(raw))return 'native'
  // Keep the existing native single-word path inside a quote or beside an
  // image. A unique sentinel must replace exactly one literal Text leaf in
  // the original positional AST; it may not be inside a link/code/HTML/etc.
  const old=saved.nativeLeaf
  if(old?.start===s.start&&old.end===s.end)return old.ok?'native':'prove'
  const probe='LmdNativeSingleLeafProbe';let ok=false
  if(raw.length<=4096&&!raw.includes(probe)&&/^\p{L}[\p{L}\p{M}\p{N}]*$/u.test(chosen)){
   const one=readBlockNodes(raw.slice(0,s.start-b.start)+probe+raw.slice(s.end-b.start),model.revision,saved.live.render)
   if(one?.length===1){
    let restored=0
    function restoreText(n:AstJsonObject):AstJsonObject{
     if(n.Type==='NodeText'&&typeof n.Data==='string'&&n.Data.includes(probe)){restored++;return {...n,Data:n.Data.replace(probe,()=>chosen)}}
     // A selected word inside an existing mark needs the segmented
     // source proof; native toggling may consume its entire wrapper.
     if(!['NodeParagraph','NodeBlockquote'].includes(String(n.Type))||!Array.isArray(n.Children))return n
     return {...n,Children:(n.Children as AstJsonObject[]).map(restoreText)}
    }
    const original=blockWitnesses(model)?.[b.index]
    ok=!!original&&sameBlockAst(original,restoreText(one[0]))&&restored===1
   }
  }
  saved.nativeLeaf={start:s.start,end:s.end,ok};return ok?'native':'prove'
 }
 // The large plain-document compatibility case has its own full-source
 // proof. An unavailable general AST must never authorize a native command.
 function plainWindow(s:Selected,live:Owner,saved:NonNullable<typeof cache>){
  if(saved.model||live.source.length>65536)return
  let from=-1,to=-1
  if('range' in s){
   if(s.pane.childElementCount<=BLOCK_LIMITS.blocks)return
   const left=topBlock(s,s.startNode),right=topBlock(s,s.endNode)
   if(!left?.matches('p')||!right?.matches('p'))return
   from=Array.prototype.indexOf.call(s.pane.children,left);to=Array.prototype.indexOf.call(s.pane.children,right)
  }else{
   if(s.value!==live.source)return
   let ordinal=0
   for(let a=0;a<s.value.length;){
    const lf=s.value.indexOf('\n',a),b=lf<0?s.value.length:lf
    if(s.value.slice(a,b).trim()){
     if(from<0&&a<=s.start&&s.start<b)from=ordinal
     if(a<s.end&&s.end<=b){to=ordinal;break}
     ordinal++
    }
    a=b+1
   }
  }
  if(from<0||to<from||to-from>=128)return
  const key=from+':'+to
  if(saved.plainKey!==key){saved.plainKey=key;saved.plain=provedPlainWindow(live.source,live.revision,from,to,live.render)}
  return saved.plain
 }
 function markState(s:Selected,live:Owner,h:Host,saved:NonNullable<typeof cache>){
  // One synchronous markState supplies the floating and upper toolbar.
  // Do not repeat the same DOM decision for each control, or reuse this
  // map across a later selection/click/revision (a new markState is built).
  const routes=new Map<RowAction,Decision>()
  const routeFor=(name:RowAction):Decision=>{
   const known=routes.get(name);if(known!==undefined)return known
   const d=decision(s,live.mode,name),next=d==='native'&&name!=='clear'&&!nativeAvailable(s,name,live.mode)?'prove':d
   routes.set(name,next);return next
  }
  const range='range' in s?s:undefined
  const exact=host.exactInlineBase(live)
  const win=exact&&!saved.model?plainWindow(s,live,saved):undefined
  const model=saved.model??win?.model,delta=win?.offset??0
  const indexer=win?{...h,index(n:Element,m:BlockModel){
   if(!range||m!==win.model||n.parentElement!==s.pane||win.rootCount!==s.pane.childElementCount||!n.matches('p'))return
   const i=Array.prototype.indexOf.call(s.pane.children,n)-win.rootOffset,b=m.blocks[i]
   if(b&&h.serializeInlineProbe(n.outerHTML)?.replace(/\n+$/,'')===m.source.slice(b.start,b.end))return i
  }}:h
  const skipped=range&&exact&&model&&!win?skippedFencedRoots(range,model,indexer):undefined
  const hit=range&&exact&&model?inlineRange(range,skipped?.nodes):undefined
  let adjusted:Selected=hit?.selection??s
  let picks=model&&range&&hit?richRowPicks(range,hit,model,indexer):undefined
  const raw='value' in s?{start:s.start-delta,end:s.end-delta}:undefined
  const structuralParts=exact&&model&&(picks||raw)?prepareInlineRows(model,(picks??raw)!,host.exactAliasObserved,skipped?.indices):undefined
  // A fallback source-map proof only authorizes B/I/S. Existing structural
  // conversion, clear-format and single-line behavior see the old rows.
  let parts=structuralParts
  if(!parts&&exact&&model&&!win){
   let extendedHit=hit
   if(!extendedHit&&range&&host.exactInlineProjection(live)&&Array.from(range.pane.children).some(n=>
     n.matches('ol,ul')&&range.range.intersectsNode(n)&&n.querySelector('br[data-lmd-hard-break="1"]')))
    extendedHit=inlineRange(range,skipped?.nodes,true)
   const possible=range&&extendedHit?.leaves.some(leaf=>{const el=leaf.node.parentElement;return !!el?.closest('li')||!!el?.closest('p')?.textContent?.includes('\n')})||
    raw&&model.blocks.some(b=>['NodeList','NodeParagraph','NodeBlockquote'].includes(b.type)&&b.start<raw.end&&b.end>raw.start&&/\n/.test(model.source.slice(b.start,b.end)))
   if(possible){
    const witnessed=range&&extendedHit?richRowPicks(range,extendedHit,model,indexer,true):undefined
    const selected=witnessed??raw
    const next=selected&&prepareInlineRows(model,selected,host.exactAliasObserved,skipped?.indices,true)
    if(next&&(!rowFormattingNeedsExactProjection(next)||host.exactInlineProjection(live))){
     parts=next;picks=witnessed // unrelated native link/code routes retain the original adjusted range
    }
   }
  }
  if(!parts&&exact&&model&&!win){
   const possible=range&&Array.from(range.pane.children).some(n=>range.range.intersectsNode(n)&&n.querySelector('span[data-type="backslash"]'))||
    raw&&model.blocks.some(b=>b.start<raw.end&&b.end>raw.start&&model.source.slice(b.start,b.end).includes('\\'))
   if(possible){
    // No interpretation of the literal shortcut syntax; only the actual
    // NodeBackslash glyphs and source bytes may participate in B/I/S.
    const escapedHit=range?inlineRange(range,skipped?.nodes,host.exactInlineProjection(live),true):undefined
    for(const extended of [false,true]){
     const witness=range&&escapedHit?richRowPicks(range,escapedHit,model,indexer,extended,true):undefined
     const selected=witness??raw
     const next=selected&&prepareInlineRows(model,selected,host.exactAliasObserved,skipped?.indices,extended,true)
     if(next&&(!rowFormattingNeedsExactProjection(next)||host.exactInlineProjection(live))){parts=next;picks=witness;break}
    }
   }
  }
  // Narrow B/I/S-only witness: exact untouched list slots and simple
  // code-bearing table slots must not grant structural or auxiliary editing.
  if(!parts&&exact&&model&&!win){
   const selected=picks??raw
   const next=selected&&prepareInlineRows(model,selected,host.exactAliasObserved,skipped?.indices,false,false,true)
   if(next)parts=next
  }
  if('value' in s&&parts?.length===1){
   const p=parts[0]
   if(p.item>=0&&s.value.slice(p.row.from,p.row.to)===p.row.visible)
    adjusted={...s,start:p.row.from+p.a,end:p.row.from+p.b}
  }
  const key=parts&&delta+':'+JSON.stringify(parts.map(p=>[p.index,p.row.from,p.row.to,p.a,p.b]))
  function preview(name:RowAction){
   if(!key||!model||!parts)return
   if(saved.inlineKey!==key){saved.inlineKey=key;saved.inlinePlans=new Map()}
   const plans=saved.inlinePlans!
   if(!plans.has(name)){
    const plan=planRowFormatting(model,parts,name,live.render,true)
    // An extended hard-break button may not advertise a candidate which
    // the rich serializer would normalize. This extra bounded projection
    // is only for the explicit hard-break scope, not P0/P1 or ordinary rows.
    plans.set(name,plan&&(win&&!plainPlanWithinSourceBudget(win,plan)||rowFormattingNeedsExactProjection(parts)&&!host.exactInlineCandidate(live,plan.expectedText))?undefined:plan)
   }
   return plans.get(name)
  }
  const pressedMarks=new Map<Mark,boolean>()
  function pressed(name:Mark){
   if(!pressedMarks.has(name))pressedMarks.set(name,!!parts&&rowFormattingPressed(parts,name))
   return pressedMarks.get(name)===true
  }
  return {model,parts,structuralParts,structuralKey:structuralParts?key:undefined,picks,adjusted,routeFor,preview,pressed,win,raw,key,exact,s,indexer}
 }
 function applyProved(s:Selected,live:Owner,state:ReturnType<typeof markState>,name:RowAction){
  const {model,parts,picks}=state
  if(!model||!parts||!host.nativeOwnerCurrent(live)||!liveOrMenu(s))return false
  const available=state.preview(name)
  if(!available)return name==='clear'&&rowFormattingNoop(parts,name)
  const full=planRowFormatting(model,parts,name,live.render)
  if(!full||full.expectedText!==available.expectedText||full.start!==available.start||full.end!==available.end)return false
  const win=state.win,delta=win?.offset??0
  const edit=win?rebasePlainPlan(win,full,live.render):full;if(!edit)return false
  const after=state.raw&&rowSelectionAfter(full,state.raw)
  const w=selectionWitness(s,win?picks?.map(p=>({...p,index:p.index+win.rootOffset})):picks,after&&{start:after.start+delta,end:after.end+delta},undefined,rowFormattingNeedsExactProjection(parts))
  if(!w||!w.verify(s.pane,false,false)||!host.nativeOwnerCurrent(live)||!liveOrMenu(s))return false
  const keep=!toolbar.hidden&&selected!==undefined&&valid(selected)
  if(keep)holdPalette()
  let ok=false
  try{formatting=true;ok=host.apply(live,edit,w)}finally{formatting=false}
  const next=ok&&keep&&capture(live.pane)
  if(next){
   const pressed=(m:Mark)=>name!=='clear'&&(name===m?!rowFormattingPressed(parts,m):rowFormattingPressed(parts,m))
   afterFormat(next,{bold:pressed('bold'),italic:pressed('italic'),strike:pressed('strike')})
  }else if(keep)close()
  return ok
 }
 // Structural conversions have an independently bounded owner path:
 // a fenced block, heading or table between two selected paragraphs does
 // not prevent converting those paragraphs. Unknown/mapped owners fail closed.
 function structuralRows(state:ReturnType<typeof markState>){
  const {model,structuralParts:parts,s,indexer,exact}=state
  if(!model||!exact||state.win)return
  if(parts)return rowFormattingSelectedRows(parts)
  const out:NonNullable<ReturnType<typeof rowFormattingSelectedRows>>=[]
  const collect=(pick:InlineRowPick|Pick)=>{
   const prepared=prepareInlineRows(model,'index' in pick?[pick]:pick,host.exactAliasObserved)
   const rows=prepared&&rowFormattingSelectedRows(prepared)
   if(!rows?.length)return false
   out.push(...rows);return out.length<=128
  }
  if(!('range' in s)){
   for(const b of model.blocks){
    if(b.start>=s.end||b.end<=s.start)continue
    if(!['NodeParagraph','NodeList'].includes(b.type)){
     if(!['NodeHeading','NodeTable','NodeCodeBlock','NodeBlockquote'].includes(b.type))return
     continue
    }
    if(!collect({start:Math.max(s.start,b.start),end:Math.min(s.end,b.end)}))return
   }
   return out.length?out:undefined
  }
  const roots=Array.from(s.pane.children)
  if(roots.length!==model.blocks.length)return
  let inspected=0
  for(const root of roots){
   // comparePoint excludes a boundary on the adjacent root with no selected
   // contents; a structural Range endpoint is not a touched row by itself.
   if(!s.range.intersectsNode(root))continue
   if(++inspected>128)return
   const index=indexer.index(root,model);if(index===undefined)return
   const block=model.blocks[index]
   if(!['NodeParagraph','NodeList'].includes(block.type)){
    if(!['NodeHeading','NodeTable','NodeCodeBlock','NodeBlockquote'].includes(block.type))return
    continue
   }
   const labels=block.type==='NodeList'?Array.from(root.querySelectorAll('li')):[root]
   if(labels.length>2048)return
   for(let i=0;i<labels.length;i++){
    const item=block.type==='NodeList'?i:-1,pick:InlineRowPick={index,item,start:0,end:0}
    const label=rowLabel(root,pick);if(!label)return
    const whole=labelRange(label)
    if(whole.comparePoint(s.startNode,s.startOffset)>0||whole.comparePoint(s.endNode,s.endOffset)<0)continue
    const r=whole.cloneRange()
    if(whole.comparePoint(s.startNode,s.startOffset)===0)r.setStart(s.startNode,s.startOffset)
    if(whole.comparePoint(s.endNode,s.endOffset)===0)r.setEnd(s.endNode,s.endOffset)
    if(r.collapsed||!selectedText(r).length)continue
    const hit=inlineRange({...s,range:r,startNode:r.startContainer,endNode:r.endContainer,startOffset:r.startOffset,endOffset:r.endOffset})
    if(!hit)return
    const first=hit.leaves[0],last=hit.leaves.at(-1)!
    const pre=whole.cloneRange();pre.setEnd(first.node,first.a)
    const tail=whole.cloneRange();tail.setEnd(last.node,last.b)
    const prefix=selectedText(pre),end=selectedText(tail),observed=selectedText(whole)
    if(!collect({...pick,start:prefix.length,end:end.length,observed}))return
   }
  }
  return out.length?out:undefined
 }
 // Keep the previously proved exact-source fold command inside an
 // existing folded list. The new row model intentionally refuses some
 // protected roots. This fallback never wraps the fold label itself or
 // interprets a partial/unmapped child as a full selected list item.
 function legacyFoldPick(state:ReturnType<typeof markState>,live:Owner){
  const {model,s,indexer}=state
  if(!model||state.win||!host.nativeOwnerCurrent(live))return
  const pick='range' in s?richPick(live,model,indexer,s.range):{start:s.start,end:s.end}
  if(!pick)return
  const root=model.blocks.find(b=>b.type==='NodeList'&&b.protected&&b.movable&&b.start<=pick.start&&pick.end<=b.end)
  if(!root)return
  const marker='\x60lmd:toggle\x60',raw=model.source.slice(root.start,root.end)
  if(!raw.includes(marker)||model.source.slice(pick.start,pick.end).includes(marker))return
  if('range' in s){
   for(const n of [s.startNode,s.endNode]){
    const el=parent(n),li=el?.closest('li')
    if(!li||li.hasAttribute('data-lmd-fold')||el?.closest('[data-lmd-fold-token],[hidden],[contenteditable=false]'))return
   }
  }
  const node=blockWitnesses(model)?.[root.index],group=node&&mapListSource(node,raw)
  if(!group)return
  function deepest(g:NonNullable<ReturnType<typeof mapListSource>>,at:number,end:boolean):boolean{
   const item=g.items.find(i=>end?i.start<at&&at<=i.end:i.start<=at&&at<i.end)
   if(!item)return false
   for(const child of item.children)if(child.items.some(i=>end?i.start<at&&at<=i.end:i.start<=at&&at<i.end))return deepest(child,at,end)
   const lf=raw.indexOf('\n',item.start)
   return !raw.slice(item.start,lf<0?item.end:lf).includes(marker)
  }
  if(!deepest(group,pick.start-root.start,false)||!deepest(group,pick.end-root.start,true))return
  return pick
 }
 // The selected logical rows, not the raw visual fragment, own a block
 // conversion. A complete clear composes the inline and structural proof
 // into one transaction; a partial range never clears list/task structure.
 function structuralChoice(state:ReturnType<typeof markState>,live:Owner,action:StructuralAction,preview:boolean):StructuralChoice|undefined{
  const {model,structuralParts:parts}=state
  if(!model)return
  if(action!=='clear'){
   const rows=structuralRows(state)
   const plan=rows?.length&&planSelectionStructuralRules(model,rows,action,live.render)
   if(plan)return {plan}
   const legacy=action==='fold'&&legacyFoldPick(state,live)
   const proven=legacy&&selectionConversions(model,legacy,live.render,'toolbar','fold').find(c=>c.id==='fold')?.plan
   return proven?{plan:proven}:undefined
  }
  if(!parts){
   const enhanced=state.parts
   if(!enhanced||!rowFormattingPartialClearAllowed(enhanced))return
   const inline=preview?state.preview('clear'):planRowFormatting(model,enhanced,'clear',live.render)
   return inline?{plan:inline,inline:true}:rowFormattingNoop(enhanced,'clear')?{noop:true}:undefined
  }
  const rows=rowFormattingSelectedRows(parts);if(!rows?.length)return
  const structure=rowFormattingComplete(parts)&&rows.some(p=>p.item>=0)
  const inline=preview?state.preview('clear'):planRowFormatting(model,parts,'clear',live.render)
  if(!inline&&!rowFormattingNoop(parts,'clear'))return
  if(!structure)return inline?{plan:inline,inline:true}:{noop:true}
  if(state.win)return
  // A full candidate is needed before building the intermediate model;
  // the preview may have used a cheaper local-window witness.
  const full=inline&&(preview?planRowFormatting(model,parts,'clear',live.render):inline)
  if(inline&&!full)return
  const intermediate=full&&buildBlockModel(full.expectedText,model.revision,live.render,true)
  if(intermediate&&!intermediate.ok)return
  const plan=planSelectionStructuralRules(model,rows,'clear',live.render,intermediate?.ok?intermediate.model:undefined,full||undefined)
  // Full visible task Clear needs a proved new source/DOM selection. A
  // selected-content caret fallback is not a proof of its changed label.
  if(plan&&preview&&structuralSelectionRequiresWitness(plan)){
   const after=structuralSelectionAfter(plan,live.render),old=state.picks
   if(!after||('range' in state.s&&(!old||!after.rows||old.length!==after.rows.length)))return
  }
  return plan?{plan}:undefined
 }
 function previewStructure(state:ReturnType<typeof markState>,live:Owner,saved:NonNullable<typeof cache>,action:StructuralAction){
  const legacy=!state.structuralKey&&action==='fold'&&legacyFoldPick(state,live)
  const partialClear=action==='clear'&&state.key&&state.parts&&rowFormattingPartialClearAllowed(state.parts)?'partial-clear:'+state.key:undefined
  const key=state.structuralKey??partialClear??(action!=='clear'&&JSON.stringify(structuralRows(state)))??(legacy&&'legacy-fold:'+legacy.start+':'+legacy.end)
  if(!key)return
  if(saved.structuralKey!==key){saved.structuralKey=key;saved.structuralPlans=new Map();saved.structuralWindow=undefined;saved.structuralWindowChecked=false}
  const plans=saved.structuralPlans!
  if(!plans.has(action)){
   let choice:StructuralChoice|undefined
   const model=state.model,rows=action==='clear'?undefined:structuralRows(state)
   if(model&&rows?.length){
    if(!saved.structuralWindowChecked){
     saved.structuralWindowChecked=true
     // A heading/table/fence at the edge is an unchanged logical row,
     // not a conversion target. Use the actual editable root span to
     // find the existing guarded window; its proof includes any adjacent
     // non-target roots as immutable context. Every selected row must
     // still fit below, and interior skipped roots use the full proof.
     const targets=rows.filter(r=>['NodeParagraph','NodeList'].includes(model.blocks[r.index]?.type))
     const first=targets.length?model.blocks[targets[0].index]:undefined,last=targets.length?model.blocks[targets.at(-1)!.index]:undefined
     if(first&&last)saved.structuralWindow=saved.last?.model===model&&saved.last.window||selectionPlanningWindow(model,{start:first.start,end:last.end},live.render)
    }
    const w=saved.structuralWindow
    const root=w&&model.blocks.findIndex(b=>b.start===w.model.blocks[0].start+w.offset)
    if(w&&root!==undefined&&root>=0&&rows.every(r=>r.index>=root&&r.index<root+w.model.blocks.length)){
     const local=planSelectionStructuralRules(w.model,rows.map(r=>({...r,index:r.index-root})),action as Exclude<StructuralAction,'clear'>,live.render)
     if(local)choice={plan:describeWindow(model,w,[{id:action,label:'',plan:local}])[0].plan}
    }
   }
   // A local plan is only a display descriptor. applyStructural always
   // recomputes the complete original-source candidate and compares bytes.
   plans.set(action,choice??structuralChoice(state,live,action,true))
  }
  return plans.get(action)
 }
 function applyStructural(s:Selected,live:Owner,state:ReturnType<typeof markState>,action:StructuralAction,expected:StructuralChoice){
  if(!host.nativeOwnerCurrent(live)||!liveOrMenu(s))return false
  const result=structuralChoice(state,live,action,false)
  if(!result)return false
  if('noop' in expected)return 'noop' in result
  if('noop' in result||result.plan.start!==expected.plan.start||result.plan.end!==expected.plan.end||
     result.plan.expectedText!==expected.plan.expectedText)return false
  if(result.inline)return applyProved(s,live,state,'clear')
  const retained=retainSelection(s)
  const after=structuralSelectionAfter(result.plan,live.render)
  // The structural planner proves new row addresses by ordered AST identity.
  // Populate its labels using the already-proved old DOM row observations,
  // never by searching the new document for duplicate visible strings.
  const old=state.picks
  const mapped=old&&after?.rows&&old.length===after.rows.length?after.rows.map((p,i)=>({...p,observed:p.observed??old[i].observed})):undefined
  const witness=state.structuralParts&&after&&(!('range' in s)||mapped)&&(!('range' in s)||action!=='fold')
   ?selectionWitness(s,old,after,mapped):undefined
  if(!retained||structuralSelectionRequiresWitness(result.plan)&&!witness||witness&&!witness.verify(s.pane,false,false))return false
  const keep=!toolbar.hidden&&selected!==undefined&&valid(selected)
  if(keep)holdPalette()
  let ok=false
  try{formatting=true;ok=host.apply(live,result.plan,witness??(action==='fold'?'selected-fold':'selected-content'))}finally{formatting=false}
  const next=ok&&witness&&keep&&capture(live.pane)
  if(next)afterFormat(next)
  else if(ok&&!witness)reopen(retained,undefined,keep)
  else if(keep)close()
  return ok
 }
 function routeStructural(action:StructuralAction,event?:Event){
  const pane=host.pane(),s=pane&&capture(pane)
  const consume=()=>{if(event?.cancelable)event.preventDefault();event?.stopImmediatePropagation()}
  if(event instanceof MouseEvent&&event.detail>0&&nativePress&&event.target instanceof Node&&nativePress.button.contains(event.target)){
   const press=nativePress;nativePress=undefined
   if(!press.s||!press.owner||!liveSelection(press.s)||!belongs(press.s)||!host.nativeOwnerCurrent(press.owner)){consume();return true}
  }
  if(!s){
   const selection=document.getSelection()
   if(pane&&!(pane instanceof HTMLTextAreaElement)&&selection&&!selection.isCollapsed&&(pane.contains(selection.anchorNode)||pane.contains(selection.focusNode))){consume();return true}
   return false
  }
  const focus=document.activeElement
  if(focus instanceof HTMLElement&&focus!==pane&&focus.matches('input,textarea,[contenteditable=true]')&&!pane!.contains(focus))return false
  consume()
  const live=host.current()&&!composing&&host.sample()
  if(live&&live.pane===pane&&liveSelection(s)){
   const saved=modelFor(s,live),state=markState(s,live,gestureIndexer(),saved),plan=previewStructure(state,live,saved,action)
   if(plan&&applyStructural(s,live,state,action,plan))return true
  }
  host.notice('当前选区无法安全转换，原文未修改。')
  return true
 }
 // The top bar, shortcut and palette all arrive here with a *live*
 // selection. Opening the palette is never a prerequisite for proof.
 function routeMark(command:Mark|'link'|'inline-code',event?:Event){
  const pane=host.pane(),s=pane&&capture(pane),id=host.gestureIdentity()
  const consume=()=>{if(event?.cancelable)event.preventDefault();event?.stopImmediatePropagation()}
  if(!pane)return false
  if(event instanceof MouseEvent&&event.detail>0&&nativePress&&event.target instanceof Node&&nativePress.button.contains(event.target)){
   const press=nativePress;nativePress=undefined
   if(!press.s||!press.owner||!liveSelection(press.s)||!belongs(press.s)||!host.nativeOwnerCurrent(press.owner)){consume();return true}
  }
  // A selection in a native properties textbox belongs to that textbox.
  // Never restore or format the previous editor selection underneath it.
  const focus=document.activeElement
  if(focus instanceof HTMLElement&&focus!==pane&&focus.matches('input,textarea,[contenteditable=true]')&&!pane.contains(focus)){
   if(event&&!(event instanceof KeyboardEvent)){consume();return true}
   return false
  }
  if(!s){
   if(!(pane instanceof HTMLTextAreaElement)){
    const sel=document.getSelection()
    if(sel&&!sel.isCollapsed&&(sel.rangeCount!==1||pane.contains(sel.anchorNode)||pane.contains(sel.focusNode))){consume();return true}
   }
   return false
  }
  if(!id||composing||!host.current()){consume();return true}
  if('value' in s&&(!cache||cache.live.source!==s.value||!host.nativeOwnerCurrent(cache.live))){
   const live=host.sample();if(live&&live.pane===pane&&liveSelection(s))modelFor(s,live)
  }
  if(command==='link'||command==='inline-code'){
   if(auxAllowed(s,command,id.mode))return false
   consume()
   host.notice(command==='inline-code'?'无法安全转换为行内代码，已保留原文。':'当前选区无法无损转换为链接，已保留原文。')
   return true
  }
  const d=decision(s,id.mode,command)
  if(d==='native'&&nativeAvailable(s,command,id.mode))return false
  consume()
  if(d!=='refuse'){
   const live=host.sample()
   if(live&&live.pane===pane&&liveSelection(s)){
    const saved=modelFor(s,live),h=gestureIndexer(),state=markState(s,live,h,saved)
    if(applyProved(s,live,state,command))return true
   }
  }
  host.notice('此选区无法无损应用该格式，原文未修改。');return true
 }
 function gestureIndexer():Host{
  const indices=new Map<Element,number|undefined>()
  return {...host,index(n,m){if(!indices.has(n))indices.set(n,host.index(n,m));return indices.get(n)}}
 }
 function refreshTopOnly(id:Identity){
  if(enabled||!sameGesture(id)||composing||!host.current()||!id.pane.contains(document.activeElement))return
  const s=capture(id.pane);if(!s){clearTop();return}
  const live=host.sample();if(!live||!liveSelection(s))return
  const saved=modelFor(s,live),state=markState(s,live,gestureIndexer(),saved)
  for(const b of topControls()){if(state.routeFor(b.dataset.type as Mark)==='native')restoreTopButton(b);else paintTop(b,state)}
  paintAux(s,live.mode)
 }
 function show(){
  const pane=host.pane(),lastPoint=point
  if(!enabled||composing||!host.current()||!pane||!pane.contains(document.activeElement))return close()
  if(selected&&valid(selected)&&liveSelection(selected)&&display&&samePresentation(display.identity)&&
     (paletteState==='preparing'||paletteState==='ready'&&viewOwner&&unchangedView(viewOwner)))return
  const s=capture(pane)
  if(!s||!chosenText(s).trim())return close()
  close();selected=s;point=lastPoint;gesture=host.gestureIdentity()
  if(gesture&&markDecision(s,gesture.mode,'bold',true)==='native')restoreNativeTop();else pendingTop()
  prepare(s,'gesture')
 }
 function publish(s:Selected,job:Preparation){
  if(paletteState!=='preparing'||!preparationMatches(job)||!valid(s))return close()
  const first=toolbar.hidden
  // During a settled gesture a root may own both endpoints and several
  // list items. Do not serialize the same root once per label or control.
  const gestureHost=gestureIndexer()
  try{proof=selectionProof(s,gestureHost)}catch{}
  if(selected!==s||!valid(s)||!liveSelection(s)||chosenText(s)!==job.text)return close()
  // sample() may settle pending native typing. The newly sampled owner,
  // not the pre-flush stamp, witnesses the published capability snapshot.
  const identity=host.presentationIdentity()
  if(!identity||identity.pane!==s.pane||identity.mode!==job.identity.mode||identity.epoch!==job.identity.epoch||identity.domain!==job.identity.domain)return close()
  // Maintain a consistent, compact tool order even when some operations
  // do not apply. The current selection (not a stale toolbar icon) is the
  // authority for disabling controls.
  const actions=toolbar.querySelector<HTMLDivElement>('.lmd-selection-actions')??actionsGroup()
  const btn=(label:string,icon:SelectionIcon,run:()=>void,available=true,container:HTMLElement=actions)=>button(label,icon,run,available,container)
  const current=blockName(s,proof?.model,proof?.pick)
  typeControl(current)
  if(!actions.isConnected)toolbar.append(actions)
  const saved=cache
  const state=saved&&viewOwner?markState(s,viewOwner,gestureHost,saved):undefined
  const adjusted=state?.adjusted??s
  const rowPlan=(name:RowAction)=>state?.preview(name)
  const runRow=(plan:NonNullable<ReturnType<typeof planRowFormatting>>,action:RowAction)=>{
   if(!saved||!state?.model||cache!==saved||!valid(s)||!fresh(saved.live)||!liveOrMenu(s))return close()
   // Re-resolve DOM-to-model ownership; equality of visible labels alone
   // cannot distinguish two rows with the same text.
   const now=markState(s,saved.live,gestureIndexer(),saved),confirmed=now.preview(action)
   if(!confirmed||confirmed.start!==plan.start||confirmed.end!==plan.end||confirmed.expectedText!==plan.expectedText||!applyProved(s,saved.live,now,action))
    host.notice('无法确认选区，原文未修改。')
  }
  for(const name of ['bold','italic','strike','link'] as const){
   const nativeRoute=name==='link'||state?.routeFor(name)==='native'
   const plan=!nativeRoute?rowPlan(name as Mark):undefined
   const available=!!plan||nativeRoute&&!!viewOwner&&nativeAvailable(adjusted,name,viewOwner.mode)
   const b=btn(formatLabels[name],name,()=>plan?runRow(plan,name as Mark):format(name,adjusted),available);b.dataset.format=name
   if(name!=='link')b.setAttribute('aria-pressed',String(!nativeRoute?!!state?.pressed(name):!!markAt(adjusted,name)))
  }
  for(const b of topControls()){if(state?.routeFor(b.dataset.type as Mark)==='native')restoreTopButton(b);else if(state)paintTop(b,state);else setTop(b,false)}
  if(viewOwner)paintAux(s,viewOwner.mode)
  const codeAvailable=!!proof?.base.some(c=>c.id==='inline')||!!viewOwner&&nativeAvailable(adjusted,'inline-code',viewOwner.mode)
  const code=btn('转为行内代码','inline-code',()=>inline(adjusted),codeAvailable);code.dataset.convert='inline'
  code.setAttribute('aria-pressed',String(!!markAt(s,'inline-code')))
  // Clear, list and fold shortcuts share the same owner-bound planner.
  // Disabled is a failed proof, not a test of whether the raw selection
  // happened to include the visible Markdown delimiters.
  const choices=new Map<StructuralAction,StructuralChoice|undefined>()
  const choice=(action:StructuralAction)=>{
   if(!choices.has(action))choices.set(action,saved&&state&&viewOwner?previewStructure(state,viewOwner,saved,action):undefined)
   return choices.get(action)
  }
  const perform=(action:StructuralAction)=>{
   const expected=choice(action)
   if(!saved||!state||!expected||cache!==saved||!valid(s)||!fresh(saved.live)||!liveOrMenu(s))return close()
   const now=markState(s,saved.live,gestureIndexer(),saved)
   if(!applyStructural(s,saved.live,now,action,expected))host.notice('当前选区无法安全转换，原文未修改。')
  }
  const clearButton=btn('清除格式','clear',()=>perform('clear'),!!choice('clear'));clearButton.dataset.quickConvert='clear'
  for(const [id,label] of quickListLabels){
   const b=btn(label,typeGlyph[id],()=>perform(id),!!choice(id))
   b.dataset.quickConvert=id
   if(currentTypeIcons[current]===typeGlyph[id])b.setAttribute('aria-current','true');else b.removeAttribute('aria-current')
  }
  for(const b of root.querySelectorAll<HTMLButtonElement>('.vditor-toolbar button[data-type="list"],.vditor-toolbar button[data-type="ordered-list"],.vditor-toolbar button[data-type="lmd-fold"]')){
   const action=b.dataset.type==='list'?'bullet':b.dataset.type==='ordered-list'?'ordered':'fold'
   setTop(b,!!choice(action))
  }
  btn('复制选中内容','copy',copy).dataset.clipboard='copy'
  if(!valid(s)||!liveSelection(s)||!samePresentation(identity))return close()
  display={selection:s,identity,text:job.text};setPaletteState('ready')
  toolbar.hidden=false
  if(first)startGeometry(s.pane)
  layout()
  if(focusedOnReady&&!toolbar.hidden&&!toolbar.style.visibility)
   toolbar.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true})
  focusedOnReady=false;queueHoverOpen()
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
    if(nativeGeneration!==settledGeneration||generation!==gestureGeneration||!sameGesture(id)||composing)return
    if(enabled)show()
    else{
     const s=capture(id.pane)
     if(s&&(markDecision(s,id.mode,'bold',true)!=='native'||!host.canNativeFormat('bold'))){pendingTop();requestAnimationFrame(()=>window.setTimeout(()=>{if(generation===gestureGeneration&&sameGesture(id))refreshTopOnly(id)},0))}
     else if(s){
      restoreNativeTop()
      requestAnimationFrame(()=>window.setTimeout(()=>{if(generation===gestureGeneration&&sameGesture(id)&&liveSelection(s))paintAux(s,id.mode)},0))
     }else clearTop()
    }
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
 let nativePress:{button:HTMLButtonElement;s?:Selected;owner?:Owner}|undefined
 document.addEventListener('pointerdown',e=>{
  nativePress=undefined;cancelledKey=undefined;inertPress=undefined;uiPress=undefined;cancelSettled()
  if(inUi(e.target)){
   const b=e.target instanceof Element?e.target.closest<HTMLButtonElement>('button'):undefined
   // A pending/disabled press stays inert through the eventual click.
   if(e.isPrimary&&e.button===0&&b){
    // A second intentional click may arrive before the after-format task.
    // The already visible, previously enabled target can request the new
    // complete proof now. Never do this for a hidden initial preparation,
    // a permission resume, a disabled press or a stale selection.
    const job=pendingRefresh
    if(e.isTrusted&&!toolbar.hidden&&!b.disabled&&job?.kind==='format'&&
       paletteState==='preparing'&&valid(job.selection)&&preparationMatches(job))finishPreparation(job)
    uiPress={button:b,generation:activationGeneration}
    if(paletteState!=='ready'||b.disabled||!b.isConnected){inertPress={pointer:e.pointerId,button:b};e.preventDefault()}
   }
   return
  }
  const nativeMark=e.target instanceof Element&&e.target.closest<HTMLButtonElement>('.vditor-toolbar button[data-lmd-range-mark],.vditor-toolbar button[data-type="list"],.vditor-toolbar button[data-type="ordered-list"],.vditor-toolbar button[data-type="lmd-fold"]')
  if(nativeMark&&host.current()&&host.pane()?.contains(document.activeElement)&&(nativeMark.hasAttribute('data-lmd-range-mark')||!!capture(host.pane()!))){
   // Retain the editor selection between the real pointer press and click.
   // A busy/disabled press remains inert even if a proof finishes in between.
   if(!e.isPrimary||e.button!==0)return
   e.preventDefault();const pane=host.pane()!
   const s=nativeMark.dataset.lmdRangeMark!=='disabled'?capture(pane):undefined
   nativePress={button:nativeMark,s,owner:s?host.sample():undefined};return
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
  const s=selected
  if(!s||formatting||inUi(document.activeElement)||liveSelection(s))return
  // A different range is a new gesture. An empty asynchronous range gets
  // only one frame to prove the identical endpoints, never a restoration.
  if(capture(s.pane)||toolbar.hidden||paletteState==='hidden')return close()
  if(paletteState==='suspended'&&suspension==='routine'){
   if(!selectionFrame)selectionFrame=requestAnimationFrame(()=>{
    selectionFrame=0
    if(paletteState==='suspended'&&suspension==='routine'&&(!display||!displayMatches(display)))close()
   })
   return
  }
  if(paletteState!=='suspended')suspend('selection')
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
   if(paletteState==='preparing')focusedOnReady=true
   else if(paletteState==='ready'&&!toolbar.hidden)toolbar.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true})
   return
  }
  if(toolbar.hidden){if(dismiss||paletteState==='preparing'&&!['Alt','Shift','Control','Meta','AltGraph'].includes(e.key))close();return}
  if(['Alt','Shift','Control','Meta','AltGraph'].includes(e.key))return
  if(e.key==='Escape'){
   if(inUi(e.target)){e.preventDefault();e.stopPropagation()
    if(!types.hidden){const inside=triggerInside;closeType();hoverBlocked=inside;typeButton?.focus({preventScroll:true})}
    else{const s=selected;close();if(s&&host.current()&&host.pane()===s.pane)restore(s)}
   }else close()
   return
  }
  if(!inUi(e.target)){close();return}
  if(paletteState!=='ready'){e.preventDefault();e.stopPropagation();return}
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
 // No stale closure can execute during preparation or suspension. The
 // guard covers both pointer and keyboard/programmatic activation.
 const guardActivation=(e:MouseEvent)=>{
  const b=e.target instanceof Element?e.target.closest<HTMLButtonElement>('button'):null
  const pressedWhileUnavailable=e.detail>0&&(inertPress?.button===b||
    uiPress?.button===b&&uiPress.generation!==activationGeneration)
  inertPress=undefined;uiPress=undefined
  if(pressedWhileUnavailable||paletteState!=='ready'){e.preventDefault();e.stopImmediatePropagation();return}
  if(!display||!displayMatches(display,false)||!valid(selected)){
   e.preventDefault();e.stopImmediatePropagation();close()
  }
 }
 toolbar.addEventListener('click',guardActivation,true)
 types.addEventListener('click',guardActivation,true)
 for(const el of [toolbar,types])el.addEventListener('mousedown',e=>{if(e.button===0)e.preventDefault()})
 window.addEventListener('resize',scheduleLayout);window.addEventListener('localmd:document-layout',scheduleLayout);window.addEventListener('blur',cancelGesture);window.addEventListener('pagehide',()=>{cache=undefined;cancelGesture()})
 window.addEventListener('scroll',e=>{if(!inUi(e.target))scheduleLayout()},{capture:true,passive:true})
 return {routeMark,routeStructural,close:cancelGesture,suspendRoutine:()=>suspend('routine'),resumeRoutine,invalidate(){cache=undefined;cancelGesture()},setEnabled(value:boolean){if(enabled===value)return;enabled=value;cache=undefined;close()}}
}
