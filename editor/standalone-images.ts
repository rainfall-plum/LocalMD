// The CSS :only-child pseudo-class ignores text nodes. Classify the small
// set of affected paragraphs using DOM children, not layout or loaded URLs.
export const standaloneImageAttr='data-lmd-standalone-image'
const resource='img[data-lmd-src]'
const marked='['+standaloneImageAttr+']'
const rendered='.vditor-wysiwyg > .vditor-reset,.vditor-ir > .vditor-reset,.vditor-preview > .vditor-reset'
export function isStandalone(p:Element){
  let found=false
  for(const node of p.childNodes){
    if(node.nodeType===Node.TEXT_NODE){
      // Vditor inserts a zero-width caret placeholder around non-text nodes.
      if(/[^\s\u200b]/u.test(node.textContent??''))return false
      continue
    }
    if(!(node instanceof Element))return false
    if(node.tagName==='WBR')continue
    if(found)return false
    if(node.matches(resource))found=true
    else if(node.matches('span.vditor-ir__node[data-type="img"]') &&
            node.closest('.vditor-ir') && node.querySelectorAll(':scope > '+resource).length===1)found=true
    else return false
  }
  return found
}
export function updateStandaloneImages(root:HTMLElement,records?:MutationRecord[]){
  const affected=new Set<Element>()
  function collect(el:Element){
    const p=el.closest('p')
    if(p){affected.add(p);return}
    for(const match of el.querySelectorAll(resource+','+marked)){
      const p=match.closest('p')
      if(p)affected.add(p)
    }
  }
  if(!records)collect(root)
  else for(const rec of records){
    const target=rec.target.nodeType===Node.ELEMENT_NODE?rec.target as Element:rec.target.parentElement
    const p=target?.closest('p')
    if(p)affected.add(p)
    else if(rec.type==='childList'){
      for(const added of rec.addedNodes)if(added instanceof Element)collect(added)
    }
  }
  for(const p of affected){
    if(!root.contains(p))continue
    p.toggleAttribute(standaloneImageAttr,Boolean(p.closest(rendered))&&isStandalone(p))
  }
}