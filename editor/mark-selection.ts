// Native word selections often include the following separator. Delimiters must
// bind to the word, not to that separator. Leave multi-block/structured input
// and the browser's caret-only typing marks to their existing command owners.
export function trimMarkSelection(pane:HTMLElement,command:string){
  if(command!=='bold'&&command!=='italic'&&command!=='strike')return
  const s=pane.ownerDocument.getSelection()
  if(!s||s.rangeCount!==1||s.isCollapsed||!pane.isContentEditable)return
  const r=s.getRangeAt(0),parent=(n:Node)=>n instanceof Element?n:n.parentElement
  const p=parent(r.startContainer)?.closest('p,h1,h2,h3,h4,h5,h6,li,td,th')
  if(!p||!pane.contains(p)||p!==parent(r.endContainer)?.closest('p,h1,h2,h3,h4,h5,h6,li,td,th'))return
  if(parent(r.startContainer)?.closest('.vditor-ir__marker')||parent(r.endContainer)?.closest('.vditor-ir__marker'))return
  const raw=r.toString()
  if(!/^[ \t\u00a0]|[ \t\u00a0]$/.test(raw))return
  // Don't discard a selected inline asset/break, an explicit IR syntax marker
  // selection, or a paragraph break to find a "word".
  const fragment=r.cloneContents()
  if(fragment.querySelector('img,br,input,textarea,button,pre,code,table,[contenteditable=false]')||/[\r\n]/.test(raw))return
  const walker=pane.ownerDocument.createTreeWalker(p,NodeFilter.SHOW_TEXT)
  let start:[Text,number]|undefined,end:[Text,number]|undefined
  for(let n=walker.nextNode();n;n=walker.nextNode()){
    if(!(n instanceof Text)||!r.intersectsNode(n)||n.parentElement?.closest('.vditor-ir__marker'))continue
    const a=n===r.startContainer?r.startOffset:0,b=n===r.endContainer?r.endOffset:n.length
    const value=n.data.slice(a,b),first=value.search(/[^ \t\u00a0\u200b]/)
    if(first<0)continue
    start??=[n,a+first];end=[n,a+value.replace(/[ \t\u00a0\u200b]+$/,'').length]
  }
  if(!start||!end)return
  const backwards=s.anchorNode===r.endContainer&&s.anchorOffset===r.endOffset
  const [an,ao]=backwards?end:start,[fn,fo]=backwards?start:end
  s.setBaseAndExtent(an,ao,fn,fo)
  return true
}
