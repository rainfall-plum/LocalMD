import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { access, mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, it, vi } from 'vitest'
import { loadConfig, type Config } from '../src/config.js'
import { createServer } from '../src/server.js'
import { createVisitorRoutes } from '../src/lan-server.js'
import { LanPolicy } from '../src/lan-policy.js'
import { Storage } from '../src/storage.js'
import { Journal } from '../src/storage/journal.js'

vi.mock('node:fs/promises',async original=>{
  const real=await original<typeof import('node:fs/promises')>()
  return {...real,access:vi.fn(real.access),open:vi.fn(real.open),unlink:vi.fn(real.unlink)}
})

const limit=30_000, old='project/note.md', side='neighbor/note.md', ordinary='project/ordinary.md'
const bytes=(s:string)=>Buffer.from('\uFEFF'+s.replaceAll('\n','\r\n'))
const A='# 原件历史标识\n', B='# 独立占位标识\n', C='# 第二代占位标识\n'
type App=Awaited<ReturnType<typeof createServer>>
type FileRow={docId:string;path:string;rootId:string}
type Recycled={token:string;original:string;root:string;backup:string}
type Doc={text:string;baseRev:string;drafts:{text:string;baseText:string;branch:string}[]}
type Lease={token:string;epoch:number}
let base:string, notes:string, state:string,cfg:Config,server:App|undefined,session:{cookie:string;csrf:string}
const target=(id:string)=>'/api/docs/'+id
const filename=(f:string)=>path.join(notes,f)
const absent=async(f:string)=>await assert.rejects(stat(f),{code:'ENOENT'})
const exact=async(f:string,s:string)=>assert.deepEqual(await readFile(filename(f)),bytes(s))
const bind=async(p=0)=>{
  const s=net.createServer();s.listen(p,'127.0.0.1');await once(s,'listening')
  const n=(s.address() as net.AddressInfo).port;await new Promise<void>((ok,no)=>s.close(e=>e?no(e):ok()))
  return n
}
async function stop(){
  if(!server)return
  const s=server;server=undefined
  await s.close();assert.equal(await bind(cfg.server.port),cfg.server.port)
}
async function start(){
  cfg.server.port=await bind()
  assert.notEqual(cfg.server.port,17680)
  server=await createServer(cfg)
  await server.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  const ticket=new URL(server.ticket()).hash.slice(1)
  const login=await fetch(server.origin+'/api/session',{method:'POST',headers:{origin:server.origin,'content-type':'application/json'},body:JSON.stringify({ticket})})
  assert.equal(login.status,200)
  session={cookie:login.headers.get('set-cookie')!.split(';')[0]!,csrf:(await login.json()).csrf}
}
const req=(url:string,method='GET',data?:object)=>fetch(server!.origin+url,{
  method,headers:{cookie:session.cookie,origin:server!.origin,'x-csrf-token':session.csrf,...(data?{'content-type':'application/json'}:{})},
  ...(data?{body:JSON.stringify(data)}:{}),signal:AbortSignal.timeout(8000),
})
const read=async<T>(url:string)=>{const r=await req(url);assert.equal(r.status,200,url);return await r.json() as T}
const files=()=>read<{docs:FileRow[]}>('/api/catalog').then(j=>j.docs)
const get=(id:string)=>read<Doc>(target(id))
const history=(id:string)=>read<{version:string}[]>(target(id)+'/history')
const bin=()=>read<{entries:Recycled[]}>('/api/library/recycle').then(j=>j.entries)
const op=(action:string,opt:object)=>req('/api/library/files','POST',{action,root:'notes',...opt})
const checked=async(rr:Promise<Response>,status:number,code?:string)=>{
  const r=await rr,body=await r.json();assert.equal(r.status,status,JSON.stringify(body).slice(0,340))
  if(code)assert.equal(body.code,code);return body
}
async function at(relative:string){
  for(const deadline=Date.now()+8400;Date.now()<deadline;){
    const row=(await files()).find(d=>d.path===relative)
    if(row)return row
    await new Promise(r=>setTimeout(r,65))
  }
  throw new Error('missing path '+relative)
}
const lock=async(id:string,tabId:string)=>await checked(req(target(id)+'/lease','POST',{action:'acquire',tabId}),200) as Lease
const release=(id:string,tabId:string,lease:Lease)=>checked(req(target(id)+'/lease','POST',{action:'release',tabId,token:lease.token}),200)
async function save(id:string,s:string){
  const tabId=randomUUID(),lease=await lock(id,tabId)
  try{
    const snap=await get(id)
    await checked(req(target(id)+'/content','PUT',{...lease,baseRev:snap.baseRev,text:s,branch:randomUUID(),editSeq:1,requestId:randomUUID()}),200)
  }finally{await release(id,tabId,lease)}
}
async function draft(id:string,s:string){
  const snap=await get(id),branch=randomUUID()
  const body=await checked(req(target(id)+'/drafts/'+branch,'PUT',{baseRev:snap.baseRev,text:s,baseText:snap.text,editSeq:1}),200)
  assert.equal(body.saved,true);return branch
}
const search=async(q:string)=>{
  const r=await req('/api/library/search','POST',{q,prefix:'',caseSensitive:false,whole:false,regex:false})
  assert.equal(r.status,200)
  return (await r.json()).hits.map((h:{docId:string})=>h.docId)
}
const dbPath=()=>path.join(state,'state.sqlite')
function query<T>(sql:string,...args:string[]):T[]{
  const db=new DatabaseSync(dbPath(),{readOnly:true});try{return db.prepare(sql).all(...args) as unknown as T[]}finally{db.close()}
}
function dbExec(fn:(db:DatabaseSync)=>void){
  const db=new DatabaseSync(dbPath());db.exec('PRAGMA busy_timeout = 3000');try{fn(db)}finally{db.close()}
}
const historyText=(id:string,v:string)=>read<{text:string}>(target(id)+'/history/'+v).then(r=>r.text)
const backup=(token:string)=>path.join(state,'recycle',token)
async function legacyDeleted(id:string,content:string){
  const token=randomUUID();await mkdir(path.dirname(backup(token)),{recursive:true});await writeFile(backup(token),bytes(content))
  dbExec(db=>db.prepare('INSERT INTO recycle VALUES(?,?,?,?,?)').run(token,'notes',old,id,Date.now()))
  return token
}
async function useGuest(oldId:string,occupantId:string){
  const cfgGuest={...cfg,storage:{...cfg.storage}}
  await writeFile(cfg.lan!.sharesFile,JSON.stringify({version:1,enabled:true,files:[{root:'notes',path:old}],folders:[],excludeFiles:[]}))
  const storage=new Storage(cfgGuest);await storage.start()
  try {
    const guest=await createVisitorRoutes({files:storage,policy:new LanPolicy(cfg.lan!.sharesFile),web:path.resolve('dist/web')})
    let origin='',p=0
    try {
      origin=await guest.listen({host:'127.0.0.1',port:0});p=(guest.server.address() as net.AddressInfo).port
      assert.equal((guest.server.address() as net.AddressInfo).address,'127.0.0.1')
      const catalog=await (await fetch(origin+'/api/visitor/catalog')).json()
      assert.deepEqual(catalog.docs.map((d:{id:string})=>d.id),[occupantId])
      assert.equal((await fetch(origin+'/api/visitor/docs/'+oldId)).status,404)
      const current=await fetch(origin+'/api/visitor/docs/'+occupantId);assert.equal(current.status,200)
      const body=await current.json();assert.equal(body.id,occupantId);assert.equal(body.text,B);assert.equal(body.drafts,undefined)
      assert.equal((await fetch(origin+'/api/visitor/docs/'+occupantId,{headers:{'If-None-Match':current.headers.get('etag')!}})).status,304)
    }finally{await guest.close();if(p)await bind(p)}
  }finally{await storage.close()}
  // Existing policy is by path; do not carry an explicit rule to a moved document.
  await writeFile(cfg.lan!.sharesFile,JSON.stringify({version:1,enabled:false,files:[],folders:[],excludeFiles:[]}))
}
beforeEach(async()=>{
  base=await mkdtemp(path.join(tmpdir(),'lmd-recycle-identity-test-'))
  notes=path.join(base,'notes');state=path.join(base,'state')
  await mkdir(path.dirname(filename(old)),{recursive:true});await mkdir(path.dirname(filename(side)),{recursive:true})
  await writeFile(filename(old),bytes(A));await writeFile(filename(side),bytes('# 无关同名\n'))
  await writeFile(filename(ordinary),bytes('# 普通文档\n'))
  await sharp({create:{width:11,height:7,channels:3,background:'#124488'}}).png().toFile(path.join(path.dirname(filename(old)),'cover.png'))
  cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}];cfg.storage.stateDir=state;cfg.storage.imageDir=path.join(base,'images')
  cfg.lan!.sharesFile=path.join(base,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.scan.settleMs=115
  await start()
})
afterEach(async()=>{
  try{await stop()}
  finally{
    const abs=await realpath(base)
    assert.equal(path.dirname(abs).toLowerCase(),(await realpath(tmpdir())).toLowerCase())
    assert.ok(path.basename(abs).startsWith('lmd-recycle-identity-test-'))
    await rm(abs,{recursive:true,force:true,maxRetries:4,retryDelay:230})
  }
})

