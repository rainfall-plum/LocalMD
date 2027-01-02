import type {EditMode} from './edit-context'
import {simpleGapHistorySource} from './block-gap-proof'
import {structuredSelectionMap,structuredPointOffset,structuredSourcePoint,structuredSelectionAllowed,structuredListSelectionAllowed} from './history-selection-structured'
import {captureFenceSelectionWitness,proveFenceSelectionProjection,restoreFenceSelectionWitness} from './history-selection-fence'
import {captureBlockSelectionWitness,proveBlockSelectionProjection,restoreBlockSelectionWitness} from './history-selection-blocks'

/** UTF-16 source coordinates, not cached live DOM nodes. */
export type SelectionWitness=Readonly<{kind:'source';mode:EditMode;anchor:number;focus:number}|{kind:'unknown';mode:EditMode}>
const unknown=(mode:EditMode):SelectionWitness=>({kind:'unknown',mode})
const MAX_LENGTH=256*1024, MAX_BLOCKS=512, MAX_NODES=4096
const boundary=(source:string,at:number)=>Number.isSafeInteger(at)&&at>=0&&at<=source.length&&!(at>0&&at<source.length&&source.charCodeAt(at-1)>=0xd800&&source.charCodeAt(at-1)<=0xdbff&&source.charCodeAt(at)>=0xdc00&&source.charCodeAt(at)<=0xdfff)
type PlainBlock={el:HTMLElement;start:number;text:string;paragraph:boolean}
type Point={node:Node;offset:number}

// A bounded, ordered projection proof. Entire current plain document must
// agree with the source, not a guessed nth text match. A duplicate paragraph
// can be identified by this structural correspondence. Never normalize
// Markdown delimiters, a painted/hidden node, inline syntax, or source spaces.
function plainBlocks(pane:HTMLElement|DocumentFragment,source:string,live=true,allowGapHistory=false):PlainBlock[]|undefined{
 if(source.length>MAX_LENGTH || pane.children.length>MAX_BLOCKS || live&&!(pane instanceof HTMLElement&&pane.isContentEditable))return
 const result:PlainBlock[]=[];let at=0,nodes=0,units=0,unusualGap=false
 for(const child of pane.childNodes){
  if(++nodes>MAX_NODES||!(child instanceof HTMLElement)||live&&!child.isContentEditable||child.getAttribute('data-block')!=='0')return
  const paragraph=child instanceof HTMLParagraphElement,heading=/^H[1-6]$/.test(child.tagName)
  if(!paragraph&&!heading)return
  // Vditor adds this exact trailing view-only caret row when the user
  // clicks under an existing document. It has no source coordinate. Ignore
  // only this live singleton after all preceding blocks match literally;
  // an authored ZWSP/blank block with additional source is not this witness.
  if(live&&paragraph&&child===pane.lastChild&&result.length>0&&child.attributes.length===1&&
      child.childNodes.length===1&&child.firstChild instanceof Text&&child.firstChild.data==='\u200b'&&
      /^\n*$/.test(source.slice(at)))break
  const marker=heading?'#'.repeat(Number(child.tagName[1]))+' ':''
  if(heading&&(child.getAttribute('data-marker')!==marker.trim()||child.hasAttribute('data-id')))return
  if(child.querySelector('[contenteditable=false],[hidden],[data-lmd-fold],[data-lmd-standalone-image],img,code,em,strong,a'))return
  let text=''
  for(const node of child.childNodes){
   if(++nodes>MAX_NODES)return
   if(heading&&node===child.firstChild&&node instanceof HTMLSpanElement&&node.getAttribute('data-type')==='heading-marker'&&node.classList.contains('vditor-ir__marker--heading')&&node.textContent===marker){/* exact syntax anchor, not selectable content */}
   else if(node instanceof Text){if((units+=node.length)>MAX_LENGTH)return;text+=node.data}
   else if(node instanceof HTMLBRElement&&child.childNodes.length===1){/* native empty paragraph */}
   else if(node instanceof HTMLElement&&node.tagName==='WBR'&&!node.attributes.length){/* native caret bookmark */}
   else return
  }
  if(/[\u200b\r]/.test(text)||text.startsWith('\n')||text.endsWith('\n'))return
  if(result.length){
   // An empty line *between* complete nonempty root blocks has no
   // selectable character. Keep the full source offset (never count it in
   // an adjacent paragraph). A single LF between two P nodes is a soft
   // break and must never prove two independent paragraphs.
   if(!allowGapHistory){
    if(source.slice(at,at+2)!=='\n\n')return
    at+=2
   }else if(source[at]==='\n'&&source[at+1]==='\n'&&source[at+2]!=='\n')at+=2
   else{
    if(source.length>16*1024)return
    const gap=at;while(source.charCodeAt(at)===10)at++
    if(at-gap<(paragraph&&result[result.length-1].paragraph?2:1))return
    unusualGap=true
   }
  }
  if(source.slice(at,at+marker.length+text.length)!==marker+text)return
  result.push({el:child,start:at+marker.length,text,paragraph});at+=marker.length+text.length
 }
 if(!result.length||unusualGap&&!simpleGapHistorySource(source,result.length))return
 // Empty rows cannot be unambiguously reconstructed from arbitrary blank
 // LF runs. Allow only the single empty document (with its exact source).
 if(result.some(x=>!x.text)&&(result.length!==1||source!==''))return
 if(!/^\n*$/.test(source.slice(at)))return
 return result
}
function pointOffset(blocks:readonly PlainBlock[],node:Node,offset:number):number|undefined{
 if(!Number.isSafeInteger(offset)||offset<0)return
 for(const b of blocks){
  if(!b.paragraph||node!==b.el&&!b.el.contains(node))continue
  let count=0,index=0
  for(const part of b.el.childNodes){
   if(node===b.el&&offset===index)return b.start+count
   if(part===node&&part instanceof Text)return offset<=part.length?b.start+count+offset:undefined
   if(part===node)return // BR/WBR internal boundary isn't a text coordinate
   if(part instanceof Text)count+=part.length
   index++
  }
  return node===b.el&&offset===index?b.start+count:undefined
 }
}
function sourcePoint(blocks:readonly PlainBlock[],at:number):Point|undefined{
 for(const b of blocks){
  if(!b.paragraph||at<b.start||at>b.start+b.text.length)continue
  let left=at-b.start
  for(const n of b.el.childNodes){if(n instanceof Text){if(left<=n.length)return {node:n,offset:left};left-=n.length}}
  if(left===0&&b.text.length===0)return {node:b.el,offset:0}
 }
}
/** Only read a selection owned by the active editor. Event owner checks also
 * live at the call site; a native toolbar field can leave a stale Range. */
