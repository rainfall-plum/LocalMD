import type {EditMode} from './edit-context'
import type {SelectionWitness} from './history-selection'

/**
 * A bounded, ordered source/DOM witness for uncomplicated blockquotes and
 * GFM tables. This is NOT a source-span oracle or a parser for arbitrary
 * Markdown. Every visible root block, quote paragraph, row and cell must
 * match the source in order. Formatting nodes, escapes, hidden markup,
 * nested structures and cross-cell/quote-line selections are unsupported.
 * No Lute parse occurs in capture/restore. The caller shares its one inert
 * target projection with the other selection proof families.
 */
const MAX_LENGTH=256*1024, MAX_BLOCKS=512, MAX_NODES=4096
const unknown=(mode:EditMode):SelectionWitness=>({kind:'unknown',mode})
const boundary=(source:string,at:number)=>Number.isSafeInteger(at)&&at>=0&&at<=source.length&&!(at>0&&at<source.length&&source.charCodeAt(at-1)>=0xd800&&source.charCodeAt(at-1)<=0xdbff&&source.charCodeAt(at)>=0xdc00&&source.charCodeAt(at)<=0xdfff)
type Point={node:Node;offset:number}
type Leaf={el:HTMLElement;text:string}
type Span={leaf:Leaf;domStart:number;start:number;end:number}
type MapResult=readonly Span[]

const attrs=(el:HTMLElement,names:readonly string[])=>Array.from(el.attributes).every(a=>names.includes(a.name))
function rootAttrs(el:HTMLElement,mode:EditMode){
 if(el.getAttribute('data-block')!=='0')return false
 if(el.tagName==='TABLE')return attrs(el,['data-block','data-type'])&&
   (mode==='ir'?el.getAttribute('data-type')==='table':!el.hasAttribute('data-type'))
 if(/^H[1-6]$/.test(el.tagName)){
  if(!attrs(el,['data-block','data-marker','id','class'])||el.hasAttribute('id')&&!/^_[0-9]+$/.test(el.id))return false
  return mode==='ir'?el.getAttribute('class')==='vditor-ir__node':!el.hasAttribute('class')
 }
 return attrs(el,['data-block'])
}

