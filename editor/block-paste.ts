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

// A truly empty editor does not yet own a P. Ctrl+A can also span several
// blocks. Prove that neither boundary leaves user content outside the range
// before replacing the entire pane. A partially selected image/BR/empty
// structure must not count as just an empty string.
export function wholePastePane(pane:HTMLElement):boolean{
  const s=pane.ownerDocument.getSelection()
  if(!s||s.rangeCount!==1||!pane.isContentEditable)return false
  const r=s.getRangeAt(0)
  if(!pane.contains(r.startContainer)||!pane.contains(r.endContainer))return false
  if(!pane.hasChildNodes())return true
  if(r.collapsed)return false
  // Walk only the two boundary chains, not every selected node. An empty P,
  // an image or a hard break outside the selection still counts as content.
  const edge=(n:Node,offset:number,before:boolean)=>{
    if(n instanceof Text){
      if(!/^[\u200b]*$/.test(before?n.data.slice(0,offset):n.data.slice(offset)))return false
    }else if(offset!==(before?0:n.childNodes.length))return false
    for(let current:Node|null=n;current&&current!==pane;current=current.parentNode){
      for(let sib=before?current.previousSibling:current.nextSibling;sib;sib=before?sib.previousSibling:sib.nextSibling){
        // Chrome leaves an empty text sibling after the last selection bookmark.
        if(!(sib instanceof Text)||sib.length!==0)return false
      }
    }
    return true
  }
  return edge(r.startContainer,r.startOffset,true)&&edge(r.endContainer,r.endOffset,false)
}

/** Plan only the already supported paragraph shapes. The existing insert
 * adapter still owns its detached Markdown parse and may decline it without
 * changing data. A declined witness falls through to the existing paste path.
 */
export function planMarkdownParagraphPaste(pane:HTMLElement,content:string,table:string|undefined,hasHTML:boolean,
    insert:(md:string,paragraph:HTMLElement,suffix?:string,inlinePrefix?:string)=>boolean):CommandDecision<ClipboardMutation<boolean>>{
  const paragraph=wholePasteParagraph(pane)??(!hasHTML&&wholePastePane(pane)?pane:undefined)
  const partial=!paragraph&&!table?partialPlainPaste(pane,content):undefined
  const whole=paragraph&&(table||!hasHTML||simpleClipboardLines(content))&&!/[\u0000\u200b]/.test(table||content)
  if(!whole&&!partial)return {kind:'delegateNative'}
  const selection=pane.ownerDocument.getSelection()
  if(!selection||selection.rangeCount!==1)return {kind:'unsupported',owner:'paragraph',reason:'no-live-selection',consume:false}
  const range=selection.getRangeAt(0)
  if(whole&&paragraph)return {kind:'mutation',owner:'paragraph',command:'paragraph.pasteBlock',consume:true,
    plan:clipboardMutation(pane,selection,range,()=>insert((table||content).replace(/\r\n?/g,'\n'),paragraph))}
  if(partial)return {kind:'mutation',owner:'paragraph',command:'paragraph.pastePartial',consume:true,
    plan:clipboardMutation(pane,selection,range,()=>insert(partial.md,partial.paragraph,partial.suffix,
      !hasHTML&&partial.md.length<=65536&&simpleClipboardLines(partial.paragraph.textContent||'')?partial.prefix:undefined))}
  return {kind:'delegateNative'}
}
