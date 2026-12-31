// Document-scoped reversible source ledger. This module is deliberately
// independent of DOM, Lute, leases, persistence, and native undo timers.
// The owner must validate its host acceptance/projection before committing.
import type {EditMode} from './edit-context'
import {applySourceEdits,createSourceSnapshot,proveSourceRange,validateSourceEdits,
  type SourceEdit,type SourceSnapshot} from './source-proof'

export type HistoryDomain=string // opaque host-issued generation, never a path/credential
export type HistoryBatchId=number|string
export type HistorySelection=Readonly<
  {kind:'source';mode:EditMode;anchor:number;focus:number}|
  {kind:'unknown';mode:EditMode}
>
type ExactSelection=Extract<HistorySelection,{kind:'source'}>
export type HistoryStamp=Readonly<{domain:HistoryDomain;segment:number;stateId:number;sourceRevision:number}>
export type HistoryState=HistoryStamp & Readonly<{
  source:string;cursor:number;entryCount:number;deltaBytes:number;canUndo:boolean;canRedo:boolean
  barrierReason?:string
}>
export type HistoryReceipt=HistoryStamp & Readonly<{
  kind:'native'|'command';token:object;mode:EditMode;batchId?:HistoryBatchId
  beforeSelection:HistorySelection;afterSelection:HistorySelection
}>
// Replay describes a *real* native undo/redo of the recorded batch. The
// identity is from the ledger BEFORE the native operation; token is new.
export type NativeReplayReceipt=HistoryStamp & Readonly<{
  direction:'undo'|'redo';token:object;mode:EditMode;batchId:HistoryBatchId
}>
export type HistoryNativeBinding=Readonly<{segment:number;mode:EditMode;batchId:HistoryBatchId}>
export type HistoryPlan=Readonly<{
  kind:'record'|'undo'|'redo'|'noOp'
  domain:HistoryDomain;segment:number;expectedStateId:number;sourceRevision:number
  source:string;selection:HistorySelection;native?:HistoryNativeBinding
}>
export type HistoryFailureReason=
  'notSeeded'|'staleState'|'invalidRevision'|'invalidReceipt'|'duplicateReceipt'|
  'unknownSelection'|'invalidSelection'|'deltaBudget'|'sourceProof'|'beforeMismatch'|
  'noUndo'|'noRedo'|'nativeMismatch'|'invalidPlan'|'observedMismatch'|'invalidBarrier'
