import {buildBlockModel,blockWitnesses,sameBlockAst,type BlockModel} from './block-model'
import type {AstJsonObject,RenderAstJson} from './ast-view'

// This witness does not authorize native mutation. It is only for the
// explicit raw-source inline transaction whose before/after selection and
// candidate AST are independently verified. Never apply it to general input.
const MAX_SOURCE=65536
const allowedTextParents=new Set(['NodeParagraph','NodeHeading','NodeStrong','NodeEmphasis','NodeStrikethrough'])
const countNbsp=(s:string)=>s.split('\u00a0').length-1
function spaces(raw:string,view:string):number|undefined {
  if(raw.length!==view.length)return
  let count=0
  for(let i=0;i<raw.length;i++){
    if(raw[i]===view[i])continue
    if(raw[i]!=='\u00a0'||view[i]!==' ')return
    count++
  }
  return count
}
export function selectionAliasObserved(raw:string,view:string){return spaces(raw,view)!==undefined}
// This is the pinned rich Vditor getMarkdown code160to32 projection only.
// It is never an edit and does not establish alias proof by itself.
export const selectionAliasViewMarkdown=(serialized:string)=>serialized.replace(/\u00a0/g,' ')
function textProjection(a:AstJsonObject,b:AstJsonObject,allowed=false):number|undefined {
  if(sameBlockAst(a,b))return 0
  if(a.Type!==b.Type)return
  if(a.Type==='NodeText'&&allowed&&typeof a.Data==='string'&&typeof b.Data==='string'){
    if(!sameBlockAst({...a,Data:b.Data},b))return
    return spaces(a.Data,b.Data)
  }
  if(!allowedTextParents.has(String(a.Type))||!Array.isArray(a.Children)||!Array.isArray(b.Children)||a.Children.length!==b.Children.length||
    !sameBlockAst({...a,Children:null},{...b,Children:null}))return
  let count=0
  for(let i=0;i<a.Children.length;i++){
    const old=a.Children[i] as AstJsonObject,next=b.Children[i] as AstJsonObject
    const n=textProjection(old,next,true);if(n===undefined)return
    count+=n
  }
  return count
}
// WYS represents tilde fences as three backticks; IR may preserve tildes.
// Only the exact complete three-character matching delimiter pair is allowed.
// Compare all parser fields after replacing the known marker fields with
// their independently checked counterparts. No code, info or indent change.
function fenceAlias(raw:string,view:string,a:AstJsonObject,b:AstJsonObject):boolean{
  const rows=raw.split('\n')
  if(rows.length<3||!/^~~~(?!~)[^\x60]*$/.test(rows[0])||rows.at(-1)!=='~~~')return false
  const wanted=['\x60\x60\x60'+rows[0].slice(3),...rows.slice(1,-1),'\x60\x60\x60'].join('\n')
  if(view!==wanted||a.Type!=='NodeCodeBlock'||b.Type!==a.Type||a.IsFencedCodeBlock!==true||b.IsFencedCodeBlock!==true||
    a.CodeBlockFenceChar!==126||b.CodeBlockFenceChar!==96||a.CodeBlockFenceLen!==3||b.CodeBlockFenceLen!==3||
    a.CodeBlockOpenFence!=='fn5+'||a.CodeBlockCloseFence!=='fn5+'||b.CodeBlockOpenFence!=='YGBg'||b.CodeBlockCloseFence!=='YGBg'||
    !Array.isArray(a.Children)||!Array.isArray(b.Children)||a.Children.length!==4||b.Children.length!==4)return false
  const old=a.Children as AstJsonObject[],next=b.Children as AstJsonObject[]
  if(old[0].Type!=='NodeCodeBlockFenceOpenMarker'||old[3].Type!=='NodeCodeBlockFenceCloseMarker'||
    old[1].Type!=='NodeCodeBlockFenceInfoMarker'||old[2].Type!=='NodeCodeBlockCode'||
    old[0].Data!=='~~~'||old[3].Data!=='~~~'||next[0].Data!=='\x60\x60\x60'||next[3].Data!=='\x60\x60\x60'||
    old[0].CodeBlockFenceLen!==3||old[3].CodeBlockFenceLen!==3)return false
  return sameBlockAst({...a,CodeBlockFenceChar:96,CodeBlockOpenFence:'YGBg',CodeBlockCloseFence:'YGBg',
    Children:[{...old[0],Data:'\x60\x60\x60'},old[1],old[2],{...old[3],Data:'\x60\x60\x60'}]},b)
}
export interface SelectionProjectionAlias {
  readonly raw:string
  readonly projected:string
  readonly revision:number
  readonly sourceModel:BlockModel
  matchesRoot(index:number,rawBlock:string,projectedBlock:string):boolean
}
/**
 * Ordered source spans and full immutable parser trees collectively witness
 * only NBSP→ASCII space in ordinary text leaves and contraction of redundant
 * LF between distinct root blocks; also the complete WYS tilde fence spelling
 * with exact unchanged code/info. No trim or replace-all proof, hard break,
 * metadata, table/heading marker normalization, opaque data, or leading/
 * terminal newline change is permitted. Duplicate labels use block ordinal.
 */
export function proveSelectionProjectionAlias(raw:string,projected:string,revision:number,render:RenderAstJson):SelectionProjectionAlias|undefined{
  if(raw===projected||raw.length>MAX_SOURCE||projected.length>raw.length||/[\r\0\uFEFF]/.test(raw+projected))return
  // A cheap filter rejects unrelated losses before invoking Lute. The actual
  // admissibility check below does NOT rely on this collapsed representation.
  const filter=(s:string)=>s.replace(/\u00a0/g,' ').replace(/\n{3,}/g,'\n\n').replace(/^~~~(?!~)/gm,'\x60\x60\x60')
  if(filter(raw)!==filter(projected))return
  const a=buildBlockModel(raw,revision,render,true),b=buildBlockModel(projected,revision,render,true)
  if(!a.ok||!b.ok||a.model.blocks.length!==b.model.blocks.length)return
  const an=blockWitnesses(a.model)!,bn=blockWitnesses(b.model)!,pairs:{raw:string;view:string}[]=[]
  let ai=0,bi=0
  for(let i=0;i<an.length;i++){
    const x=a.model.blocks[i],y=b.model.blocks[i]
    const ag=raw.slice(ai,x.start),bg=projected.slice(bi,y.start)
    if(ag!==bg&&(i===0||!/^\n{3,}$/.test(ag)||!/^\n{2,}$/.test(bg)||bg.length>=ag.length))return
    const old=raw.slice(x.start,x.end),next=projected.slice(y.start,y.end)
    const changed=spaces(old,next)
    if(changed===undefined){
      if(x.protected||y.protected||!x.movable||!y.movable||!fenceAlias(old,next,an[i],bn[i]))return
    }else if(changed){
      if(x.protected||y.protected||!['NodeParagraph','NodeHeading'].includes(x.type)||x.type!==y.type||
        changed!==countNbsp(old)-countNbsp(next)||textProjection(an[i],bn[i])!==changed)return
    }else if(!sameBlockAst(an[i],bn[i]))return
    pairs.push({raw:old,view:next});ai=x.end;bi=y.end
  }
  if(raw.slice(ai)!==projected.slice(bi))return
  return Object.freeze({raw,projected,revision,sourceModel:a.model,matchesRoot(index:number,rawBlock:string,projectedBlock:string){
    const p=pairs[index];return !!p&&p.raw===rawBlock&&p.view===projectedBlock
  }})
}
