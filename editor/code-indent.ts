import {newListStyle} from './nested-markers'
import {readSourceEditContext,type SourceListPlan,type SourceEditContext} from './edit-context-source'
import type {CommandDecision} from './edit-command'
import {sourceListProof} from './source-list-indent'
import {validateSourceEdits} from './source-proof'
// The edit spans only the touched line prefixes; never run this on ordinary typing.
// A selection ending at column zero excludes the following line (standard editors).
export function planCodeIndent(text:string,start:number,end:number,outdent:boolean){
  if(!outdent&&start===end)return {from:start,to:end,insert:'\t',start:start+1,end:end+1}
  const from=start===0?0:text.lastIndexOf('\n',start-1)+1
  const terminal=end>start&&text[end-1]==='\n'
  const last=terminal?end-1:end
  let to=text.indexOf('\n',last);if(to<0)to=text.length
  const region=text.slice(from,to),lines=region.split('\n'),parts:string[]=[]
  let pos=from,newStart=start,newEnd=end,changed=false
  for(const line of lines){
    const remove=outdent?(line.startsWith('\t')?1:/^ {1,4}/.exec(line)?.[0].length||0):0
    const added=outdent?0:1
    const offset=(n:number)=>n<pos?0:added-Math.min(remove,n-pos)
    newStart+=offset(start);newEnd+=offset(end)
    parts.push(outdent?line.slice(remove):'\t'+line)
    if(added||remove)changed=true
    pos+=line.length+1
  }
  return changed?{from,to,insert:parts.join('\n'),start:newStart,end:newEnd}:undefined
}
export function decideSourceIndent(value:string,context:SourceEditContext,outdent:boolean):CommandDecision<SourceListPlan>{
  if(context.capability==='readOnly'||context.capability==='blocked'||context.capability==='reading'||context.capability==='loading'||context.capability==='composing')
    return {kind:'rejected',owner:'permissions',reason:context.capability,consume:true}
  if(context.plan===null)return context.reason==='overBudgetUnverified'?{kind:'unsupported',owner:'protection',reason:context.reason,consume:true}:
    {kind:'noOp',owner:'list',reason:context.reason,consume:true}
  if(context.plan)return {kind:'mutation',owner:'list',command:outdent?'list.outdent':'list.indent',plan:context.plan,consume:true}
  const p=planCodeIndent(value,context.selection.start,context.selection.end,outdent)
  return p?{kind:'mutation',owner:'source',command:outdent?'source.outdent':'source.indent',plan:p,consume:true}:
    {kind:'noOp',owner:'source',reason:'no-prefix-change',consume:true}
}
export function indentSourceArea(area:HTMLTextAreaElement,outdent:boolean,render?:(s:string)=>string){
  const {value,selectionStart:start,selectionEnd:end,selectionDirection:direction}=area
  // The existing event owner computes one context/plan and applies at most
  // one source edit. A handled boundary never reaches literal indentation.
  if(area.readOnly||area.disabled)return false
  const context=readSourceEditContext(value,start,end,direction,outdent,render,{owner:'editor',guards:{readOnly:area.readOnly},editable:!area.readOnly&&!area.disabled},newListStyle(area.ownerDocument))
  const decision=decideSourceIndent(value,context,outdent)
  if(decision.kind!=='mutation')return false
  const p=decision.plan
  // A local proof belongs to this live event only. Recheck the source,
  // selection and permissions at the actual write boundary; a proof failure
  // must not become a fallback mutation.
  if(area.readOnly||area.disabled)return false
  const liveValue=area.value
  if(liveValue!==value||area.selectionStart!==start||area.selectionEnd!==end||area.selectionDirection!==direction)return false
  const proven=decision.owner==='list'?sourceListProof(p):undefined
  if(proven){
    const validated=validateSourceEdits(proven.snapshot,[proven.edit])
    if(!validated.ok||proven.snapshot.source!==liveValue)return false
    const {proof:{range},insert}=validated.edits[0]
    area.setRangeText(insert,range.start,range.end,'preserve')
  }else area.setRangeText(p.insert,p.from,p.to,'preserve')
  area.setSelectionRange(p.start,p.end,direction)
  return true
}
type RichCodeTabPlan=Readonly<{
  code:Element;selection:Selection;text:string
  edit:NonNullable<ReturnType<typeof planCodeIndent>>;backwards:boolean
}>

/** Existing code-block Tab owner only. Pure read/plan; execution retains native ranges. */
export function decideRichCodeTab(pre:HTMLElement,r:Range,outdent:boolean):import('./edit-command').CommandDecision<RichCodeTabPlan>{
  const code=pre.firstElementChild,sel=pre.ownerDocument.getSelection()
  if(!pre.parentElement?.matches('[data-type="code-block"]')||code?.tagName!=='CODE'||!sel||!code.contains(r.startContainer)||!code.contains(r.endContainer))return {kind:'delegateNative'}
  // A literal source CODE only contains Text plus transient zero-width WBR;
  // never flatten rendered decorations or edits spanning another block.
  if(code.querySelector(':not(wbr)'))return {kind:'unsupported',owner:'code',reason:'decorated-source',consume:false}
  const offset=(n:Node,i:number)=>{const q=pre.ownerDocument.createRange();q.selectNodeContents(code);q.setEnd(n,i);return q.toString().length}
  const text=code.textContent||'',a=offset(r.startContainer,r.startOffset),b=offset(r.endContainer,r.endOffset)
  const backwards=!sel.isCollapsed&&(sel.anchorNode!==r.startContainer||sel.anchorOffset!==r.startOffset)
  const edit=planCodeIndent(text,a,b,outdent)
  if(!edit)return {kind:'noOp',owner:'code',reason:'no-indentation-to-remove',consume:true}
  return {kind:'mutation',owner:'code',command:outdent?'code.outdent':'code.indent',plan:{code,selection:sel,text,edit,backwards},consume:true}
}

// Consume this plan synchronously in the same Vditor command owner, before
// its existing AfterRender. Do not retain live nodes across render/await.
export function applyRichCodeTab({code,selection,text,edit:p,backwards}:RichCodeTabPlan){
  const node=code.firstChild instanceof Text&&code.childNodes.length===1?code.firstChild:null
  const src=node||code.ownerDocument.createTextNode(text)
  src.replaceData(p.from,p.to-p.from,p.insert)
  if(!node)code.replaceChildren(src)
  selection.setBaseAndExtent(src,backwards?p.end:p.start,src,backwards?p.start:p.end)
}


// WYSIWYG should commit the opening fence on Enter, not on the third
// backtick: otherwise a typed language becomes the first line of code.
export function plainFenceOpener(p:HTMLElement) {
  if(p?.tagName!=='P'||p.childElementCount)return null
  // Undo bookmarks can split the first three backticks across sibling Text
  // nodes. Bound this check, and avoid reading the body of an ordinary P.
  let line=''
  for(let n=p.firstChild;n;n=n.nextSibling){
    if(n.nodeType!==Node.TEXT_NODE)return null
    const t=n as Text
    if(t.length>96-line.length || (!line && t.length && t.substringData(0,1)!=='`'))return null
    line+=t.data
  }
  return /^`{3,32}[a-zA-Z0-9_+#.\-]{0,64}$/.test(line)?line:null
}
// An element-boundary caret in an empty source CODE can visually resolve
// in the preceding language field. Anchor in its first editable text node.
export function focusCodeStart(code:HTMLElement|null) {
  if(!code||code.tagName!=='CODE')return
  const n=code.firstChild??code.appendChild(code.ownerDocument.createTextNode('\n'))
  code.ownerDocument.getSelection()?.collapse(n,0)
}