type Failure=Readonly<{ok:false;reason:HistoryFailureReason}>
export type HistoryResult=Readonly<{ok:true;state:HistoryState}>|Failure
export type HistoryPreparedResult=Readonly<{ok:true;plan:HistoryPlan}>|Failure
export type HistoryVerifiedEdits=Readonly<{snapshot:SourceSnapshot;edits:readonly SourceEdit[]}>
export type HistoryLimits=Readonly<{maxEntries:number;maxDeltaBytes:number;maxRangesPerEntry:number;maxRangesTotal:number}>
// Actual UTF-16 storage of changed slices (old+new) is at most 4 MiB. Range
// metadata also has explicit count limits. One pending proposed delta can
// temporarily add at most 4 MiB before commit evicts old entries. The current source is one string;
// no previous full-document snapshots or DOM references are kept.
export const EDIT_HISTORY_LIMITS:HistoryLimits=Object.freeze({
  maxEntries:50,maxDeltaBytes:4*1024*1024,maxRangesPerEntry:4096,maxRangesTotal:16384
})
type Delta={startBefore:number;startAfter:number;before:Uint16Array;after:Uint16Array}
type Entry={
  beforeStateId:number;afterStateId:number;beforeSelection:ExactSelection;afterSelection:ExactSelection
  deltas:Delta[];bytes:number;native?:HistoryNativeBinding
}
type Pending={
  generation:number;kind:HistoryPlan['kind'];token?:object
  draft?:Omit<Entry,'afterStateId'>;entry?:Entry
}
const fail=(reason:HistoryFailureReason):Failure=>Object.freeze({ok:false,reason})
const validRev=(v:number)=>Number.isSafeInteger(v)&&v>=0
const validMode=(v:unknown):v is EditMode=>v==='wysiwyg'||v==='ir'||v==='sv'
const validToken=(v:unknown):v is object=>v!==null&&(typeof v==='object'||typeof v==='function')
const validBatch=(v:unknown):v is HistoryBatchId=>typeof v==='string'&&v.length>0&&v.length<=256||typeof v==='number'&&Number.isSafeInteger(v)&&v>=0
function sameStamp(a:HistoryStamp,b:HistoryStamp){
  return a.domain===b.domain&&a.segment===b.segment&&a.stateId===b.stateId&&a.sourceRevision===b.sourceRevision
}
const high=(n:number)=>n>=0xd800&&n<=0xdbff
const low=(n:number)=>n>=0xdc00&&n<=0xdfff
const boundary=(s:string,i:number)=>!(i>0&&i<s.length&&high(s.charCodeAt(i-1))&&low(s.charCodeAt(i)))
function validOffset(s:string,i:number){return Number.isSafeInteger(i)&&i>=0&&i<=s.length&&boundary(s,i)}
function selection(s:HistorySelection,text:string,mode:EditMode):HistorySelection|undefined{
  if(!s||s.mode!==mode||!validMode(s.mode))return
  if(s.kind==='unknown')return Object.freeze({kind:'unknown',mode})
  if(s.kind!=='source'||!validOffset(text,s.anchor)||!validOffset(text,s.focus))return
  return Object.freeze({kind:'source',mode,anchor:s.anchor,focus:s.focus})
}
// Explicit copies, not JS substring references that may retain a large
// backing source string. Packed data is private and never exposed to callers.
function pack(s:string){
  const data=new Uint16Array(s.length)
  for(let i=0;i<s.length;i++)data[i]=s.charCodeAt(i)
  return data
}
function unpack(a:Uint16Array){
  const parts:string[]=[]
  for(let i=0;i<a.length;i+=4096)parts.push(String.fromCharCode(...a.subarray(i,i+4096)))
  return parts.join('')
}
type Span={start:number;end:number;insert:string}
function compactSpan(before:string,after:string):{start:number;end:number;endAfter:number}{
  let start=0,a=before.length,b=after.length
  while(start<a&&start<b&&before.charCodeAt(start)===after.charCodeAt(start))start++
  while(!boundary(before,start)||!boundary(after,start))start--
  while(a>start&&b>start&&before.charCodeAt(a-1)===after.charCodeAt(b-1)){a--;b--}
  // If the common suffix started inside a supplementary character, keep
  // the entire pair in the affected slice instead of splitting a surrogate.
  if(!boundary(before,a)||!boundary(after,b)){
    if(a<before.length&&b<after.length){a++;b++}
    else {a=before.length;b=after.length}
  }
  return {start,end:a,endAfter:b}
}
function replay(source:string,deltas:readonly Delta[],direction:'forward'|'inverse',stamp:HistoryStamp):string|undefined{
  const snapshot=createSourceSnapshot(source,{docId:stamp.domain,epoch:stamp.segment,sourceRevision:stamp.sourceRevision})
  const edits:SourceEdit[]=[]
  for(const d of deltas){
    const reverse=direction==='inverse',start=reverse?d.startAfter:d.startBefore
    const before=unpack(reverse?d.after:d.before),insert=unpack(reverse?d.before:d.after)
    const proof=proveSourceRange(snapshot,{start,end:start+before.length},
      {confidence:'exact',protection:'clear',witness:'document history exact recorded delta'},before)
    if(!proof.ok)return
    edits.push({proof:proof.proof,insert})
  }
  const result=applySourceEdits(snapshot,edits)
  return result.ok?result.text:undefined
}
function verifiedSpans(before:HistoryState,after:string,proof:HistoryVerifiedEdits):Span[]|undefined{
  const snap=proof.snapshot
  if(snap.source!==before.source)return
  // Never resurrect a proof from an older equal-text revision. Optional
  // command-provided proof requires explicit revision provenance.
  const rev='scope' in snap?snap.revision?.sourceRevision:snap.sourceRevision
  if(rev!==before.sourceRevision)return
  const checked=validateSourceEdits(snap,proof.edits)
  if(!checked.ok||!checked.edits.length)return
  const result=applySourceEdits(snap,checked.edits)
  if(!result.ok||result.text!==after)return
  const spans:Span[]=[]
  for(const e of checked.edits){
    const {start,end}=e.proof.range
    if(e.proof.before===e.insert)continue
    const prior=spans.at(-1)
    // Adjacent ranges must be joined: two adjacent deletions otherwise
    // become two inverse insertions at the same offset (ambiguous order).
    if(prior&&prior.end===start){prior.end=end;prior.insert+=e.insert}
    else spans.push({start,end,insert:e.insert})
  }
  return spans.length?spans:undefined
}
function createDeltas(current:HistoryState,after:string,limits:HistoryLimits,verified?:HistoryVerifiedEdits):
  {deltas:Delta[];bytes:number}|Failure {
  let spans:Span[]
  if(verified){
    // Bound proof count before sorting/validating it, even if many adjacent
    // edits could eventually collapse to one delta.
    if(!verified.snapshot||!Array.isArray(verified.edits))return fail('sourceProof')
    if(verified.edits.length>limits.maxRangesPerEntry||verified.edits.length>limits.maxRangesTotal)return fail('deltaBudget')
    const found=verifiedSpans(current,after,verified)
    if(!found)return fail('sourceProof')
    spans=found
  }else{
    const {start,end,endAfter}=compactSpan(current.source,after)
    // Check size before materializing potentially very large substrings.
    if(2*(end-start+endAfter-start)>limits.maxDeltaBytes)return fail('deltaBudget')
    spans=[{start,end,insert:after.slice(start,endAfter)}]
  }
  const bytes=spans.reduce((n,e)=>n+2*(e.end-e.start+e.insert.length),0)
  if(bytes>limits.maxDeltaBytes||spans.length>limits.maxRangesPerEntry||spans.length>limits.maxRangesTotal)return fail('deltaBudget')
  let shift=0
  const deltas=spans.map(e=>{
    const d={startBefore:e.start,startAfter:e.start+shift,before:pack(current.source.slice(e.start,e.end)),after:pack(e.insert)}
    shift+=e.insert.length-(e.end-e.start)
    return d
  })
  // Both directions must pass the same UTF-16 range/slice proof. This
  // refuses an edit that could not be reversed without malformed text.
  if(replay(current.source,deltas,'forward',current)!==after||replay(after,deltas,'inverse',current)!==current.source)return fail('sourceProof')
  return {deltas,bytes}
}

