import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {BufferDoc,type PersistenceMode} from '../web/BufferDoc'
import {ApiError,type Draft,type Entry,type Snapshot} from '../web/api'
const {ws,call,read}=vi.hoisted(()=>{
 const ws={tabs:[] as any[],active:undefined as any,sessionBoundary:false,leasesSuspended:false,online:true,
  eventStreamInterrupted:false,eventSessionExpired:false,modal:undefined,closeReview:undefined,
  session:{instanceId:'test-instance',ui:{mode:'sv'},save:{mode:'manual',draftDelayMs:1000,draftMaxWaitMs:5000,idleMs:3000}},
  update:vi.fn(),notify:vi.fn(),dialog:vi.fn(),scheduleCatalog:vi.fn()}
 return {ws,call:vi.fn(),read:vi.fn()}
})
vi.mock('../web/workspace',()=>({workspace:ws}))
vi.mock('../web/api',async(importOriginal)=>({...await importOriginal<typeof import('../web/api')>(),api:call,readSnapshot:read}))
const file:Entry={docId:'qa',rootId:'qa',path:'qa.md',mtimeNs:'1',size:4,access:'edit'}
const row=(kind:Draft['kind']='draft',branch='selected',seq=3,text='A'):Draft=>({
 branch,kind,editSeq:seq,text,baseText:'old text',baseRev:'r0',updatedAt:100
})
const receipt={baseRev:'r1',mtimeNs:'1',unchanged:true}
const deferred=<T>()=>{let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return{resolve,promise}}
const requests=()=>call.mock.calls.filter(([url])=>url.endsWith('/content'))
const queries=()=>call.mock.calls.filter(([url])=>url.startsWith('/operations/'))
let current:Snapshot
const start=(mode:PersistenceMode='draft',selected=row())=>{
 current={text:'A',baseRev:'r1',access:'edit',drafts:[selected,row('draft','other')]}
 const d=new BufferDoc(file,current,false,mode);d.lease={token:'owner',epoch:1}
 ws.tabs=[d];ws.active=d;d.restore(selected);return d
}
const clean=(selected:Draft)=>{current={...current,drafts:current.drafts.filter(d=>d.branch!==selected.branch||d.editSeq>selected.editSeq)};return receipt}
beforeEach(()=>{
 vi.useFakeTimers();vi.stubGlobal('window',{setTimeout,dispatchEvent:()=>true});vi.stubGlobal('document',{hidden:false})
 ws.tabs=[];ws.active=undefined;ws.sessionBoundary=false;ws.session.instanceId='test-instance'
 ws.notify.mockClear();call.mockReset();read.mockReset();read.mockImplementation(async()=>current)
})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals()})
describe('restore equal source, explicitly consume just that durable record',()=>{
 it.each([['draft','draft'],['draft','recovery'],['direct','draft'],['direct','recovery']] as const)('%s policy / %s source',async(mode,kind)=>{
  const selected=row(kind),d=start(mode,selected),branch=d.branch,baseline=d.disk
  expect(d.dirty).toBe(false);expect(d.hasRestoredDraftToClean).toBe(true);expect(branch).not.toBe(selected.branch)
  expect(d.seq).toBe(0);expect(d.checkpointCovered).toBe(true)
  expect(await d.flush()).toBe(true);expect(await d.saveLatest()).toBe(true);expect(await d.save(undefined,false)).toBe(true)
  await vi.advanceTimersByTimeAsync(20000)
  expect(call).not.toHaveBeenCalled()
  call.mockImplementation(async()=>clean(selected))
  expect(await d.save()).toBe(true)
  expect(requests()).toHaveLength(1)
  expect(requests()[0]![2]).toMatchObject({text:'A',baseRev:'r1',branch:selected.branch,editSeq:selected.editSeq,unchangedOnly:true,token:'owner',epoch:1})
  expect(d.branch).toBe(branch);expect(d.seq).toBe(0);expect(d.disk.baseRev).toBe(baseline.baseRev);expect(d.savedAt).toBe(0)
  expect(d.hasRestoredDraftToClean).toBe(false);expect(d.drafts).toEqual([row('draft','other')])
  expect(await d.save()).toBe(true);expect(requests()).toHaveLength(1)
  expect(call.mock.calls.filter(([url])=>url.includes('/drafts/'))).toHaveLength(0)
 })
 it('a higher source sequence survives and is visible, not reported as removed',async()=>{
  const selected=row(),d=start('draft',selected)
  call.mockImplementation(async()=>{current={...current,drafts:[row('draft','selected',4,'newer'),row('draft','other')]};return clean(selected)})
  expect(await d.save()).toBe(true);expect(d.drafts).toEqual(current.drafts)
  expect(d.hasRestoredDraftToClean).toBe(false);expect(ws.notify).toHaveBeenCalledWith('已恢复记录出现更新，已保留新版供核对。',true)
 })
 it('a definitive refusal preserves exact source; a deliberate retry can consume it',async()=>{
  const selected=row('recovery'),d=start('direct',selected);let refused=true
  call.mockImplementation(async()=>{if(refused)throw new ApiError(403,'refused','FORBIDDEN');return clean(selected)})
  expect(await d.save()).toBe(false);expect(d.hasRestoredDraftToClean).toBe(true);expect(d.drafts).toContainEqual(selected)
  refused=false;expect(await d.save()).toBe(true);expect(requests()).toHaveLength(2)
  expect(requests()[0]![2].requestId).not.toBe(requests()[1]![2].requestId)
 })
 it('query failure after true no-op stores the same request ID; no speculative repeat',async()=>{
  const selected=row('recovery'),d=start('direct',selected);let queryReady=false
  call.mockImplementation(async(url)=>{
   if(url.endsWith('/content')){clean(selected);throw new TypeError('response lost')}
   if(url.startsWith('/operations/'))return queryReady?receipt:{pending:true}
  })
  expect(await d.save()).toBe(false);expect(d.saveOutcomeUnknown).toBe(true)
  await vi.advanceTimersByTimeAsync(16000)
  expect(call.mock.calls.filter(([url])=>url.includes('/drafts/'))).toHaveLength(0)
  const id=requests()[0]![2].requestId;queryReady=true;expect(await d.save()).toBe(true)
  expect(requests()).toHaveLength(1);expect(new Set(queries().map(q=>q[0]))).toEqual(new Set(['/operations/'+id]))
  expect(d.saveOutcomeUnknown).toBe(false);expect(d.drafts).toEqual([row('draft','other')])
 })
 it('receipt alone does not prove list removal: lost fresh read retries same operation',async()=>{
  const selected=row(),d=start();let queryReady=false
  call.mockImplementation(async url=>url.endsWith('/content')?clean(selected):queryReady?receipt:{pending:true})
  read.mockRejectedValueOnce(new TypeError('lost fresh GET'))
  expect(await d.save()).toBe(false);expect(d.saveOutcomeUnknown).toBe(true)
  queryReady=true;expect(await d.save()).toBe(true)
  expect(requests()).toHaveLength(1);expect(queries()[0]![0]).toBe('/operations/'+requests()[0]![2].requestId)
 })
 it('malformed unchanged receipt or a list that still has the exact row cannot claim cleanup',async()=>{
  const selected=row(),d=start();let step=0
  call.mockImplementation(async()=>++step===1?{...receipt,unchanged:false}:receipt)
  expect(await d.save()).toBe(false);expect(d.saveOutcomeUnknown).toBe(true)
  expect(await d.save()).toBe(false);expect(d.saveOutcomeUnknown).toBe(true);expect(d.drafts).toContainEqual(selected)
  expect(requests()).toHaveLength(1);expect(ws.notify.mock.calls.some(([m])=>m==='已清理已恢复记录，原文件未改动。')).toBe(false)
 })
 it('strict CAS failure refreshes real external disk and preserves the selected row',async()=>{
  const selected=row(),d=start('draft',selected)
  call.mockImplementation(async()=>{current={...current,text:'external',baseRev:'r9'};throw new ApiError(409,'disk changed','CONFLICT')})
  expect(await d.save()).toBe(false);expect(d.saveOutcomeUnknown).toBe(false)
  expect(d.disk.text).toBe('external');expect(d.drafts).toContainEqual(selected);expect(d.hasRestoredDraftToClean).toBe(false)
 })
 it('lost lease before absent-operation retry cannot reissue source cleanup',async()=>{
  const selected=row(),d=start();call.mockImplementation(async url=>{
   if(url.endsWith('/content'))throw new TypeError('not delivered')
   throw new ApiError(404,'absent','UNKNOWN_OPERATION')
  })
  expect(await d.save()).toBe(false);d.lease={token:'different',epoch:2}
  expect(await d.save()).toBe(false);expect(requests()).toHaveLength(1);expect(d.drafts).toContainEqual(selected)
 })
 it('explicit absent-operation retry under exact authority reuses the entire strict payload',async()=>{
  const selected=row('recovery'),d=start('direct',selected);let delivered=false
  call.mockImplementation(async url=>{
   if(url.endsWith('/content')){if(delivered)return clean(selected);throw new TypeError('not delivered')}
   throw new ApiError(404,'absent','UNKNOWN_OPERATION')
  })
  expect(await d.save()).toBe(false);expect(await d.settleForTransition()).toBe(false);expect(requests()).toHaveLength(1)
  delivered=true;expect(await d.save()).toBe(true);expect(requests()[1]![2]).toEqual(requests()[0]![2])
 })
 it('double save coalesces cleanup; subsequent input belongs to the separate active branch',async()=>{
  const selected=row(),d=start(),started=deferred<void>(),gate=deferred<void>()
  const branch=d.branch
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')){
    if(body.unchangedOnly){started.resolve();await gate.promise;return clean(selected)}
    current={...current,text:body.text,baseRev:'r2'};return {baseRev:'r2',mtimeNs:'2'}
   }
   if(url.includes('/drafts/'))return {saved:true,editSeq:body.editSeq}
  })
  const a=d.save();await started.promise;const b=d.save();expect(b).toBe(a)
  d.edit('B');gate.resolve();expect(await a).toBe(true)
  expect(requests().map(q=>[q[2].branch,q[2].text,!!q[2].unchangedOnly])).toEqual([['selected','A',true],[branch,'B',false]])
  expect(d.text).toBe('B');expect(d.disk.text).toBe('B');expect(d.drafts).toEqual([row('draft','other')])
 })
})
