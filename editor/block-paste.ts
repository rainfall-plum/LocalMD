// Multiline native insertText emits a series of browser paragraphs. Vditor
// spins them repeatedly and may serialize Markdown delimiters as literal
// paragraphs. Use a single parsed block insertion only at a safe plain
// paragraph boundary; code, quotes, tables, lists and mixed ranges keep their
// existing specialized/native behavior.
export function wholePasteParagraph(pane:HTMLElement):HTMLParagraphElement|undefined {
  const sel=pane.ownerDocument.getSelection()
  if(!pane.isContentEditable||!sel||sel.rangeCount!==1)return
  const r=sel.getRangeAt(0)
  const enclosing=(n:Node)=>(n instanceof Element?n:n.parentElement)?.closest('p')
  const p=enclosing(r.startContainer)
  if(!(p instanceof HTMLParagraphElement)||p!==enclosing(r.endContainer)||p.parentElement!==pane||
     [...p.children].some(el=>!el.matches('wbr,br')))return
  // Range.toString omits BR nodes; don't mistake an authored hard break for
  // a fully selected paragraph. Only empty caret-placeholder BRs are safe.
  if(p.querySelector('br')&&!/^[\u200b\r\n]*$/.test(p.textContent||''))return
  const outside=pane.ownerDocument.createRange()
  outside.selectNodeContents(p);outside.setEnd(r.startContainer,r.startOffset)
  if(!/^[\u200b\r\n]*$/.test(outside.toString()))return
  outside.selectNodeContents(p);outside.setStart(r.endContainer,r.endOffset)
  if(!/^[\u200b\r\n]*$/.test(outside.toString()))return
  return p
}
