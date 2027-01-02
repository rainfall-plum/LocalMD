// Pure command planner. An edit is a proposal, never permission to write:
// the adapter must still compare document/iframe epoch, baseRevision, exact
// baseText, edit rights and IME state immediately before ONE history action.
import {buildBlockModel,blockWitnesses,blockModelOwner,readBlockNodes,readBlockObservation,sameBlockAst,BLOCK_LIMITS,type BlockModel,type BlockFailure} from './block-model'
import {headingKey,headingTargets} from '../shared/headingTargets'
import {applySourceEdits,createSourceSnapshot,proveSourceRange} from './source-proof'
import type {AstJson,AstJsonObject,AstSourceSnapshot,AstView,AstViewCache,RenderAstJson} from './ast-view'

export interface BlockSelection {readonly first:number;readonly last:number}
export type BlockTarget='paragraph'|'h1'|'h2'|'h3'|'h4'|'h5'|'h6'|'bullet'|'ordered'|'quote'
export type BlockCommand={type:'copy'|'delete'|'duplicate'}|{type:'move';before:number}|{type:'convert';to:BlockTarget}
export type BlockPlan=BlockFailure|{ok:true;kind:'copy';text:string}|{
  ok:true;kind:'edit';operation:Exclude<BlockCommand['type'],'copy'>;baseText:string;baseRevision:number;expectedText:string
  start:number;end:number;replacement:string;selection:BlockSelection|null
}
type EditPlan=Extract<BlockPlan,{kind:'edit'}>
// A receipt belongs to exactly this plan, this renderer and one successful
// commit. Preview clones, native edits and arbitrary candidate strings have
// no receipt, even if their source happens to be identical.
const plainMoveReceipts=new WeakMap<EditPlan,{render:RenderAstJson;observation:AstView;owner:AstSourceSnapshot;baseText:string;baseRevision:number;
  expectedText:string;start:number;end:number;replacement:string}>()
export function promoteVerifiedPlainMove(cache:AstViewCache,plan:EditPlan,render:RenderAstJson,base:AstSourceSnapshot,current:AstSourceSnapshot):boolean{
  const receipt=plainMoveReceipts.get(plan)
  plainMoveReceipts.delete(plan)
  if(!receipt||receipt.render!==render||plan.operation!=='move'||base.dirty||current.dirty||
    base.docId!==receipt.owner.docId||base.dialect!==receipt.owner.dialect||
    base.docId!==current.docId||base.dialect!==current.dialect||current.sourceRevision!==base.sourceRevision+1||
    base.source!==receipt.baseText||base.sourceRevision!==receipt.baseRevision||
    plan.baseText!==receipt.baseText||plan.baseRevision!==receipt.baseRevision||plan.expectedText!==receipt.expectedText||
    plan.start!==receipt.start||plan.end!==receipt.end||plan.replacement!==receipt.replacement||
    current.source!==receipt.expectedText||current.source!==receipt.observation.snapshot.source)return false
  return cache.promoteVerified(current,receipt.observation)
}
const fail=(reason:string):BlockFailure=>({ok:false,reason})
const exactWitness={confidence:'exact',protection:'clear',witness:'block-model/bounded-sequence+whole-candidate'} as const

