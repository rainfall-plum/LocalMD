// Proven Markdown serialization repairs on the detached WYS/IR copy only.
// Never changes a real selection or the authoritative document buffer.
export const hardBreakAttr='data-lmd-hard-break'
const tick=String.fromCharCode(96)
const slash=String.fromCharCode(92)
function unpaired(s:string):Set<number>{
  const stack:number[]=[],escape=new Set<number>()
  for(let i=0;i<s.length;i++){
    if(s[i]===slash)escape.add(i) // user text contains a literal slash
    else if(s[i]==='[')stack.push(i)
    else if(s[i]===']'){if(stack.length)stack.pop();else escape.add(i)}
  }
  for(const i of stack)escape.add(i)
  return escape
}
function labelText(s:string){
  const bad=unpaired(s)
  return Array.from({length:s.length},(_,i)=>(bad.has(i)?slash:'')+s[i]).join('')
}
// Code spans need a fence longer than any internal run. Lute respects
// data-marker and supplies CommonMark padding for boundary ticks.
function repairCodeMarkers(content:DocumentFragment){
  for(const code of content.querySelectorAll('code')){
    if(code.closest('pre,[data-type=html-inline],[data-type=html-block],[data-type=html-entity],.vditor-wysiwyg__preview'))continue
    let max=0,run=0
    for(const ch of code.textContent??''){
      if(ch===tick){run++;max=Math.max(run,max)}else run=0
    }
    if(max&&(code.getAttribute('data-marker')||tick).length<=max)code.setAttribute('data-marker',tick.repeat(max+1))
  }
}
function repairPlainLinks(content:DocumentFragment,owner:Document){
  for(const a of content.querySelectorAll('a[href]')){
    // Avoid interpreting pre-existing markup and formatting. Existing
    // data-type=backslash children are already a literal authored escape.
    if(Array.from(a.childNodes).some(n=>n.nodeType!==3&&!(n instanceof Element&&n.matches('wbr,span[data-type=backslash]'))))continue
    const texts=Array.from(a.childNodes).filter((n):n is Text=>n.nodeType===3)
    const original=texts.map(n=>n.data).join(''),bad=unpaired(original)
    if(!bad.size)continue
    let offset=0
    for(const text of texts){
      const f=owner.createDocumentFragment()
      let plain=''
      for(let i=0;i<text.data.length;i++){
        const char=text.data[i]!
        if(!bad.has(offset+i)){plain+=char;continue}
        if(plain){f.append(plain);plain=''}
        const span=owner.createElement('span'),mark=owner.createElement('span')
        span.dataset.type='backslash';mark.textContent=slash
        span.append(mark,char);f.append(span)
      }
      if(plain)f.append(plain)
      offset+=text.data.length
      text.replaceWith(f)
    }
  }
}
export function prepareRichFidelity(markup:string,wys:boolean){
  if(!markup.includes(hardBreakAttr)&&!(wys&&(
    markup.includes('<code')&&markup.includes(tick) ||
    markup.includes('<a ')&&/[\[\]\\]/.test(markup) ||
    markup.includes('<img')&&/[\[\]\\]/.test(markup))))return markup
  const t=document.createElement('template');t.innerHTML=markup
  if(wys){
    repairCodeMarkers(t.content);repairPlainLinks(t.content,t.ownerDocument)
    // Img alt is plain text, not a nested HTML tree. Only escape structurally
    // unmatched brackets and literal backslashes; leave balanced labels alone.
    for(const img of t.content.querySelectorAll('img[alt]')){
      const old=img.getAttribute('alt')!,next=labelText(old)
      if(next!==old)img.setAttribute('alt',next)
    }
  }
  // A marked BR is the semantic hard break, unlike an ordinary empty caret
  // placeholder. Lute consumes the preceding slash and projects a marked
  // BR again. It doesn't leak a visible slash into the rich editing surface.
  for(const br of t.content.querySelectorAll('br['+hardBreakAttr+'="1"]')){
    // A BR immediately before a sibling list is classified as a caret
    // placeholder by both rich DOM parsers, even if it is halfway through
    // a paragraph. Pass the proven break as Markdown text in this detached
    // copy. Leave table cells to their dedicated inline-HTML BR handler.
    if(!br.closest('td,th'))br.replaceWith(slash+'\n')
    else{br.removeAttribute(hardBreakAttr);br.before(slash)}
  }
  return t.innerHTML
}

