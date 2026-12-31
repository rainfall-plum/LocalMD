// Bounds come from the original Markdown (UTF-16, never rendered innerText).
// Parse proposed commands only for an explicit toolbar action; each command
// must preserve every unrelated AST subtree before it can reach the writer.
import {blockWitnesses,readBlockNodes,sameBlockAst,type BlockModel} from './block-model'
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
function clearNode(n:AstJsonObject):ClearNode|undefined{
 const c=kids(n),data=(v:AstJsonObject)=>typeof v.Data==='string'?v.Data:undefined
 if(n.Type==='NodeText'&&typeof n.Data==='string'&&!/[\r\n]/.test(n.Data))return {raw:n.Data,text:n.Data,open:'',close:'',children:[],mark:''}
 let open:string|undefined,close:string|undefined,inner:ClearNode[]=[]
 if(['NodeStrong','NodeEmphasis','NodeStrikethrough'].includes(String(n.Type))){
  if(c.length<3)return
  open=data(c[0]);close=data(c.at(-1)!)
  if(!open||!close||open!==close||!/^([*_]{1,2}|~{1,2})$/.test(open))return
  for(const child of c.slice(1,-1)){const v=clearNode(child);if(!v)return;inner.push(v)}
 }else if(n.Type==='NodeCodeSpan'&&c.length===3&&c[1].Type==='NodeCodeSpanContent'){
  open=data(c[0]);close=data(c[2]);const text=data(c[1])
  if(!open||open!==close||!text||/[\r\n]/.test(text))return
  inner=[{raw:text,text,open:'',close:'',children:[],mark:''}]
 }else if(n.Type==='NodeLink'&&c.length===6&&c[0].Type==='NodeOpenBracket'&&c[1].Type==='NodeLinkText'&&c[4].Type==='NodeLinkDest'){
  const text=data(c[1]);if(!text||c.some(x=>data(x)===undefined)||/[\r\n]/.test(text))return
  open=data(c[0]);close=c.slice(2).map(x=>data(x)).join('')
  inner=[{raw:text,text,open:'',close:'',children:[],mark:''}]
 }else return
 if(open===undefined||close===undefined)return
 return {raw:open+inner.map(x=>x.raw).join('')+close,text:inner.map(x=>x.text).join(''),open,close,children:inner,mark:String(n.Type)+':'+open+':'+close}
}
function clearNodes(n:AstJsonObject):ClearNode[]|undefined{
 if(n.Type!=='NodeParagraph')return
 const out:ClearNode[]=[]
 for(const c of kids(n)){const item=clearNode(c);if(!item)return;out.push(item)}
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
 const raw=m.source.slice(block.start,block.end),text=list.map(x=>x.text).join('')
 if(list.map(x=>x.raw).join('')!==raw||text.length>4096)return
 const range=observed===undefined?clearOffsets(list,pick.start-block.start,pick.end-block.start):observed===text?pick:undefined
 if(!range)return
 const {start,end}=range
 if(start<0||end>text.length||start>=end||!boundary(text,start)||!boundary(text,end))return
 const sig=clearSignature(list)
 if(!sig.slice(start,end).some(x=>x.marks.length))return
 const replacement=clearSlice(list,0,start,false)+clearSlice(list,start,end,true)+clearSlice(list,end,text.length,false)
 const plan=newEdit(m,block.start,block.end,replacement),after=nodesOf(plan,render)
 if(!after||!sameOutside(blocks,after,index,index))return
 const next=clearNodes(after[index]);if(!next)return
 const expected=sig.map((v,i)=>i>=start&&i<end?{char:v.char,marks:[]}:v)
 if(!equal(clearSignature(next),expected))return
 return {id:'clear',label:'清除格式',plan}
}
// One line of visible inline content has its own owner. A list marker is
// structure, never part of that line's text range. Keep repeated labels
// distinct by (proved root, preorder list-item ordinal), not a text search.
export type InlineRowPick={index:number;item:number;start:number;end:number;observed?:string}
export type RowAction='bold'|'italic'|'strike'|'clear'
type Row={node:AstJsonObject;from:number;to:number;tree:ClearNode[];visible:string;prefix:AstJsonObject[]}
type RowPart={row:Row;a:number;b:number;index:number;item:number}
const rowMarker={bold:'**',italic:'*',strike:'~~'}
const rowKind={bold:'NodeStrong',italic:'NodeEmphasis',strike:'NodeStrikethrough'}
function labelRows(m:BlockModel,index:number):(Row|undefined)[]|undefined{
 const block=m.blocks[index],root=blockWitnesses(m)?.[index]
 if(!block||!root||block.protected)return
 const raw=m.source.slice(block.start,block.end)
 function label(node:AstJsonObject|undefined,from:number,end:number):Row|undefined{
  if(node?.Type!=='NodeParagraph')return
  const c=kids(node),prefix=c[0]?.Type==='NodeTaskListItemMarker'?[c[0]]:[]
  if(prefix.length){
   const check=String(prefix[0].Data)
   if(!m.source.startsWith(check,from))return
   from+=check.length
  }
  const tree=clearNodes({...node,Children:c.slice(prefix.length)})
  if(!tree||tree.map(x=>x.raw).join('')!==m.source.slice(from,end))return
  return {node,tree,from,to:end,visible:tree.map(x=>x.text).join(''),prefix}
 }
 if(root.Type==='NodeParagraph')return [label(root,block.start,block.end)]
 if(root.Type!=='NodeList')return
 const g=mapListSource(root,raw,true);if(!g)return
 const rows:(Row|undefined)[]=[]
 function walk(group:ListGroup){
  for(const row of group.items){
   const lf=raw.indexOf('\n',row.start),stop=Math.min(lf<0?row.end:lf,row.end),end=stop-(raw[stop-1]==='\r'?1:0)
   rows.push(label(kids(row.node)[0],block.start+row.start+row.indent+row.marker.length+row.pad.length,block.start+end))
   row.children.forEach(walk)
  }
 }
 walk(g);return rows
}
// This preparation does not parse candidates. Full-document validation runs
// only for a command the user chooses. At most 128 selected labels participate.
export function prepareInlineRows(m:BlockModel,selection:InlineRowPick[]|Pick):RowPart[]|undefined{
 const parts:RowPart[]=[]
 if(Array.isArray(selection)){
  const cache=new Map<number,ReturnType<typeof labelRows>>()
  if(!selection.length||selection.length>128)return
  for(const p of selection){
   if(!cache.has(p.index))cache.set(p.index,labelRows(m,p.index))
   const r=cache.get(p.index)?.[Math.max(p.item,0)]
   if(!r||p.observed!==r.visible||p.start<0||p.end>r.visible.length||p.start>=p.end||
    !boundary(r.visible,p.start)||!boundary(r.visible,p.end)||parts.length&&parts.at(-1)!.row.to>r.from)return
   parts.push({row:r,a:p.start,b:p.end,index:p.index,item:p.item})
  }
 }else{
  const {start,end}=selection
  if(start<0||end>m.source.length||start>=end||!boundary(m.source,start)||!boundary(m.source,end))return
  for(const block of m.blocks){
   if(block.start>=end||block.end<=start)continue
   const rows=labelRows(m,block.index)
   // A source selection can contain syntax not visible on screen. Restrict
   // this path to documents where every touched list line has an exact owner.
   if(!rows||rows.some(r=>!r))return
   const covered:{start:number;end:number}[]=[]
   for(let i=0;i<rows.length;i++){
    const r=rows[i]!,a=Math.max(start,r.from),b=Math.min(end,r.to)
    if(a>=b)continue
    const visible=clearOffsets(r.tree,a-r.from,b-r.from)
    if(visible)parts.push({row:r,a:visible.start,b:visible.end,index:block.index,item:block.type==='NodeList'?i:-1})
    if(parts.length>128)return
    covered.push({start:a,end:b})
   }
   let at=Math.max(start,block.start)
   for(const c of [...covered,{start:Math.min(end,block.end),end:Math.min(end,block.end)}]){
    const gap=m.source.slice(at,c.start)
    if(gap&&!/^([ \t\r\n]|[-+*]|\d+[.)]|\[[ xX]\])*$/.test(gap))return
    at=c.end
   }
  }
 }
 return parts.length?parts:undefined
}
function stripMark(nodes:ClearNode[],kind:string):ClearNode[]{
 return nodes.flatMap(n=>{
  if(!n.mark)return [n]
  const children=stripMark(n.children,kind)
  if(n.mark.startsWith(kind+':'))return children
  return [{...n,children,raw:n.open+children.map(x=>x.raw).join('')+n.close}]
 })
}
export function planRowFormatting(m:BlockModel,parts:RowPart[],action:RowAction,render:RenderAstJson,preview=false):Edit|undefined{
 const base=blockWitnesses(m)
 if(!base||!parts.length||parts.length>128)return
 const normal=(marks:string[])=>marks.slice().sort()
 const kind=action==='clear'?'':rowKind[action],marker=action==='clear'?'':rowMarker[action]
 const has=(mks:string[])=>mks.some(x=>x.startsWith(kind+':'))
 const spans=parts.map(p=>{
  const sig=clearSignature(p.row.tree)
  let {a,b}=p
  // CommonMark requires emphasis to bind to non-whitespace. Never move a
  // leading/trailing space across its list marker or another label.
  if(action!=='clear'){while(a<b&&/\s/.test(p.row.visible[a]))a++;while(b>a&&/\s/.test(p.row.visible[b-1]))b--}
  return {...p,a,b,sig}
 }).filter(p=>p.a<p.b)
 if(!spans.length)return
 const remove=action!=='clear'&&spans.every(p=>p.sig.slice(p.a,p.b).every(x=>has(x.marks)))
 const changes=new Map<AstJsonObject,{expect:{char:string;marks:string[]}[];prefix:AstJsonObject[]}>()
 const samples:{source:string;node:AstJsonObject}[]=[]
 let at=spans[0].row.from,replacement='',end=at
 for(const {row,a,b,sig} of spans){
  const head=clearSlice(row.tree,0,a,false),tail=clearSlice(row.tree,b,row.visible.length,false)
  const selected=sig.slice(a,b);let middle:string
  if(action==='clear'){
   if(!selected.some(x=>x.marks.length))continue
   middle=row.visible.slice(a,b)
  }else if(remove)middle=clearSlice(stripMark(row.tree,kind),a,b,false)
  else{
   if(selected.every(x=>has(x.marks)))continue
   // Reapply once around this range; retain other marks rather than acquiring
   // a second copy of the target format inside an already styled subrange.
   middle=marker+clearSlice(stripMark(row.tree,kind),a,b,false)+marker
  }
  replacement+=m.source.slice(end,row.from)+head+middle+tail;end=row.to
  const expect=sig.map((v,i)=>{
   if(i<a||i>=b)return {char:v.char,marks:normal(v.marks)}
   const marks=action==='clear'?[]:v.marks.filter(x=>!x.startsWith(kind+':'))
   if(!remove&&action!=='clear')marks.push(kind+':'+marker+':'+marker)
   return {char:v.char,marks:normal(marks)}
  })
  changes.set(row.node,{expect,prefix:row.prefix})
  if(preview)samples.push({source:'- '+(row.prefix[0]?.Data??'')+head+middle+tail,node:row.node})
 }
 if(!changes.size)return
 const edit=newEdit(m,at,end,replacement)
 function valid(before:AstJsonObject,after:AstJsonObject):boolean{
  const diff=changes.get(before)
  if(diff){
   if(after.Type!==before.Type||!equal({...before,Children:[]},{...after,Children:[]})||!equal(kids(after).slice(0,diff.prefix.length),diff.prefix))return false
   const next=clearNodes({...after,Children:kids(after).slice(diff.prefix.length)})
   return !!next&&equal(clearSignature(next).map(v=>({char:v.char,marks:normal(v.marks)})),diff.expect)
  }
  const c=kids(before),d=kids(after)
  return equal({...before,Children:null},{...after,Children:null})&&c.length===d.length&&c.every((n,i)=>valid(n,d[i]))
 }
 // Prove menu eligibility on compact, independent list-label samples. The
 // parser must retain exactly one paragraph with the expected mark signature
 // per label, including original checkbox state. No full document is parsed
 // for each icon; the actual click still proves the complete candidate AST.
 if(preview){
  const roots=readBlockNodes(samples.map(x=>x.source).join('\n'),m.revision,render)
  if(!roots||roots.some(r=>r.Type!=='NodeList'))return
  const items=roots.flatMap(kids)
  if(items.length===samples.length&&items.every((li,i)=>li.Type==='NodeListItem'&&kids(li).length===1&&valid(samples[i].node,kids(li)[0])))return edit
  return
 }
 const actual=nodesOf(edit,render)
 if(actual&&actual.length===base.length&&base.every((n,i)=>valid(n,actual[i])))return edit
}
// Removing a whole, otherwise plain leaf list row can also mean removing
// its list format. Never promote a task checkbox, parent or unselected child.
export function planPlainListExit(m:BlockModel,parts:RowPart[],render:RenderAstJson,preview=false):Edit|undefined{
 if(parts.length!==1)return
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
 if(ri<0||ti<0||span.text.replace(clearProbe,()=>chosen)==='lmd:toggle')return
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
   if(depth===path.length-1)return equal(signature(old[i],rule),signature(now[i],'raw'))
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
