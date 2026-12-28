import {headingKey,headingTargets} from '../shared/headingTargets'
import {foldedHeadingToken} from './folds'
import {websiteAddress} from '../shared/websiteAddress'

const headingSelector='h1,h2,h3,h4,h5,h6'
const ignored='pre:not(.vditor-reset), [data-type^="html-"], .vditor-toc'

export function documentHeadings(pane:HTMLElement|null) {
  return Array.from(pane?.querySelectorAll<HTMLElement>(headingSelector)??[]).filter(h=>!h.closest(ignored))
}

// Use display text rather than Markdown punctuation, hidden IR markers or the
// disclosure control token. No attributes or IDs are added to editable nodes.
export function headingTitle(heading:HTMLElement):string {
  const token=foldedHeadingToken(heading)
  function visible(n:Node):string {
    if(n===token || (n instanceof Element && n.matches('.vditor-ir__marker, wbr')))return ''
    if(n.nodeType===Node.TEXT_NODE)return n.textContent??''
    return Array.from(n.childNodes,visible).join('')
  }
  return visible(heading).replace(/\u200b/g,'').trim()
}

export function explicitHeadingId(h:HTMLElement) {
  const attr=h.getAttribute('data-id') ?? h.getAttribute('data-lmd-heading-id')
  // IR keeps the user's source token as an inactive Markdown marker.
  const marker=h.querySelector(':scope > .vditor-ir__marker[data-type=heading-id]')?.textContent?.trim()
  return attr ?? (marker?.startsWith('{') && marker.endsWith('}') ? marker.slice(1,-1) : '')
}