export function captureSelectionWitness(mode:EditMode,pane:HTMLElement,source:string,requireActive=true,allowGapHistory=false):SelectionWitness{
 // A larger source can never pass the existing cross-mount target proof,
 // including SV. Decline before touching DOM/Selection or recording a
 // useless full-source shadow delta; the native history owner is unchanged.
 if(source.length>MAX_LENGTH)return unknown(mode)
 if(!pane.isConnected||requireActive&&pane.ownerDocument.activeElement!==pane)return unknown(mode)
 if(mode==='sv'){
  if(!(pane instanceof HTMLTextAreaElement)||pane.value!==source||pane.readOnly||pane.disabled)return unknown(mode)
  const {selectionStart:start,selectionEnd:end,selectionDirection:dir}=pane
  if(!boundary(source,start)||!boundary(source,end))return unknown(mode)
  // 'none' is valid for collapsed; noncollapsed direction not encoded by
  // the platform is not guessed, including programmatic selections.
  if(start!==end&&dir==='none')return unknown(mode)
  return {kind:'source',mode,anchor:dir==='backward'?end:start,focus:dir==='backward'?start:end}
 }
 const s=pane.ownerDocument.getSelection()
 if(!s||s.rangeCount!==1||!s.anchorNode||!s.focusNode||!pane.contains(s.anchorNode)||!pane.contains(s.focusNode))return unknown(mode)
 // Lute's true empty document mounts as a zero-node rich PRE. There is
 // exactly one coordinate, unlike a visually blank paragraph/LF seam.
 if(source===''&&pane.childNodes.length===0&&pane.isContentEditable){
  return s.anchorNode===pane&&s.focusNode===pane&&s.anchorOffset===0&&s.focusOffset===0?{kind:'source',mode,anchor:0,focus:0}:unknown(mode)
 }
 const blocks=plainBlocks(pane,source,true,allowGapHistory)
 if(!blocks){
  // Each owner must prove its entire ordered source projection; an
  // unsupported mixed document is still a barrier, not a guessed map.
  if(pane.querySelector(':scope > ul,:scope > ol')){
   const known=captureStructuredSelection(mode,pane,source,s,false)
   if(known.kind==='source')return known
  }
  const fence=captureFenceSelectionWitness(mode,pane,source,requireActive)
  return fence.kind==='source'?fence:captureBlockSelectionWitness(mode,pane,source,requireActive)
 }
 const anchor=pointOffset(blocks,s.anchorNode,s.anchorOffset),focus=pointOffset(blocks,s.focusNode,s.focusOffset)
 if(anchor===undefined||focus===undefined||!boundary(source,anchor)||!boundary(source,focus))return unknown(mode)
 if(blocks.some(b=>!b.paragraph&&b.start>=Math.min(anchor,focus)&&b.start<=Math.max(anchor,focus)))return unknown(mode)
 return {kind:'source',mode,anchor,focus}
}
function captureStructuredSelection(mode:Exclude<EditMode,'sv'>,pane:HTMLElement,source:string,s:Selection,listOnly:boolean):SelectionWitness{
 if(!s.anchorNode||!s.focusNode)return unknown(mode)
 const map=structuredSelectionMap(pane,source,mode)
 if(!map)return unknown(mode)
 const anchor=structuredPointOffset(map,s.anchorNode,s.anchorOffset),focus=structuredPointOffset(map,s.focusNode,s.focusOffset)
 if(anchor===undefined||focus===undefined||!(listOnly?structuredListSelectionAllowed(map,anchor,focus):structuredSelectionAllowed(map,anchor,focus)))return unknown(mode)
 return {kind:'source',mode,anchor,focus}
}
export function captureListSelectionWitness(mode:EditMode,pane:HTMLElement,source:string):SelectionWitness{
 if(source.length>MAX_LENGTH)return unknown(mode)
 if(mode==='sv'||!pane.isConnected||!pane.isContentEditable||pane.ownerDocument.activeElement!==pane)return unknown(mode)
 const s=pane.ownerDocument.getSelection()
 if(!s||s.rangeCount!==1||!s.anchorNode||!s.focusNode||!pane.contains(s.anchorNode)||!pane.contains(s.focusNode))return unknown(mode)
 return captureStructuredSelection(mode,pane,source,s,true)
}
function restoreStructuredSelection(mode:Exclude<EditMode,'sv'>,pane:HTMLElement,source:string,selection:SelectionWitness,listOnly:boolean):boolean{
 if(selection.kind!=='source')return false
 const map=structuredSelectionMap(pane,source,mode),s=pane.ownerDocument.getSelection()
 if(!map||!s||!(listOnly?structuredListSelectionAllowed(map,selection.anchor,selection.focus):structuredSelectionAllowed(map,selection.anchor,selection.focus)))return false
 const a=structuredSourcePoint(map,selection.anchor),f=structuredSourcePoint(map,selection.focus)
 if(!a||!f)return false
 pane.focus({preventScroll:true})
 if(pane.ownerDocument.activeElement!==pane||structuredPointOffset(map,a.node,a.offset)!==selection.anchor||structuredPointOffset(map,f.node,f.offset)!==selection.focus)return false
 s.setBaseAndExtent(a.node,a.offset,f.node,f.offset)
 return s.anchorNode===a.node&&s.anchorOffset===a.offset&&s.focusNode===f.node&&s.focusOffset===f.offset
}
export function restoreListSelectionWitness(mode:EditMode,pane:HTMLElement,source:string,selection:SelectionWitness):boolean{
 return source.length<=MAX_LENGTH&&mode!=='sv'&&restoreStructuredSelection(mode,pane,source,selection,true)
}
/** Prove every source endpoint maps uniquely in the target before moving
 * focus or changing selection. Caller has already proven current domain. */
