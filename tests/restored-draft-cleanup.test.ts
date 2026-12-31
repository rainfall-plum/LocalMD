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
 it.each(['unchanged','disk','sibling'] as const)('revalidates the proof snapshot without hiding a concurrent %s change',async(change)=>{
  const selected=row(),d=start('direct',selected)
  call.mockImplementation(async()=>clean(selected))
  let proof:Snapshot|undefined
  read.mockImplementation(async(_url,prior?:Snapshot)=>{
   if(!proof){proof=current;return proof}
   expect(prior).toBe(proof) // used only as the If-None-Match candidate
   if(change==='disk')current={...current,baseRev:'r2',text:'external revision'}
   if(change==='sibling')current={...current,drafts:[...current.drafts,row('recovery','new sibling',7)]}
   return current
  })
  expect(await d.save()).toBe(true)
  expect(read).toHaveBeenCalledTimes(2);expect(requests()).toHaveLength(1)
  expect(d.disk.baseRev).toBe(current.baseRev);expect(d.text).toBe(current.text);expect(d.drafts).toEqual(current.drafts)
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

 const activeCheckpoint=async(d:BufferDoc)=>{
  d.edit('B');expect(await d.flush()).toBe(true)
  expect(d.draftSeq).toBe(1);expect(current.drafts).toContainEqual({...row('draft',d.branch,1,'B'),baseText:'A',baseRev:'r1'})
 }
 const simulateDraft=(branch:string,url:string,method:string,body:any)=>{
  if(!url.includes('/drafts/'))return undefined
  expect(url).toBe('/docs/qa/drafts/'+branch)
  if(method==='PUT'){
   current={...current,drafts:[...current.drafts.filter(d=>d.branch!==branch),{...row('draft',branch,body.editSeq,body.text),baseText:body.baseText,baseRev:body.baseRev}]}
   return {saved:true,editSeq:body.editSeq}
  }
  expect(method).toBe('DELETE')
  if(current.drafts.some(d=>d.branch===branch&&d.editSeq>body.editSeq))throw new ApiError(409,'newer draft','DRAFT_CHANGED')
  current={...current,drafts:current.drafts.filter(d=>d.branch!==branch||d.editSeq>body.editSeq)}
  return {deleted:true}
 }
 it('undoing a checkpointed active edit before explicit equal cleanup drains the active branch too',async()=>{
  const selected=row(),d=start(),active=d.branch
  call.mockImplementation(async(url,method,body)=>url.endsWith('/content')?clean(selected):simulateDraft(active,url,method,body))
  await activeCheckpoint(d);d.edit('A')
  expect(d.draftSeq).toBe(1);expect(d.seq).toBe(2);expect(d.hasRestoredDraftToClean).toBe(true)
  expect(await d.save()).toBe(true);expect(d.checkpointCovered).toBe(true)
  expect(current.drafts).toEqual([row('draft','other')])
  expect(call.mock.calls.map(([url,m,b])=>[url,m,b.editSeq])).toEqual([
   ['/docs/qa/drafts/'+active,'PUT',1],['/docs/qa/drafts/'+active,'DELETE',1],['/docs/qa/content','PUT',3]
  ])
  expect(requests()[0]![2]).toMatchObject({branch:'selected',unchangedOnly:true})
 })
 it('activity clean-checkpoint failure must not consume the independent restored source',async()=>{
  const selected=row(),d=start(),active=d.branch;let refused=true
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))return clean(selected)
   if(method==='DELETE'&&refused)throw new ApiError(503,'temporary failure','BUSY')
   return simulateDraft(active,url,method,body)
  })
  await activeCheckpoint(d);d.edit('A');const before=current.drafts.slice()
  expect(await d.save()).toBe(false);expect(requests()).toHaveLength(0);expect(current.drafts).toEqual(before)
  expect(d.hasRestoredDraftToClean).toBe(true);expect(d.draftError).not.toBe('')
  refused=false;expect(await d.save()).toBe(true);expect(current.drafts).toEqual([row('draft','other')]);expect(d.draftError).toBe('')
 })
 it.each([2,4])('activity cleanup never deletes concurrent active seq %i or another branch',async(newSeq)=>{
  const selected=row(),d=start(),active=d.branch
  call.mockImplementation(async(url,method,body)=>url.endsWith('/content')?clean(selected):simulateDraft(active,url,method,body))
  await activeCheckpoint(d);d.edit('A')
  current={...current,drafts:current.drafts.map(x=>x.branch===active?row('draft',active,newSeq,'newer-active-edit'):x)}
  expect(await d.save()).toBe(false)
  expect(current.drafts).toEqual([selected,row('draft','other'),row('draft',active,newSeq,'newer-active-edit')])
  const deletion=call.mock.calls.find(([url,m])=>url.includes('/drafts/')&&m==='DELETE')
  expect(deletion?.[2].editSeq).toBe(1)
  await vi.advanceTimersByTimeAsync(1500)
  const limits=call.mock.calls.filter(([url,m])=>url.includes('/drafts/')&&m==='DELETE').map(q=>q[2].editSeq)
  expect(limits.length).toBeGreaterThan(1);expect(new Set(limits)).toEqual(new Set([1]))
  expect(current.drafts).toContainEqual(row('draft',active,newSeq,'newer-active-edit'))
  expect(requests()).toHaveLength(0);expect(d.hasRestoredDraftToClean).toBe(true);expect(d.draftError).not.toBe('')
 })
 it('typing, checkpointing and returning to clean during origin no-op re-arms the active cleanup',async()=>{
  const selected=row(),d=start(),active=d.branch,started=deferred<void>(),gate=deferred<void>()
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')){started.resolve();await gate.promise;return clean(selected)}
   return simulateDraft(active,url,method,body)
  })
  const saving=d.save();await started.promise
  await activeCheckpoint(d);d.edit('A')
  gate.resolve();expect(await saving).toBe(true)
  await vi.advanceTimersByTimeAsync(1500)
  expect(current.drafts).toEqual([row('draft','other')]);expect(d.checkpointCovered).toBe(true)
 })
 it('new input and undo while active DELETE is in flight cannot retire the old origin under the newer seq',async()=>{
  const selected=row(),d=start(),active=d.branch,started=deferred<void>(),gate=deferred<void>()
  let held=false
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))return clean(selected)
   if(method==='DELETE'&&!held){held=true;started.resolve();await gate.promise}
   return simulateDraft(active,url,method,body)
  })
  await activeCheckpoint(d);d.edit('A');const saving=d.save();await started.promise
  d.edit('C');d.edit('A')
  gate.resolve();expect(await saving).toBe(false);expect(requests()).toHaveLength(0)
  expect(current.drafts).toContainEqual(selected);expect(d.seq).toBe(4);expect(d.draftSeq).toBe(2)
  expect(await d.save()).toBe(true);expect(current.drafts).toEqual([row('draft','other')]);expect(d.checkpointCovered).toBe(true)
 })
 it('an uncertain successful activity PUT is reconciled only from the exact stored source',async()=>{
  const selected=row(),d=start(),active=d.branch
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))return clean(selected)
   const result=simulateDraft(active,url,method,body)
   if(method==='PUT')throw new TypeError('response lost after commit')
   return result
  })
  d.edit('B');expect(await d.flush()).toBe(false);expect(d.draftSeq).toBe(-1)
  d.edit('A');expect(await d.save()).toBe(true);expect(current.drafts).toEqual([row('draft','other')])
  expect(call.mock.calls.find(([,m])=>m==='DELETE')?.[2].editSeq).toBe(1)
 })
 it('an unconfirmed activity PUT with a different stored row never licenses deletion',async()=>{
  const selected=row(),d=start(),active=d.branch
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))return clean(selected)
   if(method==='PUT'){current={...current,drafts:[...current.drafts,row('draft',active,body.editSeq,'foreign-source')]};throw new TypeError('our write unconfirmed')}
   return simulateDraft(active,url,method,body)
  })
  d.edit('B');expect(await d.flush()).toBe(false);d.edit('A')
  expect(await d.save()).toBe(false);await vi.advanceTimersByTimeAsync(1500)
  expect(call.mock.calls.filter(([,m])=>m==='DELETE')).toHaveLength(0);expect(requests()).toHaveLength(0)
  expect(current.drafts).toContainEqual(row('draft',active,1,'foreign-source'));expect(current.drafts).toContainEqual(selected)
 })
 const storeRecovery=(active:string,body:any)=>{
  current={...current,drafts:[...current.drafts.filter(d=>d.branch!==active),
   {...row('recovery',active,body.editSeq,body.text),baseRev:body.baseRev,baseText:body.baseText}]}
  return {saved:true,editSeq:body.editSeq,updatedAt:100}
 }
 const removeThrough=(active:string,limit:number)=>{
  if(current.drafts.some(d=>d.branch===active&&d.editSeq>limit))throw new ApiError(409,'newer recovery','DRAFT_CHANGED')
  current={...current,drafts:current.drafts.filter(d=>d.branch!==active||d.editSeq>limit)}
  return {deleted:true}
 }
 it('direct recovery committed with lost acknowledgement is exactly observed and removed on undo/save',async()=>{
  const selected=row('recovery'),d=start('direct',selected),active=d.branch
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))return clean(selected)
   if(method==='PUT'){storeRecovery(active,body);throw new TypeError('lost response after real recovery commit')}
   if(method==='DELETE')return removeThrough(active,body.editSeq)
  })
  d.edit('B');expect(await d.checkpointRecovery()).toBe(false);expect(d.recoverySeq).toBe(-1)
  d.edit('A');expect(d.checkpointCovered).toBe(false)
  expect(await d.save()).toBe(true);expect(d.checkpointCovered).toBe(true);expect(d.recoveryError).toBe('')
  expect(current.drafts).toEqual([row('draft','other')])
  expect(call.mock.calls.filter(([,m])=>m==='DELETE').map(q=>q[2].editSeq)).toEqual([1])
  expect(requests()[0]![2]).toMatchObject({branch:'selected',editSeq:3,unchangedOnly:true})
 })
 it.each(['absent','different-kind','different-text','higher-seq'] as const)('unknown recovery %s must not license any clean deletion or source retirement',async(scenario)=>{
  const selected=row('recovery'),d=start('direct',selected),active=d.branch
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))return clean(selected)
   if(method==='PUT'){
    if(scenario!=='absent'){
     storeRecovery(active,body)
     current={...current,drafts:current.drafts.map(x=>x.branch!==active?x:scenario==='higher-seq'?{...x,editSeq:body.editSeq+1}:scenario==='different-kind'?{...x,kind:'draft'}:{...x,text:'not ours'})}
    }
    throw new TypeError('unconfirmed PUT')
   }
   if(method==='DELETE')return removeThrough(active,body.editSeq)
  })
  d.edit('B');expect(await d.checkpointRecovery()).toBe(false);d.edit('A')
  expect(await d.save()).toBe(false);expect(d.checkpointCovered).toBe(false)
  expect(current.drafts).toContainEqual(selected);expect(requests()).toHaveLength(0)
  expect(call.mock.calls.filter(([,m])=>m==='DELETE')).toHaveLength(0)
  if(scenario!=='absent')expect(current.drafts.some(x=>x.branch===active)).toBe(true)
 })
 it.each(['draft','direct'] as const)('well-defined private PUT refusal in %s differs from unknown and allows clean source save',async(mode)=>{
  const selected=row(mode==='direct'?'recovery':'draft'),d=start(mode,selected)
  call.mockImplementation(async(url,method)=>{
   if(url.endsWith('/content'))return clean(selected)
   if(method==='PUT')throw new ApiError(403,'refused before mutation','FORBIDDEN')
  })
  d.edit('B');expect(await d.flush()).toBe(false);d.edit('A')
  expect(await d.save()).toBe(true);expect(d.checkpointCovered).toBe(true)
  expect(current.drafts).toEqual([row('draft','other')]);expect(d.recoveryError).toBe('');expect(d.draftError).toBe('')
  expect(call.mock.calls.filter(([,m])=>m==='DELETE')).toHaveLength(0)
 })
 it('an absent, unresolved recovery PUT can be superseded by a subsequent acknowledged edit, never guessed',async()=>{
  const selected=row('recovery'),d=start('direct',selected),active=d.branch;let unavailable=true
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))return clean(selected)
   if(method==='PUT'){if(unavailable)throw new TypeError('not acknowledged');return storeRecovery(active,body)}
   if(method==='DELETE')return removeThrough(active,body.editSeq)
  })
  d.edit('B');expect(await d.checkpointRecovery()).toBe(false);d.edit('A')
  expect(await d.save()).toBe(false);expect(current.drafts).toContainEqual(selected);expect(requests()).toHaveLength(0)
  unavailable=false;d.edit('C');await d.checkpointRecovery();await d.checkpointRecovery()
  expect(d.recoverySeq).toBe(3);d.edit('A')
  expect(await d.save()).toBe(true);expect(current.drafts).toEqual([row('draft','other')])
  expect(call.mock.calls.filter(([,m])=>m==='DELETE').map(q=>q[2].editSeq)).toEqual([3])
 })
 it('known recovery cleanup uses confirmed old seq and preserves a row at the local undo seq',async()=>{
  const selected=row('recovery'),d=start('direct',selected),active=d.branch
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content'))return clean(selected)
   if(method==='PUT')return storeRecovery(active,body)
   if(method==='DELETE')return removeThrough(active,body.editSeq)
  })
  d.edit('B');expect(await d.checkpointRecovery()).toBe(true)
  current={...current,drafts:current.drafts.map(x=>x.branch===active?{...x,editSeq:2,text:'competing'}:x)}
  d.edit('A');expect(await d.save()).toBe(false)
  expect(current.drafts).toContainEqual(selected);expect(current.drafts.some(x=>x.branch===active&&x.editSeq===2)).toBe(true)
  expect(requests()).toHaveLength(0);expect(call.mock.calls.filter(([,m])=>m==='DELETE').every(q=>q[2].editSeq===1)).toBe(true)
 })
})

