// A generated TOC delimiter may be visually hidden but must keep its
// Markdown source. Chromium skips display:none blocks, whereas Vditor's
// Backspace handler considers the preceding HTML block and can put the caret
// in an invisible source node. Use the actual computed visibility (which is
// only hidden for a verified paired TOC) and cross that seam without editing.
export function crossTocBoundary(pane:HTMLElement,backwards:boolean):boolean{
  const s=pane.ownerDocument.getSelection()
  if(!pane.isContentEditable||!s||s.rangeCount!==1||!s.isCollapsed||!s.anchorNode||!pane.contains(s.anchorNode))return false
  let top=s.anchorNode instanceof Element?s.anchorNode:s.anchorNode.parentElement
  while(top&&top.parentElement!==pane)top=top.parentElement
  if(!top)return false
  const hidden=(el:Element|null)=>!!el?.matches('[data-lmd-toc-marker]')&&getComputedStyle(el).display==='none'
  const adjacent=(el:Element)=>backwards?el.previousElementSibling:el.nextElementSibling
  const fromHidden=hidden(top),edge=fromHidden?top:adjacent(top)
  if(!edge||!hidden(edge))return false
  if(!fromHidden){
    const bounds=pane.ownerDocument.createRange()
    bounds.selectNodeContents(top)
    if(backwards)bounds.setEnd(s.anchorNode,s.anchorOffset)
    else bounds.setStart(s.anchorNode,s.anchorOffset)
    if(bounds.toString())return false
  }
  // Skip only these source sentinels. If the neighboring block cannot safely
  // accept a text caret, leave the current visible caret where it is.
  const target=adjacent(edge)
  if(target?.matches('p,h1,h2,h3,h4,h5,h6,ul,ol')){
    const walker=pane.ownerDocument.createTreeWalker(target,NodeFilter.SHOW_TEXT)
    let n:Node|null,chosen:Text|undefined
    while(n=walker.nextNode()){
      const text=n as Text
      if(!text.data||text.parentElement?.closest('[contenteditable=false]')||!text.parentElement?.getClientRects().length)continue
      chosen=text
      if(!backwards)break
    }
    if(chosen)s.collapse(chosen,backwards?chosen.length:0)
    else s.collapse(target,0)
  }
  return true
}