export function restoreSelectionWitness(mode:EditMode,pane:HTMLElement,source:string,selection:SelectionWitness,allowGapHistory=false):boolean{
 if(source.length>MAX_LENGTH)return false
 if(!pane.isConnected||selection.kind!=='source'||!boundary(source,selection.anchor)||!boundary(source,selection.focus))return false
 const {anchor,focus}=selection
 if(mode==='sv'){
  if(!(pane instanceof HTMLTextAreaElement)||pane.readOnly||pane.disabled||pane.value!==source)return false
  pane.focus({preventScroll:true});pane.setSelectionRange(Math.min(anchor,focus),Math.max(anchor,focus),anchor>focus?'backward':anchor<focus?'forward':'none')
  return pane.selectionStart===Math.min(anchor,focus)&&pane.selectionEnd===Math.max(anchor,focus)&&(anchor===focus||pane.selectionDirection===(anchor>focus?'backward':'forward'))
 }
 if(source===''&&anchor===0&&focus===0&&pane.childNodes.length===0&&pane.isContentEditable){
  const s=pane.ownerDocument.getSelection();if(!s)return false
  pane.focus({preventScroll:true});s.collapse(pane,0)
  return s.anchorNode===pane&&s.focusNode===pane&&s.anchorOffset===0&&s.focusOffset===0
 }
 const blocks=plainBlocks(pane,source,true,allowGapHistory)
 if(!blocks)return pane.querySelector(':scope > ul,:scope > ol')&&restoreStructuredSelection(mode,pane,source,selection,false)||
   restoreFenceSelectionWitness(mode,pane,source,selection)||restoreBlockSelectionWitness(mode,pane,source,selection)
 if(blocks.some(b=>!b.paragraph&&b.start>=Math.min(anchor,focus)&&b.start<=Math.max(anchor,focus)))return false
 const a=sourcePoint(blocks,anchor),f=sourcePoint(blocks,focus),s=pane.ownerDocument.getSelection()
 if(!a||!f||!s)return false
 pane.focus({preventScroll:true});s.setBaseAndExtent(a.node,a.offset,f.node,f.offset)
 return s.anchorNode===a.node&&s.anchorOffset===a.offset&&s.focusNode===f.node&&s.focusOffset===f.offset
}
// The whole-paragraph drag uses the same ordered source projection as the
// history owner, but never a structured/alias fallback. For the inert target,
// prove only; for the actual live target, restore the exact direction.
export function verifyPlainParagraphSelection(pane:HTMLElement,source:string,selection:SelectionWitness,apply:boolean):boolean{
 if(selection.kind!=='source'||selection.mode==='sv'||selection.anchor===selection.focus||
    !boundary(source,selection.anchor)||!boundary(source,selection.focus)||apply&&!pane.isConnected)return false
 const blocks=plainBlocks(pane,source,apply,false)
 if(!blocks||blocks.some(b=>!b.paragraph))return false
 const a=sourcePoint(blocks,selection.anchor),f=sourcePoint(blocks,selection.focus)
 if(!a||!f)return false
 if(!apply)return true
 const s=pane.ownerDocument.getSelection();if(!s)return false
 pane.focus({preventScroll:true});s.setBaseAndExtent(a.node,a.offset,f.node,f.offset)
 return s.anchorNode===a.node&&s.anchorOffset===a.offset&&s.focusNode===f.node&&s.focusOffset===f.offset
}

