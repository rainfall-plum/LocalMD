// Logical-row structural edits. All item ownership comes from a revision-local
// block witness and mapped source list, never a visible-text search. A complete
// candidate parse must match the intended tree before returning an edit.
import {blockWitnesses,buildBlockModel,readBlockNodes,sameBlockAst,type BlockModel} from './block-model'
import {mapListSource} from './list-item-move'
import type {BlockPlan} from './block-transaction'
import type {AstJsonObject,RenderAstJson} from './ast-view'
import {selectionConversions,structuralRowSourceRange,structuralRowSourceRangeWithObservation,verifiedRowCandidate,type InlineRowPick} from './selection-conversion'
import {tableSlots} from './selection-table-slots'

export type StructuralRow={index:number;item:number;cell?:{row:number;column:number};path?:number[];start:number;end:number;complete?:boolean;taskBodyStart?:1}
export type StructuralRuleAction='ordered'|'bullet'|'fold'|'clear'
type Edit=Extract<BlockPlan,{kind:'edit'}>
type Group=NonNullable<ReturnType<typeof mapListSource>>
type Item=Group['items'][number]
const kids=(n:AstJsonObject)=>Array.isArray(n.Children)?n.Children as AstJsonObject[]:[]
const equal=sameBlockAst
const listData=(n:AstJsonObject)=>n.ListData as AstJsonObject|undefined
const kind=(n:AstJsonObject)=>Number(listData(n)?.Typ??0)
const family=(marker:string,typ:number)=>typ+':'+marker.at(-1)
const isOrdered=(marker:string)=>/^\d/.test(marker)
const lineBreak=(s:string)=>s.includes('\r\n')?'\r\n':'\n'
const nodeText=(s:string)=>({Type:'NodeText',Data:s})
const isFold=(p:AstJsonObject|undefined)=>!!p&&kids(p)[0]?.Type==='NodeCodeSpan'&&kids(kids(p)[0]).some(n=>n.Type==='NodeCodeSpanContent'&&n.Data==='lmd:toggle')