// Convert only one-line, one-content-owner blocks. A strict child-shape
// check refuses nested lists, checkboxes, IDs, setext headings and raw HTML;
// arbitrary inline Markdown survives as its original source, not a serializer.
const object=(x:AstJson|undefined):x is AstJsonObject=>!!x&&typeof x==='object'&&!Array.isArray(x)
const children=(node:AstJsonObject):readonly AstJsonObject[]=>Array.isArray(node.Children)&&node.Children.every(object)?node.Children:[]
interface Shape {type:BlockTarget;inline:readonly AstJsonObject[]}
function shape(node:AstJsonObject):Shape|undefined{
  const ch=children(node)
  if(node.Type==='NodeParagraph'&&ch.length)return {type:'paragraph',inline:ch}
  if(node.Type==='NodeHeading'&&!node.HeadingSetext&&typeof node.HeadingLevel==='number'&&ch.length>1&&
     ch[0].Type==='NodeHeadingC8hMarker'&&!ch.some(n=>n.Type==='NodeHeadingID'))
    return {type:('h'+node.HeadingLevel) as BlockTarget,inline:ch.slice(1)}
  if(node.Type==='NodeBlockquote'&&ch.length===2&&ch[0].Type==='NodeBlockquoteMarker'&&ch[1].Type==='NodeParagraph'){
    const inline=children(ch[1]);if(inline.length)return {type:'quote',inline}
  }
  if(node.Type==='NodeList'&&object(node.ListData)&&ch.length===1&&ch[0].Type==='NodeListItem'){
    const li=children(ch[0]);if(li.length!==1||li[0].Type!=='NodeParagraph')return
    const inline=children(li[0]);if(!inline.length)return
    const kind=node.ListData.Typ
    if(kind===undefined||kind===0)return {type:'bullet',inline}
    if(kind===1)return {type:'ordered',inline}
  }
}
function convert(raw:string,node:AstJsonObject,to:BlockTarget):{raw:string;expect:Shape}|undefined{
  if(!/^(?:paragraph|h[1-6]|bullet|ordered|quote)$/.test(to)||/[\r\n]/.test(raw))return
  const old=shape(node),m=/^( {0,3})(.*)$/.exec(raw);if(!old||!m)return
  if(old.type===to)return {raw,expect:old}
  let text=m[2]
  if(old.type!=='paragraph'){
    const prefix=old.type==='bullet'?/^[-*+][ \t]+/:old.type==='ordered'?/^\d{1,9}[.)][ \t]+/:old.type==='quote'?/^>[ \t]*/:/^#{1,6}[ \t]+/
    const mark=prefix.exec(text);if(!mark)return
    if(old.type.startsWith('h')&&/[ \t]#+[ \t]*$/.test(text))return
    text=text.slice(mark[0].length)
  }
  const marker=to==='paragraph'?'':to==='bullet'?'- ':to==='ordered'?'1. ':to==='quote'?'> ':'#'.repeat(Number(to[1]))+' '
  return {raw:m[1]+marker+text,expect:{type:to,inline:old.inline}}
}

// Raw subtree equality alone misses a LocalMD semantic: duplicate/suffixed
// headings get navigation aliases by document order. Keep every surviving
// target and never silently redirect a deleted target to a different heading.
type HeadingInfo={title:string;explicit:string;proven:boolean}
const headingCache=new WeakMap<AstJsonObject,HeadingInfo[]>()
function headings(root:AstJsonObject):HeadingInfo[]{
  const known=headingCache.get(root);if(known)return known
  const out:HeadingInfo[]=[],work=[root]
  while(work.length){
    const n=work.pop()!,kids=children(n)
    if(n.Type==='NodeHeading'){
      let title='',explicit='',proven=true;const inline=[...kids].reverse()
      while(inline.length){
        const v=inline.pop()!,t=String(v.Type)
        if(t==='NodeHeadingID')explicit=String(v.Data??'')
        else if(t==='NodeText'||t==='NodeCodeSpanContent'||t==='NodeLinkText'){
          // Fold headings hide a real code-span disclosure token in the DOM.
          // The AST alone cannot prove its displayed title in this context.
          if(t==='NodeCodeSpanContent'&&v.Data==='lmd:toggle')proven=false
          title+=String(v.Data??'')
        }
        else if(t==='NodeLink'){
          const c=children(v),end=c.findIndex(x=>x.Type==='NodeCloseBracket')
          if(c[0]?.Type!=='NodeOpenBracket'||end<2||c[end+1]?.Type!=='NodeOpenParen'||c.at(-1)?.Type!=='NodeCloseParen'||
             !c.slice(end+2,-1).every(x=>['NodeLinkDest','NodeLinkSpace','NodeLinkTitle'].includes(String(x.Type))))proven=false
          else inline.push(...c.slice(1,end).reverse())
        }
        else if(t==='NodeEmphasis'||t==='NodeStrong'||t==='NodeStrikethrough'||t==='NodeCodeSpan')inline.push(...children(v).slice().reverse())
        else if(t!=='NodeHeadingC8hMarker'&&!/(?:OpenMarker|CloseMarker)$/.test(t))proven=false
      }
      out.push({title:title.replace(/\u200b/g,'').trim(),explicit,proven})
    }else if(kids.length)work.push(...kids.slice().reverse())
  }
  headingCache.set(root,out);return out
}
function headingAliasesStable(original:readonly AstJsonObject[],next:readonly AstJsonObject[],origins:readonly number[],renumbered:ReadonlySet<number>=new Set(),references:ReadonlySet<string>=new Set()){
  const collect=(nodes:readonly AstJsonObject[],owner:(i:number)=>number)=>nodes.flatMap((node,i)=>
    headings(node).map((h,k)=>({...h,owner:owner(i)+':'+k})))
  const a=collect(original,i=>i),b=collect(next,i=>origins[i])
  if(!a.length||!b.length||a.length===b.length&&a.every((h,i)=>h.owner===b[i].owner))return true
  if([...a,...b].some(h=>!h.proven))return false
  const aliases=(list:typeof a)=>{
    const m=new Map<string,string>(),targets=headingTargets(list)
    const add=(s:string,v:string)=>{if(s&&!m.has(s))m.set(s,v)}
    targets.forEach((t,i)=>{add(t.id,list[i].owner);add(t.natural,list[i].owner)})
    list.forEach(h=>add(headingKey(h.title),h.owner))
    return m
  }
  const after=aliases(b),survivors=new Set(b.map(h=>h.owner))
  for(const [key,prev] of aliases(a)){
    if(after.get(key)===prev||!after.has(key)&&!survivors.has(prev))continue
    // Explicitly renumbered titles may lose a text alias, but never
    // retarget one. Local links to any lost spelling remain protected.
    if(renumbered.has(Number(prev.split(':')[0]))&&!after.has(key)&&!references.has(key))continue
    return false
  }
  return true
}

