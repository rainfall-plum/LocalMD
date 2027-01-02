// Read-only AST observation for explicit editing commands. Lute RenderJSON
// is a structural description, NOT a lossless AST, source map, or durable ID.
// Keep this separate from DOM selection, persistence and edit permission.
export type AstJson = null | boolean | number | string | readonly AstJson[] | AstJsonObject
export type AstJsonObject = Readonly<{[key:string]:AstJson}>
export type AstSourceSnapshot = Readonly<{
  docId:string
  sourceRevision:number
  source:string
  // Caller-provided identity of the pinned parser version and its settings.
  dialect:string
  // True while this source may not represent the current edit projection.
  dirty:boolean
}>
export type AstNodeView = Readonly<{
  type:string
  // Path and id are revision-local, NOT persistent across edits/documents.
  path:readonly number[]
  id:string
  // Full immutable JSON subtree, including unknown attributes, original
  // Data and the presence/absence of Children. Do not infer source spans.
  raw:AstJsonObject
  children:readonly AstNodeView[]
}>
export type AstView = Readonly<{
  snapshot:AstSourceSnapshot
  root:AstNodeView
  nodeCount:number
  // Exact parser response for legacy structural consumers. It describes
  // the source, but cannot serialize the original Markdown bytes.
  renderedJson:string
}>
export type AstViewReason =
  'dirty'|'invalidSnapshot'|'revisionConflict'|'sourceBudget'|'renderFailed'|
  'jsonBudget'|'invalidJson'|'invalidAst'|'nodeBudget'|'depthBudget'|'valueBudget'|
  'reentrant'|'stale'
export type AstViewResult = Readonly<{kind:'ready';view:AstView}> |
  Readonly<{kind:'unavailable';reason:AstViewReason}>
export type AstViewLimits = Readonly<{
  // String lengths count UTF-16 code units, not on-disk bytes.
  maxSourceLength:number
  maxJsonLength:number
  maxNodes:number
  maxDepth:number
  // Bound unknown nested JSON attributes as well as AST Children.
  maxJsonDepth:number
  maxJsonValues:number
}>
export const AST_VIEW_LIMITS:AstViewLimits=Object.freeze({
  maxSourceLength:128*1024, maxJsonLength:8*1024*1024,
  maxNodes:32768, maxDepth:128, maxJsonDepth:272, maxJsonValues:262144
})
export type RenderAstJson = (source:string)=>string
const fail=(reason:AstViewReason):AstViewResult=>Object.freeze({kind:'unavailable',reason})
const ready=(view:AstView):AstViewResult=>Object.freeze({kind:'ready',view})
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)
function validSnapshot(s:AstSourceSnapshot) {
  return typeof s.docId==='string'&&s.docId.length>0&&Number.isSafeInteger(s.sourceRevision)&&s.sourceRevision>=0&&
    typeof s.source==='string'&&typeof s.dialect==='string'&&s.dialect.length>0&&typeof s.dirty==='boolean'
}
const sameRevision=(a:AstSourceSnapshot,b:AstSourceSnapshot)=>
  a.docId===b.docId&&a.sourceRevision===b.sourceRevision&&a.dialect===b.dialect
const exact=(a:AstSourceSnapshot,b:AstSourceSnapshot)=>sameRevision(a,b)&&a.source===b.source
type MutableView = {type:string;path:readonly number[];id:string;raw:AstJsonObject;children:AstNodeView[]}
// A promoted parser response must be an actual validated observation, not a
// structurally similar object supplied by a command or a local preview.
const validatedViews=new WeakSet<AstView>()

