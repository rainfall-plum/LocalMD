import {buildBlockModel,blockWitnesses,sameBlockAst} from './block-model'
import {proveListMarkerProjection} from './list-item-move'
// Pure preflight for an explicitly requested block command. A successful
// witness is NOT permission to write: editor ownership, consent, alias,
// live selection, history and command range must all be checked by caller.
export interface GapScope { start:number; end:number }
export interface GapWitness { readonly changedGaps:number; project(offset:number):number|undefined }
export type GapRender=(source:string)=>string
interface Row {start:number;end:number;raw:string}
const cap=16*1024, maxRows=128
function input(source:string):Row[]|undefined {
  if(!source.length||source.length>cap||/[\r\0\uFEFF\t\u200B]/.test(source)||source.startsWith('\n'))return
  const rows:Row[]=[]
  for(let pos=0;pos<source.length;){
    const lf=source.indexOf('\n',pos),end=lf===-1?source.length:lf
    if(end!==pos){
      const raw=source.slice(pos,end)
      // Do not treat indentation, trailing hard breaks, Markdown escape
      // syntax, HTML, or any inline formatting as ordinary prose. This first
      // implementation intentionally restricts its proof to plain text/ATX.
      if(raw.length>1024||/^\d{1,9}[.)] /.test(raw)||!/^(?:#{1,6} )?[\p{L}\p{N}][\p{L}\p{N}\p{M} ,.，。！？!?：:、；;()-]*$/u.test(raw)||raw.endsWith(' '))return
      rows.push({start:pos,end,raw})
      if(rows.length>maxRows)return
    }
    pos=end+1
  }
  return rows.length?rows:undefined
}
// Selection-only confirmation, called only for an otherwise exactly matched
// P/ATX DOM containing a noncanonical gap. No AST parses on cursor/input.
// Requiring one nonempty source line per proved root excludes multiline
// prose and any unknown inline, protected or list-like source.
export const simpleGapHistorySource=(source:string,roots:number)=>input(source)?.length===roots
function ownAst(source:string,rows:readonly Row[],render:GapRender){
  try{
    const json=render(source)
    if(typeof json!=='string'||json.length>256*1024)return
    const root=JSON.parse(json)
    if(root?.Type!=='NodeDocument'||!Array.isArray(root.Children)||root.Children.length!==rows.length)return
    for(let i=0;i<rows.length;i++){
      const row=rows[i],node=root.Children[i],marker=/^(#{1,6}) /.exec(row.raw)?.[1],kids=node?.Children
      if(!Array.isArray(kids)||kids.length!==(marker?2:1))return
      if(marker?(node.Type!=='NodeHeading'||node.HeadingLevel!==marker.length||node.HeadingSetext||kids[0]?.Type!=='NodeHeadingC8hMarker'):node.Type!=='NodeParagraph')return
      const title=marker?row.raw.slice(marker.length+1):row.raw,leaf=kids[marker?1:0]
      if(leaf?.Type!=='NodeText'||leaf.Data!==title||leaf.Children!==undefined)return
    }
    return root
  }catch{return}
}
/**
 * Admit ONLY changes replacing an inter-root LF run (e.g. H + paragraph) with
 * two LFs, inside the proposed command's changed span. No loose-list,
 * soft/hard break, leading/trailing LF, author whitespace or dialect token
 * is accepted. For duplicate rows the complete ordered AST/line sequence is
 * used, never a text search. Refuse if selection offset is in a changed gap.
 * Fast path should be handled by the caller; don't add parses on typing.
 */
export function proveParagraphGapProjection(raw:string,view:string,scope:GapScope,render:GapRender):GapWitness|undefined{
  if(raw===view||!Number.isSafeInteger(scope.start)||!Number.isSafeInteger(scope.end)||scope.start<0||scope.end<scope.start||scope.end>raw.length)return
  const a=input(raw),b=input(view)
  if(!a||!b||a.length<2||a.length!==b.length||raw.slice(a[a.length-1].end)!==view.slice(b[b.length-1].end))return
  let changed=0
  for(let i=0;i<a.length;i++){
    if(a[i].raw!==b[i].raw)return
    if(!i)continue
    const left=a[i-1].end,right=a[i].start,afterGap=b[i].start-b[i-1].end
    if(right-left===afterGap)continue
    if(afterGap!==2||left<scope.start||right>scope.end)return
    changed++
  }
  if(!changed)return
  const aAst=ownAst(raw,a,render),bAst=ownAst(view,b,render)
  if(!aAst||!bAst||JSON.stringify(aAst)!==JSON.stringify(bAst))return
  return Object.freeze({changedGaps:changed,project(offset:number){
    if(!Number.isSafeInteger(offset)||offset<0||offset>raw.length)return
    for(let i=0;i<a.length;i++){
      if(offset>=a[i].start&&offset<=a[i].end){
        // No mapped endpoint may bisect an astral Unicode character.
        if(offset>0&&offset<raw.length&&/[\uD800-\uDBFF]/.test(raw[offset-1])&&/[\uDC00-\uDFFF]/.test(raw[offset]))return
        return b[i].start+offset-a[i].start
      }
    }
    if(offset>a[a.length-1].end)return b[b.length-1].end+offset-a[a.length-1].end
  }})
}

// Compare only spelling that a rich renderer is known to canonicalize. This
// proof is for the reversible move alias; it is not a generic edit permission.
function emphasisProjection(a:string,b:string,x:unknown,y:unknown){
  if(a===b||a.replace(/_/g,'*')!==b.replace(/_/g,'*'))return false
  const markers=(value:unknown)=>JSON.stringify(value,(_key,v)=>{
    if(!v||typeof v!=='object'||typeof v.Type!=='string')return v
    const m=/^Node(Em|Strong)(?:A6k|U8e)(Open|Close)Marker$/.exec(v.Type)
    if(!m||v.Data!==(v.Type.includes('U8e')?'_':'*').repeat(m[1]==='Em'?1:2))return v
    return {...v,Type:'Node'+m[1]+m[2]+'Marker',Data:'*'.repeat(m[1]==='Em'?1:2)}
  })
  return markers(x)===markers(y)
}
function quoteProjection(a:string,b:string,x:unknown,y:unknown){
  if(a===b||a.replace(/^> ?/gm,'>')!==b.replace(/^> ?/gm,'>'))return false
  const marker=(v:unknown)=>JSON.stringify(v,(_k,n)=>
    n?.Type==='NodeBlockquoteMarker'&&(n.Data==='>'||n.Data==='> ')?{...n,Data:'>'}:n)
  return marker(x)===marker(y)
}
function fenceProjection(a:string,b:string,x:unknown,y:unknown){
  const parts=(s:string)=>{
    const rows=s.split('\n');if(rows.length<2)return
    const open=/^(\x60{3,}|~{3,})(.*)$/.exec(rows[0]),end=/^(\x60{3,}|~{3,})$/.exec(rows.at(-1)!)
    if(!open||!end||open[1][0]!==end[1][0]||end[1].length<open[1].length)return
    return [open[2],rows.slice(1,-1)]
  }
  const lhs=parts(a),rhs=parts(b);if(!lhs||!rhs||!sameBlockAst(lhs,rhs))return false
  const markers=(value:unknown)=>JSON.stringify(value,(_key,v)=>{
    if(!v||typeof v!=='object')return v
    if(v.Type==='NodeCodeBlock'&&v.IsFencedCodeBlock===true){
      const {CodeBlockFenceChar,CodeBlockFenceLen,CodeBlockOpenFence,CodeBlockCloseFence,...keep}=v
      return keep
    }
    if(v.Type==='NodeCodeBlockFenceOpenMarker'||v.Type==='NodeCodeBlockFenceCloseMarker'){
      const {Data,CodeBlockFenceLen,...keep}=v;return keep
    }
    return v
  })
  return markers(x)===markers(y)
}
/**
 * A drag can render a noncanonical document without changing its source.
 * Admit only equal complete Lute subtrees, identical non-heading source
 * slices, equivalent ATX marker whitespace, and whitespace-only root gaps.
 * The alias belongs to two fully proven snapshots, never to a fuzzy block.
 */
export function proveBlockMoveProjection(raw:string,view:string,revision:number,render:GapRender):boolean{
  if(raw===view)return true
  const a=buildBlockModel(raw,revision,render),b=buildBlockModel(view,revision,render)
  if(!a.ok||!b.ok||a.model.blocks.length!==b.model.blocks.length)return false
  const lf=(s:string)=>s.includes('\r')?s.replace(/\r\n/g,'\n'):s
  const an=blockWitnesses(a.model)!,bn=blockWitnesses(b.model)!
  const normalizeHeading=(s:string)=>s.replace(/^ {0,3}(#{1,6})[ \t]+/,'$1 ').replace(/[ \t]+#+[ \t]*$/,'').replace(/[ \t]+$/,'')
  let ai=0,bi=0
  for(let i=0;i<an.length;i++){
    const x=a.model.blocks[i],y=b.model.blocks[i]
    const old=lf(raw.slice(x.start,x.end)),next=lf(view.slice(y.start,y.end))
    const listProof=old!==next&&x.movable&&y.movable&&x.type==='NodeList'&&proveListMarkerProjection(old,next,an[i],bn[i])
    const common=!x.protected&&!y.protected&&x.type===y.type
    const inlineProof=common&&['NodeParagraph','NodeHeading','NodeBlockquote','NodeList'].includes(x.type)&&emphasisProjection(old,next,an[i],bn[i])
    const fenceProof=common&&x.type==='NodeCodeBlock'&&old!==next&&fenceProjection(old,next,an[i],bn[i])
    const quoteProof=common&&x.type==='NodeBlockquote'&&quoteProjection(old,next,an[i],bn[i])
    if(!sameBlockAst(an[i],bn[i])&&!listProof&&!inlineProof&&!fenceProof&&!quoteProof)return false
    const gapA=lf(raw.slice(ai,x.start)),gapB=lf(view.slice(bi,y.start))
    if(gapA!==gapB&&(!/^[ \t\n]*$/.test(gapA)||!/^\n*$/.test(gapB)))return false
    if(old!==next&&!listProof&&!inlineProof&&!fenceProof&&!quoteProof&&(x.protected||y.protected||x.type!=='NodeHeading'||/\r|\n/.test(old+next)||
       !/^ {0,3}#{1,6}[ \t]+/.test(old)||!/^#{1,6} /.test(next)||normalizeHeading(old)!==normalizeHeading(next)))return false
    ai=x.end;bi=y.end
  }
  return lf(raw.slice(ai))===lf(view.slice(bi))
}
