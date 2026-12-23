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

export function bindFenceClick(root:HTMLElement,editable:()=>boolean) {
  // Capture the hit before Vditor hides its preview. Let its own click handler
  // open the source, update the toolbar and focus first; only repair the caret.
  const points=new WeakMap<MouseEvent,NonNullable<ReturnType<typeof sourceFencePoint>>>()
  root.addEventListener('click',e=>{
    if(e.button!==0||e.detail!==1||e.shiftKey||e.ctrlKey||e.metaKey||e.altKey||
       !(e.target instanceof Element)||!editable())return
    const preview=e.target.closest('.vditor-wysiwyg__preview,.vditor-ir__preview')
    if(!preview||!preview.closest('[contenteditable="true"]')||
       !root.ownerDocument.getSelection()?.isCollapsed)return
    const point=caretAtPoint(root.ownerDocument,e.clientX,e.clientY)
    const mapped=point&&sourceFencePoint(preview,point)
    if(mapped)points.set(e,mapped)
  },true)
  root.addEventListener('click',e=>{
    const target=points.get(e)
    if(!target||!target.source.isConnected||!target.source.contains(target.range.startContainer))return
    const selection=root.ownerDocument.getSelection()
    if(!selection?.isCollapsed||!target.source.contains(selection.focusNode))return
    selection.removeAllRanges();selection.addRange(target.range)
  })
}
