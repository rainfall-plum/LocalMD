import {documentHeadings} from './document-anchors'

// Change only h1…h6 wrappers and their IR syntax marker. Keep body nodes,
// table/fold/resource identities and native selection endpoints in place.
export function adjustHeadingDom(pane:HTMLElement, projected:string, levels:number[], ir:boolean){
  const detached=document.createElement('div')
  detached.innerHTML=projected
  const prior=documentHeadings(pane), next=documentHeadings(detached)
  if(prior.length!==levels.length||next.length!==levels.length||
    next.some((h,i)=>Number(h.tagName[1])!==levels[i]))throw Error('无法准确匹配编辑区中的标题，原文未修改。')
  const marker=(h:HTMLElement)=>h.querySelector<HTMLElement>(':scope > [data-type=heading-marker]')
  const plans=prior.flatMap((h,i)=>{
    if(h.tagName===next[i]!.tagName)return []
    const template=next[i]!, updated=document.createElement(template.tagName.toLowerCase())
    for(const a of Array.from(h.attributes))updated.setAttribute(a.name,a.value)
    const style=template.getAttribute('data-marker')
    if(style!==null)updated.setAttribute('data-marker',style);else updated.removeAttribute('data-marker')
    const oldMark=ir?marker(h):null, freshMark=ir?marker(template)?.cloneNode(true) as HTMLElement|undefined:undefined
    if(ir&&(!oldMark||!freshMark))throw Error('无法准确匹配即时渲染的标题符号，原文未修改。')
    return [{old:h,updated,oldMark,freshMark,atEnd:!!(ir&&marker(template)===template.lastElementChild&&marker(template)===template.lastChild),oldNext:oldMark?.nextSibling??null}]
  })
  const selection=document.getSelection(),scroll=pane.scrollTop
  const original=selection?.anchorNode&&selection.focusNode&&pane.contains(selection.anchorNode)&&pane.contains(selection.focusNode)
    ? {anchor:selection.anchorNode,focus:selection.focusNode,anchorOffset:selection.anchorOffset,focusOffset:selection.focusOffset}:undefined
  function focus(restore=false){
    if(original&&selection){
      function point(node:Node,offset:number):[Node,number]{
        if(!restore)for(const p of plans){
          if(node===p.old)node=p.updated
          if(p.oldMark?.contains(node)&&p.freshMark)node=p.freshMark.firstChild??p.freshMark
        }
        const length=node.nodeType===Node.TEXT_NODE?node.textContent?.length??0:node.childNodes.length
        return [node,Math.min(offset,length)]
      }
      const [a,ao]=point(original.anchor,original.anchorOffset),[f,fo]=point(original.focus,original.focusOffset)
      if(pane.contains(a)&&pane.contains(f)){
        pane.focus({preventScroll:true})
        selection.setBaseAndExtent(a,ao,f,fo)
      }
    }
    pane.scrollTop=scroll
  }
  let applied=0
  function rollback(){
    for(let i=applied-1;i>=0;i--){
      const p=plans[i]!
      p.freshMark?.remove()
      while(p.updated.firstChild)p.old.append(p.updated.firstChild)
      if(p.oldMark)p.old.insertBefore(p.oldMark,p.oldNext?.parentNode===p.old?p.oldNext:null)
      p.updated.replaceWith(p.old)
    }
    applied=0;focus(true)
  }
  try{
    for(const p of plans){
      p.oldMark?.remove()
      while(p.old.firstChild)p.updated.append(p.old.firstChild)
      if(p.freshMark){if(p.atEnd)p.updated.append(p.freshMark);else p.updated.prepend(p.freshMark)}
      p.old.replaceWith(p.updated);applied++
    }
    focus()
  }catch(e){rollback();throw e}
  return {rollback,focus}
}
