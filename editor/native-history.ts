// S5 bridge metadata for Vditor's *existing* history owner. Patch identities
// belong only to one native Undo instance/generation, never to a source rev.
// No parsing, source serialization, DOM, listeners, timers or persistence here.
import type {EditMode} from './edit-context'

export type NativeHistoryDirection='undo'|'redo'
export type NativeHistoryOrigin='scheduled'|'pending'|'initial'|'explicit'
export type NativeHistoryClassification='seed'|'bookmarkOnlyCandidate'|'projectionChanged'
export type NativeHistoryStep=Readonly<{id:number;instance:number;generation:number;mode:EditMode}>
export type NativeHistoryState=Readonly<{
  instance:number;generation:number;mode:EditMode
  current:NativeHistoryStep|null;nextUndo:NativeHistoryStep|null;nextRedo:NativeHistoryStep|null
  undoDepth:number;redoDepth:number;canUndo:boolean;canRedo:boolean;pending:boolean
}>
export type NativeHistoryAction=Readonly<{id:number;instance:number;generation:number;mode:EditMode;direction:NativeHistoryDirection}>
export type NativeHistoryReceipt=
  | Readonly<{kind:'snapshot';origin:NativeHistoryOrigin;classification:NativeHistoryClassification;before:NativeHistoryState;after:NativeHistoryState;step:NativeHistoryStep}>
  | Readonly<{kind:'apply';phase:'before';direction:NativeHistoryDirection;token:NativeHistoryAction;before:NativeHistoryState}>
  | Readonly<{kind:'apply';phase:'after';direction:NativeHistoryDirection;token:NativeHistoryAction;before:NativeHistoryState;after:NativeHistoryState}>
  | Readonly<{kind:'reset';before:NativeHistoryState;after:NativeHistoryState}>

/** Optional hooks only; installed by the document owner, not a second router.
 * owner is the live internal Vditor object. Check its identity and your epoch.
 * receipt is synchronous, observational, and must never mutate native stacks.
 * allow runs before pending native snapshot settlement. boundary runs only
 * when the existing method has no native step to apply. availability only
 * supplies additional cross-segment icon availability, not mutation rights.
 */
export type NativeHistoryHooks=Readonly<{
  receipt?:(owner:object,receipt:NativeHistoryReceipt)=>void
  allow?:(owner:object,direction:NativeHistoryDirection,state:NativeHistoryState)=>boolean
  boundary?:(owner:object,direction:NativeHistoryDirection,state:NativeHistoryState)=>void
  availability?:(owner:object,state:NativeHistoryState)=>Readonly<{undo?:boolean;redo?:boolean}>|undefined
}>
// Optional *synchronous* command owner hook; only actual list Tab/Shift+Tab
// invokes it. The document owner settles the old pending batch and returns an
// opaque token only for a source/selection it can prove. No callbacks on menu
// commands, empty task Enter, unsupported plans, or no-op boundaries.
export type NativeListHistoryTabHooks=Readonly<{
  before:(owner:object,outdent:boolean)=>object|undefined
  after:(owner:object,token:object,outdent:boolean,changed:boolean)=>void
}>
declare global { interface Window {localNativeHistory?:NativeHistoryHooks;localListHistoryTab?:NativeListHistoryTabHooks} }

let nativeInstances=0
export class NativeHistoryTracker {
  private readonly instance=++nativeInstances
  private generation=0
  private serial=0
  private actions=0
  private steps=new WeakMap<object,NativeHistoryStep>()
  reset(){this.generation++;this.steps=new WeakMap()}
  private step(mode:EditMode,patch:object|undefined):NativeHistoryStep|null{
    if(!patch)return null
    let id=this.steps.get(patch)
    if(!id){id=Object.freeze({id:++this.serial,instance:this.instance,generation:this.generation,mode});this.steps.set(patch,id)}
    return id
  }
  // Only three stack endpoints, not a stack walk or DOM snapshot. A patch is
  // moved between undo/redo by its original array identity; truncated entries
  // are not retained here. Native recordFirstPosition mutates the seed in place
  // and therefore keeps the same native step identity.
  state(mode:EditMode,undo:readonly object[],redo:readonly object[],pending:boolean):NativeHistoryState{
    const undoDepth=Math.max(undo.length-1,0),redoDepth=redo.length
    return Object.freeze({instance:this.instance,generation:this.generation,mode,
      current:this.step(mode,undo.at(-1)),nextUndo:undoDepth?this.step(mode,undo.at(-2)):null,
      nextRedo:this.step(mode,redo.at(-1)),undoDepth,redoDepth,canUndo:undoDepth>0,canRedo:redoDepth>0,pending})
  }
  action(mode:EditMode,direction:NativeHistoryDirection):NativeHistoryAction{
    return Object.freeze({id:++this.actions,instance:this.instance,generation:this.generation,mode,direction})
  }
}

/** A seed or purely native WBR diff is only projection evidence. Other view
 * changes can also produce rich HTML patches. Even the bookmark candidate
 * must NOT be treated as an authored source transaction or assumed equality:
 * the caller reconciles the actual exact Markdown at the existing flush.
 * Use the already-computed native diff, not a fresh full-document conversion.
 */
export function classifyNativeHistoryPush(before:NativeHistoryState,diffs:readonly (readonly [number,string])[]):NativeHistoryClassification{
  if(!before.current)return 'seed'
  let inserted=0,removed=0
  for(const [op,text] of diffs){
    if(!op)continue
    if(text!=='<wbr>')return 'projectionChanged'
    if(op===1)inserted++
    else if(op===-1)removed++
    else return 'projectionChanged'
    if(inserted>1||removed>1)return 'projectionChanged'
  }
  return inserted||removed?'bookmarkOnlyCandidate':'projectionChanged'
}

export const nativeHistoryHooks=()=>typeof window!=='undefined'?window.localNativeHistory:undefined
// Shadow observer failures must not turn a successful native edit into a
// failed edit. A command guard, by contrast, fails closed if it throws.
function hookError(error:unknown){console.error('LocalMD native history hook failed',error)}
export function emitNativeHistory(owner:object,receipt:NativeHistoryReceipt){
  try{nativeHistoryHooks()?.receipt?.(owner,receipt)}catch(error){hookError(error)}
}
export function nativeHistoryAllowed(owner:object,direction:NativeHistoryDirection,state:NativeHistoryState){
  try{return nativeHistoryHooks()?.allow?.(owner,direction,state)!==false}catch(error){hookError(error);return false}
}
export function nativeHistoryBoundary(owner:object,direction:NativeHistoryDirection,state:NativeHistoryState){
  try{nativeHistoryHooks()?.boundary?.(owner,direction,state)}catch(error){hookError(error)}
}
export function nativeHistoryAvailability(owner:object,state:NativeHistoryState){
  try{return nativeHistoryHooks()?.availability?.(owner,state)}catch(error){hookError(error);return undefined}
}
