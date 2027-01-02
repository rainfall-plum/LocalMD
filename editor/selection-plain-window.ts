// E014: ordinary paragraphs previously had an independently bounded path
// even when the general 512-root model was unavailable. Prove the source
// boundaries and local edit, then compare the reassembled *whole* candidate.
// This is not a model-budget increase and never delegates to native editing.
import {blockWitnesses,buildBlockModel,readBlockNodes,sameBlockAst,BLOCK_LIMITS,type BlockModel} from './block-model'
import type {BlockPlan} from './block-transaction'
import type {AstJsonObject,RenderAstJson} from './ast-view'
import {verifiedRowCandidate} from './selection-conversion'
type Edit=Extract<BlockPlan,{kind:'edit'}>
export type PlainWindow=Readonly<{model:BlockModel;rootCount:number;rootOffset:number;offset:number;source:string}>
const authentic=new WeakMap<PlainWindow,readonly AstJsonObject[]>()
const MAX_PLAIN_SOURCE=65536
export function provedPlainWindow(source:string,revision:number,fromRoot:number,toRoot:number,render:RenderAstJson):PlainWindow|undefined{
 if(source.length>MAX_PLAIN_SOURCE||source.includes('\r')||!Number.isSafeInteger(fromRoot)||!Number.isSafeInteger(toRoot)||
    fromRoot<0||toRoot<fromRoot||toRoot-fromRoot>=128)return
 // Restrict to real, independent, single-line paragraphs. No reference
 // definitions, HTML, markers other than basic marks, or nested contexts.
 const spans:{a:number;b:number}[]=[]
 let blank=true,lines=0
 for(let a=0;a<source.length;){
  const lf=source.indexOf('\n',a),b=lf===-1?source.length:lf,line=source.slice(a,b)
  if(++lines>BLOCK_LIMITS.lines||b-a>BLOCK_LIMITS.line)return
  if(!line.trim())blank=true
  else{
   if(!blank||!/^\S(?:[^\r\n]*\S)?$/.test(line)||!/^[\p{L}\p{M}\p{N} *_~,.!?;:，。！？；：、—–'"]+$/u.test(line))return
   spans.push({a,b});blank=false
  }
  a=b+1
 }
 if(spans.length<=BLOCK_LIMITS.blocks||toRoot>=spans.length)return
 const roots=readBlockNodes(source,revision,render)
 if(!roots||roots.length!==spans.length)return
 for(let i=0;i<roots.length;i++){
  const n=roots[i],raw=source.slice(spans[i].a,spans[i].b)
  if(n.Type!=='NodeParagraph')return
  if(i<fromRoot||i>toRoot){
   if(!sameBlockAst(n,{Type:'NodeParagraph',Children:[{Type:'NodeText',Data:raw}]}))return
  }
 }
 const offset=spans[fromRoot].a
 const local=buildBlockModel(source.slice(offset,spans[toRoot].b),revision,render,true)
 if(!local.ok||local.model.blocks.length!==toRoot-fromRoot+1)return
 const wit=blockWitnesses(local.model)
 if(!wit||local.model.blocks.some((b,i)=>b.protected||b.type!=='NodeParagraph'||
   b.start+offset!==spans[fromRoot+i].a||b.end+offset!==spans[fromRoot+i].b||
   !sameBlockAst(wit[i],roots[fromRoot+i])))return
 const result=Object.freeze({model:local.model,rootCount:roots.length,rootOffset:fromRoot,offset,source})
 authentic.set(result,roots);return result
}
// A preview can cheaply exclude a candidate which cannot fit the existing
// whole-document source budget. This is a size check, NOT commit evidence:
// only the actual verifiedRowCandidate may be rebased and parsed globally.
export function plainPlanWithinSourceBudget(w:PlainWindow,local:Edit):boolean{
 if(!authentic.has(w)||local.baseText!==w.model.source||local.baseRevision!==w.model.revision||
    !Number.isSafeInteger(local.start)||!Number.isSafeInteger(local.end)||
    local.start<0||local.end<local.start||local.end>w.model.source.length)return false
 const delta=local.replacement.length-(local.end-local.start)
 return local.expectedText.length===w.model.source.length+delta&&w.source.length+delta<=MAX_PLAIN_SOURCE
}
export function rebasePlainPlan(w:PlainWindow,local:Edit,render:RenderAstJson):Edit|undefined{
 const roots=authentic.get(w),updated=verifiedRowCandidate(local,w.model)
 if(!roots||!updated||updated.length!==w.model.blocks.length||!plainPlanWithinSourceBudget(w,local)||
    local.expectedText!==w.model.source.slice(0,local.start)+local.replacement+w.model.source.slice(local.end))return
 const start=local.start+w.offset,end=local.end+w.offset,next=w.source.slice(0,start)+local.replacement+w.source.slice(end)
 if(next.length>MAX_PLAIN_SOURCE)return
 const after=readBlockNodes(next,w.model.revision,render)
 if(!after||after.length!==roots.length||roots.some((n,i)=>
   !sameBlockAst(i>=w.rootOffset&&i<w.rootOffset+updated.length?updated[i-w.rootOffset]:n,after[i])))return
 return {...local,baseText:w.source,start,end,expectedText:next}
}
