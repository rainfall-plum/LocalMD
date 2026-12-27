import type {CommandDecision} from './edit-command'
import {clipboardMutation,type ClipboardMutation} from './clipboard-command'
import {simpleClipboardLines,partialPlainPaste} from './paragraph-break'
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

/** Plan only the already supported paragraph shapes. The existing insert
 * adapter still owns its detached Markdown parse and may decline it without
 * changing data. A declined witness falls through to the existing paste path.
 */
export function planMarkdownParagraphPaste(pane:HTMLElement,content:string,table:string|undefined,hasHTML:boolean,
    insert:(md:string,paragraph:HTMLElement,suffix?:string)=>boolean):CommandDecision<ClipboardMutation<boolean>>{
  const paragraph=wholePasteParagraph(pane)
  const partial=!paragraph&&!table?partialPlainPaste(pane,content):undefined
  const whole=paragraph&&(table||!hasHTML||simpleClipboardLines(content))&&!/[\u0000\u200b]/.test(table||content)
  if(!whole&&!partial)return {kind:'delegateNative'}
  const selection=pane.ownerDocument.getSelection()
  if(!selection||selection.rangeCount!==1)return {kind:'unsupported',owner:'paragraph',reason:'no-live-selection',consume:false}
  const range=selection.getRangeAt(0)
  if(whole&&paragraph)return {kind:'mutation',owner:'paragraph',command:'paragraph.pasteBlock',consume:true,
    plan:clipboardMutation(pane,selection,range,()=>insert((table||content).replace(/\r\n?/g,'\n'),paragraph))}
  if(partial)return {kind:'mutation',owner:'paragraph',command:'paragraph.pastePartial',consume:true,
    plan:clipboardMutation(pane,selection,range,()=>insert(partial.md,partial.paragraph,partial.suffix))}
  return {kind:'delegateNative'}
}
