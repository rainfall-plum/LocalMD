// Recognize only bounded, locally provable list rows. Preserve source bytes
// rather than round-tripping the document through Lute's normalized DOM.
import {annotation,type OlStyle} from './nested-markers'
import type {SourceListInspection,SourceListItemEvidence,SourceListPlan,SourceRange,SourceListReason} from './edit-context-source'
import {createSourceSnapshot,proveSourceRange,type EventSourceSnapshot,type SourceEdit} from './source-proof'
type ProvenListEdit=Readonly<{snapshot:EventSourceSnapshot;edit:SourceEdit}>
// This auxiliary proof is not part of the legacy planner's public shape. It
// follows only this ephemeral plan, never a document/node ID or general AST span.
const provenListEdits=new WeakMap<SourceListPlan,ProvenListEdit>()
export const sourceListProof=(plan:SourceListPlan)=>provenListEdits.get(plan)
type Header={indent:number;marker:string;type:string;width:number;bodyStart:number;empty:boolean}
type Row=Header&{from:number;text:string;parent?:Row;gapBefore?:string}
const ROW_BUDGET=65536, WITNESS_BUDGET=131072
const marker=/^( *)([-+*]|\d{1,9}[.)])(?:( {1,4})(?=\S|$)|(?=$))/
const plainStart=/^(?:\[[ xX]\] *)?(?:$|[\p{L}\p{N}\p{Extended_Pictographic}]|(?=[*_~\x60].*?[\p{L}\p{N}]))/u
const suspicious=/(?:\x60{3}|~{3}|<|\$\$)|^(?:---|\+\+\+)[ \t]*\n/
const lineStart=(text:string,i:number)=>i?text.lastIndexOf('\n',i-1)+1:0
const lineEnd=(text:string,i:number)=>{const j=text.indexOf('\n',i);return j<0?text.length:j}
const unCR=(raw:string)=>raw.endsWith('\r')?raw.slice(0,-1):raw
const quotePrefix=(raw:string)=>/^(?:> )+/.exec(raw)?.[0]??''
const body=(row:Header,raw:string)=>unCR(raw).slice(row.bodyStart)
const ordered=(r:Header)=>r.type==='.'||r.type===')'
const number=(r:Header)=>Number.parseInt(r.marker,10)
function header(raw:string,quote:string):Header|undefined{
  if(quotePrefix(raw)!==quote)return
  const src=unCR(raw).slice(quote.length),m=marker.exec(src)
  if(!m)return
  const empty=m[0].length===src.length
  // An empty Markdown list marker has one logical padding column even
  // when the author typed no space (or several trailing spaces).
  return {indent:m[1].length,marker:m[2],type:m[2].slice(-1),width:m[2].length+(empty?1:m[3]!.length),bodyStart:quote.length+m[0].length,empty}
}
const outerBlank=(raw:string)=>/^[ \t]*$/.test(unCR(raw))
function blank(raw:string,quote:string){
  const s=unCR(raw)
  if(!quote)return outerBlank(raw)
  // Match only explicit, same quote depth blank lines, never lazily
  // continued paragraphs or other containers.
  return s.startsWith(quote.trimEnd())&&/^[ \t]*$/.test(s.slice(quote.trimEnd().length))
}
// Copy only the effective endpoint rows and their parent ranges.
function lineRange(row:Row):SourceRange{return {start:row.from,end:row.from+unCR(row.text).length}}
function itemEvidence(row:Row,quote:string):SourceListItemEvidence{
  const range=lineRange(row),markerStart=row.from+quote.length+row.indent
  // Bare [ ]/[x] without a label is literal text in Lute, not a task marker.
  const task=/^\[([ xX])\] +(?=\S)/.exec(body(row,row.text))
  const textStart=row.from+row.bodyStart+(task?.[0].length??0),parents:SourceRange[]=[]
  for(let parent=row.parent;parent;parent=parent.parent)parents.push(lineRange(parent))
  return {range,markerRange:{start:markerStart,end:markerStart+row.marker.length},textRange:{start:textStart,end:Math.max(textStart,range.end)},marker:row.marker,
    parentRanges:parents,taskMarker:task?(task[1]===' '?'unchecked':'checked'):null,
    plainText:/^[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\p{Emoji_Presentation}\u200d\ufe0f \t.,!?;:\-，。！？；：、…·（）]*$/u.test(row.text.slice(textStart-row.from,range.end-row.from))}
}
const undecided=(reason:SourceListReason):SourceListInspection=>({reason,plan:undefined})
const unverifiedBudget=():SourceListInspection=>({reason:'overBudgetUnverified',plan:null})
type Witness='item'|'literal'|'unknown'
const witnessToken='LMDListWitnessX'
// Always start at offset zero, never a guessed reset point inside a fence.
// With the compact run's proven tail boundary, later unrelated bytes are
// not needed for this local witness. One bounded Lute parse, one walk.
function sourceWitness(text:string,row:Row,end:number,render?:(s:string)=>string):Witness{
  if(!render||row.empty||end+witnessToken.length>WITNESS_BUDGET)return 'unknown'
  const sample=text.slice(0,end)
  if(sample.includes(witnessToken))return 'unknown'
  const idx=row.from+row.bodyStart+(body(row,row.text).match(/^\[[ xX]\] +(?=\S)/)?.[0].length??0)
  if(idx>=sample.length)return 'unknown'
  try{
    type N={Type:string;Data?:string;Children?:N[]}
    const stack:N[]=[JSON.parse(render(sample.slice(0,idx)+witnessToken+sample.slice(idx)))]
    let seen=false
    while(stack.length){
      const n=stack.pop()!,child=n.Children??[]
      if(n.Type==='NodeListItem'&&child.some(p=>p.Type==='NodeParagraph'&&p.Children?.some(t=>t.Type==='NodeText'&&t.Data?.includes(witnessToken))))return 'item'
      if(n.Data?.includes(witnessToken))seen=true
      for(const c of child)stack.push(c)
    }
    return seen?'literal':'unknown'
  }catch{return 'unknown'}
}
export function inspectSourceList(text:string,start:number,end:number,outdent:boolean,render?:(s:string)=>string,style?:OlStyle):SourceListInspection{
  // undefined permits the ordinary source editor; null consumes a proven
  // structural or explicitly protected boundary without changing text or moving focus.
  const at=lineStart(text,start),initial=text.slice(at,lineEnd(text,at)),quote=quotePrefix(initial),current=header(initial,quote)
  if(!current)return undecided('notList')
  const headerAt=(from:number,to:number)=>header(text.slice(from,to),quote)
  const prevStart=(from:number)=>lineStart(text,from-1)
  const overBudget=():SourceListInspection=>{
    // Root-level plain rows in an ordinary compact run are a sufficient
    // local witness for a no-op. A distant syntax prefix is not proof that
    // list-like text is literal: protect it rather than injecting a Tab.
    if(!plainStart.test(body(current,initial).slice(0,256)))return undecided('overBudget')
    if(at>WITNESS_BUDGET)return unverifiedBudget()
    const prior=at===0?'':text.slice(prevStart(at),at-1),p=header(prior,quote)
    if(current.indent===0&&!suspicious.test(text.slice(0,at))&&
      (at===0||blank(prior,quote)||outerBlank(prior)||p?.indent===0&&p.type===current.type))
      return {reason:'overBudget',plan:null}
    // A proven literal or fenced row retains native indentation. Use at
    // most one witness, only when its complete prefix fits the old limit.
    const witness=sourceWitness(text,{...current,from:at,text:initial},Math.min(text.length,at+initial.length+1),render)
    return witness==='item'?{reason:'overBudget',plan:null}:
      witness==='literal'?undecided('overBudget'):unverifiedBudget()
  }
  let lo=at,hi=lineEnd(text,at)
  if(hi-lo>ROW_BUDGET)return overBudget()
  // At most a single local blank separator between list rows. This admits
  // an intentional loose boundary needed to express an empty child or a
  // non-one ordered start, without attempting a general Markdown source map.
  while(lo){
    let prev=prevStart(lo)
    if(!headerAt(prev,lo-1)){
      if(!prev||!blank(text.slice(prev,lo-1),quote))break
      const before=prevStart(prev);if(!headerAt(before,prev-1))break
      prev=before
    }
    lo=prev;if(at-lo>ROW_BUDGET)return overBudget()
  }
  while(hi<text.length){
    let next=lineEnd(text,hi+1)
    if(!headerAt(hi+1,next)){
      if(next===text.length||!blank(text.slice(hi+1,next),quote))break
      const after=lineEnd(text,next+1);if(!headerAt(next+1,after))break
      next=after
    }
    hi=next;if(hi-lo>ROW_BUDGET)return overBudget()
  }
  const last=end>start&&text[end-1]==='\n'?end-1:end
  if(last>hi || (lo&&!blank(text.slice(prevStart(lo),lo-1),quote)&&!outerBlank(text.slice(prevStart(lo),lo-1))))return undecided('looseOrAmbiguous')
  // Loose/lazy continuations may belong to the final item. A quoted paragraph
  // or mismatched quote/container is not assumed to be a list boundary.
  const rest=text.slice(hi)
  if(quote&&hi<text.length){
    const after=lineEnd(text,hi+1),next=text.slice(hi+1,after)
    if(!outerBlank(next)){
      if(!blank(next,quote))return undecided('looseOrAmbiguous')
      // An explicit quoted blank can separate a list from later quote prose.
      // An indented continuation is still ambiguous; preserve native editing.
      if(after<text.length){
        const following=text.slice(after+1,lineEnd(text,after+1))
        if(blank(following,quote)||following.startsWith(quote)&&/^[ \t]+\S/.test(following.slice(quote.length)))return undecided('looseOrAmbiguous')
      }
    }
  }else if(/^\n[^\s]/.test(rest)||/^\n(?:[ \t]*\n)*[ \t]+\S/.test(rest))return undecided('looseOrAmbiguous')
  const compact=text.slice(lo,hi)
  const annotationSuffix=/<!-- localmd:ol:([1ai]) -->(?=[ \t]*\r?$)/
  if(compact.replace(/<!-- localmd:ol:[1ai] -->(?=[ \t]*\r?$)/gm,'').includes('<!--')||compact.includes(String.fromCharCode(96).repeat(3))||compact.includes('~~~'))return undecided('unsupported')
  const rows:Row[]=[], stack:Row[]=[]
  let pos=lo,first=-1,through=-1,gapBefore:string|undefined
  for(const raw of compact.split('\n')){
    const m=header(raw,quote)
    if(!m){if(!blank(raw,quote)||gapBefore!==undefined)return undecided('looseOrAmbiguous');gapBefore=raw;pos+=raw.length+1;continue}
    if(!plainStart.test(body(m,raw).replace(annotationSuffix,'')))return undecided('unsupported')
    while(stack.length&&stack.at(-1)!.indent>=m.indent)stack.pop()
    const parent=stack.at(-1)
    if(parent?m.indent!==parent.indent+parent.width:m.indent!==0)return undecided('looseOrAmbiguous')
    // In particular "- A\n  -" is a Setext heading and "1. A\n   2."
    // a soft line, not an existing empty child. A blank separator, an empty
    // parent, or an existing child list is needed to prove this boundary.
    if(parent&&rows.at(-1)===parent&&((parent.empty&&gapBefore!==undefined)||(gapBefore===undefined&&!parent.empty&&(m.empty||ordered(m)&&number(m)!==1))))
      return undecided('looseOrAmbiguous')
    const row:Row={...m,from:pos,text:raw,parent,gapBefore}
    if(pos===at)first=rows.length
    if(pos<=last)through=rows.length
    rows.push(row);stack.push(row);gapBefore=undefined;pos+=raw.length+1
  }
  const a=rows[first],z=rows[through]
  if(!a||!z)return undecided('looseOrAmbiguous')
  // Preserve the existing suspicious-prefix guard. A huge unrelated
  // suffix no longer disables a local, fully bounded witness. If neither
  // list nor literal context can be proved within budget, protect the
  // structural-looking row; do not let it fall through to a literal Tab.
  let witness:'compact'|'lute'='compact'
  if(suspicious.test(text.slice(0,lo))){
    const bounded=text.length+witnessToken.length>WITNESS_BUDGET
    if(!render||a.empty){
      if(bounded)return unverifiedBudget()
      return undecided('unsupported')
    }
    const verdict=sourceWitness(text,a,bounded?Math.min(text.length,hi+1):text.length,render)
    if(verdict!=='item'){
      if(bounded&&verdict==='unknown')return unverifiedBudget()
      return undecided('looseOrAmbiguous')
    }
    witness='lute'
  }
  if(z.parent!==a.parent||z.type!==a.type)return undecided('looseOrAmbiguous')
  let limit=through+1
  while(limit<rows.length&&rows[limit].indent>a.indent)limit++
  for(let i=first;i<limit;i++)if(rows[i].indent<a.indent||(rows[i].indent===a.indent&&(rows[i].parent!==a.parent||rows[i].type!==a.type)))return undecided('looseOrAmbiguous')
  let prev=first-1
  while(prev>=0&&rows[prev].indent>a.indent)prev--
  const before=rows[prev],parent=a.parent
  const result=(plan:SourceListPlan|null):SourceListInspection=>{
    const first=itemEvidence(a,quote)
    return {plan,reason:plan?'plan':'structuralBoundary',items:{first,last:a===z?first:itemEvidence(z,quote),effectiveEnd:last,witness,quoteDepth:quote.length/2}}
  }
  if(outdent?!parent:!before||before.parent!==a.parent||before.type!==a.type)return result(null)
  const delta=outdent?-parent!.width:before.width,newType=outdent?parent!:a
  let ordinal=outdent?(number(parent!)||0)+1:1
  let lastChild:Row|undefined
  if(!outdent){
    for(let i=prev+1;i<first;i++)if(rows[i].parent===before)lastChild=rows[i]
    if(lastChild?.type===a.type&&ordered(lastChild))ordinal=number(lastChild)+1
  }
  // An authored blank between an empty parent and its prospective first
  // child cannot remain there: Lute would make it a root sibling or code.
  // Don't remove that blank or invent another parent just to indent.
  if(!outdent&&before.empty&&!lastChild&&a.gapBefore!==undefined)return result(null)
  // Preserve an authored repeated/nonconsecutive/zero-padded sequence of
  // selected ordered markers when staying in that list dialect. Do not
  // renumber unselected siblings merely because their visual index changes.
  const preserveMarkers=new Set<Row>()
  if(ordered(a)&&a.type===newType.type){
    let groupStart=first
    for(let i=first-1;i>=0;i--){
      const r=rows[i]
      if(r.indent>a.indent)continue
      if(r.parent!==a.parent||r.type!==a.type||r.indent!==a.indent)break
      groupStart=i
    }
    let previous:number|undefined
    const siblings:Row[]=[]
    for(let i=groupStart;i<rows.length;i++){
      const r=rows[i];if(r.indent>a.indent)continue
      if(r.parent!==a.parent||r.type!==a.type||r.indent!==a.indent)break
      siblings.push(r)
      if((previous===undefined&&a.parent&&number(r)!==1)||(previous!==undefined&&number(r)!==previous+1)||String(number(r))+r.type!==r.marker)preserveMarkers.add(r)
      previous=number(r)
    }
    if(siblings.length>1&&siblings.every(r=>number(r)===1))siblings.forEach(r=>preserveMarkers.add(r))
  }
  const movedMarkers=new Map<Row,string>()
  for(let i=first;i<limit;i++){
    const r=rows[i];if(r.indent!==a.indent)continue
    if(!ordered(newType)){movedMarkers.set(r,newType.marker);continue}
    if(preserveMarkers.has(r)){movedMarkers.set(r,r.marker);ordinal=number(r)+1;continue}
    if(ordinal<0||ordinal>999999999)return result(null)
    movedMarkers.set(r,String(ordinal++)+newType.type)
  }
  // First empty child (or non-one ordered child) cannot interrupt a parent's
  // paragraph. Insert exactly one blank line only when it is required.
  const firstMarker=movedMarkers.get(a)!
  const startsChild=!outdent&&!lastChild
  const needsGap=startsChild&&a.gapBefore===undefined&&!before.empty&&(a.empty||ordered(newType)&&Number.parseInt(firstMarker,10)!==1)
  const gap=(row:Row,prior:Row)=>quote.trimEnd()+(row.text.endsWith('\r')||prior.text.endsWith('\r')?'\r\n':'\n')
  const addedGap=needsGap?gap(a,before):''
  let newStart=start,newEnd=end,childWidthChange=0,tailWidthChange=0
  const normalLimit=limit
  if(outdent)while(limit<rows.length&&rows[limit].indent>=a.indent)limit++
  const moved=rows.slice(first,limit).map((r,index)=>{
    const tail=first+index>=normalLimit,top=!tail&&r.indent===a.indent
    const oldPrefix=quote+' '.repeat(r.indent)+(top?r.marker:'')
    const newMarker=top?movedMarkers.get(r)!:''
    if(top){
      childWidthChange=newMarker.length-r.marker.length
      if(parent)tailWidthChange=r.width+childWidthChange-parent.width
    }
    const newIndent=tail?r.indent+tailWidthChange:r.indent+delta+(top?0:childWidthChange)
    const replacement=quote+' '.repeat(newIndent)+newMarker
    // Outdent re-parents the remaining siblings to the last promoted item.
    // Preserve their authored marker, but start a valid sublist rather than
    // accidentally making its first empty/non-one item a heading/soft line.
    const opensAdoptedChild=outdent&&first+index===normalLimit&&normalLimit===through+1&&r.gapBefore===undefined&&!z.empty&&(r.empty||ordered(r)&&number(r)!==1)
    const inserted=index===0?addedGap:opensAdoptedChild?gap(r,z):''
    const shift=(n:number)=>n<r.from?0:inserted.length+(n<r.from+oldPrefix.length?Math.min(replacement.length,n-r.from)-(n-r.from):replacement.length-oldPrefix.length)
    newStart+=shift(start);newEnd+=shift(end)
    let tailText=r.text.slice(oldPrefix.length)
    const previousAnnotation=annotationSuffix.exec(tailText)
    // A promoted list item belongs to its new parent; a trailing adopted
    // sibling run retains the style of the old list rather than the new default.
    if(outdent&&top&&previousAnnotation){
      const at=r.from+oldPrefix.length+previousAnnotation.index,n=previousAnnotation[0].length
      newStart-=Math.max(0,Math.min(start-at,n));newEnd-=Math.max(0,Math.min(end-at,n))
      tailText=tailText.replace(annotationSuffix,'')
    }
    let stamp:string|undefined
    if(index===0&&!outdent&&(!lastChild||lastChild.type!==a.type)&&ordered(newType)&&style)stamp=annotation(style)
    if(outdent&&first+index===normalLimit&&ordered(r)){
      for(let j=first;j>=0;j--){const row=rows[j];if(row===parent||row.indent<a.indent)break
        if(row.indent===a.indent){const m=annotationSuffix.exec(row.text);if(m){stamp=m[0];break}}}
    }
    if(stamp&&!annotationSuffix.test(tailText)){
      const at=tailText.endsWith('\r')?tailText.length-1:tailText.length
      const extra=(at===0&&top?' ':'')+stamp
      tailText=tailText.slice(0,at)+extra+tailText.slice(at)
      if(start>r.from+oldPrefix.length+at)newStart+=extra.length
      if(end>r.from+oldPrefix.length+at)newEnd+=extra.length
    }
    return (index>0&&r.gapBefore!==undefined?r.gapBefore+'\n':inserted)+replacement+tailText
  })
  const plan={from:a.from,to:rows[limit-1].from+rows[limit-1].text.length,insert:moved.join('\n'),start:newStart,end:newEnd}
  // S4 first migration: a single proven, non-empty plain list leaf in a
  // short compact run beginning at the document's first line. Keep all the
  // admitted legacy structural cases, but do not imply a proof for loose
  // separators, task semantics, Lute-only context, quotations or adopted
  // descendants. This is a local header proof, not a general source map.
  if(witness==='compact'&&lo===0&&!quote&&compact.length<=4096&&rows.length<=64&&
    first===through&&limit===first+1&&!addedGap&&!lastChild&&
    rows.every(r=>{const e=itemEvidence(r,'');return !r.empty&&r.gapBefore===undefined&&e.plainText&&!e.taskMarker})){
    const selected=itemEvidence(a,''),targetParent=outdent?parent!.parent:before
    const candidate=header(plan.insert,'')
    const sourceBoundary=(n:number)=>!(n>0&&n<text.length&&text.charCodeAt(n-1)>=0xd800&&text.charCodeAt(n-1)<=0xdbff&&
      text.charCodeAt(n)>=0xdc00&&text.charCodeAt(n)<=0xdfff)
    if(candidate&&!candidate.empty&&candidate.type===newType.type&&candidate.marker===firstMarker&&
      candidate.indent===(targetParent?targetParent.indent+targetParent.width:0)&&
      start>=selected.textRange.start&&end<=selected.textRange.end&&sourceBoundary(start)&&sourceBoundary(end)){
      const oldPrefix=a.text.slice(0,a.indent+a.marker.length),nextPrefix=plan.insert.slice(0,candidate.indent+candidate.marker.length)
      // Padding, label, CRLF and every byte outside the changed ASCII marker
      // prefix must match the already accepted candidate exactly.
      if(plan.insert.slice(nextPrefix.length)===a.text.slice(oldPrefix.length)){
        let l=0,r=0
        while(l<oldPrefix.length&&l<nextPrefix.length&&oldPrefix[l]===nextPrefix[l])l++
        while(r<oldPrefix.length-l&&r<nextPrefix.length-l&&oldPrefix[oldPrefix.length-1-r]===nextPrefix[nextPrefix.length-1-r])r++
        const from=a.from+l,to=a.from+oldPrefix.length-r,insert=nextPrefix.slice(l,nextPrefix.length-r)
        if(a.text.slice(0,l)+insert+a.text.slice(oldPrefix.length-r)===plan.insert){
          const snapshot=createSourceSnapshot(text)
          const proof=proveSourceRange(snapshot,{start:from,end:to},{confidence:'exact',protection:'clear',witness:'compact-list-leaf-prefix'},oldPrefix.slice(l,oldPrefix.length-r))
          if(proof.ok)provenListEdits.set(plan,Object.freeze({snapshot,edit:Object.freeze({proof:proof.proof,insert})}))
        }
      }
    }
  }
  return result(plan)
}

// A null plan is handled and must never become a literal Tab.
export function planSourceList(text:string,start:number,end:number,outdent:boolean,render?:(s:string)=>string):SourceListPlan|null|undefined{
  return inspectSourceList(text,start,end,outdent,render).plan
}
