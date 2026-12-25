/**
 * At a plain paragraph seam Chromium's forward Delete moves just the first
 * visual line of the next P and leaves the others in a new paragraph. For
 * A | B↵C this produces AB | C. Consume one Markdown LF at this particular
 * seam; leave ordinary paragraph merging, true blank paragraphs, selections,
 * inline formatting, nested blocks, IME and the source textarea to the editor.
 */
export function mergeBeforeSoftLines(pane:HTMLElement, backwards:boolean, beforeEdit:()=>void):boolean {
  const sel=pane.ownerDocument.getSelection()
  if(!pane.isContentEditable||!sel||sel.rangeCount!==1||!sel.isCollapsed)return false
  const anchor=sel.anchorNode
  const p=anchor instanceof Element?anchor:anchor?.parentElement
  if(!anchor||!p||p.tagName!=='P'||p.parentNode!==pane)return false
  // Most Delete/Backspace keystrokes edit inside a text node. Reject those
  // before reading neighboring paragraph contents or measuring a range.
  if(anchor instanceof Text&&sel.anchorOffset!==(backwards?0:anchor.length))return false
  const left=backwards?p.previousElementSibling:p
  const right=backwards?p:p.nextElementSibling
  if(!left?.matches('p[data-block]')||!right?.matches('p[data-block]')||
    [...left.childNodes,...right.childNodes].some(n=>n.nodeType!==Node.TEXT_NODE))return false
  const a=left.textContent||'',b=right.textContent||''
  const line=b.indexOf('\n')
  if(line<=0||line===b.length-1||!a.trim()||!b.slice(0,line).trim()||!b.slice(line+1).trim()||
    a.endsWith('\n')||/[\r\u200b]/.test(a)||/[\r\u200b]/.test(b))return false
  const before=pane.ownerDocument.createRange()
  before.selectNodeContents(p);before.setEnd(anchor,sel.anchorOffset)
  if(before.toString().length!==(backwards?0:a.length))return false
  // Taking an undo snapshot temporarily splits text nodes to mark the caret.
  // Retain the strings, never keep their individual Text nodes across it.
  beforeEdit()
  const merged=pane.ownerDocument.createTextNode(a+'\n'+b)
  left.replaceChildren(merged);right.remove()
  sel.collapse(merged,a.length+(backwards?1:0))
  return true
}

/** HTML is never imported. A second, rich clipboard flavor must not force
 * simple multiline text through Chromium's paragraph-per-line insertion. */
export function simpleClipboardLines(s:string):boolean {
  return /^[\p{L}\p{N}\p{M} \t\r\n,.，。！？!?;；:：]+$/u.test(s) &&
    !/^(?: {4}|\t| *\d+[.)][ \t])/m.test(s)
}

/** Native multiline paste also over-splits a plain paragraph when only part
 * of it is selected. Reconstruct only that P, preserving the text on both
 * sides and returning the trailing text so the caret stays before it. The
 * actual detached Markdown parse must still match every character.
 */
export function partialPlainPaste(pane:HTMLElement,content:string):
  {paragraph:HTMLParagraphElement;md:string;suffix:string}|undefined {
  if(/[\u0000\u200b\ud800-\udfff]/u.test(content))return
  const sel=pane.ownerDocument.getSelection()
  if(!pane.isContentEditable||!sel||sel.rangeCount!==1)return
  const r=sel.getRangeAt(0),parent=(n:Node)=>n instanceof Element?n:n.parentElement
  const p=parent(r.startContainer)
  if(!(p instanceof HTMLParagraphElement)||p!==parent(r.endContainer)||p.parentElement!==pane||
    [...p.childNodes].some(n=>n.nodeType!==Node.TEXT_NODE)||/[\u0000\u200b\ud800-\udfff]/u.test(p.textContent||''))return
  const outside=pane.ownerDocument.createRange()
  outside.selectNodeContents(p);outside.setEnd(r.startContainer,r.startOffset)
  const prefix=outside.toString()
  outside.selectNodeContents(p);outside.setStart(r.endContainer,r.endOffset)
  const suffix=outside.toString(),md=prefix+content.replace(/\r\n?/g,'\n')+suffix
  if(!prefix&&!suffix)return
  return {paragraph:p,md,suffix}
}