type RowItem={text:string;marker:string;typ:number;indent:number;check:(n:AstJsonObject,number:number)=>boolean;id?:number;gap?:string}
type Piece={text:string;check:(n:AstJsonObject)=>boolean;items?:RowItem[];gap?:string}
const exact=(text:string,n:AstJsonObject):Piece=>({text,check:a=>equal(n,a)})
function shiftText(text:string,delta:number){
 if(!delta)return text
 const rows=text.split('\n')
 for(let i=0;i<rows.length;i++){
  if(!rows[i].trim())continue
  const width=/^ */.exec(rows[i])![0].length
  if(width+delta<0)return
  rows[i]=' '.repeat(width+delta)+rows[i].slice(width)
 }
 return rows.join('\n')
}
function own(n:AstJsonObject){const out={...n};delete out.Children;if(out.ListData){const d={...out.ListData as AstJsonObject};delete d.Tight;delete d.Num;out.ListData=d}return out}
function expectedItem(n:AstJsonObject,marker:string,typ:number,body:Piece[],original?:AstJsonObject){
 if(n.Type!=='NodeListItem'||n.Data!==marker||kind(n)!==typ||kids(n).length!==body.length)return false
 if(original&&!equal(own(n),own(original)))return false
 return body.every((p,i)=>p.check(kids(n)[i]))
}
function listPiece(items:RowItem[],join:string):Piece{
 const text=items.map((r,i)=>i?(r.gap??join)+r.text:r.text).join('')
 const first=items[0],base=isOrdered(first.marker)?Number.parseInt(first.marker,10):-1
 return {text,items,check:n=>n.Type==='NodeList'&&kind(n)===first.typ&&kids(n).length===items.length&&
  equal(own(n).ListData,own(kids(n)[0]).ListData)&&Number(listData(n)?.Num??-1)===base&&kids(n).every((a,i)=>Number(listData(a)?.Num??-1)===(base<0?-1:base+i)&&items[i].check(a,base<0?-1:base+i))}
}
function combine(parts:Piece[],join:string){
 const out:Piece[]=[]
 for(const p of parts){
  const a=out.at(-1),x=a?.items?.at(-1),y=p.items?.[0]
  if(a?.items&&p.items&&x&&y&&x.indent===y.indent&&family(x.marker,x.typ)===family(y.marker,y.typ)){
   const merged=listPiece([...a.items,{...y,gap:p.gap??join},...p.items.slice(1)],join);merged.gap=a.gap;out[out.length-1]=merged
  }else out.push(p)
 }
 return out
}
function joined(parts:Piece[],join:string){return parts.map((p,i)=>i?(p.gap??join+join)+p.text:p.text).join('')}
function shiftPiece(p:Piece,delta:number,join:string):Piece|undefined{
 if(p.items){const items:RowItem[]=[];for(const i of p.items){const text=shiftText(i.text,delta);if(text===undefined)return;items.push({...i,text,indent:i.indent+delta})}return {...listPiece(items,join),gap:p.gap}}
 const text=shiftText(p.text,delta);return text===undefined?undefined:{...p,text}
}
function labelFor(item:Item,raw:string){
 const prefix=item.start+item.indent+item.marker.length+item.pad.length,lf=raw.indexOf('\n',prefix),stop=Math.min(item.end,lf<0?item.end:lf),end=stop-(raw[stop-1]==='\r'?1:0)
 const p=kids(item.node)[0],text=raw.slice(prefix,end)
 if(p?.Type!=='NodeParagraph'||!text.trim()||isFold(p)||/<!-- localmd:ol:[1ai] -->/.test(text))return
 return {p,text,prefix,end}
}
function removeTask(p:AstJsonObject,text:string){
 const ch=kids(p),marker=ch[0],next=ch[1],prefix=/^\[[ xX]\] /.exec(text)?.[0]
 if(marker?.Type!=='NodeTaskListItemMarker'||!prefix||next?.Type!=='NodeText'||typeof next.Data!=='string'||!next.Data.startsWith(' '))return
 const tail=next.Data.slice(1),children=[...(tail?[nodeText(tail)]:[]),...ch.slice(2)]
 return {p:{...p,Children:children},text:text.slice(prefix.length)}
}
function makeItem(row:Item,raw:string,body:Piece[],marker=row.marker,typ=kind(row.node),text=raw.slice(row.start,row.end),indent=row.indent,changed=false,id?:number):RowItem{
 return {marker,typ,text,indent,id,check:n=>expectedItem(n,marker,typ,body,changed?undefined:row.node)}
}
function syntheticItem(marker:string,indent:number,body:Piece[],text:string):RowItem{return {marker,typ:isOrdered(marker)?1:0,indent,text,check:n=>expectedItem(n,marker,isOrdered(marker)?1:0,body)}}