// Inspect only heading-shaped lines. A greedy regex over a long code line
// containing many braces would search the same suffix once per brace group.
export function hasPossibleHeadingId(md:string){
  if(!md.includes('{'))return false
  const marker=/^[ \t]*(?:>[ \t]*|(?:[-+*]|\d{1,9}[.)])[ \t]+)*(?:(#{1,6})[ \t]+|(?:=+|-+)[ \t]*\r?$)/gm
  for(const match of md.matchAll(marker)){
    const offset=match.index??0
    let start:number,end:number
    if(match[1]){
      start=offset+match[0].length
      const newline=md.indexOf('\n',start)
      end=newline<0?md.length:newline
    }else{
      if(offset===0)continue
      start=offset>1?md.lastIndexOf('\n',offset-2)+1:0
      end=offset-1
    }
    if(/\{[^{}\r\n]+\}/.test(md.slice(start,end)))return true
  }
  return false
}

type HeadingNode={Type:string;HeadingLevel?:number;Data?:string;Children?:HeadingNode[]}
// Lute's read-only HTML omits the rich-editor data-id. Restore only source
// heading IDs, as inert metadata, after sanitization; never keep HTML id/name
// or borrow generated vendor slugs. The usual no-ID render needs no AST.
export function previewHeadingIds(safe:string, ast:string) {
  const source: {level:number;id:string}[]=[]
  const pending:HeadingNode[]=[JSON.parse(ast)]
  while(pending.length){
    const n=pending.pop()!
    if(n.Type==='NodeHeading')source.push({level:n.HeadingLevel??0,id:n.Children?.find(c=>c.Type==='NodeHeadingID')?.Data??''})
    for(let i=(n.Children?.length??0)-1;i>=0;i--)pending.push(n.Children![i])
  }
  if(!source.some(h=>h.id))return safe
  const t=document.createElement('template')
  t.innerHTML=safe
  const headings=Array.from(t.content.querySelectorAll<HTMLElement>(headingSelector)).filter(h=>!h.closest(ignored))
  // Unexpected markup (e.g. extra raw HTML headings) must never assign an
  // explicit id to the wrong heading. Keep ordinary slug navigation usable.
  if(headings.length!==source.length || headings.some((h,i)=>Number(h.tagName[1])!==source[i].level))return safe
  headings.forEach((h,i)=>{if(source[i].id)h.dataset.lmdHeadingId=source[i].id})
  return t.innerHTML
}

export function resolveHeading(fragment:string,headings:HTMLElement[]) {
  let value:string
  try {value=headingKey(decodeURIComponent(fragment.slice(1)))}catch{return}
  if(!value)return
  const items=headings.map(h=>({title:headingTitle(h),explicit:explicitHeadingId(h)}))
  const targets=headingTargets(items)
  const i=targets.findIndex(h=>h.id===value||h.natural===value)
  if(i!==-1)return headings[i]
  return headings[items.findIndex(h=>headingKey(h.title)===value)]
}

// The offline preview sanitizer intentionally removes Lute’s id/name targets.
// Reconstruct only the two generated link shapes, using surviving reciprocal
// hrefs within this exact pane. Numbering is by definition order, not position.
// Duplicate references have occurrence suffixes (:2, :3, ...). Never use
// user text as a selector or restore window-named DOM properties.
function footnoteJump(origin:HTMLAnchorElement,area:HTMLElement):{target?:HTMLElement}|undefined {
  const href=origin.getAttribute('href')??''
  const forward=origin.matches('sup.footnotes-ref > a[href]')&&/^#footnotes-def-([1-9]\d*)$/.exec(href)
  const backward=origin.matches('a.vditor-footnotes__goto-ref')&&/^#footnotes-ref-([1-9]\d*)(?::([1-9]\d*))?$/.exec(href)
  const match=forward||backward
  if(!match)return
  const n=match[1]
  const defRow='ol.footnotes-defs-ol > li'
  const backlinks=Array.from(area.querySelectorAll<HTMLAnchorElement>('a.vditor-footnotes__goto-ref[href="#footnotes-ref-'+n+'"]'))
    .filter(a=>!a.closest(ignored)&&a.closest(defRow))
  if(backlinks.length!==1)return {} // missing or ambiguous generated definition
  const definition=backlinks[0].closest<HTMLElement>(defRow)!
  if(forward)return {target:definition}
  if(origin.closest(defRow)!==definition)return {}
  const refs=Array.from(area.querySelectorAll<HTMLElement>('sup.footnotes-ref > a[href="#footnotes-def-'+n+'"]')).filter(a=>!a.closest(ignored))
  return {target:refs[Number(match[2]??1)-1]}
}

export function revealHeading(heading:HTMLElement) {
  heading.dispatchEvent(new Event('lmd-reveal',{bubbles:true}))
  heading.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'})
}

// Keep Vditor’s generic anchor-navigation block in place: we handle fragments
// locally, and never create a URL, alter location, fetch or open another page.
// The split source is a native textarea rather than clickable markup. On a
// deliberate modifier-click consult its native caret, not a second full-size
// transparent editor. Ordinary clicks, selection and editing remain native.
type LinkNode = {Type:string;Data?:string;Children?:LinkNode[]}
type RenderSource = (source:string)=>string|undefined

// A source-looking link may be part of an indented or nested fenced code block,
// HTML/comment block, multiline code span, etc. The preview parser, not a
// separate fence heuristic, determines whether this exact link is real. Add a
// temporary unique marker to the candidate label and inspect only the AST.
// This is one local parse on an intentional modifier-click, never on typing,
// rendering, hover or ordinary text selection. The source and preview stay intact.
function actualSourceLink(source:string,labelStart:number,href:string,render:RenderSource){
  const marker='LOCALMDANCHORPROBE'+Array.from(crypto.getRandomValues(new Uint32Array(2)),n=>n.toString(16)).join('X')
  if(source.includes(marker))return false
  try{
    const json=render(source.slice(0,labelStart)+marker+source.slice(labelStart))
    if(!json)return false
    const nodes:LinkNode[]=[JSON.parse(json)]
    while(nodes.length){
      const node=nodes.pop()!
      if(node.Type==='NodeLink'&&node.Children?.some(n=>n.Type==='NodeLinkText'&&n.Data?.startsWith(marker))){
        const dest=node.Children.find(n=>n.Type==='NodeLinkDest')?.Data
        if(dest===href)return true
        // Lute can normalize percent escapes; both fragments still identify
        // the same target under resolveHeading's decodeURIComponent contract.
        return !!dest?.startsWith('#')&&decodeURIComponent(dest)===decodeURIComponent(href)
      }
      for(const child of node.Children??[])nodes.push(child)
    }
  }catch{/* an uncertain parse is never a navigation */}
  return false
}
function sourceFragment(el:HTMLTextAreaElement,render:RenderSource):string|undefined {
  const text=el.value,at=el.selectionStart,start=text.lastIndexOf('\n',Math.max(0,at-1))+1
  const end=text.indexOf('\n',at),line=text.slice(start,end<0?undefined:end)
  if(!line.includes('](#')&&!line.includes('](<#'))return
  const link=/(!?)\[(?:\\.|[^\]\\])*\]\(\s*(?:<(#[^>\n]*)>|(#[^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/gu
  for(const match of line.matchAll(link)){
    const i=match.index
    if(match[1] || at-start<i || at-start>=i+match[0].length || /(?:^|[^\\])(?:\\\\)*\\$/.test(line.slice(0,i)))continue
    const href=match[2]??match[3]
    if(actualSourceLink(text,start+i+1,href,render))return href
  }
}

export function installDocumentAnchors(root:HTMLElement,pane:()=>HTMLElement|null,onJump:()=>void,renderSource:RenderSource) {
  const html=document.documentElement
  const toast=document.createElement('div')
  toast.className='lmd-anchor-status';toast.hidden=true;toast.setAttribute('role','status')
  document.body.append(toast)
  let timer=0
  function link(el:Element|null){
    if(!el||!root.contains(el)||el.closest(ignored))return
    const area=pane()
    if(!area?.contains(el))return
    const a=el.closest('a[href]')
    const href=a?a.getAttribute('href'):el.closest('.vditor-ir [data-type="a"]')?.querySelector(':scope > .vditor-ir__marker--link')?.textContent
    if(href?.startsWith('#'))return {href,preview:!!el.closest('.vditor-preview'),anchor:a instanceof HTMLAnchorElement?a:null}
  }
  function navigable(el:Element|null){
    if(link(el))return true
    if(!el||!pane()?.contains(el)||el.closest('code,pre:not(.vditor-reset),[data-type^="html-"]'))return false
    const href=el.closest('a[href]')?.getAttribute('href')??el.closest('.vditor-ir [data-type="a"]')?.querySelector(':scope > .vditor-ir__marker--link')?.textContent
    return !!(websiteAddress(href)||href&&/^([^:/?#]+\/)*[^:/?#]+\.(md|markdown)(#.*)?$/i.test(href))
  }
  function shouldJump(e:MouseEvent) {
    if(e.button!==0 || e.shiftKey || e.altKey)return
    const action=link(e.target instanceof Element?e.target:null)
    if(action && (e.ctrlKey||e.metaKey||action.preview||root.classList.contains('locked')))return action
  }
  window.addEventListener('mousedown',e=>{if(shouldJump(e))e.preventDefault()},true)
  window.addEventListener('click',e=>{
    const text=e.target instanceof HTMLTextAreaElement && e.target.matches('textarea.vditor-sv') && root.contains(e.target)?e.target:null
    const raw=text && e.button===0 && (e.ctrlKey||e.metaKey) && !e.shiftKey && !e.altKey?sourceFragment(text,renderSource):undefined
    const action=shouldJump(e)??(raw?{href:raw}:undefined)
    if(!action)return
    e.preventDefault();e.stopImmediatePropagation()
    const area=pane()
    const note=area&&'anchor' in action&&action.anchor&&action.preview?footnoteJump(action.anchor,area):undefined
    const target=note?note.target:resolveHeading(action.href,documentHeadings(area))
    clearTimeout(timer)
    if(!target){
      toast.hidden=false;toast.textContent=note?'未找到对应脚注':'未找到对应标题';timer=window.setTimeout(()=>{toast.hidden=true},2400)
      return
    }
    toast.hidden=true
    revealHeading(target)
    onJump()
  },true)

  let hover:Element|null=null
  // Vditor may replace the node under a stationary pointer on focus. Look up
  // the live hover target on keydown rather than retaining a detached link.
  function feedback(modified:boolean){
    if(modified && !hover?.isConnected)hover=Array.from(root.querySelectorAll(':hover')).pop()??null
    html.classList.toggle('lmd-anchor-intent',!!(modified && navigable(hover)))
  }
  const pointer=(e:PointerEvent)=>{
    hover=e.target instanceof Element?e.target:null
    feedback(e.ctrlKey||e.metaKey)
  }
  root.addEventListener('pointerover',pointer,true)
  root.addEventListener('pointermove',e=>{
    if(e.target!==hover || (e.ctrlKey||e.metaKey)!==html.classList.contains('lmd-anchor-intent'))pointer(e)
  },true)
  root.addEventListener('pointerleave',()=>{hover=null;feedback(false)})
  const keyState=(e:KeyboardEvent)=>{if(e.key==='Control'||e.key==='Meta')feedback(e.ctrlKey||e.metaKey)}
  window.addEventListener('keydown',keyState,true);window.addEventListener('keyup',keyState,true)
  window.addEventListener('blur',()=>{hover=null;feedback(false)})
  window.addEventListener('pagehide',()=>{clearTimeout(timer)})
}
