import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {BufferDoc} from '../web/BufferDoc'
import {ApiError,type Entry,type Snapshot,type Draft} from '../web/api'
const {ws,call,read}=vi.hoisted(()=>{
 const ws={tabs:[] as any[],active:undefined as any,sessionBoundary:false,leasesSuspended:false,online:true,
  eventStreamInterrupted:false,eventSessionExpired:false,modal:undefined,closeReview:undefined,
  session:{instanceId:'process-1',ui:{mode:'wysiwyg'},save:{mode:'manual',draftDelayMs:1000,draftMaxWaitMs:5000,idleMs:3000},lease:{heartbeatSeconds:10,ttlSeconds:60}},
  saveTrigger:'manual',
  update:vi.fn(),notify:vi.fn(),dialog:vi.fn(),scheduleCatalog:vi.fn(),closingBusy:(d:any)=>d.saving||d.composing||d.renaming||d.recycling}
 return {ws,call:vi.fn(),read:vi.fn()}
})
vi.mock('../web/workspace',()=>({workspace:ws}))
vi.mock('../web/api',async(importOriginal)=>({...await importOriginal<typeof import('../web/api')>(),api:call,readSnapshot:read}))
const file:Entry={docId:'qa',rootId:'qa',path:'qa.md',mtimeNs:'1',size:1,access:'edit'}
const disk=(text:string,rev:string):Snapshot=>({text,baseRev:rev,access:'edit',drafts:[]})
let current:Snapshot,rows:Map<string,Draft>,gen=1,failRecovery=false
const make=(mode:'draft'|'direct'='direct')=>{const d=new BufferDoc(file,current,false,mode);d.lease={token:'qa-lease',epoch:1};ws.tabs=[d];ws.active=d;return d}
const by=(method:string,url:string)=>call.mock.calls.filter(([u,m])=>u.includes(url)&&m===method)
const checkpoints=()=>by('PUT','/drafts/')
const originals=()=>by('PUT','/content')
const remove=()=>by('DELETE','/drafts/')
const deferred=<T>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return {resolve,promise}}
beforeEach(()=>{
 vi.useFakeTimers();vi.stubGlobal('window',{setTimeout,dispatchEvent:()=>true});vi.stubGlobal('document',{hidden:false})
 current=disk('A','r1');rows=new Map();gen=1;failRecovery=false;ws.active=undefined;ws.tabs=[];ws.sessionBoundary=false;ws.session.instanceId='process-1';ws.saveTrigger='manual'
 call.mockReset();read.mockReset()
 read.mockImplementation(async()=>({...current,drafts:[...rows.values()]}))
 call.mockImplementation(async(url,method,body)=>{
  if(url.endsWith('/content')){
   expect(body.baseRev).toBe(current.baseRev)
   current=disk(body.text,'r'+(++gen));const row=rows.get(body.branch)
   if(row&&row.editSeq<=body.editSeq)rows.delete(body.branch)
   return {baseRev:current.baseRev,mtimeNs:String(gen)}
  }
  if(url.includes('/drafts/')){
   const branch=decodeURIComponent(url.split('/').at(-1)!)
   if(method==='PUT'){
    if(failRecovery&&body.kind==='recovery')throw new ApiError(507,'disk full','STATE_READONLY')
    const row:Draft={branch,text:body.text,baseText:body.baseText,baseRev:body.baseRev,editSeq:body.editSeq,updatedAt:Date.now(),kind:body.kind??'draft'}
    rows.set(branch,row)
    return {saved:true,editSeq:row.editSeq,updatedAt:row.updatedAt,status:'updated'}
   }
   if(method==='DELETE'){const row=rows.get(branch);if(body.exact)expect(row?.editSeq).toBe(body.editSeq);rows.delete(branch);return {deleted:true}}
  }
  throw Error('unexpected '+method+' '+url)
 })
})
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals()})
describe('direct original persistence with independent recovery',()=>{
 it('manual mode writes no normal draft and checkpoints only at the dirty maximum once per sequence',async()=>{
  const d=make();d.edit('B');await vi.advanceTimersByTimeAsync(14999)
  expect(checkpoints()).toHaveLength(0);expect(originals()).toHaveLength(0);expect(d.checkpointCovered).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(checkpoints()).toHaveLength(1);expect(checkpoints()[0]![2]).toMatchObject({kind:'recovery',text:'B',editSeq:1})
  expect(d.recoverySeq).toBe(1);expect(d.checkpointCovered).toBe(true);expect(d.dirty).toBe(true);expect(d.savedAt).toBe(0)
  await vi.advanceTimersByTimeAsync(60000);expect(checkpoints()).toHaveLength(1)
  d.edit('C');await vi.advanceTimersByTimeAsync(15000)
  expect(checkpoints().map(x=>x[2].text)).toEqual(['B','C']);expect(originals()).toHaveLength(0)
  expect(d.recoverySeq).toBe(d.seq)
 })
 it('explicit direct manual save and clean repeat never write normal or recovery drafts in the ordinary fast path',async()=>{
  const d=make();d.edit('B');await vi.advanceTimersByTimeAsync(2000)
  expect(await d.saveLatest()).toBe(true);expect(d.disk.text).toBe('B');expect(await d.saveLatest()).toBe(true)
  await vi.advanceTimersByTimeAsync(20000);expect(checkpoints()).toHaveLength(0);expect(remove()).toHaveLength(0);expect(originals()).toHaveLength(1)
  expect(d.dirty).toBe(false);expect(d.recoverySeq).toBe(-1);expect(d.draftSeq).toBe(-1);expect(d.checkpointCovered).toBe(true)
 })
 it('auto policy coalesces realistic typing and clears the recovery timer after the exact commit',async()=>{
  ws.saveTrigger='auto';const d=make()
  for(let i=0;i<20;i++){d.edit('B'+i);await vi.advanceTimersByTimeAsync(100)}
  await vi.advanceTimersByTimeAsync(3000);expect(originals()).toHaveLength(1);expect(originals()[0]![2].text).toBe('B19')
  await vi.advanceTimersByTimeAsync(60000);expect(checkpoints()).toHaveLength(0);expect(originals()).toHaveLength(1);expect(d.dirty).toBe(false)
 })
 it('saving after a dirty recovery receipt clears that recovered branch only through the acknowledged sequence',async()=>{
  const d=make();d.edit('B');await vi.advanceTimersByTimeAsync(15000)
  expect(rows.get(d.branch)?.kind).toBe('recovery');const oldBranch='older-draft'
  rows.set(oldBranch,{branch:oldBranch,text:'old',baseRev:'r1',baseText:'A',editSeq:5,updatedAt:1,kind:'draft'})
  expect(await d.saveLatest()).toBe(true);expect(rows.has(d.branch)).toBe(false);expect(rows.has(oldBranch)).toBe(true)
  expect(d.recoverySeq).toBe(-1);expect(d.recoveryAt).toBe(0);expect(d.checkpointCovered).toBe(true)
 })
 it('undo back to the acknowledged disk removes an existing recovery row, no original write',async()=>{
  const d=make();d.edit('B');await vi.advanceTimersByTimeAsync(15000)
  d.edit('A');await vi.advanceTimersByTimeAsync(0);await d.checkpointRecovery()
  expect(rows.has(d.branch)).toBe(false);expect(remove()).toHaveLength(1);expect(originals()).toHaveLength(0)
  expect(d.checkpointCovered).toBe(true)
 })
 it('a recovery failure retains the editor, error and dirty state, never a fake saved receipt',async()=>{
  failRecovery=true;const d=make();d.edit('B');expect(await d.checkpointRecovery()).toBe(false)
  expect(d.text).toBe('B');expect(current.text).toBe('A');expect(d.recoverySeq).toBe(-1);expect(d.recoveryError).toMatch(/未保存/);expect(d.checkpointCovered).toBe(false)
  failRecovery=false;expect(await d.checkpointRecovery()).toBe(true);expect(d.checkpointCovered).toBe(true);expect(originals()).toHaveLength(0)
 })
 it('retain during direct-to-draft migration persists to a NEW normal branch before changing policy',async()=>{
  const d=make();d.edit('B');await d.checkpointRecovery();const recovery=d.branch
  d.pausePersistenceTimers();d.editorHold='hold'
  expect(await d.setPersistenceMode('draft',{retainDirty:true})).toBe(true)
  expect(d.persistenceMode).toBe('draft');expect(d.branch).not.toBe(recovery);expect(d.text).toBe('B');expect(d.checkpointCovered).toBe(true)
  expect(rows.get(recovery)?.kind).toBe('recovery');expect(rows.get(d.branch)?.kind).toBe('draft')
  expect(d.drafts.find(x=>x.branch===recovery)?.kind).toBe('recovery')
  expect(originals()).toHaveLength(0)
 })
 it('restoring historical recovery into normal mode never reuses its kind-bound branch',async()=>{
  const d=make('draft'),branch='old-recovery'
  const row:Draft={branch,text:'Recover',baseText:'A',baseRev:'r1',editSeq:8,updatedAt:1,kind:'recovery'};rows.set(branch,row);d.drafts=[row]
  d.restore(row);expect(d.branch).not.toBe(branch);expect(d.text).toBe('Recover');expect(await d.flush()).toBe(true)
  expect(rows.get(branch)?.kind).toBe('recovery');expect(rows.get(d.branch)?.kind).toBe('draft')
 })
 it('change accepted before an editor hold and stale messages after the hold rejected without blocking save',async()=>{
  const d=make(),domain=d.historySnapshot().domain
  expect(d.acceptEditorChange(domain,'B')).toBe(true)
  d.editorHold='hold';expect(d.acceptEditorChange(domain,'late')).toBe(false)
  d.edit('late');expect(d.text).toBe('B');expect(await d.persistForTransition()).toBe(true);expect(current.text).toBe('B')
 })
 it('explicitly discarding a branch during migration keeps dirty in-memory text safely checkpointable if later cancelled',async()=>{
  const d=make('draft');d.edit('B');await d.flush();const branch=d.branch,seq=d.seq
  d.pausePersistenceTimers()
  expect(await d.discardCurrentBranchForMigration()).toBe(true);expect(rows.has(branch)).toBe(false);expect(d.text).toBe('B');expect(d.seq).toBeGreaterThan(seq);expect(d.checkpointCovered).toBe(false)
  d.resumePersistenceTimers();await vi.advanceTimersByTimeAsync(1000);expect(rows.get(branch)?.text).toBe('B');expect(rows.get(branch)?.editSeq).toBe(d.seq)
 })
 it('a cancelled/paused navigation hold does not postpone the existing first-dirty recovery deadline',async()=>{
  const d=make();d.edit('B');await vi.advanceTimersByTimeAsync(10000)
  d.pausePersistenceTimers();await vi.advanceTimersByTimeAsync(6000)
  expect(checkpoints()).toHaveLength(0)
  d.resumePersistenceTimers();await vi.advanceTimersByTimeAsync(0)
  expect(checkpoints()).toHaveLength(1);expect(checkpoints()[0]![2].text).toBe('B')
  expect(d.checkpointCovered).toBe(true)
 })
 it('an IME crossing the deadline checkpoints the completed input immediately after composition',async()=>{
  const d=make();d.edit('B');await vi.advanceTimersByTimeAsync(14000)
  d.setComposing(true);await vi.advanceTimersByTimeAsync(2000)
  expect(checkpoints()).toHaveLength(0)
  d.edit('B completed');d.setComposing(false);await vi.advanceTimersByTimeAsync(0)
  expect(checkpoints()).toHaveLength(1);expect(checkpoints()[0]![2].text).toBe('B completed')
 })
 it('continuous accepted edits never slide the maximum window and the first new edit starts the next one',async()=>{
  const d=make();d.edit('B0')
  for(let i=1;i<=14;i++){await vi.advanceTimersByTimeAsync(1000);d.edit('B'+i)}
  expect(checkpoints()).toHaveLength(0);await vi.advanceTimersByTimeAsync(1000)
  expect(checkpoints()).toHaveLength(1);expect(checkpoints()[0]![2].text).toBe('B14')
  d.edit('Next');await vi.advanceTimersByTimeAsync(14999);expect(checkpoints()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1);expect(checkpoints()).toHaveLength(2);expect(checkpoints()[1]![2].text).toBe('Next')
 })
 it('a late original acknowledgement does not restart the recovery deadline for newer unsaved text',async()=>{
  const started=deferred<void>(),gate=deferred<void>(),ordinary=call.getMockImplementation()!
  call.mockImplementation(async(url,method,body,...tail)=>{
   if(url.endsWith('/content')){started.resolve();await gate.promise}
   return ordinary(url,method,body,...tail)
  })
  const d=make();d.edit('B');await vi.advanceTimersByTimeAsync(14000)
  const saving=d.save();await started.promise;d.edit('C')
  await vi.advanceTimersByTimeAsync(2000);expect(checkpoints()).toHaveLength(0)
  gate.resolve();expect(await saving).toBe(true);await vi.advanceTimersByTimeAsync(0)
  expect(current.text).toBe('B');expect(d.text).toBe('C');expect(checkpoints()).toHaveLength(1);expect(checkpoints()[0]![2].text).toBe('C')
 })
 it('recovery errors pace attempts and never disable the already scheduled automatic original save',async()=>{
  const idle=ws.session.save.idleMs;ws.session.save.idleMs=20000
  try{
    ws.saveTrigger='auto';failRecovery=true;const d=make();d.edit('B')
    await vi.advanceTimersByTimeAsync(15000);expect(checkpoints()).toHaveLength(1);expect(d.recoveryError).toMatch(/未保存/)
    expect(d.paused).toBe(false);expect(originals()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(5000);expect(originals()).toHaveLength(1);expect(current.text).toBe('B')
    expect(d.recoveryError).toBe('');expect(d.checkpointCovered).toBe(true)
  }finally{ws.session.save.idleMs=idle}
 })
 it('losing the editing lease does not discard previously accepted dirty text or require a foreign lease for recovery',async()=>{
  const d=make();d.edit('B');d.lease=undefined
  expect(d.editable).toBe(false);expect(await d.checkpointRecovery()).toBe(true)
  expect(checkpoints()).toHaveLength(1);expect(checkpoints()[0]![2]).toMatchObject({kind:'recovery',text:'B'})
  expect(d.text).toBe('B');expect(originals()).toHaveLength(0);expect(await d.saveLatest()).toBe(false)
 })
})