describe('active recycle records reserve logical document identity',()=>{
  it('keeps old bookmark, draft, history and favorite separate from successive same-path occupants, including two simultaneously recycled entries',async()=>{
    const original=await at(old),sibling=await at(side)
    const originalSaved=A+'一期正文。\n',originalDraft=originalSaved+'A草稿。\n'
    await save(original.docId,originalSaved);await draft(original.docId,originalDraft)
    const originalHistory=await history(original.docId);assert.equal(originalHistory.length,1)
    assert.equal(await historyText(original.docId,originalHistory[0]!.version),A)
    await checked(req('/api/library/settings','PUT',{revision:0,pinnedAt:0,pinned:null,order:{},favorites:[original.docId],tabs:[]}),200)
    await checked(op('trash',{source:old}),200);await absent(filename(old))
    const oldBin=(await bin())[0]!;assert.equal(oldBin.backup,'present')
    assert.deepEqual(await readFile(backup(oldBin.token)),bytes(originalSaved))
    await checked(op('create',{target:old}),409,'RECYCLED')
    await checked(op('copy',{source:side,target:old}),409,'RECYCLED')
    await checked(op('move',{source:ordinary,target:old}),409,'RECYCLED')
    await absent(filename(old))
    await checked(req(target(original.docId)),404,'NOT_FOUND')
    await writeFile(filename(old),bytes(B))
    const occupant=await at(old)
    assert.notEqual(occupant.docId,original.docId);assert.notEqual(occupant.docId,sibling.docId)
    await checked(req(target(original.docId)+'/history'),404,'NOT_FOUND')
    await checked(req(target(original.docId)+'/history/'+originalHistory[0]!.version),404,'NOT_FOUND')
    await checked(req(target(original.docId)+'/images?path=cover.png'),404,'NOT_FOUND')
    assert.equal((await req(target(occupant.docId)+'/images?path=cover.png')).status,200)
    assert.equal((await get(occupant.docId)).drafts.length,0)
    assert.deepEqual(await history(occupant.docId),[])
    assert.deepEqual(await search('原件历史标识'),[])
    assert.deepEqual(await search('独立占位标识'),[occupant.docId])
    await useGuest(original.docId,occupant.docId)
    const occupiedSnapshot=await stat(filename(old),{bigint:true})
    await checked(op('restore',{token:oldBin.token}),409,'EXISTS')
    await exact(old,B)
    assert.equal((await stat(filename(old),{bigint:true})).mtimeNs,occupiedSnapshot.mtimeNs)
    assert.deepEqual(await readFile(backup(oldBin.token)),bytes(originalSaved))
    await stop();await start()
    assert.equal((await at(old)).docId,occupant.docId)
    const bSave=B+'只归属B的已保存部分。\n',bDraft=bSave+'B草稿。\n'
    await save(occupant.docId,bSave);await draft(occupant.docId,bDraft)
    assert.equal((await get(occupant.docId)).drafts[0]!.text,bDraft)
    assert.equal(await historyText(occupant.docId,(await history(occupant.docId))[0]!.version),B)
    await checked(req(target(original.docId)+'/lease','POST',{action:'acquire',tabId:'retired'}),404,'NOT_FOUND')
    const moved='project/occupant-renamed.md'
    assert.equal((await checked(op('rename',{source:old,target:moved}),200)).file.docId,occupant.docId)
    await absent(filename(old));await exact(moved,bSave)
    assert.equal((await get(occupant.docId)).drafts[0]!.text,bDraft)
    await writeFile(filename(old),bytes(C))
    const second=await at(old);assert.notEqual(second.docId,occupant.docId);assert.notEqual(second.docId,original.docId)
    const secondSaved=C+'已保存。\n',secondDraft=secondSaved+'C草稿。\n'
    await save(second.docId,secondSaved);await draft(second.docId,secondDraft)
    await checked(op('trash',{source:old}),200)
    const both=await bin();assert.equal(both.length,2)
    const secondBin=both.find(r=>r.token!==oldBin.token)!
    assert.equal(secondBin.original,old);assert.equal(oldBin.original,old)
    assert.deepEqual(await readFile(backup(secondBin.token)),bytes(secondSaved))
    assert.deepEqual(await readFile(backup(oldBin.token)),bytes(originalSaved))
    await stop();await start()
    assert.equal((await bin()).length,2)
    await checked(req(target(second.docId)),404,'NOT_FOUND')
    await checked(op('restore',{token:oldBin.token}),200)
    assert.equal((await at(old)).docId,original.docId)
    assert.equal((await get(original.docId)).drafts[0]!.text,originalDraft)
    assert.deepEqual(await history(original.docId),originalHistory)
    await checked(op('restore',{token:secondBin.token}),409,'EXISTS')
    assert.deepEqual(await readFile(backup(secondBin.token)),bytes(secondSaved))
    const finalA='project/original-alternate.md'
    await checked(op('move',{source:old,target:finalA}),200)
    assert.equal((await checked(op('restore',{token:secondBin.token}),200)).file.docId,second.docId)
    await exact(old,secondSaved);await exact(finalA,originalSaved);await exact(moved,bSave);await exact(side,'# 无关同名\n')
    assert.deepEqual(await bin(),[])
    assert.deepEqual(await search('原件历史标识'),[original.docId])
    assert.deepEqual(await search('独立占位标识'),[occupant.docId])
    assert.equal((await get(second.docId)).drafts[0]!.text,secondDraft)
    assert.deepEqual((await read<{value:{favorites:string[]}}>('/api/library/settings')).value.favorites,[original.docId])
    const unaffected=await at(ordinary)
    await rename(filename(ordinary),path.join(base,'ordinary-retired.md'))
    await writeFile(filename(ordinary),bytes('# 普通外部替换\n'))
    for(const deadline=Date.now()+8000;;){
      const readLatest=await req(target(unaffected.docId))
      if(readLatest.ok && (await readLatest.json()).text==='# 普通外部替换\n')break
      assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,50))
    }
    assert.equal((await at(ordinary)).docId,unaffected.docId)
  },limit)

  it('uses a legacy projection with no startup migration; keeps new writes and their ID on rename, atomically rolling a refused identity transaction back',async()=>{
    const original=await at(old), aSaved=A+'旧版已保存。\n', aDraft=aSaved+'旧版草稿。\n'
    await save(original.docId,aSaved);await draft(original.docId,aDraft)
    await stop()
    const token=await legacyDeleted(original.docId,aSaved)
    await writeFile(filename(old),bytes(B));await start()
    const projected=(await at(old)).docId
    assert.notEqual(projected,original.docId)
    assert.deepEqual(query('SELECT token FROM recycle_bindings'),[])
    await checked(req(target(original.docId)+'/history'),404,'NOT_FOUND')
    await checked(op('restore',{token}),409,'EXISTS')
    const bSaved=B+'新投影文件自己的写入。\n',bDraft=bSaved+'自己的草稿。\n'
    await save(projected,bSaved);await draft(projected,bDraft)
    assert.equal((await get(projected)).drafts[0]!.text,bDraft)
    const bHist=await history(projected)
    assert.equal(await historyText(projected,bHist[0]!.version),B)
    await stop();await start()
    assert.equal((await at(old)).docId,projected)
    assert.deepEqual(query('SELECT token FROM recycle_bindings'),[])
    const moved='project/legacy-occupant-moved.md'
    dbExec(db=>db.exec("CREATE TRIGGER reject_test_alias BEFORE INSERT ON document_aliases BEGIN SELECT RAISE(ABORT,'test fixture rejects alias'); END;"))
    await checked(op('rename',{source:old,target:moved}),500)
    assert.deepEqual(query('SELECT token FROM recycle_bindings'),[])
    assert.equal((await at(old)).docId,projected);await exact(old,bSaved);await absent(filename(moved))
    assert.deepEqual(await readFile(backup(token)),bytes(aSaved))
    dbExec(db=>db.exec('DROP TRIGGER reject_test_alias'))
    assert.equal((await checked(op('rename',{source:old,target:moved}),200)).file.docId,projected)
    assert.equal(query<{token:string}>('SELECT token FROM recycle_bindings')[0]!.token,token)
    assert.equal((await get(projected)).drafts[0]!.text,bDraft);assert.deepEqual(await history(projected),bHist)
    const restore=await checked(op('restore',{token}),200)
    assert.equal(restore.file.docId,original.docId)
    await exact(old,aSaved);await exact(moved,bSaved);assert.equal((await get(original.docId)).drafts[0]!.text,aDraft)
    assert.equal(await historyText(original.docId,(await history(original.docId))[0]!.version),A)
    assert.deepEqual(query('SELECT token FROM recycle_bindings'),[])
  },limit)

  it('does not deliver a stale conditional response when a real recycle completes between path validation and the cached reply',async()=>{
    const original=await at(old)
    const previous=await req(target(original.docId))
    assert.equal(previous.status,200)
    const etag=previous.headers.get('etag')!
    await previous.text()
    const conditional=()=>fetch(server!.origin+target(original.docId),{headers:{cookie:session.cookie,'if-none-match':etag},signal:AbortSignal.timeout(8000)})
    const stable=await conditional();assert.equal(stable.status,304);assert.equal(await stable.text(),'')
    let signal!:()=>void,unhold!:()=>void,armed=true
    const reached=new Promise<void>(r=>signal=r),pending=new Promise<void>(r=>unhold=r)
    const mock=vi.mocked(access),real=mock.getMockImplementation()!
    mock.mockImplementation(async (file,mode)=>{
      await real(file,mode)
      if (armed && file===filename(old) && mode===4) {
        armed=false
        signal()
        await pending
      }
    })
    try {
      const stale=conditional()
      void stale.catch(()=>{})
      let timer: ReturnType<typeof setTimeout>|undefined
      try{await Promise.race([reached,new Promise((_,no)=>{timer=setTimeout(()=>no(Error('read did not reach fixture gate')),3500)})])}
      finally{clearTimeout(timer)}
      await checked(op('trash',{source:old}),200)
      await writeFile(filename(old),bytes(B))
      const now=await at(old)
      assert.notEqual(now.docId,original.docId)
      unhold()
      const rejected=await stale
      assert.equal(rejected.status,404)
      assert.equal((await rejected.json()).code,'NOT_FOUND')
      assert.equal((await get(now.docId)).text,B)
    }finally{unhold();mock.mockImplementation(real)}
  },limit)

  it('keeps a fully published file and the unresolved row if the restore identity journal cannot commit',async()=>{
    const orig=await at(old)
    const full=A+'恢复事务已确保存盘内容。\n'
    await save(orig.docId,full);await draft(orig.docId,full+'独立草稿。\n')
    await checked(op('trash',{source:old}),200)
    const entry=(await bin())[0]!
    const aliases=query('SELECT * FROM document_aliases ORDER BY pathKey')
    const draftState=query('SELECT doc,branch,text,baseRev FROM drafts')
    dbExec(db=>db.exec("CREATE TRIGGER reject_restore_alias BEFORE INSERT ON document_aliases BEGIN SELECT RAISE(ABORT,'test fixture rejects restore alias'); END;"))
    await checked(op('restore',{token:entry.token}),409,'RECYCLE_REVIEW')
    await exact(old,full)
    assert.equal((await files()).some(x=>x.path===old),false)
    await checked(req(target(orig.docId)),404,'NOT_FOUND')
    assert.deepEqual(query('SELECT * FROM document_aliases ORDER BY pathKey'),aliases)
    assert.deepEqual(query('SELECT doc,branch,text,baseRev FROM drafts'),draftState)
    assert.deepEqual((await bin()).map(x=>[x.token,x.backup]),[[entry.token,'present']])
    assert.deepEqual(await readFile(backup(entry.token)),bytes(full))
    assert.equal(query<{token:string}>('SELECT token FROM recycle_restore_attempts')[0]!.token,entry.token)
    await stop();await start()
    assert.equal((await files()).some(x=>x.path===old),false)
    await checked(req(target(orig.docId)),404,'NOT_FOUND')
    await checked(op('restore',{token:entry.token}),409,'EXISTS')
    await exact(old,full)
    dbExec(db=>db.exec('DROP TRIGGER reject_restore_alias'))
    const held=path.join(base,'separately-checked-published-copy.md')
    await rename(filename(old),held)
    assert.equal((await checked(op('restore',{token:entry.token}),200)).file.docId,orig.docId)
    await exact(old,full)
    assert.deepEqual(await readFile(held),bytes(full))
    assert.equal((await get(orig.docId)).drafts[0]!.text,full+'独立草稿。\n')
    assert.deepEqual(query('SELECT token FROM recycle_restore_attempts'),[])
    await absent(backup(entry.token))
  },limit)


  it('rolls back a known prepublication trash failure, then clears the pending marker on a successful retry',async()=>{
    const orig=await at(old)
    const full=A+'可验证的发布前失败。\n'
    await save(orig.docId,full)
    await draft(orig.docId,full+'未保存草稿。\n')
    const stateBefore=query('SELECT * FROM document_aliases ORDER BY pathKey')
    const before=await stat(filename(old),{bigint:true})
    const mock=vi.mocked(open),real=mock.getMockImplementation()!
    let injected=0
    mock.mockImplementation(async(file,flags,mode)=>{
      if(typeof file==='string' && path.dirname(file)===path.dirname(backup('test')) &&
         path.basename(file).startsWith('.localmd-recycle-') && flags==='wx'){
        injected++
        throw Object.assign(new Error('fixture prevents opening recycle stage'),{code:'ENOSPC'})
      }
      return real(file,flags,mode)
    })
    try{await checked(op('trash',{source:old}),507,'NO_SPACE')}finally{mock.mockImplementation(real)}
    assert.equal(injected,1)
    await exact(old,full)
    assert.equal((await stat(filename(old),{bigint:true})).mtimeNs,before.mtimeNs)
    assert.deepEqual(await bin(),[])
    assert.deepEqual(query('SELECT token FROM recycle_bindings'),[])
    assert.deepEqual(query('SELECT token FROM recycle_trash_attempts'),[])
    assert.deepEqual(query('SELECT * FROM document_aliases ORDER BY pathKey'),stateBefore)
    assert.equal((await at(old)).docId,orig.docId)
    await stop();await start()
    assert.equal((await get(orig.docId)).drafts[0]!.text,full+'未保存草稿。\n')
    assert.equal((await history(orig.docId)).length,1)
    await checked(op('trash',{source:old}),200)
    assert.deepEqual(query('SELECT token FROM recycle_trash_attempts'),[])
    await absent(filename(old))
    const entry=(await bin())[0]!
    assert.equal(entry.backup,'present')
    assert.deepEqual(await readFile(backup(entry.token)),bytes(full))
    await stop();await start()
    await writeFile(filename(old),bytes(B))
    const next=await at(old)
    assert.notEqual(next.docId,orig.docId)
    assert.deepEqual(await history(next.docId),[])
    assert.deepEqual((await get(next.docId)).drafts,[])
  },limit)

  it('hydrates the actual durable trash transaction before any physical copy, never indexing the still-original file as a replacement',async()=>{
    const orig=await at(old)
    const full=A+'意图刚写入，原件尚未移走。\n'
    await save(orig.docId,full);await draft(orig.docId,full+'仅归原件。\n')
    const before=await stat(filename(old),{bigint:true})
    // Run the same production transaction while the service is stopped, and
    // restart with no file transfer at all (deterministic interruption point).
    await stop()
    await mkdir(path.dirname(backup('test')),{recursive:true})
    const token=randomUUID(),j=new Journal(cfg,true)
    try{j.recycle(token,'notes',old,orig.docId,orig.docId)}finally{j.close()}
    const reserved=query<{doc:string}>('SELECT doc FROM document_aliases WHERE pathKey=?',orig.docId)[0]!.doc
    assert.notEqual(reserved,orig.docId)
    await start()
    assert.deepEqual((await bin()).map(r=>[r.token,r.backup]),[[token,'missing']])
    assert.deepEqual(query<{token:string}>('SELECT token FROM recycle_trash_attempts').map(r=>r.token),[token])
    assert.equal((await files()).some(r=>r.path===old),false)
    for (const id of [orig.docId,reserved]){
      await checked(req(target(id)),404,'NOT_FOUND')
      await checked(req(target(id)+'/history'),404,'NOT_FOUND')
    }
    assert.deepEqual(await search('意图刚写入'),[])
    await checked(op('restore',{token}),409,'RECYCLE_UNRESOLVED')
    await exact(old,full)
    assert.equal((await stat(filename(old),{bigint:true})).mtimeNs,before.mtimeNs)
    assert.equal(query<{doc:string}>('SELECT doc FROM drafts')[0]!.doc,orig.docId)
    assert.equal(query<{doc:string}>('SELECT doc FROM versions')[0]!.doc,orig.docId)
  },limit)

  it('keeps both real copies hidden from misidentification after a trash source-removal failure, including restart and explicit recovery',async()=>{
    const orig=await at(old),full=A+'目标副本已验证，源件保留。\n'
    await save(orig.docId,full);const branch=await draft(orig.docId,full+'继续保留草稿。\n')
    const mock=vi.mocked(unlink),real=mock.getMockImplementation()!
    let injected=0
    mock.mockImplementation(async file=>{
      if (file===filename(old)){
        injected++
        throw Object.assign(new Error('fixture prevents unlink after verified backup publication'),{code:'EBUSY'})
      }
      return real(file)
    })
    try{await checked(op('trash',{source:old}),409,'RECYCLE_REVIEW')}finally{mock.mockImplementation(real)}
    assert.equal(injected,1)
    const entry=(await bin())[0]!
    assert.equal(entry.backup,'present')
    const reserved=query<{doc:string}>('SELECT doc FROM document_aliases WHERE pathKey=?',orig.docId)[0]!.doc
    assert.notEqual(reserved,orig.docId)
    const assertUnresolved=async()=>{
      await exact(old,full)
      assert.deepEqual(await readFile(backup(entry.token)),bytes(full))
      assert.deepEqual(query<{token:string}>('SELECT token FROM recycle_trash_attempts').map(r=>r.token),[entry.token])
      assert.equal((await files()).some(r=>r.path===old),false)
      for(const id of [orig.docId,reserved])await checked(req(target(id)),404,'NOT_FOUND')
      assert.deepEqual(await search('目标副本已验证'),[])
    }
    await assertUnresolved()
    await stop();await start()
    await assertUnresolved()
    const clash=await checked(op('restore',{token:entry.token}),409,'EXISTS')
    assert.match(clash.message,/资源管理器/)
    const separate=path.join(base,'carefully-held-original.md')
    await rename(filename(old),separate)
    assert.equal((await checked(op('restore',{token:entry.token}),200)).file.docId,orig.docId)
    await exact(old,full);assert.deepEqual(await readFile(separate),bytes(full))
    assert.equal((await get(orig.docId)).drafts[0]!.branch,branch)
    assert.equal((await history(orig.docId)).length,1)
    assert.deepEqual(query('SELECT token FROM recycle_trash_attempts'),[])
    assert.deepEqual(query('SELECT token FROM recycle_restore_attempts'),[])
    await absent(backup(entry.token))
  },limit)

  it('allows explicit restore after verified source removal but before the trash completion transaction can commit',async()=>{
    const orig=await at(old)
    dbExec(db=>db.exec("CREATE TRIGGER reject_trash_complete BEFORE DELETE ON recycle_trash_attempts BEGIN SELECT RAISE(ABORT,'fixture leaves the completed transfer pending'); END;"))
    await checked(op('trash',{source:old}),409,'RECYCLE_REVIEW')
    const entry=(await bin())[0]!
    assert.equal(entry.backup,'present')
    await absent(filename(old))
    assert.deepEqual(await readFile(backup(entry.token)),bytes(A))
    assert.deepEqual(query<{token:string}>('SELECT token FROM recycle_trash_attempts').map(r=>r.token),[entry.token])
    await stop();await start()
    await checked(req(target(orig.docId)),404,'NOT_FOUND')
    assert.deepEqual((await bin()).map(r=>[r.token,r.backup]),[[entry.token,'present']])
    await absent(filename(old))
    dbExec(db=>db.exec('DROP TRIGGER reject_trash_complete'))
    assert.equal((await checked(op('restore',{token:entry.token}),200)).file.docId,orig.docId)
    await exact(old,A)
    assert.deepEqual(await bin(),[])
    assert.deepEqual(query('SELECT token FROM recycle_trash_attempts'),[])
    await absent(backup(entry.token))
  },limit)

  it('keeps ambiguous already-moved legacy aliases isolated without rewriting history, and rejects root replacement for bound records',async()=>{
    const original=await at(old),aSaved=A+'原记录仍在。\n'
    await save(original.docId,aSaved);await draft(original.docId,aSaved+'历史无法自动拆分。\n')
    const wrong='project/legacy-incorrectly-moved.md'
    await writeFile(filename(wrong),bytes(B))
    const wrongKey=(await at(wrong)).docId
    await stop();const token=await legacyDeleted(original.docId,aSaved)
    await rename(filename(old),path.join(base,'former-orig.md'))
    dbExec(db=>{
      const put=db.prepare('INSERT INTO document_aliases VALUES(?,?)')
      put.run(original.docId,randomUUID().replaceAll('-',''));put.run(wrongKey,original.docId)
    })
    const identities=query('SELECT * FROM document_aliases ORDER BY pathKey')
    const versions=query('SELECT doc,version,object FROM versions')
    const draftState=query('SELECT doc,branch,text,baseRev FROM drafts')
    await start()
    assert.equal((await files()).some(x=>x.path===wrong||x.docId===original.docId),false)
    await checked(req(target(original.docId)),404,'NOT_FOUND')
    await checked(req(target(original.docId)+'/history'),404,'NOT_FOUND')
    await checked(op('restore',{token}),409,'IDENTITY')
    assert.deepEqual(query('SELECT * FROM document_aliases ORDER BY pathKey'),identities)
    assert.deepEqual(query('SELECT doc,version,object FROM versions'),versions)
    assert.deepEqual(query('SELECT doc,branch,text,baseRev FROM drafts'),draftState)
    assert.deepEqual(query('SELECT token FROM recycle_bindings'),[])
    await exact(wrong,B);await absent(filename(old))
    await checked(op('trash',{source:side}),200)
    const second=(await bin()).find(x=>x.token!==token)!
    const alternate=path.join(base,'different-physical-root');await mkdir(path.dirname(path.join(alternate,side)),{recursive:true})
    await stop()
    cfg.roots=[{id:'notes',path:alternate,access:'edit'}]
    await start()
    await checked(op('restore',{token:second.token}),409,'IDENTITY')
    await absent(path.join(alternate,side))
    assert.deepEqual(await readFile(backup(second.token)),bytes('# 无关同名\n'))
    assert.deepEqual(await readFile(backup(token)),bytes(aSaved))
  },limit)
})
