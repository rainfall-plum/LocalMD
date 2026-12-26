import {planSourceList} from './source-list-indent'
// The edit spans only the touched line prefixes; never run this on ordinary typing.
// A selection ending at column zero excludes the following line (standard editors).
export function planCodeIndent(text:string,start:number,end:number,outdent:boolean){
  if(!outdent&&start===end)return {from:start,to:end,insert:'\t',start:start+1,end:end+1}
  const from=start===0?0:text.lastIndexOf('\n',start-1)+1
  const terminal=end>start&&text[end-1]==='\n'
  const last=terminal?end-1:end
  let to=text.indexOf('\n',last);if(to<0)to=text.length
  const region=text.slice(from,to),lines=region.split('\n'),parts:string[]=[]
  let pos=from,newStart=start,newEnd=end,changed=false
  for(const line of lines){
    const remove=outdent?(line.startsWith('\t')?1:/^ {1,4}/.exec(line)?.[0].length||0):0
    const added=outdent?0:1
    const offset=(n:number)=>n<pos?0:added-Math.min(remove,n-pos)
    newStart+=offset(start);newEnd+=offset(end)
    parts.push(outdent?line.slice(remove):'\t'+line)
    if(added||remove)changed=true
    pos+=line.length+1
  }
  return changed?{from,to,insert:parts.join('\n'),start:newStart,end:newEnd}:undefined
}
export function indentSourceArea(area:HTMLTextAreaElement,outdent:boolean,render?:(s:string)=>string){
  const {value,selectionStart:start,selectionEnd:end,selectionDirection:direction}=area
  const list=planSourceList(value,start,end,outdent,render)
  const p=list===undefined?planCodeIndent(value,start,end,outdent):list
  if(!p)return false
  area.setRangeText(p.insert,p.from,p.to,'preserve')
  area.setSelectionRange(p.start,p.end,direction)
  return true
}
export function indentCodeRange(pre:HTMLElement,r:Range,outdent:boolean){
  const code=pre.firstElementChild,sel=pre.ownerDocument.getSelection()
  if(!pre.parentElement?.matches('[data-type="code-block"]')||code?.tagName!=='CODE'||!sel||!code.contains(r.startContainer)||!code.contains(r.endContainer))return null
  // A literal source CODE only contains Text plus transient zero-width WBR;
  // never flatten rendered decorations or edits spanning another block.
  if(code.querySelector(':not(wbr)'))return null
  const offset=(n:Node,i:number)=>{const q=pre.ownerDocument.createRange();q.selectNodeContents(code);q.setEnd(n,i);return q.toString().length}
  const text=code.textContent||'',a=offset(r.startContainer,r.startOffset),b=offset(r.endContainer,r.endOffset)
  const backwards=!sel.isCollapsed&&(sel.anchorNode!==r.startContainer||sel.anchorOffset!==r.startOffset)
  const p=planCodeIndent(text,a,b,outdent);if(!p)return false
  const node=code.firstChild instanceof Text&&code.childNodes.length===1?code.firstChild:null
  const src=node||pre.ownerDocument.createTextNode(text)
  src.replaceData(p.from,p.to-p.from,p.insert)
  if(!node)code.replaceChildren(src)
  sel.setBaseAndExtent(src,backwards?p.end:p.start,src,backwards?p.start:p.end)
  return true
}

// WYSIWYG should commit the opening fence on Enter, not on the third
// backtick: otherwise a typed language becomes the first line of code.
export function plainFenceOpener(p:HTMLElement) {
  if(p?.tagName!=='P'||p.childElementCount)return null
  // Undo bookmarks can split the first three backticks across sibling Text
  // nodes. Bound this check, and avoid reading the body of an ordinary P.
  let line=''
  for(let n=p.firstChild;n;n=n.nextSibling){
    if(n.nodeType!==Node.TEXT_NODE)return null
    const t=n as Text
    if(t.length>96-line.length || (!line && t.length && t.substringData(0,1)!=='`'))return null
    line+=t.data
  }
  return /^`{3,32}[a-zA-Z0-9_+#.\-]{0,64}$/.test(line)?line:null
}
// An element-boundary caret in an empty source CODE can visually resolve
// in the preceding language field. Anchor in its first editable text node.
export function focusCodeStart(code:HTMLElement|null) {
  if(!code||code.tagName!=='CODE')return
  const n=code.firstChild??code.appendChild(code.ownerDocument.createTextNode('\n'))
  code.ownerDocument.getSelection()?.collapse(n,0)
}
