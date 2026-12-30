// Revision-local list ownership. The source scanner only proposes ordered
// item ranges; the complete AST after one edit is the acceptance criterion.
import {blockWitnesses,readBlockNodes,sameBlockAst,type BlockModel} from './block-model'
import type {AstJsonObject,RenderAstJson} from './ast-view'
type Item={node:AstJsonObject;start:number;end:number;indent:number;marker:string;pad:string;children:Group[]}
type Group={node:AstJsonObject;items:Item[]}
const children=(n:AstJsonObject)=>Array.isArray(n.Children)?n.Children as AstJsonObject[]:[]
const styleRx=/ <!-- localmd:ol:[1ai] -->$/
const header=/^( *)([-+*]|\d{1,9}[.)])( {1,4})(?=\S|$)/
const markerStyle=/<!-- localmd:ol:[1ai] -->/g
export function mapListSource(root:AstJsonObject,raw:string):Group|undefined{
  // Fence/HTML/reference content may contain list-looking lines. Until those
  // source spans have independent witnesses, keep their owner intact.
  if(/\r(?!\n)|\t|\0|(?:`{3,}|~{3,})|<(?!\!-- localmd:ol:[1ai] -->)/.test(raw))return
  const rows:{start:number;end:number;indent:number;marker:string;pad:string}[]=[]
  for(let start=0;start<raw.length;){
    const at=raw.indexOf('\n',start),end=at<0?raw.length:at
    const m=header.exec(raw.slice(start,end))
    if(m)rows.push({start,end,indent:m[1].length,marker:m[2],pad:m[3]})
    start=end+1
  }
  let pos=0
  function group(n:AstJsonObject,indent?:number):Group|undefined{
    const items:Item[]=[]
    for(const member of children(n)){
      const r=rows[pos++]
      if(member.Type!=='NodeListItem'||!r||r.marker!==member.Data||(indent!==undefined&&r.indent!==indent))return
      indent=r.indent
      const sub:Group[]=[]
      for(const node of children(member))if(node.Type==='NodeList'){
        const g=group(node,indent+r.marker.length+r.pad.length);if(!g)return
        sub.push(g)
      }
      let end=rows[pos]?.start??raw.length
      // A sibling gap stays in its original slot, not with the moved label.
      while(end>r.end&&/[\r\n]/.test(raw[end-1]))end--
      items.push({node:member,start:r.start,end,indent:r.indent,marker:r.marker,pad:r.pad,children:sub})
    }
    return items.length?{node:n,items}:undefined
  }
  const g=group(root)
  if(!g||pos!==rows.length||g.items[0].start!==0)return
  return g
}
function select(g:Group,path:readonly number[]):Group|undefined{
  if(path.length%2||path.length>20)return
  for(let i=0;i<path.length;i+=2){
    const next=g.items[path[i]]?.children[path[i+1]]
    if(!next)return
    g=next
  }
  return g
}
const data=(n:AstJsonObject)=>n.ListData as Record<string,unknown>|undefined
const clone=(n:AstJsonObject)=>JSON.parse(JSON.stringify(n)) as AstJsonObject
// Marker ordinals and their prefix padding are the only intentional AST
// changes. List-level first-item metadata is derived from the new first LI.
// The label, checked state and every descendant remain exact.
function neutral(g:AstJsonObject,style:string|undefined){
  const members=children(g),listData=data(g)
  if(!listData)return false
  for(const key of ['Num','Start','Marker','Padding','Checked','MarkerOffset','Tight'])delete listData[key]
  if(style){
    const labels=children(members[0]),inline=labels[0]&&children(labels[0]),tail=inline?.at(-1),prior=inline?.at(-2)
    if(!tail||tail.Type!=='NodeInlineHTML'||tail.Data!==style.trim()||prior?.Type!=='NodeText'||typeof prior.Data!=='string'||!prior.Data.endsWith(' '))return false
    ;(prior as {Data:string}).Data=prior.Data.slice(0,-1);inline!.pop()
    if(prior.Data==='')inline!.pop()
  }
  for(const item of members){
    if(item.Type!=='NodeListItem')return false
    delete (item as {Data?:unknown}).Data
    const d=data(item);if(!d)return false
    for(const key of ['Num','Start','Marker','Padding','MarkerOffset','Tight'])delete d[key]
  }
  return true
}
function targeted(n:AstJsonObject,path:readonly number[]){
  for(let i=0;i<path.length;i+=2){
    const item=children(n)[path[i]],next=item&&children(item).filter(x=>x.Type==='NodeList')[path[i+1]]
    if(!next)return
    n=next
  }
  return n
}
export function planListItemMove(model:BlockModel,root:number,path:readonly number[],from:number,before:number,render:RenderAstJson){
  const witness=blockWitnesses(model),b=model.blocks[root],node=witness?.[root]
  if(!witness||!b||node?.Type!=='NodeList'||!b.movable||!Number.isSafeInteger(from)||!Number.isSafeInteger(before))return
  // Reordering headings inside lists could retarget their outline aliases.
  if(/"Type":"NodeHeading"/.test(JSON.stringify(node)))return
  const raw=model.source.slice(b.start,b.end),tree=mapListSource(node,raw),g=tree&&select(tree,path)
  if(!g||from<0||from>=g.items.length||before<0||before>g.items.length||before===from||before===from+1)return
  const order=g.items.map((_,i)=>i);order.splice(from,1);order.splice(before>from?before-1:before,0,from)
  const first=g.items[0],last=g.items.at(-1)!,ordered=/^\d/.test(first.marker)
  if(g.items.some(i=>i.indent!==first.indent||i.marker.at(-1)!==first.marker.at(-1)))return
  const firstLine=(x:Item)=>raw.slice(x.start,raw.indexOf('\n',x.start)===-1?x.end:Math.min(x.end,raw.indexOf('\n',x.start))).replace(/\r$/,'')
  const style=firstLine(first).match(styleRx)?.[0]
  // A style annotation on this list belongs to the LIST, not the old
  // first item. Move that exact suffix to the replacement first item.
  if(style&&(!path.length||!ordered)||g.items.slice(1).some(x=>styleRx.test(firstLine(x))))return
  const base=Number.parseInt(first.marker,10),allSame=g.items.every(i=>i.marker===first.marker)
  let replacement=''
  for(let i=0;i<order.length;i++){
    const item=g.items[order[i]],old=raw.slice(item.start,item.end)
    const mark=ordered?(allSame?first.marker:String(base+i)+first.marker.at(-1)):item.marker
    if(mark.length>10)return
    const delta=mark.length-item.marker.length
    let moved=' '.repeat(item.indent)+mark+old.slice(item.indent+item.marker.length)
    if(delta){
      const lines=moved.split('\n')
      for(let k=1;k<lines.length;k++){
        if(!lines[k].trim())continue
        const width=/^ */.exec(lines[k])![0].length
        if(width<item.indent+item.marker.length+item.pad.length||width+delta<0)return
        lines[k]=' '.repeat(width+delta)+lines[k].slice(width)
      }
      moved=lines.join('\n')
    }
    if(style){
      const e=moved.indexOf('\n'),line=e===-1?moved:moved.slice(0,e),tail=e===-1?'':moved.slice(e)
      const cr=line.endsWith('\r')?'\r':'',body=cr?line.slice(0,-1):line
      if(item===first&&!body.endsWith(style))return
      moved=(item===first?body.slice(0,-style.length):body)+(i===0?style:'')+cr+tail
    }
    replacement+=moved
    if(i+1<order.length)replacement+=raw.slice(g.items[i].end,g.items[i+1].start)
  }
  const start=b.start+first.start,end=b.start+last.end,next=model.source.slice(0,start)+replacement+model.source.slice(end)
  if(next===model.source)return
  const actual=readBlockNodes(next,model.revision,render)
  if(!actual||actual.length!==witness.length)return
  for(let i=0;i<witness.length;i++)if(i!==root&&!sameBlockAst(actual[i],witness[i]))return
  const expectedRoot=clone(node),actualRoot=clone(actual[root]),a=targeted(expectedRoot,path),z=targeted(actualRoot,path)
  if(!a||!z)return
  const oldChildren=children(a)
  if(!neutral(a,style)||!neutral(z,style))return
  ;(a as {Children:AstJsonObject[]}).Children=order.map(i=>oldChildren[i])
  // All source spelling outside the one selected sibling run is untouched;
  // exact subtree comparison also rejects indentation/loose-list drift.
  if(!sameBlockAst(expectedRoot,actualRoot))return
  if((raw.match(markerStyle)?.length??0)!==(next.slice(b.start,b.end+replacement.length-(end-start)).match(markerStyle)?.length??0))return
  return {ok:true as const,kind:'edit' as const,operation:'move' as const,baseText:model.source,baseRevision:model.revision,
    expectedText:next,start,end,replacement,selection:{first:root,last:root}}
}

/**
 * A compact ordered list may intentionally use the same authored number on
 * every item. Lute's rich serializer writes consecutive ordinals instead.
 * Prove that ONLY those numeric prefixes (and necessary indent stemming
 * from a width change) or an already-checked task's x/X spelling differ. The exact source stays in the move alias.
 */
export function proveListMarkerProjection(raw:string,view:string,old:AstJsonObject,next:AstJsonObject):boolean{
  if(old.Type!=='NodeList'||next.Type!=='NodeList')return false
  const a=mapListSource(old,raw),b=mapListSource(next,view)
  if(!a||!b)return false
  const lines=(s:string)=>s.split('\n').map(line=>{
    if(!line.trim())return {blank:line}
    const m=header.exec(line)
    // No lazy/multiline prose, fence or other unknown source row in this
    // normalization exception. Ordinary exact-byte list moves are separate.
    if(!m)return
    return {marker:/^\d/.test(m[2])?m[2].at(-1):m[2],padding:m[3],body:line.slice(m[0].length).replace(/^\[x\](?=\s|$)/,'[X]')}
  })
  const lhs=lines(raw),rhs=lines(view)
  if(lhs.some(r=>!r)||rhs.some(r=>!r)||!sameBlockAst(lhs,rhs))return false
  const groups=(x:Group,y:Group):boolean=>{
    if(x.items.length!==y.items.length||data(x.node)?.Typ!==data(y.node)?.Typ)return false
    // Preserve authored start (including 7., 9., etc), delimiter and
    // nested list style. A temporary marker is not the item's label.
    if(data(x.node)?.Typ===1&&x.items[0].marker!==y.items[0].marker)return false
    return x.items.every((v,i)=>v.children.length===y.items[i].children.length&&
      v.children.every((k,j)=>groups(k,y.items[i].children[j])))
  }
  if(!groups(a,b))return false
  function normalize(n:AstJsonObject,ownOrdered=false){
    // Lute's checked task renderer uses uppercase X. Do not accept a
    // checkbox state change or normalize the same spelling in literal prose.
    if(n.Type==='NodeTaskListItemMarker'&&n.TaskListItemChecked===true&&
      (n.Data==='[x]'&&n.TaskListItemMarker===120||n.Data==='[X]'&&n.TaskListItemMarker===88)){
      const marker=n as {Data:string;TaskListItemMarker:number};marker.Data='[X]';marker.TaskListItemMarker=88
    }
    const d=data(n),ordered=n.Type==='NodeList'&&d?.Typ===1
    if(ordered||n.Type==='NodeListItem'&&ownOrdered){
      if(n.Type==='NodeListItem')delete (n as {Data?:unknown}).Data
      if(d)for(const key of ['Num','Start','Marker','Padding','MarkerOffset'])delete d[key]
    }else if(d){
      // Parser offsets can change when an ancestor's number grows,
      // but only after the source marker/parent mapping proved its indent.
      delete d.MarkerOffset
    }
    for(const child of children(n))normalize(child,ordered)
  }
  const oldNode=clone(old),newNode=clone(next)
  normalize(oldNode);normalize(newNode)
  return sameBlockAst(oldNode,newNode)
}
