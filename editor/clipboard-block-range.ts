// Block Markdown cannot be inserted with Vditor.insertMD at an arbitrary
// paragraph caret: its block fallback inserts *after* the current paragraph.
// Cut only around the actual range. Other keyboard/paste handlers are untouched.
export const blockPictureMarkdown=(md:string)=>/\n|^(?:#{1,6} |[-*+] |\d+[.)] |> |\x60{3}|~{3}|\|)/.test(md)
const parent=(n:Node)=>n instanceof Element?n:n.parentElement
function target(pane:HTMLElement,r:Range){
  if(r.startContainer===pane&&r.endContainer===pane)return {range:r}
  const a=parent(r.startContainer)?.closest('p'),b=parent(r.endContainer)?.closest('p')
  if(a?.parentElement!==pane||b?.parentElement!==pane)return
  return {range:r,a,b}
}
export function supportedBlockPictureRange(pane:HTMLElement){
  const sel=pane.ownerDocument.getSelection()
  if(!sel||sel.rangeCount!==1)return false
  return !!target(pane,sel.getRangeAt(0))
}
export function insertBlockPicturesAtRange(pane:HTMLElement,md:string,render:(s:string)=>string,commit:(blocks:HTMLElement[])=>void){
  const doc=pane.ownerDocument,sel=doc.getSelection();if(!sel||sel.rangeCount!==1)return false
  const r=sel.getRangeAt(0),where=target(pane,r);if(!where)return false
  const template=doc.createElement('template');template.innerHTML=render(md)
  const blocks=Array.from(template.content.children) as HTMLElement[]
  if(!blocks.length)return false
  const group=doc.createDocumentFragment(),edit=r.cloneRange()
  if(where.a&&where.b){
    const container=(p:HTMLParagraphElement,first:boolean)=>{
      const slice=doc.createRange();slice.selectNodeContents(p)
      if(first)slice.setEnd(r.startContainer,r.startOffset);else slice.setStart(r.endContainer,r.endOffset)
      const contents=slice.cloneContents()
      if(!(contents.textContent||'').replace(/[\u200b\r\n]/g,'')&&!contents.querySelector('img,br,input'))return
      const copy=p.cloneNode(false) as HTMLParagraphElement
      if(!first&&where.a===where.b)copy.removeAttribute('id')
      copy.append(contents);return copy
    }
    const before=container(where.a,true),after=container(where.b,false)
    if(before)group.append(before);group.append(template.content);if(after)group.append(after)
    edit.setStartBefore(where.a);edit.setEndAfter(where.b)
  }else group.append(template.content)
  edit.deleteContents();edit.insertNode(group)
  const last=blocks[blocks.length-1],end=doc.createRange()
  if(last.matches('p,h1,h2,h3,h4,h5,h6')){
    const leaf=last.lastChild
    if(leaf instanceof Text)end.setStart(leaf,leaf.data.replace(/\n$/,'').length)
    else{end.selectNodeContents(last);end.collapse(false)}
  }else end.setStartAfter(last)
  end.collapse(true);sel.removeAllRanges();sel.addRange(end);commit(blocks);return true
}
// Only a standalone Markdown image on the final pasted line gets a typing
// line, not a trailing inline image, code literal, or pre-existing image.
export function trailingPicturePath(md:string,paths:readonly string[]){
  const last=md.trimEnd(),line=last.slice(last.lastIndexOf('\n')+1)
  const match=/^!\[(?:\\.|[^\]\\])*\]\(([^()\s]+)\)$/.exec(line)
  return match&&paths.includes(match[1])?match[1]:undefined
}
export function insertSeparatedSourcePictures(el:HTMLTextAreaElement,md:string,tail:boolean,insert:(s:string)=>void){
  const before=el.value.slice(0,el.selectionStart),after=el.value.slice(el.selectionEnd)
  const existing=after.match(/^\n{0,2}/)![0].length
  insert((before?'\n'.repeat(Math.max(0,2-(before.match(/\n*$/)?.[0].length||0))):'')+md+
    (after||tail?'\n'.repeat(2-existing):''))
  if(tail){const end=el.selectionEnd+existing;el.setSelectionRange(end,end)}
}