type Ownership={group:Group;row:Item;ancestors:Item[];ordinal:number}
function owners(g:Group){
 const result:Ownership[]=[]
 function walk(group:Group,ancestors:Item[]){for(const row of group.items){result.push({group,row,ancestors,ordinal:result.length});for(const child of row.children)walk(child,[...ancestors,row])}}
 walk(g,[]);return result
}
function changedIn(g:Group,selected:Set<Item>):boolean{return g.items.some(i=>selected.has(i)||i.children.some(c=>changedIn(c,selected)))}
function treeProtected(item:Item){return /"Type":"(?:NodeLinkRefDefBlock|NodeFootnotesDefBlock|NodeHTMLBlock)"/.test(JSON.stringify(item.node))}
function rewriteGroup(g:Group,raw:string,selected:Set<Item>,action:Exclude<StructuralRuleAction,'fold'>,join:string):Piece[]|undefined{
 const results:Piece[]=[]
 // A list style is list-scoped, not inline user text. A split of a styled OL
 // requires the existing dedicated style relocation proof; do not silently
 // consume that marker by converting or clearing it.
 if(changedIn(g,selected)&&g.items.some(i=>/<!-- localmd:ol:[1ai] -->/.test(raw.slice(i.start,Math.min(i.end,raw.indexOf('\n',i.start)<0?i.end:raw.indexOf('\n',i.start))))))return
 let previous:Item|undefined,number=0
 for(const item of g.items){
  const target=selected.has(item),childChange=item.children.some(c=>changedIn(c,selected)),ct=kids(item.node),oldRaw=raw.slice(item.start,item.end)
  const oldGap=previous?raw.slice(previous.end,item.start):undefined;previous=item
  let pieces:Piece[]=[]
  if(!target&&!childChange){
   const p=makeItem(item,raw,ct.map(n=>exact('',n)));pieces=[listPiece([p],join)];number=0
  }else{
   const label=labelFor(item,raw)
   if(!label||ct.slice(1).some(n=>n.Type!=='NodeList')||target&&treeProtected(item))return
   // Prove the whole source label/children shape: no continuation or other
   // node can be accidentally dropped while splitting/promoting this owner.
   const childParts:Piece[]=[]
   let tail=label.end
   for(const child of item.children){
    const from=child.items[0].start,to=child.items.at(-1)!.end,gap=raw.slice(tail,from)
    if(gap.trim()||from<tail)return
    const inner=rewriteGroup(child,raw,selected,action,join);if(!inner?.length)return
    inner[0]={...inner[0],gap};childParts.push(...inner);tail=to
   }
   if(raw.slice(tail,item.end).trim())return
   const children=combine(childParts,join+join)
   if(children.length)children[0].gap=childParts[0].gap
   if(target&&action==='clear'){
    const stripped=kind(item.node)===3?removeTask(label.p,label.text):{p:label.p,text:label.text}
    if(!stripped)return
    pieces=[exact(' '.repeat(item.indent)+stripped.text,stripped.p)]
    for(const child of children){
     const shifted=shiftPiece(child,-item.marker.length-item.pad.length,join);if(!shifted)return
     shifted.gap=join+join;pieces.push(shifted)
    }
    number=0
   }else{
    const desired=action==='ordered'?1:0,convert=target&&action!=='clear'&&kind(item.node)!==desired
    // A task's checked state may only be removed by the explicitly approved
    // structural clear; do not silently discard it during list conversion.
    if(convert&&kind(item.node)===3)return
    const marker=convert?(desired===1?String(++number)+'.':'-'):item.marker
    if(!convert)number=0
    const delta=marker.length-item.marker.length,desc:Piece[]=[]
    for(const child of children){const shifted=shiftPiece(child,delta,join);if(!shifted)return;desc.push(shifted)}
    let text=raw.slice(item.start,label.end)
    if(convert)text=' '.repeat(item.indent)+marker+raw.slice(item.start+item.indent+item.marker.length,label.end)
    if(desc.length)text+=(desc[0].gap??join)+joined(desc,join)
    // For a marker-only change keep every original descendant byte including
    // inter-child spacing, except necessary indentation width adjustment.
    if(!childChange){
     const originalTail=raw.slice(label.end,item.end),shifted=shiftText(originalTail,delta)
     if(shifted===undefined)return
     text=raw.slice(item.start,item.start+item.indent)+marker+raw.slice(item.start+item.indent+item.marker.length,label.end)+shifted
    }
    const expected=[exact('',label.p),...desc]
    const row=makeItem(item,raw,expected,marker,convert?desired:kind(item.node),text,item.indent,convert)
    pieces=[listPiece([row],join)]
   }
  }
  if(!pieces.length)return
  // Keep the original gap within surviving homogeneous runs. Changed list
  // families/paragraphs require a blank separator to preserve AST ownership.
  const prev=results.at(-1)?.items?.at(-1),first=pieces[0].items?.[0]
  if(results.length)pieces[0].gap=prev&&first&&family(prev.marker,prev.typ)===family(first.marker,first.typ)?oldGap??join:join+join
  results.push(...pieces)
 }
 return combine(results,join)
}

