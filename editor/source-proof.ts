// S4: a source slice proof is only a revision-bound UTF-16 edit witness.
// The planner, not this module or a string label, establishes syntax ownership,
// semantic preservation and protected-context eligibility. Nothing here parses,
// acquires permissions, serializes rich DOM, or addresses bytes on disk.
import type {Confidence,ProtectedSelection,SourceRange} from './edit-context'

export type SourceRevision = Readonly<{
  docId?:string;epoch?:number;sourceRevision?:number;dialect?:string;dirty?:boolean
}>
export type EventSourceSnapshot = Readonly<{
  scope:'event';source:string;token:object;revision?:SourceRevision
}>
// Structurally compatible with AstSourceSnapshot. No separate long-lived AST
// identity; callers pass the same clean, revision-scoped AST snapshot object.
export type SourceSnapshot = EventSourceSnapshot | Readonly<{
  docId:string;sourceRevision:number;source:string;dialect:string;dirty:boolean;epoch?:number
}>
const eventSnapshots=new WeakSet<EventSourceSnapshot>()

// The token is scoped to one synchronous source operation. The optional
// metadata is caller-owned provenance, not a synthesized server revision.
export function createSourceSnapshot(source:string,revision?:SourceRevision):EventSourceSnapshot{
  const token=Object.freeze({})
  const snapshot=Object.freeze({scope:'event' as const,source,token,revision:revision?Object.freeze({docId:revision.docId,epoch:revision.epoch,sourceRevision:revision.sourceRevision,dialect:revision.dialect,dirty:revision.dirty}):undefined})
  eventSnapshots.add(snapshot)
  return snapshot
}

export type RangeEvidence=Readonly<{
  confidence:Confidence;protection:ProtectedSelection;witness:string
}>
export type RangeProof=Readonly<{
  revision:SourceSnapshot;range:SourceRange;before:string
  evidence:Readonly<{confidence:'exact';protection:'clear';witness:string}>
}>
export type SourceEdit=Readonly<{proof:RangeProof;insert:string}>
export type SourceProofFailure='invalidSnapshot'|'dirtySnapshot'|'staleRevision'|'notExact'|
  'protected'|'invalidRange'|'splitSurrogate'|'beforeMismatch'|'invalidProof'|'invalidInsert'|'overlap'
type Failure=Readonly<{ok:false;reason:SourceProofFailure}>
type State=Readonly<{
  source:string;scope:'event'|'ast';token?:object;docId?:string;epoch?:number;sourceRevision?:number;dialect?:string;dirty?:boolean
}>
const fail=(reason:SourceProofFailure):Failure=>({ok:false,reason})
const proofBinding=new WeakMap<RangeProof,State>()
function snapshotState(snapshot:SourceSnapshot):State|Failure{
  if(!snapshot||typeof snapshot.source!=='string')return fail('invalidSnapshot')
  if('scope' in snapshot){
    if(snapshot.scope!=='event'||!eventSnapshots.has(snapshot))return fail('invalidSnapshot')
    if(snapshot.revision?.dirty)return fail('dirtySnapshot')
    const r=snapshot.revision
    return {source:snapshot.source,scope:'event',token:snapshot.token,docId:r?.docId,epoch:r?.epoch,sourceRevision:r?.sourceRevision,dialect:r?.dialect,dirty:r?.dirty}
  }
  if(typeof snapshot.docId!=='string'||!snapshot.docId||!Number.isSafeInteger(snapshot.sourceRevision)||snapshot.sourceRevision<0||
    typeof snapshot.dialect!=='string'||typeof snapshot.dirty!=='boolean')return fail('invalidSnapshot')
  if(snapshot.dirty)return fail('dirtySnapshot')
  return {scope:'ast',source:snapshot.source,docId:snapshot.docId,epoch:snapshot.epoch,sourceRevision:snapshot.sourceRevision,dialect:snapshot.dialect,dirty:snapshot.dirty}
}
function sameState(a:State,b:State){
  return a.source===b.source&&a.scope===b.scope&&a.token===b.token&&a.docId===b.docId&&a.epoch===b.epoch&&
    a.sourceRevision===b.sourceRevision&&a.dialect===b.dialect&&a.dirty===b.dirty
}
const high=(n:number)=>n>=0xd800&&n<=0xdbff
const low=(n:number)=>n>=0xdc00&&n<=0xdfff
const boundary=(text:string,at:number)=>!(at>0&&at<text.length&&high(text.charCodeAt(at-1))&&low(text.charCodeAt(at)))
function checkRange(source:string,range:SourceRange):Failure|undefined{
  if(!range||!Number.isSafeInteger(range.start)||!Number.isSafeInteger(range.end)||
    range.start<0||range.end<range.start||range.end>source.length)return fail('invalidRange')
  if(!boundary(source,range.start)||!boundary(source,range.end))return fail('splitSurrogate')
}
// Do not inject unpaired UTF-16 surrogates. This scans only the new insertion,
// never the rest of a document that may already contain malformed characters.
function validInsert(text:string){
  if(typeof text!=='string')return false
  for(let i=0;i<text.length;i++){
    const c=text.charCodeAt(i)
    if(high(c)){if(!low(text.charCodeAt(++i)))return false}
    else if(low(c))return false
  }
  return true
}