// Off-DOM target proof, once per cross-mount command, never on every input.
// The inert template does not load resources or install live event handlers.
export function proveSelectionProjection(mode:EditMode,source:string,selection:SelectionWitness,project?:()=>string,allowGapHistory=false):boolean{
 if(selection.kind!=='source'||source.length>MAX_LENGTH||!boundary(source,selection.anchor)||!boundary(source,selection.focus))return false
 if(mode==='sv')return true
 if(!project)return false
 const markup=project();if(typeof markup!=='string'||markup.length>4*MAX_LENGTH)return false
 const template=document.createElement('template');template.innerHTML=markup
 if(source===''&&selection.anchor===0&&selection.focus===0&&template.content.childNodes.length===0)return true
 const blocks=plainBlocks(template.content,source,false,allowGapHistory)
 if(blocks)return !blocks.some(b=>!b.paragraph&&b.start>=Math.min(selection.anchor,selection.focus)&&b.start<=Math.max(selection.anchor,selection.focus))&&!!sourcePoint(blocks,selection.anchor)&&!!sourcePoint(blocks,selection.focus)
 const map=structuredSelectionMap(template.content,source,mode,false)
 if(map&&structuredSelectionAllowed(map,selection.anchor,selection.focus)&&structuredSourcePoint(map,selection.anchor)&&structuredSourcePoint(map,selection.focus))return true
 // One exact detached Lute projection per replay; each distinct owner
 // independently validates the same inert markup. Never rerender to hunt
 // for a matching selection.
 const sameProjection=()=>markup
 return proveFenceSelectionProjection(mode,source,selection,sameProjection)||proveBlockSelectionProjection(mode,source,selection,sameProjection)
}
