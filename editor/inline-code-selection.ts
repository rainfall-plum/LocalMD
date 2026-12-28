// A WYS code span can contain a literal backtick which Lute renders as an
// escape wrapper. A native Range that ends inside that wrapper cannot use
// surroundContents. Only replace a *whole* independently proven plain
// paragraph; never infer visible text from Range.toString (hidden escapes).
const tick=String.fromCharCode(96)
type WholePlan={kind:'whole',paragraph:HTMLParagraphElement,literal:string,marker:string}
export type WysInlineCodePlan=WholePlan|{kind:'native'|'protect'}
function paragraphOf(n:Node):HTMLParagraphElement|null{
  const el=n instanceof Element?n:n.parentElement
  const p=el?.closest('p')
  return p instanceof HTMLParagraphElement?p:null
}
function literalParagraph(p:HTMLParagraphElement):{literal:string;nodes:Text[]}|undefined{
  let text=''
  const nodes:Text[]=[]
  for(const child of p.childNodes){
    if(child instanceof Text){text+=child.data;nodes.push(child);continue}
    // Exact Lute representation, not arbitrary inline/span markup. Removing
    // this wrapper when converting all visible text into a code span discards
    // only the hidden escape syntax; the authored backtick remains literal.
    if(!(child instanceof HTMLSpanElement)||child.dataset.type!=='backslash'||child.childNodes.length!==2)return
    const hidden=child.firstChild,literal=child.lastChild
    if(!(hidden instanceof HTMLSpanElement)||p.ownerDocument.defaultView?.getComputedStyle(hidden).display!=='none'||
       hidden.childNodes.length!==1||!(hidden.firstChild instanceof Text)||hidden.textContent!=='\\'||
       !(literal instanceof Text)||literal.data!==tick)return
    text+=literal.data;nodes.push(literal)
  }
  return /[\r\n\u200b\ufeff]/.test(text)?undefined:{literal:text,nodes}
}
export function planWysInlineCode(pane:HTMLElement,range:Range,_selection:Selection|null):WysInlineCodePlan{
  if(range.collapsed)return {kind:'native'}
  if(!pane.isContentEditable||!pane.contains(range.startContainer)||!pane.contains(range.endContainer))return {kind:'protect'}
  const p=paragraphOf(range.startContainer)
  const end=paragraphOf(range.endContainer)
  // Preserve the existing native path on ordinary selections. Escapes in
  // a different, unselected paragraph do not make a plain text selection
  // unsafe. For crossing elements the caller separately handles InvalidStateError.
  const touchedEscape=Array.from((range.commonAncestorContainer instanceof Element?
    range.commonAncestorContainer:range.commonAncestorContainer.parentElement)?.querySelectorAll('span[data-type="backslash"]')??[])
    .some(el=>range.intersectsNode(el))
  const boundaryEscape=[range.startContainer,range.endContainer].some(n=>
    (n instanceof Element?n:n.parentElement)?.closest('span[data-type="backslash"]'))
  if(!touchedEscape&&!boundaryEscape)return {kind:'native'}
  if(!p||end!==p||p.parentElement!==pane)return {kind:'protect'}
  const proof=literalParagraph(p)
  if(!proof?.literal.includes(tick))return {kind:'protect'}
  // Vditor retains its command Range while the toolbar can own focus. Prove
  // the whole visible paragraph using that exact Range, never hidden marker
  // text or an independently changed live Selection.
  try{
    if(proof.nodes.some(n=>n.length>0&&(range.comparePoint(n,0)!==0||range.comparePoint(n,n.length)!==0)))return {kind:'protect'}
  }catch{return {kind:'protect'}}
  const literal=proof.literal
  let max=0,run=0
  for(const c of literal){if(c===tick){run++;max=Math.max(max,run)}else run=0}
  return {kind:'whole',paragraph:p,literal,marker:tick.repeat(max+1)}
}
