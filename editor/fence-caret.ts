// A highlighted fence consists of a painted preview and a separate editable
// PRE. Only map between them if their literal UTF-16 text is identical.
export function caretAtPoint(doc: Document,x:number,y:number):Range|null {
  const d=doc as Document & {
    caretPositionFromPoint?:(x:number,y:number)=>{offsetNode:Node,offset:number}|null
    caretRangeFromPoint?:(x:number,y:number)=>Range|null
  }
  const pos=d.caretPositionFromPoint?.(x,y)
  if(!pos)return d.caretRangeFromPoint?.(x,y)||null
  const range=doc.createRange();range.setStart(pos.offsetNode,pos.offset);range.collapse(true)
  return range
}

export function sourceFencePoint(preview:Element,point:Range) {
  const pre=preview.previousElementSibling
  if(!preview.parentElement?.matches('[data-type="code-block"]')||!(pre instanceof HTMLElement)||
     !pre.matches('pre.vditor-wysiwyg__pre,pre.vditor-ir__marker--pre'))return null
  const visible=preview.querySelector(':scope > code'),source=pre.querySelector(':scope > code')
  if(!visible||!source||!visible.contains(point.startContainer)||visible.textContent!==source.textContent)return null
  const doc=source.ownerDocument, range=doc.createRange(),slice=doc.createRange()
  slice.selectNodeContents(visible);slice.setEnd(point.startContainer,point.startOffset)
  let offset=slice.toString().length
  const nodes=doc.createTreeWalker(source,NodeFilter.SHOW_TEXT)
  for(let n=nodes.nextNode();n;n=nodes.nextNode()){
    const length=n.textContent?.length||0
    if(offset<=length){range.setStart(n,offset);range.collapse(true);return {pre,source,range}}
    offset-=length
  }
  if(offset||source.childNodes.length)return null
  range.setStart(source,0);range.collapse(true);return {pre,source,range}
}

// A range spanning part of a rendered fence and a different block cannot be
// round-tripped by rich editing: the preview and the hidden source duplicate
// the code. Never feed such a replacement to the engine's whole-block parser.
export function mixedFenceSelection(root:HTMLElement, previewsOnly=false) {
  const s=root.ownerDocument.getSelection()
  if(!s||s.isCollapsed||!s.anchorNode||!s.focusNode||!root.contains(s.anchorNode)||!root.contains(s.focusNode))return null
  const pre=previewsOnly
    ? 'pre.vditor-wysiwyg__preview,pre.vditor-ir__preview'
    : 'pre.vditor-wysiwyg__preview,pre.vditor-ir__preview,pre.vditor-wysiwyg__pre,pre.vditor-ir__marker--pre'
  const fence=(n:Node)=>{
    const code=(n instanceof Element?n:n.parentElement)?.closest('code'),box=code?.parentElement
    return box?.matches(pre)&&box.parentElement?.matches('[data-type="code-block"]')?box.parentElement:null
  }
  return fence(s.anchorNode)!==fence(s.focusNode)?s:null
}

// Preserve both ends and the direction of a native drag when Vditor switches
// from a highlighted preview to its editable source on click (after mouseup).
export function bindFenceClick(root:HTMLElement,editable:()=>boolean) {
  type Hit=NonNullable<ReturnType<typeof sourceFencePoint>>
  const points=new WeakMap<MouseEvent,{anchor:Hit,focus:Hit}>()
  const doc=root.ownerDocument, previewSelector='.vditor-wysiwyg__preview,.vditor-ir__preview'
  // Markdown serializers can drop the selected preview entirely or include
  // its full hidden source. For partial-preview copies use the visible range.
  root.addEventListener('copy',e=>{
    if(!e.clipboardData||(e.target instanceof Element&&e.target.closest('input,textarea')))return
    const s=mixedFenceSelection(root,true)
    if(!s)return
    e.clipboardData.setData('text/plain',s.toString())
    e.preventDefault();e.stopPropagation()
  },true)
  root.addEventListener('click',e=>{
    if(e.button!==0||e.detail!==1||e.shiftKey||e.ctrlKey||e.metaKey||e.altKey||
       !(e.target instanceof Element)||!editable())return
    const selection=doc.getSelection()
    if(!selection?.rangeCount)return
    const range=selection.getRangeAt(0)
    const preview=e.target.closest(previewSelector)||range.startContainer.parentElement?.closest(previewSelector)
    if(!preview?.closest('[contenteditable="true"]')||!preview.parentElement?.matches('[data-type="code-block"]'))return
    if(selection.isCollapsed){
      const point=caretAtPoint(doc,e.clientX,e.clientY),hit=point&&sourceFencePoint(preview,point)
      if(hit)points.set(e,{anchor:hit,focus:hit})
      return
    }
    const at=(node:Node|null,offset:number)=>{
      if(!node||!preview.contains(node))return null
      const point=doc.createRange();point.setStart(node,offset);point.collapse(true)
      return sourceFencePoint(preview,point)
    }
    const anchor=at(selection.anchorNode,selection.anchorOffset),focus=at(selection.focusNode,selection.focusOffset)
    if(anchor&&focus)points.set(e,{anchor,focus})
    // Mixed/source-unmappable selections must remain native. Activating a
    // single preview would invalidate the other endpoint or invent a position.
    else if(preview.querySelector(':scope > code'))e.stopPropagation()
  },true)
  root.addEventListener('click',e=>{
    const pair=points.get(e),s=doc.getSelection()
    if(!pair||!s?.isCollapsed)return
    const {anchor,focus}=pair,source=anchor.source
    if(!source.isConnected||!source.contains(s.focusNode)||
       !source.contains(anchor.range.startContainer)||!source.contains(focus.range.startContainer))return
    s.setBaseAndExtent(anchor.range.startContainer,anchor.range.startOffset,focus.range.startContainer,focus.range.startOffset)
  })
}