// Different-text restores in direct mode or from a recovery copy use a new
// activity branch. One explicit save must write it and retire the reviewed
// source using the strict clean operation, not require another restoration.
describe('first save of a distinct restored origin',()=>{
 const different=(mode:PersistenceMode,kind:Draft['kind'])=>{
  const chosen=row(kind),sibling=row('draft','other')
  current={text:'old text',baseRev:'r0',access:'edit',drafts:[chosen,sibling]}
  const d=new BufferDoc(file,current,false,mode);d.lease={token:'owner',epoch:1}
  ws.tabs=[d];ws.active=d;d.restore(chosen)
  const simulate=async(url:string,method:string,body:any)=>{
   if(url.endsWith('/content')){
    if(body.unchangedOnly)return clean(chosen)
    current={...current,text:body.text,baseRev:'r1',drafts:current.drafts.filter(r=>r.branch!==body.branch||r.editSeq>body.editSeq)}
    return {baseRev:'r1',mtimeNs:'1'}
   }
   if(method==='PUT'){
    current={...current,drafts:[...current.drafts.filter(r=>r.branch!==d.branch),{...row(body.kind,d.branch,body.editSeq,body.text),baseText:body.baseText,baseRev:body.baseRev}]}
    return {saved:true,editSeq:body.editSeq,updatedAt:100}
   }
   if(method==='DELETE'){current={...current,drafts:current.drafts.filter(r=>r.branch!==d.branch||r.editSeq>body.editSeq)};return {deleted:true}}
  }
  return {d,chosen,sibling,simulate}
 }
 it.each([['direct','draft'],['direct','recovery'],['draft','recovery']] as const)('%s mode / %s source completes on first explicit save',async(mode,kind)=>{
  const {d,chosen,sibling,simulate}=different(mode,kind)
  expect(d.dirty).toBe(true);expect(d.hasRestoredDraftToClean).toBe(false)
  call.mockImplementation(simulate)
  expect(await d.save()).toBe(true)
  expect(requests().map(q=>[q[2].branch,q[2].baseRev,!!q[2].unchangedOnly])).toEqual([[d.branch,'r0',false],[chosen.branch,'r1',true]])
  expect(current.drafts).toEqual([sibling]);expect(d.drafts).toEqual([sibling])
  expect(d.dirty).toBe(false);expect(d.hasRestoredDraftToClean).toBe(false)
 })
 it('no origin cleanup on failed first commit; successful retry retires the origin',async()=>{
  const {d,chosen,sibling,simulate}=different('direct','draft')
  let fail=true
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')&&fail)throw new ApiError(403,'refused','FORBIDDEN')
   return simulate(url,method,body)
  })
  expect(await d.save()).toBe(false);expect(requests()).toHaveLength(1);expect(current.drafts).toContainEqual(chosen)
  fail=false;expect(await d.save()).toBe(true);expect(current.drafts).toEqual([sibling])
 })
 it('a newer source sequence survives the first save and remains visible',async()=>{
  const {d,chosen,sibling,simulate}=different('direct','draft'),newer={...chosen,editSeq:4,text:'newer'}
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')&&body.unchangedOnly)current={...current,drafts:[newer,sibling]}
   return simulate(url,method,body)
  })
  expect(await d.save()).toBe(true);expect(d.drafts).toEqual([newer,sibling]);expect(current.drafts).toEqual([newer,sibling])
 })
 it('edited restored text is not an exact copy; the reviewed source stays available',async()=>{
  const {d,chosen,sibling,simulate}=different('direct','recovery')
  d.edit('B');call.mockImplementation(simulate)
  expect(await d.save()).toBe(true);expect(requests()).toHaveLength(1)
  expect(current.text).toBe('B');expect(d.drafts).toEqual([chosen,sibling])
 })
 it('new input arriving during the original commit is never consumed as an equal cleanup',async()=>{
  const {d,chosen,simulate}=different('direct','draft'),started=deferred<void>(),gate=deferred<void>()
  call.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')&&!body.unchangedOnly){started.resolve();await gate.promise}
   return simulate(url,method,body)
  })
  const saving=d.save();await started.promise;d.edit('newer editor text');gate.resolve()
  expect(await saving).toBe(true);expect(requests()).toHaveLength(1)
  expect(d.text).toBe('newer editor text');expect(d.dirty).toBe(true);expect(current.drafts).toContainEqual(chosen)
 })
})
