// Treat an unmistakable pasted list as a block transaction. Chromium's
// insertText sends one native paragraph event per line; the first marker can
// stick to preceding text, and heading serialization can lose a middle item.
const heading='h1,h2,h3,h4,h5,h6'
const elem=(node:Node)=>node instanceof Element?node:node.parentElement
export function pasteMarkdownList(pane:HTMLElement,source:string,parse:(md:string)=>string):
    HTMLElement[]|'protected'|undefined {
  if(!/^\ufeff? {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+\S/.test(source)||
     !/[\r\n][ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+\S/.test(source)||/[\u0000\u200b]/.test(source))return
  const md=source.replace(/^\ufeff/,'').replace(/\r\n?/g,'\n')
  const doc=pane.ownerDocument,sel=doc.getSelection()
  if(!pane.isContentEditable||sel?.rangeCount!==1)return
  const r=sel.getRangeAt(0),start=elem(r.startContainer),end=elem(r.endContainer)
  if(!start||!end||!pane.contains(start)||!pane.contains(end))return
  const special='pre,code,th,td,details,summary,[data-lmd-fold],[contenteditable=false],[data-type="code"],.vditor-ir__marker'
  const guarded=(el:Element)=>{const hit=el.closest(special);return hit&&hit!==pane&&pane.contains(hit)}
  if(guarded(start)||guarded(end))return
  // A genuinely empty document can place its caret on the editing PRE
  // itself rather than inside a placeholder paragraph. Never replace a
  // nonempty pane (even an image-only or whitespace-authored document).
  const blankRoot=r.collapsed&&r.startContainer===pane&&pane.childNodes.length<=1&&
    /^(?:\u200b|\n)?$/.test(pane.textContent||'')&&
    [...pane.querySelectorAll('*')].every(n=>n.matches('p,br,wbr'))
  const block=blankRoot?pane:start.closest<HTMLElement>('p,li,'+heading)
  if(!block||(!blankRoot&&(block!==end.closest('p,li,'+heading)||
      (!block.parentElement?.matches('blockquote,li,ul,ol')&&block.parentElement!==pane))))return
  // No interpretation of HTML clipboard flavors; parse only the plain text.
  const template=doc.createElement('template');template.innerHTML=parse(md)
  const lists=Array.from(template.content.children) as HTMLElement[]
  if(!lists.length||lists.some(b=>!b.matches('ul,ol'))||template.content.querySelectorAll('li').length<2)return
  const isHeading=block.matches(heading),isItem=block.matches('li')
  const before=r.cloneRange(),after=r.cloneRange()
  before.selectNodeContents(block);before.setEnd(r.startContainer,r.startOffset)
  after.selectNodeContents(block);after.setStart(r.endContainer,r.endOffset)
  // Source delimiters of a formatted inline run may span the cut in IR.
  // Never duplicate one half, leak a heading ID, or drop a checkbox.
  const plainChild=(el:Element)=>(isHeading&&el.matches('[data-type="heading-marker"],[data-type="heading-id"]'))||el.matches('wbr,br')
  const supportedSides=start===block&&end===block&&!isItem&&!isHeading&&
    !block.querySelector('img,br,input,video,audio,iframe,math,svg,pre,table,div,[contenteditable=false]')
  if(!blankRoot&&!supportedSides&&Array.from(block.children).some(el=>!plainChild(el)))return 'protected'
  const left=before.cloneContents(),right=after.cloneContents()
  const hashes=block.querySelector(':scope > [data-type="heading-marker"]'),id=block.querySelector(':scope > [data-type="heading-id"]')
  if(isHeading)for(const part of [left,right])part.querySelectorAll('[data-type="heading-marker"],[data-type="heading-id"]').forEach(n=>n.remove())
  const meaningful=(s:string)=>!/^[\u200b\r\n]*$/.test(s)
  const nonempty=(f:DocumentFragment)=>meaningful(f.textContent||'')||Boolean(f.querySelector('br')&&meaningful(block.textContent||''))
  const hasL=nonempty(left),hasR=nonempty(right)
  // A custom anchor is authored content, not an expendable empty heading.
  if(isHeading&&!hasL&&!hasR&&(id||block.hasAttribute('data-id')))return 'protected'
  const segment=(frag:DocumentFragment,asHeading:boolean)=>{
    const n=asHeading?block.cloneNode(false) as HTMLElement:doc.createElement('p');n.setAttribute('data-block','0')
    if(asHeading&&hashes)n.append(hashes.cloneNode(true))
    n.append(frag)
    if(asHeading&&id)n.append(id.cloneNode(true))
    return n
  }
  const trailing=lists.at(-1)!.querySelectorAll('li'),last=trailing[trailing.length-1]
  if(!last)return
  const endText=last.lastChild,endOffset=last.childNodes.length
  let inserted=lists
  if(blankRoot)pane.replaceChildren(...lists)
  else if(isItem){
    // Matching a tight list: replace the item with sibling items, not one
    // redundant outer LI per pasted line. Fully owned plain label only.
    if(lists.length===1&&lists[0].tagName===block.parentElement?.tagName){
      inserted=Array.from(lists[0].children) as HTMLElement[]
      if(!inserted.length||inserted.some(n=>n.tagName!=='LI'))return
      if(hasL)inserted[0].prepend(left)
      if(hasR)last.append(right)
      block.replaceWith(...inserted)
    }else{
      // A list of a different kind remains genuinely nested under this item.
      block.replaceChildren(...(hasL?[left]:[]),...lists,...(hasR?[segment(right,false)]:[]))
    }
  }else{
    block.replaceWith(...(hasL?[segment(left,isHeading)]:[]),...lists,...(hasR?[segment(right,isHeading&&!hasL)]:[]))
  }
  // Place the caret inside a real list item, not between top-level elements.
  // Appending an existing suffix must not put the caret after it. Detaching
  // a LI invalidates a live Range, so keep the original text-node endpoint.
  if(endText instanceof Text&&endText.isConnected)sel.collapse(endText,endText.data.replace(/\n$/,'').length)
  else sel.collapse(last,endOffset)
  return inserted
}
