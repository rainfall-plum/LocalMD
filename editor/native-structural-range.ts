// Cheap selection witness for Vditor's WYSIWYG property panel. This is not a
// formatting capability: a cross-unit selection can still format or copy.
// No layout, text serialization, subtree cloning, or parser is used here.
const paneSelector='.vditor-wysiwyg > .vditor-reset'
const units='p,li,blockquote,h1,h2,h3,h4,h5,h6,td,th,pre,[data-type="code-block"]'
const structural='ul,ol,li,p,h1,h2,h3,h4,h5,h6,blockquote,table,tr,td,th,pre,details,[data-lmd-fold-body]'
const element=(node:Node)=>node instanceof Element?node:node.parentElement
export const structuralPane=(node:Node)=>element(node)?.closest<HTMLElement>(paneSelector)??null
type Budget={left:number}
// Descend only along a boundary. At the end/start of a Text the selected
// half-open interval starts/ends on the next/previous leaf, not that Text.
function adjacent(node:Node,forward:boolean,pane:HTMLElement,b:Budget):Node|null{
  for(let n:Node|null=node;n&&n!==pane&&b.left-->0;n=n.parentNode){
    const next=forward?n.nextSibling:n.previousSibling
    if(next)return next
  }
  return null
}
function leaf(node:Node|null,forward:boolean,pane:HTMLElement,b:Budget):Node|null{
  while(node&&b.left-->0){
    const child=forward?node.firstChild:node.lastChild
    if(child){node=child;continue}
    if(node instanceof Text?node.length>0:node instanceof HTMLElement&&!node.matches('wbr'))return node
    node=adjacent(node,forward,pane,b)
  }
  return null
}
function boundary(node:Node,offset:number,forward:boolean,pane:HTMLElement,b:Budget):Node|null{
  if(node instanceof Text&&(forward?offset<node.length:offset>0))return node
  const child=node instanceof Element?node.childNodes[forward?offset:offset-1]:null
  return leaf(child??adjacent(node,forward,pane,b),forward,pane,b)
}
function unit(pane:HTMLElement,node:Node){
  const el=element(node)
  if(!el||!pane.contains(el)||el.closest('[data-lmd-fold="closed"] [data-lmd-fold-body],[data-lmd-fold-token],[hidden]'))return null
  const owner=el.closest<HTMLElement>(units)
  return owner&&owner!==pane&&pane.contains(owner)?owner:null
}
export interface NativeRangeProof{
  pane:HTMLElement; unit:HTMLElement; cell:HTMLTableCellElement|null
  start:Node; from:number; end:Node; to:number
}
export function nativeRangeProof(pane:HTMLElement, selection=getSelection()):NativeRangeProof|null{
  if(!selection||selection.rangeCount!==1||!pane.isConnected||!pane.isContentEditable)return null
  const r=selection.getRangeAt(0),start=r.startContainer,end=r.endContainer,from=r.startOffset,to=r.endOffset
  if(!pane.contains(start)||!pane.contains(end))return null
  const b={left:256}
  let first:Node|null=start,last:Node|null=end
  if(r.collapsed){
    if(start instanceof Element){
      // Mirror Vditor's exact range-start element. An empty cell at offset
      // zero is still owned by the cell, not an adjacent cell.
      first=last=start.childNodes[Math.min(from,start.childNodes.length-1)]??start
    }
  }else if(!(start===end&&start instanceof Text)){
    first=boundary(start,from,true,pane,b);last=boundary(end,to,false,pane,b)
  }
  if(!first||!last)return null
  const u=unit(pane,first)
  if(!u||unit(pane,last)!==u)return null
  if(first!==last){
    // An LI may enclose another list between two runs of its OWN text.
    // Endpoints alone cannot prove the intervening selection. Walk only
    // the selected local interval and reject unknown/empty nested blocks.
    let n:Node|null=first
    while(n!==last&&b.left-->0){
      n=adjacent(n,true,u,b)
      if(!n)return null
      while(n!==last&&n.firstChild&&b.left-->0){
        if(n instanceof Element&&n.matches(structural+',input,button,[contenteditable=false],[hidden]'))return null
        n=n.firstChild
      }
      if(!n||unit(pane,n)!==u)return null
      if(n instanceof Element&&n.matches(structural+',input,button,[contenteditable=false],[hidden]'))return null
    }
    if(n!==last)return null
  }
  return {pane,unit:u,cell:u.closest<HTMLTableCellElement>('td,th'),start,from,end,to}
}
export function sameRawRange(proof:NativeRangeProof,r:Range){
  return r.startContainer===proof.start&&r.startOffset===proof.from&&r.endContainer===proof.end&&r.endOffset===proof.to
}
// A property action may capture the hyperlink, not the table used to anchor
// its panel. Compare the real target plus direct content owner. Never accept
// an arbitrary ancestor just because it contains the selection.
export function ownsNativeTarget(proof:NativeRangeProof,target:HTMLElement){
  const {pane,unit:u,start,from,end,to}=proof
  if(!pane.contains(target))return false
  // Table actions derive a column from the raw start or the live focus and
  // may move either the whole table or a single body row. Both raw points
  // must agree with the proven cell, regardless of selection direction.
  if(target.tagName==='TABLE'&&(!proof.cell||!proof.cell.contains(start)||!proof.cell.contains(end)))return false
  if(target instanceof HTMLImageElement){
    if(start===end&&start instanceof Element){
      return (to===from+1&&start.childNodes[from]===target)||
        (to===from&&(start.childNodes[from]===target||start.childNodes[from-1]===target))
    }
    // Chromium may put an ordinary image click at the neighboring text's
    // boundary. Only the immediately adjacent image in the same content
    // owner qualifies; a caret elsewhere in the paragraph is not enough.
    if(start===end&&from===to&&start instanceof Text&&unit(pane,target)===u){
      const b={left:32}
      return (from===0&&leaf(adjacent(start,false,u,b),false,u,b)===target)||
        (from===start.length&&leaf(adjacent(start,true,u,b),true,u,b)===target)
    }
    return false
  }
  if(target.matches('a,[data-type="link-ref"],[data-type="footnotes-ref"]')){
    if(target.contains(start)&&target.contains(end))return true
    // Native link creation surrounds the selected text then focuses the
    // exact newly-inserted A node range in the same parent. Do not require
    // the *raw* containers to live inside A; accept only the one selected
    // node itself, never a range which selects even one extra sibling.
    return target.tagName==='A'&&start===end&&start===target.parentNode&&to===from+1&&start.childNodes[from]===target
  }
  const near=u.closest('li,blockquote,table,h1,h2,h3,h4,h5,h6,[data-type="code-block"],[data-type="math-block"],[data-type="html-block"],[data-type="footnotes-block"],.vditor-toc')
  const owner=near&&pane.contains(near)?near:u.closest('[data-block="0"]')??u
  if(target!==owner)return false
  // Prefer refusing a native mutation whose captured insertion point is
  // OUTSIDE its intended block. End can harmlessly touch the next block.
  return target.contains(start)
}