function makeEdit(m:BlockModel,expectedText:string):Edit|undefined{
 if(m.source===expectedText)return
 let start=0,end=m.source.length,tail=expectedText.length
 while(start<end&&start<tail&&m.source[start]===expectedText[start])start++
 while(end>start&&tail>start&&m.source[end-1]===expectedText[tail-1]){end--;tail--}
 // Never split a UTF-16 surrogate in the edit envelope.
 if(/[\uD800-\uDBFF]/.test(m.source[start-1]??''))start--
 if(/[\uDC00-\uDFFF]/.test(m.source[end]??'')){end++;tail++}
 return {ok:true,kind:'edit',operation:'convert',baseText:m.source,baseRevision:m.revision,start,end,replacement:expectedText.slice(start,tail),expectedText,selection:null}
}
function rowIdentity(rows:readonly StructuralRow[]){
 if(!rows.length||rows.length>128)return false
 let previous:StructuralRow|undefined
 for(const row of rows){
  if(!Number.isSafeInteger(row.index)||!Number.isSafeInteger(row.item)||row.index<0||row.item< -1||
   !Number.isSafeInteger(row.start)||!Number.isSafeInteger(row.end)||row.start<0||row.end<=row.start)return false
  if(previous&&row.index<previous.index)return false
  if(previous&&row.index===previous.index){
   if(row.cell&&previous.cell){if(row.cell.row<previous.cell.row||row.cell.row===previous.cell.row&&row.cell.column<=previous.cell.column)return false}
   else if(row.path&&previous.path){if(equal(row.path,previous.path))return false}
   else if(row.cell||previous.cell||row.path||previous.path||row.item<=previous.item)return false
  }
  previous=row
 }
 return true
}

// `rows` must have been established by the caller's DOM/source proof, and
// `inlineCleared` (clear only) must be the exact model of its verified row
// candidate. Logical indices survive that first phase because it cannot
// add/delete blocks or list owners. Commit the resulting text only ONCE.
const offsets=new WeakMap<Edit,{model:BlockModel;rows:readonly StructuralRow[];action:StructuralRuleAction}>()
function remember(plan:Edit|undefined,model:BlockModel,rows:readonly StructuralRow[],action:StructuralRuleAction){if(plan)offsets.set(plan,{model,rows:rows.map(r=>({...r})),action});return plan}
// A certified complete task Clear changes the visible coordinate system.
// The caller must prove the new selection before applying the plan; it may
// not use the old selected-content (caret-only) compatibility fallback.
export function structuralSelectionRequiresWitness(plan:Edit):boolean{
 const proof=offsets.get(plan)
 return !!proof&&proof.action==='clear'&&proof.rows.some(r=>r.taskBodyStart===1&&r.complete)
}
export function planSelectionStructuralRules(original:BlockModel,rows:readonly StructuralRow[],action:StructuralRuleAction,render:RenderAstJson,inlineCleared?:BlockModel,inlineProof?:Edit):Edit|undefined{
 if(!rowIdentity(rows)||inlineCleared&&(action!=='clear'||inlineCleared.revision!==original.revision))return
 if(action==='clear'&&rows.some(r=>!r.complete))return
 if(action==='clear')for(const row of rows)if(row.taskBodyStart!==undefined){
  // Recheck the source-backed visible endpoint before treating a task's
  // single grammar space as outside the selected body. Extra authored
  // leading whitespace needs its own preservation/projection proof.
  const source=structuralRowSourceRangeWithObservation(original,row),visible=source?.pick.observed
  if(row.taskBodyStart!==1||row.item<0||row.cell||row.path||row.start>1||row.end<=1||
    visible===undefined||visible.length!==row.end||!visible.startsWith(' ')||/^\s/u.test(visible.slice(1)))return
 }
 const model=inlineCleared??original,old=blockWitnesses(model),before=blockWitnesses(original)
 if(!old||!before||old.length!==before.length||model.blocks.length!==original.blocks.length)return
 if(inlineCleared&&(!inlineProof||inlineProof.baseText!==original.source||inlineProof.expectedText!==model.source||
   !equal(verifiedRowCandidate(inlineProof,original),old)))return
 const byRoot=new Map<number,StructuralRow[]>()
 for(const r of rows){if(!old[r.index]||before[r.index].Type!==old[r.index].Type)return;const group=byRoot.get(r.index)??[];group.push(r);byRoot.set(r.index,group)}
 if(action==='fold')return remember(foldRows(model,byRoot,render),model,rows,action)
 let previous=0,changed=false
 const expected:Piece[]=[],join=lineBreak(model.source)
 for(let i=0;i<old.length;i++){
  const b=model.blocks[i],raw=model.source.slice(b.start,b.end),node=old[i],selected=byRoot.get(i)
  let parts:Piece[]=[exact(raw,node)]
  if(selected&&node.Type==='NodeParagraph'&&action!=='clear'){
   if(b.protected||selected.length!==1||selected[0].item!==-1||selected[0].cell||/[\r\n]/.test(raw)||/^\s/.test(raw))return
   const marker=action==='ordered'?'1.':'-'
   parts=[listPiece([syntheticItem(marker,0,[exact('',node)],marker+' '+raw)],join)];changed=true
  }else if(selected&&node.Type==='NodeList'){
   if(!b.movable)return
   const g=mapListSource(node,raw,true);if(!g)return
   const all=owners(g),items=new Set<Item>()
   for(const r of selected){
    const owner=all[r.item];if(!owner||r.cell)return
    if(action==='clear'&&r.taskBodyStart===1&&kind(owner.row.node)!==3)return
    if(!isFold(kids(owner.row.node)[0]))items.add(owner.row)
   }
   const affected=items.size&&(action==='clear'||[...items].some(x=>kind(x.node)!==(action==='ordered'?1:0)))
   if(affected){const updated=rewriteGroup(g,raw,items,action,join);if(!updated?.length)return;parts=updated;changed=true}
   else if(items.size&&action!=='clear'){
    // Same-type selected lists need not change any source byte, but a
    // neighboring converted paragraph can legally merge into that list.
    // Expose its already-proven item sequence for the full candidate check.
    // Without this witness the parser's merged group looks like an unrelated
    // root loss even when every original list item is retained exactly.
    const unchanged=rewriteGroup(g,raw,new Set(),action,join)
    if(unchanged?.length&&joined(unchanged,join)===raw)parts=unchanged
   }
  }
  // A skipped heading/table/fence/quote is a separate unchanged AST root.
  if(expected.length)parts[0].gap=model.source.slice(previous,b.start)
  previous=b.end;expected.push(...parts)
 }
 const combined=combine(expected,join),next=model.source.slice(0,model.blocks[0]?.start??0)+joined(combined,join)+model.source.slice(previous)
 if(!changed)return inlineCleared?remember(makeEdit(original,next),model,rows,action):undefined
 const parsed=readBlockNodes(next,model.revision,render)
 if(!parsed||parsed.length!==combined.length||!combined.every((p,i)=>p.check(parsed[i])))return
 return remember(makeEdit(original,next),model,rows,action)
}

