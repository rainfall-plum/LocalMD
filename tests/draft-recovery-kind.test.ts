import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, vi } from 'vitest'
import { loadConfig } from '../src/config'
import { Journal } from '../src/storage/journal'
import { Storage } from '../src/storage'
import { createServer } from '../src/server'

async function fixture(){
  const base=await mkdtemp(path.join(tmpdir(),'LocalMD-kind-test-'))
  const root=path.join(base,'notes'),ro=path.join(base,'read-only')
  const cfg=loadConfig('localmd.example.yaml')
  await mkdir(root);await mkdir(ro)
  cfg.roots=[{id:'edit',path:root,access:'edit'},{id:'read',path:ro,access:'read'}]
  Object.assign(cfg.storage,{stateDir:path.join(base,'state'),imageDir:path.join(base,'images')})
  await mkdir(cfg.storage.stateDir)
  Object.assign(cfg.scan,{settleMs:100,openCheckSeconds:1})
  cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.lan!.sharesFile=path.join(base,'shares.yaml')
  async function cleanup(){
    if(path.dirname(base)===tmpdir()&&path.basename(base).startsWith('LocalMD-kind-test-'))
      await rm(base,{recursive:true,force:true,maxRetries:4})
  }
  return {base,root,ro,cfg,cleanup}
}
const data=(text:string,editSeq:number,baseRev='base',baseText='original')=>({text,editSeq,baseRev,baseText})
const known={statusCode:409,code:'DRAFT_KIND_CHANGED'}

test('additive old SQLite migration retains text, revisions, watermark and immutable kinds even after deletion or restart',async()=>{
  const {cfg,cleanup}=await fixture()
  const filename=path.join(cfg.storage.stateDir,'state.sqlite')
  const now=Date.now()
  let journal:Journal|undefined,raw:DatabaseSync|undefined
  try{
    // The exact legacy tables have no kind columns. Do not simulate migration
    // with an already upgraded empty database.
    raw=new DatabaseSync(filename)
    raw.exec('CREATE TABLE drafts(doc TEXT,branch TEXT,text TEXT,baseText TEXT,baseRev TEXT,editSeq INTEGER,updatedAt INTEGER,PRIMARY KEY(doc,branch));CREATE TABLE saved_sequences(doc TEXT,branch TEXT,editSeq INTEGER,updatedAt INTEGER,PRIMARY KEY(doc,branch))')
    raw.prepare('INSERT INTO drafts VALUES(?,?,?,?,?,?,?)').run('doc','legacy','旧草稿 😀','初始','old-rev',5,now)
    raw.prepare('INSERT INTO saved_sequences VALUES(?,?,?,?)').run('doc','consumed',7,now)
    raw.close();raw=undefined

    journal=new Journal(cfg,true)
    expect(journal.drafts('doc')).toEqual([{branch:'legacy',kind:'draft',text:'旧草稿 😀',baseText:'初始',baseRev:'old-rev',editSeq:5,updatedAt:now}])
    expect(()=>journal!.putDraft('doc','legacy',{...data('different',6),kind:'recovery'})).toThrowError(expect.objectContaining(known))
    expect(()=>journal!.putDraft('doc','consumed',{...data('different',8),kind:'recovery'})).toThrowError(expect.objectContaining(known))
    expect(journal.putDraft('doc','consumed',data('late',7)).status).toBe('stale')
    expect(journal.putDraft('doc','direct',{...data('恢复 😀',1),kind:'recovery'}).saved).toBe(true)
    expect(journal.putDraft('doc','direct',{...data('恢复 😀',1),kind:'recovery'}).status).toBe('unchanged')
    expect(journal.putDraft('doc','direct',{...data('other',1),kind:'recovery'}).status).toBe('conflict')
    expect(()=>journal!.putDraft('doc','direct',data('old client would convert this',2))).toThrowError(expect.objectContaining(known))

    journal.deleteDraft('doc','direct',1,true)
    expect(journal.putDraft('doc','direct',{...data('stale',1),kind:'recovery'}).status).toBe('stale')
    journal.close();journal=undefined

    // The kind tombstone is independent of a remaining draft row, and the
    // old saved_sequences four-field INSERT remains compatible.
    journal=new Journal(cfg,true)
    expect(()=>journal!.putDraft('doc','direct',data('wrong kind',2))).toThrowError(expect.objectContaining(known))
    expect(journal.putDraft('doc','direct',{...data('recovered again',2),kind:'recovery'}).saved).toBe(true)
    expect(journal.drafts('doc').find(d=>d.branch==='legacy')?.text).toBe('旧草稿 😀')
    // An original commit can legitimately happen before the first fallback
    // checkpoint. Such a watermark cannot force the future kind to draft.
    journal.finish('doc',{branch:'saved-first',requestId:randomUUID(),baseRev:'base',editSeq:4},'fingerprint',{baseRev:'next',mtimeNs:'0'})
    expect(journal.putDraft('doc','saved-first',{...data('new edit',4),kind:'recovery'}).status).toBe('stale')
    expect(journal.putDraft('doc','saved-first',{...data('new edit',5),kind:'recovery'}).saved).toBe(true)

    raw=new DatabaseSync(filename)
    expect(raw.prepare('PRAGMA table_info(saved_sequences)').all().map(row=>row.name)).toEqual(['doc','branch','editSeq','updatedAt'])
    raw.prepare('INSERT INTO saved_sequences VALUES(?,?,?,?)').run('doc','old-write-compatible',9,now)
    // A rollback/old API client that omits kind must not relabel an existing
    // recovery. It may still write ordinary drafts using the old SQL.
    expect(()=>raw!.prepare('INSERT OR REPLACE INTO drafts(doc,branch,text,baseText,baseRev,editSeq,updatedAt) VALUES(?,?,?,?,?,?,?)')
      .run('doc','direct','wrong','original','base',99,now)).toThrow(/draft branch kind changed/)
    raw.prepare('INSERT INTO drafts(doc,branch,text,baseText,baseRev,editSeq,updatedAt) VALUES(?,?,?,?,?,?,?)')
      .run('doc','old-client','normal','original','base',1,now)
    expect(journal.drafts('doc').find(d=>d.branch==='old-client')?.kind).toBe('draft')
    expect(journal.drafts('doc').find(d=>d.branch==='direct')?.text).toBe('recovered again')
    expect(journal.draftSummary()).toMatchObject([{doc:'doc',count:4,draftCount:2,recoveryCount:2}])
    const usage=journal.usage()
    expect(usage.drafts.count).toBe(4);expect(usage.normalDrafts.count).toBe(2);expect(usage.recovery.count).toBe(2)
    expect(usage.drafts.bytes).toBe(usage.normalDrafts.bytes+usage.recovery.bytes)
  }finally{raw?.close();journal?.close();await cleanup()}
},12000)

