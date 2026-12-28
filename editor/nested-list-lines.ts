// A list item and its children have different owners. Native insertParagraph
// may move a nested list to the new item; multi-line insertText may split a
// task into two different lists. Change only the label and insert real LI
// siblings in its existing list. Complex or non-primary blocks stay native.
import {clipboardMutation,executeClipboardMutation,type ClipboardMutation} from './clipboard-command'

export function nestedListLines(pane:HTMLElement,range:Range,lines:string[],enter=false):ClipboardMutation<HTMLElement[]>|undefined {
  const doc=pane.ownerDocument,selection=doc.getSelection()
  if(!pane.isContentEditable||!selection||selection.rangeCount!==1||lines.length<2)return
  const label=(n:Node)=>n instanceof Element?n:n.parentElement
  const head=label(range.startContainer),item=head?.closest('li')
  if(!head||!item||head!==label(range.endContainer)||!pane.contains(item)||
      !item.parentElement?.matches('li > ol,li > ul')||
      head!==item&&!(head.tagName==='P'&&head.parentElement===item&&head===item.firstElementChild)||
      item.closest('[contenteditable=false],[data-lmd-fold],details'))return
  const task=item.classList.contains('vditor-task')
  const check=task?head.firstElementChild:null
  if(task&&!check?.matches('input[type=checkbox]'))return
  // Enter on an empty item deliberately outdents/exits. Other controls,
  // inline Markdown, image selections and complex block bodies have owners
  // of their own; never flatten or duplicate them.
  const tail=head===item?Array.from(item.children).find(el=>el.matches('ul,ol')):null
  if(head!==item&&Array.from(item.children).some(el=>el!==head&&!el.matches('ul,ol')))return
  let foundTail=false
  for(const el of head.children){
    if(el===tail)foundTail=true
    if(el===check||el.matches('wbr')||!foundTail&&el.matches('br')||foundTail&&el.matches('ol,ul'))continue
    return
  }
  const body=doc.createRange()
  body.selectNodeContents(head)
  if(check)body.setStartAfter(check)
  if(tail)body.setEndBefore(tail)
  if(body.comparePoint(range.startContainer,range.startOffset)!==0||body.comparePoint(range.endContainer,range.endOffset)!==0)return
  // Split via DOM Ranges; do not stringify and recreate unaffected text or
  // serialise a child subtree. The checkbox is structural, not pasted text.
  if(enter&&!body.toString().replace(/\u200b/g,'').trim())return
  const left=body.cloneRange();left.setEnd(range.startContainer,range.startOffset)
  const right=body.cloneRange();right.setStart(range.endContainer,range.endOffset)
  const before=left.cloneContents(),after=right.cloneContents()
  if(before.querySelector('br')||after.querySelector('br'))return
  // Before the structural task separator is not a valid label position.
  if(check&&!/^\u200b* /.test(before.textContent||''))return
  const docfrag=doc.createDocumentFragment(),nodes:HTMLElement[]=[]
  let caret:Text|undefined
  for(let i=1;i<lines.length;i++){
    const li=doc.createElement('li')
    const marker=item.getAttribute('data-marker')
    if(marker!==null)li.setAttribute('data-marker',marker)
    const dest=head===item?li:doc.createElement('p')
    if(dest!==li){dest.setAttribute('data-block','0');li.append(dest)}
    if(task){li.className='vditor-task';const box=doc.createElement('input');box.type='checkbox';dest.append(box,doc.createTextNode(' '))}
    caret=doc.createTextNode(lines[i])
    dest.append(caret)
    if(i===lines.length-1)dest.append(after)
    if(!dest.textContent?.replace(/\u200b/g,'').trim()&&!dest.querySelector('br'))dest.append(doc.createElement('br'))
    nodes.push(li);docfrag.append(li)
  }
  const lastText=caret!
  return clipboardMutation(pane,selection,range,()=>{
    body.deleteContents()
    before.append(doc.createTextNode(lines[0]))
    head.insertBefore(before,tail??null)
    item.after(docfrag)
    selection.collapse(lastText,lastText.length)
    return nodes
  })
}

// The existing Vditor fixList owner handles loose labels and labels with children;
// native editing of plain tight leaves and empty-item exit stay unchanged.
export function splitNestedLabel(pane:HTMLElement,range:Range){
  const e=range.startContainer instanceof Element?range.startContainer:range.startContainer.parentElement
  const li=e?.closest('li')
  if(!li||!(e?.matches('li > p')||li.querySelector(':scope > ul,:scope > ol')))return false
  const plan=nestedListLines(pane,range,['',''],true)
  return !!plan&&executeClipboardMutation(plan).kind==='completed'
}