function foldRows(model:BlockModel,byRoot:Map<number,StructuralRow[]>,render:RenderAstJson):Edit|undefined{
 const old=blockWitnesses(model)!,selected:{start:number;end:number;root:number}[]=[],allRows:{start:number;end:number;root:number;selected:boolean}[]=[]
 for(const [i,picks] of byRoot){
  const node=old[i],b=model.blocks[i],raw=model.source.slice(b.start,b.end)
  if(node.Type==='NodeParagraph'){
   if(b.protected||picks.length!==1||picks[0].item!==-1)return
   selected.push({start:b.start,end:b.end,root:i});allRows.push({start:b.start,end:b.end,root:i,selected:true})
  }else if(node.Type==='NodeList'){
   if(!b.movable)return
   const tree=mapListSource(node,raw,true);if(!tree)return
   const own=owners(tree),picked=new Set<Item>()
   for(const p of picks){const row=own[p.item]?.row;if(!row||p.cell)return;if(isFold(kids(row.node)[0]))continue;if(!labelFor(row,raw)||treeProtected(row))return;picked.add(row)}
   for(const o of own){
    const carried=o.ancestors.some(a=>picked.has(a)),included=picked.has(o.row)
    const span={start:b.start+o.row.start,end:b.start+o.row.end,root:i}
    // An ancestor's complete source span is intentionally selected once;
    // descendants already carried by it cannot become duplicate fold rows.
    if(included&&!carried)selected.push(span)
    allRows.push({...span,selected:included||carried})
   }
  }
 }
 if(!selected.length)return
 const start=selected[0].start,end=selected.at(-1)!.end,first=selected[0].root,last=selected.at(-1)!.root
 // Never move a skipped block or undisclosed item through one fold wrapper.
 for(let i=first;i<=last;i++)if(!byRoot.has(i)||!['NodeParagraph','NodeList'].includes(String(old[i].Type)))return
 if(allRows.some(o=>!o.selected&&o.start>=start&&o.start<end))return
 // The existing planner proves common-parent, subtree, numbering and exact
 // candidate structure. Expanding the logical row changes admission only.
 return selectionConversions(model,{start,end},render,'toolbar','fold').find(c=>c.id==='fold')?.plan
}

