// Revision-local UTF-16 coordinates in the canonical Markdown, NOT DOM
// offsets or persistent IDs. Never rebuild this index on keydown/dragover.
import {AST_VIEW_LIMITS,AstViewCache,type AstJsonObject,type AstSourceSnapshot,type AstView,type RenderAstJson} from './ast-view'

export interface BlockSpan {
  readonly index:number; readonly start:number; readonly end:number
  readonly type:string; readonly protected:boolean; readonly movable:boolean
}
export interface BlockModel {
  readonly source:string; readonly revision:number; readonly blocks:readonly BlockSpan[]
}
export type BlockFailure={ok:false;reason:string}
const fail=(reason:string):BlockFailure=>({ok:false,reason})
export const BLOCK_LIMITS=Object.freeze({source:AST_VIEW_LIMITS.maxSourceLength,blocks:512,line:4096,lineWork:32*1024*1024,lines:4096})
// Own the witnesses: callers may retain a model for selection, but cannot
// manufacture one by splicing ranges together or mutating cached children.
const witnesses=new WeakMap<BlockModel,readonly AstJsonObject[]>()
// Distinguish actual managed regions from other structural protection.
const managedRootOrdinals=new WeakMap<BlockModel,ReadonlySet<number>>()
export const isManagedBlock=(model:BlockModel,index:number)=>managedRootOrdinals.get(model)?.has(index)===true
// A successful model carries its actual proof strength, not the caller's
// preference. A short literal-only proof cannot satisfy a strict command.
const strictWitness=new WeakSet<BlockModel>()
export const blockWitnesses=(model:BlockModel)=>witnesses.get(model)
// Only a real current-owner model, not a preview or synthetic probe, may
// issue a reusable full-candidate observation for a subsequent commit.
const owners=new WeakMap<BlockModel,Readonly<{snapshot:AstSourceSnapshot;render:RenderAstJson}>>()
export const blockModelOwner=(model:BlockModel)=>strictWitness.has(model)?owners.get(model):undefined
function blockParseBudget(s:string):string|undefined{
  if(s.length>BLOCK_LIMITS.source)return 'sourceBudget'
  let lines=0,work=0
  for(let start=0;start<s.length;){
    const at=s.indexOf('\n',start),end=at<0?s.length:at,width=end-start
    if(width>BLOCK_LIMITS.line||++lines>BLOCK_LIMITS.lines||(work+=width*width)>BLOCK_LIMITS.lineWork)return 'lineBudget'
    start=end+1
  }
}
// Explicit candidate observation. The full response is retained only for a
// command that proves and publishes these exact candidate bytes.
export function readBlockObservation(source:string,revision:number,render:RenderAstJson,owner?:AstSourceSnapshot):AstView|undefined {
  if(blockParseBudget(source))return
  return readBudgetedBlockObservation(source,revision,render,owner)
}
// Only callers that have already checked the exact input against blockParseBudget
// may use this private path. A boundary probe need not scan the same bytes twice.
function readBudgetedBlockObservation(source:string,revision:number,render:RenderAstJson,owner?:AstSourceSnapshot):AstView|undefined{
  if(owner&&(owner.dirty||owner.sourceRevision!==revision))return
  const result=new AstViewCache().resolve({source,sourceRevision:revision,docId:owner?.docId??'block-command',dialect:owner?.dialect??'active-lute',dirty:false},render)
  return result.kind==='ready'?result.view:undefined
}
export function readBlockNodes(source:string,revision:number,render:RenderAstJson):readonly AstJsonObject[]|undefined {
  return readBlockObservation(source,revision,render)?.root.children.map(n=>n.raw)
}
export const sameBlockAst=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b)

