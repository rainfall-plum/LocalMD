// Reparent whole list items (not their HTML), retaining nested items, checked
// state, inline markup, and the direction of native text selections.
export function moveListSelection(range: Range, outdent: boolean): 'move'|'boundary'|'other' {
  const element = (node:Node) => node.nodeType===Node.ELEMENT_NODE ? node as Element : node.parentElement
  const item = (node:Node) => {
    const el=element(node), li=el?.closest('li')
    if (!li || !li.isContentEditable) return null
    // Cells, code blocks, and controls have their own keyboard semantics,
    // including when the entire structure happens to be inside a list.
    const owner=el?.closest('pre,table,blockquote,details,input,textarea,button,[contenteditable="false"]')
    return owner && li.contains(owner) ? null : li
  }
  const first=item(range.startContainer), last=item(range.endContainer)
  if (!first || !last || first.parentElement!==last.parentElement) return 'other'
  const list=first.parentElement
  if (!list?.matches('ul,ol')) return 'other'
  const parent=list.parentElement, previous=first.previousElementSibling
  if (outdent ? !parent?.matches('li') || !parent.parentElement?.matches('ol,ul') : !previous?.matches('li')) return 'boundary'
  const selection=window.getSelection()
  if (!selection?.anchorNode || !selection.focusNode) return 'other'
  const {anchorNode,anchorOffset,focusNode,focusOffset}=selection
  const next=last.nextElementSibling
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
  function sublist(owner:Element) {
    const tail=owner.lastElementChild
    if(tail?.tagName===list!.tagName && tail.getAttribute('data-marker')===list!.getAttribute('data-marker')) return tail
    const child=list!.cloneNode(false) as Element
    child.removeAttribute('start');child.removeAttribute('id');child.removeAttribute('data-node-id')
    owner.append(child);return child
  }
  if(outdent){
    // Only direct following siblings travel under the last promoted item.
    // Moving each child LI recursively duplicates grandchildren in Markdown.
    if(next){const rest=sublist(last);let n:Element|null=next
      while(n){const following:Element|null=n.nextElementSibling;rest.append(n);n=following}}
    // Lute reads the marker of individual items. An ordered child promoted
    // into a bullet list must acquire that specific bullet, or the next
    // character splits the parent into three independent lists.
    parent!.after(takeSelection(parent!.getAttribute('data-marker')))
    if(!list.firstElementChild)list.remove()
  }else{
    if(previous!.matches('[data-lmd-fold="closed"]'))
      previous!.dispatchEvent(new Event('lmd-reveal',{bubbles:true}))
    sublist(previous!).append(takeSelection())
  }
  selection.setBaseAndExtent(anchorNode,anchorOffset,focusNode,focusOffset)
  return 'move'
}

// Chromium native list breaks may disappear on the next input normalization.
// Put a real LF at the caret; only an empty continuation needs a sentinel.
export function softListBreak(range:Range):boolean {
  // Recording Vditor's first undo position briefly inserts a WBR. Chromium
  // can then expose the same visual caret as [text end, following empty node].
  if(!range.collapsed){
    if(range.startContainer.parentNode!==range.endContainer.parentNode && range.startContainer.parentNode!==range.endContainer)return false
    const part=range.cloneContents()
    if(part.textContent || part.childElementCount)return false
  }
  let node=range.startContainer, offset=range.startOffset
  if(node instanceof Element && offset>0){
    const previous=node.childNodes[offset-1]
    if(previous?.nodeType===Node.TEXT_NODE){node=previous;offset=previous.textContent!.length}
  }
  if(!(node instanceof Text))return false
  const label=node.parentElement
  if(!label || !(label.matches('li') || label.matches('li > p')) || !label.isContentEditable)return false
  let suffix=offset<node.length
  if(!suffix)for(let after=node.nextSibling;after;after=after.nextSibling){
    if(after instanceof Element && after.matches('ol,ul'))break
    if((after.textContent||'').length || after instanceof Element){suffix=true;break}
  }
  node.insertData(offset,suffix?'\n':'\n\u200b')
  getSelection()?.collapse(node,offset+1)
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
