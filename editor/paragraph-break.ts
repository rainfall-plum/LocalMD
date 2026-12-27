import type {CommandDecision} from './edit-command'
/**
 * Chromium's native paragraph join moves only the first visual line of the
 * next P and puts the rest in a new paragraph. At A | B↵C consume one Markdown
 * LF instead. A local serialization witness is important: Home often inserts
 * Vditor's transient ZWSP, and a paragraph may contain rich inline nodes.
 * This is NOT a general paragraph join or global whitespace normalization.
 */
export type ParagraphJoinPlan=Readonly<{
  pane:HTMLElement;left:Element;right:Element;merged:Element;seam:Text
  selection:Selection;anchor:Node;anchorOffset:number;backwards:boolean
}>
const delegate=():CommandDecision<never>=>({kind:'delegateNative'})
const joined=new WeakSet<object>()
export function planMergeBeforeSoftLines(pane:HTMLElement, backwards:boolean,
    serialize:(html:string)=>string):CommandDecision<ParagraphJoinPlan> {
  const sel=pane.ownerDocument.getSelection()
  if(!pane.isContentEditable||!sel||sel.rangeCount!==1||!sel.isCollapsed)return delegate()
  const anchor=sel.anchorNode
  const p=(anchor instanceof Element?anchor:anchor?.parentElement)?.closest('p[data-block]')
  if(!anchor||!p||p.parentNode!==pane)return delegate()
  // Most keystrokes are inside a text node. Reject them before reading or
  // serializing surrounding blocks. A lone Vditor caret sentinel is invisible.
  const empty=(s:string)=>/^[\u200b]*$/.test(s)
  if(anchor instanceof Text&&!empty(backwards?anchor.data.slice(0,sel.anchorOffset):anchor.data.slice(sel.anchorOffset)))return delegate()
  const left=backwards?p.previousElementSibling:p
  const right=backwards?p:p.nextElementSibling
  if(!left?.matches('p[data-block]')||!right?.matches('p[data-block]'))return delegate()
  // Images, hard line-breaks, special rendered blocks and non-editable
  // widgets have their own boundary behavior; do not flatten them.
  const special='br,img,svg,video,audio,iframe,input,textarea,pre,table,blockquote,ul,ol,div,[contenteditable=false]'
  if(left.querySelector(special)||right.querySelector(special))return delegate()
  const a=left.textContent||'',b=right.textContent||''
  const line=b.indexOf('\n')
  if(line<=0||line===b.length-1||!a.replaceAll('\u200b','').trim()||
    !b.slice(0,line).replaceAll('\u200b','').trim()||
    !b.slice(line+1).replaceAll('\u200b','').trim()||a.endsWith('\n')||/[\r]/.test(a+b))return delegate()
  const before=pane.ownerDocument.createRange()
  before.selectNodeContents(p)
  if(backwards)before.setEnd(anchor,sel.anchorOffset)
  else before.setStart(anchor,sel.anchorOffset)
  if(!empty(before.toString()))return delegate()
  // Work on detached nodes first; the ordinary serializer must prove that the
  // exact two-paragraph Markdown source differs by only one LF. This also
  // validates temporary ZWSPs and rich inline markup without deleting them
  // globally, interpreting user text, or reparsing the entire document.
  const trimmed=(html:string)=>serialize(html).replace(/\n+$/,'')
  const merged=left.cloneNode(true) as Element
  const rhs=right.cloneNode(true) as Element
  const seam=pane.ownerDocument.createTextNode('\n')
  merged.append(seam,...Array.from(rhs.childNodes))
  try{
    const originalLeft=trimmed(left.outerHTML),original=trimmed(left.outerHTML+right.outerHTML)
    if(!originalLeft||!original.startsWith(originalLeft+'\n\n')||!original.slice(originalLeft.length+2).includes('\n'))
      return {kind:'unsupported',owner:'paragraph',reason:'source-seam-unproven',consume:false}
    if(trimmed(merged.outerHTML)!==original.slice(0,originalLeft.length)+original.slice(originalLeft.length+1))
      return {kind:'unsupported',owner:'paragraph',reason:'source-seam-unproven',consume:false}
  }catch{return {kind:'unsupported',owner:'paragraph',reason:'source-seam-serializer',consume:false}}
  return {kind:'mutation',owner:'paragraph',command:backwards?'paragraph.joinBackwards':'paragraph.joinForwards',consume:true,
    plan:{pane,left,right,merged,seam,selection:sel,anchor,anchorOffset:sel.anchorOffset,backwards}}
}

// Mutation is local to the two witnessed blocks. Do not re-read or reuse the
// live Text nodes after the undo snapshot temporarily splits them.
export function executeParagraphJoin(plan:ParagraphJoinPlan,beforeEdit:()=>void):boolean{
  const {pane,left,right,merged,seam,selection,anchor,anchorOffset,backwards}=plan
  if(joined.has(plan)||!pane.isConnected||!pane.isContentEditable||
      left.parentElement!==pane||right.parentElement!==pane||left.nextElementSibling!==right||
      pane.ownerDocument.getSelection()!==selection||selection.rangeCount!==1||!selection.isCollapsed||
      selection.anchorNode!==anchor||selection.anchorOffset!==anchorOffset)return false
  joined.add(plan)
  beforeEdit()
  // The existing history adapter may alter the caret inside these blocks;
  // only the already-proven detached children are used for the mutation.
  if(left.parentElement!==pane||right.parentElement!==pane||left.nextElementSibling!==right)return false
  left.replaceChildren(...Array.from(merged.childNodes));right.remove()
  selection.collapse(seam,backwards?1:0)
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
  {paragraph:HTMLParagraphElement;md:string;prefix:string;suffix:string}|undefined {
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
  return {paragraph:p,md,prefix,suffix}
}
