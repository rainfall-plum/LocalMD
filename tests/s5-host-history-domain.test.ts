import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {BufferDoc} from '../web/BufferDoc'
import type {Draft,Entry,Snapshot} from '../web/api'
const {ws,apiCall,read}=vi.hoisted(()=>{
 const ws={
  tabs:[] as any[],active:undefined as any,leasesSuspended:false,eventStreamInterrupted:false,eventSessionExpired:false,online:true,
  modal:undefined as string|undefined,closeReview:undefined as any,
  session:{ui:{mode:'wysiwyg'},save:{mode:'manual',draftDelayMs:500,draftMaxWaitMs:2000,idleMs:1000},lease:{ttlSeconds:20,heartbeatSeconds:5}},
  update:vi.fn(),notify:vi.fn(),dialog:vi.fn(),scheduleCatalog:vi.fn(),retryOwnClosingLease:vi.fn(async()=> 'released'),
  closingBusy:(d:any)=>d.recycling||d.renaming||d.saving||!!d.uploading||d.acquiring||d.composing
 }
 return {ws,apiCall:vi.fn(),read:vi.fn()}
})
vi.mock('../web/workspace',()=>({workspace:ws}))
vi.mock('../web/api',async(importOriginal)=>{
 const real=await importOriginal<typeof import('../web/api')>()
 return {...real,api:apiCall,readSnapshot:read}
})
const entry=(docId='fixture'):Entry=>({docId,rootId:'qa',path:docId+'.md',mtimeNs:'1',size:1,access:'edit'})
const disk=(text='A',baseRev='rev1'):Snapshot=>({text,baseRev,access:'edit',drafts:[]})
const deferred=<T>()=>{let resolve!:(value:T)=>void,reject!:(reason:unknown)=>void;const promise=new Promise<T>((r,j)=>{resolve=r;reject=j});return {promise,resolve,reject}}
const drain=async()=>{for(let i=0;i<15;i++)await Promise.resolve()}
const make=(text='A')=>{
 const d=new BufferDoc(entry(),disk(text))
 ws.tabs=[d];ws.active=d;d.lease={token:'private-grant-secret',epoch:1}
 return d
}
const req=(d:BufferDoc,id:number,before=d.text,next=before+'!')=>({domain:d.historySnapshot().domain,requestId:id,before,next})
beforeEach(()=>{
 vi.useFakeTimers()
 vi.stubGlobal('window',{setTimeout,dispatchEvent:(e:CustomEvent)=>{e.detail.handled=true;e.detail.resolve();return true}})
 vi.stubGlobal('document',{hidden:false})
 ws.tabs=[];ws.active=undefined;ws.leasesSuspended=false;ws.eventStreamInterrupted=false;ws.eventSessionExpired=false;ws.online=true
 ws.modal=undefined;ws.closeReview=undefined
 ws.update.mockClear();ws.notify.mockClear();ws.dialog.mockReset();ws.dialog.mockImplementation((kind?:string)=>{ws.modal=kind})
 apiCall.mockReset();read.mockReset()
 apiCall.mockImplementation(async (_url,_method,body)=>({saved:true,editSeq:body?.editSeq}))
})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals()})