/** Prove exact slicing only after the caller's own structure/guard check. */
export function proveSourceRange(snapshot:SourceSnapshot,range:SourceRange,evidence:RangeEvidence,expectedBefore?:string):
  Readonly<{ok:true;proof:RangeProof}>|Failure{
  const state=snapshotState(snapshot)
  if('ok' in state)return state
  if(evidence?.confidence!=='exact'||typeof evidence.witness!=='string'||!evidence.witness.trim())return fail('notExact')
  if(evidence.protection!=='clear')return fail('protected')
  const invalid=checkRange(state.source,range)
  if(invalid)return invalid
  const before=state.source.slice(range.start,range.end)
  if(expectedBefore!==undefined&&expectedBefore!==before)return fail('beforeMismatch')
  const proof:RangeProof=Object.freeze({revision:snapshot,range:Object.freeze({start:range.start,end:range.end}),before,
    evidence:Object.freeze({confidence:'exact' as const,protection:'clear' as const,witness:evidence.witness})})
  proofBinding.set(proof,state)
  return {ok:true,proof}
}

/** Validate original-coordinate edits together before performing any write.
 * A distinct, even identical-looking snapshot is not the same revision
 * witness. The owner must supply the current snapshot (and live selection
 * guard when executing DOM edits), never a retained stale one after rerender.
 */
export function validateSourceEdits(snapshot:SourceSnapshot,edits:readonly SourceEdit[]):
  Readonly<{ok:true;edits:readonly SourceEdit[]}>|Failure{
  const state=snapshotState(snapshot)
  if('ok' in state)return state
  const checked:SourceEdit[]=[]
  for(const edit of edits){
    const proof=edit?.proof,insert=edit?.insert
    const known=proofBinding.get(proof)
    if(!known)return fail('invalidProof')
    if(proof.revision!==snapshot||!sameState(known,state))return fail('staleRevision')
    const invalid=checkRange(state.source,proof.range)
    if(invalid)return invalid
    if(state.source.slice(proof.range.start,proof.range.end)!==proof.before)return fail('beforeMismatch')
    if(!validInsert(insert))return fail('invalidInsert')
    checked.push(Object.freeze({proof,insert}))
  }
  checked.sort((a,b)=>a.proof.range.start-b.proof.range.start||a.proof.range.end-b.proof.range.end)
  for(let i=1;i<checked.length;i++){
    const a=checked[i-1].proof.range,b=checked[i].proof.range
    // Adjacent insertion + replacement (including sharing the same start)
    // is deterministic. Repeated zero-width insertion at one point is not.
    if(b.start<a.end||a.start===a.end&&b.start===b.end&&a.start===b.start)return fail('overlap')
  }
  return {ok:true,edits:Object.freeze(checked)}
}

export function applySourceEdits(snapshot:SourceSnapshot,edits:readonly SourceEdit[]):Readonly<{ok:true;text:string}>|Failure{
  const checked=validateSourceEdits(snapshot,edits)
  if(!checked.ok)return checked
  if(!checked.edits.length)return {ok:true,text:snapshot.source}
  let at=0
  const parts:string[]=[]
  for(const {proof:{range},insert} of checked.edits){
    parts.push(snapshot.source.slice(at,range.start),insert)
    at=range.end
  }
  parts.push(snapshot.source.slice(at))
  return {ok:true,text:parts.join('')}
}