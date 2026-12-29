import {styleNewList} from './nested-markers'
import {richListItemAt} from './edit-context-rich'
import {decisionConsumes,type CommandDecision} from './edit-command'
export {decisionConsumes} from './edit-command'
export {splitNestedLabel} from './nested-list-lines'
export {deleteListBoundary} from './list-delete'
export {planContinuationBreak} from './list-continuation'

// A plan references only live nodes observed for this synchronous key/menu
// invocation. It is not a reusable document revision, snapshot or source map.
export type RichListPlan=Readonly<{
  first:Element;last:Element;list:Element;owner:Element;next:Element|null;outdent:boolean
  selection:Selection;anchorNode:Node;anchorOffset:number;focusNode:Node;focusOffset:number
}>

// Reparent whole list items (not their HTML), retaining nested items, checked
// state, inline markup, and direction. Resolve all eligibility/boundaries
// before touching the DOM or Selection. A list under an outer quote is
// eligible; an inner table/quote/fence delegates to its existing owner.
export function planListSelection(range:Range,outdent:boolean):CommandDecision<RichListPlan>{
  const first=richListItemAt(range.startContainer),last=richListItemAt(range.endContainer)
  if(!first||!last)return {kind:'delegateNative'}
  if(first.parentElement!==last.parentElement)return {kind:'unsupported',owner:'list',reason:'different-list-parents',consume:false}
  const list=first.parentElement
  if(!list?.matches('ul,ol'))return {kind:'unsupported',owner:'list',reason:'unknown-list-container',consume:false}
  const parent=list.parentElement,previous=first.previousElementSibling
  if(outdent?(!parent?.matches('li')||!parent.parentElement?.matches('ol,ul')):!previous?.matches('li'))
    return {kind:'noOp',owner:'list',reason:outdent?'no-parent-list':'no-preceding-item',consume:true}
  const selection=window.getSelection()
  if(!selection?.anchorNode||!selection.focusNode)return {kind:'unsupported',owner:'list',reason:'no-live-selection',consume:false}
  const {anchorNode,anchorOffset,focusNode,focusOffset}=selection
  const owner=outdent?parent!:previous!
  return {kind:'mutation',owner:'list',command:outdent?'list.outdent':'list.indent',consume:true,
    plan:{first,last,list,owner,next:last.nextElementSibling,outdent,selection,anchorNode,anchorOffset,focusNode,focusOffset}}
}

// The caller executes once, immediately in the original Vditor owner. Refuse
// a stale plan before the first write; only that owner may render/notify.
export function executeListPlan(plan:RichListPlan):boolean {
  const {first,last,list,owner,next,outdent,selection,anchorNode,anchorOffset,focusNode,focusOffset}=plan
  if(!list.isConnected||first.parentElement!==list||last.parentElement!==list||last.nextElementSibling!==next||
      first!==last&&!(first.compareDocumentPosition(last)&Node.DOCUMENT_POSITION_FOLLOWING)||
      (outdent?(list.parentElement!==owner||!owner.matches('li')||!owner.parentElement?.matches('ol,ul')):first.previousElementSibling!==owner)||
      selection.anchorNode!==anchorNode||selection.anchorOffset!==anchorOffset||
      selection.focusNode!==focusNode||selection.focusOffset!==focusOffset)return false
  function takeSelection(marker?:string|null){
    const fragment=document.createDocumentFragment()
    for(let n:Element|null=first;n;){
      const following:Element|null=n.nextElementSibling
      if(marker)n.setAttribute('data-marker',marker)
      fragment.append(n)
      if(n===last)break
      n=following
    }
    return fragment
  }
  function sublist(destination:Element) {
    const tail=destination.lastElementChild
    if(tail?.tagName===list.tagName && tail.getAttribute('data-marker')===list.getAttribute('data-marker')) return tail
    const child=list.cloneNode(false) as Element
    child.removeAttribute('start');child.removeAttribute('id');child.removeAttribute('data-node-id')
    if(!outdent)styleNewList(child)
    destination.append(child);return child
  }
  if(outdent){
    // Only direct following siblings travel under the last promoted item.
    // Moving each child LI recursively duplicates grandchildren in Markdown.
    if(next){const rest=sublist(last);let n:Element|null=next
      while(n){const following:Element|null=n.nextElementSibling;rest.append(n);n=following}}
    // Lute reads the marker of individual items. An ordered child promoted
    // into a bullet list must acquire that specific bullet, or the next
    // character splits the parent into three independent lists.
    owner.after(takeSelection(owner.getAttribute('data-marker')))
    if(!list.firstElementChild)list.remove()
  }else{
    if(owner.matches('[data-lmd-fold="closed"]'))
      owner.dispatchEvent(new Event('lmd-reveal',{bubbles:true}))
    sublist(owner).append(takeSelection())
  }
  selection.setBaseAndExtent(anchorNode,anchorOffset,focusNode,focusOffset)
  return true
}