describe('S5 host-domain source acceptance, independent of editor projections',()=>{
 it('accepts one original edit and only one exact local receipt, with no direct save/lease request',()=>{
  const d=make(),domain=d.historySnapshot().domain,edit=vi.spyOn(d,'edit')
  const first=d.acceptHistoryChange(req(d,1,'A','B'))
  expect(first).toEqual({domain,seq:1,editable:true,requestFloor:1,requestId:1,accepted:true,text:'B'})
  expect(d.text).toBe('B');expect(d.dirty).toBe(true);expect(edit).toHaveBeenCalledExactlyOnceWith('B')
  expect(apiCall).not.toHaveBeenCalled()
  expect(JSON.stringify(first)).not.toContain('private-grant-secret')
  expect(JSON.stringify(first)).not.toContain(d.branch)
  expect(d.acceptHistoryChange(req(d,1,'B','C'))).toMatchObject({accepted:false,reason:'duplicate-request',text:'B',seq:1,requestFloor:1})
  expect(d.acceptHistoryChange(req(d,2,'A','C'))).toMatchObject({accepted:false,reason:'stale-source',text:'B',seq:1,requestFloor:2})
  expect(d.acceptHistoryChange(req(d,2,'B','C'))).toMatchObject({accepted:false,reason:'duplicate-request',text:'B'})
  expect(d.acceptHistoryChange(req(d,3,'B','B'))).toMatchObject({accepted:false,reason:'no-change',text:'B',requestFloor:3})
  expect(edit).toHaveBeenCalledTimes(1)
  expect(d.acceptHistoryChange(req(d,4,'B','A'))).toMatchObject({accepted:true,text:'A',seq:2})
  expect(d.acceptHistoryChange(req(d,1,'A','B'))).toMatchObject({accepted:false,reason:'duplicate-request',text:'A'})
  expect(edit).toHaveBeenCalledTimes(2)
 })
 it('rejects stale domain and invalid numeric requests without advancing the current floor',()=>{
  const d=make(),domain=d.historySnapshot().domain
  expect(d.acceptHistoryChange({...req(d,99),domain:'old-domain'})).toMatchObject({domain,accepted:false,reason:'stale-domain',requestFloor:0,text:'A'})
  for(const id of [-1,0,1.5,Infinity,Number.MAX_SAFE_INTEGER+1])
   expect(d.acceptHistoryChange(req(d,id))).toMatchObject({accepted:false,reason:'invalid-request',requestFloor:0})
  expect(d.acceptHistoryChange(req(d,1))).toMatchObject({accepted:true,requestFloor:1,text:'A!'})
 })
 it('freezes transient history gates without changing the domain or blocking valid ordinary input',()=>{
  const d=make(),domain=d.historySnapshot().domain,edit=vi.spyOn(d,'edit')
  const guards=['leaseUncertain','composing','saving','renaming','recycling','acquiring'] as const
  for(let i=0;i<guards.length;i++){
   d[guards[i]]=true
   expect(d.historySnapshot()).toMatchObject({domain,editable:false})
   expect(d.acceptHistoryChange(req(d,i+1))).toMatchObject({accepted:false,reason:'not-editable',domain,text:'A'})
   d[guards[i]]=false
  }
  d.uploading=1;expect(d.acceptHistoryChange(req(d,7))).toMatchObject({accepted:false,reason:'not-editable'});d.uploading=0
  ws.closeReview={};expect(d.acceptHistoryChange(req(d,8))).toMatchObject({accepted:false,reason:'not-editable'});ws.closeReview=undefined
  ws.modal='history';expect(d.historySnapshot().editable).toBe(false);ws.modal=undefined
  ws.eventStreamInterrupted=true;expect(d.historySnapshot().editable).toBe(false);ws.eventStreamInterrupted=false
  expect(d.acceptHistoryChange(req(d,9),false)).toMatchObject({accepted:false,reason:'not-editable',domain})
  expect(edit).not.toHaveBeenCalled()
  d.renaming=true
  expect(d.acceptEditorChange(domain,'queued-before-checkpoint')).toBe(true)
  d.renaming=false;d.composing=true
  expect(d.acceptEditorChange(domain,'completed-ime')).toBe(true)
  d.composing=false
  expect(d.acceptHistoryChange(req(d,10,'completed-ime','A'))).toMatchObject({accepted:true,domain,text:'A',seq:3})
 })
 it('locks history to the active actual BufferDoc yet preserves the old ordinary checkpoint contract',()=>{
  const a=make(),b=new BufferDoc(entry('other'),disk('A'))
  const domain=a.historySnapshot().domain
  ws.tabs=[a,b];ws.active=b;b.lease={token:'other-private-grant',epoch:1}
  expect(a.acceptHistoryChange(req(a,1))).toMatchObject({accepted:false,reason:'not-editable',text:'A',domain})
  expect(b.acceptHistoryChange({...req(b,1),domain})).toMatchObject({accepted:false,reason:'stale-domain',text:'A'})
  expect(a.acceptEditorChange(domain,'pending ordinary input')).toBe(true)
  ws.active=a
  expect(a.historySnapshot()).toMatchObject({domain,editable:true,requestFloor:1})
  expect(a.acceptHistoryChange(req(a,2,'pending ordinary input','A'))).toMatchObject({accepted:true,domain,text:'A'})
  ws.tabs=[b]
  expect(a.acceptEditorChange(domain,'not an open buffer')).toBe(false)
  expect(a.acceptHistoryChange(req(a,3))).toMatchObject({accepted:false,reason:'not-editable',text:'A'})
 })
 it('preserves exactly renewed grant through uncertainty, rotates on lease revoke/new grant',async()=>{
  const d=make(),domain=d.historySnapshot().domain
  apiCall.mockRejectedValueOnce(new TypeError('network uncertain'))
  await d.renew()
  expect(d.historySnapshot()).toMatchObject({domain,editable:false})
  expect(d.acceptHistoryChange(req(d,1))).toMatchObject({accepted:false,reason:'not-editable',domain})
  apiCall.mockResolvedValueOnce({token:'private-grant-secret',epoch:1})
  await d.renew()
  expect(d.historySnapshot()).toMatchObject({domain,editable:true,requestFloor:1})
  d.onLeaseRevoked(2)
  const revoked=d.historySnapshot().domain
  expect(revoked).not.toBe(domain);expect(d.historySnapshot().editable).toBe(false)
  d.lease={token:'new-grant',epoch:2}
  expect(d.historySnapshot().domain).not.toBe(revoked)
  expect(d.acceptHistoryChange({domain,requestId:2,before:'A',next:'old-owner'})).toMatchObject({accepted:false,reason:'stale-domain',text:'A'})
  expect(d.acceptEditorChange(domain,'old-owner')).toBe(false)
 })
 it('freezes known external change immediately and cuts domain on same displayed text with new raw version',async()=>{
  const d=make(),old=d.historySnapshot().domain,response=deferred<Snapshot>()
  read.mockReturnValueOnce(response.promise)
  d.onDiskChanged('raw-version2')
  expect(d.historySnapshot().editable).toBe(false)
  expect(d.acceptHistoryChange({domain:old,requestId:1,before:'A',next:'before-disk-check'}).accepted).toBe(false)
  response.resolve(disk('A','raw-version2'));await drain()
  const current=d.historySnapshot()
  expect(current.domain).not.toBe(old);expect(current.text).toBe('A');expect(current.editable).toBe(true)
  expect(d.acceptEditorChange(old,'queued-old-change')).toBe(false)
  expect(d.acceptHistoryChange({domain:old,requestId:2,before:'A',next:'stale-history'})).toMatchObject({accepted:false,reason:'stale-domain',text:'A'})
  expect(d.acceptHistoryChange(req(d,1,'A','B'))).toMatchObject({accepted:true,text:'B'})
 })
 it('does not leave an uncertain revision writable on failed read; retries existing check without new polling',async()=>{
   const d=make(),domain=d.historySnapshot().domain
   read.mockRejectedValueOnce(new TypeError('read lost'))
   d.onDiskChanged('maybe-new');await drain()
   expect(d.historySnapshot().editable).toBe(false)
   expect(d.acceptHistoryChange(req(d,1))).toMatchObject({accepted:false,reason:'not-editable',text:'A'})
   read.mockResolvedValueOnce(disk('B','new'))
   await d.check()
   expect(d.historySnapshot().domain).not.toBe(domain)
   expect(d.historySnapshot()).toMatchObject({text:'B',editable:true,requestFloor:0})
 })
 it('keeps legitimate own early/late SSE save, rename and mtime-only refresh in one domain',async()=>{
  const d=make(),domain=d.historySnapshot().domain
  d.edit('B')
  const content=deferred<void>(),saved=deferred<{baseRev:string;mtimeNs:string}>()
  apiCall.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')&&method==='PUT'){content.resolve();return saved.promise}
   return {saved:true,editSeq:body?.editSeq}
  })
  read.mockResolvedValue(disk('B','own-rev2'))
  const saving=d.save();await content.promise
  d.onDiskChanged('own-rev2') // SSE before HTTP receipt
  expect(d.historySnapshot()).toMatchObject({domain,editable:false,text:'B'})
  saved.resolve({baseRev:'own-rev2',mtimeNs:'2'});expect(await saving).toBe(true)
  expect(d.historySnapshot()).toMatchObject({domain,editable:true,text:'B'})
  d.onDiskChanged('own-rev2');await drain() // duplicate/late event
  expect(d.historySnapshot().domain).toBe(domain)
  await d.renameOpen(async proof=>{expect(proof.token).toBe('private-grant-secret');d.file={...d.file,path:'renamed.md'};return true})
  expect(d.historySnapshot().domain).toBe(domain)
  d.file={...d.file,mtimeNs:'same-bytes-touch'};await d.check()
  expect(d.historySnapshot().domain).toBe(domain)
  expect(d.acceptHistoryChange(req(d,1,'B','A'))).toMatchObject({accepted:true,domain,text:'A'})
 })
 it('cuts domain on dirty conflict and on explicit draft branch recovery (even equal text)',async()=>{
  const d=make(),old=d.historySnapshot().domain
  d.edit('Local');read.mockResolvedValueOnce(disk('External','external'))
  await d.check()
  expect(d.conflict?.text).toBe('External');expect(d.historySnapshot().domain).not.toBe(old)
  expect(d.acceptHistoryChange(req(d,1))).toMatchObject({accepted:false,reason:'not-editable',text:'Local'})
  expect(d.acceptEditorChange(old,'stale')).toBe(false)
  const conflictDomain=d.historySnapshot().domain
  read.mockResolvedValue(disk('External','external'))
  await d.resolve(d.conflict!)
  expect(d.text).toBe('External');expect(d.historySnapshot().domain).not.toBe(conflictDomain)
  const beforeDraft=d.historySnapshot().domain
  const draft:Draft={branch:d.branch,text:'External',baseText:'External',baseRev:'external',editSeq:3,updatedAt:1}
  const branchBefore=d.branch
  d.drafts=[draft]
  d.restore(draft)
  const restored=d.historySnapshot().domain
  expect(restored).not.toBe(beforeDraft)
  // Equal restoration now creates an independent clean activity branch, not
  // a writable continuation of the old record. The origin's seq remains its
  // exact cleanup ticket, never the new history authority's seq.
  expect(d.branch).not.toBe(branchBefore)
  expect(d.historySnapshot().seq).toBe(0)
  expect(d.hasRestoredDraftToClean).toBe(true)
  expect(d.acceptEditorChange(beforeDraft,'old-editor')).toBe(false)
  expect(d.acceptHistoryChange({domain:beforeDraft,requestId:9,before:'External',next:'old-history'}))
    .toMatchObject({accepted:false,reason:'stale-domain',text:'External'})
  apiCall.mockImplementation(async(url,method,body)=>{
   if(url.endsWith('/content')&&method==='PUT'){
    expect(body).toMatchObject({branch:branchBefore,editSeq:3,text:'External',baseRev:'external',unchangedOnly:true})
    return {baseRev:'external',mtimeNs:'2',unchanged:true}
   }
   return {saved:true,editSeq:body?.editSeq}
  })
  expect(await d.save()).toBe(true)
  expect(d.historySnapshot()).toMatchObject({domain:restored,seq:0,text:'External'})
  expect(d.hasRestoredDraftToClean).toBe(false)
 })
 it('version restore and missing/reappearing doc cut authority even if normalized text is identical',async()=>{
  const d=make(),old=d.historySnapshot().domain
  apiCall.mockImplementation(async url=>url.endsWith('/restore')?{baseRev:'history-restored',mtimeNs:'2'}:{saved:true})
  read.mockResolvedValue(disk('A','history-restored'))
  expect(await d.save({version:'prior',text:'A'})).toBe(true)
  const restored=d.historySnapshot().domain;expect(restored).not.toBe(old)
  d.missing=true;const missing=d.historySnapshot().domain
  expect(missing).not.toBe(restored);expect(d.historySnapshot().editable).toBe(false)
  d.missing=false;expect(d.historySnapshot().domain).not.toBe(missing)
  const b=new BufferDoc(entry(),disk('A','history-restored'))
  ws.tabs=[b];ws.active=b;b.lease={token:'private-grant-secret',epoch:1}
  expect(b.historySnapshot().domain).not.toBe(d.historySnapshot().domain)
  expect(d.acceptHistoryChange(req(d,1))).toMatchObject({accepted:false,reason:'not-editable'})
 })
  it('invalidates a witnessed external generation even if disk reverts before GET; deduplicates exact event ID',async()=>{
    const d=make(),old=d.historySnapshot().domain
    read.mockResolvedValue(disk('A','rev1'))
    d.onDiskChanged('intermediate-external',{instanceId:'server-1',seq:10})
    const changed=d.historySnapshot().domain
    expect(changed).not.toBe(old);expect(d.historySnapshot().editable).toBe(false)
    await drain()
    expect(d.historySnapshot()).toMatchObject({domain:changed,text:'A',editable:true})
    const reads=read.mock.calls.length
    d.onDiskChanged('intermediate-external',{instanceId:'server-1',seq:10})
    expect(read.mock.calls.length).toBe(reads)
    expect(d.historySnapshot().domain).toBe(changed)
    d.onDiskChanged('intermediate-external',{instanceId:'server-1',seq:11})
    expect(d.historySnapshot().domain).not.toBe(changed);await drain()
  })
  it('consumes late exact own revision receipts across consecutive saves, not a later external revision',async()=>{
    const d=make(),domain=d.historySnapshot().domain
    let latest=disk('A','rev1')
    read.mockImplementation(async()=>({...latest}))
    apiCall.mockImplementation(async(url,method,body)=>{
      if(url.endsWith('/content')&&method==='PUT'){
        latest=disk(body.text,body.text==='B'?'own-rev2':'own-rev3')
        return {baseRev:latest.baseRev,mtimeNs:'2'}
      }
      return {saved:true,editSeq:body?.editSeq}
    })
    d.edit('B');expect(await d.save()).toBe(true)
    d.edit('C');expect(await d.save()).toBe(true)
    expect(d.historySnapshot().domain).toBe(domain)
    d.onDiskChanged('own-rev2',{instanceId:'server',seq:20});await drain()
    d.onDiskChanged('own-rev3',{instanceId:'server',seq:21});await drain()
    expect(d.historySnapshot()).toMatchObject({domain,text:'C',editable:true})
    // Exact old revision receipt was already consumed. The same reported
    // revision on a new event is not automatically our own.
    latest=disk('B','own-rev2')
    d.onDiskChanged('own-rev2',{instanceId:'server',seq:22});await drain()
    expect(d.historySnapshot().domain).not.toBe(domain)
    expect(d.text).toBe('B')
  })
  it('cannot call an unrelated event own while an active save later acknowledges another revision',async()=>{
    const d=make(),domain=d.historySnapshot().domain,content=deferred<void>(),saved=deferred<{baseRev:string;mtimeNs:string}>()
    d.edit('B')
    apiCall.mockImplementation(async(url,method,body)=>{
      if(url.endsWith('/content')&&method==='PUT'){content.resolve();return saved.promise}
      return {saved:true,editSeq:body?.editSeq}
    })
    read.mockResolvedValue(disk('B','own-rev2'))
    const action=d.save();await content.promise
    d.onDiskChanged('external-intermediate',{instanceId:'server',seq:30})
    d.onDiskChanged('own-rev2',{instanceId:'server',seq:31})
    expect(d.historySnapshot().editable).toBe(false)
    saved.resolve({baseRev:'own-rev2',mtimeNs:'2'});expect(await action).toBe(true)
    expect(d.historySnapshot().domain).not.toBe(domain)
    expect(d.historySnapshot()).toMatchObject({text:'B',editable:true,requestFloor:0})
  })
  it('transport restart uncertainty freezes until exactly the same live grant and source reconcile',async()=>{
    const d=make(),domain=d.historySnapshot().domain
    ws.eventStreamInterrupted=true;d.onHistoryStreamInterrupted()
    expect(d.historySnapshot()).toMatchObject({domain,editable:false})
    ws.eventStreamInterrupted=false
    read.mockResolvedValue(disk('A','rev1'));await d.check()
    expect(d.historySnapshot().editable).toBe(false) // successful read alone not enough
    apiCall.mockResolvedValueOnce({token:'private-grant-secret',epoch:1})
    await d.renew()
    expect(d.historySnapshot()).toMatchObject({domain,editable:true})
    d.onDiskChanged('rev1',{instanceId:'server1',seq:4});await drain()
    d.onDiskChanged('rev1',{instanceId:'server2',seq:1});await drain()
    expect(d.historySnapshot().domain).not.toBe(domain)
    expect(d.historySnapshot().editable).toBe(false)
    apiCall.mockResolvedValueOnce({token:'replacement-grant',epoch:2});await d.renew()
    expect(d.historySnapshot().editable).toBe(true)
  })
  it('settles a lost receipt by authority only; sync consumes a canceled request and never edits',()=>{
    const d=make(),domain=d.historySnapshot().domain,edit=vi.spyOn(d,'edit')
    const response=d.acceptHistoryChange(req(d,1,'A','B'))
    expect(response.accepted).toBe(true)
    expect(d.syncHistoryState(domain,1)).toEqual({domain,requestId:1,accepted:false,reason:'sync',seq:1,text:'B',editable:true,requestFloor:1})
    expect(d.syncHistoryState(domain,2)).toMatchObject({accepted:false,reason:'sync',requestFloor:2,text:'B',seq:1})
    expect(d.acceptHistoryChange(req(d,2,'B','C'))).toMatchObject({accepted:false,reason:'duplicate-request',text:'B'})
    expect(d.syncHistoryState('old-domain',999)).toMatchObject({domain,reason:'sync',requestFloor:2,text:'B'})
    expect(edit).toHaveBeenCalledExactlyOnceWith('B')
    expect(apiCall).not.toHaveBeenCalled()
  })
  it('expires unseen own revision hints so a later outside report cannot impersonate a historical save',async()=>{
    const d=make(),domain=d.historySnapshot().domain
    let latest=disk('A','rev1')
    read.mockImplementation(async()=>({...latest}))
    apiCall.mockImplementation(async(url,method,body)=>{
      if(url.endsWith('/content')&&method==='PUT'){
        latest=disk(body.text,body.text==='B'?'own-rev2':'own-rev3')
        return {baseRev:latest.baseRev,mtimeNs:'2'}
      }
      return {saved:true,editSeq:body?.editSeq}
    })
    d.edit('B');expect(await d.save()).toBe(true)
    d.edit('C');expect(await d.save()).toBe(true)
    expect(d.historySnapshot().domain).toBe(domain)
    vi.setSystemTime(Date.now()+31000)
    // Old exact save event was never seen. A fresh report cannot be
    // attributed indefinitely; even if the GET converges to C, invalidate.
    d.onDiskChanged('own-rev2',{instanceId:'server',seq:50});await drain()
    expect(d.historySnapshot().domain).not.toBe(domain)
    expect(d.historySnapshot()).toMatchObject({text:'C',editable:true})
  })
})