test('real owner routes separate recoveries from legacy drafts, preserve exact bytes, reject conflicts and isolate lost identity',async()=>{
  const {root,ro,cfg,cleanup}=await fixture()
  let server:Awaited<ReturnType<typeof createServer>>|undefined
  const file=path.join(root,'original.md')
  const initial='初始\n正文\n', physical=(s:string)=>'\ufeff'+s.replaceAll('\n','\r\n')
  const headers:Record<string,string>={}
  const call=(url:string,method:'GET'|'PUT'|'POST'|'DELETE'='GET',payload?:object,etag?:string)=>
    server!.app.inject({method,url:'/api'+url,headers:{...headers,...(etag?{'if-none-match':etag}:{})},payload})
  async function connect(){
    server=await createServer(cfg)
    headers.host=new URL(server.origin).host;headers.origin=server.origin
    delete headers.cookie;delete headers['x-csrf-token']
    const denied=await call('/library/usage');expect(denied.statusCode).toBe(401)
    const sess=await call('/session','POST',{ticket:server.ticket().split('#')[1]})
    expect(sess.statusCode).toBe(200)
    headers.cookie=String(sess.headers['set-cookie']).split(';')[0]!
    headers['x-csrf-token']=sess.json().csrf
  }
  try{
    await writeFile(file,physical(initial));await writeFile(path.join(ro,'readonly.md'),'read-only')
    await connect()
    const docs=(await call('/catalog')).json().docs
    const doc=docs.find((d:any)=>d.path==='original.md').docId,readonly=docs.find((d:any)=>d.path==='readonly.md').docId
    const endpoint='/docs/'+doc,normal=endpoint+'/drafts/history',recovery=endpoint+'/drafts/live'
    const snap=await call(endpoint),rev=snap.json().baseRev
    const old=data('historical normal',3,rev,initial)
    const first={...data('direct first\n',4,rev,initial),kind:'recovery'}
    expect((await call(normal,'PUT',old)).json().status).toBe('updated')
    expect((await call(recovery,'PUT',first)).json().status).toBe('updated')
    expect((await call(recovery,'PUT',first)).json().status).toBe('unchanged')
    expect((await call(recovery,'PUT',{...first,text:'different'})).json().status).toBe('conflict')
    expect((await call(recovery,'PUT',{...first,editSeq:2})).json().status).toBe('stale')
    expect((await call(recovery,'PUT',{...first,editSeq:5,kind:'draft'})).json().code).toBe('DRAFT_KIND_CHANGED')
    expect((await call(recovery,'PUT',{...first,kind:'not-a-kind'})).statusCode).toBe(400)
    expect((await call('/docs/'+readonly+'/drafts/forbidden','PUT',first)).statusCode).toBe(403)
    expect((await call(recovery,'DELETE',{editSeq:3,exact:true})).statusCode).toBe(409)
    expect(await readFile(file,'utf8')).toBe(physical(initial))
    const checkpoint=await call(endpoint)
    expect(checkpoint.json().drafts).toEqual(expect.arrayContaining([
      expect.objectContaining({branch:'history',kind:'draft',...old}),
      expect.objectContaining({branch:'live',...first})]))
    const usage=(await call('/library/usage')).json()
    expect(usage.drafts.count).toBe(2);expect(usage.normalDrafts.count).toBe(1);expect(usage.recovery.count).toBe(1)
    expect(usage.draftDocs).toMatchObject([{doc,count:2,draftCount:1,recoveryCount:1}])
    expect((await call(endpoint,'GET',undefined,String(checkpoint.headers.etag))).statusCode).toBe(304)

    // Newer recovery must survive an earlier confirmed edit under this branch.
    const latest={...first,text:'direct latest\n',editSeq:5}
    expect((await call(recovery,'PUT',latest)).json().saved).toBe(true)
    expect((await call(endpoint,'GET',undefined,String(checkpoint.headers.etag))).statusCode).toBe(200)
    const lease=(await call(endpoint+'/lease','POST',{action:'acquire',tabId:'owner'})).json()
    const commit=async(text:string,editSeq:number,baseRev:string,branch='live',requestId=randomUUID())=>
      call(endpoint+'/content','PUT',{...lease,branch,requestId,text,editSeq,baseRev})
    const saved=await commit(first.text,4,rev)
    expect(saved.statusCode).toBe(200);expect(await readFile(file,'utf8')).toBe(physical(first.text))
    expect((await call(endpoint)).json().drafts).toEqual(expect.arrayContaining([expect.objectContaining({branch:'live',editSeq:5,text:latest.text}),expect.objectContaining({branch:'history',kind:'draft'})]))
    const savedLatest=await commit(latest.text,5,saved.json().baseRev)
    expect(savedLatest.statusCode).toBe(200);expect(await readFile(file,'utf8')).toBe(physical(latest.text))
    expect((await call(endpoint)).json().drafts.map((d:any)=>[d.branch,d.kind])).toEqual([['history','draft']])
    expect((await call(recovery,'PUT',latest)).json().status).toBe('stale')
    expect((await call(recovery,'PUT',{...latest,editSeq:6,kind:'draft'})).statusCode).toBe(409)
    const history=(await call(endpoint+'/history')).json()
    expect(history).toHaveLength(2)
    const usageAfter=(await call('/library/usage')).json()
    expect(usageAfter.recovery.count).toBe(0);expect(usageAfter.normalDrafts.count).toBe(1)

    // Failure retaining exact body under a newer external disk revision.
    const next={...latest,text:'not committed recovery\n',editSeq:6,baseRev:savedLatest.json().baseRev,baseText:latest.text}
    expect((await call(recovery,'PUT',next)).json().saved).toBe(true)
    await writeFile(file,physical('external revision\n'))
    const collision=await commit(next.text,6,next.baseRev)
    expect(collision.statusCode).toBe(409)
    expect(await readFile(file,'utf8')).toBe(physical('external revision\n'))
    expect((await call(endpoint)).json().drafts).toEqual(expect.arrayContaining([expect.objectContaining({branch:'live',kind:'recovery',text:next.text})]))
    expect((await call(endpoint+'/lease','POST',{action:'release',tabId:'owner',token:lease.token})).statusCode).toBe(200)

    // A later occupant of the same path never inherits any other document's
    // private records. The old data stays separately discoverable and copied.
    await unlink(file)
    await vi.waitFor(async()=>expect((await call('/catalog')).json().docs.some((d:any)=>d.docId===doc)).toBe(false),{timeout:6000})
    await writeFile(file,'replacement occupant')
    await vi.waitFor(async()=>expect((await call('/catalog')).json().docs.some((d:any)=>d.path==='original.md'&&d.docId!==doc)).toBe(true),{timeout:6000})
    const occupant=(await call('/catalog')).json().docs.find((d:any)=>d.path==='original.md').docId
    expect((await call('/docs/'+occupant)).json().drafts).toEqual([])
    await server!.close();server=undefined
    await connect()
    expect((await call('/docs/'+occupant)).json().drafts).toEqual([])
    const orphan=(await call('/library/unlocated-drafts/'+doc)).json()
    expect(orphan).toEqual(expect.arrayContaining([expect.objectContaining({branch:'history',kind:'draft'}),expect.objectContaining({branch:'live',kind:'recovery'})]))
    expect((await call('/library/unlocated-drafts/'+doc+'/live')).json()).toEqual({text:next.text,kind:'recovery'})
    const stats=(await call('/library/usage')).json()
    expect(stats.unlocatedDraftDocs).toMatchObject([{doc,count:2,draftCount:1,recoveryCount:1}])
    expect(await readFile(file,'utf8')).toBe('replacement occupant')
  }finally{await server?.close();await cleanup()}
},30000)

