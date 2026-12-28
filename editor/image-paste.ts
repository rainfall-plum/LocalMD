import {isStandalone,updateStandaloneImages} from './standalone-images'

// Only ordinary top-level paragraphs are split into image blocks. Native
// insertion is kept inside code, formatted/range selections, nested lists,
// tables and other structured editing contexts.
const empty=/^[\u200b\r\n]*$/
function plain(p:Element){
  return p.matches('p[data-block="0"]')&&
    [...p.childNodes].every(node=>node.nodeType===Node.TEXT_NODE||node instanceof Element&&node.matches('wbr,br'))&&
    (!p.querySelector('br')||empty.test(p.textContent||''))
}
function paragraph(text=''){
  const p=document.createElement('p');p.dataset.block='0'
  if(text)p.textContent=text
  // A text placeholder rather than an authored hard break, in both modes.
  else p.textContent='\u200b\n'
  return p
}
function atStart(p:HTMLElement){
  const r=document.createRange()
  const first=p.firstChild
  if(first instanceof Text&&first.data.startsWith('\u200b'))r.setStart(first,1)
  else r.setStart(p,0)
  r.collapse(true)
  const selection=document.getSelection()!
  selection.removeAllRanges();selection.addRange(r)
  // Scroll just enough to reveal the newly available typing line.
  p.scrollIntoView({block:'nearest',inline:'nearest'})
}

// A mixed paste whose final block really is an image needs the same typing
// line as an image-only paste. Never move the caret for an inline image or
// to an unrelated paragraph just because it references the same archive.
export function landBelowTrailingImage(pane:HTMLElement,expected:string){
  const selection=pane.ownerDocument.getSelection()
  if(!selection?.isCollapsed||!selection.rangeCount)return
  const {endContainer:node,endOffset}=selection.getRangeAt(0)
  const element=node===pane?pane.childNodes[endOffset-1]:node
  const p=(element instanceof Element?element:element?.parentElement)?.closest('p')
  if(!p||p.parentElement!==pane||!isStandalone(p)||p.querySelector('img')?.getAttribute('data-lmd-src')!==expected)return
  const following=p.nextElementSibling
  const next=following instanceof HTMLParagraphElement&&!isStandalone(following)?following:paragraph()
  if(next!==following)p.after(next)
  pane.focus({preventScroll:true});atStart(next)
}

export function insertImageBlocks(pane:HTMLElement,markdown:string,project:(md:string)=>string,beforeEdit:()=>void):boolean {
  const sel=document.getSelection()
  if(!pane.isContentEditable||!sel||sel.rangeCount!==1)return false
  const range=sel.getRangeAt(0),parent=(n:Node)=>n instanceof Element?n:n.parentElement
  const p=parent(range.startContainer)?.closest('p')
  if(!(p instanceof HTMLParagraphElement)||p.parentElement!==pane||p!==parent(range.endContainer)?.closest('p')||!plain(p))return false

  const part=document.createRange();part.selectNodeContents(p);part.setEnd(range.startContainer,range.startOffset)
  const prefix=part.toString()
  part.selectNodeContents(p);part.setStart(range.endContainer,range.endOffset)
  let suffix=part.toString()
  // The terminal LF in IR markup is not part of the user's text.
  if(suffix.endsWith('\n'))suffix=suffix.slice(0,-1)
  if(/[\r\n]/.test(prefix)||/[\r\n]/.test(suffix)&&!empty.test(suffix))return false
  const template=document.createElement('template');template.innerHTML=project(markdown)
  const blocks=Array.from(template.content.children)
  if(!blocks.length||blocks.some(block=>!block.matches('p[data-block="0"]')||
     block.querySelectorAll('img[data-lmd-src]').length!==1))return false

  // Commit any earlier typing before replacing its paragraph; the caller
  // takes the matching post-edit history snapshot and refreshes the outline.
  beforeEdit()
  const fragment=document.createDocumentFragment()
  if(!empty.test(prefix))fragment.append(paragraph(prefix))
  fragment.append(template.content)
  let next:HTMLElement|undefined
  if(!empty.test(suffix)){next=paragraph(suffix);fragment.append(next)}
  else {
    const following=p.nextElementSibling
    // An existing plain-text/blank line is immediately editable. Do not
    // add another empty paragraph before/after it just for navigation.
    if(following instanceof HTMLParagraphElement&&plain(following))next=following
    else{next=paragraph();fragment.append(next)}
  }
  p.replaceWith(fragment)
  for(const block of blocks)updateStandaloneImages(block as HTMLElement)
  pane.focus({preventScroll:true});atStart(next)
  return true
}

// The split view's source remains unmodified outside the selected blank
// line. Reuse its existing line ending, or create exactly one at EOF.
export function insertImageSource(area:HTMLTextAreaElement,markdown:string,insert:(md:string)=>void):boolean {
  const value=area.value,start=area.selectionStart,end=area.selectionEnd
  const lineStart=start===0?0:value.lastIndexOf('\n',start-1)+1
  const lineBreak=value.indexOf('\n',end),lineEnd=lineBreak<0?value.length:lineBreak
  if(!/^[ \t]*$/.test(value.slice(lineStart,start))||!/^[ \t]*$/.test(value.slice(end,lineEnd))||
     !/^[ \t]*$/.test(value.slice(start,end)))return false
  // Respect fenced/indented source contexts; the literal code path has no
  // independent picture block and must not add formatting lines.
  let fence=''
  for(const line of value.slice(0,lineStart).split('\n')){
    const marker=line.match(/^ {0,3}(\x60{3,}|~{3,})/)
    if(marker){if(!fence)fence=marker[1];else if(marker[1][0]===fence[0]&&marker[1].length>=fence.length)fence=''}
  }
  if(fence||/^(?: {4}|\t)/.test(value.slice(lineStart,lineEnd)))return false
  area.setSelectionRange(lineStart,lineEnd)
  const before=lineStart>1&&!value.slice(0,lineStart).endsWith('\n\n')?'\n':''
  const existing=value.slice(lineEnd).match(/^\n{1,2}/)?.[0].length??0
  // Two LFs separate independent Markdown blocks; reuse one or both of
  // those already present, never add a second empty source line.
  insert(before+markdown+'\n'.repeat(2-existing))
  const next=area.selectionEnd+existing
  area.focus({preventScroll:true})
  area.setSelectionRange(next,next)
  return true
}