type Logical={index:number;item:number;node:AstJsonObject;path?:number[];cell?:{row:number;column:number};from?:number;to?:number;task?:boolean}
function rowOrder(model:BlockModel):Logical[]|undefined{
 const nodes=blockWitnesses(model);if(!nodes)return
 const out:Logical[]=[]
 for(const b of model.blocks){
  const n=nodes[b.index],raw=model.source.slice(b.start,b.end),base=b.start,index=b.index
  if(n.Type==='NodeParagraph'||n.Type==='NodeHeading'){out.push({index,item:-1,node:n,from:b.start,to:b.end});continue}
  if(n.Type==='NodeTable'){
   const slots=tableSlots(n,raw)
   if(slots)for(const s of slots)out.push({index,item:-1,node:s.node,cell:{row:s.row,column:s.column},from:base+s.from,to:base+s.to})
   else out.push({index,item:-2,node:n}) // unchanged opaque root
   continue
  }
  if(n.Type==='NodeBlockquote'){
   const walk=(q:AstJsonObject,path:number[])=>kids(q).filter(c=>c.Type!=='NodeBlockquoteMarker').forEach((c,i)=>c.Type==='NodeBlockquote'?walk(c,[...path,i]):out.push({index,item:c.Type==='NodeParagraph'?-1:-2,node:c,path:[...path,i]}))
   walk(n,[]);continue
  }
  if(n.Type!=='NodeList'){out.push({index,item:-2,node:n});continue}
  const g=mapListSource(n,raw,true);if(!g){out.push({index,item:-2,node:n});continue}
  let ordinal=0
  const walk=(group:Group):boolean=>{
   for(const item of group.items){
    const itemIndex=ordinal++,prefix=item.start+item.indent+item.marker.length+item.pad.length,lf=raw.indexOf('\n',prefix),stop=Math.min(item.end,lf<0?item.end:lf),end=stop-(raw[stop-1]==='\r'?1:0),ch=kids(item.node)
    if(!ch[0])continue
    out.push({index,item:itemIndex,node:ch[0],from:base+prefix,to:base+end,task:kind(item.node)===3})
    let at=end,list=0
    for(const c of ch.slice(1)){
     if(c.Type==='NodeList'){
      const child=item.children[list++];if(!child)return false
      if(!walk(child))return false;at=child.items.at(-1)!.end;continue
     }
     // A structural clear can produce a direct paragraph under an existing
     // list owner, or a fold may carry a root paragraph. Its exact own source
     // line can be recovered by sibling order, never by searching its text.
     if(c.Type==='NodeParagraph'){
      const indent=item.indent+item.marker.length+item.pad.length
      let from=Math.min(raw.indexOf('\n',at)+1,item.end)
      if(from<=at)return false
      let to=from
      while(from<item.end){const next=raw.indexOf('\n',from);to=Math.min(item.end,next<0?item.end:next);if(raw.slice(from,to).trim())break;from=to+1}
      if(from>=item.end||!raw.startsWith(' '.repeat(indent),from))return false
      if(raw[to-1]==='\r')to--
      out.push({index,item:-2,node:c,from:base+from+indent,to:base+to});at=to
     }else{out.push({index,item:-2,node:c});at=item.end}
    }
   }
   return true
  }
  if(!walk(g))return
 }
 return out
}
function identity(row:Logical,p:StructuralRow){return row.index===p.index&&row.item===p.item&&equal(row.cell,p.cell)&&equal(row.path,p.path)}
function semanticLabel(row:Logical){
 const children=kids(row.node)
 if(row.task&&children[0]?.Type==='NodeTaskListItemMarker'){
  const next=children[1];if(next?.Type==='NodeText'&&typeof next.Data==='string'&&next.Data.startsWith(' '))return {...row.node,Children:[...(next.Data.length>1?[nodeText(next.Data.slice(1))]:[]),...children.slice(2)]}
 }
 return row.node
}

