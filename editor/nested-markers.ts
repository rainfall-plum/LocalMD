// Only configured, newly authored runs get a portable annotation. Numerical
// Markdown markers remain interoperable; other Markdown readers ignore comments.
import type {NestedOrderedMarkers} from '../shared/listMarkerStyle'
export type OlStyle=NestedOrderedMarkers
const codes={decimal:'1','lower-alpha':'a','lower-roman':'i'} as const
const styles:Record<string,OlStyle>={'1':'decimal',a:'lower-alpha',i:'lower-roman'}
export const annotation=(style:OlStyle)=>'<!-- localmd:ol:'+codes[style]+' -->'
const attr='data-lmd-authored-ol'
export function newListStyle(doc:Document|null|undefined):OlStyle|undefined{
  const style=doc?.documentElement?.dataset.newOrderedMarkers
  return style==='lower-alpha'||style==='lower-roman'||style==='decimal'?style:undefined
}
export function styleNewList(list:Element){
  const style=newListStyle(list.ownerDocument)
  if(list.tagName!=='OL')return
  if(style)list.setAttribute(attr,style)
  else list.removeAttribute(attr)
}
function directHost(node:Node){
  const host=node.parentElement,li=host?.matches('li')?host:host?.matches('li > :is(p,h1,h2,h3,h4,h5,h6):first-child')?host.parentElement:null
  return li?.matches('ol > li:first-child')&&li.parentElement?.parentElement?.matches('li')?li.parentElement:null
}
// Consume only a real native HTML annotation belonging to the first item of a
// nested OL. Identical text in examples, code, or unrelated HTML remains literal.
export function readListStyles(html:string){
  if(!html.includes('localmd:ol:'))return html
  const t=document.createElement('template');t.innerHTML=html
  const visit=(node:Node,raw:string)=>{
    const match=/^<!-- localmd:ol:([1ai]) -->$/.exec(raw.replace(/^\u200b|\n$/g,''))
    if(!match)return
    const list=directHost(node)
    if(!list)return
    list.setAttribute(attr,styles[match[1]]);node.parentNode!.removeChild(node)
  }
  const comments=t.ownerDocument.createTreeWalker(t.content,128)
  const nodes:Node[]=[];while(comments.nextNode())nodes.push(comments.currentNode)
  for(const n of nodes)visit(n,'<!--'+n.nodeValue+'-->')
  for(const n of t.content.querySelectorAll('[data-type="html-inline"],[data-type="html-block"]')){
    const code=n.matches('code')?n:n.querySelector('code')
    if(code)visit(n,code.textContent??'')
  }
  return t.innerHTML
}
// Lute's separately sanitized HTML preview strips HTML comments *before*
// our sanitizer. Recover presentation from its native Markdown editor
// projection, never from matching item text or guessing source line numbers.
// Bail out if the two parsers disagree on list ancestry/size.
function listTree(html:string){
  const t=document.createElement('template');t.innerHTML=html
  const lists=Array.from(t.content.querySelectorAll('ul,ol'))
  const ids=new Map(lists.map((list,i)=>[list,i])),items=new Map<Element,number>()
  for(const list of lists)Array.from(list.children).forEach((el,i)=>items.set(el,i))
  const keys=lists.map(list=>{
    const item=list.parentElement?.closest('li'),parent=item?.parentElement
    return [list.tagName,list.children.length,parent?ids.get(parent):null,item?items.get(item):-1].join('/')
  })
  return {t,lists,keys}
}
export function previewListProjector(project:(md:string)=>string){
  let last:string|undefined,expected:string[]=[],styles:(string|null)[]=[]
  return (html:string,source:string)=>{
    if(!source.includes('<!-- localmd:ol:'))return html
    if(source!==last){
      const rich=listTree(readListStyles(project(source)))
      expected=rich.keys;styles=rich.lists.map(el=>el.getAttribute(attr))
      last=source // one source + compact outline per Lute instance; no DOM retained
    }
    if(!styles.some(Boolean))return html
    const live=listTree(html)
    if(live.keys.length!==expected.length||live.keys.some((key,i)=>key!==expected[i]))return html
    styles.forEach((v,i)=>{if(v&&Object.hasOwn(codes,v))live.lists[i].setAttribute(attr,v)})
    return live.t.innerHTML
  }
}
export function writeListStyles(html:string,ir:boolean){
  if(!html.includes(attr))return html
  const t=document.createElement('template');t.innerHTML=html
  for(const list of t.content.querySelectorAll('li > ol['+attr+']')){
    const style=list.getAttribute(attr) as OlStyle
    if(!Object.hasOwn(codes,style))continue
    const li=list.firstElementChild
    if(!li?.matches('li'))continue
    const host=li.firstElementChild?.matches('p,h1,h2,h3,h4,h5,h6')?li.firstElementChild:li
    const code=t.ownerDocument.createElement('code')
    code.textContent=annotation(style)
    const marker=ir?t.ownerDocument.createElement('span'):code
    marker.setAttribute('data-type','html-inline')
    if(ir){marker.className='vditor-ir__node';code.className='vditor-ir__marker';marker.append(code)}
    // Insert after the label but before descendant blocks (including sublists).
    const boundary=Array.from(host.children).find(el=>el.matches('ul,ol,pre,table,blockquote,div,p,[data-type="heading-id"]'))
    host.insertBefore(marker,boundary??null);list.removeAttribute(attr)
  }
  return t.innerHTML
}