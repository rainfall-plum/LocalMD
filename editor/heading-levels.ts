// Source-only, explicit operations. Lute is the Markdown authority; lexical
// candidates merely provide offsets (RenderJSON does not expose source spans).
export type HeadingAction = 'promote' | 'demote' | 'reset'
type Ast = {Type:string; HeadingLevel?:number; HeadingSetext?:boolean; Data?:string; Children?:Ast[]}
type Line = {start:number; end:number; next:number; text:string}
type Candidate = {kind:'atx'|'setext'; level:number; markerStart:number; markerEnd:number; insert:number; line:number; titleLine:number; titleStart:number}
type Heading = Candidate & {signature:string; id:string; left:string; right:string}
type Edit = {start:number; end:number; value:string; affinity?:'before'}
type Parser = (source:string)=>string
// One accepted baseline per mounted editor. Only the title index and neutral
// source strings are retained; the full parsed AST is never cached.
export type HeadingBaselineCache={baseline?:{source:string;items:Heading[];neutral:string}}
const uncertain='无法准确定位全部 Markdown 标题，原文未修改；请切换分屏核对。'
const unsafe='标题的 Markdown 写法不能无损调整，原文未修改；请切换分屏核对。'
function parse(source:string, render:Parser):Ast {
  return JSON.parse(render(source))
}
function headings(ast:Ast) {
  const out:Ast[]=[], rest=[ast]
  while(rest.length){
    const n=rest.pop()!
    if(n.Type==='NodeHeading')out.push(n)
    const children=n.Children??[]
    for(let i=children.length-1;i>=0;i--)rest.push(children[i]!)
  }
  return out
}
function body(n:Ast){return (n.Children??[]).filter(child=>child.Type!=='NodeHeadingC8hMarker')}
function semantic(ast:Ast):string {
  // Remove exactly the fields that express ATX/Setext style and heading level;
  // all other block/inline nodes, including code and IDs, must remain identical.
  for(const n of headings(ast)){
    delete n.HeadingLevel;delete n.HeadingSetext;n.Children=body(n)
  }
  return JSON.stringify(ast)
}
function lines(source:string):Line[] {
  const out:Line[]=[];let start=0
  while(start<source.length){
    const lf=source.indexOf('\n',start), next=lf<0?source.length:lf+1
    const end=lf<0?next:source.charCodeAt(lf-1)===13?lf-1:lf
    out.push({start,end,next,text:source.slice(start,end)});start=next
  }
  return out
}
// A deliberately broad container-prefix scanner: tags in quoted/nested
// fenced code may look like headings. Lute confirms each offset, not this scan.
function contentStart(s:string):number {
  let i=s.charCodeAt(0)===0xfeff?1:0
  while(i<s.length){
    const c=s[i]!
    if(c===' '||c==='\t'){i++;continue}
    if(c==='>'){i++;continue}
    // A single dash can itself be a Setext marker; leave pure underlines.
    if((c==='-'||c==='=')&&/^[-=]+[ \t]*$/.test(s.slice(i)))break
    const list=/^(?:[-+*]|\d{1,9}[.)])[ \t]+/.exec(s.slice(i))
    if(list){i+=list[0].length;continue}
    break
  }
  return i
}
function candidates(rows:Line[]) {
  const out:Candidate[]=[], atx=new Set<number>()
  rows.forEach((row,i)=>{
    const prefix=contentStart(row.text), raw=row.text.slice(prefix), mark=/^(#{1,6})(?=[ \t]|$)/.exec(raw)
    if(mark){
      const markerStart=row.start+prefix, markerEnd=markerStart+mark[1]!.length
      out.push({kind:'atx',level:mark[1]!.length,markerStart,markerEnd,insert:markerEnd,line:i,titleLine:i,titleStart:markerEnd})
      atx.add(i);return
    }
    const underline=/^(=+|-+)[ \t]*$/.exec(raw)
    if(!underline||i===0||atx.has(i-1))return
    const previous=rows[i-1]!, p=contentStart(previous.text)
    if(!previous.text.slice(p).trim())return
    out.push({kind:'setext',level:underline[1]![0]==='='?1:2,markerStart:row.start+prefix,markerEnd:row.start+prefix+underline[1]!.length,insert:previous.start+p,line:i,titleLine:i-1,titleStart:previous.start+p})
  })
  // Restrict the explicit command's memory cost for pathological pseudo-headings.
  if(out.length>20000)throw Error('标题候选过多，本次未修改原文；请分段处理。')
  return out
}
function replace(source:string, edits:Edit[]){
  edits.sort((a,b)=>a.start-b.start||a.end-b.end)
  const parts:string[]=[];let end=0
  for(const e of edits){
    if(e.start<end||e.end<e.start||e.end>source.length)throw Error(uncertain)
    parts.push(source.slice(end,e.start),e.value);end=e.end
  }
  return parts.join('')+source.slice(end)
}
function markerIds(n:Ast, prefix:string):number[]{
  const found:number[]=[], stack=[...body(n)]
  while(stack.length){
    const c=stack.pop()!
    if(c.Type==='NodeText'&&c.Data){
      const rx=new RegExp(prefix+'(\\d+)STOP','g')
      for(const m of c.Data.matchAll(rx))found.push(Number(m[1]))
    }
    for(const child of c.Children??[])stack.push(child)
  }
  return found
}
function locate(source:string, ast:Ast, render:Parser){
  const original=headings(ast)
  if(!original.length)return {items:[] as Heading[], rows:[] as Line[]}
  const rows=lines(source), choices=candidates(rows)
  let marker='LOCALMDHEADINGPROBE'+crypto.randomUUID().replaceAll('-','')
  while(source.includes(marker))marker='LOCALMDHEADINGPROBE'+crypto.randomUUID().replaceAll('-','')
  const marked=replace(source,choices.map((c,i)=>({start:c.insert,end:c.insert,value:(c.kind==='atx'?' ':'')+marker+i+'STOP '})))
  const verified=headings(parse(marked,render)),used=new Set<number>()
  if(verified.length!==original.length)throw Error(uncertain)
  const items:Heading[]=verified.map((n,i)=>{
    const old=original[i]!, kind=old.HeadingSetext?'setext':'atx'
    const possible=markerIds(n,marker).filter(k=>choices[k]?.kind===kind&&choices[k]?.level===old.HeadingLevel)
    if(n.HeadingLevel!==old.HeadingLevel||!!n.HeadingSetext!==!!old.HeadingSetext||possible.length!==1||used.has(possible[0]!))throw Error(uncertain)
    const index=possible[0]!;used.add(index)
    return {...choices[index]!,signature:JSON.stringify(body(old)),id:body(old).find(c=>c.Type==='NodeHeadingID')?.Data??'',left:'',right:''}
  })
  if(items.some((h,i)=>i>0&&h.markerStart<=items[i-1]!.markerStart))throw Error(uncertain)
  // Context makes duplicate-title matching safe when a unique adjacent block
  // travels with a heading. Precompute nearest content in two linear passes.
  const occupied=new Set<number>();for(const h of items){occupied.add(h.titleLine);occupied.add(h.line)}
  const context=(row:Line)=>row.text.trim().slice(0,256)
  let last='';const before:string[]=[];const after:string[]=[]
  for(let i=0;i<rows.length;i++){before[i]=last;if(!occupied.has(i)&&context(rows[i]!))last=context(rows[i]!)}
  last='';for(let i=rows.length-1;i>=0;i--){after[i]=last;if(!occupied.has(i)&&context(rows[i]!))last=context(rows[i]!)}
  for(const h of items){h.left=before[h.titleLine]??'';h.right=after[h.line]??''}
  return {items,rows}
}
function neutral(source:string, items:Heading[], rows:Line[]) {
  return replace(source,items.map(h=>{
    if(h.kind==='setext')return {start:rows[h.line]!.start,end:rows[h.line]!.next,value:''}
    // Drop only the opening delimiter and its separator, leaving body and all
    // surrounding source intact. A level-only history has the same neutral text.
    let end=h.markerEnd;while(source[end]===' '||source[end]==='\t')end++
    return {start:h.markerStart,end,value:''}
  }))
}
function bucket(items:Heading[], key:(h:Heading)=>string){
  const map=new Map<string,Heading[]>()
  for(const h of items){const v=key(h);if(!v)continue;const found=map.get(v);if(found)found.push(h);else map.set(v,[h])}
  return map
}
function matchBaseline(current:Heading[], prior:Heading[], sameSourceContext:boolean){
  const levels=new Map<Heading,number>(),used=new Set<Heading>()
  function take(a:Heading,b:Heading){levels.set(a,b.level);used.add(b)}
  if(sameSourceContext&&current.length===prior.length&&current.every((h,i)=>h.signature===prior[i]!.signature)){
    current.forEach((h,i)=>take(h,prior[i]!));return levels
  }
  // A unique authored anchor survives text changes and moves. Duplicate IDs
  // are not identifiers. Unique exact title ASTs ignore the level itself.
  function unique(key:(h:Heading)=>string, all=false){
    const a=bucket(all?current:current.filter(h=>!levels.has(h)),key),b=bucket(all?prior:prior.filter(h=>!used.has(h)),key)
    for(const [k,now] of a){const old=b.get(k);if(now.length===1&&old?.length===1&&!levels.has(now[0]!)&&!used.has(old[0]!))take(now[0]!,old[0]!)}
  }
  unique(h=>h.id,true)
  unique(h=>h.signature,true)
  // Only bidirectionally unique matches, not the first duplicate in a bucket.
  // Never accidentally reuse a former title just because an earlier duplicate
  // was matched; each pass requires a distinct body and contextual anchor.
  for(const side of ['both','right','left'] as const)unique(h=>{
    const ctx=side==='both'?(h.left&&h.right?JSON.stringify([h.left,h.right]):''):h[side]
    return ctx?JSON.stringify([h.signature,ctx]):''
  })
  // A single edited title with both unchanged unique neighbors can be reset
  // without reverting its new text. Absence of that proof leaves it alone.
  unique(h=>h.left&&h.right?JSON.stringify([h.left,h.right]):'')
  return levels
}
function levelEdits(source:string, rows:Line[], h:Heading, level:number):Edit[] {
  if(h.level===level)return []
  if(h.kind==='atx')return [{start:h.markerStart,end:h.markerEnd,value:'#'.repeat(level)}]
  if(level<=2)return [{start:h.markerStart,end:h.markerEnd,value:(level===1?'=':'-').repeat(h.markerEnd-h.markerStart)}]
  // A single-line Setext heading has an exact ATX representation. The full
  // AST check below rejects multiline or otherwise non-equivalent conversions.
  const title=rows[h.titleLine]!, underline=rows[h.line]!
  // If a Setext title ends in a literal detached #, an explicit closing #
  // keeps the preceding hash literal. The AST still verifies its content.
  const raw=source.slice(h.titleStart,title.end), closing=/(^|[ \t]+)(#+)([ \t]*)$/.exec(raw)
  const endOfFile=underline.next===source.length&&underline.end===source.length
  const result:Edit[]=[{start:h.titleStart,end:h.titleStart,value:'#'.repeat(level)+' '},{start:endOfFile?title.end:underline.start,end:underline.next,value:''}]
  if(closing)result.push({start:title.end,end:title.end,value:' #',affinity:'before'})
  return result
}
export function changeHeadingLevels(source:string,baseline:string|undefined,action:HeadingAction,render:Parser,cache?:HeadingBaselineCache) {
  if(source.length>8*1024*1024 || (baseline?.length??0)>8*1024*1024)throw Error('文档超出标题调整的处理上限，原文未修改。')
  // With no source difference, reset cannot change a heading. No parser or
  // draft work is needed; levels are consumed only for changed operations.
  if(action==='reset'&&baseline===source)return {text:source,changed:0,unmatched:0,levels:[] as number[],beforeLevels:[] as number[],directAtx:false,mapPosition:(offset:number)=>offset}
  const original=parse(source,render), {items,rows}=locate(source,original,render)
  const beforeLevels=items.map(h=>h.level)
  if(!items.length)return {text:source,changed:0,unmatched:0,levels:[] as number[],beforeLevels,directAtx:false,mapPosition:(offset:number)=>offset}
  // Filling the existing accepted baseline index avoids parsing it again on
  // a subsequent explicit reset, without adding any work to normal typing.
  if(cache&&cache.baseline?.source!==baseline)cache.baseline=undefined
  const makeIndex=(text:string,located:{items:Heading[];rows:Line[]})=>({source:text,items:located.items,neutral:neutral(text,located.items,located.rows)})
  const remember=(entry:ReturnType<typeof makeIndex>)=>{if(cache&&entry.source.length<=1024*1024)cache.baseline=entry;return entry}
  if(cache&&source===baseline&&source.length<=1024*1024&&!cache.baseline)remember(makeIndex(source,{items,rows}))
  let matches:Map<Heading,number>|undefined
  if(action==='reset'){
    const text=baseline??''
    const saved=cache?.baseline?.source===text?cache.baseline:remember(makeIndex(text,locate(text,parse(text,render),render)))
    matches=matchBaseline(items,saved.items,neutral(source,items,rows)===saved.neutral)
  }
  let changed=0,unmatched=0,directAtx=true;const target:number[]=[],edits:Edit[]=[]
  for(const h of items){
    const level=action==='reset'?matches!.get(h):Math.min(6,Math.max(1,h.level+(action==='promote'?-1:1)))
    if(level===undefined)unmatched++
    target.push(level??h.level)
    if(level!==undefined&&h.level!==level){changed++;if(h.kind!=='atx')directAtx=false;edits.push(...levelEdits(source,rows,h,level))}
  }
  if(!edits.length)return {text:source,changed,unmatched,levels:target,beforeLevels,directAtx:false,mapPosition:(offset:number)=>offset}
  const next=replace(source,edits), parsed=parse(next,render), nextHeadings=headings(parsed)
  if(nextHeadings.length!==target.length||nextHeadings.some((h,i)=>h.HeadingLevel!==target[i])||semantic(parsed)!==semantic(original))throw Error(unsafe)
  return {text:next,changed,unmatched,levels:target,beforeLevels,directAtx,mapPosition(offset:number){let delta=0;for(const e of edits){if(offset<e.start||(offset===e.start&&e.affinity==='before'))break;if(offset<e.end)return e.start+delta+Math.min(offset-e.start,e.value.length);delta+=e.value.length-(e.end-e.start)}return offset+delta}}
}

// Check a rich editor's local DOM update against its own pre-command serialization.
export function sameHeadingDocument(before:string,after:string,levels:number[],render:Parser){
  const a=parse(before,render),b=parse(after,render),hs=headings(b)
  return hs.length===levels.length&&hs.every((h,i)=>h.HeadingLevel===levels[i])&&semantic(a)===semantic(b)
}
