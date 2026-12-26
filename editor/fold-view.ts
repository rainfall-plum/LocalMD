// Only view metadata, never authored headings, real IDs, or Markdown content.
// Used on detached clones; editing/undo never replaces live nodes to strip it.
export function stripFoldView(root:ParentNode){
  for(const el of root.querySelectorAll<HTMLElement>('[data-lmd-fold],[data-lmd-fold-token],[data-lmd-fold-body]')){
    if(el.dataset.lmdFoldViewId&&el.id===el.dataset.lmdFoldViewId)el.removeAttribute('id')
    el.removeAttribute('data-lmd-fold');el.removeAttribute('data-lmd-fold-token')
    el.removeAttribute('data-lmd-fold-body');el.removeAttribute('data-lmd-fold-view-id')
  }
}

// History bookmarks are serialized from a detached clone. Inserting/removing
// the temporary WBR in live text splits text nodes and reinstalls a Range in
// forward order, reversing native backward selections. Keep the exact range
// start bookmark in the clone while leaving both live endpoints untouched.
// Retain the fold-title collapsed path: it must not fragment a title run.
export function richSnapshotCaret(root:HTMLElement,r:Range){
  if(!root.contains(r.startContainer)||!root.contains(r.endContainer))return
  if(r.collapsed){
    if(!root.hasAttribute('data-lmd-has-folds'))return
    const el=r.startContainer instanceof Element?r.startContainer:r.startContainer.parentElement,li=el?.closest('li')
    if(!li?.hasAttribute('data-lmd-fold'))return
    const body=el?.closest('[data-lmd-fold-body]')
    if(body&&li.contains(body))return
  }
  const indexes:number[]=[]
  for(let n=r.startContainer;n!==root;){
    const parent=n.parentNode
    if(!parent)return
    indexes.push(Array.prototype.indexOf.call(parent.childNodes,n));n=parent
  }
  const offset=r.startOffset
  return (clone:HTMLElement)=>{
    let target:Node=clone
    for(let i=indexes.length-1;i>=0;i--)target=target.childNodes[indexes[i]]
    const caret=clone.ownerDocument.createRange();caret.setStart(target,offset);caret.collapse(true)
    const wbr=clone.ownerDocument.createElement('span');wbr.className='vditor-wbr';caret.insertNode(wbr)
  }
}
