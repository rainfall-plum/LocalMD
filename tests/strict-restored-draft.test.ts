import { randomUUID, createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { expect, test, vi } from 'vitest'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'
import { Storage } from '../src/storage'
type Method='GET'|'PUT'|'POST'|'DELETE'
type Call=(url:string,method?:Method,payload?:object)=>Promise<{statusCode:number;body:string;json:()=>any}>
type Fixture={root:string;call:Call;reconnect:()=>Promise<void>;file:string;state:string}
const initial='\u539f\u6587 \u{1f600}\nLine\n'
const physical=(s:string,bom=true,eol='\r\n')=>Buffer.from((bom?'\ufeff':'')+s.replaceAll('\n',eol))
async function fixture(run:(f:Fixture)=>Promise<void>,documents:Record<string,Buffer>={'Fixture.md':physical(initial),'Other.md':physical(initial)}){
 const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-noop-draft-')),root=path.join(tmp,'notes'),file=path.join(root,'Fixture.md'),state=path.join(tmp,'state')
 let svc:Awaited<ReturnType<typeof createServer>>|undefined
 let headers:Record<string,string>
 try{
  await mkdir(root)
  for(const [name,bytes] of Object.entries(documents))await writeFile(path.join(root,name),bytes)
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:root,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:state,imageDir:path.join(tmp,'images')})
  cfg.lan!.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false
  const sock=net.createServer();await new Promise<void>((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=(sock.address() as net.AddressInfo).port;await new Promise<void>(r=>sock.close(()=>r()));expect(cfg.server.port).not.toBe(17680)
  const call:Call=(url,method='GET',payload)=>svc!.app.inject({method,url:'/api'+url,headers,payload})
  const reconnect=async()=>{
   await svc?.close()
   svc=await createServer(cfg)
   headers={host:new URL(svc.origin).host,origin:svc.origin}
   const auth=await call('/session','POST',{ticket:svc.ticket().split('#')[1]})
   expect(auth.statusCode,auth.body).toBe(200);headers.cookie=String((auth as any).headers['set-cookie']).split(';')[0]!;headers['x-csrf-token']=auth.json().csrf
  }
  await reconnect();await run({root,call,reconnect,file,state})
 }finally{
  await svc?.close()
  if(path.dirname(tmp)===tmpdir()&&path.basename(tmp).startsWith('LocalMD-noop-draft-'))await rm(tmp,{recursive:true,force:true,maxRetries:4})
 }
}
const endpoint=async(call:Call,name='Fixture.md')=>'/docs/'+(await call('/catalog')).json().docs.find((d:any)=>d.path===name).docId
const lease=async(call:Call,url:string)=>{
 const r=await call(url+'/lease','POST',{action:'acquire',tabId:'test-owner'});expect(r.statusCode,r.body).toBe(200);return r.json()
}
const draft=(snap:any,text:string,editSeq:number,kind:'draft'|'recovery'='draft')=>({text,editSeq,kind,baseRev:snap.baseRev,baseText:snap.text})
const confirm=(snap:any,grant:any,branch:string,editSeq:number,requestId=randomUUID())=>({...grant,text:snap.text,baseRev:snap.baseRev,branch,editSeq,requestId,unchangedOnly:true as const})
const readDrafts=async(call:Call,url:string)=>(await call(url)).json().drafts
const getStamp=async(file:string)=>{
 const s=await stat(file,{bigint:true})
 return {bytes:createHash('sha256').update(await readFile(file)).digest('hex'),mtimeNs:s.mtimeNs,dev:s.dev,ino:s.ino,birthtimeNs:s.birthtimeNs}
}
test('strict equal restored draft consumes exactly its own revision with unchanged bytes, mtime and history across text formats',async()=>fixture(async({call,root})=>{
 for(const name of ['Fixture.md','LF.md','CR.md','NoFinal.md','EmptyBOM.md']){
  const url=await endpoint(call,name),other=await endpoint(call,'Other.md'),snap=(await call(url)).json(),otherSnap=(await call(other)).json()
  const file=path.join(root,name),before=await getStamp(file),history=(await call(url+'/history')).json()
  const branch='selected-'+name,sibling='sibling-'+name
  expect((await call(url+'/drafts/'+branch,'PUT',draft(snap,snap.text,3,name==='CR.md'?'recovery':'draft'))).json().saved).toBe(true)
  expect((await call(url+'/drafts/'+sibling,'PUT',draft(snap,'unrelated body',2,'recovery'))).json().saved).toBe(true)
  expect((await call(other+'/drafts/'+branch,'PUT',draft(otherSnap,otherSnap.text,3))).json().saved).toBe(true)
  const grant=await lease(call,url),request=confirm(snap,grant,branch,3)
  const saved=await call(url+'/content','PUT',request)
  expect(saved.statusCode,saved.body).toBe(200)
  expect(saved.json()).toMatchObject({unchanged:true,baseRev:snap.baseRev,mtimeNs:String(before.mtimeNs)})
  expect(await getStamp(file)).toEqual(before)
  expect((await call(url+'/history')).json()).toEqual(history)
  expect((await readDrafts(call,url)).map((d:any)=>d.branch===sibling)).toEqual([true])
  expect((await readDrafts(call,other)).some((d:any)=>d.branch===branch)).toBe(true)
  // The same consumed sequence must not reappear on a late draft write.
  expect((await call(url+'/drafts/'+branch,'PUT',draft(snap,snap.text,3,name==='CR.md'?'recovery':'draft'))).json().status).toBe('stale')
 }
}, {'Fixture.md':physical(initial),'Other.md':physical(initial),'LF.md':physical(initial,false,'\n'),'CR.md':physical(initial,true,'\r'),'NoFinal.md':physical('tail \u{1f600}',true,'\n'),'EmptyBOM.md':physical('')}),20000)

test('strict no-op cannot consume a differing equal-sequence or older row; higher concurrent seq and other rows are kept',async()=>fixture(async({call,file})=>{
 const url=await endpoint(call),snap=(await call(url)).json(),grant=await lease(call,url),before=await getStamp(file)
 const branch='selected'
 expect((await call(url+'/drafts/'+branch,'PUT',draft(snap,'different saved draft',2))).json().saved).toBe(true)
 for(const seq of [2,3]){
  const request=confirm(snap,grant,branch,seq),r=await call(url+'/content','PUT',request)
  expect(r.statusCode,r.body).toBe(409);expect(r.json().code).toBe('CONFLICT')
  expect((await call('/operations/'+request.requestId)).statusCode).toBe(404)
  expect((await readDrafts(call,url))[0]).toMatchObject({branch,text:'different saved draft',editSeq:2})
 }
 // A branch moves on after the user reviewed its previous row.
 expect((await call(url+'/drafts/'+branch,'PUT',draft(snap,snap.text,3))).json().saved).toBe(true)
 const reviewed=confirm(snap,grant,branch,3)
 expect((await call(url+'/drafts/'+branch,'PUT',draft(snap,'newer private content',4))).json().saved).toBe(true)
 const strict=await call(url+'/content','PUT',reviewed)
 expect(strict.statusCode).toBe(200);expect(strict.json().unchanged).toBe(true)
 expect((await readDrafts(call,url))[0]).toMatchObject({branch,text:'newer private content',editSeq:4})
 expect(await getStamp(file)).toEqual(before)
 expect((await call(url+'/history')).json()).toEqual([])
 // Identical original with the selected record already absent is safe.
 const missing=await call(url+'/content','PUT',confirm(snap,grant,'deleted-earlier',1))
 expect(missing.statusCode,missing.body).toBe(200);expect(missing.json().unchanged).toBe(true)
 expect((await readDrafts(call,url))[0].editSeq).toBe(4)
}),15000)

test('strict proof refuses stale disk, different bytes, and a real external edit between final verification and deletion',async()=>fixture(async({call,file})=>{
 const url=await endpoint(call),snap=(await call(url)).json(),grant=await lease(call,url),before=await getStamp(file)
 const origin='origin'
 expect((await call(url+'/drafts/'+origin,'PUT',draft(snap,snap.text,2))).json().saved).toBe(true)
 const mismatch={...confirm(snap,grant,origin,2),text:'must never be written'}
 const rejected=await call(url+'/content','PUT',mismatch)
 expect(rejected.statusCode,rejected.body).toBe(409)
 expect(await getStamp(file)).toEqual(before)
 expect((await call('/operations/'+mismatch.requestId)).statusCode).toBe(404)
 const realExternal=physical('external changed before request\n')
 await writeFile(file,realExternal)
 expect((await call(url+'/content','PUT',confirm(snap,grant,origin,2))).statusCode).toBe(409)
 expect(await readFile(file)).toEqual(realExternal)
 expect((await readDrafts(call,url))[0].text).toBe(snap.text)

 // Inject at the production final recheck boundary, but perform a native
 // disk write and invoke the original check. No synthetic success receipt.
 const fresh=(await call(url)).json(),branch='race'
 expect((await call(url+'/drafts/'+branch,'PUT',draft(fresh,fresh.text,1,'recovery'))).json().saved).toBe(true)
 const proto=Storage.prototype as any,original=proto.livePublishedStamp
 let injected=0
 const hook=vi.spyOn(proto,'livePublishedStamp').mockImplementation(async function(this:Storage,item:any,...rest:any[]){
  if(!injected&&item.filename===file){injected++;await writeFile(file,physical('external during strict final verification\n'))}
  return original.call(this,item,...rest)
 })
 try{
  const r=await call(url+'/content','PUT',confirm(fresh,grant,branch,1))
  expect(injected).toBe(1);expect(r.statusCode,r.body).toBe(409)
 }finally{hook.mockRestore()}
 expect(await readFile(file)).toEqual(physical('external during strict final verification\n'))
 expect(await readDrafts(call,url)).toEqual(expect.arrayContaining([
   expect.objectContaining({branch:origin,text:snap.text}),expect.objectContaining({branch,kind:'recovery',text:fresh.text})]))
 expect((await call(url+'/history')).json()).toEqual([])
}),15000)

test('strict request receipt persists and fingerprints cannot turn an uncertain cleanup into an ordinary write (or vice versa)',async()=>fixture(async({call,reconnect,file})=>{
 const url=await endpoint(call),snap=(await call(url)).json(),grant=await lease(call,url),before=await getStamp(file)
 const branch='chosen',payload=confirm(snap,grant,branch,1)
 expect((await call(url+'/drafts/'+branch,'PUT',draft(snap,snap.text,1,'recovery'))).json().saved).toBe(true)
 // Simulate the caller losing the response, not a fake successful write:
 // close/reopen and query the real persisted operation receipt.
 expect((await call(url+'/content','PUT',payload)).statusCode).toBe(200)
 await reconnect()
 const receipt=await call('/operations/'+payload.requestId)
 expect(receipt.statusCode,receipt.body).toBe(200);expect(receipt.json()).toMatchObject({baseRev:snap.baseRev,unchanged:true})
 expect(await readDrafts(call,url)).toEqual([])
 const next=await lease(call,url)
 expect((await call(url+'/drafts/'+branch,'PUT',draft(snap,'a later unsaved recovery',2,'recovery'))).json().saved).toBe(true)
 const retry={...payload,...next}
 expect((await call(url+'/content','PUT',retry)).json()).toEqual(receipt.json())
 const {unchangedOnly:_,...normal}=retry
 const changeIntent=await call(url+'/content','PUT',normal)
 expect(changeIntent.statusCode).toBe(409);expect(changeIntent.json().code).toBe('IDEMPOTENCY')
 expect((await readDrafts(call,url))[0]).toMatchObject({branch,kind:'recovery',editSeq:2,text:'a later unsaved recovery'})
 const originalNoop=confirm(snap,next,'legacy',1),{unchangedOnly:__,...oldBody}=originalNoop
 expect((await call(url+'/content','PUT',oldBody)).json().unchanged).toBe(true)
 expect((await call(url+'/content','PUT',originalNoop)).json().code).toBe('IDEMPOTENCY')
 expect(await getStamp(file)).toEqual(before)
 expect((await call(url+'/history')).json()).toEqual([])
 // Ordinary protocol still performs a real changed write after this.
 const realSave={...oldBody,requestId:randomUUID(),editSeq:2,text:'ordinary change\n'}
 expect((await call(url+'/content','PUT',realSave)).statusCode).toBe(200)
 expect(await readFile(file)).toEqual(physical(realSave.text))
 expect((await call(url+'/history')).json()).toHaveLength(1)
}),20000)

test('preview or abandoned cleanup does not delete; lost lease and invalid strict flags never write or remove a source',async()=>fixture(async({call,file})=>{
 const url=await endpoint(call),snap=(await call(url)).json(),grant=await lease(call,url),before=await getStamp(file)
 const branch='restore-preview'
 expect((await call(url+'/drafts/'+branch,'PUT',draft(snap,snap.text,1))).json().saved).toBe(true)
 expect((await readDrafts(call,url))[0].branch).toBe(branch)
 const original=confirm(snap,grant,branch,1)
 for(const unchangedOnly of [false,'true',1]){
   expect((await call(url+'/content','PUT',{...original,unchangedOnly})).statusCode).toBe(400)
 }
 expect((await call(url+'/restore','POST',{...original,version:'not-a-version'})).statusCode).toBe(400)
 expect((await call(url+'/lease','POST',{action:'release',tabId:'test-owner',token:grant.token})).statusCode).toBe(200)
 expect((await call(url+'/content','PUT',original)).statusCode).toBe(423)
 expect(await getStamp(file)).toEqual(before)
 expect((await readDrafts(call,url))[0]).toMatchObject({branch,editSeq:1,text:snap.text})
 expect((await call('/operations/'+original.requestId)).statusCode).toBe(404)
}),12000)

// R4: exercise the exact server-side protocol consumed by the new R3
// checkpoint reconciliation, including an intentionally unsubmitted second
// request. These are actual SQLite/NTFS/API results, not a browser mock or
// a claim that dropping a client response itself exercised the network.
test.each(['draft','recovery'] as const)('confirmed %s checkpoint ceiling fences late writes and never consumes a different or higher row',async(kind)=>fixture(async({call,reconnect,file})=>{
 const url=await endpoint(call),other=await endpoint(call,'Other.md'),snap=(await call(url)).json(),otherSnap=(await call(other)).json(),before=await getStamp(file)
 const origin='reviewed-origin',active='separate-activity',sibling='independent'
 const activeURL=url+'/drafts/'+active
 const seed=(branch:string,text:string,seq:number,which:'draft'|'recovery'=kind)=>call(url+'/drafts/'+branch,'PUT',draft(snap,text,seq,which))
 expect((await seed(origin,snap.text,3)).json().saved).toBe(true)
 expect((await seed(sibling,'independent work',9)).json().saved).toBe(true)
 expect((await call(other+'/drafts/'+active,'PUT',draft(otherSnap,'same branch in another document',5,kind))).json().saved).toBe(true)
 // First write really commits; the hypothetical caller loses its response.
 await seed(active,'first checkpoint',1)
 await reconnect()
 const seen=(await readDrafts(call,url)).find((d:any)=>d.branch===active)
 expect(seen).toMatchObject({branch:active,kind,editSeq:1,text:'first checkpoint',baseRev:snap.baseRev,baseText:snap.text})
 // The hypothetical second transmission did not reach the server; merely
 // reading a missing branch or an older row is never a receipt for seq2.
 const afterMissingTransmission=await readDrafts(call,url)
 expect(afterMissingTransmission.find((d:any)=>d.branch===active)).toEqual(seen)
 expect(afterMissingTransmission.find((d:any)=>d.branch==='never-submitted')).toBeUndefined()
 expect(afterMissingTransmission.find((d:any)=>d.branch===origin)).toMatchObject({text:snap.text,editSeq:3})
 // A second durable checkpoint arrives after the observation. The old
 // confirmed limit must refuse it even if local Undo also happens to be 2.
 expect((await seed(active,'new session checkpoint',2)).json().saved).toBe(true)
 const oldBound=await call(activeURL,'DELETE',{editSeq:seen.editSeq})
 expect(oldBound.statusCode,oldBound.body).toBe(409);expect(oldBound.json().code).toBe('DRAFT_CHANGED')
 expect((await seed(active,'different content at same sequence',2)).json()).toMatchObject({saved:false,status:'conflict',editSeq:2})
 const newest=(await readDrafts(call,url)).find((d:any)=>d.branch===active)
 expect(newest).toMatchObject({text:'new session checkpoint',editSeq:2,kind})
 // Re-observing the actual, reviewed second checkpoint proves only that
 // branch/seq. Two identical non-exact deletes remain safely idempotent.
 for(let i=0;i<2;i++)expect((await call(activeURL,'DELETE',{editSeq:newest.editSeq})).statusCode).toBe(200)
 for(const seq of [1,2])expect((await seed(active,seq===1?'first checkpoint':'new session checkpoint',seq)).json().status).toBe('stale')
 const remaining=await readDrafts(call,url)
 expect(remaining).toEqual(expect.arrayContaining([expect.objectContaining({branch:origin,text:snap.text,editSeq:3}),expect.objectContaining({branch:sibling,text:'independent work',editSeq:9})]));expect(remaining).toHaveLength(2)
 expect((await readDrafts(call,other))[0]).toMatchObject({branch:active,text:'same branch in another document',editSeq:5,kind})
 // A new grant can consume ONLY the separately reviewed source, once.
 const grant=await lease(call,url),request=confirm(snap,grant,origin,3)
 const result=await call(url+'/content','PUT',request);expect(result.statusCode,result.body).toBe(200);expect(result.json()).toMatchObject({unchanged:true,baseRev:snap.baseRev})
 expect((await readDrafts(call,url)).map((d:any)=>d.branch)).toEqual([sibling])
 expect(await getStamp(file)).toEqual(before);expect((await call(url+'/history')).json()).toEqual([])
}),20000)
