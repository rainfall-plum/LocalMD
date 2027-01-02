// Bounds come from the original Markdown (UTF-16, never rendered innerText).
// Parse proposed commands only for an explicit toolbar action; each command
// must preserve every unrelated AST subtree before it can reach the writer.
import {blockWitnesses,readBlockNodes,sameBlockAst,type BlockModel} from './block-model'
import {tableSlots} from './selection-table-slots'
import {planBlockTransaction,type BlockPlan,type BlockTarget} from './block-transaction'
import {mapListSource} from './list-item-move'
import type {AstJsonObject,RenderAstJson} from './ast-view'
type Edit=Extract<BlockPlan,{kind:'edit'}>
type ListGroup=NonNullable<ReturnType<typeof mapListSource>>
export type Pick={start:number;end:number;exactText?:boolean}
export type Conversion={id:'heading'|'inline'|'fence'|'fold'|'clear'|Exclude<BlockTarget,'h3'>;label:string;plan:Edit}

const kids=(v:AstJsonObject)=>Array.isArray(v.Children)?v.Children as AstJsonObject[]:[]
const nodeText=(s:string)=>({Type:'NodeText',Data:s})
const newEdit=(m:BlockModel,start:number,end:number,replacement:string):Edit=>({ok:true,kind:'edit',operation:'convert',baseText:m.source,baseRevision:m.revision,start,end,replacement,expectedText:m.source.slice(0,start)+replacement+m.source.slice(end),selection:null})
const nodesOf=(p:Edit,render:RenderAstJson)=>readBlockNodes(p.expectedText,p.baseRevision,render)
const boundary=(s:string,at:number)=>!(/^[\uDC00-\uDFFF]/.test(s.slice(at,at+1))&&/[\uD800-\uDBFF]$/.test(s.slice(at-1,at)))
const equal=(a:unknown,b:unknown)=>sameBlockAst(a,b)
const foldTitle='折叠标题'
const foldLabel='`lmd:toggle` '+foldTitle
// Read the title as AST, not by spotting the token in text or an HTML comment.
function isFoldTitle(node:AstJsonObject){
 const a=kids(node),span=a[0],token=span&&kids(span)
 return node.Type==='NodeParagraph'&&a.length===2&&span.Type==='NodeCodeSpan'&&token?.[1]?.Type==='NodeCodeSpanContent'&&token[1].Data==='lmd:toggle'&&equal(a[1],nodeText(' '+foldTitle))
}
function wrapperBody(node:AstJsonObject){
 const items=kids(node),li=items[0],body=li&&kids(li)
 return node.Type==='NodeList'&&items.length===1&&li.Type==='NodeListItem'&&['-','+','*'].includes(String(li.Data))&&body.length>=2&&isFoldTitle(body[0])?body.slice(1):undefined
}
function sameOutside(a:readonly AstJsonObject[],b:readonly AstJsonObject[],first:number,last:number){
 return b.length===a.length-(last-first)&&a.slice(0,first).every((node,i)=>equal(node,b[i]))&&a.slice(last+1).every((node,i)=>equal(node,b[first+1+i]))
}
function nl(s:string){return s.includes('\r\n')?'\r\n':'\n'}
function indent(s:string){return s.split(/(?<=\n)/).map(line=>line.trim()?'  '+line:line).join('')}
function fenceFor(s:string){return '`'.repeat(Math.max(2,...Array.from(s.matchAll(/`+/g),m=>m[0].length))+1)}
function inlinePlan(m:BlockModel,idx:number,start:number,end:number,render:RenderAstJson){
 const old=blockWitnesses(m)!,b=m.blocks[idx],n=old[idx],body=m.source.slice(b.start,b.end)
 let label=n,base=b.start,labelEnd=b.end
 if(n.Type==='NodeList'){
  const tree=mapListSource(n,body),group=tree&&deepestGroup(tree,start-base,end-base)
  const item=group?.items.find(x=>x.start<=start-base&&end-base<=x.end)
  if(!item)return
  const firstBreak=body.indexOf('\n',item.start)
  labelEnd=base+(firstBreak<0?item.end:Math.min(firstBreak,item.end))
  base+=item.start+item.indent+item.marker.length+item.pad.length
  label=kids(item.node)[0]
  if(start<base||end>labelEnd||!label)return
 }
 if(label.Type!=='NodeParagraph'||!equal(kids(label),[nodeText(m.source.slice(base,labelEnd))]))return
 const part=m.source.slice(start,end)
 if(!part.trim()||/[\r\n]/.test(part))return
 const ticks='`'.repeat(Math.max(0,...Array.from(part.matchAll(/`+/g),x=>x[0].length))+1)
 const pad=part[0]==='`'||part.at(-1)==='`'||(part[0]===' '&&part.at(-1)===' ')?' ':''
 const plan=newEdit(m,start,end,ticks+pad+part+pad+ticks),a=nodesOf(plan,render)
 if(!a||!sameOutside(old,a,idx,idx))return
 const changed=findCounterpart(n,label,a[idx]);if(changed?.Type!=='NodeParagraph')return
 if(!equal(replaceNode(n,label,changed),a[idx]))return
 const left=m.source.slice(base,start),right=m.source.slice(end,labelEnd),seq=kids(changed)
 const code=seq[left?1:0]
 if(seq.length!==Number(!!left)+Number(!!right)+1||left&&!equal(seq[0],nodeText(left))||right&&!equal(seq.at(-1),nodeText(right))||code?.Type!=='NodeCodeSpan'||!kids(code).some(c=>c.Type==='NodeCodeSpanContent'&&c.Data===part))return
 return plan
}
function deepestGroup(g:ListGroup,start:number,end:number):ListGroup|undefined{
 const i=g.items.find(x=>x.start<=start&&start<x.end),j=g.items.find(x=>x.start<end&&end<=x.end)
 if(!i||!j)return
 if(i===j)for(const child of i.children){const inner=deepestGroup(child,start,end);if(inner)return inner}
 // Starting within an unselected parent's child then ending in a different
 // branch would swallow that parent. Never expand across such a boundary.
 if(i.children.some(sub=>sub.items[0].start<=start))return
 return g
}
function replaceNode(node:AstJsonObject,target:AstJsonObject,withNode:AstJsonObject):AstJsonObject{
 if(node===target)return withNode
 if(!Array.isArray(node.Children))return node
 const nested=kids(node).map(n=>replaceNode(n,target,withNode))
 return {...node,Children:nested}
}
function findCounterpart(root:AstJsonObject,target:AstJsonObject,other:AstJsonObject):AstJsonObject|undefined{
 if(root===target)return other
 const rows=kids(root),rows2=kids(other)
 for(let i=0;i<rows.length;i++){const n=rows2[i]&&findCounterpart(rows[i],target,rows2[i]);if(n)return n}
}
function listFold(m:BlockModel,idx:number,start:number,end:number,render:RenderAstJson){
 const b=m.blocks[idx],old=blockWitnesses(m)!,node=old[idx],raw=m.source.slice(b.start,b.end)
 const map=mapListSource(node,raw),group=map&&deepestGroup(map,start-b.start,end-b.start)
 if(!group)return map&&nestedMixedFold(m,idx,map,start-b.start,end-b.start,render)
 const first=group.items.findIndex(x=>x.start<=start-b.start&&start-b.start<x.end)
 const last=group.items.findIndex(x=>x.start<end-b.start&&end-b.start<=x.end)
 if(first<0||last<first)return
 const low=group.items[first],high=group.items[last]
 if(first===last&&(start-b.start>low.start+low.indent+low.marker.length+low.pad.length||end-b.start<high.end))return
 // Do not take a branch which wasn't included in the selection. A rich
 // "end of item" point already accounts for the item's final descendant.
 if(high.children.some(c=>c.items.at(-1)!.end>end-b.start))return
 const all=first===0&&last===group.items.length-1,bullet=/^[-*+]$/.test(low.marker)?low.marker:'-'
 if(!all&&(/^\d/.test(low.marker)||Number((group.node.ListData as {Typ?:number})?.Typ)===3))
  return splitGroupFold(m,idx,group,first,last,render)
 const at=b.start+low.start,stop=b.start+high.end,chunk=m.source.slice(at,stop)
 const p=newEdit(m,at,stop,' '.repeat(low.indent)+bullet+' '+foldLabel+nl(raw)+(/^\d/.test(low.marker)&&Number.parseInt(low.marker)!==1?nl(raw):'')+indent(chunk))
 const after=nodesOf(p,render)
 if(!after||!sameOutside(old,after,idx,idx))return
 const changed=findCounterpart(node,group.node,after[idx]);if(!changed)return
 const members=kids(group.node),rows=kids(changed)
 if(all){
  const nested=wrapperBody(changed)
  if(nested?.length!==1||!equal(nested[0],group.node))return
 }else{
  const wrapping=rows[first],parts=wrapping&&kids(wrapping)
  if(!parts||parts.length!==2||!isFoldTitle(parts[0])||parts[1].Type!=='NodeList'||!equal(kids(parts[1]),members.slice(first,last+1)))return
  if(!equal(changed,{...group.node,Children:[...members.slice(0,first),wrapping,...members.slice(last+1)]}))return
 }
 if(!equal(replaceNode(node,group.node,changed),after[idx]))return
 return p
}
// A split list keeps the authored ordinals, labels, checkbox state and all
// descendants. Its new first-item metadata and loose/tight layout may differ,
// because it is now a separate Markdown list with a different first item.
type Part={text:string;check:(actual:AstJsonObject)=>boolean}
function own(n:AstJsonObject){
 const data:Record<string,unknown>={...n};delete data.Children
 if(data.ListData&&['NodeList','NodeListItem'].includes(String(n.Type))){
  const list={...data.ListData as Record<string,unknown>}
  delete list.Tight
  data.ListData=list
 }
 return data
}
function directItem(n:AstJsonObject,a:AstJsonObject){return equal(own(n),own(a))&&equal(kids(n),kids(a))}
function listPart(group:ListGroup,first:number,last:number,raw:string):Part|undefined{
 const items=group.items.slice(first,last+1),firstItem=items[0],lastItem=items.at(-1)
 if(!firstItem||!lastItem)return
 let text=raw.slice(firstItem.start,lastItem.end),members=items.map(x=>x.node)
 // The first nested OL may carry LocalMD's list-wide numbering style. A
 // new group starts at the same authored ordinal with that same style.
 // Copy the exact verified style marker to its new first item, not the text.
 const style=raw.slice(group.items[0].start,raw.indexOf('\n',group.items[0].start)<0?group.items[0].end:raw.indexOf('\n',group.items[0].start)).match(/ <!-- localmd:ol:[1ai] -->$/)?.[0]
 if(style&&first>0){
  const lineEnd=text.indexOf('\n'),at=lineEnd===-1?text.length:lineEnd
  const label=kids(firstItem.node)[0],seq=label&&kids(label)
  if(label?.Type!=='NodeParagraph'||!seq?.length||/\s$/.test(text.slice(0,at))||seq.some(n=>n.Type==='NodeInlineHTML'))return
  const last=seq.at(-1),copy=seq.slice()
  if(last?.Type==='NodeText'&&typeof last.Data==='string')copy[copy.length-1]=nodeText(last.Data+' ')
  else copy.push(nodeText(' '))
  copy.push({Type:'NodeInlineHTML',Data:style.slice(1)})
  members=[{...firstItem.node,Children:[{...label,Children:copy},...kids(firstItem.node).slice(1)]},...members.slice(1)]
  text=text.slice(0,at)+style+text.slice(at)
 }
 // Num is Lute's computed display ordinal, not the authored marker.
 // A split starts counting at its first surviving item's authored Start.
 // Data/Start/Marker and each descendant remain exact, including repeated 1.
 if(/^\d/.test(firstItem.marker)){
  const base=Number.parseInt(firstItem.marker,10)
  members=members.map((n,i)=>({...n,ListData:{...n.ListData as AstJsonObject,Num:base+i}}))
 }
 const data=own(members[0]).ListData
 return {text,check:actual=>actual.Type==='NodeList'&&equal(own(actual).ListData,data)&&
  kids(actual).length===members.length&&kids(actual).every((n,i)=>directItem(members[i],n))}
}
const exactPart=(text:string,node:AstJsonObject):Part=>({text,check:n=>equal(node,n)})
function wrapParts(parts:Part[],bullet:string,level:number,raw:string):Part{
 // Separating sibling list roots with a blank line also permits an ordered
 // child starting at an authored ordinal above 1 to remain a real list.
 const join=nl(raw),tight=parts.length===1&&/^ *[-+*] /.test(parts[0].text)
 return {text:' '.repeat(level)+bullet+' '+foldLabel+join+(tight?'':join)+indent(parts.map(p=>p.text).join(join+join)),
  check:node=>{
   const body=wrapperBody(node),li=kids(node)[0]
   return li?.Data===bullet&&body?.length===parts.length&&body.every((n,i)=>parts[i].check(n))
  }}
}
function checkSplice(before:readonly AstJsonObject[],after:readonly AstJsonObject[],first:number,last:number,parts:Part[]){
 return after.length===before.length-(last-first+1)+parts.length&&before.slice(0,first).every((n,i)=>equal(n,after[i]))&&
  parts.every((p,i)=>p.check(after[first+i]))&&before.slice(last+1).every((n,i)=>equal(n,after[first+parts.length+i]))
}
function pathTo(nodes:readonly AstJsonObject[],target:AstJsonObject):number[]|undefined{
 for(let i=0;i<nodes.length;i++){
  if(nodes[i]===target)return [i]
  const p=pathTo(kids(nodes[i]),target);if(p)return [i,...p]
 }
}
// Compare exactly the sibling splice inside a revision-owned container.
// Only its ancestor lists can change their local Tight presentation flag.
function nestedSplice(before:readonly AstJsonObject[],after:readonly AstJsonObject[],path:number[],parts:Part[],last=path.at(-1)!):boolean{
 const [i,...rest]=path
 if(!rest.length)return checkSplice(before,after,i,last,parts)
 return before.length===after.length&&before.every((n,k)=>k===i?
  equal(own(n),own(after[k]))&&nestedSplice(kids(n),kids(after[k]),rest,parts,last):equal(n,after[k]))
}
function splitGroupFold(m:BlockModel,idx:number,g:ListGroup,first:number,last:number,render:RenderAstJson){
 const b=m.blocks[idx],root=blockWitnesses(m)!,node=root[idx],raw=m.source.slice(b.start,b.end)
 const selected=listPart(g,first,last,raw),before=first?listPart(g,0,first-1,raw):undefined,after=last+1<g.items.length?listPart(g,last+1,g.items.length-1,raw):undefined
 if(!selected||first&&!before||last+1<g.items.length&&!after)return
 const path=pathTo(root,g.node);if(!path)return
 const parts=[...(before?[before]:[]),wrapParts([selected],'-',g.items[first].indent,raw),...(after?[after]:[])]
 const lo=g.items[0].start,hi=g.items.at(-1)!.end
 // The affected root is the normalization budget for this edit (a split
 // child list can make its containing parent loose). Unrelated roots retain
 // their exact bytes and AST.
 const replacement=raw.slice(0,lo)+parts.map(p=>p.text).join(nl(raw)+nl(raw))+raw.slice(hi)
 const plan=newEdit(m,b.start,b.end,replacement),actual=nodesOf(plan,render)
 if(actual&&nestedSplice(root,actual,path,parts))return plan
}
function startOwner(groups:ListGroup[],at:number):{groups:ListGroup[];g:number;i:number}|undefined{
 for(let g=0;g<groups.length;g++){
  const i=groups[g].items.findIndex(x=>x.start<=at&&at<x.end)
  if(i<0)continue
  return startOwner(groups[g].items[i].children,at)??{groups,g,i}
 }
}
// Nested ordered and unordered groups can be siblings of the SAME list
// item. This splice never ascends out of an unselected parent branch.
function nestedMixedFold(m:BlockModel,idx:number,tree:ListGroup,start:number,end:number,render:RenderAstJson){
 const owner=startOwner([tree],start)
 if(!owner)return
 const {groups,g,i}=owner,h=groups.findIndex(q=>q.items[0].start<end&&end<=q.items.at(-1)!.end)
 if(h<=g)return
 const last=groups[h].items.findIndex(x=>x.start<end&&end<=x.end)
 if(last<0||groups[h].items[last].children.some(c=>c.items.at(-1)!.end>end))return
 const b=m.blocks[idx],nodes=blockWitnesses(m)!,raw=m.source.slice(b.start,b.end)
 const path=pathTo(nodes,groups[g].node),tail=pathTo(nodes,groups[h].node)
 if(!path||!tail||!equal(path.slice(0,-1),tail.slice(0,-1))||tail.at(-1)!-path.at(-1)!!==h-g)return
 const before=i?listPart(groups[g],0,i-1,raw):undefined
 const after=last+1<groups[h].items.length?listPart(groups[h],last+1,groups[h].items.length-1,raw):undefined
 if(i&&!before||last+1<groups[h].items.length&&!after)return
 const parts:Part[]=[]
 for(let k=g;k<=h;k++){
  const part=listPart(groups[k],k===g?i:0,k===h?last:groups[k].items.length-1,raw)
  if(!part)return
  parts.push(part)
 }
 const adjacent=[before?.text??groups[g-1]?.items[0].marker??'',after?.text??groups[h+1]?.items[0].marker??'']
 const bullet=['-','+','*'].find(mark=>!adjacent.some(s=>s.trimStart()===mark||s.trimStart().startsWith(mark+' ')))!
 const wrapped=wrapParts(parts,bullet,groups[g].items[0].indent,raw)
 const result=[...(before?[before]:[]),wrapped,...(after?[after]:[])]
 const lo=groups[g].items[0].start,hi=groups[h].items.at(-1)!.end
 const plan=newEdit(m,b.start,b.end,raw.slice(0,lo)+result.map(p=>p.text).join(nl(raw)+nl(raw))+raw.slice(hi)),actual=nodesOf(plan,render)
 if(actual&&nestedSplice(nodes,actual,path,result,tail.at(-1)))return plan
}
function rootListPart(m:BlockModel,idx:number,point:number,end:boolean){
 const b=m.blocks[idx],n=blockWitnesses(m)![idx],raw=m.source.slice(b.start,b.end),g=mapListSource(n,raw)
 if(!g)return
 const i=g.items.findIndex(x=>end?x.start<point-b.start&&point-b.start<=x.end:x.start<=point-b.start&&point-b.start<x.end)
 const row=g.items[i];if(!row)return
 // A selection beginning inside another item's child is not permission to
 // move that unselected ancestor. An endpoint may not capture a later
 // unselected branch.
 if(end?row.children.some(c=>c.items.at(-1)!.end>point-b.start):row.children.some(c=>c.items[0].start<=point-b.start))return
 const selected=listPart(g,end?0:i,end?i:g.items.length-1,raw)
 const rest=end?(i+1<g.items.length?listPart(g,i+1,g.items.length-1,raw):undefined):(i>0?listPart(g,0,i-1,raw):undefined)
 if(!selected||((end?i+1<g.items.length:i>0)&&!rest))return
 return {selected,rest,indent:row.indent,marker:row.marker}
}
function multiRootFold(m:BlockModel,first:number,last:number,start:number,end:number,render:RenderAstJson){
 const nodes=blockWitnesses(m)!,a=m.blocks[first],b=m.blocks[last],raw=m.source
 const parts:Part[]=[]
 let before:Part|undefined,after:Part|undefined
 for(let i=first;i<=last;i++){
  const block=m.blocks[i],source=raw.slice(block.start,block.end),node=nodes[i]
  if(node.Type==='NodeList'&&(i===first||i===last)){
   const p=rootListPart(m,i,i===first?start:end,i===last);if(!p||p.indent!==0)return
   parts.push(p.selected)
   if(i===first)before=p.rest;else after=p.rest
  }else{
   if(i===first&&start!==block.start||i===last&&end!==block.end)return
   parts.push(exactPart(source,node))
  }
 }
 // A different bullet from both adjoining lists avoids accidental merging.
 const adjacent=[before?.text??(first>0?raw.slice(m.blocks[first-1].start,m.blocks[first-1].end):''),
   after?.text??(last+1<m.blocks.length?raw.slice(m.blocks[last+1].start,m.blocks[last+1].end):'')]
 const bullet=['-','+','*'].find(mark=>!adjacent.some(s=>s.startsWith(mark+' ')))!
 const wrapped=wrapParts(parts,bullet,0,raw),result=[...(before?[before]:[]),wrapped,...(after?[after]:[])]
 const plan=newEdit(m,a.start,b.end,result.map(p=>p.text).join(nl(raw)+nl(raw))),actual=nodesOf(plan,render)
 if(actual&&checkSplice(nodes,actual,first,last,result))return plan
}
export function selectionConversions(m:BlockModel,pick:Pick,render:RenderAstJson,scope:'all'|'toolbar'|'typeExtras'='all',only?:Conversion['id']):Conversion[]{
 const nodes=blockWitnesses(m),{source,blocks}=m
 let {start,end}=pick
 if(!nodes||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>source.length||end<=start||!boundary(source,start)||!boundary(source,end))return []
 // Keyboard selection of whole source lines often includes the next LF.
 while(end>start&&/[\r\n]/.test(source[end-1]))end--
 while(start<end&&/[\r\n]/.test(source[start]))start++
 const first=blocks.findIndex(b=>start>=b.start&&start<b.end),last=blocks.findIndex(b=>end>b.start&&end<=b.end)
 if(first<0||last<first)return []
 // The movable flag is a whole-root AST proof, not permission to rewrite
 // fold markers: listFold must also prove the exact wrapped child subtrees.
 const protectedRun=blocks.slice(first,last+1).some(b=>b.protected)
 const foldInsideVerifiedList=blocks.slice(first,last+1).every(b=>!b.protected||b.type==='NodeList'&&b.movable)
 if(protectedRun&&!foldInsideVerifiedList)return []
 const out:Conversion[]=[],a=blocks[first],b=blocks[last],run=nodes.slice(first,last+1),all=run.every(n=>n.Type==='NodeParagraph')
 const whole=start===a.start&&end===b.end,selected=source.slice(start,end)
 if(first===last||whole){
  if((!only||only==='heading')&&scope!=='toolbar'&&(all||first===last&&nodes[first].Type==='NodeHeading')){
   const h=planBlockTransaction(m,{first,last},{type:'convert',to:'h3'},render)
   if(h.ok&&h.kind==='edit')out.push({id:'heading',label:'段落转为三级标题',plan:h})
  }
  if(scope!=='typeExtras')for(const [to,label] of [['ordered','转为有序列表'],['bullet','转为无序列表']] as const){
   if(only&&only!==to)continue
   const p=planBlockTransaction(m,{first,last},{type:'convert',to},render)
   if(p.ok&&p.kind==='edit')out.push({id:to,label,plan:p})
  }
 }
 if((!only||only==='inline')&&scope!=='typeExtras'&&first===last&&!protectedRun&&pick.exactText!==false&&(all||nodes[first].Type==='NodeList')){
  const p=inlinePlan(m,first,start,end,render)
  if(p)out.push({id:'inline',label:'转为行内代码',plan:p})
 }
 if((!only||only==='fence')&&scope!=='toolbar'&&all){
  // For a partial fenced selection, keep both unselected text fragments as
  // independent paragraphs. This applies only to plain, exactly mapped text.
  const plainEnds=[first,last].every(i=>equal(kids(nodes[i]),[nodeText(source.slice(blocks[i].start,blocks[i].end))]))
  if(whole||plainEnds){
   const left=source.slice(a.start,start),right=source.slice(end,b.end),join=nl(source),fence=fenceFor(selected)
   const expected=(l:string)=>({Type:'NodeParagraph',Children:[nodeText(l)]})
   const before=left?left+join+join:'',after=right?join+join+right:''
   const p=newEdit(m,a.start,b.end,before+fence+'txt'+join+selected+join+fence+after)
   const parsed=nodesOf(p,render)
   const at=first+(left?1:0),code=parsed?.[at]
   if(parsed&&code?.Type==='NodeCodeBlock'&&code.CodeBlockInfo==='dHh0'&&kids(code).some(n=>n.Type==='NodeCodeBlockCode'&&n.Data===selected.replaceAll('\r\n','\n')+'\n')&&
     equal(parsed,[...nodes.slice(0,first),...(left?[expected(left)]:[]),code,...(right?[expected(right)]:[]),...nodes.slice(last+1)]))
     out.push({id:'fence',label:'转为代码块 · txt',plan:p})
  }
 }
 if(scope==='typeExtras'||only&&only!=='fold')return out
 let fold:Edit|undefined
 if(first===last&&nodes[first].Type==='NodeList')fold=listFold(m,first,start,end,render)
 else if(run.every(n=>n.Type==='NodeParagraph'||n.Type==='NodeList')){
  fold=multiRootFold(m,first,last,start,end,render)
 }
 if(fold)out.push({id:'fold',label:run.some(n=>n.Type==='NodeList')?'收进折叠列表（整项）':'收进一个折叠列表',plan:fold})
 return out
}

// The type submenu extends the existing H3 command using the very same
// block conversion witness. Only independent, proven whole-root operations
// are offered; a multi-item or nested list is not flattened into a heading.
export function selectionBlockTypes(m:BlockModel,pick:Pick,render:RenderAstJson,planned?:readonly Conversion[],firstOnly=false,only?:Conversion['id']):Conversion[]{
 const conversions=(planned??selectionConversions(m,pick,render)).filter(c=>c.id!=='inline')
 if(firstOnly&&conversions.length)return conversions.slice(0,1)
 let {start,end}=pick
 while(start<end&&/[\r\n]/.test(m.source[start]))start++
 while(end>start&&/[\r\n]/.test(m.source[end-1]))end--
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>m.source.length||end<=start||!boundary(m.source,start)||!boundary(m.source,end))return conversions
 const first=m.blocks.findIndex(b=>start>=b.start&&start<b.end),last=m.blocks.findIndex(b=>end>b.start&&end<=b.end)
 if(first<0||last<first||(first!==last&&(start!==m.blocks[first].start||end!==m.blocks[last].end)))return conversions
 const targets:readonly [BlockTarget,string][]=[['paragraph','正文'],['h1','一级标题'],['h2','二级标题'],['h3','三级标题'],['h4','四级标题'],['h5','五级标题'],['h6','六级标题'],['bullet','无序列表'],['ordered','有序列表'],['quote','引用']]
 for(const [target,label] of targets){
  const id=target==='h3'?'heading':target
  if(only&&only!==id||conversions.some(c=>c.id===id))continue
  const p=planBlockTransaction(m,{first,last},{type:'convert',to:target},render)
  if(p.ok&&p.kind==='edit'){conversions.push({id,label:'转为'+label,plan:p});if(firstOnly)return conversions}
 }
 const order=['paragraph','h1','h2','heading','h4','h5','h6','bullet','ordered','quote','fence','fold']
 return conversions.sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id))
}
// Only a deliberately requested fold may introduce a loose-list separator
// to represent the new subtree. Every nonblank line must survive verbatim,
// the complete Lute structure must be equal, and the projection may change
// no bytes outside this transaction's already proven replacement window.
export function proveSelectionFoldProjection(plan:Edit,view:string,render:RenderAstJson){
 const expected=plan.expectedText
 if(expected===view)return true
 if(!plan.replacement.includes(foldLabel))return false
 const prefix=expected.slice(0,plan.start),suffix=expected.slice(plan.start+plan.replacement.length)
 if(!view.startsWith(prefix)||!view.endsWith(suffix)||view.length<prefix.length+suffix.length)return false
 const rendered=view.slice(prefix.length,view.length-suffix.length),rows=(s:string)=>s.split('\n').filter(line=>line.trim()!=='')
 const boundaryGaps=(s:string)=>[s.match(/^(?:[ \t]*\r?\n)*/)?.[0],s.match(/(?:\r?\n[ \t]*)*$/)?.[0]]
 if(!equal(boundaryGaps(plan.replacement),boundaryGaps(rendered))||!equal(rows(plan.replacement),rows(rendered)))return false
 const sourceAst=readBlockNodes(expected,plan.baseRevision,render),viewAst=readBlockNodes(view,plan.baseRevision,render)
 return !!sourceAst&&!!viewAst&&equal(sourceAst,viewAst)
}

// A clear-format command is an exact, revision-owned paragraph edit.
// Reconstruct only simple inline nodes from the pinned AST, and require the
// reconstructed source to match the actual Markdown before touching it.
// Unknown markup, media, containers and ambiguous delimiters fail closed.
type ClearNode={raw:string;text:string;open:string;close:string;children:ClearNode[];mark:string}
function clearNode(n:AstJsonObject,escapes=false):ClearNode|undefined{
 const c=kids(n),data=(v:AstJsonObject)=>typeof v.Data==='string'?v.Data:undefined
 if((n.Type==='NodeText'||n.Type==='NodeLinkText')&&typeof n.Data==='string'&&!/[\r\n]/.test(n.Data))return {raw:n.Data,text:n.Data,open:'',close:'',children:[],mark:''}
 if(escapes&&n.Type==='NodeBackslash'&&c.length===1&&c[0].Type==='NodeBackslashContent'){
  const text=data(c[0])
  if(!text||text.length!==1||!isMarkdownEscapePunctuation(text))return
  // One immutable punctuation glyph, two literal source code units.
  // Treat its escape prefix as an opaque wrapper: subsequent B/I/S
  // delimiters must be outside it, never between slash and glyph.
  return {raw:'\\'+text,text,open:'\\',close:'',children:[{raw:text,text,open:'',close:'',children:[],mark:''}],mark:'NodeBackslash:\\:'}
 }
 let open:string|undefined,close:string|undefined,inner:ClearNode[]=[]
 if(['NodeStrong','NodeEmphasis','NodeStrikethrough'].includes(String(n.Type))){
  if(c.length<3)return
  open=data(c[0]);close=data(c.at(-1)!)
  if(!open||!close||open!==close||!/^([*_]{1,2}|~{1,2})$/.test(open))return
  for(const child of c.slice(1,-1)){const v=clearNode(child,escapes);if(!v)return;inner.push(v)}
 }else if(n.Type==='NodeCodeSpan'&&c.length===3&&c[1].Type==='NodeCodeSpanContent'){
  open=data(c[0]);close=data(c[2]);const text=data(c[1])
  if(!open||open!==close||!text||/[\r\n]/.test(text))return
  inner=[{raw:text,text,open:'',close:'',children:[],mark:''}]
 }else if(n.Type==='NodeLink'&&c.length>=6&&c[0].Type==='NodeOpenBracket'){
  const stop=c.findIndex(x=>x.Type==='NodeCloseBracket')
  const suffix=c.slice(stop)
  // Literal inline links only. The exact suffix witnesses the destination;
  // references/autolinks/title syntax are left to their existing adapters.
  if(stop<2||suffix.length!==4||suffix[1].Type!=='NodeOpenParen'||suffix[2].Type!=='NodeLinkDest'||suffix[3].Type!=='NodeCloseParen'||suffix.some(x=>data(x)===undefined))return
  for(const child of c.slice(1,stop)){const v=clearNode(child,escapes);if(!v||!v.text)return;inner.push(v)}
  if(inner.some(x=>x.mark.startsWith('NodeLink:')))return
  open=data(c[0]);close=suffix.map(x=>data(x)).join('')
 }else return
 if(open===undefined||close===undefined)return
 return {raw:open+inner.map(x=>x.raw).join('')+close,text:inner.map(x=>x.text).join(''),open,close,children:inner,mark:String(n.Type)+':'+open+':'+close}
}
export function isMarkdownEscapePunctuation(value:string){
 const c=value.charCodeAt(0)
 return value.length===1&&(c>=33&&c<=47||c>=58&&c<=64||c>=91&&c<=96||c>=123&&c<=126)
}
function clearNodes(n:AstJsonObject,escapes=false):ClearNode[]|undefined{
 if(n.Type!=='NodeParagraph')return
 const out:ClearNode[]=[]
 for(const c of kids(n)){const item=clearNode(c,escapes);if(!item)return;out.push(item)}
 return out
}
function clearSignature(list:ClearNode[],path:string[]=[],out:{char:string;marks:string[]}[]=[]){
 for(const n of list){if(n.mark)clearSignature(n.children,[...path,n.mark],out)
 else for(let j=0;j<n.text.length;j++)out.push({char:n.text[j],marks:path})}
 return out
}
function clearSlice(list:ClearNode[],a:number,b:number,plain:boolean):string{
 let at=0,out=''
 for(const n of list){
  const x=Math.max(0,a-at),y=Math.min(n.text.length,b-at);at+=n.text.length
  if(x>=y)continue
  if(!plain&&x===0&&y===n.text.length){out+=n.raw;continue}
  if(!n.mark)out+=n.text.slice(x,y)
  else if(plain)out+=n.text.slice(x,y)
  else out+=n.open+clearSlice(n.children,x,y,false)+n.close
 }
 return out
}
// Map source offsets to visible UTF-16 positions without searching for labels.
function clearOffsets(list:ClearNode[],a:number,b:number){
 let raw=0,visible=0,start:number|undefined,end:number|undefined
 const walk=(xs:ClearNode[])=>{for(const x of xs){
  if(x.mark){raw+=x.open.length;walk(x.children);raw+=x.close.length}
  else{for(let i=0;i<x.text.length;i++){if(raw>=a&&raw<b){start??=visible;end=visible+1}raw++;visible++}}
 }}
 walk(list);return start===undefined||end===undefined?undefined:{start,end}
}
export function selectionClearFormat(m:BlockModel,index:number,pick:Pick,render:RenderAstJson,observed?:string):Conversion|undefined{
 const blocks=blockWitnesses(m),block=m.blocks[index],node=blocks?.[index]
 if(!blocks||!block||!node||block.protected)return
 const list=clearNodes(node);if(!list)return
 if(observed===undefined&&!exactInlineSelection(list,pick.start-block.start,pick.end-block.start,0,true))return
 const raw=m.source.slice(block.start,block.end),text=list.map(x=>x.text).join('')
 if(list.map(x=>x.raw).join('')!==raw||text.length>4096)return
 const range=observed===undefined?clearOffsets(list,pick.start-block.start,pick.end-block.start):observed===text?pick:undefined
 if(!range)return
 const {start,end}=range
 if(start<0||end>text.length||start>=end||!boundary(text,start)||!boundary(text,end))return
 const sig=clearSignature(list)
 if(!sig.slice(start,end).some(x=>x.marks.length))return
 const opaque=opaqueNodes(node),survivors:AstJsonObject[]=[];let at=0,ordinal=0,safe=true
 function covers(xs:ClearNode[]){for(const n of xs){
  if(isOpaqueMark(n)){
   const old=opaque[ordinal++],endOfNode=at+n.text.length
   if(!old||at<end&&start<endOfNode&&(start>at||end<endOfNode)){safe=false;return}
   if(end<=at||endOfNode<=start)survivors.push(old)
   at=endOfNode
  }else if(n.mark)covers(n.children);else at+=n.text.length
 }}
 covers(list);if(!safe||opaque.length!==ordinal)return
 const replacement=clearSlice(list,0,start,false)+clearSlice(list,start,end,true)+clearSlice(list,end,text.length,false)
 const plan=newEdit(m,block.start,block.end,replacement),after=nodesOf(plan,render)
 if(!after||!sameOutside(blocks,after,index,index))return
 const next=clearNodes(after[index]);if(!next)return
 const expected=sig.map((v,i)=>i>=start&&i<end?{char:v.char,marks:[]}:v)
 if(!equal(clearSignature(next),expected)||!equal(opaqueNodes(after[index]),survivors))return
 return {id:'clear',label:'清除格式',plan}
}
// One line of visible inline content has its own owner. A list marker is
// structure, never part of that line's text range. Keep repeated labels
// distinct by (proved root, preorder list-item ordinal), not a text search.
export type InlineRowPick={index:number;item:number;cell?:{row:number;column:number};path?:number[];start:number;end:number;observed?:string;observedLF?:string;observedBreaks?:string;observedEscapes?:readonly {at:number;char:string}[];startLF?:number;endLF?:number;paragraphOrdinal?:number;paragraphCount?:number}
export type RowAction='bold'|'italic'|'strike'|'clear'
type Row={node:AstJsonObject;from:number;to:number;tree:ClearNode[];visible:string;prefix:AstJsonObject[];taskBodyStart?:1;slot:number;kind:'paragraph'|'heading'|'list'|'cell'|'quote';cell?:{row:number;column:number;alignment:string};path?:number[];item?:number;paragraphOrdinal?:number;paragraphCount?:number;continuation?:{segments:Row[];breaks:AstJsonObject[]}}
type RowPart={row:Row;a:number;b:number;index:number;item:number}
const rowMarker={bold:'**',italic:'*',strike:'~~'}
const rowKind={bold:'NodeStrong',italic:'NodeEmphasis',strike:'NodeStrikethrough'}
const rowCache=new WeakMap<BlockModel,Map<number,ReturnType<typeof makeRows>>>()
const continuationCache=new WeakMap<BlockModel,Map<number,ReturnType<typeof makeRows>>>()
const escapeCache=new WeakMap<BlockModel,Map<number,ReturnType<typeof makeRows>>>()
const continuedEscapeCache=new WeakMap<BlockModel,Map<number,ReturnType<typeof makeRows>>>()
const narrowInlineCache=new WeakMap<BlockModel,Map<number,ReturnType<typeof makeRows>>>()
// An absent editable row is not automatically an absent target. Record the
// already-proved one-line list owner only when its whole inline tree can be
// frozen, and leave all *touched* unknown owners unsupported.
const frozenRowSpans=new WeakMap<(Row|undefined)[],Map<number,{from:number;to:number}>>()
function noInlineBreak(n:AstJsonObject):boolean{
 return n.Type!=='NodeSoftBreak'&&n.Type!=='NodeHardBreak'&&
  !(typeof n.Data==='string'&&/[\r\n]/.test(n.Data))&&kids(n).every(noInlineBreak)
}
// The opt-in cache cannot widen structural operators or the existing
// one-line path. Future paragraph ordinals/hard-break proofs can be added
// to this owner separately without confusing physical lines with LI slots.
function labelRows(m:BlockModel,index:number,continuations=false,escapes=false,narrowInline=false){
 const store=narrowInline?narrowInlineCache:escapes?(continuations?continuedEscapeCache:escapeCache):(continuations?continuationCache:rowCache)
 let cache=store.get(m)
 if(!cache){cache=new Map();store.set(m,cache)}
 if(!cache.has(index))cache.set(index,makeRows(m,index,continuations,escapes,narrowInline))
 return cache.get(index)
}
function splitPhysicalParagraph(node:AstJsonObject):{segments:AstJsonObject[];breaks:AstJsonObject[]}|undefined{
 const segments:AstJsonObject[]=[],breaks:AstJsonObject[]=[]
 let content:AstJsonObject[]=[]
 const push=()=>{if(!content.length)return false;segments.push({Type:'NodeParagraph',Children:content});content=[];return true}
 for(const child of kids(node)){
  if(child.Type==='NodeSoftBreak'||child.Type==='NodeHardBreak'){
   if(child.Data!=='\n'||!push())return
   breaks.push(child)
  }else content.push(child)
 }
 return push()&&segments.length===breaks.length+1?{segments,breaks}:undefined
}
function makeRows(m:BlockModel,index:number,continuations=false,escapes=false,narrowInline=false):(Row|undefined)[]|undefined{
 const block=m.blocks[index],root=blockWitnesses(m)?.[index]
 if(!block||!root||block.protected)return
 const raw=m.source.slice(block.start,block.end)
 function label(node:AstJsonObject|undefined,from:number,end:number,kind:Row['kind'],slot:number,cell?:Row['cell']):Row|undefined{
  if(!node)return
  const c=kids(node),marker=kind==='heading'?'NodeHeadingC8hMarker':kind==='list'?'NodeTaskListItemMarker':''
  const prefix=marker&&c[0]?.Type===marker?[c[0]]:[]
  if(prefix.length){
   const spelling=prefix[0].Data
   if(typeof spelling!=='string'||!m.source.startsWith(spelling,from))return
   from+=spelling.length
  }
  const tree=clearNodes({Type:'NodeParagraph',Children:c.slice(prefix.length)},escapes)
  if(!tree||tree.map(x=>x.raw).join('')!==m.source.slice(from,end))return
  // Preserve the legacy visible and raw coordinates (including the task's
  // separator). Only the syntax-proved first ASCII space is not editable
  // body content; any additional author space still belongs to the body.
  const taskBodyStart=kind==='list'&&prefix[0]?.Type==='NodeTaskListItemMarker'&&
   typeof prefix[0].Data==='string'&&/^\[[ xX]\]$/.test(prefix[0].Data)&&
   c[1]?.Type==='NodeText'&&typeof c[1].Data==='string'&&c[1].Data.startsWith(' ')&&
   m.source[from]===' '?1 as const:undefined
  return {node,tree,from,to:end,visible:tree.map(x=>x.text).join(''),prefix,kind,slot,cell,taskBodyStart}
 }
 // Top-level paragraphs and explicit quote labels may reuse the list
 // continuation witness only for direct soft LF nodes. No lazy prefix,
 // nested break, authored edge-space normalization or inferred line split.
 function directSoft(node:AstJsonObject){
  const split=splitPhysicalParagraph(node)
  return split&&split.breaks.length>0&&split.breaks.every(n=>n.Type==='NodeSoftBreak')&&
   split.segments.length<=128&&split.segments.every(noInlineBreak)?split:undefined
 }
 function softRow(node:AstJsonObject,soft:NonNullable<ReturnType<typeof directSoft>>,spans:readonly {from:number;to:number}[],kind:'paragraph'|'quote',slot:number,path?:number[]):Row|undefined{
  if(soft.segments.length!==spans.length)return
  const segments:Row[]=[]
  for(let i=0;i<spans.length;i++){
   const {from,to}=spans[i]
   if(from>=to||/^[ \t]|[ \t]$|[\r\n]/.test(m.source.slice(from,to)))return
   const v=label(soft.segments[i],from,to,kind,slot)
   if(!v||!v.visible.length)return
   segments.push(v)
  }
  return {node,from:spans[0].from,to:spans.at(-1)!.to,tree:segments.flatMap(v=>v.tree),
   visible:segments.map(v=>v.visible).join(''),prefix:[],kind,slot,path,
   continuation:{segments,breaks:soft.breaks}}
 }
 if(root.Type==='NodeParagraph'){
  const row=label(root,block.start,block.end,'paragraph',0)
  if(row||!continuations||raw.includes('\r'))return [row]
  const soft=directSoft(root);if(!soft)return [row]
  let from=block.start
  const spans=raw.split('\n').map(line=>{const span={from,to:from+line.length};from=span.to+1;return span})
  return [softRow(root,soft,spans,'paragraph',0)]
 }
 if(root.Type==='NodeHeading'){
  const marker=kids(root)[0]
  if(root.HeadingSetext||marker?.Type!=='NodeHeadingC8hMarker'||typeof marker.Data!=='string'||
   !/^#{1,6} $/.test(marker.Data)||marker.Data.length-1!==root.HeadingLevel||!raw.startsWith(marker.Data))return
  return [label(root,block.start,block.end,'heading',0)]
 }
 if(root.Type==='NodeTable'){
  const slots=tableSlots(root,raw,narrowInline);if(!slots)return
  return slots.map(({row,column,alignment,from,to,node},i)=>label(node,block.start+from,block.start+to,'cell',i,{row,column,alignment}))
 }
 if(root.Type==='NodeBlockquote'){
  // Explicit quote prefixes map logical paragraph owners, including the
  // opt-in direct soft LF path below. Nested child ordinals never use text search.
  const labels:{node:AstJsonObject;path:number[];depth:number}[]=[]
  const walkQuote=(node:AstJsonObject,path:number[],depth:number):boolean=>{
   if(depth>16)return false
   const blocks=kids(node).filter(c=>c.Type!=='NodeBlockquoteMarker')
   return blocks.every((c,i)=>c.Type==='NodeBlockquote'?walkQuote(c,[...path,i],depth+1):
    c.Type==='NodeParagraph'?(labels.push({node:c,path:[...path,i],depth}),true):false)
  }
  if(!walkQuote(root,[],1)||labels.length>128)return
  if(continuations&&labels.some(x=>kids(x.node).some(n=>n.Type==='NodeSoftBreak'))){
   if(raw.includes('\r'))return
   type Line={lineStart:number;from:number;to:number;prefix:string;depth:number}
   const lines:Line[]=[];let offset=block.start
   for(const text of raw.split('\n')){
    const lineStart=offset;offset+=text.length+1
    if(!text.trim())continue
    const prefix=/^(?: {0,3}>[ \t]?)+/.exec(text)?.[0]
    if(!prefix)return // lazy quote continuation is not a witnessed prefix
    if(!text.slice(prefix.length).trim())continue
    lines.push({lineStart,from:lineStart+prefix.length,to:lineStart+text.length,prefix,depth:prefix.replace(/[^>]/g,'').length})
   }
   const rows:Row[]=[];let cursor=0
   for(const owner of labels){
    const soft=directSoft(owner.node)
    if(soft){
     const span=lines.slice(cursor,cursor+soft.segments.length)
     if(span.length!==soft.segments.length||span.some((line,i)=>line.depth!==owner.depth||
       line.prefix!==span[0].prefix||line.prefix.includes('\t')||i>0&&line.lineStart!==span[i-1].to+1))return
     const row=softRow(owner.node,soft,span,'quote',rows.length,owner.path)
     if(!row)return
     rows.push(row);cursor+=span.length
    }else{
     const line=lines[cursor++]
     if(!line||line.depth!==owner.depth)return
     const row=label(owner.node,line.from,line.to,'quote',rows.length)
     if(!row)return
     row.path=owner.path;rows.push(row)
    }
   }
   return cursor===lines.length?rows:undefined
  }
  const rows:(Row|undefined)[]=[];let offset=0
  for(const line of raw.split(/(?<=\n)/)){
   const text=line.replace(/\r?\n$/,'')
   const prefix=/^(?: {0,3}>[ \t]?)+/.exec(text)?.[0]
   if(!text.trim()){offset+=line.length;continue}
   if(!prefix)return
   const value=text.slice(prefix.length)
   if(!value.trim()){offset+=line.length;continue}
   const next=labels[rows.length]
   if(!next||prefix.replace(/[^>]/g,'').length!==next.depth)return
   const row=label(next.node,block.start+offset+prefix.length,block.start+offset+text.length,'quote',rows.length)
   if(!row)return
   row.path=next.path;rows.push(row);offset+=line.length
  }
  return rows.length===labels.length?rows:undefined
 }
 if(root.Type!=='NodeList')return
 const g=mapListSource(root,raw,true);if(!g)return
 const rows:(Row|undefined)[]=[]
 const frozen=narrowInline?new Map<number,{from:number;to:number}>():undefined
 let complete=true,previousEnd=0,itemOrdinal=0
 function walk(group:ListGroup){
  for(const row of group.items){
   const ct=kids(row.node),item=itemOrdinal++
   if(ct[0]?.Type!=='NodeParagraph'||raw.slice(previousEnd,row.start).trim()!==''){complete=false;return}
   const width=row.indent+row.marker.length+row.pad.length,from=row.start+width
   const lf=raw.indexOf('\n',row.start),stop=Math.min(lf<0?row.end:lf,row.end),end=stop-(raw[stop-1]==='\r'?1:0)
   if(!continuations){
    // Existing single-label path is unchanged.
    if(ct.slice(1).some(n=>n.Type!=='NodeList')){complete=false;return}
    const v=label(ct[0],block.start+from,block.start+end,'list',rows.length)
    if(!v&&frozen&&from<end&&noInlineBreak(ct[0]))
     frozen.set(rows.length,{from:block.start+row.start,to:block.start+end})
    rows.push(v)
    previousEnd=end;row.children.forEach(walk);continue
   }
   let paragraphs=0
   while(paragraphs<ct.length&&ct[paragraphs].Type==='NodeParagraph')paragraphs++
   if(ct.slice(paragraphs).some(n=>n.Type!=='NodeList')||paragraphs>128){complete=false;return}
   const task=Number((group.node.ListData as {Typ?:number})?.Typ??0)===3
   const ordinary=!(raw.includes('\r')||task||raw.includes('<!-- localmd:ol:'))
   if(paragraphs>1&&!ordinary){complete=false;return}
   let a=from,z=end
   for(let ordinal=0;ordinal<paragraphs;ordinal++){
    const node=ct[ordinal]
    if(ordinal){
     // An exact authored empty LF line separates independent paragraph
     // owners; indentation belongs to the LI, not its selected text.
     if(raw.slice(z,z+2)!=='\n\n'||raw.slice(z+2,z+2+width)!==' '.repeat(width)){complete=false;return}
     a=z+2+width
     const next=raw.indexOf('\n',a);z=Math.min(next<0?row.end:next,row.end)
    }
    const address={item,paragraphOrdinal:ordinal,paragraphCount:paragraphs}
    const soft=kids(node).some(n=>n.Type==='NodeSoftBreak'||n.Type==='NodeHardBreak')?splitPhysicalParagraph(node):undefined
    if(soft){
     if(!ordinary||kids(node).some(n=>n.Type==='NodeTaskListItemMarker')||soft.segments.length>128){complete=false;return}
     const segments:Row[]=[],beginning=a
     for(let i=0;i<soft.segments.length;i++){
      if(i){
       if(raw[z]!=='\n'||raw.slice(z+1,z+1+width)!==' '.repeat(width)){complete=false;return}
       a=z+1+width
       const next=raw.indexOf('\n',a);z=Math.min(next<0?row.end:next,row.end)
      }
      // Hard breaks are admitted only with the exact canonical backslash
      // spelling. Two spaces may render identically but do not authorize
      // rewriting the Markdown. The slash stays outside the segment edit.
      const hard=soft.breaks[i]?.Type==='NodeHardBreak'
      if(hard&&(raw[z-1]!=='\\'||raw[z-2]==='\\')){complete=false;return}
      const contentEnd=z-(hard?1:0)
      if(a>=contentEnd||raw[a]===' '||raw[contentEnd-1]===' '){complete=false;return}
      const v=label(soft.segments[i],block.start+a,block.start+contentEnd,'list',rows.length)
      if(!v||!v.visible.length){complete=false;return}
      segments.push({...v,...address})
     }
     rows.push({node,from:block.start+beginning,to:block.start+z,tree:segments.flatMap(v=>v.tree),
       visible:segments.map(v=>v.visible).join(''),prefix:[],kind:'list',slot:rows.length,...address,
       continuation:{segments,breaks:soft.breaks}})
    }else{
     if(paragraphs>1&&(a>=z||raw[a]===' '||raw[z-1]===' ')){complete=false;return}
     const v=label(node,block.start+a,block.start+z,'list',rows.length)
     if(!v){complete=false;return}
     rows.push({...v,...address})
    }
    if(rows.length>128){complete=false;return}
   }
   previousEnd=z;row.children.forEach(walk)
  }
 }
 walk(g)
 if(!complete||raw.slice(previousEnd).trim())return
 if(frozen?.size)frozenRowSpans.set(rows,frozen)
 return rows
}
let segments:Intl.Segmenter|undefined
function glyphBoundary(text:string,i:number){
 if(i===0||i===text.length)return true
 if(!boundary(text,i))return false
 // ASCII and CJK-only labels keep the old constant-time path. Non-ASCII
 // neighbors may be an EGC (including variation selectors and ZWJ chains).
 if(text.charCodeAt(i-1)<128&&text.charCodeAt(i)<128)return true
 segments??=new Intl.Segmenter(undefined,{granularity:'grapheme'})
 return segments.segment(text).containing(i)?.index===i
}
// Source selections can clip syntax that has no DOM text at all (a link
// destination, half of '**', a code delimiter). It is not permissible to
// skip that source and format the visible suffix/next row instead.
function isOpaqueMark(n:ClearNode){return n.mark.startsWith('NodeLink:')||n.mark.startsWith('NodeCodeSpan:')||escapeMark(n.mark)}
function opaqueNodes(n:AstJsonObject):AstJsonObject[]{return n.Type==='NodeLink'||n.Type==='NodeCodeSpan'?[n]:kids(n).flatMap(opaqueNodes)}
function escapeNodes(n:AstJsonObject):AstJsonObject[]{return n.Type==='NodeBackslash'?[n]:kids(n).flatMap(escapeNodes)}
function codeNodes(n:AstJsonObject):AstJsonObject[]{return n.Type==='NodeCodeSpan'?[n]:kids(n).flatMap(codeNodes)}
function exactInlineSelection(xs:ClearNode[],a:number,b:number,base=0,allowWholeOpaque=false):boolean{
 let pos=base
 for(const n of xs){
  const end=pos+n.raw.length
  if(pos<b&&a<end&&n.mark){
   const inner=pos+n.open.length,close=end-n.close.length
   if(isOpaqueMark(n)&&(!allowWholeOpaque||a>inner||b<close||a>pos&&a!==inner||b<end&&b!==close))return false
   if([a,b].some(p=>p>pos&&p<inner||p>close&&p<end)||
    !exactInlineSelection(n.children,a,b,inner,allowWholeOpaque))return false
  }
  pos=end
 }
 return true
}
// A source selection may clip a visible link/code label, but may never
// bisect an invisible opening/closing delimiter or destination.
function exactRowSelection(xs:ClearNode[],a:number,b:number,base=0):boolean{
 let pos=base
 for(const n of xs){
  const end=pos+n.raw.length
  if(pos<b&&a<end&&n.mark){
   const inner=pos+n.open.length,close=end-n.close.length
   if([a,b].some(p=>p>pos&&p<inner||p>close&&p<end)||!exactRowSelection(n.children,a,b,inner))return false
   if(isOpaqueMark(n)&&(b<=inner||a>=close))return false
  }
  pos=end
 }
 return true
}
const preparedOwner=new WeakMap<RowPart[],BlockModel>()
const preparedContinuations=new WeakSet<RowPart[]>()
// New non-list soft LF evidence authorizes B/I/S only; it cannot borrow
// the separately tested partial Clear permission for list/escape evidence.
const preparedParagraphContinuations=new WeakSet<RowPart[]>()
const preparedHardBreaks=new WeakSet<RowPart[]>()
const preparedEscapes=new WeakSet<RowPart[]>()
// The additional frozen spans / exact short-code table slots only grant
// segmented B/I/S, not Clear, structure, or source-mode native K/G.
const preparedNarrowInline=new WeakSet<RowPart[]>()
const escapeMark=(m:string)=>m.startsWith('NodeBackslash:')
function escapePositions(row:Row){
 let at=0;const positions:{at:number;char:string}[]=[]
 function walk(nodes:ClearNode[]){for(const n of nodes){
  if(escapeMark(n.mark)){positions.push({at,char:n.text});at+=n.text.length}
  else if(n.mark)walk(n.children);else at+=n.text.length
 }}
 walk(row.tree);return positions
}
const escapeRoot=(rows:(Row|undefined)[])=>rows.some(r=>r&&escapePositions(r).length>0)
const specialParts=(parts:RowPart[])=>preparedContinuations.has(parts)||preparedEscapes.has(parts)||preparedNarrowInline.has(parts)

export function rowFormattingNeedsExactProjection(parts:RowPart[]){return preparedHardBreaks.has(parts)}
const itemOrdinal=(r:Row)=>r.item??r.slot
const extendedRoot=(rows:(Row|undefined)[])=>rows.some(r=>r?.continuation||(r?.paragraphCount??1)>1)
const paragraphContinuationRoot=(rows:(Row|undefined)[])=>rows.some(r=>r?.continuation&&r.kind!=='list')
const hardRoot=(rows:(Row|undefined)[])=>rows.some(r=>r?.continuation?.breaks.some(b=>b.Type==='NodeHardBreak'))
const breakKinds=(row:Row)=>row.continuation?.breaks.map(b=>b.Type==='NodeHardBreak'?'H':'S').join('')
function lfOffset(r:Row,at:number,end:boolean){
 let visible=0,physical=0
 for(const line of r.continuation?.segments??[r]){
  const next=visible+line.visible.length
  if(end?at>visible&&at<=next:at>=visible&&at<next)return physical+at-visible
  visible=next;physical+=line.visible.length+1
 }
}
function sliceRowSource(r:Row,start:number,end:number){
 const rows=r.continuation?.segments??[r]
 let visible=0,first:number|undefined,last:number|undefined
 // Never guess which side of an invisible continuation separator was
 // selected in source mode. Its interior is not a text endpoint.
 if(r.continuation)for(let i=1;i<rows.length;i++)if(
   start>rows[i-1].to&&start<rows[i].from||end>rows[i-1].to&&end<rows[i].from)return
 for(const part of rows){
  const a=Math.max(start,part.from),b=Math.min(end,part.to)
  if(a<b){
   if(!exactRowSelection(part.tree,a-part.from,b-part.from))return
   const range=clearOffsets(part.tree,a-part.from,b-part.from)
   if(!range||!glyphBoundary(part.visible,range.start)||!glyphBoundary(part.visible,range.end))return
   first??=visible+range.start;last=visible+range.end
  }
  visible+=part.visible.length
 }
 return first===undefined||last===undefined?undefined:{start:first,end:last}
}
// Keep a paragraph owner for exact whole-document structure verification, but
// edit physical segments separately so no Markdown delimiter absorbs its LF.
function physicalParts(parts:RowPart[]):RowPart[]{
 if(!preparedContinuations.has(parts))return parts
 const out:RowPart[]=[]
 for(const p of parts){
  if(!p.row.continuation){out.push(p);continue}
  let at=0
  for(const row of p.row.continuation.segments){
   const a=Math.max(0,p.a-at),b=Math.min(row.visible.length,p.b-at)
   if(a<b)out.push({...p,row,a,b})
   at+=row.visible.length
  }
 }
 return out
}
// Bounded, complete half-open coverage. A DOM collector cannot prove safety
// merely by identifying the first and last labels or by matching their text.
export function prepareInlineRows(m:BlockModel,selection:InlineRowPick[]|Pick,aliasObserved?:(raw:string,observed:string)=>boolean,skippedCodeRoots?:ReadonlySet<number>,continuations=false,escapes=false,narrowInline=false):RowPart[]|undefined{
 if(narrowInline&&(continuations||escapes))return
 const parts:RowPart[]=[],skipped:number[]=[]
 let extendedWitness=false,hardWitness=false,escapeWitness=false,paragraphContinuationWitness=false
 const validFence=(i:number)=>Number.isSafeInteger(i)&&!m.blocks[i]?.protected&&m.blocks[i]?.type==='NodeCodeBlock'&&blockWitnesses(m)?.[i]?.Type==='NodeCodeBlock'
 if(Array.isArray(selection)){
  if(!selection.length||selection.length>128)return
  for(const p of selection){
   const rows=labelRows(m,p.index,continuations,escapes,narrowInline)
   const aligns=p.cell?blockWitnesses(m)?.[p.index]?.TableAligns:undefined
   const rc=p.cell
   if(rc&&(!Array.isArray(aligns)||!Number.isSafeInteger(rc.row)||rc.row<0||
     !Number.isSafeInteger(rc.column)||rc.column<0||rc.column>=aligns.length))return
   const r=rc&&Array.isArray(aligns)?rows?.[rc.row*aligns.length+rc.column]:
     p.path?rows?.find(r=>r?.kind==='quote'&&equal(r.path,p.path)):
     p.paragraphOrdinal!==undefined?rows?.find(r=>r?.kind==='list'&&itemOrdinal(r)===p.item&&r.paragraphOrdinal===p.paragraphOrdinal):
     rows?.[Math.max(p.item,0)]
   if(rc&&(r?.cell?.row!==rc.row||r.cell.column!==rc.column))return
   if(!Number.isSafeInteger(p.index)||!Number.isSafeInteger(p.item)||!r||
    (r.kind==='cell')!==!!p.cell||(r.kind==='quote')!==!!p.path||(r.kind==='list'?p.item!==itemOrdinal(r):p.item!==-1)||
    (continuations&&r.kind==='list'&&(p.paragraphOrdinal===undefined||p.paragraphCount===undefined))||
    (p.paragraphOrdinal!==undefined&&(r.paragraphOrdinal!==p.paragraphOrdinal||r.paragraphCount!==p.paragraphCount))||
    (r.continuation&&(p.observedLF!==r.continuation.segments.map(x=>x.visible).join('\n')||p.observedBreaks!==breakKinds(r)||
      p.startLF!==lfOffset(r,p.start,false)||p.endLF!==lfOffset(r,p.end,true)))||
    (escapes&&!equal(escapePositions(r),p.observedEscapes??[]))||
    (p.observed!==r.visible&&!(typeof p.observed==='string'&&p.observed.length===r.visible.length&&aliasObserved?.(r.visible,p.observed)))||!Number.isSafeInteger(p.start)||!Number.isSafeInteger(p.end)||
    p.start<0||p.end>r.visible.length||p.start>=p.end||
    !glyphBoundary(r.visible,p.start)||!glyphBoundary(r.visible,p.end)||
    parts.length&&parts.at(-1)!.row.to>r.from)return
   parts.push({row:r,a:p.start,b:p.end,index:p.index,item:p.item})
  }
  const first=parts[0],last=parts.at(-1)!
  if(skippedCodeRoots)for(const i of skippedCodeRoots){if(!validFence(i)||i<=first.index||i>=last.index)return;skipped.push(i)}
  let at=0
  for(let i=first.index;i<=last.index;i++){
   if(skippedCodeRoots?.has(i))continue // exactly one witnessed complete intervening fence
   const rows=labelRows(m,i,continuations,escapes,narrowInline);if(!rows)return
   if(continuations&&extendedRoot(rows)){
    extendedWitness=true;hardWitness||=hardRoot(rows);paragraphContinuationWitness||=paragraphContinuationRoot(rows)
   }
   if(escapes&&escapeRoot(rows))escapeWitness=true
   for(let j=i===first.index?first.row.slot:0;j<=(i===last.index?last.row.slot:rows.length-1);j++){
    const row=rows[j];if(!row)return
    if(!row.visible.length)continue
    const part=parts[at++]
    if(!part||part.row!==row||part!==first&&part.a!==0||part!==last&&part.b!==row.visible.length)return
   }
  }
  if(at!==parts.length)return
 }else{
  if(skippedCodeRoots?.size)return // source offsets themselves own this proof
  const {start,end}=selection
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>m.source.length||start>=end||
     !glyphBoundary(m.source,start)||!glyphBoundary(m.source,end))return
  for(const block of m.blocks){
   if(block.start>=end||block.end<=start)continue
   if(validFence(block.index)&&start<block.start&&block.end<end){skipped.push(block.index);continue}
   const rows=labelRows(m,block.index,continuations,escapes,narrowInline)
   if(!rows)return
   const frozen=narrowInline?frozenRowSpans.get(rows):undefined
   if(!frozen&&rows.some(r=>!r))return
   if(continuations&&extendedRoot(rows)){
    extendedWitness=true;hardWitness||=hardRoot(rows);paragraphContinuationWitness||=paragraphContinuationRoot(rows)
   }
   if(escapes&&escapeRoot(rows))escapeWitness=true
   for(let slot=0;slot<rows.length;slot++){
    const r=rows[slot]
    if(!r){
     const span=frozen?.get(slot)
     if(!span||start<span.to&&span.from<end)return
     continue
    }
    const a=Math.max(start,r.from),b=Math.min(end,r.to)
    if(a>=b)continue
    if(!r.continuation&&!exactRowSelection(r.tree,a-r.from,b-r.from))return
    const visible=r.continuation?sliceRowSource(r,a,b):clearOffsets(r.tree,a-r.from,b-r.from)
    // Visible coverage may legitimately skip only a proved structural gap,
    // never a non-empty slice of inline syntax (e.g. half of a delimiter).
    if(!visible)return
    if(!glyphBoundary(r.visible,visible.start)||!glyphBoundary(r.visible,visible.end))return
    parts.push({row:r,a:visible.start,b:visible.end,index:block.index,item:r.kind==='list'?itemOrdinal(r):-1})
    if(parts.length>128)return
   }
  }
 }
 if(!parts.length||skipped.some(i=>i<=parts[0].index||i>=parts.at(-1)!.index))return
 if(continuations||escapes){
  if(!(extendedWitness||escapeWitness)||parts.at(-1)!.row.to-parts[0].row.from>16384)return
  if(paragraphContinuationWitness&&hardWitness)return
  if(extendedWitness)preparedContinuations.add(parts)
  if(paragraphContinuationWitness)preparedParagraphContinuations.add(parts)
  if(escapeWitness)preparedEscapes.add(parts)
  if(hardWitness)preparedHardBreaks.add(parts)
  if(physicalParts(parts).length>128)return
 }
 if(narrowInline)preparedNarrowInline.add(parts)
 preparedOwner.set(parts,m);return parts
}
function stripMark(nodes:ClearNode[],kind:string):ClearNode[]{
 return nodes.flatMap(n=>{
  if(!n.mark)return [n]
  const children=stripMark(n.children,kind)
  if(n.mark.startsWith(kind+':'))return children
  return [{...n,children,raw:n.open+children.map(x=>x.raw).join('')+n.close}]
 })
}
type VerifiedChange={row:Row;index:number;raw:string;expect:{char:string;marks:string[]}[];next?:ClearNode[]}
type OffsetProof={model:BlockModel;result:readonly AstJsonObject[];rows:VerifiedChange[];first:RowPart;last:RowPart}
const offsetsAfter=new WeakMap<Edit,OffsetProof>()
// Retained only for full, verified row transactions. A preview or a forged
// plan cannot authorize splicing a local result back into a larger document.
export function verifiedRowCandidate(plan:Edit,m:BlockModel){
 const proof=offsetsAfter.get(plan);return proof?.model===m?proof.result:undefined
}
function rawOffset(tree:ClearNode[],visible:number,end:boolean){
 let at=0,raw=0,offset:number|undefined
 const walk=(list:ClearNode[])=>{for(const n of list){
  if(n.mark){raw+=n.open.length;walk(n.children);raw+=n.close.length}
  else{
   if(offset===undefined&&(end?visible>at&&visible<=at+n.text.length:visible>=at&&visible<at+n.text.length))
    offset=raw+visible-at
   raw+=n.text.length;at+=n.text.length
  }
 }};walk(tree);return offset??(visible===0?0:raw)
}
// Map an already structurally verified candidate row back to exact source
// coordinates for selection restoration. This is not an edit authorization;
// candidate AST, root identity, and visual witness are checked by the caller.
function structuralRowForPick(m:BlockModel,p:InlineRowPick):Row|undefined{
 if(!Number.isSafeInteger(p.index)||!Number.isSafeInteger(p.item))return
 const rows=labelRows(m,p.index)
 const r=p.cell?rows?.find(r=>r?.kind==='cell'&&r.cell?.row===p.cell!.row&&r.cell.column===p.cell!.column):
  p.path?rows?.find(r=>r?.kind==='quote'&&equal(r.path,p.path)):rows?.[Math.max(p.item,0)]
 if(!r||(r.kind==='cell')!==!!p.cell||(r.kind==='quote')!==!!p.path||(r.kind==='list'?p.item!==r.slot:p.item!==-1)||
    !Number.isSafeInteger(p.start)||!Number.isSafeInteger(p.end)||p.start<0||p.start>=p.end||p.end>r.visible.length||
    !glyphBoundary(r.visible,p.start)||!glyphBoundary(r.visible,p.end))return
 return r
}
function structuralRawRange(r:Row,p:InlineRowPick):Pick|undefined{
 const start=r.from+rawOffset(r.tree,p.start,false),end=r.from+rawOffset(r.tree,p.end,true)
 if(start>=r.from&&end<=r.to&&start<end)return {start,end}
}
export function structuralRowSourceRange(m:BlockModel,p:InlineRowPick):Pick|undefined{
 const r=structuralRowForPick(m,p)
 return r&&structuralRawRange(r,p)
}
// The new row's own observation is required when its visible coordinates
// change (e.g. an explicitly removed task marker and separator). Never copy
// the old visible label into an after-edit rich selection witness.
export function structuralRowSourceRangeWithObservation(m:BlockModel,p:InlineRowPick):{start:number;end:number;pick:InlineRowPick}|undefined{
 const r=structuralRowForPick(m,p),range=r&&structuralRawRange(r,p)
 return r&&range?{...range,pick:{...p,observed:r.visible}}:undefined
}
// Only a fully proved plan owns this mapping. The caller restores direction
// separately; start and end here are ordered UTF-16 offsets in new source.
export function rowSelectionAfter(plan:Edit,pick?:Pick):Pick|undefined{
 const proof=offsetsAfter.get(plan);if(!proof)return
 if(!pick&&(proof.first.row.continuation||proof.last.row.continuation))return
 const range=pick??{start:proof.first.row.from+rawOffset(proof.first.row.tree,proof.first.a,false),
   end:proof.last.row.from+rawOffset(proof.last.row.tree,proof.last.b,true)}
 if(range.start<0||range.end>plan.baseText.length||range.end<=range.start)return
 const trans=(p:number,end:boolean)=>{
  let delta=0
  for(const c of proof.rows){
   const row=c.row
   if(p<=row.from)break
   if(p>=row.to){delta+=c.raw.length-(row.to-row.from);continue}
   const count=clearOffsets(row.tree,0,p-row.from)?.end??0
   return row.from+delta+rawOffset(c.next!,count,end)
  }
  return p+delta
 }
 return {start:trans(range.start,false),end:trans(range.end,true)}
}
const signatures=new WeakMap<Row,ReturnType<typeof clearSignature>>()
const opaqueRows=new WeakMap<Row,{code:boolean;link:boolean;escape:boolean}>()
function rowOpaque(row:Row){
 let o=opaqueRows.get(row)
 if(!o){
  const sig=signatureFor(row)
  o={code:sig.some(v=>v.marks.some(codeMark)),link:sig.some(v=>v.marks.some(m=>m.startsWith('NodeLink:'))),escape:sig.some(v=>v.marks.some(escapeMark))}
  opaqueRows.set(row,o)
 }
 return o
}
function signatureFor(row:Row){
 const old=signatures.get(row);if(old)return old
 const sig=clearSignature(row.tree);signatures.set(row,sig);return sig
}
function completeEditableBody(p:RowPart){
 const first=p.row.taskBodyStart??0
 return p.a<=first&&p.b===p.row.visible.length&&first<p.b
}
export function rowFormattingComplete(parts:RowPart[]){
 return preparedOwner.has(parts)&&!specialParts(parts)&&parts.length>0&&parts.every(completeEditableBody)
}
export function rowFormattingSelectedRows(parts:RowPart[]){
 return preparedOwner.has(parts)&&!specialParts(parts)?parts.map(p=>({index:p.index,item:p.item,cell:p.row.cell&&{row:p.row.cell.row,column:p.row.cell.column},path:p.row.path,start:p.a,end:p.b,complete:completeEditableBody(p),...(p.row.taskBodyStart?{taskBodyStart:p.row.taskBodyStart}:{})})):undefined
}
const codeMark=(m:string)=>m.startsWith('NodeCodeSpan:')
const strikeMark=(m:string)=>m.startsWith('NodeStrikethrough:')
const clearMark=(m:string)=>/^(NodeStrong|NodeEmphasis|NodeStrikethrough|NodeLink):/.test(m)
// Clear only outer emphasis/strike on a wholly selected code atom.
// The code itself and enclosing link destination remain protected.
const codeOuterMark=(m:string)=>/^(NodeStrong|NodeEmphasis|NodeStrikethrough):/.test(m)
const canClearMark=(marks:string[],m:string)=>marks.some(codeMark)?codeOuterMark(m):clearMark(m)
const codeAtoms=new WeakMap<Row,{a:number;b:number}[]>()
function rowCodeAtoms(row:Row){
 let atoms=codeAtoms.get(row)
 if(atoms)return atoms
 atoms=[];let at=0
 const walk=(nodes:ClearNode[])=>{for(const n of nodes){
  if(codeMark(n.mark)){atoms!.push({a:at,b:at+n.text.length});at+=n.text.length}
  else if(n.mark)walk(n.children)
  else at+=n.text.length
 }}
 walk(row.tree);codeAtoms.set(row,atoms);return atoms
}
function eligible(p:RowPart,parts:RowPart[],action:RowAction){
 if(action!=='clear'&&parts.length>1&&p.row.kind==='heading')return []
 const {a,b}=action==='clear'?p:trimmed(p)
 if(!rowOpaque(p.row).code)return a<b?[{a,b}]:[]
 const sig=signatureFor(p.row),ranges:{a:number;b:number}[]=[]
 let from=p.a
 const push=(start:number,end:number)=>{
  if(action!=='clear'){
   // Never cut the interior of an admitted code atom while trimming plain
   // boundary whitespace. Markdown delimiters must remain outside it.
   while(start<end&&!sig[start].marks.some(codeMark)&&/\s/.test(p.row.visible[start]))start++
   while(end>start&&!sig[end-1].marks.some(codeMark)&&/\s/.test(p.row.visible[end-1]))end--
  }
  if(start<end)ranges.push({a:start,b:end})
 }
 for(const atom of rowCodeAtoms(p.row)){
  if(atom.b<=p.a)continue
  if(atom.a>=p.b)break
  if(p.a<=atom.a&&p.b>=atom.b)continue // whole atom: outer mark only
  push(from,Math.min(p.b,atom.a));from=Math.max(from,Math.min(p.b,atom.b))
 }
 push(from,p.b)
 return ranges
}
// Extended source witnesses still do not prove whole-owner list removal.
// Only a genuinely partial editable endpoint can grant the inline Clear
// level; a missing structural proof is NOT itself proof of a partial range.
export function rowFormattingPartialClearAllowed(parts:RowPart[]){
 if(!preparedOwner.has(parts)||preparedNarrowInline.has(parts)||preparedParagraphContinuations.has(parts)||!parts.length||
    !(preparedContinuations.has(parts)||preparedEscapes.has(parts)))return false
 const partial=(p:RowPart)=>{
  const first=p.row.taskBodyStart??0
  return p.b>first&&(p.a>first||p.b<p.row.visible.length)
 }
 if(!partial(parts[0])&&!partial(parts.at(-1)!))return false
 // Removing an outer mark on code inside a link must not split a protected
 // link instance. The current mark signature alone cannot prove that case.
 return !physicalParts(parts).some(p=>rowOpaque(p.row).code&&rowOpaque(p.row).link&&
  eligible(p,parts,'clear').some(({a,b})=>signatureFor(p.row).slice(a,b).some(v=>
   v.marks.some(codeMark)&&v.marks.some(m=>m.startsWith('NodeLink:'))&&v.marks.some(codeOuterMark))))
}
function inlineClearAllowed(parts:RowPart[]){
 return !specialParts(parts)||rowFormattingPartialClearAllowed(parts)
}
export function rowFormattingHasTarget(parts:RowPart[],action:RowAction){
 return preparedOwner.has(parts)&&(action!=='clear'||inlineClearAllowed(parts))&&physicalParts(parts).some(p=>eligible(p,parts,action).length>0)
}
export function rowFormattingNoop(parts:RowPart[],action:RowAction){
 return action==='clear'&&preparedOwner.has(parts)&&inlineClearAllowed(parts)&&parts.length>0&&
  physicalParts(parts).every(p=>eligible(p,parts,action).every(({a,b})=>signatureFor(p.row).slice(a,b).every(v=>!v.marks.some(m=>canClearMark(v.marks,m)))))
}
// Maintain wrapper identity, preserving each link's exact destination and
// each untouched code token. Only the chosen wrapper is changed; identical
// adjacent links retain their separate identity. Candidate AST signatures
// and exact code subtrees are proved again after parsing.
function complexRowFormat(row:Row,ranges:{a:number;b:number}[],action:RowAction,remove:boolean,kind:string,marker:string,strikeOnly=false){
 const added:ClearNode={raw:'',text:'',open:marker,close:marker,children:[],mark:kind+':'+marker+':'+marker}
 let pos=0,at=0,out='',stack:ClearNode[]=[]
 const emit=(text:string,path:ClearNode[])=>{
  let common=0;while(common<stack.length&&common<path.length&&stack[common]===path[common])common++
  for(let i=stack.length-1;i>=common;i--)out+=stack[i].close
  for(let i=common;i<path.length;i++)out+=path[i].open
  stack=path;out+=text
 }
 const walk=(nodes:ClearNode[],path:ClearNode[])=>{for(const n of nodes){
  if(n.mark){walk(n.children,[...path,n]);continue}
  for(let i=0;i<n.text.length;i++,pos++){
   while(at<ranges.length&&ranges[at].b<=pos)at++
   let next=path
   if(at<ranges.length&&ranges[at].a<=pos){
    const clearCode=action==='clear'&&path.some(n=>codeMark(n.mark))
    next=path.filter(x=>action==='clear'?!(clearCode?(strikeOnly?strikeMark(x.mark):codeOuterMark(x.mark)):clearMark(x.mark)):!x.mark.startsWith(kind+':'))
    if(!remove&&action!=='clear'){
     const link=next.findLastIndex(x=>x.mark.startsWith('NodeLink:'))
     next.splice(link+1,0,added)
    }
   }
   emit(n.text[i],next)
  }
 }}
 walk(row.tree,[]);emit('',[]);return out
}
// A crossing mark interval can require two Markdown runs even though the
// selection is contiguous. A plain ASCII word-separator at that exact seam
// has no formatted glyph; do not introduce syntax or change its bytes to
// force it inside a delimiter. NBSP, tabs, existing marks and unselected
// text do not receive this exception.
type SeamMemo={a:number;b:number;start:number;stop:number;neutral:boolean}
const newSeamMemo=():SeamMemo=>({a:-1,b:-1,start:0,stop:0,neutral:false})
function seamNeutral(sig:ReturnType<typeof clearSignature>,i:number,a:number,b:number,kind:string,memo:SeamMemo){
 if(sig[i].char!==' '||sig[i].marks.some(m=>m.startsWith(kind+':')||codeMark(m)))return false
 if(memo.a===a&&memo.b===b&&memo.start<=i&&i<memo.stop)return memo.neutral
 let left=i-1,right=i+1
 while(left>=a&&sig[left].char===' '&&!sig[left].marks.some(codeMark))left--
 while(right<b&&sig[right].char===' '&&!sig[right].marks.some(codeMark))right++
 const other=(v:typeof sig[number])=>v.marks.filter(m=>!m.startsWith(kind+':')).slice().sort()
 // One examination per contiguous space run, not one rescan per character.
 memo.a=a;memo.b=b;memo.start=left+1;memo.stop=right
 memo.neutral=left>=a&&right<b&&!equal(other(sig[left]),other(sig[right]))
 return memo.neutral
}
function allTarget(sig:ReturnType<typeof clearSignature>,a:number,b:number,kind:string){
 const memo=newSeamMemo()
 for(let i=a;i<b;i++){
  if(sig[i].marks.some(m=>m.startsWith(kind+':')))continue
  if(!seamNeutral(sig,i,a,b,kind,memo))return false
  i=memo.stop-1
 }
 return true
}
function fallbackRowFormat(row:Row,ranges:{a:number;b:number}[],kind:string,marker:string,remove:boolean){
 const added:ClearNode={raw:'',text:'',open:marker,close:marker,children:[],mark:kind+':'+marker+':'+marker}
 const paths:ClearNode[][]=[]
 const walk=(nodes:ClearNode[],path:ClearNode[])=>{for(const n of nodes){
  if(n.mark)walk(n.children,[...path,n]);else for(let i=0;i<n.text.length;i++)paths.push(path)
 }}
 walk(row.tree,[])
 if(paths.length!==row.visible.length)return
 const sig=signatureFor(row),normal=(marks:string[])=>marks.slice().sort(),memo=newSeamMemo()
 let at=0,out='',stack:ClearNode[]=[]
 const expect:{char:string;marks:string[]}[]=[]
 const emit=(text:string,path:ClearNode[])=>{
  let common=0
  while(common<stack.length&&common<path.length&&
   (stack[common]===path[common]||
    (stack[common]===added||path[common]===added)&&stack[common].mark===added.mark&&path[common].mark===added.mark))common++
  for(let i=stack.length-1;i>=common;i--)out+=stack[i].close
  for(let i=common;i<path.length;i++)out+=path[i].open
  stack=path;out+=text
 }
 for(let i=0;i<paths.length;i++){
  while(at<ranges.length&&ranges[at].b<=i)at++
  let path=paths[i]
  if(at<ranges.length&&ranges[at].a<=i){
   if(remove)path=path.filter(n=>!n.mark.startsWith(kind+':'))
   else if(!path.some(n=>n.mark.startsWith(kind+':'))&&!seamNeutral(sig,i,ranges[at].a,ranges[at].b,kind,memo)){
    // Keep an added overlapping mark inside non-target wrappers. A wholly
    // selected inline-code atom must instead receive the mark OUTSIDE its
    // existing backtick delimiters, never inside the literal.
    const code=path.findIndex(n=>codeMark(n.mark)||escapeMark(n.mark))
    path=code<0?[...path,added]:[...path.slice(0,code),added,...path.slice(code)]
   }
  }
  const char=row.visible[i];emit(char,path)
  expect.push({char,marks:normal(path.map(n=>n.mark))})
 }
 emit('',[]);return {raw:out,expect}
}
function trimmed(p:RowPart){
 let a=p.a,b=p.b
 while(a<b&&/\s/.test(p.row.visible[a]))a++
 while(b>a&&/\s/.test(p.row.visible[b-1]))b--
 return {a,b}
}
export function rowFormattingPressed(parts:RowPart[],action:Exclude<RowAction,'clear'>){
 const kind=rowKind[action]
 let count=0
 for(const p of physicalParts(parts)){
  const s=signatureFor(p.row)
  for(const {a,b} of eligible(p,parts,action)){
   count+=b-a;if(!allTarget(s,a,b,kind))return false
  }
 }
 return count>0
}
type MarkVariant=0|1|2|3|4|5
const punctuationEdge=(value:string)=>/^[\p{P}\p{S}]$/u.test(value)
function strikeAlternative(p:RowPart){
 const sig=signatureFor(p.row)
 return sig.slice(p.a,p.b).some(v=>v.marks.some(strikeMark))&&
  (rowOpaque(p.row).code||rowOpaque(p.row).escape||punctuationEdge(p.row.visible[p.a]??'')||punctuationEdge(p.row.visible[p.b-1]??''))
}
// Last resort only on adding strike: Lute may consume an existing * / **
// next to ~ when the fully selected emphasis ends in punctuation.
// Preserve every unselected byte and opaque node. Only the exact complete
// selected wrapper may change its own two delimiters to equivalent _ / __.
function hasPartialNonTargetWrapper(row:Row,ranges:{a:number;b:number}[],target:string){
 let at=0,partial=false
 const walk=(nodes:ClearNode[])=>{for(const n of nodes){
  const a=at,b=a+n.text.length
  const overlaps=ranges.some(r=>r.a<b&&a<r.b),complete=ranges.some(r=>r.a<=a&&r.b>=b)
  if(n.mark&&!n.mark.startsWith(target+':')&&overlaps&&!complete){partial=true;return}
  if(n.mark&&!isOpaqueMark(n))walk(n.children);else at=b
  if(partial)return
 }}
 walk(row.tree);return partial
}
function rewriteCompleteStar(row:Row,ranges:{a:number;b:number}[]){
 let at=0,changed=false
 const walk=(nodes:ClearNode[]):ClearNode[]=>nodes.map(n=>{
  const a=at,b=a+n.text.length
  if(!n.mark||isOpaqueMark(n)){at=b;return n}
  const children=walk(n.children)
  const complete=ranges.some(r=>r.a<=a&&r.b>=b)
  const kind=n.mark.split(':')[0]
  const edge=punctuationEdge(n.text[0]??'')||punctuationEdge(n.text.at(-1)??'')||
    punctuationEdge(n.children[0]?.raw[0]??'')||punctuationEdge(n.children.at(-1)?.raw.at(-1)??'')
  const marker=complete&&edge&&n.open===n.close?
   kind==='NodeStrong'&&n.open==='**'?'__':kind==='NodeEmphasis'&&n.open==='*'?'_':undefined:undefined
  if(marker)changed=true
  if(!marker&&children.every((c,i)=>c===n.children[i]))return n
  const open=marker??n.open,close=marker??n.close
  return {...n,children,open,close,mark:marker?kind+':'+marker+':'+marker:n.mark,raw:open+children.map(c=>c.raw).join('')+close}
 })
 const tree=walk(row.tree)
 return changed&&at===row.visible.length?{...row,tree}:undefined
}
const fallbackPlans=new WeakMap<RowPart[],Map<RowAction,MarkVariant>>()
export function planRowFormatting(m:BlockModel,parts:RowPart[],action:RowAction,render:RenderAstJson,preview=false):Edit|undefined{
 if(preparedOwner.get(parts)!==m)return
 // The new partial Clear grants only the complete four-mark semantics.
 // Never degrade an enhanced multi-row request to the old strike-only
 // compatibility variant; ordinary existing Clear retains that path.
 if(action==='clear'&&specialParts(parts))
  return rowFormattingPartialClearAllowed(parts)?rowFormattingCandidate(m,parts,action,render,preview,0):undefined
 const cached=fallbackPlans.get(parts)?.get(action)
 if(cached!==undefined)return rowFormattingCandidate(m,parts,action,render,preview,cached)
 const first=rowFormattingCandidate(m,parts,action,render,preview,0)
 if(first)return first
 // Preserve the previously supported outer-strike clear when splitting a
 // shared emphasis wrapper cannot be proved without changing outside bytes.
 if(action==='clear'){
  if(!physicalParts(parts).some(p=>rowOpaque(p.row).code&&signatureFor(p.row).slice(p.a,p.b).some(v=>v.marks.some(codeMark)&&v.marks.some(strikeMark))))return
  const next=rowFormattingCandidate(m,parts,action,render,preview,3)
  if(next&&preview){let map=fallbackPlans.get(parts);if(!map){map=new Map;fallbackPlans.set(parts,map)}map.set(action,3)}
  return next
 }
 if(!physicalParts(parts).some(p=>signatureFor(p.row).some(v=>v.marks.length)))return first
 // Ordinary marked rows retain one bounded fallback; a selected ordinary
 // run next to preserved code inside an existing strike can make Lute read
 // asterisk+terminal punctuation as literal. Only that proven context may
 // also try the equivalent underscore spelling for the NEW B/I mark.
 const variants:MarkVariant[]=[1]
 if((action==='bold'||action==='italic')&&physicalParts(parts).some(strikeAlternative))variants.push(2,5)
 if(action==='strike'&&physicalParts(parts).some(p=>signatureFor(p.row).slice(p.a,p.b).some(v=>
  v.marks.some(m=>m==='NodeStrong:**:**'||m==='NodeEmphasis:*:*'))))variants.push(4)
 for(const variant of variants){
  const next=rowFormattingCandidate(m,parts,action,render,preview,variant)
  if(!next)continue
  if(preview){let map=fallbackPlans.get(parts);if(!map){map=new Map;fallbackPlans.set(parts,map)}map.set(action,variant)}
  return next
 }
}
function rowFormattingCandidate(m:BlockModel,parts:RowPart[],action:RowAction,render:RenderAstJson,preview:boolean,variant:MarkVariant):Edit|undefined{
 const base=blockWitnesses(m)
 if(!base||!parts.length||parts.length>128||preparedOwner.get(parts)!==m)return
 const normal=(marks:string[])=>marks.slice().sort()
 const kind=action==='clear'?'':rowKind[action],baseMarker=action==='clear'?'':rowMarker[action]
 const clearable=(marks:string[],mark:string)=>variant===3&&marks.some(codeMark)?strikeMark(mark):canClearMark(marks,mark)
 const spans=physicalParts(parts).map(p=>({...p,sig:signatureFor(p.row),ranges:eligible(p,parts,action)})).filter(p=>p.ranges.length)
 if(!spans.length||spans.some(p=>p.ranges.some(({a,b})=>!glyphBoundary(p.row.visible,a)||!glyphBoundary(p.row.visible,b))))return
 const remove=action!=='clear'&&spans.every(p=>p.ranges.every(({a,b})=>allTarget(p.sig,a,b,kind)))
 const changes=new Map<AstJsonObject,VerifiedChange>()
 let at=spans[0].row.from,replacement='',end=at,rewrittenMarkers=false
 for(const span of spans){
  const {row,index,ranges}=span
  let sig=span.sig,working=row
  if(row.from<end||changes.has(row.node))return
  if(action==='clear'&&!ranges.some(({a,b})=>sig.slice(a,b).some(x=>x.marks.some(m=>clearable(x.marks,m)))))continue
  if(!remove&&action!=='clear'&&ranges.every(({a,b})=>allTarget(sig,a,b,kind)))continue
  let raw:string,alternative:ReturnType<typeof fallbackRowFormat>
  // Keep the measured homogeneous/simple row path unchanged.
  const opaque=rowOpaque(row)
  // The new soft-paragraph capability must not enlarge the unproved
  // link-instance splitting case. Untouched physical segments stay exact.
  if(preparedParagraphContinuations.has(parts)&&opaque.link)return
  const alternate=(variant===2||variant===5)&&ranges.some(({a,b})=>strikeAlternative({row,a,b,index,item:row.item??row.slot}))
  const marker=alternate&&action==='bold'?'__':alternate&&action==='italic'?'_':baseMarker
  if(variant===4&&!remove&&action==='strike'){
   // The new equivalence permission must not split a partially selected
   // non-target wrapper or rewrite its unselected marker spelling.
   if(hasPartialNonTargetWrapper(row,ranges,kind))return
   const rewritten=rewriteCompleteStar(row,ranges)
   if(rewritten){working=rewritten;sig=clearSignature(working.tree);rewrittenMarkers=true}
  }
  if(variant===1||variant===2){alternative=fallbackRowFormat(working,ranges,kind,marker,remove);if(!alternative)return;raw=alternative.raw}
  else if(variant!==4&&ranges.length===1&&!opaque.code&&!opaque.link&&!opaque.escape){
   const {a,b}=ranges[0]
   const head=clearSlice(working.tree,0,a,false),tail=clearSlice(working.tree,b,working.visible.length,false)
   const middle=action==='clear'?working.visible.slice(a,b):remove?clearSlice(stripMark(working.tree,kind),a,b,false):
    marker+clearSlice(stripMark(working.tree,kind),a,b,false)+marker
   raw=head+middle+tail
  }else raw=complexRowFormat(working,ranges,action,remove,kind,marker,variant===3)
  replacement+=m.source.slice(end,row.from)+raw;end=row.to
  let ri=0
  const expect=alternative?.expect??sig.map((v,i)=>{
   while(ri<ranges.length&&ranges[ri].b<=i)ri++
   if(ri===ranges.length||i<ranges[ri].a)return {char:v.char,marks:normal(v.marks)}
   const marks=action==='clear'?v.marks.filter(m=>!clearable(v.marks,m)):v.marks.filter(x=>!x.startsWith(kind+':'))
   if(!remove&&action!=='clear')marks.push(kind+':'+marker+':'+marker)
   return {char:v.char,marks:normal(marks)}
  })
  changes.set(row.node,{row,index,expect,raw})
 }
 if(!changes.size||variant===4&&!rewrittenMarkers)return
 const edit=newEdit(m,at,end,replacement)
 const tableData=new Map<AstJsonObject,string>()
 const rows=[...changes.values()]
 // A continuation preview checks an actual root window, just like the
 // full candidate. Both must replay precisely the same changed cell slots
 // in the redundant NodeTable.Data field; no other table property is waived.
 // Synthetic single-cell previews compare only the cell subtree, so keep
 // their original fast path without reconstructing an entire table.
 if(!preview||preparedContinuations.has(parts)){
  const tablePatches=new Map<number,VerifiedChange[]>()
  for(const c of rows)if(c.row.kind==='cell'){
   const group=tablePatches.get(c.index)??[];group.push(c);tablePatches.set(c.index,group)
  }
  for(const [index,group] of tablePatches){
   const b=m.blocks[index],node=base[index]
   if(b?.type!=='NodeTable'||node?.Type!=='NodeTable')return
   let pos=b.start,s=''
   for(const c of group){
    if(c.row.from<pos||c.row.to<=c.row.from||c.row.to>b.end)return
    s+=m.source.slice(pos,c.row.from)+c.raw;pos=c.row.to
   }
   tableData.set(node,(s+m.source.slice(pos,b.end)).replace(/\r\n/g,'\n'))
  }
 }
 const shell=(n:AstJsonObject)=>({...n,Children:null})
 const multiline=new Map<AstJsonObject,Row>()
 for(const p of parts)if(p.row.continuation)multiline.set(p.row.node,p.row)
 function valid(before:AstJsonObject,after:AstJsonObject):boolean{
  const owner=multiline.get(before)?.continuation
  if(owner){
   if(!equal(shell(before),shell(after)))return false
   const actual=splitPhysicalParagraph(after)
   if(!actual||!equal(owner.breaks,actual.breaks)||owner.segments.length!==actual.segments.length)return false
   // Only changed physical segments may differ; exact unselected segment
   // AST and every paragraph/list ancestor remain part of the full proof.
   return owner.segments.every((row,i)=>valid(row.node,actual.segments[i]))
  }
  const diff=changes.get(before)
  if(diff){
   const p=diff.row.prefix
   if(!equal(shell(before),shell(after))||!equal(kids(after).slice(0,p.length),p))return false
   const next=clearNodes({Type:'NodeParagraph',Children:kids(after).slice(p.length)},preparedEscapes.has(parts))
   if(!next||next.map(x=>x.raw).join('')!==diff.raw||
      !equal(clearSignature(next).map(v=>({char:v.char,marks:normal(v.marks)})),diff.expect))return false
   if(!equal(codeNodes(before),codeNodes(after))||preparedEscapes.has(parts)&&!equal(escapeNodes(before),escapeNodes(after)))return false
   diff.next=next;return true
  }
  if(Object.hasOwn(before,'Children')!==Object.hasOwn(after,'Children'))return false
  const c=kids(before),d=kids(after),props=tableData.has(before)?{...shell(before),Data:tableData.get(before)}:shell(before)
  return equal(props,shell(after))&&c.length===d.length&&c.every((n,i)=>valid(n,d[i]))
 }
 // Prepare one bounded sample parse per command. A heading is still a
 // heading; a slotted table cell retains alignment and header/body context.
 // Homogeneous list previews keep the existing compact one-parse budget.
 if(preview){
  if(preparedContinuations.has(parts)){
   // One bounded actual root window rather than a synthetic single-line
   // LI: the original marker widths, nested groups and LF seams matter.
   // This is capability-only; the click still verifies the entire AST.
   const first=parts[0].index,last=parts.at(-1)!.index,start=m.blocks[first].start,stop=m.blocks[last].end
   if(stop-start>16384)return
   const local=m.source.slice(start,edit.start)+edit.replacement+m.source.slice(edit.end,stop)
   const roots=readBlockNodes(local,m.revision,render)
   if(roots?.length===last-first+1&&roots.every((n,i)=>valid(base[first+i],n)))return edit
   return
  }
  if(rows.every(c=>c.row.kind==='list')){
   const roots=readBlockNodes(rows.map(c=>'- '+(c.row.prefix[0]?.Data??'')+c.raw).join('\n'),m.revision,render)
   if(!roots||roots.some(r=>r.Type!=='NodeList'))return
   const items=roots.flatMap(kids)
   if(items.length===rows.length&&items.every((li,i)=>li.Type==='NodeListItem'&&kids(li).length===1&&valid(rows[i].row.node,kids(li)[0])))return edit
   return
  }
  const context=rows.map(c=>{
   const {row,raw}=c
   if(row.kind==='cell'){
    const cell=row.cell!,divider='| '+cell.alignment+' |'
    return cell.row===0?'| '+raw+' |\n'+divider:'| L |\n'+divider+'\n| '+raw+' |'
   }
   if(row.kind==='list')return '- '+(row.prefix[0]?.Data??'')+raw
   if(row.kind==='quote')return '> '+raw
   return (row.prefix[0]?.Data??'')+raw
  })
  const parsed=readBlockNodes(context.join('\n\n---\n\n'),m.revision,render)
  if(!parsed||parsed.length!==2*rows.length-1)return
  for(let i=0;i<rows.length;i++){
   const c=rows[i],r=parsed[2*i],k=c.row.kind
   if(i&&parsed[2*i-1].Type!=='NodeThematicBreak')return
   let leaf=r
   if(k==='list'){if(r.Type!=='NodeList'||kids(r).length!==1||kids(kids(r)[0]).length!==1)return;leaf=kids(kids(r)[0])[0]}
   if(k==='quote'){if(r.Type!=='NodeBlockquote')return;const labels=kids(r).filter(n=>n.Type!=='NodeBlockquoteMarker');if(labels.length!==1)return;leaf=labels[0]}
   if(k==='cell'){
    if(r.Type!=='NodeTable')return
    const head=kids(r)[0],rr=c.row.cell!.row===0?head&&kids(head)[0]:kids(r)[1]
    if(!rr||kids(rr).length!==1)return
    leaf=kids(rr)[0]
   }
   if(!leaf||!valid(c.row.node,leaf))return
  }
  return edit
 }
 const actual=nodesOf(edit,render)
 if(actual&&actual.length===base.length&&base.every((n,i)=>valid(n,actual[i]))){
  Object.freeze(edit)
  offsetsAfter.set(edit,{model:m,result:actual,rows,first:parts[0],last:parts.at(-1)!});return edit
 }
}
// Removing a whole, otherwise plain leaf list row can also mean removing
// its list format. Never promote a task checkbox, parent or unselected child.
export function planPlainListExit(m:BlockModel,parts:RowPart[],render:RenderAstJson,preview=false):Edit|undefined{
 if(parts.length!==1||specialParts(parts))return
 const {row,a,b,item,index}=parts[0],base=blockWitnesses(m),block=m.blocks[index]
 if(!base||a!==0||b!==row.visible.length||row.prefix.length||row.tree.some(n=>n.mark)||item<0)return
 const raw=m.source.slice(block.start,block.end),group=mapListSource(base[index],raw,true)
 const i=group?.items.findIndex(x=>kids(x.node)[0]===row.node)??-1
 if(!group||i<0||kids(group.items[i].node).length!==1)return
 const left=i?listPart(group,0,i-1,raw):undefined
 const right=i+1<group.items.length?listPart(group,i+1,group.items.length-1,raw):undefined
 if(i&&!left||i+1<group.items.length&&!right)return
 const pieces=[...(left?[left]:[]),exactPart(row.visible,row.node),...(right?[right]:[])]
 const edit=newEdit(m,block.start,block.end,pieces.map(p=>p.text).join(nl(raw)+nl(raw)))
 if(preview){
  const paragraph=readBlockNodes(row.visible,m.revision,render)
  return paragraph?.length===1&&equal(paragraph[0],row.node)?edit:undefined
 }
 const after=nodesOf(edit,render)
 if(after&&checkSplice(base,after,index,index,pieces))return edit
}
// A format can be native even where the block conversion model cannot edit
// the surrounding structure. Prove an inline-only edit without rebuilding a
// heading, table cell, quote, image or other sibling from its rendered text.
export const clearProbe='LmdClearWitnessQx7'
export function clearLeafPlan(source:string,revision:number,start:number,end:number,render:RenderAstJson,
 scopeStart=0,scopeEnd=source.length,whole?:{model:BlockModel;index:number}):Conversion|undefined{
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||scopeStart<0||scopeEnd>source.length||
     start<scopeStart||end>scopeEnd||start>=end||end-start>4096||!boundary(source,start)||!boundary(source,end))return
 const scope=source.slice(scopeStart,scopeEnd),a=start-scopeStart,b=end-scopeStart,chosen=scope.slice(a,b)
 if(scope.length>128*1024||/[\r\n]/.test(chosen)||scope.includes(clearProbe))return
 const probe=scope.slice(0,a)+clearProbe+scope.slice(b)
 const proved=readBlockNodes(probe,revision,render);if(!proved)return
 type Found={path:number[];span:ClearNode}
 let found:Found|undefined
 const visit=(nodes:readonly AstJsonObject[],path:number[])=>{
  for(let i=0;i<nodes.length&&!found;i++){
   const n=nodes[i],p=[...path,i]
   if(n.Type==='NodeParagraph'||n.Type==='NodeHeading'||n.Type==='NodeTableCell'){
    for(const c of kids(n)){
     const leaf=clearNode(c)
     if(leaf?.mark&&leaf.text.includes(clearProbe)){found={path:p,span:leaf};return}
    }
   }else if(['NodeBlockquote','NodeList','NodeListItem','NodeTable','NodeTableHead','NodeTableRow'].includes(String(n.Type)))visit(kids(n),p)
  }
 }
 visit(proved,[]);if(!found)return
 const {span,path}=found as Found,ri=span.raw.indexOf(clearProbe),ti=span.text.indexOf(clearProbe)
 if(ri<0||ti<0||span.text.replace(clearProbe,()=>chosen)==='lmd:toggle'||!glyphBoundary(source,start)||!glyphBoundary(source,end))return
 const checkSpan=(n:ClearNode):boolean=>!isOpaqueMark(n)?n.children.every(checkSpan):!n.text.includes(clearProbe)||n.text===clearProbe
 if(!checkSpan(span))return
 const raw=span.raw.replace(clearProbe,()=>chosen),left=a-ri,right=left+raw.length
 if(left<0||scope.slice(left,right)!==raw)return
 const replacement=clearSlice([span],0,ti,false)+chosen+clearSlice([span],ti+clearProbe.length,span.text.length,false)
 const changed=scope.slice(0,left)+replacement+scope.slice(right)
 // Validate geometry and *semantics*. In particular '--', literal backticks
 // or a partial link must not turn neighbouring text into Markdown syntax.
 // Unknown siblings are compared as opaque nodes, not flattened/dropped.
 function signature(n:AstJsonObject,rule:'raw'|'before'|'after'){
  const out:unknown[]=[]
  for(const c of kids(n)){
   const x=clearNode(c);if(!x){out.push(c);continue}
   const sig=clearSignature([x])
   const offset=rule==='raw'?-1:x.text.indexOf(clearProbe)
   for(let i=0;i<sig.length;i++){
    if(i!==offset){out.push(sig[i]);continue}
    for(let k=0;k<chosen.length;k++)out.push({char:chosen[k],marks:rule==='before'?sig[i].marks:[]})
    i+=clearProbe.length-1
   }
  }
  return out
 }
 function verifies(nodes:readonly AstJsonObject[]|undefined,rule:'before'|'after'){
  if(!nodes)return false
  let old=proved!,now=nodes
  for(let depth=0;depth<path.length;depth++){
   const i=path[depth]
   if(i>=now.length||!sameOutside(old,now,i,i))return false
   const n=old[i],v=now[i]
   let props:AstJsonObject={...n,Children:null}
   // Pinned Lute duplicates the complete table source in NodeTable.Data.
   // Prove its *exact* selected byte change; never ignore it wholesale.
   if(n.Type==='NodeTable'&&typeof n.Data==='string'){
    const at=n.Data.indexOf(clearProbe)-ri
    if(at<0||n.Data.slice(at,at+span.raw.length)!==span.raw)return false
    props={...props,Data:n.Data.slice(0,at)+(rule==='before'?raw:replacement)+n.Data.slice(at+span.raw.length)}
   }
   if(!equal(props,{...v,Children:null}))return false
   if(depth===path.length-1){
    const expected=opaqueNodes(old[i]).flatMap(o=>{
     if(clearNode(o)?.text!==clearProbe)return [o]
     // Exactly one full label was explicitly cleared. Its destination, metadata
     // and delimiters must match the old AST; every *other* opaque node survives
     // in the same order and shape. Never split or duplicate link/code nodes.
     if(rule==='after')return []
     return [{...o,Children:kids(o).map(c=>(c.Type==='NodeLinkText'||c.Type==='NodeCodeSpanContent')&&c.Data===clearProbe?{...c,Data:chosen}:c)}]
    })
    return equal(opaqueNodes(now[i]),expected)&&equal(signature(old[i],rule),signature(now[i],'raw'))
   }
   old=kids(old[i]);now=kids(now[i])
  }
  return false
 }
 const before=readBlockNodes(scope,revision,render),after=readBlockNodes(changed,revision,render)
 if(!verifies(before,'before')||!verifies(after,'after'))return
 const from=scopeStart+left,to=scopeStart+right,expectedText=source.slice(0,from)+replacement+source.slice(to)
 if(scopeStart!==0||scopeEnd!==source.length){
  // A compact proof cannot see a reference definition elsewhere. For an
  // actual scoped edit, compare its before/after subtree with the complete
  // document's respective trees and preserve every other root verbatim.
  if(!whole||whole.model.source!==source||whole.model.revision!==revision)return
  const i=whole.index,base=blockWitnesses(whole.model),full=readBlockNodes(expectedText,revision,render)
  if(before?.length!==1||after?.length!==1||!base||!full||!sameOutside(base,full,i,i)||
     !equal(base[i],before[0])||!equal(full[i],after[0]))return
 }
 return {id:'clear',label:'清除格式',plan:{ok:true,kind:'edit',operation:'convert',baseText:source,baseRevision:revision,start:from,end:to,replacement,expectedText,selection:null}}
}