// Validate and freeze all parsed JSON values iteratively: unknown node types
// and attribute structures must survive intact. JSON text length restricts
// parse allocation; the JSON-level depth/value budgets restrict traversal.
// RenderJSON itself is synchronous; the pre-parse source budget bounds work,
// not a promise to interrupt its execution.
function freezeJson(root:unknown,limits:AstViewLimits):AstViewReason|undefined {
  const stack:[unknown,number][]=[[root,0]]
  let visited=0
  while(stack.length){
    const [value,depth]=stack.pop()!
    if(depth>limits.maxJsonDepth)return 'depthBudget'
    if(++visited>limits.maxJsonValues)return 'valueBudget'
    if(value===null||typeof value==='boolean'||typeof value==='string')continue
    if(typeof value==='number'){
      // JSON.parse can produce Infinity for an exponent beyond JS's range.
      if(!Number.isFinite(value))return 'invalidJson'
      continue
    }
    if(typeof value!=='object')return 'invalidJson'
    const entries=Array.isArray(value)?value:Object.values(value)
    if(entries.length>limits.maxJsonValues-visited-stack.length)return 'valueBudget'
    for(let i=entries.length-1;i>=0;i--)stack.push([entries[i],depth+1])
    Object.freeze(value)
  }
}
function createView(snapshot:AstSourceSnapshot,render:RenderAstJson,limits:AstViewLimits):AstViewResult {
  if(snapshot.source.length>limits.maxSourceLength)return fail('sourceBudget')
  let renderedJson:string
  try{renderedJson=render(snapshot.source)}catch{return fail('renderFailed')}
  if(typeof renderedJson!=='string')return fail('invalidJson')
  if(renderedJson.length>limits.maxJsonLength)return fail('jsonBudget')
  let raw:unknown
  try{raw=JSON.parse(renderedJson)}catch{return fail('invalidJson')}
  if(!object(raw)||!Object.hasOwn(raw,'Type')||raw.Type!=='NodeDocument')return fail('invalidAst')
  const freezeError=freezeJson(raw,limits)
  if(freezeError)return fail(freezeError)
  // Assemble separate read-only view wrappers, keeping a pointer to each
  // already-frozen raw subtree (no deep copy or repeated stringify).
  const work:{raw:unknown;parent?:MutableView;index:number;depth:number}[]=[{raw,index:0,depth:0}]
  const wrappers:MutableView[]=[]
  let root:MutableView|undefined
  while(work.length){
    const item=work.pop()!
    if(item.depth>limits.maxDepth)return fail('depthBudget')
    if(wrappers.length>=limits.maxNodes)return fail('nodeBudget')
    const r=item.raw
    if(!object(r)||!Object.hasOwn(r,'Type')||typeof r.Type!=='string'||!r.Type.length)return fail('invalidAst')
    // The pinned parser omits Children on leaf nodes, or supplies an array.
    // Do not silently discard malformed schema or normalize unknown attrs.
    if(Object.hasOwn(r,'Children')&&!Array.isArray(r.Children))return fail('invalidAst')
    const kids=(r.Children??[]) as unknown[]
    if(kids.length>limits.maxNodes-wrappers.length-1-work.length)return fail('nodeBudget')
    const path=Object.freeze(item.parent?[...item.parent.path,item.index]:[])
    const wrapper:MutableView={path,type:r.Type,id:snapshot.sourceRevision+':'+(path.length?path.join('.'):'root'),
      raw:r as AstJsonObject,children:[]}
    wrappers.push(wrapper)
    if(item.parent)item.parent.children[item.index]=wrapper
    else root=wrapper
    for(let i=kids.length-1;i>=0;i--)work.push({raw:kids[i],parent:wrapper,index:i,depth:item.depth+1})
  }
  for(let i=wrappers.length-1;i>=0;i--){
    Object.freeze(wrappers[i].children)
    Object.freeze(wrappers[i])
  }
  const view=Object.freeze({snapshot,root:root!,nodeCount:wrappers.length,renderedJson})
  validatedViews.add(view)
  return ready(view)
}
type Entry={snapshot:AstSourceSnapshot;result?:AstViewResult}