// Empty nested-task Enter is already notified by its surrounding native
// branch; use the same plan/executor but keep this *no-render* compatibility
// entry point. The event-owning Tab/menu adapter notifies on mutation only.
export function moveListSelection(range:Range,outdent:boolean):'move'|'boundary'|'other'{
  const decision=planListSelection(range,outdent)
  if(decision.kind==='mutation')return executeListPlan(decision.plan)?'move':'boundary'
  return decisionConsumes(decision)?'boundary':'other'
}

// Chromium native list breaks may disappear on the next input normalization.
// Put a real LF at the caret; only an empty continuation needs a sentinel.
export type SoftListBreakPlan=Readonly<{
  node:Text;label:HTMLElement;offset:number;data:string;insert:string;selection:Selection|null
  anchorNode:Node|null;anchorOffset:number;focusNode:Node|null;focusOffset:number
}>
export function planSoftListBreak(range:Range):CommandDecision<SoftListBreakPlan> {
  // Recording Vditor's first undo position briefly inserts a WBR. Chromium
  // can then expose the same visual caret as [text end, following empty node].
  if(!range.collapsed){
    if(range.startContainer.parentNode!==range.endContainer.parentNode && range.startContainer.parentNode!==range.endContainer)return {kind:'delegateNative'}
    const part=range.cloneContents()
    if(part.textContent || part.childElementCount)return {kind:'delegateNative'}
  }
  let node=range.startContainer, offset=range.startOffset
  if(node instanceof Element && offset>0){
    const previous=node.childNodes[offset-1]
    if(previous?.nodeType===Node.TEXT_NODE){node=previous;offset=previous.textContent!.length}
  }
  if(!(node instanceof Text))return {kind:'delegateNative'}
  const label=node.parentElement
  if(!label || !(label.matches('li') || label.matches('li > p')) || !label.isContentEditable)return {kind:'delegateNative'}
  let suffix=offset<node.length
  if(!suffix)for(let after=node.nextSibling;after;after=after.nextSibling){
    if(after instanceof Element && after.matches('ol,ul'))break
    if((after.textContent||'').length || after instanceof Element){suffix=true;break}
  }
  const selection=getSelection()
  return {kind:'mutation',owner:'list',command:'list.softBreak',consume:true,
    plan:{node,label,offset,data:node.data,insert:suffix?'\n':'\n\u200b',selection,
      anchorNode:selection?.anchorNode??null,anchorOffset:selection?.anchorOffset??0,
      focusNode:selection?.focusNode??null,focusOffset:selection?.focusOffset??0}}
}

// No render/undo here: Vditor's existing fixList owner notifies once.
export function executeSoftListBreak(plan:SoftListBreakPlan):boolean {
  const {node,label,offset,data,insert,selection,anchorNode,anchorOffset,focusNode,focusOffset}=plan
  if(!label.isConnected||node.parentElement!==label||!label.isContentEditable||node.data!==data||
    selection&&(selection.anchorNode!==anchorNode||selection.anchorOffset!==anchorOffset||
      selection.focusNode!==focusNode||selection.focusOffset!==focusOffset))return false
  node.insertData(offset,insert)
  selection?.collapse(node,offset+1)
  return true
}


// Native Home can enter the structural checkbox boundary before the task's
// Markdown separator. The next inserted character then turns a task into an
// ordinary list item. Clamp Home and same-label Shift+Home only; retain
// the native selection direction, and do not narrow cross-item selections.
export function normalizeTaskHome(pane:HTMLElement,extend=false):void {
  const s=pane.ownerDocument.getSelection(), n=s?.focusNode
  if(!s||s.rangeCount!==1||!n||!pane.contains(n)||(!extend&&!s.isCollapsed))return
  const li=(n instanceof Element?n:n.parentElement)?.closest('li')
  // Do not treat an ordinary nested list or block inside a task as its label.
  if(!(li instanceof HTMLElement)||!li.matches('li.vditor-task')||!li.isContentEditable)return
  const first=li.firstElementChild
  const head=first?.matches('p')?first:li
  if(!head.contains(n))return
  const cb=head.firstElementChild
  if(!cb?.matches('input[type=checkbox]'))return
  const text=cb.nextSibling
  if(!(text instanceof Text))return
  // Preserve user-authored spaces: exactly one ASCII space is syntax.
  const match=text.data.match(/^\u200b* \u200b*/u)
  if(!match)return
  const start=match[0].length
  const boundary=pane.ownerDocument.createRange()
  boundary.setStart(text,start);boundary.collapse(true)
  if(boundary.comparePoint(n,s.focusOffset)>=0)return
  if(!extend){s.collapse(text,start);return}
  const anchor=s.anchorNode
  if(!anchor||!head.contains(anchor)||
    (anchor instanceof Element?anchor:anchor.parentElement)?.closest('li')!==li||
    boundary.comparePoint(anchor,s.anchorOffset)<0)return
  s.setBaseAndExtent(anchor,s.anchorOffset,text,start)
}