type NumberedHeading={number:number;prefix:string;delimiter:string;label:string;id:string}
function numberedHeading(node:AstJsonObject,raw:string):NumberedHeading|undefined{
  if(node.Type!=='NodeHeading'||node.HeadingSetext)return
  const parts=children(node),text=parts[1],id=parts[2]
  const m=/^(#{1,6} )([1-9]\d{0,5})([.)、] )([^\n\r]+)$/.exec(raw)
  if(!m||text?.Type!=='NodeText'||typeof text.Data!=='string'||parts.length<2||parts.length>3||
    id&&id.Type!=='NodeHeadingID')return
  const suffix=id?' {'+id.Data+'}':''
  if(suffix&&!m[4].endsWith(suffix)||m[2]+m[3]+m[4]!==text.Data+suffix)return
  return {prefix:m[1],number:Number(m[2]),delimiter:m[3],label:m[4].slice(0,suffix?-suffix.length:undefined),id:id?String(id.Data):''}
}
function headingRefs(nodes:readonly AstJsonObject[]){
  const refs=new Set<string>(),work=[...nodes]
  while(work.length){
    const n=work.pop()!
    if(n.Type==='NodeLinkDest'&&typeof n.Data==='string'&&n.Data.includes('#')){
      const v=n.Data.slice(n.Data.indexOf('#')+1);refs.add(headingKey(v));try{refs.add(headingKey(decodeURIComponent(v)))}catch{}
    }
    work.push(...children(n))
  }
  return refs
}
// Number ONLY an authored contiguous, same-parent ATX sequence. Move source
// first, then update that exact numbered series and keep each old natural ID
// as an explicit anchor when it did not have an ID. No guesses at versions,
// dates, arbitrary headings, nested containers or nonconsecutive numbers.
function renumberMove(model:BlockModel,rawNodes:readonly AstJsonObject[],expected:AstJsonObject[],origins:number[],first:number,last:number,source:string,render:RenderAstJson){
  if(first!==last||rawNodes[first].Type!=='NodeHeading')return
  const level=Number(rawNodes[first].HeadingLevel)
  const family=(nodes:readonly AstJsonObject[],at:number)=>{
    let left=at-1,right=at+1
    while(left>=0&&!(nodes[left].Type==='NodeHeading'&&Number(nodes[left].HeadingLevel)<level))left--
    while(right<nodes.length&&!(nodes[right].Type==='NodeHeading'&&Number(nodes[right].HeadingLevel)<level))right++
    return Array.from({length:right-left-1},(_,i)=>left+i+1).filter(i=>nodes[i].Type==='NodeHeading'&&nodes[i].HeadingLevel===level)
  }
  const before=family(rawNodes,first),after=family(expected,origins.indexOf(first))
  if(before.length<2||after.length!==before.length||after.some(i=>!before.includes(origins[i])))return
  const items=before.map(i=>numberedHeading(rawNodes[i],model.source.slice(model.blocks[i].start,model.blocks[i].end)))
  if(items.some(i=>!i))return
  const list=items as NumberedHeading[]
  // Requiring a series beginning at 1 avoids treating e.g. '2024. ...'
  // or authored version identifiers as automatic numbering.
  if(list[0].number!==1||list.some((h,i)=>h.number!==i+1||h.delimiter!==list[0].delimiter))return
  const parsed=buildBlockModel(source,model.revision,render)
  if(!parsed.ok)return false
  const all=rawNodes.flatMap((n,i)=>headings(n).map((h,j)=>({...h,i,j})))
  if(all.some(h=>!h.proven))return false
  const targets=headingTargets(all),targetMap=new Map(all.flatMap((h,i)=>h.j===0?[[h.i,targets[i].id] as const]:[]))
  const changes:{start:number;end:number;text:string}[]=[],changed=new Set<number>(),next=[...expected]
  for(let k=0;k<after.length;k++){
    const at=after[k],origin=origins[at],item=list[before.indexOf(origin)]
    if(item.number===k+1)continue
    const block=parsed.model.blocks[at]
    const oldId=item.id||targetMap.get(origin)
    if(!oldId||!item.id&&!/^[\p{L}\p{N}_-]+$/u.test(oldId))return false
    const raw=item.prefix+(k+1)+item.delimiter+item.label+' {'+oldId+'}'
    changes.push({start:block.start,end:block.end,text:raw});changed.add(origin)
    const head=rawNodes[origin],parts=children(head)
    next[at]={...head,Children:[parts[0],{...parts[1],Data:String(k+1)+item.delimiter+item.label},parts[2]??{Type:'NodeHeadingID',Data:oldId}]}
  }
  if(!changes.length)return
  if(!headingAliasesStable(rawNodes,next,origins,changed,headingRefs(rawNodes)))return false
  let out='',pos=0
  for(const c of changes){out+=source.slice(pos,c.start)+c.text;pos=c.end}
  out+=source.slice(pos)
  const actual=readBlockNodes(out,model.revision,render)
  if(!actual||actual.length!==next.length||actual.some((n,i)=>!sameBlockAst(n,next[i])))return false
  return {text:out,expected:next,renumbered:changed}
}

export function planBlockTransaction(model:BlockModel,selection:BlockSelection,command:BlockCommand,render:RenderAstJson):BlockPlan{
  const rawNodes=blockWitnesses(model)
  if(!rawNodes)return fail('invalidModel')
  if(!selection||!command)return fail('invalidSelection')
  const {source,blocks,revision}=model,{first,last}=selection,n=blocks.length
  if(!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<0||last<first||last>=n)return fail('invalidSelection')
  const left=blocks[first].start,right=blocks[last].end
  if(command.type==='copy')return {ok:true,kind:'copy',text:source.slice(left,right)}
  if(blocks.slice(first,last+1).some(b=>command.type==='move'?!b.movable:b.protected))return fail('protectedBlock')
  let start=left,end=right,replacement='',nextSelection:BlockSelection|null=null
  const expected=[...rawNodes],origins=rawNodes.map((_,i)=>i),converted=new Map<number,Shape>(),count=last-first+1
  switch(command.type){
    case 'move': {
      const {before}=command
      if(!Number.isSafeInteger(before)||before<0||before>n)return fail('invalidDestination')
      if(before>=first&&before<=last+1)return fail('noChange')
      const low=Math.min(before,first),high=Math.max(before-1,last)
      if(blocks.slice(low,high+1).some(b=>!b.movable))return fail('protectedBoundary')
      // Swap two contiguous groups with the original separator between them.
      // Internal gaps (including mixed LF/CRLF and whitespace-only lines)
      // travel with each selection. No normalized Markdown is manufactured.
      const pivot=before<first?first:last+1
      start=blocks[low].start;end=blocks[high].end
      replacement=source.slice(blocks[pivot].start,end)+source.slice(blocks[pivot-1].end,blocks[pivot].start)+
        source.slice(start,blocks[pivot-1].end)
      const group=expected.splice(first,count),at=before<first?before:before-count
      expected.splice(at,0,...group);const moved=origins.splice(first,count);origins.splice(at,0,...moved);nextSelection={first:at,last:at+count-1}
      break
    }
    case 'delete': {
      if(last<n-1)end=blocks[last+1].start
      else if(first>0)start=blocks[first-1].end
      expected.splice(first,count);origins.splice(first,count)
      const at=Math.min(first,expected.length-1);nextSelection=at<0?null:{first:at,last:at}
      break
    }
    case 'duplicate': {
      if(n+count>BLOCK_LIMITS.blocks)return fail('blockBudget')
      // Avoid creating duplicate explicit anchors/element IDs inside copied
      // blocks. Reference definitions, metadata and managed lists are already
      // protected by the model. Plain Markdown anchor links are not IDs.
      if(rawNodes.slice(first,last+1).some(node=>/"Type":"(?:NodeHeadingID|NodeKramdown(?:Block|Span)IAL|NodeInlineHTML|NodeHTMLBlock)"/.test(JSON.stringify(node))))
        return fail('unsafeDuplicate')
      const gap=last+1<n?source.slice(right,blocks[last+1].start):first>0?source.slice(blocks[first-1].end,left):source
      const nl=gap.match(/\r?\n/)?.[0]??source.match(/\r?\n/)?.[0]??'\n'
      start=right;replacement=nl+nl+source.slice(left,right)
      expected.splice(last+1,0,...rawNodes.slice(first,last+1));origins.splice(last+1,0,...Array.from({length:count},(_,i)=>-1-i));nextSelection={first:last+1,last:last+count}
      break
    }
    case 'convert': {
      let cursor=left
      for(let i=first;i<=last;i++){
        const b=blocks[i],result=convert(source.slice(b.start,b.end),rawNodes[i],command.to)
        if(!result)return fail('unsupportedConversion')
        replacement+=source.slice(cursor,b.start)+result.raw
        if(result.raw!==source.slice(b.start,b.end))converted.set(i,result.expect)
        cursor=b.end
      }
      nextSelection={first,last};break
    }
    default:return fail('unsupportedCommand')
  }
  if(source.length-(end-start)+replacement.length>BLOCK_LIMITS.source)return fail('sourceBudget')
  const snapshot=createSourceSnapshot(source,{sourceRevision:revision}),proof=proveSourceRange(snapshot,{start,end},exactWitness,source.slice(start,end))
  if(!proof.ok)return proof
  const applied=applySourceEdits(snapshot,[{proof:proof.proof,insert:replacement}])
  if(!applied.ok)return applied
  if(applied.text===source)return fail('noChange')
  // First experiment: only complete roots of a plain-paragraph document.
  // No new permission, parser shortcut or source-range assumption is made.
  const currentOwner=command.type==='move'?blockModelOwner(model):undefined
  const plainMove=currentOwner?.render===render&&rawNodes.every(node=>node.Type==='NodeParagraph'&&
    Array.isArray(node.Children)&&node.Children.every(child=>object(child)&&child.Type==='NodeText'))
  const observation=plainMove?readBlockObservation(applied.text,revision,render,currentOwner!.snapshot):undefined
  const actual=plainMove?observation?.root.children.map(n=>n.raw):readBlockNodes(applied.text,revision,render)
  if(!actual||actual.length!==expected.length||actual.some((node,i)=>{
    const wanted=converted.get(i);if(!wanted)return !sameBlockAst(node,expected[i])
    const got=shape(node);return !got||got.type!==wanted.type||!sameBlockAst(got.inline,wanted.inline)
  }))return fail('wouldChangeStructure')
  if(!headingAliasesStable(rawNodes,expected.map((node,i)=>converted.has(i)?actual[i]:node),origins))return fail('wouldRetargetHeading')
  if(command.type==='move'){
    const numbered=renumberMove(model,rawNodes,expected,origins,first,last,applied.text,render)
    if(numbered===false)return fail('wouldRetargetHeading')
    if(numbered&&numbered.text.startsWith(source.slice(0,start))&&numbered.text.endsWith(source.slice(end))){
      const renumbered=numbered.text.slice(start,numbered.text.length-(source.length-end))
      return {ok:true,kind:'edit',operation:command.type,baseText:source,baseRevision:revision,start,end,replacement:renumbered,
        expectedText:numbered.text,selection:nextSelection}
    }
  }
  const plan:EditPlan={ok:true,kind:'edit',operation:command.type,baseText:source,baseRevision:revision,start,end,replacement,
    expectedText:applied.text,selection:nextSelection}
  // Only the final full-candidate pass above may issue this receipt.
  if(observation&&currentOwner)plainMoveReceipts.set(plan,{render,observation,owner:currentOwner.snapshot,baseText:source,baseRevision:revision,start,end,replacement,expectedText:applied.text})
  return plan
}