interface Line {text:string;start:number;end:number}
interface Slice {start:number;end:number}
// A short inert paragraph token for an exhausted legacy marker or an oversized
// probe. Only this fallback pays for the fixed 64 KiB scan table. LMDQ has no
// proper self-overlap, so under the existing 128 Ki UTF-16 source budget
// there can be at most 32768 occurrences, fewer than the 65536 suffixes.
function compactBoundaryMarker(source:string):string|undefined{
  const prefix='LMDQ',used=new Uint8Array(0x10000)
  for(let at=source.indexOf(prefix);at>=0;at=source.indexOf(prefix,at+prefix.length)){
    const suffix=source.slice(at+prefix.length,at+prefix.length+4)
    if(/^[0-9A-F]{4}$/.test(suffix))used[Number.parseInt(suffix,16)]=1
  }
  const i=used.indexOf(0)
  if(i<0)return
  const marker=prefix+i.toString(16).toUpperCase().padStart(4,'0')
  return !source.includes(marker)?marker:undefined
}
function boundaryProbe(source:string,slices:readonly Slice[]):BlockFailure|{ok:true;marker:string;marked:string}{
  const make=(marker:string)=>source.slice(0,slices[0].start)+
    slices.map(s=>source.slice(s.start,s.end)).join('\n\n'+marker+'\n\n')+
    source.slice(slices.at(-1)!.end)
  let marker='LOCALMDBLOCKBOUNDARY',collision=source.includes(marker)
  while(collision&&marker.length<32){marker+='X';collision=source.includes(marker)}
  // Preserve the legacy proof path and marker for every ordinary document.
  // Try the compact token only when collision/known input budget prevents
  // the legacy probe from being run, never after a parser/AST failure.
  if(!collision){
    const marked=make(marker)
    if(!blockParseBudget(marked))return {ok:true,marker,marked}
  }
  const compact=compactBoundaryMarker(source)
  if(!compact)return fail('markerCollision')
  const marked=make(compact),budget=blockParseBudget(marked)
  if(budget)return fail(budget==='sourceBudget'?'probeSourceBudget':'probeLineBudget')
  return {ok:true,marker:compact,marked}
}
const blank=(s:string)=>/^[ \t]*$/.test(s)
const heading=(s:string)=>/^ {0,3}#{1,6}(?:[ \t]|$)/.test(s)
const quote=(s:string)=>/^ {0,3}>/.test(s)
const list=(s:string)=>/^ {0,3}(?:([*+-])|\d{1,9}([.)]))(?:[ \t]|$)/.exec(s)
const fence=(s:string)=>/^ {0,3}(`{3,}|~{3,})/.exec(s)?.[1]
const rule=(s:string)=>/^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(s)
const def=(s:string)=>/^ {0,3}\[[^\]]+\]:/.test(s)
const interrupter=(s:string)=>heading(s)||quote(s)||!!fence(s)||rule(s)||!!list(s)||/^ {0,3}<!--/.test(s)
function linesOf(s:string):Line[]{
  const lines:Line[]=[]
  for(let i=0;i<s.length;){
    const e=s.indexOf('\n',i),next=e<0?s.length:e
    const end=next>i&&s.charCodeAt(next-1)===13?next-1:next
    lines.push({text:s.slice(i,end),start:i,end});i=next+1
  }
  return lines
}
// This scanner only proposes slices. It cannot establish ownership by itself:
// inserting witness paragraphs at the proposed boundaries must preserve every
// original Lute subtree verbatim and place exactly one subtree in each slot.
function propose(source:string,nodes:readonly AstJsonObject[]):Slice[]|undefined {
  const lines=linesOf(source),out:Slice[]=[]
  let i=0
  const nextContent=(k:number)=>{while(k<lines.length&&blank(lines[k].text))k++;return k}
  for(const node of nodes){
    i=nextContent(i);if(i===lines.length)return
    const start=i,first=lines[i++].text
    switch(node.Type){
      case 'NodeHeading':
        if(node.HeadingSetext){while(i<lines.length&&!/^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[i].text))i++;if(i===lines.length)return;i++}
        break
      case 'NodeThematicBreak':break
      case 'NodeYamlFrontMatter':case 'NodeCodeBlock':case 'NodeMathBlock': {
        const mark=node.Type==='NodeYamlFrontMatter'?'---':node.Type==='NodeMathBlock'?'$$':fence(first)
        if(!mark){ // indented code; further separated indented lines are part of the same block
          while(i<lines.length){const n=nextContent(i);if(n===lines.length||!/^(?: {4}|\t)/.test(lines[n].text))break;i=n+1}break
        }
        // Never claim an implicit EOF fence as a movable standalone unit.
        let closed=false
        while(i<lines.length){
          const raw=lines[i++].text
          const stripped=raw.replace(/^ {0,3}/,'').replace(/[ \t]+$/,'')
          if(node.Type==='NodeCodeBlock'?stripped.length>=mark.length&&stripped.split('').every(c=>c===mark[0]):stripped===mark){closed=true;break}
        }
        if(!closed)return
        break
      }
      case 'NodeList':{
        const m=list(first);if(!m)return
        const family=m[1]??m[2],indent=first.length-first.trimStart().length
        // Lute emits separate top-level lists for task vs ordinary items even
        // when their visible bullet is identical. The original AST owns the
        // exact number of direct siblings. A differently indented nested list
        // is never inferred to be a sibling from its marker text.
        const items=Array.isArray(node.Children)?node.Children.length:0
        let seen=1
        while(i<lines.length){
          const n=nextContent(i);if(n===lines.length)break
          const t=lines[n].text,m2=list(t)
          if(m2&&t.length-t.trimStart().length<=indent){
            if((m2[1]??m2[2])!==family||seen>=items||rule(t))break
            seen++;i=n+1;continue
          }
          if(/^(?: {2,}|\t)/.test(t)||n===i&&!m2&&!interrupter(t)&&!def(t)){i=n+1;continue}
          break
        }
        break
      }
      case 'NodeBlockquote':
        while(i<lines.length&&!blank(lines[i].text)&&(quote(lines[i].text)||!interrupter(lines[i].text)))i++
        break
      case 'NodeTable':
        while(i<lines.length&&!blank(lines[i].text)&&lines[i].text.includes('|'))i++
        break
      case 'NodeLinkRefDefBlock':
        while(i<lines.length&&def(lines[i].text))i++
        break
      case 'NodeHTMLBlock':
        if(/^ {0,3}<!--/.test(first)){if(!first.includes('-->'))while(i<lines.length&&!lines[i++].text.includes('-->')){/* comment */}}
        else while(i<lines.length&&!blank(lines[i].text))i++
        break
      default:
        while(i<lines.length&&!blank(lines[i].text)&&!interrupter(lines[i].text)&&!def(lines[i].text))i++
        break
    }
    out.push({start:lines[start].start,end:lines[i-1].end})
  }
  return nextContent(i)===lines.length?out:undefined
}
const eligible=new Set(['NodeParagraph','NodeHeading','NodeList','NodeTable','NodeBlockquote','NodeCodeBlock','NodeThematicBreak'])
// A fold is an ordinary list item with an exact leading code token, title
// and child block. Only the complete AST-proved root list can be reordered.
// Do not grant this exception to literal marker examples or embedded HTML.
function completeFoldRoot(root:AstJsonObject,raw:string){
  const tokens=raw.match(/\x60lmd:toggle\x60/gi)?.length??0
  if(root.Type!=='NodeList'||!tokens)return false
  const children=(n:AstJsonObject)=>Array.isArray(n.Children)?n.Children.filter((x):x is AstJsonObject=>!!x&&typeof x==='object'&&!Array.isArray(x)):[]
  let found=0;const work=[root]
  while(work.length){
    const node=work.pop()!,kids=children(node)
    if(node.Type==='NodeList'&&node.ListData&&typeof node.ListData==='object'&&!Array.isArray(node.ListData)&&
        'BulletChar' in node.ListData&&[42,43,45].includes(Number(node.ListData.BulletChar))){
      for(const li of kids){
        const parts=children(li),head=parts[0]
        if(li.Type!=='NodeListItem'||!head||parts.length<2||!['NodeHeading','NodeParagraph'].includes(String(head.Type)))continue
        const inline=children(head).filter(n=>n.Type!=='NodeHeadingC8hMarker'),first=inline[0],next=inline[1]
        if(first?.Type==='NodeCodeSpan'&&first.CodeMarkerLen===1&&children(first).some(n=>n.Type==='NodeCodeSpanContent'&&n.Data==='lmd:toggle')&&
          next?.Type==='NodeText'&&typeof next.Data==='string'&&/^\s/u.test(next.Data)&&
          (next.Data.trim()||inline.length>2))found++
      }
    }
    work.push(...kids)
  }
  return found===tokens
}
// A nested ordered style belongs to the list and is serialized as an
// inline comment on its first item. No other managed marker is movable.
function verifiedOrderedStyles(root:AstJsonObject,raw:string){
  const hits=raw.match(/<!-- localmd:ol:[1ai] -->/g)??[]
  if(!hits.length||root.Type!=='NodeList')return false
  const kids=(n:AstJsonObject)=>Array.isArray(n.Children)?n.Children as AstJsonObject[]:[]
  const work=[{n:root,nested:false}];let verified=0
  while(work.length){
    const {n,nested}=work.pop()!,children=kids(n)
    const d=n.ListData as {Typ?:number}|undefined
    if(n.Type==='NodeList'&&nested&&d?.Typ===1){
      const first=children[0],label=first&&kids(first)[0],tail=label&&kids(label).at(-1)
      if(tail?.Type==='NodeInlineHTML'&&typeof tail.Data==='string'&&/^<!-- localmd:ol:[1ai] -->$/.test(tail.Data))verified++
    }
    work.push(...children.map(child=>({n:child,nested:n.Type==='NodeListItem'})))
  }
  return hits.length===verified
}
// A narrow complete source spelling witness: only marker-bearing inline nodes
// whose literal children can be concatenated without inference. Truncated,
// unknown or context-dependent spellings must use the normal sentinel pass.
function exactParagraphSpelling(node:AstJsonObject,source:string){
 if(node.Type!=='NodeParagraph'||source.length>384||/[\r\n]/.test(source)||!Array.isArray(node.Children))return false
 let raw='',count=0
 const walk=(child:AstJsonObject):boolean=>{
  if(++count>40)return false
  if(child.Type==='NodeText'||child.Type==='NodeCodeSpanContent'||
     typeof child.Type==='string'&&/^Node(?:Em|Strong|Strikethrough|CodeSpan)[A-Za-z0-9]*(?:Open|Close)Marker$/.test(child.Type)){
   if(typeof child.Data!=='string'||Array.isArray(child.Children))return false
   raw+=child.Data;return raw.length<=source.length
  }
  return ['NodeEmphasis','NodeStrong','NodeStrikethrough','NodeCodeSpan'].includes(String(child.Type))&&
    Array.isArray(child.Children)&&(child.Children as AstJsonObject[]).every(walk)
 }
 return (node.Children as AstJsonObject[]).every(walk)&&raw===source
}
type BlockResult={ok:true;model:BlockModel}|BlockFailure
export function buildBlockModel(source:string,revision:number,render:RenderAstJson,exactParagraphs=false):BlockResult{
  return buildModel(source,revision,render,exactParagraphs,()=>readBlockNodes(source,revision,render))
}
// Only the current document owner may call this with a settled source
// snapshot and its own cache. Synthetic probes/candidates use buildBlockModel.
// The private constructor still proves source ranges independently.
export function buildCurrentBlockModel(snapshot:AstSourceSnapshot,cache:AstViewCache,render:RenderAstJson,exactParagraphs=false):BlockResult{
  // The block source budget can reject before resolving AST. Dirty evidence
  // must still invalidate the old observation, even on that path.
  if(snapshot.dirty)cache.invalidate()
  const built=buildModel(snapshot.source,snapshot.sourceRevision,render,exactParagraphs,()=>{
    const result=cache.resolve(snapshot,render,true)
    return result.kind==='ready'?result.view.root.children.map(n=>n.raw):undefined
  })
  if(built.ok)owners.set(built.model,Object.freeze({snapshot:Object.freeze({...snapshot}),render}))
  return built
}
function buildModel(source:string,revision:number,render:RenderAstJson,exactParagraphs:boolean,roots:()=>readonly AstJsonObject[]|undefined):BlockResult{
  if(!Number.isSafeInteger(revision)||revision<0||typeof source!=='string')return fail('invalidSnapshot')
  const budget=blockParseBudget(source);if(budget)return fail(budget)
  if(/\r(?!\n)|\0/.test(source))return fail('unsupportedSource')
  const nodes=roots()
  if(!nodes)return fail('astUnavailable')
  if(nodes.length>BLOCK_LIMITS.blocks)return fail('blockBudget')
  const slices=propose(source,nodes)
  if(!slices||slices.length!==nodes.length)return fail('unprovenBoundaries')
  // If each entire single-line paragraph is precisely the pinned parser's
  // literal inline children, their one-to-one source spelling already supplies
  // the boundary witness, including for duplicate labels. This view-only
  // shortcut never guesses a span from equal text elsewhere in the file.
  const literalSpans=exactParagraphs&&source.length<=65536&&nodes.length<=400&&!source.includes('LOCALMDBLOCKBOUNDARY')&&slices.every((b,i)=>{
    const raw=source.slice(b.start,b.end),n=nodes[i]
    return exactParagraphSpelling(n,raw)
  })
  if(slices.length>1&&!literalSpans){
    const probe=boundaryProbe(source,slices)
    if(!probe.ok)return probe
    const {marker,marked}=probe
    const proved=readBudgetedBlockObservation(marked,revision,render)?.root.children.map(n=>n.raw)
    const sentinel={Type:'NodeParagraph',Children:[{Type:'NodeText',Data:marker}]}
    if(!proved||proved.length!==2*nodes.length-1||nodes.some((n,j)=>!sameBlockAst(n,proved[2*j])||
      j>0&&!sameBlockAst(sentinel,proved[2*j-1])))return fail('unprovenBoundaries')
  }
  // Generated index files are managed as a whole. TOC regions are protected
  // across multiple root nodes; an unmatched closing marker is also unsafe.
  const managed=/^\uFEFF?<!-- localmd:directory-index-v\d+\b/.test(source)
  // A BOM or TOML frontmatter may change the parser's interpretation of a
  // metadata wrapper. Do not treat an apparently ordinary paragraph inside
  // that wrapper as editable, even if its Lute subtree is a paragraph.
  const preamble=/^\uFEFF?(---|\+\+\+)[ \t]*\r?\n/.exec(source)
  let preambleEnd=0
  if(preamble){
    const lines=linesOf(source);preambleEnd=lines[0].end
    for(let i=1;i<lines.length;i++){
      if(lines[i].text.trim()===preamble[1]||(preamble[1]==='---'&&lines[i].text.trim()==='...')){
        preambleEnd=lines[i].end;break
      }
    }
  }
  let toc=false,broken=false
  const managedOrdinals=new Set<number>()
  const blocks=slices.map((s,j)=>{
    const raw=source.slice(s.start,s.end),type=String(nodes[j].Type)
    const opens=type==='NodeHTMLBlock'&&/<!--\s*localmd:toc:start\s*-->/.test(raw)
    const closes=type==='NodeHTMLBlock'&&/<!--\s*localmd:toc:end\s*-->/.test(raw)
    if(opens&&toc||closes&&!toc&&!opens)broken=true
    if(opens)toc=true
    if(managed||toc||s.start<preambleEnd)managedOrdinals.add(j)
    const styled=verifiedOrderedStyles(nodes[j],raw)
    const inspected=styled?raw.replace(/<!-- localmd:ol:[1ai] -->/g,''):raw
    const hardProtected=managed||toc||s.start<preambleEnd||!eligible.has(type)||raw.includes('\uFEFF')||
      type!=='NodeCodeBlock'&&(/<!--\s*localmd:|<(?:details|summary)\b/i.test(inspected)||
        /"Type":"(?:NodeLinkRefDefBlock|NodeFootnotesDefBlock)"/.test(JSON.stringify(nodes[j])))
    const foldMarker=type!=='NodeCodeBlock'&&/`lmd:toggle`/i.test(raw)
    const protectedBlock=hardProtected||foldMarker||styled
    const movable=!hardProtected&&(!foldMarker||completeFoldRoot(nodes[j],raw))
    if(closes)toc=false
    return Object.freeze({...s,index:j,type,protected:protectedBlock,movable})
  })
  if(broken||toc)return fail('unbalancedManagedRegion')
  const model=Object.freeze({source,revision,blocks:Object.freeze(blocks)})
  witnesses.set(model,Object.freeze(nodes))
  managedRootOrdinals.set(model,managedOrdinals)
  if(slices.length<=1||!literalSpans)strictWitness.add(model)
  return {ok:true,model}
}

// Exactly one live AST observation per editor; no source-keyed map, negative
// cache, historical retention, DOM state, command plans or authorization.
// Model hits must still match the AST view object (even if a caller explicitly
// invalidated/rebuilt the same textual revision). Strict success is sufficient
// for a fast caller, never the reverse without an actual strict witness.
export class CurrentBlockModelCache {
  private entry?:{view:AstView;strict?:BlockModel;literal?:BlockModel}
  invalidate(){this.entry=undefined}
  resolve(snapshot:AstSourceSnapshot,ast:AstViewCache,render:RenderAstJson,exactParagraphs=false):BlockResult{
    if(snapshot.dirty){this.invalidate();ast.invalidate();return fail('astUnavailable')}
    const before=ast.peek(snapshot),entry=this.entry
    if(entry&&entry.view===before){
      const model=entry.strict??(exactParagraphs?entry.literal:undefined)
      if(model){
        // This hit is the exact current AST view and snapshot. A new owner
        // sample uses a new renderer closure, so bind receipt provenance to
        // that sample without relaxing the proof-strength check above.
        owners.set(model,Object.freeze({snapshot:Object.freeze({...snapshot}),render}))
        return {ok:true,model}
      }
    }else this.invalidate()
    const result=buildCurrentBlockModel(snapshot,ast,render,exactParagraphs)
    if(!result.ok)return result
    const view=ast.peek(snapshot),nodes=witnesses.get(result.model)
    // Do not publish onto a replaced or invalidated parser observation.
    if(!view||!nodes||nodes.length!==view.root.children.length||
       nodes.some((node,i)=>node!==view.root.children[i].raw))return fail('stale')
    const slot=this.entry?.view===view?this.entry:{view}
    this.entry=slot
    if(strictWitness.has(result.model)){
      slot.strict=result.model
      slot.literal=undefined // its weaker model is no longer needed here
    }else slot.literal=result.model
    return result
  }
}
