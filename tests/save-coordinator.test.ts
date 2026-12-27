import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {BufferDoc} from '../web/BufferDoc'
import {ApiError,type Entry,type Snapshot} from '../web/api'
const {ws,call,read}=vi.hoisted(()=>{
 const ws={tabs:[] as any[],active:undefined as any,sessionBoundary:false,leasesSuspended:false,online:true,
  eventStreamInterrupted:false,eventSessionExpired:false,modal:undefined,closeReview:undefined,
  session:{instanceId:'process-1',ui:{mode:'wysiwyg'},save:{mode:'manual',draftDelayMs:1000,draftMaxWaitMs:5000,idleMs:3000},lease:{heartbeatSeconds:10,ttlSeconds:60}},
  update:vi.fn(),notify:vi.fn(),dialog:vi.fn(),scheduleCatalog:vi.fn(),closingBusy:(d:any)=>d.saving||d.composing||d.renaming||d.recycling}
 return {ws,call:vi.fn(),read:vi.fn()}
})
vi.mock('../web/workspace',()=>({workspace:ws}))
vi.mock('../web/api',async(importOriginal)=>({...await importOriginal<typeof import('../web/api')>(),api:call,readSnapshot:read}))
const file:Entry={docId:'qa',rootId:'qa',path:'qa.md',mtimeNs:'1',size:1,access:'edit'}
const disk=(text:string,rev:string):Snapshot=>({text,baseRev:rev,access:'edit',drafts:[]})
const deferred=<T>()=>{let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return {resolve,promise}}
let current:Snapshot
const make=()=>{const d=new BufferDoc(file,current);d.lease={token:'qa-lease',epoch:1};ws.tabs=[d];ws.active=d;return d}
const commit=(text:string,rev:string)=>{current=disk(text,rev);return {baseRev:rev,mtimeNs:'2'}}
const reqs=()=>call.mock.calls.filter(([url])=>url.endsWith('/content'))
const queries=()=>call.mock.calls.filter(([url])=>url.startsWith('/operations/'))
const doDraft=(url:string,method:string,body:any)=>url.includes('/drafts/')?{saved:true,editSeq:body.editSeq}:undefined
beforeEach(()=>{
 vi.useFakeTimers();vi.stubGlobal('window',{setTimeout,dispatchEvent:()=>true});vi.stubGlobal('document',{hidden:false})
 current=disk('A','r1');ws.active=undefined;ws.tabs=[];ws.sessionBoundary=false;ws.session.instanceId='process-1'
 call.mockReset();read.mockReset();read.mockImplementation(async()=>current)
})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals()})
describe('shared original save coordinator',()=>{
 it('coalesces concurrent manual saves and waits for latest accepted text',async()=>{
  const started=deferred<void>(),gate=deferred<void>()
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')){
    if(body.text==='B'){started.resolve();await gate.promise;return commit('B','r2')}
    return commit(body.text,'r3')
   }return doDraft(url,method,body)
  })
  const d=make();d.edit('B');const a=d.save();await started.promise
  d.edit('C');const b=d.save();d.edit('D');const c=d.saveLatest()
  expect(reqs()).toHaveLength(1);expect(b).toBe(a)
  gate.resolve();expect(await a).toBe(true);expect(await b).toBe(true);expect(await c).toBe(true)
  expect(reqs().map(r=>r[2].text)).toEqual(['B','D'])
  expect(reqs()[1]![2].baseRev).toBe('r2');expect(d.dirty).toBe(false);expect(current.text).toBe('D')
 })
 it('saveLatest drains an edit that arrived during the first request without another button action',async()=>{
  const started=deferred<void>(),gate=deferred<void>()
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')){
    if(body.text==='B'){started.resolve();await gate.promise;return commit('B','r2')}
    return commit(body.text,'r3')
   }return doDraft(url,method,body)
  })
  const d=make();d.edit('B');const save=d.saveLatest();await started.promise;d.edit('C');gate.resolve()
  expect(await save).toBe(true);expect(reqs().map(r=>r[2].text)).toEqual(['B','C']);expect(d.text).toEqual(current.text)
 })
 it('202 retains one exact ticket, checks its operation and never commits a new request while pending',async()=>{
  let available=false
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))return {pending:true}
   if(url.startsWith('/operations/'))return available?commit('B','r2'):{pending:true}
   return doDraft(url,method,body)
  })
  const d=make();d.edit('B');expect(await d.save()).toBe(false)
  d.edit('C');expect(await d.saveLatest()).toBe(false);expect(d.saveOutcomeUnknown).toBe(true);expect(reqs()).toHaveLength(1)
  const id=reqs()[0]![2].requestId
  expect(new Set(queries().map(r=>r[0]))).toEqual(new Set(['/operations/'+id]))
  available=true;expect(await d.settleForTransition()).toBe(true);expect(d.disk.text).toBe('B')
  expect(d.text).toBe('C');expect(d.dirty).toBe(true);expect(d.saveOutcomeUnknown).toBe(false)
 })
 it('conflict:true operation body is never a successful disk receipt; leave source dirty',async()=>{
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))throw new TypeError('lost response')
   if(url.startsWith('/operations/')){current=disk('External','r9');return {baseRev:'r9',mtimeNs:'3',conflict:true}}
   return doDraft(url,method,body)
  })
  const d=make();d.edit('B');expect(await d.saveLatest()).toBe(false)
  expect(d.text).toBe('B');expect(d.disk.text).toBe('A');expect(d.dirty).toBe(true)
  expect(d.conflict?.text).toBe('External');expect(d.savedAt).toBe(0);expect(reqs()).toHaveLength(1)
 })
 it('dropped response and absent operation never report a successful clean state or write under a new id',async()=>{
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))throw new TypeError('lost response')
   if(url.startsWith('/operations/'))throw new ApiError(404,'missing','UNKNOWN_OPERATION')
   return doDraft(url,method,body)
  })
  const d=make();d.edit('B');expect(await d.save()).toBe(false)
  d.edit('A');expect(d.dirty).toBe(false);expect(await d.saveLatest()).toBe(false);expect(d.saveOutcomeUnknown).toBe(true)
  expect(reqs()).toHaveLength(1);expect(new Set(queries().map(r=>r[0])).size).toBe(1)
 })
 it('explicit retry after verified 404 reuses the exact request identity and original text',async()=>{
  let neverSent=true
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')){if(neverSent){neverSent=false;throw new TypeError('not delivered')}return commit(body.text,'r2')}
   if(url.startsWith('/operations/'))throw new ApiError(404,'missing','UNKNOWN_OPERATION')
   return doDraft(url,method,body)
  })
  const d=make();d.edit('B');expect(await d.save()).toBe(false)
  expect(await d.saveLatest()).toBe(false);expect(reqs()).toHaveLength(1)
  expect(await d.save()).toBe(true);expect(reqs()).toHaveLength(2)
  expect(reqs()[1]![2]).toEqual(reqs()[0]![2]);expect(d.text).toBe(current.text)
 })
 it('a queued ordinary write cannot inherit a different editing grant',async()=>{
  const started=deferred<void>(),gate=deferred<void>()
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')){started.resolve();await gate.promise;return commit(body.text,'r2')}
   return doDraft(url,method,body)
  })
  const d=make();d.edit('B');const first=d.save();await started.promise
  d.edit('C');const queued=d.save();d.lease={token:'replacement-grant',epoch:2}
  gate.resolve()
  expect(await first).toBe(false);expect(await queued).toBe(false)
  expect(reqs()).toHaveLength(1);expect(d.text).toBe('C');expect(d.disk.text).toBe('B')
 })
 it('definitive operation conflict retains reverted editor text for explicit disk review',async()=>{
  let query=0
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))throw new TypeError('uncertain response')
   if(url.startsWith('/operations/')){
    if(++query<=2)return {pending:true}
    current=disk('External','r9');throw new ApiError(409,'conflict','CONFLICT')
   }return doDraft(url,method,body)
  })
  const d=make();d.edit('B');expect(await d.save()).toBe(false)
  d.edit('A');expect(d.dirty).toBe(false);expect(await d.save()).toBe(false)
  expect(d.text).toBe('A');expect(d.disk.text).toBe('A');expect(d.conflict?.text).toBe('External')
  expect(d.saveOutcomeUnknown).toBe(false);expect(await d.saveLatest()).toBe(false)
 })
})
