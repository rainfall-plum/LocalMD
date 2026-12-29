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


describe('S5 reason-aware verified metadata check',()=>{
 it('uses only a display hint while an unchanged periodic snapshot is pending, never a write permission',async()=>{
  const d=make(),domain=d.historySnapshot().domain,held=deferred<Snapshot>()
  read.mockReturnValueOnce(held.promise)
  const checking=d.checkPeriodically()
  expect(d.historySnapshot()).toMatchObject({domain,editable:false,outlineDuringRoutineCheck:true})
  const receipt=d.acceptHistoryChange(req(d,1))
  expect(receipt).toMatchObject({accepted:false,reason:'not-editable'})
  expect(receipt).not.toHaveProperty('outlineDuringRoutineCheck')
  expect(d.syncHistoryState(domain,1)).not.toHaveProperty('outlineDuringRoutineCheck')
  expect(d.text).toBe('A')
  ws.modal='settings';expect(d.historySnapshot().outlineDuringRoutineCheck).toBeUndefined();ws.modal=undefined
  ws.leasesSuspended=true;expect(d.historySnapshot().outlineDuringRoutineCheck).toBeUndefined();ws.leasesSuspended=false
  expect(d.historySnapshot(false).outlineDuringRoutineCheck).toBeUndefined()
  held.resolve(disk());await checking
  expect(d.historySnapshot()).toMatchObject({domain,editable:true})
  expect(d.historySnapshot().outlineDuringRoutineCheck).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(1)
 })
 it('withdraws a periodic display hint on a stronger pending observation and resets the domain on disk change',async()=>{
  const d=make(),domain=d.historySnapshot().domain,first=deferred<Snapshot>(),second=deferred<Snapshot>()
  read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const observing=d.checkPeriodically();expect(d.historySnapshot().outlineDuringRoutineCheck).toBe(true)
  const prior=ws.update.mock.calls.length;void d.check()
  expect(ws.update.mock.calls.length).toBeGreaterThan(prior)
  expect(d.historySnapshot().outlineDuringRoutineCheck).toBeUndefined()
  expect(d.historySnapshot().editable).toBe(false)
  first.resolve(disk());await observing;await drain()
  expect(d.historySnapshot().outlineDuringRoutineCheck).toBeUndefined()
  second.resolve(disk('External','rev2'));await drain()
  expect(d.text).toBe('External');expect(d.historySnapshot().domain).not.toBe(domain)
  expect(d.historySnapshot().outlineDuringRoutineCheck).toBeUndefined()
 })
 it('accepts exact local history after confirmed save while the existing GET is held',async()=>{
  const d=make(),domain=d.historySnapshot().domain,held=deferred<Snapshot>()
  read.mockReturnValueOnce(held.promise)
  apiCall.mockImplementation(async(url,method,body)=>url.endsWith('/content')?{baseRev:'own2',mtimeNs:'2'}:{saved:true,editSeq:body?.editSeq})
  d.edit('B');const save=d.save();await drain()
  expect(read).toHaveBeenCalledTimes(1);expect(d.saving).toBe(false)
  expect(d.historySnapshot()).toMatchObject({domain,editable:true,text:'B'})
  expect(d.acceptHistoryChange(req(d,1,'B','A'))).toMatchObject({accepted:true,domain,text:'A'})
  expect(apiCall.mock.calls.filter(x=>x[0].endsWith('/content'))).toHaveLength(1)
  held.resolve(disk('B','own2'));expect(await save).toBe(true)
  expect(d.historySnapshot()).toMatchObject({domain,text:'A',editable:true});expect(d.dirty).toBe(true)
 })
 it('freezes early SSE until exact same-authority response, then allows existing metadata read without freezing',async()=>{
  const d=make(),domain=d.historySnapshot().domain,content=deferred<void>(),ack=deferred<{baseRev:string;mtimeNs:string}>(),held=deferred<Snapshot>()
  apiCall.mockImplementation(async(url,method,body)=>{if(url.endsWith('/content')){content.resolve();return ack.promise}return {saved:true,editSeq:body?.editSeq}})
  read.mockReturnValueOnce(held.promise);d.edit('B');const save=d.save();await content.promise
  d.onDiskChanged('own2',{instanceId:'server',seq:11,continuous:true})
  expect(d.historySnapshot()).toMatchObject({domain,editable:false})
  ack.resolve({baseRev:'own2',mtimeNs:'2'});await drain()
  expect(read).toHaveBeenCalledTimes(1);expect(d.historySnapshot()).toMatchObject({domain,editable:true,text:'B'})
  expect(d.acceptHistoryChange(req(d,1,'B','A'))).toMatchObject({accepted:true,domain,text:'A'})
  held.resolve(disk('B','own2'));expect(await save).toBe(true)
 })
 it('exempts adjacent continuous proof-bound catalog, rejects same mtime at later unrelated generation',async()=>{
  const d=make(),domain=d.historySnapshot().domain,held=deferred<Snapshot>(),other=deferred<Snapshot>(),content=deferred<void>(),ack=deferred<{baseRev:string;mtimeNs:string}>()
  apiCall.mockImplementation(async(url,method,body)=>{if(url.endsWith('/content')){content.resolve();return ack.promise}return {saved:true,editSeq:body?.editSeq}})
  read.mockReturnValueOnce(held.promise).mockReturnValueOnce(other.promise)
  d.edit('B');const save=d.save();await content.promise
  const cat={...d.file,mtimeNs:'2',size:2};d.file=cat
  void d.checkCatalogEntry(cat,{instanceId:'server',seq:10})
  d.onDiskChanged('own2',{instanceId:'server',seq:11,continuous:true})
  expect(d.historySnapshot().editable).toBe(false)
  ack.resolve({baseRev:'own2',mtimeNs:'2'});await drain()
  expect(d.historySnapshot()).toMatchObject({domain,editable:true})
  expect(d.acceptHistoryChange(req(d,1,'B','A'))).toMatchObject({accepted:true,domain,text:'A'})
  void d.checkCatalogEntry(cat,{instanceId:'server',seq:12})
  expect(d.historySnapshot().editable).toBe(false)
  expect(d.acceptHistoryChange(req(d,2,'A','B'))).toMatchObject({accepted:false,reason:'not-editable',text:'A'})
  held.resolve(disk('B','own2'));expect(await save).toBe(true);await drain()
  expect(read).toHaveBeenCalledTimes(2);expect(d.historySnapshot().editable).toBe(false)
  other.resolve(disk('B','own2'));await drain()
  expect(d.historySnapshot()).toMatchObject({domain,editable:true,text:'A'})
 })
 it('wrong path/access/instance/order/discontinuity/absent event stays unknown',async()=>{
  const d=make(),domain=d.historySnapshot().domain,content=deferred<void>(),ack=deferred<{baseRev:string;mtimeNs:string}>()
  apiCall.mockImplementation(async(url,method,body)=>{if(url.endsWith('/content')){content.resolve();return ack.promise}return {saved:true,editSeq:body?.editSeq}})
  read.mockResolvedValue(disk('B','own2'));d.edit('B');const save=d.save();await content.promise
  d.onDiskChanged('own2',{instanceId:'server',seq:11,continuous:true});ack.resolve({baseRev:'own2',mtimeNs:'2'});expect(await save).toBe(true)
  const cat={...d.file,mtimeNs:'2',size:2};d.file=cat
  for(const [entry,event] of [[{...cat,path:'changed.md'},{instanceId:'server',seq:10}],[{...cat,access:'read'},{instanceId:'server',seq:10}],[cat,{instanceId:'other',seq:10}],[cat,{instanceId:'server',seq:8}],[cat,{instanceId:'server',seq:10,continuous:false}],[cat,undefined]] as const){
   const held=deferred<Snapshot>();read.mockReturnValueOnce(held.promise)
   const check=d.checkCatalogEntry(entry as Entry,event)
   expect(d.historySnapshot()).toMatchObject({domain,editable:false})
   held.resolve(disk('B','own2'));await check
   expect(d.historySnapshot()).toMatchObject({domain,editable:true})
  }
 })
 it('late exact own revision read is permitted, genuine new revision while held immediately cuts domain',async()=>{
  const d=make(),old=d.historySnapshot().domain
  apiCall.mockImplementation(async(url,method,body)=>url.endsWith('/content')?{baseRev:'own2',mtimeNs:'2'}:{saved:true,editSeq:body?.editSeq})
  read.mockResolvedValue(disk('B','own2'));d.edit('B');expect(await d.save()).toBe(true)
  const hold=deferred<Snapshot>(),external=deferred<Snapshot>()
  read.mockReturnValueOnce(hold.promise).mockReturnValueOnce(external.promise)
  d.onDiskChanged('own2',{instanceId:'server',seq:11,continuous:true})
  expect(d.historySnapshot()).toMatchObject({domain:old,editable:true})
  d.onDiskChanged('external3',{instanceId:'server',seq:12,continuous:true})
  expect(d.historySnapshot().domain).not.toBe(old);expect(d.historySnapshot().editable).toBe(false)
  expect(d.acceptHistoryChange({domain:old,requestId:1,before:'B',next:'stale'})).toMatchObject({accepted:false,reason:'stale-domain'})
  hold.resolve(disk('B','own2'));await drain();expect(d.historySnapshot().editable).toBe(false)
  external.resolve(disk('External','external3'));await drain();expect(d.historySnapshot()).toMatchObject({text:'External',editable:true})
 })
 it('explicit generic check dominates known metadata read, keeps gate closed through reconciliation',async()=>{
  const d=make(),domain=d.historySnapshot().domain,held=deferred<Snapshot>(),next=deferred<Snapshot>()
  apiCall.mockImplementation(async(url,method,body)=>url.endsWith('/content')?{baseRev:'own2',mtimeNs:'2'}:{saved:true,editSeq:body?.editSeq})
  read.mockReturnValueOnce(held.promise).mockReturnValueOnce(next.promise)
  d.edit('B');const save=d.save();await drain()
  expect(d.historySnapshot()).toMatchObject({domain,editable:true})
  void d.check();expect(d.historySnapshot()).toMatchObject({domain,editable:false})
  held.resolve(disk('B','own2'));await save;await drain();expect(d.historySnapshot().editable).toBe(false)
  next.resolve(disk('B','own2'));await drain();expect(d.historySnapshot()).toMatchObject({domain,editable:true})
 })
 it('a foreign or discontinuous early event never obtains an own exemption',async()=>{
  for(const [rev,continuous] of [['foreign',true],['own2',false]] as const){
   const d=make(),domain=d.historySnapshot().domain,content=deferred<void>(),ack=deferred<{baseRev:string;mtimeNs:string}>(),held=deferred<Snapshot>()
   apiCall.mockImplementation(async(url,method,body)=>{if(url.endsWith('/content')){content.resolve();return ack.promise}return {saved:true,editSeq:body?.editSeq}})
   read.mockReturnValueOnce(held.promise);d.edit('B');const save=d.save();await content.promise
   d.onDiskChanged(rev,{instanceId:'server',seq:11,continuous});ack.resolve({baseRev:'own2',mtimeNs:'2'});await drain()
   expect(d.historySnapshot().editable).toBe(false);expect(d.historySnapshot().domain).not.toBe(domain)
   held.resolve(disk('B','own2'));await save;expect(d.historySnapshot().editable).toBe(true)
  }
 })
 it('known own receipt cannot bypass reconnection, read error, revoked grant or real access change',async()=>{
  const d=make(),domain=d.historySnapshot().domain
  apiCall.mockImplementation(async(url,method,body)=>url.endsWith('/content')?{baseRev:'own2',mtimeNs:'2'}:{saved:true,editSeq:body?.editSeq})
  read.mockResolvedValue(disk('B','own2'));d.edit('B');expect(await d.save()).toBe(true)
  ws.eventStreamInterrupted=true;d.onHistoryStreamInterrupted();expect(d.historySnapshot()).toMatchObject({domain,editable:false})
  ws.eventStreamInterrupted=false;read.mockRejectedValueOnce(new TypeError('read failed'));await d.check()
  expect(d.historySnapshot().editable).toBe(false)
  apiCall.mockResolvedValueOnce({token:'private-grant-secret',epoch:1});await d.renew()
  expect(d.historySnapshot().editable).toBe(false)
  read.mockResolvedValueOnce(disk('B','own2'));await d.check();expect(d.historySnapshot()).toMatchObject({domain,editable:true})
  d.onLeaseRevoked(2);expect(d.historySnapshot().editable).toBe(false);expect(d.historySnapshot().domain).not.toBe(domain)
  d.lease={token:'new-grant',epoch:2};const other=d.historySnapshot().domain;expect(other).not.toBe(domain)
  read.mockResolvedValueOnce({...disk('B','own2'),access:'read'});await d.check()
  expect(d.historySnapshot().editable).toBe(false);expect(d.historySnapshot().domain).not.toBe(other)
 })
})