// An owner instantiates ONE cache for its current document/iframe. Only an
// explicit command calls resolve(); ordinary keys/rendering may peek() but
// never eagerly parse. Both keys and result carry exact source and dialect.
// The caller still checks permissions, projection epoch, live selection and
// revision at execution. A ready AST is never itself permission to edit.
export class AstViewCache {
  private entry?:Entry
  private promoted?:{snapshot:AstSourceSnapshot;renderedJson:string}
  private readonly limits:AstViewLimits
  constructor(limits:Partial<AstViewLimits>={}){
    const merged={...AST_VIEW_LIMITS,...limits}
    for(const key of Object.keys(AST_VIEW_LIMITS) as (keyof AstViewLimits)[]){
      if(!Number.isSafeInteger(merged[key])||merged[key]<1)throw new RangeError('Invalid AST view limit: '+key)
    }
    this.limits=Object.freeze(merged)
  }
  invalidate(){this.entry=undefined;this.promoted=undefined}
  // Called only by a successfully committed, owner-checked command. Store the
  // already validated complete parser response, not its old revision wrappers.
  // Rebuild the view lazily on the next explicit resolve, preserving all bounds.
  promoteVerified(snapshot:AstSourceSnapshot,observation:AstView):boolean {
    if(this.entry||this.promoted||!validSnapshot(snapshot)||snapshot.dirty||!validatedViews.has(observation)||
      observation.snapshot.dirty||observation.snapshot.docId!==snapshot.docId||observation.snapshot.dialect!==snapshot.dialect||
      observation.snapshot.source!==snapshot.source||
      observation.snapshot.sourceRevision+1!==snapshot.sourceRevision||
      snapshot.source.length>this.limits.maxSourceLength||observation.renderedJson.length>this.limits.maxJsonLength)return false
    this.promoted={snapshot:Object.freeze({...snapshot}),renderedJson:observation.renderedJson}
    return true
  }
  // This method never calls RenderJSON, even on a cache miss or dirty input.
  peek(snapshot:AstSourceSnapshot):AstView|undefined {
    if(!validSnapshot(snapshot)||snapshot.dirty)return
    const entry=this.entry
    if(entry?.result?.kind==='ready'&&exact(entry.snapshot,snapshot))return entry.result.view
  }
  resolve(snapshot:AstSourceSnapshot,render:RenderAstJson,retryParserFailure=false):AstViewResult {
    if(!validSnapshot(snapshot)){this.invalidate();return fail('invalidSnapshot')}
    if(snapshot.dirty){this.invalidate();return fail('dirty')}
    const promoted=this.promoted
    if(promoted?.snapshot.docId===snapshot.docId){
      if(promoted.snapshot.sourceRevision>snapshot.sourceRevision)return fail('stale')
      if(promoted.snapshot.sourceRevision===snapshot.sourceRevision&&promoted.snapshot.source!==snapshot.source){
        const result=fail('revisionConflict')
        this.promoted=undefined;this.entry={snapshot:promoted.snapshot,result}
        return result
      }
    }
    const previous=this.entry
    if(previous&&previous.snapshot.docId===snapshot.docId&&previous.snapshot.sourceRevision>snapshot.sourceRevision)
      return fail('stale')
    if(previous&&previous.snapshot.docId===snapshot.docId&&previous.snapshot.sourceRevision===snapshot.sourceRevision){
      // A parser dialect change does not authorize new canonical text under
      // an old source revision. Poison the revision on even a cross-dialect
      // conflict until a fresh revision or explicit invalidation.
      if(previous.snapshot.source!==snapshot.source||previous.result?.kind==='unavailable'&&previous.result.reason==='revisionConflict'){
        const result=fail('revisionConflict')
        this.entry={snapshot:previous.snapshot,result}
        return result
      }
      if(sameRevision(previous.snapshot,snapshot)){
        // Block controls formerly retried failed parser observations on every
        // fresh gesture. Share successful views without changing that policy.
        // Reentrant or revision-contract failures are never retried here.
        const prior=previous.result
        if(!retryParserFailure||!prior||prior.kind==='ready'||
          !['renderFailed','jsonBudget','invalidJson','invalidAst','nodeBudget','depthBudget','valueBudget'].includes(prior.reason))
          return prior??fail('reentrant')
      }
    }
    // Drop the old view even when the new parser invocation fails. A failed
    // result is cached for the exact snapshot; explicit invalidate may retry.
    if(snapshot.source.length>this.limits.maxSourceLength){this.invalidate();return fail('sourceBudget')}
    const frozen=Object.freeze({docId:snapshot.docId,sourceRevision:snapshot.sourceRevision,source:snapshot.source,
      dialect:snapshot.dialect,dirty:false})
    const entry:Entry={snapshot:frozen}
    this.entry=entry
    this.promoted=undefined
    const result=createView(frozen,promoted&&exact(promoted.snapshot,frozen)?()=>promoted.renderedJson:render,this.limits)
    // A custom renderer callback must not resurrect an invalidated/replaced
    // entry or publish a view after the owner changed revisions.
    if(this.entry!==entry)return fail('stale')
    entry.result=result
    return result
  }
}

type CommandRenderOutcome = {kind:'value';value:string}|{kind:'error';error:unknown}
function replayOutcome(outcome:CommandRenderOutcome):string {
  if(outcome.kind==='error')throw outcome.error
  return outcome.value
}

// Per synchronous explicit command, reuse only the authoritative prior
// source. Candidate edits, probes and historical baselines go to the original
// parser untouched. This is not a command/permission guard: the host must
// still reject editing from dirty, stale, blocked or composing projections.
export function createCommandAstRenderer(cache:AstViewCache,snapshot:AstSourceSnapshot,render:RenderAstJson):RenderAstJson {
  const prior=Object.freeze({...snapshot})
  let outcome:CommandRenderOutcome|undefined
  const renderPrior=(source:string):string=>{
    if(outcome)return replayOutcome(outcome)
    try{
      const value=render(source)
      outcome={kind:'value',value}
      return value
    }catch(error){
      outcome={kind:'error',error}
      throw error
    }
  }
  return source=>{
    if(source!==prior.source||prior.dirty)return render(source)
    if(outcome)return replayOutcome(outcome)
    const result=cache.resolve(prior,renderPrior)
    if(result.kind==='ready'){
      outcome={kind:'value',value:result.view.renderedJson}
      return outcome.value
    }
    // The cache may decline an otherwise valid legacy explicit operation
    // (including headings over its small cache budget), reject an unknown
    // JSON schema, or remember a failed parse from an earlier command.
    // Reuse the actual raw return/exception if already attempted; do not
    // change the old command's own independent validation.
    switch(result.reason){
      case 'sourceBudget':case 'jsonBudget':case 'nodeBudget':case 'depthBudget':case 'valueBudget':
      case 'invalidJson':case 'invalidAst':case 'renderFailed':
        return renderPrior(source)
      default:
        // These are owner/revision contract failures, not parser limitations.
        // Do not silently treat conflicting or stale evidence as current.
        outcome={kind:'error',error:new Error('AST command snapshot unavailable: '+result.reason)}
        return replayOutcome(outcome)
    }
  }
}
