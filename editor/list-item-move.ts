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
export function mapListSource(root:AstJsonObject,raw:string,move=false):Group|undefined{
  // Conversion planners retain the original narrower grammar. For a move,
  // accept literal "<" and fenced bodies without mistaking their text for LIs.
  // Unknown HTML remains opaque, never a proposed item owner.
  if(/\r(?!\n)|\t|\0/.test(raw))return
  if(!move&&/(?:`{3,}|~{3,})|<(?!\!-- localmd:ol:[1ai] -->)/.test(raw))return
  if(move&&raw.includes('<')){
    const work=[root]
    while(work.length){
      const n=work.pop()!
      if(n.Type==='NodeHTMLBlock'||n.Type==='NodeInlineHTML'&&
        !(typeof n.Data==='string'&&/^<!-- localmd:ol:[1ai] -->$/.test(n.Data)))return
      work.push(...children(n))
    }
  }
  const rows:{start:number;end:number;indent:number;marker:string;pad:string}[]=[]
  let fence:string|undefined
  for(let start=0;start<raw.length;){
    const at=raw.indexOf('\n',start),end=at<0?raw.length:at,line=raw.slice(start,end).replace(/\r$/,'')
    const m=header.exec(line)
    if(fence){
      const closed=/^ *(?:([`]+|~+))[ \t]*$/.exec(line)?.[1]
      if(closed&&closed[0]===fence[0]&&closed.length>=fence.length)fence=undefined
    }else{
      if(m)rows.push({start,end:start+line.length,indent:m[1].length,marker:m[2],pad:m[3]})
      if(move)fence=/^ *(`{3,}|~{3,})/.exec(m?line.slice(m[0].length):line)?.[1]
    }
    start=end+1
  }
  if(fence)return
  let pos=0
  function group(n:AstJsonObject,minimum?:number):Group|undefined{
    const items:Item[]=[]
    let indent:number|undefined
    for(const member of children(n)){
      const r=rows[pos++]
      if(member.Type!=='NodeListItem'||!r||r.marker!==member.Data||(indent!==undefined&&r.indent!==indent))return
      if(minimum!==undefined&&(move?r.indent!==minimum+Number((member.ListData as {MarkerOffset?:number})?.MarkerOffset??0):r.indent!==minimum))return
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
function neutral(g:AstJsonObject,style:string|undefined,affected?:readonly [number,number]){
  const members=children(g),listData=data(g)
  if(!listData)return false
  for(const key of ['Num','Start','Marker','Padding','Checked','MarkerOffset','Tight'])delete listData[key]
  if(style){
    const labels=children(members[0]),inline=labels[0]&&children(labels[0]),tail=inline?.at(-1),prior=inline?.at(-2)
    if(!tail||tail.Type!=='NodeInlineHTML'||tail.Data!==style.trim()||prior?.Type!=='NodeText'||typeof prior.Data!=='string'||!prior.Data.endsWith(' '))return false
    ;(prior as {Data:string}).Data=prior.Data.slice(0,-1);inline!.pop()
    if(prior.Data==='')inline!.pop()
  }
  for(let i=0;i<members.length;i++){
    const item=members[i]
    if(item.Type!=='NodeListItem')return false
    // A same-root ordered move is a permutation of an exact slot interval.
    // The untouched siblings retain their entire marker metadata and AST.
    if(affected&&(i<affected[0]||i>=affected[1]))continue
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
  const raw=model.source.slice(b.start,b.end),tree=mapListSource(node,raw,true),g=tree&&select(tree,path)
  if(!g||from<0||from>=g.items.length||before<0||before>g.items.length||before===from||before===from+1)return
  // A heading elsewhere in the list is not moved by this edit. The range
  // of changed item slots (including the dragged item) must be heading-free.
  const lo=Math.min(from,before),hi=before>from?before:from+1,slots=g.items.slice(lo,hi)
  if(slots.some(item=>/"Type":"NodeHeading"/.test(JSON.stringify(item.node))))return
  const order=g.items.map((_,i)=>i);order.splice(from,1);order.splice(before>from?before-1:before,0,from)
  const first=g.items[0],ordered=/^\d/.test(first.marker)
  if(g.items.some(i=>i.indent!==first.indent||i.marker.at(-1)!==first.marker.at(-1)))return
  const firstLine=(x:Item)=>raw.slice(x.start,raw.indexOf('\n',x.start)===-1?x.end:Math.min(x.end,raw.indexOf('\n',x.start))).replace(/\r$/,'')
  const style=firstLine(first).match(styleRx)?.[0]
  // A style annotation on this list belongs to the LIST, not the old
  // first item. Move that exact suffix to the replacement first item.
  if(style&&(!path.length||!ordered)||g.items.slice(1).some(x=>styleRx.test(firstLine(x))))return
  // Reordering changes only the occupied sibling slots. Preserve their
  // authored marker spellings, including all markers outside this range.
  // A nonconsecutive / mixed-spelling run has no proved numbering policy:
  // never silently replace a jump or leading zero with a computed ordinal.
  const slotFirst=slots[0].marker
  if(ordered&&!slots.every(i=>i.marker===slotFirst)){
    const base=Number.parseInt(slotFirst,10),suffix=slotFirst.at(-1)
    if(!slots.every((item,i)=>item.marker===String(base+i)+suffix))return
  }
  // Limit this change to ordered-list numbering. Keep the existing edit
  // envelope for unordered/task moves (including their history anchoring).
  const editLo=ordered?lo:0,editHi=ordered?hi:order.length
  let replacement=''
  for(let i=editLo;i<editHi;i++){
    const item=g.items[order[i]],old=raw.slice(item.start,item.end)
    const mark=ordered?g.items[i].marker:item.marker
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
    if(i+1<editHi)replacement+=raw.slice(g.items[i].end,g.items[i+1].start)
  }
  const start=b.start+g.items[editLo].start,end=b.start+g.items[editHi-1].end,next=model.source.slice(0,start)+replacement+model.source.slice(end)
  if(next===model.source)return
  const actual=readBlockNodes(next,model.revision,render)
  if(!actual||actual.length!==witness.length)return
  for(let i=0;i<witness.length;i++)if(i!==root&&!sameBlockAst(actual[i],witness[i]))return
  const expectedRoot=clone(node),actualRoot=clone(actual[root]),a=targeted(expectedRoot,path),z=targeted(actualRoot,path)
  if(!a||!z)return
  const oldChildren=children(a),newChildren=children(z)
  if(ordered&&(oldChildren.length!==newChildren.length||
    newChildren.some((item,i)=>item.Type!=='NodeListItem'||item.Data!==g.items[i].marker)||
    data(a)?.Tight!==data(z)?.Tight))return
  const affected=ordered?[lo,hi] as const:undefined,movedStyle=ordered&&lo>0?undefined:style
  if(!neutral(a,movedStyle,affected)||!neutral(z,movedStyle,affected))return
  ;(a as {Children:AstJsonObject[]}).Children=order.map(i=>oldChildren[i])
  // Ordered-list siblings outside the move were compared without
  // neutralization. The complete root comparison still checks the
  // labels, checked state and descendants of every list.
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
  const a=mapListSource(old,raw,true),b=mapListSource(next,view,true)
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

/** Cheap visual eligibility from the revision-local witness. This never
 * parses or serializes Markdown, nor grants authority to write. */
export function canPreviewListItemTransfer(model:BlockModel,fromRoot:number,from:number,toRoot:number){
  const original=blockWitnesses(model)
  if(!original||![fromRoot,from,toRoot].every(Number.isSafeInteger)||fromRoot===toRoot)return false
  const s=model.blocks[fromRoot],d=model.blocks[toRoot]
  if(!s?.movable||!d?.movable||s.protected||d.protected||s.type!=='NodeList'||d.type!=='NodeList')return false
  // Crossing managed regions, identity-bearing source or unknown blocks is
  // not a move between independent ordinary lists.
  for(let i=Math.min(fromRoot,toRoot);i<=Math.max(fromRoot,toRoot);i++)if(!model.blocks[i].movable)return false
  const sn=original[fromRoot],dn=original[toRoot],members=children(sn),targets=children(dn)
  if(members.length<2||!members[from]||!targets.length||(data(sn)?.Typ??0)!==(data(dn)?.Typ??0)||
    data(sn)?.Tight!==data(dn)?.Tight)return false
  const own=members[from].Data,dest=targets[0].Data
  return typeof own==='string'&&typeof dest==='string'&&own.at(-1)===dest.at(-1)
}

/** Transfer a complete direct item across two independent root lists. The
 * original lists must survive. Every other root, child and heading remains
 * witnessed; no conversion, speculative nesting or DOM-to-source lookup. */
export function planListItemTransfer(model:BlockModel,fromRoot:number,from:number,toRoot:number,before:number,render:RenderAstJson){
  if(!Number.isSafeInteger(before)||!canPreviewListItemTransfer(model,fromRoot,from,toRoot))return
  const original=blockWitnesses(model)!,s=model.blocks[fromRoot],d=model.blocks[toRoot]
  const sn=original[fromRoot],dn=original[toRoot],sr=model.source.slice(s.start,s.end),dr=model.source.slice(d.start,d.end)
  const a=mapListSource(sn,sr,true),b=mapListSource(dn,dr,true)
  if(!a||!b||a.items.length<2||from<0||from>=a.items.length||before<0||before>b.items.length)return
  const item=a.items[from],target=b.items[0]
  if(/"Type":"NodeHeading"/.test(JSON.stringify(item.node))||item.indent!==target.indent||
    item.marker.at(-1)!==target.marker.at(-1)||item.pad!==target.pad)return
  const refs=(g:Group,raw:string)=>g.items.map((x,i)=>({x,raw,origin:i}))
  const aa=refs(a,sr),bb=refs(b,dr),[moved]=aa.splice(from,1);bb.splice(before,0,moved)
  function assemble(g:Group,raw:string,rows:typeof aa,gaps:string[]){
    const first=g.items[0],ordered=/^\d/.test(first.marker),start=Number.parseInt(first.marker,10)
    // Preserve authored repeated numbering; sequential numbering is adjusted
    // only if it was already sequential. Custom numbering stays untouched.
    const repeated=g.items.length>1&&g.items.every(x=>x.marker===first.marker)
    if(ordered&&(!/^(?:0|[1-9]\d*)[.)]$/.test(first.marker)||
        !repeated&&!g.items.every((x,i)=>x.marker===String(start+i)+first.marker.at(-1))))return
    const out:string[]=[]
    for(const [i,r] of rows.entries()){
      const v=r.x,mark=ordered?(repeated?first.marker:String(start+i)+first.marker.at(-1)):first.marker
      if(v.indent!==first.indent||v.pad!==first.pad||v.marker.at(-1)!==first.marker.at(-1)||mark.length!==v.marker.length)return
      const body=r.raw.slice(v.start,v.end),off=v.indent
      if(i)out.push(gaps[i-1])
      out.push(body.slice(0,off)+mark+body.slice(off+v.marker.length))
    }
    return raw.slice(0,first.start)+out.join('')+raw.slice(g.items.at(-1)!.end)
  }
  const gaps=(g:Group,raw:string)=>g.items.slice(1).map((x,i)=>raw.slice(g.items[i].end,x.start))
  const sg=gaps(a,sr),dg=gaps(b,dr)
  const validGap=(x:string)=>/^(?:\r?\n[ \t]*)*\r?\n$/.test(x)
  if(!sg.every(validGap)||!dg.every(validGap))return
  sg.splice(Math.min(from,sg.length-1),1)
  dg.splice(Math.min(before,dg.length),0,dg[Math.max(0,Math.min(before-1,dg.length-1))]??dr.match(/\r?\n/)?.[0]??model.source.match(/\r?\n/)?.[0]??'\n')
  const src=assemble(a,sr,aa,sg),dst=assemble(b,dr,bb,dg);if(src===undefined||dst===undefined)return
  const earlier=s.start<d.start?s:d,later=earlier===s?d:s,start=earlier.start,end=later.end
  const replacement=(earlier===s?src:dst)+model.source.slice(earlier.end,later.start)+(later===s?src:dst)
  const next=model.source.slice(0,start)+replacement+model.source.slice(end),actual=readBlockNodes(next,model.revision,render)
  if(!actual||actual.length!==original.length)return
  for(let i=0;i<actual.length;i++){
    if(i!==fromRoot&&i!==toRoot){if(!sameBlockAst(actual[i],original[i]))return;continue}
    const wanted=clone(original[i]),seen=clone(actual[i])
    if(wanted.Type!==seen.Type||data(wanted)?.Tight!==data(seen)?.Tight)return
    ;(wanted as {Children:AstJsonObject[]}).Children=(i===fromRoot?aa:bb).map(r=>clone(r.x.node))
    if(!neutral(wanted,undefined)||!neutral(seen,undefined)||!sameBlockAst(wanted,seen))return
  }
  return {ok:true as const,kind:'edit' as const,operation:'move' as const,baseText:model.source,baseRevision:model.revision,
    expectedText:next,start,end,replacement,selection:{first:toRoot,last:toRoot}}
}