// Collapsed caret in an ordinary plain paragraph only. Structural owners
// (list/task, code, table, quote, inline element, IME) keep their old paths.
// Capture detached fragments before history inserts its temporary bookmark.
export function planPlainHardBreak(pane:HTMLElement){
  if(!pane.isContentEditable)return
  const selection=pane.ownerDocument.getSelection()
  if(!selection||selection.rangeCount!==1||!selection.isCollapsed)return
  const r=selection.getRangeAt(0),n=r.startContainer
  const p=n instanceof HTMLParagraphElement?n:n.parentElement
  if(!(p instanceof HTMLParagraphElement)||p.parentElement!==pane||
      Array.from(p.childNodes).some(node=>node.nodeType!==3&&!(node instanceof HTMLElement&&node.matches('br['+hardBreakAttr+'],wbr'))))return
  const before=pane.ownerDocument.createRange(),after=pane.ownerDocument.createRange()
  before.selectNodeContents(p);before.setEnd(n,r.startOffset)
  after.selectNodeContents(p);after.setStart(n,r.startOffset)
  const head=before.cloneContents(),tail=after.cloneContents(),br=pane.ownerDocument.createElement('br')
  br.setAttribute(hardBreakAttr,'1')
  const caret=pane.ownerDocument.createTextNode('\u200b')
  return (mark:()=>void)=>{
    if(p.parentElement!==pane||!pane.isContentEditable||selection.rangeCount!==1||selection.anchorNode!==n||selection.anchorOffset!==r.startOffset)return false
    mark()
    if(p.parentElement!==pane)return false
    p.replaceChildren(head,br,caret,tail)
    selection.collapse(caret,caret.length)
    return true
  }
}

export const pendingFormatAttr='data-lmd-pending-inline-format'
// Explicitly created, empty pending mark is a UI state, not Markdown. Strip
// only this tagged detached node, never literal user-authored asterisks.
export function stripPendingInline(markup:string){
  if(!markup.includes(pendingFormatAttr))return markup
  const t=document.createElement('template');t.innerHTML=markup
  for(const node of Array.from(t.content.querySelectorAll('span['+pendingFormatAttr+']')).reverse()){
    const content=node.querySelector(':scope > em,:scope > strong,:scope > s,:scope > del')
    if(content&&!content.textContent?.replace(/\u200b/g,''))node.remove()
    else node.removeAttribute(pendingFormatAttr)
  }
  return t.innerHTML
}
export function pendingIRInline(pane:HTMLElement,command:string,project:(source:string)=>string){
  const spec=({italic:['*','em'],bold:['**','strong'],strike:['~~','s']} as Record<string,[string,string]>)[command]
  if(!spec||!pane.isContentEditable)return false
  const selection=pane.ownerDocument.getSelection()
  if(!selection||selection.rangeCount!==1||!selection.isCollapsed)return false
  const r=selection.getRangeAt(0),at=r.startContainer,el=at instanceof Element?at:at.parentElement
  if(!el)return false
  const previous=el.closest('span['+pendingFormatAttr+']'),[marker,tag]=spec
  let nesting=false
  if(previous&&pane.contains(previous)){
    const inner=previous.querySelector(':scope > em,:scope > strong,:scope > s,:scope > del')
    if(inner&&!inner.textContent?.replace(/\u200b/g,'')){
      if(previous.getAttribute(pendingFormatAttr)===tag){
        r.setStartBefore(previous);r.collapse(true);previous.remove()
        selection.removeAllRanges();selection.addRange(r);return true
      }
      nesting=inner.contains(el)
    }
  }
  // A freshly opened empty IR document has no paragraph at all: the native
  // click places its collapsed caret directly in the PRE. Native toolbar
  // formatting would create untagged empty Markdown delimiters in that case.
  // Allow this root only when all of its nodes are browser caret placeholders.
  // Never reinterpret a root caret among existing authored blocks or text.
  const placeholder=(n:Node)=>n.nodeType===3
    ? !(n.textContent??'').replace(/\u200b/g,'')
    : n instanceof HTMLElement&&n.matches('br,wbr')&&!n.attributes.length
  const soleParagraph=pane.childNodes.length===1&&pane.firstChild instanceof HTMLParagraphElement?pane.firstChild:undefined
  const emptyRoot=el===pane&&(soleParagraph
    ? Array.from(soleParagraph.childNodes).every(placeholder)
    : Array.from(pane.childNodes).every(placeholder))
  if(!nesting&&!emptyRoot&&(!(el instanceof HTMLParagraphElement)||el.parentElement!==pane))return false
  const template=pane.ownerDocument.createElement('template'),witness='LMDPENDING'
  template.innerHTML=project(marker+witness+marker)
  const span=template.content.querySelector('span[data-type="'+(tag==='strong'?'strong':tag)+'"]'),inner=span?.querySelector(':scope > '+tag)
  if(!span||!inner||inner.textContent?.replace(/\u200b/g,'')!==witness)return false
  let text=inner.firstChild
  while(text&&text.nodeType!==3)text=text.firstChild
  if(!(text instanceof Text)||!text.data.includes(witness))return false
  text.data='\u200b'
  span.setAttribute(pendingFormatAttr,tag)
  if(emptyRoot){
    // Build and validate the detached mark above before touching the live
    // root. Materialize the same paragraph shape Vditor uses for first input.
    const p=soleParagraph??pane.ownerDocument.createElement('p')
    if(!soleParagraph){
      p.dataset.block='0';pane.replaceChildren(p)
    }
    r.setStart(p,0);r.collapse(true)
  }
  r.insertNode(span)
  selection.collapse(text,1)
  return true
}