function blockMap(pane:HTMLElement|DocumentFragment,source:string,mode:EditMode,live:boolean):MapResult|undefined{
 if(mode==='sv'||source.length>MAX_LENGTH||pane.childNodes.length>MAX_BLOCKS||
    live&&!(pane instanceof HTMLElement&&pane.isContentEditable))return
 const spans:Span[]=[]
 let at=0,nodes=0,units=0,blocks=0
 const element=(node:Node):node is HTMLElement=>++nodes<=MAX_NODES&&node instanceof HTMLElement&&
   (!live||node.isContentEditable)&&!node.hasAttribute('hidden')&&!node.hasAttribute('contenteditable')
 const take=(literal:string)=>{
  if(!source.startsWith(literal,at))return false
  at+=literal.length;return true
 }
 // Iterate every leaf exactly once. A bare WBR is Vditor's transient
 // caret bookmark, not source data; all other child types are rejected.
 const leaf=(el:HTMLElement,headingMarker?:string):Leaf|undefined=>{
  let text=''
  for(const node of el.childNodes){
   if(++nodes>MAX_NODES)return
   if(node instanceof Text){
    if((units+=node.length)>MAX_LENGTH)return
    text+=node.data
   }else if(headingMarker&&node===el.firstChild&&node instanceof HTMLSpanElement&&mode==='ir'&&
    attrs(node,['class','data-type'])&&node.getAttribute('data-type')==='heading-marker'&&
    node.getAttribute('class')==='vditor-ir__marker vditor-ir__marker--heading'&&
    node.childNodes.length===1&&node.firstChild instanceof Text&&node.firstChild.data===headingMarker){
     // Marker is checked against the next exact source prefix separately.
   }else if(node instanceof HTMLElement&&node.tagName==='WBR'&&!node.attributes.length&&!node.childNodes.length){}
   else return
  }
  if(!text||/[\u200b\r\t]/.test(text)||text.startsWith('\n')||text.endsWith('\n'))return
  return {el,text}
 }
 const plain=(el:HTMLElement)=> {
  const heading=/^H[1-6]$/.test(el.tagName),marker=heading?'#'.repeat(Number(el.tagName[1]))+' ':''
  if(heading&&(el.getAttribute('data-marker')!==marker.trim()||
    mode==='ir'&&!(el.firstChild instanceof HTMLSpanElement)))return false
  const item=leaf(el,marker)
  // Plain root blocks are exact ordering anchors, not selectable by this
  // helper. The independent plain witness owns pure paragraph history.
  return !!item&&take(marker)&&take(item.text)
 }
 const quote=(el:HTMLElement)=>{
  if(!el.childNodes.length)return false
  let index=0
  for(const node of el.childNodes){
   if(!element(node)||node.tagName!=='P'||node.getAttribute('data-block')!=='0'||!attrs(node,['data-block']))return false
   if(index++&&!take('\n>\n'))return false
   const item=leaf(node)
   if(!item)return false
   let offset=0,lineIndex=0
   for(const line of item.text.split('\n')){
    // No leading/trailing spaces, blank marker-only line, hard break or
    // lazy continuation. The LF in the DOM is not the next '> ' prefix.
    if(!line||line.trim()!==line||lineIndex++&&!take('\n')||!take('> '))return false
    const begin=at
    if(!take(line))return false
    spans.push({leaf:item,domStart:offset,start:begin,end:at});offset+=line.length+1
    if(spans.length>MAX_NODES)return false
   }
  }
  return true
 }
 // Exact pipe frame and ASCII padding. Keep the source's actual spaces
 // and delimiter lengths; the GFM serializer is not used to find offsets.
 // Empty/escaped/merged cells and ambiguous column counts are unsupported.
 const tableRow=()=>{
  let end=source.indexOf('\n',at);if(end<0)end=source.length
  const row=source.slice(at,end)
  if(row[0]!=='|'||row.at(-1)!=='|'||/[\\\r\t]/.test(row))return
  const cells:{text:string;start:number}[]=[]
  let pos=1
  for(const raw of row.slice(1,-1).split('|')){
   const left=/^ */.exec(raw)![0].length,right=/ *$/.exec(raw)![0].length
   if(left+right>=raw.length)return
   cells.push({text:raw.slice(left,raw.length-right),start:at+pos+left});pos+=raw.length+1
   if(cells.length>MAX_NODES)return
  }
  at=end;return cells
 }
 const table=(el:HTMLElement)=>{
  const children=Array.from(el.childNodes)
  if(children.length!==2||!element(children[0])||!element(children[1]))return false
  const [head,body]=children as HTMLElement[]
  if(head.tagName!=='THEAD'||body.tagName!=='TBODY'||!attrs(head,[])||!attrs(body,[])||
     head.childNodes.length!==1||!body.childNodes.length)return false
  // An explicit rectangular header and delimiter row witness every body
  // cell. Repeated cell text is not located with nth/global string search.
  const h=head.firstChild!,header=tableRow()
  if(!header?.length||!take('\n'))return false
  const delimiters=tableRow()
  if(!delimiters||delimiters.length!==header.length)return false
  const align=delimiters.map(({text})=>/^:?-{3,}:?$/.test(text)?(
    text.startsWith(':')?text.endsWith(':')?'center':'left':text.endsWith(':')?'right':null
  ):undefined)
  if(align.includes(undefined))return false
  const compareRow=(row:Node,cells:readonly {text:string;start:number}[],tag:'TH'|'TD')=>{
   if(!element(row)||row.tagName!=='TR'||!attrs(row,[])||row.childNodes.length!==header.length||
     cells.length!==header.length)return false
   for(let i=0;i<cells.length;i++){
    const cell=row.childNodes[i],expected=cells[i]
    if(!element(cell)||cell.tagName!==tag||!attrs(cell,['align'])||cell.getAttribute('align')!==align[i])return false
    const item=leaf(cell)
    if(!item||item.text!==expected.text||item.text.includes('\n')||item.text.trim()!==item.text)return false
    spans.push({leaf:item,domStart:0,start:expected.start,end:expected.start+item.text.length})
    if(spans.length>MAX_NODES)return false
   }
   return true
  }
  if(!compareRow(h,header,'TH'))return false
  for(const row of body.childNodes){
   if(!take('\n'))return false
   const cells=tableRow()
   if(!cells||!compareRow(row,cells,'TD'))return false
  }
  return true
 }
 for(const child of pane.childNodes){
  if(!element(child)||!rootAttrs(child,mode))return
  if(blocks++){
   if(!take('\n\n'))return
   // Rich serializers can preserve authored blank LF runs between two
   // nonempty roots. They are not assigned to a selectable span.
   while(source[at]==='\n')at++
  }
  if(child.tagName==='P'||/^H[1-6]$/.test(child.tagName)){if(!plain(child))return}
  else if(child.tagName==='BLOCKQUOTE'){if(!quote(child))return}
  else if(child.tagName==='TABLE'){if(!table(child))return}
  else return
 }
 if(!spans.length||!/^\n*$/.test(source.slice(at)))return
 return spans
}
function offsetWithin(leaf:Leaf,node:Node,offset:number):number|undefined{
 if(!Number.isSafeInteger(offset)||offset<0||node!==leaf.el&&!leaf.el.contains(node))return
 let count=0,index=0
 for(const child of leaf.el.childNodes){
  if(node===leaf.el&&offset===index)return count
  if(child===node)return child instanceof Text&&offset<=child.length?count+offset:undefined
  if(child instanceof Text)count+=child.length
  index++
 }
 return node===leaf.el&&offset===index?count:undefined
}
function domOffset(spans:MapResult,node:Node,offset:number){
 // Select the actual paragraph/cell identity first, never equal text.
 const leaf=spans.find(x=>node===x.leaf.el||x.leaf.el.contains(node))?.leaf
 if(!leaf)return
 const actual=offsetWithin(leaf,node,offset)
 if(actual===undefined)return
 const match=spans.find(x=>x.leaf===leaf&&actual>=x.domStart&&actual<=x.domStart+x.end-x.start)
 if(match)return {span:match,at:match.start+actual-match.domStart}
}
function sourceSpan(spans:MapResult,anchor:number,focus:number){
 return spans.find(x=>anchor>=x.start&&anchor<=x.end&&focus>=x.start&&focus<=x.end)
}
// Cheap negative gate only: start/end must be on a possible structured
// source line. The full exact witness still determines actual ownership.
function possibleLine(source:string,anchor:number,focus:number){
 const first=Math.min(anchor,focus),last=Math.max(anchor,focus),start=source.lastIndexOf('\n',first-1)+1,end=source.indexOf('\n',first)
 return (end<0||last<=end)&&(source[start]==='|'||source.startsWith('> ',start))
}
function sourcePoint(span:Span,at:number):Point|undefined{
 let offset=span.domStart+at-span.start
 for(const node of span.leaf.el.childNodes)if(node instanceof Text){
  if(offset<=node.length)return {node,offset}
  offset-=node.length
 }
}
export function captureBlockSelectionWitness(mode:EditMode,pane:HTMLElement,source:string,requireActive=true):SelectionWitness{
 if(mode==='sv'||!pane.isConnected||requireActive&&pane.ownerDocument.activeElement!==pane)return unknown(mode)
 const s=pane.ownerDocument.getSelection()
 if(!s||s.rangeCount!==1||!s.anchorNode||!s.focusNode||!pane.contains(s.anchorNode)||!pane.contains(s.focusNode))return unknown(mode)
 // Unrelated paragraph selections do not trigger a second whole-root walk.
 const owner=(node:Node)=>(node instanceof Element?node:node.parentElement)?.closest('blockquote,table')
 const block=owner(s.anchorNode)
 if(!block||owner(s.focusNode)!==block||!pane.contains(block))return unknown(mode)
 const spans=blockMap(pane,source,mode,true)
 if(!spans)return unknown(mode)
 const anchor=domOffset(spans,s.anchorNode,s.anchorOffset),focus=domOffset(spans,s.focusNode,s.focusOffset)
 if(!anchor||!focus||anchor.span!==focus.span||!boundary(source,anchor.at)||!boundary(source,focus.at))return unknown(mode)
 return {kind:'source',mode,anchor:anchor.at,focus:focus.at}
}

