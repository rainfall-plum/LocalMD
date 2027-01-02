// Source history observes the existing Vditor owner. It neither schedules
// snapshots nor serializes the editor. Unconfirmed batches form barriers.
import {EditHistory,type HistoryState,type HistoryPlan,type HistorySelection} from './edit-history'
import type {NativeHistoryDirection,NativeHistoryReceipt,NativeHistoryStep} from './native-history'
import type {EditMode} from './edit-context'
type Source=Readonly<{source:string;sourceRevision:number;mode:EditMode;epoch:number}>
type Snapshot=Extract<NativeHistoryReceipt,{kind:'snapshot'}>
type Apply=Extract<NativeHistoryReceipt,{kind:'apply';phase:'before'}>
const batchId=(step:NativeHistoryStep)=>step.instance+':'+step.generation+':'+step.mode+':'+step.id
const unknown=(mode:EditMode):HistorySelection=>({kind:'unknown',mode})
const sameSelection=(a:HistorySelection,b:HistorySelection)=>a.kind==='source'&&b.kind==='source'&&a.mode===b.mode&&a.anchor===b.anchor&&a.focus===b.focus
type WholeMoveIntent={token:object;expectedSource:string;selection:HistorySelection}

export class HistoryShadow {
 readonly ledger=new EditHistory()
 private before?:{state:HistoryState;selection:HistorySelection;epoch:number;listTab?:object;wholeMove?:WholeMoveIntent}
 private readonly listTabBatches=new Set<string>()
 private readonly wholeMoveBatches=new Set<string>()
 constructor(private readonly restoreListTabCaret?:(selection:HistorySelection,src:Source)=>void,
   private readonly restoreWholeMoveSelection?:(selection:HistorySelection,src:Source)=>void){}
 private push?:Snapshot
 private apply?:{plan?:HistoryPlan;source:Source;receipt:Apply;finished:boolean}
 private domain?:string
 private missedUndo?:{epoch:number;crossed:boolean;shownEpoch?:number}
 state(){return this.domain?this.ledger.state():undefined}
 seed(domain:string|undefined,src:Source){
  this.clearObservation();this.domain=domain;this.missedUndo=undefined
  if(domain)this.ledger.seed(src.source,src.sourceRevision,domain)
 }
 private clearObservation(){
  const plan=this.apply?.plan;if(plan)this.ledger.abort(plan)
  this.before=undefined;this.push=undefined;this.apply=undefined;this.listTabBatches.clear();this.wholeMoveBatches.clear()
 }
 barrier(src:Source,reason:string){
  const current=this.state();this.clearObservation()
  if(!current)return
  if(current.source!==src.source)this.missedUndo={epoch:src.epoch,crossed:false}
  const r=this.ledger.barrier(current,src.source,src.sourceRevision,reason)
  if(!r.ok)this.ledger.seed(src.source,src.sourceRevision,current.domain)
 }
 segment(src:Source){
  const current=this.state();this.clearObservation()
  if(!current)return
  if(current.source!==src.source||current.sourceRevision!==src.sourceRevision){
   this.barrier(src,'unconfirmedNativeBatch');if(this.missedUndo)this.missedUndo.crossed=true;return
  }
  if(this.missedUndo&&this.missedUndo.epoch!==src.epoch)this.missedUndo.crossed=true
  const r=this.ledger.beginSegment(current)
  if(!r.ok)this.ledger.seed(src.source,src.sourceRevision,current.domain)
 }
 captureBefore(src:Source,selection:()=>HistorySelection){
  const state=this.state();if(!state||this.apply)return
  // Only once before a source-changing group. After the first flush its
  // source rev differs; subsequent rapid keystrokes reuse the witness.
  if(state.source!==src.source||state.sourceRevision!==src.sourceRevision)return
  this.before={state,selection:selection(),epoch:src.epoch}
 }
 // Structural Tab marks come only from the actual successful native owner
 // hook, after preceding native typing has been settled.
 captureListTab(src:Source,selection:HistorySelection,token:object):boolean{
  let state=this.state();if(!state||this.apply||this.push||selection.kind!=='source')return false
  if(state.source!==src.source||state.sourceRevision!==src.sourceRevision){
   this.barrier(src,'unconfirmedNativeBatch');state=this.state()
  }
  if(!state||state.source!==src.source||state.sourceRevision!==src.sourceRevision)return false
  this.before={state,selection,epoch:src.epoch,listTab:token};return true
 }
 cancelListTab(token:object){
  if(this.before?.listTab===token)this.before=undefined
 }
 // Only the explicit, independently proved whole-paragraph move may ask
 // native replay to restore a directional range instead of a WBR caret.
 captureWholeMove(src:Source,selection:HistorySelection,token:object,expectedSource:string,after:HistorySelection):boolean{
  const state=this.state()
  if(!state||this.push||this.apply||selection.kind!=='source'||after.kind!=='source'||selection.anchor===selection.focus||
     after.anchor===after.focus||selection.mode!==src.mode||after.mode!==src.mode||
     state.source!==src.source||state.sourceRevision!==src.sourceRevision||expectedSource===src.source)return false
  this.before={state,selection,epoch:src.epoch,wholeMove:{token,expectedSource,selection:after}}
  return true
 }
 cancelWholeMove(token:object){if(this.before?.wholeMove?.token===token)this.before=undefined}
 hasPendingListTab(token?:object){return !!this.push&&!!this.before?.listTab&&(!token||this.before.listTab===token)}
 awaitingApply(){return !!this.apply}
 hasPendingPush(){return !!this.push}
 private finishPush(src:Source,selection:()=>HistorySelection){
  const receipt=this.push,current=this.state();this.push=undefined
  if(!receipt||!current)return
  // Native bookkeeping (including WBR patches) is not a source entry.
  if(current.source===src.source&&current.sourceRevision===src.sourceRevision){this.before=undefined;return}
  if(current.source===src.source){
   const prepared=this.ledger.prepareRecord(current,src.source,{...current,kind:'native',token:receipt.step,batchId:batchId(receipt.step),mode:src.mode,beforeSelection:unknown(src.mode),afterSelection:unknown(src.mode)})
   this.before=undefined
   if(!prepared.ok||!this.ledger.commit(prepared.plan,src.source,src.sourceRevision).ok)this.barrier(src,'unconfirmedNativeBatch')
   return
  }
  const before=this.before;this.before=undefined
  if(!before||before.epoch!==src.epoch||before.state.stateId!==current.stateId||
     before.state.segment!==current.segment||before.state.sourceRevision!==current.sourceRevision||
     receipt.after.mode!==src.mode){this.barrier(src,'unknownSelection');return}
  let observed=selection()
  const whole=before.wholeMove&&src.source===before.wholeMove.expectedSource&&src.sourceRevision===current.sourceRevision+1?before.wholeMove:undefined
  // Some native snapshots rewrite selection bookkeeping. Repair only this
  // exact known command's range before recording its observed after-state.
  if(whole&&!sameSelection(observed,whole.selection)){
   this.restoreWholeMoveSelection?.(whole.selection,src)
   observed=selection()
   // The exact detached AND live target was already proved before the
   // synchronous explicit mark; only native WBR bookkeeping can alter the
   // range here. Keep its verified directional witness for replay when the
   // view has lost focus, rather than recording a spurious caret/unknown.
   if(!sameSelection(observed,whole.selection))observed=whole.selection
  }
  const result=this.ledger.prepareRecord(current,src.source,{...current,kind:'native',token:receipt.step,mode:src.mode,batchId:batchId(receipt.step),
   beforeSelection:before.selection,afterSelection:observed})
  if(!result.ok){this.barrier(src,result.reason);return}
  const commit=this.ledger.commit(result.plan,src.source,src.sourceRevision)
  if(!commit.ok){this.ledger.abort(result.plan);this.barrier(src,commit.reason)}
  else if(before.listTab){this.listTabBatches.add(batchId(receipt.step));while(this.listTabBatches.size>50)this.listTabBatches.delete(this.listTabBatches.values().next().value!)}
  else if(whole&&sameSelection(observed,whole.selection)){
   this.wholeMoveBatches.add(batchId(receipt.step));while(this.wholeMoveBatches.size>50)this.wholeMoveBatches.delete(this.wholeMoveBatches.values().next().value!)
  }
 }
 private finishApply(src:Source){
  const a=this.apply,current=this.state()
  if(!a?.finished||!current)return
  this.apply=undefined;this.before=undefined;this.push=undefined
  if(a.source.epoch!==src.epoch||a.source.mode!==src.mode){
   if(a.plan)this.ledger.abort(a.plan)
   this.barrier(src,'staleNativeReplay');return
  }
  if(!a.plan){if(current.source!==src.source||current.sourceRevision!==src.sourceRevision)this.barrier(src,'unconfirmedNativeReplay');return}
  const commit=this.ledger.commit(a.plan,src.source,src.sourceRevision)
  if(!commit.ok){this.ledger.abort(a.plan);this.barrier(src,commit.reason)}
  else if(a.plan.native&&typeof a.plan.native.batchId==='string'){
   if(this.listTabBatches.has(a.plan.native.batchId))this.restoreListTabCaret?.(a.plan.selection,src)
   else if(this.wholeMoveBatches.has(a.plan.native.batchId))this.restoreWholeMoveSelection?.(a.plan.selection,src)
  }
 }
 flush(src:Source,selection:()=>HistorySelection){
  // Called only from the existing canonical source flush. A native apply
  // may trigger a synchronous input BEFORE its after receipt (SV).
  if(this.apply){if(this.apply.finished)this.finishApply(src);return}
  if(this.push)this.finishPush(src,selection)
 }
 receipt(receipt:NativeHistoryReceipt,src:Source,selection:()=>HistorySelection){
  const current=this.state();if(!current)return
  if(receipt.kind==='reset'){this.barrier(src,'nativeReset');return}
  if(receipt.kind==='snapshot'){
   if(receipt.classification==='seed')return
   if(this.apply){this.barrier(src,'unconfirmedNativeReplay');return}
   // Scheduled input already flushed before the native accepted push. On an
   // explicit after-mutation push the next existing flush is authoritative.
   if(this.push&&current.source!==src.source){this.barrier(src,'multipleUnconfirmedPushes');return}
   this.push=receipt
   if(receipt.origin==='scheduled'||receipt.origin==='pending')this.finishPush(src,selection)
   else if(receipt.classification==='bookmarkOnlyCandidate'&&current.source===src.source&&current.sourceRevision===src.sourceRevision)this.push=undefined
   return
  }
  if(receipt.phase==='before'){
   if(this.push)this.finishPush(src,selection)
   const state=this.state();if(!state)return
   if(this.apply||state.source!==src.source||state.sourceRevision!==src.sourceRevision)this.barrier(src,'unconfirmedNativeBatch')
   const same=this.state();if(!same)return
   const step=receipt.direction==='undo'?receipt.before.current:receipt.before.nextRedo
   const replay=step?{...same,token:receipt.token,mode:src.mode,direction:receipt.direction,batchId:batchId(step)}:undefined
   const prepared=replay?(receipt.direction==='undo'?this.ledger.prepareUndo(same,replay):this.ledger.prepareRedo(same,replay)):undefined
   this.before=undefined
   this.apply={source:src,receipt,plan:prepared?.ok?prepared.plan:undefined,finished:false}
   return
  }
  const a=this.apply
  if(!a||a.receipt.token!==receipt.token){this.barrier(src,'unconfirmedNativeReplay');return}
  a.finished=true
  // Native SV sets its exact value before synchronous input. If source
  // changed (or native operation is known no-op), we can conclude now;
  // otherwise await the existing afterRender canonical flush.
  if(src.source!==a.source.source||src.sourceRevision!==a.source.sourceRevision)this.finishApply(src)
 }
 // Inform once per mount about an actually unrecorded source change that
 // precedes this mount. A fresh document, ordinary stack bottom, no-op,
 // expired authority and a same-mount native boundary remain silent.
 missedCrossUndo(src:Source):boolean{
  const s=this.state(),missed=this.missedUndo
  if(!s||s.canUndo||s.source!==src.source||s.sourceRevision!==src.sourceRevision||!missed?.crossed||missed.shownEpoch===src.epoch)return false
  missed.shownEpoch=src.epoch;return true
 }
 recordHostToc(before:Source,after:Source,actual:HistorySelection):boolean{
  const current=this.state()
  if(!current||this.push||this.apply||current.source!==before.source||current.sourceRevision!==before.sourceRevision||before.source===after.source)return false
  // The settings command explicitly lands in split preview at source
  // offset zero. A known old caret keeps its exact source coordinates;
  // modal focus otherwise chooses the beginning of the document.
  const prior:HistorySelection=actual.kind==='source'?{...actual,mode:'sv'}:{kind:'source',mode:'sv',anchor:0,focus:0}
  const target:HistorySelection={kind:'source',mode:'sv',anchor:0,focus:0}
  const prepared=this.ledger.prepareRecord(current,after.source,{...current,kind:'command',token:{},mode:'sv',beforeSelection:prior,afterSelection:target})
  if(!prepared.ok)return false
  const result=this.ledger.commit(prepared.plan,after.source,after.sourceRevision)
  if(!result.ok){this.ledger.abort(prepared.plan);return false}
  this.segment(after);return true
 }
 prepare(direction:NativeHistoryDirection,src:Source){
  const current=this.state()
  if(!current||this.push||this.apply||current.source!==src.source||current.sourceRevision!==src.sourceRevision)return
  return direction==='undo'?this.ledger.prepareUndo(current):this.ledger.prepareRedo(current)
 }
 commitReplay(plan:HistoryPlan,src:Source){
  const r=this.ledger.commit(plan,src.source,src.sourceRevision)
  if(!r.ok){this.ledger.abort(plan);this.barrier(src,r.reason);return false}
  this.segment(src);return true
 }
 abortReplay(plan:HistoryPlan){this.ledger.abort(plan)}
}
