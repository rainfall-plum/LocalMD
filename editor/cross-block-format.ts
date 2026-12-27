// Cross-block formatting has a different owner from a collapsed inline
// toggle. Keep all supported block boundaries, or refuse before any mutation.
type Marker='**'|'*'|'~~'
const markers:Record<string,Marker>={bold:'**',italic:'*',strike:'~~'}
type NodeView={Type:string;Data?:string;Children?:NodeView[]}
type Render=(source:string)=>string
const plain=(s:string)=>/^[\p{L}\p{M}\p{N} \t,.!?;:，。！？；：、—–'"]+$/u.test(s)
const wrap=(s:string,marker:Marker)=>s.replace(/^\s*|\s*$/g,'')?s.replace(/^(\s*)(.*?)(\s*)$/u,(_all,a,b,c)=>a+marker+b+marker+c):s
function nodes(render:Render,md:string):NodeView[]{
  const root=JSON.parse(render(md)) as NodeView
  if(root.Type!=='NodeDocument')throw Error('unknown AST')
  return root.Children??[]
}
function same(a:unknown,b:unknown){return JSON.stringify(a)===JSON.stringify(b)}
function visibleSource(nodes:NodeView[]):string{return nodes.map(n=>n.Type==='NodeText'?n.Data??'':n.Type==='NodeSoftBreak'?'\n':visibleSource(n.Children??[])).join('')}
function countType(nodes:NodeView[],type:string):number{return nodes.reduce((n,x)=>n+(x.Type===type?1:0)+countType(x.Children??[],type),0)}
const markedType:Record<Marker,string>={'**':'NodeStrong','*':'NodeEmphasis','~~':'NodeStrikethrough'}
function provesInline(render:Render,md:string,marker:Marker){
  const tree=nodes(render,md)
  return tree.length===1&&tree[0]!.Type==='NodeParagraph'&&
    tree[0]!.Children?.some(x=>x.Type===markedType[marker])
}
export type SourceCrossPlan={next:string;start:number;end:number;direction:'forward'|'backward'|'none'}
export function planSourceCrossInline(area:HTMLTextAreaElement,command:string,render:Render):SourceCrossPlan|null|undefined{
  const marker=markers[command]
  if(!marker||area.readOnly||area.disabled)return
  const {value,selectionStart:start,selectionEnd:end,selectionDirection:direction}=area
  const chosen=value.slice(start,end)
  if(!/\n[ \t]*\n/.test(chosen))return
  if(value.length>65536)return null
  // Verify the selected paragraph run is a genuine independent slice of
  // the full AST, not a paragraph-looking substring of a fence/list/quote.
  try{
    const boundary=start===0?-1:value.lastIndexOf('\n\n',start-1)
    const blockStart=boundary<0?0:boundary+2
    const stop=value.indexOf('\n\n',end)
    const blockEnd=stop<0?value.length:stop
    const body=value.slice(blockStart,blockEnd),head=value.slice(0,blockStart),tail=value.slice(blockEnd)
    const slice=nodes(render,body)
    if(!slice.length||slice.some(x=>x.Type!=='NodeParagraph'||x.Children?.some(c=>!['NodeText','NodeSoftBreak'].includes(c.Type)))||
      !same(nodes(render,value),[...nodes(render,head),...slice,...nodes(render,tail)]))return null
    const parts=chosen.split(/(\n[ \t]*\n+)/)
    if(parts.filter((_,i)=>i%2===0).some(x=>x.trim()&&!plain(x)))return null
    const insert=parts.map((x,i)=>i%2?x:wrap(x,marker)).join('')
    if(insert===chosen)return null
    // Each resulting selected paragraph must parse with actual inline
    // formatting: no literal marker string emitted across an empty line.
    const afterBody=value.slice(blockStart,start)+insert+value.slice(end,blockEnd)
    const updated=nodes(render,afterBody)
    if(updated.length!==slice.length||updated.some(x=>x.Type!=='NodeParagraph')||
      countType(updated,markedType[marker])!==parts.filter((x,i)=>i%2===0&&!!x.trim()).length||
      !same(slice.map(x=>visibleSource(x.Children??[])),updated.map(x=>visibleSource(x.Children??[]))))return null
    const next=value.slice(0,start)+insert+value.slice(end)
    if(!same(nodes(render,next),[...nodes(render,head),...updated,...nodes(render,tail)]))return null
    return {next,start,end:start+insert.length,direction}
  }catch{return null}
}
function owner(pane:HTMLElement,node:Node){
  let el=node instanceof Element?node:node.parentElement
  while(el&&el!==pane&&el.parentElement!==pane)el=el.parentElement
  return el&&el!==pane&&el.parentElement===pane?el:null
}
function logicalPoint(p:HTMLElement,offset:number,forward:boolean):[Text,number]|undefined{
  const w=p.ownerDocument.createTreeWalker(p,NodeFilter.SHOW_TEXT)
  let consumed=0,last:[Text,number]|undefined
  for(let n=w.nextNode();n;n=w.nextNode()){
    if(!(n instanceof Text)||n.parentElement?.closest('.vditor-ir__marker'))continue
    for(let i=0;i<n.data.length;i++){
      if(n.data[i]==='\u200b')continue
      if(consumed===offset&&forward)return [n,i]
      consumed++;last=[n,i+1]
      if(consumed===offset&&!forward)return last
    }
  }
  return consumed===offset?last:undefined
}
export type RichCrossPlan=(mark:()=>void)=>boolean
export function planRichCross(pane:HTMLElement,mode:'wysiwyg'|'ir',command:string,project:(source:string)=>string,serialize:(html:string)=>string,render:Render):RichCrossPlan|null|undefined{
  const marker=mode==='ir'?markers[command]:undefined,quote=mode==='wysiwyg'&&command==='quote'
  if(!marker&&!quote||!pane.isContentEditable)return
  const sel=pane.ownerDocument.getSelection()
  if(!sel||sel.rangeCount!==1||sel.isCollapsed)return
  const r=sel.getRangeAt(0),first=owner(pane,r.startContainer),last=owner(pane,r.endContainer)
  if(first&&first===last)return
  if(!first||!last)return null
  const blocks:HTMLElement[]=[]
  for(let p:Element|null=first;p;p=p.nextElementSibling){
    if(!(p instanceof HTMLParagraphElement))return null
    blocks.push(p);if(p===last)break
  }
  if(blocks.at(-1)!==last||blocks.length<2||blocks.length>128)return null
  if(quote){
    // Whole blocks are the native quote command's unit. Keeping the original
    // nodes preserves their inline attributes and the actual browser range.
    if(blocks.some(p=>p.querySelector('table,pre,[contenteditable=false],img')))return null
    return mark=>{
      if(blocks.some(p=>p.parentElement!==pane)||!pane.isContentEditable)return false
      mark();if(blocks.some(p=>p.parentElement!==pane))return false
      const box=pane.ownerDocument.createElement('blockquote');box.dataset.block='0'
      blocks[0]!.before(box);box.append(...blocks)
      const range=pane.ownerDocument.createRange();range.setStart(blocks[0]!,0);range.setEnd(blocks.at(-1)!,blocks.at(-1)!.childNodes.length)
      sel.removeAllRanges();sel.addRange(range);return true
    }
  }
  // Supported rich multi-block inline edits are plain top-level paragraphs.
  // For mixed media/inline markup do not flatten the Selection.toString().
  if(!marker||blocks.some(p=>Array.from(p.childNodes).some(n=>n.nodeType!==3)))return null
  try{
    const cut=(p:Element,n:Node,o:number)=>{const q=pane.ownerDocument.createRange();q.selectNodeContents(p);q.setEnd(n,o);return q.toString().length}
    const start=cut(first,r.startContainer,r.startOffset),end=cut(last,r.endContainer,r.endOffset)
    const backward=sel.anchorNode===r.endContainer&&sel.anchorOffset===r.endOffset
    const plans=blocks.map((p,i)=>{
      const raw=p.textContent??'',a=i===0?start:0,b=i===blocks.length-1?end:raw.length
      if(!plain(raw.replace(/\n$/,''))||a>=b||!plain(raw.slice(a,b)))throw Error('mixed paragraph')
      const md=raw.slice(0,a)+wrap(raw.slice(a,b),marker)+raw.slice(b),template=pane.ownerDocument.createElement('template')
      if(!provesInline(render,md,marker))throw Error('unproved format')
      template.innerHTML=project(md)
      const next=template.content.firstElementChild
      if(!(next instanceof HTMLParagraphElement)||template.content.childElementCount!==1||
        serialize(next.outerHTML).trimEnd()!==md.trimEnd())throw Error('unproved projection')
      return {p,next,a,b}
    })
    const firstPlan=plans[0]!,lastPlan=plans.at(-1)!
    const startPoint=logicalPoint(firstPlan.next,firstPlan.a,true),endPoint=logicalPoint(lastPlan.next,lastPlan.b,false)
    if(!startPoint||!endPoint)return null
    return mark=>{
      if(plans.some(x=>x.p.parentElement!==pane)||!pane.isContentEditable)return false
      mark();if(plans.some(x=>x.p.parentElement!==pane))return false
      for(const plan of plans)plan.p.replaceChildren(...Array.from(plan.next.childNodes))
      // Restore the exact logical UTF-16 endpoints in the projected text,
      // not the whole first/last block or the hidden syntax marker spans.
      const anchor=backward?endPoint:startPoint,focus=backward?startPoint:endPoint
      sel.setBaseAndExtent(anchor[0],anchor[1],focus[0],focus[1])
      return true
    }
  }catch{return null}
}