export function restoreBlockSelectionWitness(mode:EditMode,pane:HTMLElement,source:string,selection:SelectionWitness):boolean{
 if(mode==='sv'||!pane.isConnected||selection.kind!=='source'||!boundary(source,selection.anchor)||!boundary(source,selection.focus)||source.length>MAX_LENGTH||!possibleLine(source,selection.anchor,selection.focus))return false
 const spans=blockMap(pane,source,mode,true)
 if(!spans)return false
 const span=sourceSpan(spans,selection.anchor,selection.focus)
 if(!span)return false
 const a=sourcePoint(span,selection.anchor),f=sourcePoint(span,selection.focus),s=pane.ownerDocument.getSelection()
 if(!a||!f||!s)return false
 pane.focus({preventScroll:true});s.setBaseAndExtent(a.node,a.offset,f.node,f.offset)
 return s.anchorNode===a.node&&s.anchorOffset===a.offset&&s.focusNode===f.node&&s.focusOffset===f.offset
}
export function proveBlockSelectionProjection(mode:EditMode,source:string,selection:SelectionWitness,project?:()=>string):boolean{
 if(mode==='sv'||selection.kind!=='source'||source.length>MAX_LENGTH||!boundary(source,selection.anchor)||!boundary(source,selection.focus)||!possibleLine(source,selection.anchor,selection.focus)||!project)return false
 const markup=project()
 if(typeof markup!=='string'||markup.length>4*MAX_LENGTH)return false
 const template=document.createElement('template');template.innerHTML=markup
 const spans=blockMap(template.content,source,mode,false)
 if(!spans)return false
 const span=sourceSpan(spans,selection.anchor,selection.focus)
 return !!span&&!!sourcePoint(span,selection.anchor)&&!!sourcePoint(span,selection.focus)
}
