// A literal > at the start of a list item's primary text would become a
// blockquote on Vditor's next spin. Continuation paragraphs, inline fields,
// soft-break lines and existing quote bodies belong to their own edit rules.
function labelAt(pane:HTMLElement, node:Node, offset:number) {
  let start:Node=node
  if(node instanceof Text){
    if(offset>4 || !/^[ \t\u00a0\u200b]*$/.test(node.data.slice(0,offset)))return
  }else if(!(node instanceof Element))return
  const label=node instanceof Text?node.parentElement:node,li=label?.closest('li')
  if(!label||!li||!pane.contains(li)||
    (label!==li && !(label.tagName==='P' && label.parentElement===li && !label.previousElementSibling)))return
  if(start instanceof Element){
    if(offset===0)return label
    const after=start.childNodes[offset];if(!after)return
    start=after
  }
  for(let sib=start.previousSibling;sib;sib=sib.previousSibling){
    if(sib instanceof Text && /^[ \t\u00a0\u200b]*$/.test(sib.data))continue
    if(sib instanceof HTMLInputElement && sib.type==='checkbox' && !sib.previousElementSibling)continue
    return
  }
  return label
}
export function protectListQuote(pane:HTMLElement) {
  const s=pane.ownerDocument.getSelection(), n=s?.focusNode, off=s?.focusOffset??0
  if(!s?.isCollapsed || !(n instanceof Text) || off===0 || n.data[off-1]!=='>' || !labelAt(pane,n,off-1))return
  n.insertData(off-1,'\\')
  s.collapse(n,off+1)
}

// Chromium can copy only the visible >, not the hidden backslash preceding
// it. Keep text/plain exactly as the user saw it, and mark the narrow local
// case separately; external Markdown must still be able to request a quote.
const literalMime='application/x-localmd-list-literal-gt'
function partialEscape(range:Range){
  const n=range.startContainer
  return n instanceof Text && n.data.startsWith('>') && range.startOffset===0 &&
    n.parentElement?.matches('span[data-type=backslash]')?n.parentElement:null
}
function atEscape(pane:HTMLElement,span:Element){
  const p=span.parentNode
  return p?labelAt(pane,p,Array.prototype.indexOf.call(p.childNodes,span)):undefined
}
export function markCopiedListQuote(event:ClipboardEvent,pane:HTMLElement) {
  const s=pane.ownerDocument.getSelection()
  if(!event.clipboardData||!s?.rangeCount||s.isCollapsed)return
  const r=s.getRangeAt(0),span=partialEscape(r)
  if(span && atEscape(pane,span)?.contains(r.endContainer))event.clipboardData.setData(literalMime,'1')
}
export function retainCopiedListQuote(content:string,data:DataTransfer,pane:HTMLElement,ir:boolean){
  if(content[0]!=='>'||!data.types.includes(literalMime)||data.getData(literalMime)!=='1'||/[\r\n]/.test(content))return content
  const s=pane.ownerDocument.getSelection()
  if(!s?.rangeCount)return content
  const r=s.getRangeAt(0),span=partialEscape(r)
  // When IR replaces only the visible character in an existing escape node,
  // its original source backslash stays outside the replacement range.
  const label=span?(!ir && atEscape(pane,span)):labelAt(pane,r.startContainer,r.startOffset)
  return label && label.contains(r.endContainer)?'\\'+content:content
}
