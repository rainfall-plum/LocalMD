import type {EditMode} from './edit-context'
import type {SelectionWitness} from './history-selection'

// A deliberately narrow extension of plain source selection proof. No AST
// guess, no preview-to-source text search, no extra Lute parse on input.
// Whole top-level sequence must match original source in order, including
// equal-opening/closing markers, one literal language and every body byte.
const MAX_LENGTH=256*1024,MAX_BLOCKS=512,MAX_NODES=4096
const special=new Set(['abc','chart','echarts','flowchart','graphviz','markmap','math','mermaid','mindmap','plantuml','puml','smiles','wavedrom'])
const markerPattern=/^(?:`{3,32}|~{3,32})$/
const infoPattern=/^[a-zA-Z0-9_+#.\-]{0,64}$/
const boundary=(source:string,at:number)=>Number.isSafeInteger(at)&&at>=0&&at<=source.length&&
 !(at>0&&at<source.length&&source.charCodeAt(at-1)>=0xd800&&source.charCodeAt(at-1)<=0xdbff&&source.charCodeAt(at)>=0xdc00&&source.charCodeAt(at)<=0xdfff)
const unknown=(mode:EditMode):SelectionWitness=>({kind:'unknown',mode})
type RichMode=Exclude<EditMode,'sv'>
type Budget={nodes:number;units:number}
type Fence=Readonly<{block:HTMLElement;pre:HTMLElement;code:HTMLElement;start:number;end:number;text:string}>
type Point=Readonly<{node:Node;offset:number}>
const plainWbr=(n:Node)=>n instanceof HTMLElement&&n.tagName==='WBR'&&!n.attributes.length&&!n.childNodes.length
const protectedNode=(el:HTMLElement)=>!!el.closest('[hidden],[aria-hidden="true"],[contenteditable="false"],[data-lmd-fold],[data-lmd-standalone-image]')
const actualSourceClass=(mode:RichMode)=>mode==='wysiwyg'?'vditor-wysiwyg__pre':'vditor-ir__marker--pre'
const actualPreviewClass=(mode:RichMode)=>mode==='wysiwyg'?'vditor-wysiwyg__preview':'vditor-ir__preview'

/** Bounded direct text only. Marker nodes are syntax, never usable caret
 * coordinates. Neither code color highlights nor rendered previews are text. */
function exactText(el:HTMLElement,budget:Budget,headingMarker?:string){
 let text=''
 for(const node of el.childNodes){
  if(++budget.nodes>MAX_NODES)return
  if(headingMarker&&node===el.firstChild&&node instanceof HTMLSpanElement&&node.getAttribute('data-type')==='heading-marker'&&node.classList.contains('vditor-ir__marker--heading')&&node.textContent===headingMarker)continue
  if(node instanceof Text){if((budget.units+=node.length)>MAX_LENGTH)return;text+=node.data}
  else if(!plainWbr(node))return
 }
 return text
}
function paragraphOrHeading(block:HTMLElement,source:string,at:number,budget:Budget,mode:RichMode):number|undefined{
 const p=block.tagName==='P',h=/^H[1-6]$/.test(block.tagName)
 if(!p&&!h)return
 const marker=h?'#'.repeat(Number(block.tagName[1]))+' ':''
 if(h&&(block.getAttribute('data-marker')!==marker.trim()||block.hasAttribute('data-id')))return
 if(h&&mode==='ir'&&(!block.firstElementChild?.matches('[data-type="heading-marker"].vditor-ir__marker--heading')||block.firstElementChild.textContent!==marker))return
 const text=exactText(block,budget,mode==='ir'?marker:undefined)
 if(text===undefined||!text||/^[\n]|[\n]$|[\u200b\r\u0000]/.test(text)||source.slice(at,at+marker.length+text.length)!==marker+text)return
 return at+marker.length+text.length
}
function fenceAt(block:HTMLElement,source:string,at:number,budget:Budget,mode:RichMode,live:boolean):{fence:Fence;next:number}|undefined{
 if(block.tagName!=='DIV'||block.getAttribute('data-type')!=='code-block')return
 const openerEnd=source.indexOf('\n',at)
 if(openerEnd<0||openerEnd-at>96)return
 const opening=source.slice(at,openerEnd),open=/^(`{3,32}|~{3,32})([a-zA-Z0-9_+#.\-]{0,64})$/.exec(opening)
 if(!open)return
 const [,marker,language]=open
 if(!markerPattern.test(marker)||!infoPattern.test(language)||special.has(language.toLowerCase()))return
 const expectedChildren=mode==='wysiwyg'?2:5
 if(block.childNodes.length!==expectedChildren||block.children.length!==expectedChildren)return
 const pre=block.children[mode==='wysiwyg'?0:2],preview=block.children[mode==='wysiwyg'?1:3]
 if(!(pre instanceof HTMLElement)||pre.tagName!=='PRE'||!pre.classList.contains(actualSourceClass(mode))||
    !(preview instanceof HTMLElement)||preview.tagName!=='PRE'||!preview.classList.contains(actualPreviewClass(mode))||
    pre.nextElementSibling!==preview||pre.childNodes.length!==1)return
 if(mode==='wysiwyg'){
  // WYS collapses tilde/unequal author markers; never interpret that
  // normalized projection as proof of the unseen original syntax.
  if(block.getAttribute('data-marker')!==marker||!block.classList.contains('vditor-wysiwyg__block'))return
 }else{
  const [first,info,,,last]=Array.from(block.children)
  if(!block.classList.contains('vditor-ir__node')||
    !first.matches('span[data-type="code-block-open-marker"]')||first.textContent!==marker||
    !info.matches('span[data-type="code-block-info"].vditor-ir__marker--info')||info.textContent!=='\u200b'+language||
    !last.matches('span[data-type="code-block-close-marker"]')||last.textContent!==marker)return
 }
 const code=pre.firstElementChild
 if(!(code instanceof HTMLElement)||code.tagName!=='CODE'||protectedNode(code)||live&&!code.isContentEditable)return
 const classes=[...code.classList].filter(s=>s.startsWith('language-'))
 if(classes.length!==(language?1:0)||language&&classes[0]!=='language-'+language)return
 // No decorators may be nested in live CODE. The painted preview can be
 // stale immediately after Tab/paste and is deliberately NOT consulted.
 const text=exactText(code,budget)
 if(text===undefined||!text||!text.endsWith('\n')||/[\r\u0000\u200b]/.test(text))return
 const start=openerEnd+1,end=start+text.length
 if(source.slice(start,end)!==text||source.slice(end,end+marker.length)!==marker)return
 const next=end+marker.length
 // End of closer must be LF/EOF (no guessed lost whitespace/longer marker).
 if(next<source.length&&source[next]!=='\n')return
 // A literal line capable of closing the fence earlier disproves this
 // whole-body mapping (e.g. temporarily malformed source while typing).
 for(const line of text.split('\n')){
  const possible=/^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
  if(possible&&possible[1][0]===marker[0]&&possible[1].length>=marker.length)return
 }
 return {fence:{block,pre,code,start,end,text},next}
}
function fenceMap(pane:HTMLElement|DocumentFragment,source:string,mode:RichMode,live=true):readonly Fence[]|undefined{
 if(source.length>MAX_LENGTH||pane.childNodes.length>MAX_BLOCKS||!source||
    live&&(!(pane instanceof HTMLElement)||!pane.isConnected||!pane.isContentEditable||protectedNode(pane)))return
 let at=0,count=0
 const fences:Fence[]=[],budget={nodes:0,units:0}
 for(const child of pane.childNodes){
  if(++budget.nodes>MAX_NODES||!(child instanceof HTMLElement)||protectedNode(child)||live&&!child.isContentEditable||child.getAttribute('data-block')!=='0')return
  if(count++&&source.slice(at,at+2)!=='\n\n')return
  if(count>1)at+=2
  if(child.matches('div[data-type="code-block"]')){
   const proved=fenceAt(child,source,at,budget,mode,live);if(!proved)return
   fences.push(proved.fence);at=proved.next
  }else{const next=paragraphOrHeading(child,source,at,budget,mode);if(next===undefined)return;at=next}
 }
 return fences.length&&/^\n*$/.test(source.slice(at))?fences:undefined
}
function realCode(pane:HTMLElement,mode:RichMode,node:Node):HTMLElement|undefined{
 const el=node instanceof HTMLElement?node:node.parentElement,code=el?.closest<HTMLElement>('code'),pre=code?.parentElement,block=pre?.parentElement
 if(!code||!pre?.classList.contains(actualSourceClass(mode))||pre.firstElementChild!==code||
   !block?.matches('div[data-block="0"][data-type="code-block"]')||block.parentElement!==pane||
   protectedNode(code)||!code.isConnected||!code.isContentEditable||
   code.ownerDocument.defaultView?.getComputedStyle(code).visibility!=='visible'||
   !Array.from(code.getClientRects()).some(r=>r.width>0&&r.height>0))return
 // A closed IR marker may still have a nonzero inline-block rectangle. It is
 // not an active editable source just because a script places a Range there.
 if(mode==='ir'&&!block.classList.contains('vditor-ir__node--expand'))return
 return code
}
function offsetInCode(fence:Fence,node:Node,offset:number):number|undefined{
 if(!Number.isSafeInteger(offset)||offset<0)return
 let count=0,index=0
 for(const child of fence.code.childNodes){
  if(node===fence.code&&offset===index)return fence.start+count
  if(child===node&&child instanceof Text)return offset<=child.length?fence.start+count+offset:undefined
  if(child===node)return
  if(child instanceof Text)count+=child.length
  index++
 }
 return node===fence.code&&offset===index?fence.start+count:undefined
}
function pointInCode(fence:Fence,at:number):Point|undefined{
 // The trailing LF is structural. An endpoint at close-start is on the
 // Markdown delimiter in SV, not a interchangeable editable glyph in PRE.
 if(at<fence.start||at>=fence.end)return
 let left=at-fence.start
 for(const n of fence.code.childNodes)if(n instanceof Text){if(left<=n.length)return {node:n,offset:left};left-=n.length}
}
function endpoints(fences:readonly Fence[],source:string,selection:SelectionWitness){
 if(selection.kind!=='source'||!boundary(source,selection.anchor)||!boundary(source,selection.focus))return
 const fence=fences.find(x=>selection.anchor>=x.start&&selection.anchor<x.end&&selection.focus>=x.start&&selection.focus<x.end)
 if(!fence)return
 const a=pointInCode(fence,selection.anchor),f=pointInCode(fence,selection.focus)
 return a&&f?{fence,a,f}:undefined
}

/** Only called for rich fallback; existing exact SV textarea owner remains
 * separate. Inspect selected source-code endpoints before any document scan. */
export function captureFenceSelectionWitness(mode:EditMode,pane:HTMLElement,source:string,requireActive=true):SelectionWitness{
 const active=pane.ownerDocument.activeElement
 if(mode==='sv'||!pane.isConnected||!pane.isContentEditable||
   requireActive&&active!==pane||!requireActive&&active!==pane&&active!==pane.ownerDocument.body)return unknown(mode)
 const s=pane.ownerDocument.getSelection()
 if(!s||s.rangeCount!==1||!s.anchorNode||!s.focusNode||!pane.contains(s.anchorNode)||!pane.contains(s.focusNode))return unknown(mode)
 const code=realCode(pane,mode,s.anchorNode)
 if(!code||realCode(pane,mode,s.focusNode)!==code)return unknown(mode)
 const fence=fenceMap(pane,source,mode)?.find(x=>x.code===code)
 if(!fence)return unknown(mode)
 const anchor=offsetInCode(fence,s.anchorNode,s.anchorOffset),focus=offsetInCode(fence,s.focusNode,s.focusOffset)
 if(anchor===undefined||focus===undefined||anchor>=fence.end||focus>=fence.end||!boundary(source,anchor)||!boundary(source,focus))return unknown(mode)
 return {kind:'source',mode,anchor,focus}
}

/** Projection-only preparation. The caller explicitly projects the exact
 * target revision once. An inert template never activates a preview. */
export function proveFenceSelectionProjection(mode:EditMode,source:string,selection:SelectionWitness,project?:()=>string):boolean{
 if(mode==='sv'||selection.kind!=='source'||source.length>MAX_LENGTH||!project||!boundary(source,selection.anchor)||!boundary(source,selection.focus))return false
 try{
  const markup=project();if(typeof markup!=='string'||markup.length>4*MAX_LENGTH)return false
  const template=document.createElement('template');template.innerHTML=markup
  const map=fenceMap(template.content,source,mode,false)
  return !!map&&!!endpoints(map,source,selection)
 }catch{return false}
}

/** Explicit history restoration only. First prove exact current source and
 * actual source PRE. Activate ONLY its native view state (same CSS/marker
 * presentation as Vditor's showCode/expandMarker); never place a Range in
 * its hidden source or rendered preview. Roll back presentation on failure. */
export function restoreFenceSelectionWitness(mode:EditMode,pane:HTMLElement,source:string,selection:SelectionWitness):boolean{
 if(mode==='sv'||selection.kind!=='source'||!pane.isConnected||!pane.isContentEditable)return false
 const map=fenceMap(pane,source,mode),result=map&&endpoints(map,source,selection),s=pane.ownerDocument.getSelection()
 if(!result||!s)return false
 const {fence,a,f}=result
 if(!fence.block.getClientRects().length||protectedNode(fence.code))return false
 const display=fence.pre.style.display,oldStyle=fence.pre.getAttribute('style'),priorIR:Array<{el:HTMLElement;classes:string|null}>=[]
 const oldSelection=s.anchorNode&&s.focusNode?{a:s.anchorNode,ao:s.anchorOffset,f:s.focusNode,fo:s.focusOffset}:undefined
 const rollback=()=>{
  if(mode==='wysiwyg'){if(oldStyle===null)fence.pre.removeAttribute('style');else fence.pre.setAttribute('style',oldStyle)}
  else for(const {el,classes} of priorIR){if(classes===null)el.removeAttribute('class');else el.setAttribute('class',classes)}
  if(oldSelection?.a.isConnected&&oldSelection.f.isConnected&&pane.contains(oldSelection.a)&&pane.contains(oldSelection.f))
   try{s.setBaseAndExtent(oldSelection.a,oldSelection.ao,oldSelection.f,oldSelection.fo)}catch{/* stale range cannot be restored */}
 }
 if(mode==='wysiwyg'){
  if(!fence.code.getClientRects().length){if(display!=='none')return false;fence.pre.style.display='block'}
 }else{
  for(const el of pane.children)if(el instanceof HTMLElement&&(el===fence.block||el.classList.contains('vditor-ir__node--expand'))){
   priorIR.push({el,classes:el.getAttribute('class')})
   el.classList.toggle('vditor-ir__node--expand',el===fence.block)
   if(el===fence.block)el.classList.remove('vditor-ir__node--hidden')
  }
 }
 try{
  // View activation can fail under a hidden/locked ancestor; do not focus
  // or change selection until the exact source code is genuinely available.
  if(!realCode(pane,mode,a.node)||realCode(pane,mode,f.node)!==fence.code){rollback();return false}
  pane.focus({preventScroll:true})
  if(pane.ownerDocument.activeElement!==pane||!a.node.isConnected||!f.node.isConnected||
     fence.code.textContent!==fence.text||realCode(pane,mode,a.node)!==fence.code||realCode(pane,mode,f.node)!==fence.code){rollback();return false}
  s.setBaseAndExtent(a.node,a.offset,f.node,f.offset)
  const ok=s.anchorNode===a.node&&s.anchorOffset===a.offset&&s.focusNode===f.node&&s.focusOffset===f.offset&&
    s.toString()===source.slice(Math.min(selection.anchor,selection.focus),Math.max(selection.anchor,selection.focus))
  if(!ok)rollback()
  return ok
 }catch{rollback();return false}
}
