// Search results use Markdown UTF-16 offsets. Rich editors display a projection
// of Markdown, not those literal characters. Resolve an inert marked projection
// only on an explicit result click; never rewrite or insert markers into the
// live editor or run this work while the user types a search.
type Projection={text:string; nodes:{node:Text;start:number;end:number}[]}
const duplicates='.vditor-wysiwyg__preview,.vditor-ir__preview,script,style'
function projection(block:Element):Projection {
  const it=document.createTreeWalker(block,NodeFilter.SHOW_TEXT)
  const nodes:Projection['nodes']=[],parts:string[]=[]
  let end=0
  for(let n=it.nextNode();n;n=it.nextNode()){
    const node=n as Text
    if(node.parentElement?.closest(duplicates))continue
    const text=node.data
    if(!text)continue
    nodes.push({node,start:end,end:end+text.length});parts.push(text);end+=text.length
  }
  return {text:parts.join(''),nodes}
}
function rangeAt(p:Projection,start:number,end:number) {
  const first=p.nodes.find(n=>start>=n.start&&start<n.end)
  const last=p.nodes.find(n=>end>n.start&&end<=n.end)
  if(!first||!last)return
  const range=document.createRange()
  range.setStart(first.node,start-first.start);range.setEnd(last.node,end-last.start)
  return range
}
function showBlock(block:Element) {
  block.dispatchEvent(new Event('lmd-reveal',{bubbles:true}))
  block.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
}
// A rendered code block may show a painted copy while the editable PRE is
// hidden. Its exact visible text is checked before transferring a selection.
function visibleRange(r:Range) {
  if(r.getClientRects().length)return r
  const start=r.startContainer.parentElement?.closest('pre > code')
  const end=r.endContainer.parentElement?.closest('pre > code')
  const other=start?.parentElement?.nextElementSibling?.querySelector(':scope > code')
  if(!start||start!==end||!other||start.textContent!==other.textContent)return
  const local=document.createRange()
  local.selectNodeContents(start);local.setEnd(r.startContainer,r.startOffset)
  const at=local.toString().length
  // The visible preview is technically an excluded duplicate, so use an
  // unrestricted tree walk for this one verified code element only.
  const it=document.createTreeWalker(other,NodeFilter.SHOW_TEXT),nodes:Projection['nodes']=[]
  let pos=0
  for(let n=it.nextNode();n;n=it.nextNode()){const node=n as Text;nodes.push({node,start:pos,end:pos+node.length});pos+=node.length}
  return rangeAt({nodes,text:other.textContent??''},at,at+r.toString().length)
}
function applyRange(pane:HTMLElement,block:Element,r:Range,match:string) {
  const target=r.startContainer.parentElement??block
  target.dispatchEvent(new Event('lmd-reveal',{bubbles:true}))
  // IR expands a code node while it has the active caret. Select its verified
  // source PRE directly rather than a temporary preview that disappears on
  // focus and collapses the browser selection to the start of the word.
  const irNode=target.closest('.vditor-ir__node')
  if(pane.closest('.vditor-ir')){
    for(const old of pane.querySelectorAll('.vditor-ir__node--expand'))if(old!==irNode)old.classList.remove('vditor-ir__node--expand')
    if(irNode&&target.closest('.vditor-ir__marker--pre')){irNode.classList.add('vditor-ir__node--expand');irNode.classList.remove('vditor-ir__node--hidden')}
  }
  const visible=visibleRange(r)
  if(!visible||visible.toString()!==match||!visible.getClientRects().length)return false
  if(pane.isContentEditable)pane.focus({preventScroll:true})
  if(!visible.startContainer.isConnected||!visible.endContainer.isConnected)return false
  const selection=document.getSelection()
  if(!selection)return false
  selection.setBaseAndExtent(visible.startContainer,visible.startOffset,visible.endContainer,visible.endOffset)
  if(typeof Highlight!=='undefined'&&CSS.highlights)CSS.highlights.set('lmd-search-match',new Highlight(visible.cloneRange()))
  const rect=visible.getBoundingClientRect(),box=pane.getBoundingClientRect()
  if(rect.height>0)pane.scrollTop+=rect.top-box.top-pane.clientHeight/2
  else showBlock(block)
  return true
}
const template=(html:string)=>{const t=document.createElement('template');t.innerHTML=html;return t.content}
type Renderer=(md:string)=>string|undefined

/** Return true only for a verified literal selection. Otherwise reveal the
 * closest confidently mapped block, without selecting unrelated text. */
export function clearSearchMatch(){if(typeof Highlight!=='undefined'&&CSS.highlights)CSS.highlights.delete('lmd-search-match')}
export function revealSearchMatch(pane:HTMLElement,md:string,offset:number,length:number,render:Renderer) {
  clearSearchMatch()
  const match=md.slice(offset,offset+length)
  if(!match||match.length!==length)return false
  const blocks=Array.from(pane.children)
  if(!blocks.length)return false
  // The marker is inert and unique. We check the post-removal projection
  // against the actual block and all preceding blocks, which distinguishes
  // duplicate phrases in different paragraphs and hidden Markdown syntax.
  let token='LMDSEARCH'+Array.from(crypto.getRandomValues(new Uint32Array(2)),x=>x.toString(36)).join('X')
  while(md.includes(token))token+='X'
  const before=token+'BEGIN',after=token+'END'
  let nearby:Element|undefined
  try{
    const html=render(md.slice(0,offset)+before+match+after+md.slice(offset+length))
    if(html!==undefined){
      const marked=Array.from(template(html).children)
      for(let i=0;i<marked.length&&i<blocks.length;i++){
        const p=projection(marked[i]),a=p.text.indexOf(before),b=p.text.indexOf(after)
        if(a<0||b<a+before.length||p.text.indexOf(before,a+before.length)>=0)continue
        // Do not borrow a marker from a different block if the parser changed structure.
        const comparable=(text:string)=>text.replaceAll('\u200B','')
        if(!marked.slice(0,i).every((m,n)=>m.tagName===blocks[n].tagName&&comparable(projection(m).text)===comparable(projection(blocks[n]).text)))break
        nearby=blocks[i]
        const live=projection(nearby),between=p.text.slice(a+before.length,b)
        if(between===match&&live.text===p.text.slice(0,a)+between+p.text.slice(b+after.length)){
          const range=rangeAt(live,a,a+length)
          if(range&&applyRange(pane,nearby,range,match))return true
        }
        break
      }
    }
  }catch{/* A failed probe must never modify the authored document. */}
  if(!nearby){
    // Non-rendered syntax, e.g. a link destination or a fence language, has
    // no literal selection in WYSIWYG. Render the prefix for its containing block;
    // do not select a similarly named word elsewhere in the note.
    const lineStart=md.lastIndexOf('\n',Math.max(0,offset-1))+1
    try{
      const prefix=render(md.slice(0,lineStart))
      if(prefix!==undefined){
        const rows=Array.from(template(prefix).children)
        let n=0
        while(n<rows.length&&n<blocks.length&&projection(rows[n]).text===projection(blocks[n]).text)n++
        nearby=blocks[Math.min(n,blocks.length-1)]
      }
    }catch{/* fallback below is only an approximate scroll, not a selection */}
  }
  document.getSelection()?.removeAllRanges()
  if(nearby)showBlock(nearby)
  else pane.scrollTop=offset/Math.max(1,md.length)*Math.max(0,pane.scrollHeight-pane.clientHeight)
  return false
}
