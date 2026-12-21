import {headingKey,headingTargets} from '../shared/headingTargets'
import {foldedHeadingToken} from './folds'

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

function explicitHeadingId(h:HTMLElement) {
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

export function revealHeading(heading:HTMLElement) {
  heading.dispatchEvent(new Event('lmd-reveal',{bubbles:true}))
  heading.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'})
}

// Keep Vditor’s generic anchor-navigation block in place: we handle fragments
// locally, and never create a URL, alter location, fetch or open another page.
// The split source is a native textarea rather than clickable markup. On a
// deliberate modifier-click consult its native caret, not a second full-size
// transparent editor. Ordinary clicks, selection and editing remain native.
function sourceFragment(el:HTMLTextAreaElement):string|undefined {
  const text=el.value,at=el.selectionStart,start=text.lastIndexOf('\n',Math.max(0,at-1))+1
  const end=text.indexOf('\n',at),line=text.slice(start,end<0?undefined:end)
  if(!line.includes('](#')&&!line.includes('](<#'))return
  const link=/(!?)\[(?:\\.|[^\]\\])*\]\(\s*(?:<(#[^>\n]*)>|(#[^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/gu
  for(const match of line.matchAll(link)){
    const i=match.index
    if(match[1] || at-start<i || at-start>=i+match[0].length || /(?:^|[^\\])(?:\\\\)*\\$/.test(line.slice(0,i)))continue
    // Literal fenced blocks and inline code samples are not navigation.
    let fence=''
    for(const prior of text.slice(0,start).split('\n')){
      const marker=/^[\s>]*(\x60{3,}|~{3,})(.*)$/.exec(prior)
      if(!marker)continue
      if(!fence)fence=marker[1]
      else if(marker[1][0]===fence[0] && marker[1].length>=fence.length && !marker[2].trim())fence=''
    }
    if(fence)return
    let ticks=0
    for(const marker of line.slice(0,i).matchAll(/\\.|(\x60+)/g)){
      if(marker[1]){const n=marker[1].length;if(n===ticks)ticks=0;else if(!ticks)ticks=n}
    }
    if(!ticks)return match[2]??match[3]
  }
}

export function installDocumentAnchors(root:HTMLElement,pane:()=>HTMLElement|null,onJump:()=>void) {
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
    if(href?.startsWith('#'))return {href,preview:!!el.closest('.vditor-preview')}
  }
  function shouldJump(e:MouseEvent) {
    if(e.button!==0 || e.shiftKey || e.altKey)return
    const action=link(e.target instanceof Element?e.target:null)
    if(action && (e.ctrlKey||e.metaKey||action.preview||root.classList.contains('locked')))return action
  }
  window.addEventListener('mousedown',e=>{if(shouldJump(e))e.preventDefault()},true)
  window.addEventListener('click',e=>{
    const text=e.target instanceof HTMLTextAreaElement && e.target.matches('textarea.vditor-sv') && root.contains(e.target)?e.target:null
    const raw=text && e.button===0 && (e.ctrlKey||e.metaKey) && !e.shiftKey && !e.altKey?sourceFragment(text):undefined
    const action=shouldJump(e)??(raw?{href:raw}:undefined)
    if(!action)return
    e.preventDefault();e.stopImmediatePropagation()
    const rows=documentHeadings(pane()),heading=resolveHeading(action.href,rows)
    clearTimeout(timer)
    if(!heading){
      toast.hidden=false;toast.textContent='未找到对应标题';timer=window.setTimeout(()=>{toast.hidden=true},2400)
      return
    }
    toast.hidden=true
    revealHeading(heading)
    onJump()
  },true)

  let hover:Element|null=null
  // Vditor may replace the node under a stationary pointer on focus. Look up
  // the live hover target on keydown rather than retaining a detached link.
  function feedback(modified:boolean){
    if(modified && !hover?.isConnected)hover=Array.from(root.querySelectorAll(':hover')).pop()??null
    html.classList.toggle('lmd-anchor-intent',!!(modified && link(hover)))
  }
  const pointer=(e:PointerEvent)=>{
    hover=e.target instanceof Element?e.target:null
    feedback(e.ctrlKey||e.metaKey)
  }
  root.addEventListener('pointerover',pointer)
  root.addEventListener('pointermove',e=>{
    if(e.target!==hover || (e.ctrlKey||e.metaKey) && !html.classList.contains('lmd-anchor-intent'))pointer(e)
  })
  root.addEventListener('pointerleave',()=>{hover=null;feedback(false)})
  const keyState=(e:KeyboardEvent)=>{if(e.key==='Control'||e.key==='Meta')feedback(e.ctrlKey||e.metaKey)}
  window.addEventListener('keydown',keyState,true);window.addEventListener('keyup',keyState,true)
  window.addEventListener('blur',()=>{hover=null;feedback(false)})
  window.addEventListener('pagehide',()=>{clearTimeout(timer)})
}