describe('S6 ordinary IME input versus observed external source changes',()=>{
 const evt=(seq:number,continuous=true,instanceId='same-server')=>({seq,continuous,instanceId})
 const noOriginalWrite=()=>expect(apiCall.mock.calls.some(([url,method])=>method==='PUT'&&String(url).endsWith('/content'))).toBe(false)
 it('keeps a final ordered composition edit and the independent disk conflict; old history never replays',async()=>{
  const d=make(),domain=d.historySnapshot().domain
  read.mockResolvedValue(disk('external latest','r3'))
  d.setComposing(true);d.onDiskChanged('r2',evt(1));d.onDiskChanged('r3',evt(2))
  expect(read).not.toHaveBeenCalled()
  expect(d.acceptHistoryChange({domain,requestId:1,before:'A',next:'forbidden replay'}).accepted).toBe(false)
  expect(d.acceptEditorChange(domain,'local composition',false)).toBe(false)
  expect(d.acceptEditorChange(domain,'local composition')).toBe(true)
  d.setComposing(false);await drain();await d.flush()
  expect(d.historySnapshot().domain).not.toBe(domain)
  expect(d.text).toBe('local composition');expect(d.conflict).toMatchObject({text:'external latest',baseRev:'r3'})
  expect(d.disk.text).toBe('A');expect(d.dirty).toBe(true)
  expect(d.acceptEditorChange(domain,'late old-domain input')).toBe(false)
  expect(d.acceptHistoryChange({domain,requestId:2,before:d.text,next:'late replay'}).accepted).toBe(false)
  expect(apiCall.mock.calls.some(([url,method,body])=>String(url).includes('/drafts/')&&method==='PUT'&&body?.text==='local composition')).toBe(true)
  noOriginalWrite()
 })
 it('canceled composition creates no phantom local change; reverted external observation still cuts history',async()=>{
  for(const [external,rev] of [['external','rev2'],['A','rev1']]){
   const d=make(),domain=d.historySnapshot().domain
   read.mockResolvedValue(disk(external,rev));d.setComposing(true);d.onDiskChanged('rev2',evt(1))
   // A canceled IME ends without changing the source.
   d.setComposing(false);await drain()
   expect(d.text).toBe(external);expect(d.conflict).toBeUndefined();expect(d.seq).toBe(0)
   expect(d.historySnapshot().domain).not.toBe(domain)
   expect(d.acceptEditorChange(domain,'late')).toBe(false)
  }
  noOriginalWrite()
 })
 it('a real edit-authority change never inherits the composition grant',async()=>{
  for(const why of ['lease','branch','missing','stream']){
   const d=make(),domain=d.historySnapshot().domain
   read.mockResolvedValue(disk('server','new-rev'));d.setComposing(true);d.onDiskChanged('r2',evt(1))
   if(why==='lease')d.lease={token:'different-owner',epoch:2}
   if(why==='branch')d.branch='other-branch'
   if(why==='missing')d.missing=true
   if(why==='stream')d.onDiskChanged('new-rev',evt(2,false,'new-instance'))
   expect(d.historySnapshot().domain).not.toBe(domain)
   expect(d.acceptEditorChange(domain,'unauthorized local text')).toBe(false)
   expect(d.acceptHistoryChange({domain,requestId:3,before:d.text,next:'unauthorized replay'}).accepted).toBe(false)
   d.setComposing(false);await drain();expect(d.text).not.toBe('unauthorized local text')
  }
  noOriginalWrite()
 })
})