test('unwritable private journal refuses recovery and does not claim a durable record',async()=>{
  const {cfg,cleanup}=await fixture()
  const journal=new Journal(cfg,false)
  try{
    expect(()=>journal.putDraft('doc','recovery',{...data('unsaved',1),kind:'recovery'})).toThrowError(expect.objectContaining({statusCode:507}))
    expect(journal.drafts('doc')).toEqual([])
    expect(journal.usage().recovery.count).toBe(0)
  }finally{journal.close();await cleanup()}
})


test.each(['displaced backup','staged temporary'])('restart reconciles %s without consuming independent recovery and historical branches',async artifact=>{
  const {root,cfg,cleanup}=await fixture()
  const file=path.join(root,'pending.md'), original='before replacement', candidate='direct candidate', external='external after crash'
  let storage:Storage|undefined,journal:Journal|undefined
  try{
    await writeFile(file,original)
    storage=new Storage(cfg);await storage.start()
    const doc=storage.catalog().docs.find(item=>item.path==='pending.md')!.docId
    const snapshot=await storage.read(doc)
    await storage.close();storage=undefined

    const token=randomUUID(),requestId=randomUUID()
    journal=new Journal(cfg,true)
    expect(journal.putDraft(doc,'historical',data('historical draft',3,snapshot.baseRev,snapshot.text)).saved).toBe(true)
    expect(journal.putDraft(doc,'direct',{...data(candidate,7,snapshot.baseRev,snapshot.text),kind:'recovery'}).saved).toBe(true)
    const before=await journal.snapshot(Buffer.from(original)),next=await journal.snapshot(Buffer.from(candidate))
    journal.prepare({doc,token,requestId,fingerprint:'fixture',time:Date.now(),previous:before,candidate:next,candidateStored:true,
      size:Buffer.byteLength(original),baseRev:snapshot.baseRev,branch:'direct',editSeq:7})
    journal.close();journal=undefined
    await writeFile(path.join(root,'.localmd-'+token+(artifact==='displaced backup'?'.bak':'.tmp')),artifact==='displaced backup'?original:candidate)
    await writeFile(file,external)

    // Use the real production startup reconciler, not a mocked save success.
    storage=new Storage(cfg);await storage.start()
    expect(await readFile(file,'utf8')).toBe(external)
    expect(()=>storage!.operation(requestId)).toThrowError(expect.objectContaining({code:'CONFLICT'}))
    expect(storage.drafts(doc)).toEqual(expect.arrayContaining([
      expect.objectContaining({branch:'historical',kind:'draft',text:'historical draft',editSeq:3}),
      expect.objectContaining({branch:'direct',kind:'recovery',text:candidate,editSeq:7})]))
    const copies=await Promise.all(storage.history(doc).map(v=>storage!.version(doc,v.version)))
    expect(copies.map(v=>v.text).sort()).toEqual([original,candidate].sort())
    expect(storage.usage().recovery.count).toBe(1)
  }finally{journal?.close();await storage?.close();await cleanup()}
},15000)
