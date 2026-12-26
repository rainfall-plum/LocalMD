// Chromium splits a heading natively before Vditor serializes the result.
// WYSIWYG clones its data-id; IR moves its trailing Markdown ID token into the
// suffix (which Vditor will parse as a paragraph). Correct only that local
// split, never all matching IDs: repeated IDs might be authored by hand.
const headings='h1,h2,h3,h4,h5,h6'
const idMarker=':scope > .vditor-ir__marker[data-type="heading-id"]'
const hashMarker=':scope > .vditor-ir__marker[data-type="heading-marker"]'

export function watchHeadingSplit(pane:HTMLElement,ir:boolean) {
  const selection=pane.ownerDocument.getSelection()
  if(!selection?.rangeCount||!selection.isCollapsed)return
  const point=selection.anchorNode
  const element=point instanceof Element?point:point?.parentElement
  const h=element?.closest<HTMLElement>(headings)
  if(!h||!pane.contains(h)||element?.closest('[contenteditable=false],.vditor-ir__marker'))return
  const token=ir?h.querySelector(idMarker):null
  const id=ir?token?.textContent:h.getAttribute('data-id')
  const parent=h.parentElement,before=h.previousElementSibling,after=h.nextElementSibling
  if(!id||!parent)return
  return ()=>{
    if(!parent.isConnected||!pane.contains(parent))return
    const a=before?before.nextElementSibling:parent.firstElementChild
    const b=a?.nextElementSibling
    if(!a||!b||b.nextElementSibling!==after||a.tagName!==h.tagName||b.tagName!==h.tagName)return
    if(!ir){
      if(a.getAttribute('data-id')===id&&b.getAttribute('data-id')===id)
        (a.textContent?.replace(/\u200b/g,'').trim()||a.querySelector('img')?b:a).removeAttribute('data-id')
      return
    }
    const moved=b.querySelector(idMarker), hash=a.querySelector(hashMarker)
    if(!moved||moved.textContent!==id||!hash||a.querySelector(idMarker)||b.querySelector(hashMarker))return
    // No authored heading text before the cut: the body and its identity
    // belong together on the second line. Otherwise keep the anchor with
    // the heading prefix. Leave the browser selection inside the suffix.
    const hasPrefix=Array.from(a.childNodes).some(n=>n!==hash&&n.textContent?.replace(/\u200b/g,'').trim())
    if(hasPrefix)a.append(moved)
    else b.prepend(hash)
  }
}

// At the visual end of a formatted heading or IR inline node, do not
// detach its closing Markdown delimiter or put the caret in the next block.
export function formattedHeadingExit(pane:HTMLElement,ir:boolean) {
  const sel=pane.ownerDocument.getSelection()
  if(!sel?.isCollapsed||sel.rangeCount!==1)return
  const at=sel.getRangeAt(0),node=at.startContainer,el=node instanceof Element?node:node.parentElement
  const h=el?.closest<HTMLElement>(headings)
  if(!h||!pane.contains(h)||!el||el.closest('[contenteditable=false],.vditor-ir__marker')||h.closest('[data-lmd-fold]'))return
  if(el===h||!el.closest('strong,em,code,s,a'))return
  if(node instanceof Text&&node.data.slice(at.startOffset).replace(/\u200b/g,''))return
  const tail=at.cloneRange();tail.setEnd(h,h.childNodes.length)
  const hasContent=(range:Range)=>{
    const rest=range.cloneContents()
    if(ir)rest.querySelectorAll('.vditor-ir__marker').forEach(n=>n.remove())
    return !!(rest.textContent?.replace(/\u200b/g,'')||rest.querySelector('img,br,input,svg,math,video,[contenteditable=false]'))
  }
  if(!hasContent(tail))return ()=>splitAt(h,null,sel)
  if(!ir)return
  // Keep nested formatting delimiters with their text. Only move whole
  // following inline nodes, never clone an editable image or its source.
  let outer:Element=el
  while(outer.parentElement&&outer.parentElement!==h)outer=outer.parentElement
  if(!outer.classList.contains('vditor-ir__node'))return
  const within=at.cloneRange();within.setEnd(outer,outer.childNodes.length)
  if(hasContent(within))return
  tail.setStartAfter(outer)
  const marker=h.querySelector(idMarker)
  if(marker)tail.setEndBefore(marker)
  return ()=>splitAt(h,tail,sel)
}
function splitAt(h:HTMLElement,tail:Range|null,selection:Selection) {
  const next=document.createElement('p');next.dataset.block='0'
  const caret=document.createTextNode('\u200b')
  next.append(caret)
  if(tail)next.append(tail.extractContents())
  h.after(next);selection.collapse(caret,1)
}