/** One synchronous ledger per document editing domain. The returned state
 * object itself is the current-state capability; a structurally equal copy
 * does not authorize a new plan. Prepare creates a disposable private plan
 * witness, never changes text, cursor, entries, or native history. */
export class EditHistory {
  private current?:HistoryState
  private entries:Entry[]=[]
  private cursor=0
  private bytes=0
  private rangeCount=0
  private id=0
  private generation=0
  private pending=new WeakMap<HistoryPlan,Pending>()
  private pendingTokens=new WeakSet<object>()
  private pendingToken?:object
  private consumed=new WeakSet<object>()
  private readonly limits:HistoryLimits
  constructor(limits:Partial<HistoryLimits>={}){
    const merged={...EDIT_HISTORY_LIMITS,...limits}
    for(const k of Object.keys(EDIT_HISTORY_LIMITS) as (keyof HistoryLimits)[]){
      if(!Number.isSafeInteger(merged[k])||merged[k]<1)throw new RangeError('Invalid history limit: '+k)
    }
    // Hard ceilings: callers may lower the bounded history, never disable it.
    this.limits=Object.freeze({
      maxEntries:Math.min(merged.maxEntries,EDIT_HISTORY_LIMITS.maxEntries),
      maxDeltaBytes:Math.min(merged.maxDeltaBytes,EDIT_HISTORY_LIMITS.maxDeltaBytes),
      maxRangesPerEntry:Math.min(merged.maxRangesPerEntry,EDIT_HISTORY_LIMITS.maxRangesPerEntry),
      maxRangesTotal:Math.min(merged.maxRangesTotal,EDIT_HISTORY_LIMITS.maxRangesTotal)
    })
  }
  state(){return this.current}
  private freshId(){return ++this.id}
  private invalidatePending(){
    this.generation++
    if(this.pendingToken)this.consumed.add(this.pendingToken)
    this.pendingToken=undefined
    this.pending=new WeakMap()
    this.pendingTokens=new WeakSet()
  }
  private clearEntries(){
    this.entries=[];this.cursor=0;this.bytes=0;this.rangeCount=0
  }
  private publish(domain:HistoryDomain,segment:number,stateId:number,source:string,sourceRevision:number,barrierReason?:string):HistoryState{
    return this.current=Object.freeze({domain,segment,stateId,source,sourceRevision,cursor:this.cursor,
      entryCount:this.entries.length,deltaBytes:this.bytes,canUndo:this.cursor>0,canRedo:this.cursor<this.entries.length,
      ...(barrierReason?{barrierReason}:{})})
  }
  seed(source:string,sourceRevision:number,domain:HistoryDomain):HistoryState{
    if(typeof source!=='string'||!validRev(sourceRevision)||typeof domain!=='string'||!domain||domain.length>512)
      throw new TypeError('Invalid history seed')
    this.invalidatePending();this.clearEntries();this.consumed=new WeakSet()
    return this.publish(domain,0,this.freshId(),source,sourceRevision)
  }
  private checkCurrent(current:HistoryState):Failure|undefined{
    return !this.current?fail('notSeeded'):this.current!==current?fail('staleState'):undefined
  }
  /** Native mount/epoch changed, but canonical source and ledger did not.
   * Older entries remain replayable by the document-level owner only. */
  beginSegment(current:HistoryState):HistoryResult{
    const invalid=this.checkCurrent(current);if(invalid)return invalid
    this.invalidatePending()
    return {ok:true,state:this.publish(current.domain,current.segment+1,current.stateId,current.source,current.sourceRevision,current.barrierReason)}
  }
  /** A real but unsupported/unproved transition. Do not manufacture a
   * reversible entry or let an older cursor cross this boundary. */
  barrier(current:HistoryState,after:string,sourceRevision:number,reason:string):HistoryResult{
    const invalid=this.checkCurrent(current);if(invalid)return invalid
    if(typeof reason!=='string'||!reason.trim()||reason.length>128||typeof after!=='string')return fail('invalidBarrier')
    if(!validRev(sourceRevision)||sourceRevision<current.sourceRevision||after!==current.source&&sourceRevision===current.sourceRevision)
      return fail('invalidRevision')
    this.invalidatePending();this.clearEntries()
    return {ok:true,state:this.publish(current.domain,current.segment+1,this.freshId(),after,sourceRevision,reason)}
  }
  private receiptError(current:HistoryState,r:HistoryReceipt|NativeReplayReceipt):Failure|undefined{
    if(!r||!sameStamp(current,r)||!validToken(r.token)||!validMode(r.mode))return fail('invalidReceipt')
    if(this.consumed.has(r.token)||this.pendingTokens.has(r.token))return fail('duplicateReceipt')
  }
  private stage(current:HistoryState,kind:HistoryPlan['kind'],source:string,sel:HistorySelection,
    binding:Omit<Pending,'generation'|'kind'>,native?:HistoryNativeBinding):HistoryPreparedResult{
    // Keep at most one prepared target/delta. A later preparation
    // supersedes an earlier one without advancing the ledger.
    this.invalidatePending()
    const plan:HistoryPlan=Object.freeze({kind,domain:current.domain,segment:current.segment,expectedStateId:current.stateId,
      sourceRevision:current.sourceRevision,source,selection:sel,...(native?{native}:{})})
    this.pending.set(plan,{generation:this.generation,kind,...binding})
    if(binding.token){this.pendingToken=binding.token;this.pendingTokens.add(binding.token)}
    return {ok:true,plan}
  }
  prepareRecord(current:HistoryState,after:string,receipt:HistoryReceipt,verified?:HistoryVerifiedEdits):HistoryPreparedResult{
    const invalid=this.checkCurrent(current);if(invalid)return invalid
    const bad=this.receiptError(current,receipt);if(bad)return bad
    if(typeof after!=='string'||(receipt.kind!=='native'&&receipt.kind!=='command')||
        (receipt.kind==='native'||receipt.batchId!==undefined)&&!validBatch(receipt.batchId))return fail('invalidReceipt')
    const beforeSelection=selection(receipt.beforeSelection,current.source,receipt.mode)
    const afterSelection=selection(receipt.afterSelection,after,receipt.mode)
    if(!beforeSelection||!afterSelection)return fail('invalidSelection')
    const token=receipt.token
    if(after===current.source)return this.stage(current,'noOp',after,afterSelection,{token})
    if(beforeSelection.kind!=='source'||afterSelection.kind!=='source')return fail('unknownSelection')
    const native=receipt.batchId!==undefined?Object.freeze({segment:current.segment,mode:receipt.mode,batchId:receipt.batchId}):undefined
    if(native&&this.entries.some(e=>e.native?.segment===native.segment&&e.native.mode===native.mode&&e.native.batchId===native.batchId))
      return fail('duplicateReceipt')
    const delta=createDeltas(current,after,this.limits,verified)
    if('ok' in delta)return delta
    return this.stage(current,'record',after,afterSelection,{token,draft:{beforeStateId:current.stateId,beforeSelection,afterSelection,
      deltas:delta.deltas,bytes:delta.bytes,native}},native)
  }
  private prepareReplay(current:HistoryState,direction:'undo'|'redo',receipt?:NativeReplayReceipt):HistoryPreparedResult{
    const invalid=this.checkCurrent(current);if(invalid)return invalid
    const inverse=direction==='undo'
    const entry=this.entries[inverse?this.cursor-1:this.cursor]
    if(!entry)return fail(inverse?'noUndo':'noRedo')
    if(current.stateId!==(inverse?entry.afterStateId:entry.beforeStateId))return fail('staleState')
    let token:object|undefined
    if(receipt){
      const bad=this.receiptError(current,receipt);if(bad)return bad
      const n=entry.native
      if(!n||receipt.direction!==direction||!validBatch(receipt.batchId)||current.segment!==n.segment||
        receipt.segment!==n.segment||receipt.mode!==n.mode||receipt.batchId!==n.batchId)return fail('nativeMismatch')
      token=receipt.token
    }
    const target=replay(current.source,entry.deltas,inverse?'inverse':'forward',current)
    if(target===undefined)return fail('beforeMismatch')
    const sel=inverse?entry.beforeSelection:entry.afterSelection
    if(!selection(sel,target,sel.mode))return fail('invalidSelection')
    return this.stage(current,direction,target,sel,{entry,token},entry.native)
  }
  prepareUndo(current:HistoryState,receipt?:NativeReplayReceipt){return this.prepareReplay(current,'undo',receipt)}
  prepareRedo(current:HistoryState,receipt?:NativeReplayReceipt){return this.prepareReplay(current,'redo',receipt)}
  private consume(plan:HistoryPlan):Pending|undefined{
    const bound=this.pending.get(plan)
    if(!bound)return
    this.pending.delete(plan)
    if(bound.token){this.pendingTokens.delete(bound.token);this.consumed.add(bound.token)}
    this.pendingToken=undefined
    return bound
  }
  abort(plan:HistoryPlan):boolean{return !!this.consume(plan)}
  private drop(entries:Entry[]){
    for(const e of entries){this.bytes-=e.bytes;this.rangeCount-=e.deltas.length}
  }
  /** A successful non-source edit starts a new branch, without inventing
   * a source delta, state ID, dirty revision or new document snapshot. */
  discardRedo(){
    const cur=this.current
    if(!cur||this.cursor===this.entries.length)return
    this.invalidatePending();this.drop(this.entries.splice(this.cursor))
    this.publish(cur.domain,cur.segment,cur.stateId,cur.source,cur.sourceRevision,cur.barrierReason)
  }
  /** A commit receipt is supplied only AFTER observed exact host/projection
   * success. A failed or aborted attempt consumes its plan (and receipt
   * token); it cannot be retried against a different state. */
  commit(plan:HistoryPlan,observedSource:string,newSourceRevision:number):HistoryResult{
    const bound=this.consume(plan),cur=this.current
    if(!bound||!cur||bound.generation!==this.generation||plan.domain!==cur.domain||plan.segment!==cur.segment||
      plan.expectedStateId!==cur.stateId||plan.sourceRevision!==cur.sourceRevision)return fail('invalidPlan')
    if(observedSource!==plan.source)return fail('observedMismatch')
    if(!validRev(newSourceRevision)||newSourceRevision<cur.sourceRevision||observedSource!==cur.source&&newSourceRevision===cur.sourceRevision)
      return fail('invalidRevision')
    let id=cur.stateId
    if(bound.kind==='record'){
      const draft=bound.draft!
      if(replay(cur.source,draft.deltas,'forward',cur)!==observedSource)return fail('beforeMismatch')
      this.drop(this.entries.splice(this.cursor))
      id=this.freshId()
      this.entries.push({...draft,afterStateId:id});this.cursor++
      this.bytes+=draft.bytes;this.rangeCount+=draft.deltas.length
      while(this.entries.length>this.limits.maxEntries||this.bytes>this.limits.maxDeltaBytes||this.rangeCount>this.limits.maxRangesTotal){
        this.drop([this.entries.shift()!]);this.cursor--
      }
    }else if(bound.kind==='undo'||bound.kind==='redo'){
      const inverse=bound.kind==='undo',entry=this.entries[inverse?this.cursor-1:this.cursor]
      if(!entry||entry!==bound.entry||replay(cur.source,entry.deltas,inverse?'inverse':'forward',cur)!==observedSource)return fail('beforeMismatch')
      this.cursor+=inverse?-1:1
      id=inverse?entry.beforeStateId:entry.afterStateId
    }else if(observedSource!==cur.source)return fail('observedMismatch')
    this.invalidatePending()
    return {ok:true,state:this.publish(cur.domain,cur.segment,id,observedSource,newSourceRevision,
      bound.kind==='noOp'?cur.barrierReason:undefined)}
  }
}