// Lazily re-index ONLY an already-proved candidate during explicit execution.
// The entire before/after logical-row sequence must match modulo the single
// requested fold title and explicitly removed task marker. Positional owner
// identity remains valid even when multiple rows contain identical labels.
export function structuralSelectionAfter(plan:Edit,render:RenderAstJson):{start:number;end:number;rows?:InlineRowPick[]}|undefined{
 const proof=offsets.get(plan);if(!proof)return
 const strictTask=structuralSelectionRequiresWitness(plan)
 const model=proof.model,next=buildBlockModel(plan.expectedText,plan.baseRevision,render,true)
 if(!next.ok)return
 const before=rowOrder(model),after=rowOrder(next.model);if(!before||!after)return
 if(proof.action==='fold'){
  if(after.length!==before.length+1)return
  const first=before.findIndex(r=>proof.rows.some(p=>identity(r,p))&&['NodeParagraph','NodeList'].includes(model.blocks[r.index].type)&&r.node.Type==='NodeParagraph'&&!isFold(r.node))
  if(first<0||!isFold(after[first]?.node)||!kids(after[first].node).some(n=>n.Type==='NodeText'&&n.Data===' 折叠标题'))return
  after.splice(first,1)
 }
 if(before.length!==after.length||!before.every((r,i)=>equal(r.node,after[i].node)||proof.action==='clear'&&r.task&&!after[i].task&&equal(semanticLabel(r),after[i].node)))return
 const map=(p:StructuralRow):{start:number;end:number;pick?:InlineRowPick}|undefined=>{
  const idx=before.findIndex(r=>identity(r,p));if(idx<0)return
  const old=before[idx],now=after[idx],pick:InlineRowPick={index:now.index,item:now.item,path:now.path,cell:now.cell,start:p.start,end:p.end}
  if(strictTask){
   if(now.item< -1)return
   if(old.task&&!now.task){
    if(p.taskBodyStart!==1||!p.complete||p.start>1||p.end<=1||!equal(semanticLabel(old),now.node))return
    pick.start=Math.max(0,p.start-1);pick.end=p.end-1
    const resolved=structuralRowSourceRangeWithObservation(next.model,pick)
    if(!resolved||resolved.pick.observed?.length!==pick.end)return
    return resolved
   }
   // Other selected labels must have an equally exact candidate address.
   // In particular, a list promotion which creates a non-addressable direct
   // secondary paragraph cannot borrow a neighboring label's selection.
   if(p.taskBodyStart!==undefined)return
   return structuralRowSourceRangeWithObservation(next.model,pick)
  }
  const direct=now.item>=-1&&structuralRowSourceRange(next.model,pick)
  if(direct)return {...direct,pick}
  if(now.from===undefined||now.to===undefined||old.from===undefined||old.to===undefined)return
  const previousRaw=model.source.slice(old.from,old.to),nextRaw=next.model.source.slice(now.from,now.to)
  if(proof.action==='clear'&&p.complete)return {start:now.from,end:now.to}
  const oldSource=structuralRowSourceRange(model,p)
  if(!oldSource||previousRaw!==nextRaw||oldSource.start<old.from||oldSource.end>old.to)return
  return {start:now.from+oldSource.start-old.from,end:now.from+oldSource.end-old.from,...(now.item>=-1?{pick}:{})}
 }
 const mapped=proof.rows.map(map),first=mapped[0],last=mapped.at(-1)
 if(!first||!last||last.end<=first.start||strictTask&&mapped.some(r=>!r?.pick))return
 return {start:first.start,end:last.end,...(mapped.every(r=>r?.pick)?{rows:mapped.map(r=>r!.pick!)}:{})}
}
