import {richListItemAt} from './edit-context-rich'

// Only handle deletion with a proven list-item boundary. In particular an
// empty-looking item may contain an image, fold, sublist or a second paragraph.
function primary(item:Element){
  const first=item.firstElementChild
  return first?.matches('p')?first:item
}
function isPlainEmpty(item:Element){
  const head=primary(item)
  if(head!==item&&item.children.length!==1)return false
  if([...head.children].some(e=>!e.matches('br,wbr,input[type=checkbox]')))return false
  return !head.textContent?.replaceAll('\u200b','').trim()
}
function labelStart(item:Element,node:Node,offset:number){
  const head=primary(item)
  if(node!==head&&node.parentNode!==head)return false
  const before=item.ownerDocument.createRange()
  before.selectNodeContents(head);before.setEnd(node,offset)
  const prefix=before.cloneContents()
  // Partial-text deletion and user-authored leading spaces must stay native.
  return ![...prefix.children].some(el=>!el.matches('input[type=checkbox],wbr'))&&
    /^\u200b* ?\u200b*$/.test(prefix.textContent??'')
}
function focusStart(item:Element){
  const head=primary(item),checkbox=head.firstElementChild?.matches('input[type=checkbox]')?head.firstElementChild:null
  const text=checkbox?.nextSibling
  const r=item.ownerDocument.createRange();r.selectNodeContents(head);r.collapse(true)
  if(checkbox){
    if(text instanceof Text)r.setStart(text,/^\u200b* ?\u200b*/.exec(text.data)![0].length)
    else r.setStartAfter(checkbox)
    r.collapse(true)
  }
  const s=item.ownerDocument.getSelection();s?.removeAllRanges();s?.addRange(r)
}
export function deleteListBoundary(pane:HTMLElement,range:Range,key:string){
  if(!pane.isContentEditable)return false
  const first=richListItemAt(range.startContainer)
  if(!first||!pane.contains(first)||!first.parentElement?.matches('ul,ol')||first.closest('[data-lmd-fold],details'))return false
  // A native undo bookmark may split an empty text run into two endpoints at
  // the same visual caret. Neither endpoint may leave this one plain, empty LI.
  if(range.collapsed||key==='Backspace'&&first.contains(range.endContainer)&&!range.toString()){
    // Backspacing the marker of a cleared *middle* LI removes the row. Calling
    // Vditor's exitEmptyListItem here instead splits OL in two and restarts it.
    // At either edge retain the established exit-to-paragraph semantics.
    const next=first.nextElementSibling
    if(key!=='Backspace'||!first.previousElementSibling?.matches('li')||!next?.matches('li')||!isPlainEmpty(first))return false
    first.remove();focusStart(next);return true
  }
  // Native contenteditable merges head and tail text for a cross-row Delete,
  // retaining the *deleted* checkbox even when the next task has a different state.
  // Only remove whole consecutive task rows ending at the first glyph of the
  // surviving row. All markup/checkboxes/subtrees of that row stay untouched.
  const last=richListItemAt(range.endContainer)
  if(!last||last===first||first.parentElement!==last.parentElement||!first.matches('li.vditor-task')||!last.matches('li.vditor-task')||
    !labelStart(first,range.startContainer,range.startOffset)||!labelStart(last,range.endContainer,range.endOffset))return false
  let item:Element|null=first
  while(item!==last){
    if(!item?.matches('li.vditor-task')||item.hasAttribute('data-lmd-fold'))return false
    item=item.nextElementSibling
  }
  for(let cur:Element|null=first;cur&&cur!==last;){const next:Element|null=cur.nextElementSibling;cur.remove();cur=next}
  focusStart(last);return true
}
