// Bounds come from the original Markdown (UTF-16, never rendered innerText).
// Parse proposed commands only for an explicit right click; each command
// must preserve every unrelated AST subtree before it can reach the writer.
import {blockWitnesses,readBlockNodes,sameBlockAst,type BlockModel} from './block-model'
import {planBlockTransaction,type BlockPlan} from './block-transaction'
import {mapListSource} from './list-item-move'
import type {AstJsonObject,RenderAstJson} from './ast-view'
type Edit=Extract<BlockPlan,{kind:'edit'}>
type ListGroup=NonNullable<ReturnType<typeof mapListSource>>
export type Pick={start:number;end:number;exactText?:boolean}
export type Conversion={id:'heading'|'inline'|'fence'|'fold';label:string;plan:Edit}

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
 if(!group)return
 const first=group.items.findIndex(x=>x.start<=start-b.start&&start-b.start<x.end)
 const last=group.items.findIndex(x=>x.start<end-b.start&&end-b.start<=x.end)
 if(first<0||last<first)return
 const low=group.items[first],high=group.items[last]
 if(first===last&&(start-b.start>low.start+low.indent+low.marker.length+low.pad.length||end-b.start<high.end))return
 // Do not take a branch which wasn't included in the selection. A rich
 // "end of item" point already accounts for the item's final descendant.
 if(high.children.some(c=>c.items.at(-1)!.end>end-b.start))return
 const all=first===0&&last===group.items.length-1,bullet=/^[-*+]$/.test(low.marker)?low.marker:'-'
 if(!all&&!/^[-*+]$/.test(low.marker))return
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
export function selectionConversions(m:BlockModel,pick:Pick,render:RenderAstJson):Conversion[]{
 const nodes=blockWitnesses(m),{source,blocks}=m,{start}=pick
 let end=pick.end
 if(!nodes||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>source.length||end<=start||!boundary(source,start)||!boundary(source,end))return []
 // Keyboard selection of whole source lines often includes the next LF.
 while(end>start&&/[\r\n]/.test(source[end-1]))end--
 const first=blocks.findIndex(b=>start>=b.start&&start<b.end),last=blocks.findIndex(b=>end>b.start&&end<=b.end)
 if(first<0||last<first)return []
 // The movable flag is a whole-root AST proof, not permission to rewrite
 // fold markers: listFold must also prove the exact wrapped child subtrees.
 const protectedRun=blocks.slice(first,last+1).some(b=>b.protected)
 const foldInsideVerifiedList=first===last&&blocks[first].type==='NodeList'&&blocks[first].movable
 if(protectedRun&&!foldInsideVerifiedList)return []
 const out:Conversion[]=[],a=blocks[first],b=blocks[last],run=nodes.slice(first,last+1),all=run.every(n=>n.Type==='NodeParagraph')
 const whole=start===a.start&&end===b.end,selected=source.slice(start,end)
 if(first===last||whole){
  if(all||first===last&&nodes[first].Type==='NodeHeading'){
   const h=planBlockTransaction(m,{first,last},{type:'convert',to:'h3'},render)
   if(h.ok&&h.kind==='edit')out.push({id:'heading',label:'段落转为三级标题',plan:h})
  }
 }
 if(first===last&&!protectedRun&&pick.exactText!==false&&(all||nodes[first].Type==='NodeList')){
  const p=inlinePlan(m,first,start,end,render)
  if(p)out.push({id:'inline',label:'转为行内代码',plan:p})
 }
 if(all){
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
 let fold:Edit|undefined
 if(first===last&&nodes[first].Type==='NodeList')fold=listFold(m,first,start,end,render)
 else if(run.every(n=>n.Type==='NodeParagraph'||n.Type==='NodeList')){
  // A mouse selection starts at the first visible letter, not the painted
  // bullet. When multiple independent lists are selected (e.g. different
  // authored bullet types), include only the first proven marker prefix.
  const prefix=run[0].Type==='NodeList'?/^( *)(?:[-+*]|\d{1,9}[.)]) {1,4}/.exec(source.slice(a.start,a.end))?.[0]:undefined
  if(end!==b.end||start!==a.start&&!(prefix&&start<=a.start+prefix.length))return out
  const p=newEdit(m,a.start,end,'- '+foldLabel+nl(source)+(run.length>1||run[0].Type==='NodeParagraph'?nl(source):'')+indent(source.slice(a.start,end)))
  const got=nodesOf(p,render)
  if(got&&sameOutside(nodes,got,first,last)&&equal(wrapperBody(got[first]),run))fold=p
 }
 if(fold)out.push({id:'fold',label:'收进一个折叠列表',plan:fold})
 return out
}
