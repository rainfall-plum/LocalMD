import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rename, stat, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { expect, test, vi } from 'vitest'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'
type Method='GET'|'PUT'|'POST'|'DELETE'
type Call=(url:string,method?:Method,payload?:object,override?:Record<string,string>)=>Promise<{statusCode:number;body:string;json:()=>any}>
type Fixture={root:string;state:string;file:string;owner:()=>Promise<Call>;call:Call}
const source='original \u4e2d\u6587\n'
const bytes=(s:string)=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
async function fixture(run:(f:Fixture)=>Promise<void>,blockedState=false){
 const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-direct-db-boundary-')),root=path.join(tmp,'notes'),state=path.join(tmp,'state'),file=path.join(root,'original.md')
 let svc:Awaited<ReturnType<typeof createServer>>|undefined
 try{
  await mkdir(path.join(root,'nested'),{recursive:true})
  await writeFile(file,bytes(source))
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:root,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:state,imageDir:path.join(tmp,'images')});cfg.lan!.sharesFile=path.join(tmp,'shares.yaml')
  cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.scan.settleMs=90
  const probe=net.createServer();await new Promise<void>((r,j)=>probe.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=(probe.address() as net.AddressInfo).port;await new Promise<void>(r=>probe.close(()=>r()));expect(cfg.server.port).not.toBe(17680)
  if(blockedState)await writeFile(state,'intentionally occupied state path')
  svc=await createServer(cfg)
  async function owner():Promise<Call>{
   const headers:Record<string,string>={host:new URL(svc!.origin).host,origin:svc!.origin}
   const open=await svc!.app.inject({method:'POST',url:'/api/session',headers,payload:{ticket:svc!.ticket().split('#')[1]}})
   expect(open.statusCode,open.body).toBe(200)
   headers.cookie=String(open.headers['set-cookie']).split(';')[0]!
   headers['x-csrf-token']=open.json().csrf
   const call:Call=(url,method='GET',payload,override={})=>svc!.app.inject({method,url:'/api'+url,headers:{...headers,...override},payload})
   return call
  }
  await run({root,state,file,owner,call:await owner()})
 }finally{
  await svc?.close()
  if(path.dirname(tmp)===tmpdir()&&path.basename(tmp).startsWith('LocalMD-direct-db-boundary-'))await rm(tmp,{recursive:true,force:true,maxRetries:4})
 }
}
const getDocs=async(call:Call)=>(await call('/catalog')).json().docs as any[]
const docURL=(id:string)=>'/docs/'+id
const draftBody=(base:any,text='recovery',editSeq=1,kind:'draft'|'recovery'='recovery')=>({baseText:base.text,baseRev:base.baseRev,text,editSeq,kind})
test('direct branch saves before its first recovery; malformed, stale and concurrent-kind requests cannot mutate another branch or write the original',async()=>fixture(async({call,owner,file})=>{
 const id=(await getDocs(call)).find(d=>d.path==='original.md').docId,url=docURL(id),base=(await call(url)).json()
 const leaseResult=await call(url+'/lease','POST',{action:'acquire',tabId:'owner-one'})
 expect(leaseResult.statusCode).toBe(200);const lease=leaseResult.json(),other=await owner()
 expect((await other(url+'/lease','POST',{action:'acquire',tabId:'owner-two'})).statusCode).toBe(423)
 const save={...lease,baseRev:base.baseRev,branch:'direct',editSeq:1,text:'first original write\n',requestId:randomUUID()}
 expect((await other(url+'/content','PUT',save)).statusCode).toBe(423)
 expect(await readFile(file)).toEqual(bytes(source))
 const committed=await call(url+'/content','PUT',save);expect(committed.statusCode).toBe(200)
 const after=(await call(url)).json();expect(after.drafts).toEqual([]);expect(after.text).toBe(save.text)
 const recovery=url+'/drafts/direct'
 const wanted=draftBody(after,'next uncommitted text',2)
 expect((await call(recovery,'PUT',{...wanted,editSeq:1})).json().status).toBe('stale')
 for(const editSeq of [-1,1.5,Number.MAX_SAFE_INTEGER+1]){
  expect((await call(recovery,'PUT',{...wanted,editSeq})).statusCode).toBe(400)
 }
 expect((await call(recovery,'PUT',wanted,{'x-csrf-token':'wrong'})).statusCode).toBe(403)
 expect((await call(recovery,'PUT',wanted)).json().status).toBe('updated')
 expect((await call(recovery,'PUT',{...wanted,editSeq:3,kind:'draft'})).json().code).toBe('DRAFT_KIND_CHANGED')
 expect((await call(recovery,'DELETE',{editSeq:1,exact:true})).statusCode).toBe(409)
 expect(await readFile(file)).toEqual(bytes(save.text))

 // Two legitimate owner pages can preserve independent private drafts but
 // cannot turn one fixed branch into both kinds.
 const race=url+'/drafts/race'
 const results=await Promise.all([call(race,'PUT',draftBody(after,'plain draft',4,'draft')),other(race,'PUT',draftBody(after,'recovery race',4))])
 expect(results.map(r=>r.statusCode).sort((a,b)=>a-b)).toEqual([200,409])
 const recorded=(await call(url)).json().drafts.find((d:any)=>d.branch==='race')
 expect(recorded.kind).toBe(results[0].statusCode===200?'draft':'recovery')
 const before=(await call(url)).json().drafts
 expect(before).toHaveLength(2)
 expect((await call(recovery,'DELETE',{editSeq:2,exact:true})).statusCode).toBe(200)
 expect((await call(recovery,'PUT',wanted)).json().status).toBe('stale')
 expect((await call(recovery,'PUT',{...wanted,editSeq:3,kind:'draft'})).statusCode).toBe(409)
 expect((await call(url)).json().drafts.map((d:any)=>d.branch)).toEqual(['race'])
 expect(await readFile(file)).toEqual(bytes(save.text))
},false),20000)

test('recovery identity follows native same-volume rename and recycle/restore without leaking to old namesake',async()=>fixture(async({call,file,root})=>{
 const id=(await getDocs(call)).find(d=>d.path==='original.md').docId,url=docURL(id),base=(await call(url)).json()
 expect((await call(url+'/drafts/historical','PUT',draftBody(base,'ordinary draft',1,'draft'))).json().saved).toBe(true)
 expect((await call(url+'/drafts/recovery','PUT',draftBody(base,'recover on rename'))).json().saved).toBe(true)
 const target=path.join(root,'nested','renamed.md'),identity=await stat(file,{bigint:true})
 // Native file move, never a catalog mock.
 for(let i=0;;i++){
  try{await rename(file,target);break}catch(e){if(i===4||!['EPERM','EBUSY'].includes((e as NodeJS.ErrnoException).code??''))throw e;await new Promise(r=>setTimeout(r,80*(i+1)))}
 }
 const moved=await stat(target,{bigint:true})
 expect([moved.dev,moved.ino,moved.birthtimeNs]).toEqual([identity.dev,identity.ino,identity.birthtimeNs])
 await vi.waitFor(async()=>expect((await getDocs(call)).find(d=>d.path==='nested/renamed.md')?.docId).toBe(id),{timeout:6000})
 expect(await readFile(target)).toEqual(bytes(source))
 await writeFile(file,'unrelated old-name occupant')
 await vi.waitFor(async()=>expect((await getDocs(call)).find(d=>d.path==='original.md')?.docId).toBeTruthy(),{timeout:6000})
 const occupant=(await getDocs(call)).find(d=>d.path==='original.md').docId;expect(occupant).not.toBe(id)
 expect((await call(docURL(occupant))).json().drafts).toEqual([])
 let actual=(await call(url)).json().drafts
 expect(actual).toEqual(expect.arrayContaining([expect.objectContaining({branch:'historical',kind:'draft'}),expect.objectContaining({branch:'recovery',kind:'recovery'})]))
 const trash=await call('/library/files','POST',{action:'trash',root:'notes',source:'nested/renamed.md',expectedDocId:id})
 expect(trash.statusCode,trash.body).toBe(200)
 expect((await call(url)).statusCode).toBe(404)
 const orphans=(await call('/library/unlocated-drafts/'+id)).json()
 expect(orphans).toEqual(expect.arrayContaining([expect.objectContaining({branch:'historical',kind:'draft'}),expect.objectContaining({branch:'recovery',kind:'recovery'})]))
 const rec=(await call('/library/recycle')).json().entries.find((r:any)=>r.original==='nested/renamed.md')
 expect(rec).toBeTruthy()
 const restored=await call('/library/files','POST',{action:'restore',root:'notes',token:rec.token})
 expect(restored.statusCode,restored.body).toBe(200)
 expect((await getDocs(call)).find(d=>d.path==='nested/renamed.md')?.docId).toBe(id)
 expect((await call('/library/unlocated-drafts/'+id)).statusCode).toBe(409)
 actual=(await call(url)).json().drafts
 expect(actual).toEqual(expect.arrayContaining([expect.objectContaining({branch:'historical',kind:'draft',text:'ordinary draft'}),expect.objectContaining({branch:'recovery',kind:'recovery',text:'recover on rename'})]))
 expect(await readFile(target)).toEqual(bytes(source))
 expect(await readFile(file,'utf8')).toBe('unrelated old-name occupant')
 expect((await call(docURL(occupant))).json().drafts).toEqual([])
}),25000)

test('occupied state path makes real owner API read-only; recovery and lease fail without any original change',async()=>fixture(async({call,file,state})=>{
 const id=(await getDocs(call)).find(d=>d.path==='original.md').docId,url=docURL(id),base=(await call(url)).json()
 expect(base.access).toBe('read')
 expect((await call(url+'/lease','POST',{action:'acquire',tabId:'state-unavailable'})).statusCode).toBe(507)
 const recovery=await call(url+'/drafts/recovery','PUT',draftBody(base,'never confirmed'))
 expect(recovery.statusCode,recovery.body).toBe(507)
 expect((await call(url)).json().drafts).toEqual([])
 expect((await call('/library/usage')).json().recovery.count).toBe(0)
 expect(await readFile(file)).toEqual(bytes(source))
 expect(await readFile(state,'utf8')).toBe('intentionally occupied state path')
},true),15000)

test('generated directory index remains protected for explicit recovery kind and lease acquisition',async()=>fixture(async({call,root})=>{
 const tree=(await call('/catalog')).json(),folder=tree.folders.find((f:any)=>f.path==='nested')
 expect(folder).toBeTruthy()
 const generated=await call('/library/directory-page','POST',{root:'notes',path:'nested',folderId:folder.folderId})
 expect(generated.statusCode,generated.body).toBe(200)
 const index=(await getDocs(call)).find(d=>d.generatedFolderId===folder.folderId);expect(index).toBeTruthy()
 const actual=path.join(root,...index.path.split('/')),disk=await readFile(actual),url=docURL(index.docId),body=(await call(url)).json()
 expect(body.access).toBe('read')
 expect((await call(url+'/drafts/recovery','PUT',draftBody(body))).json().code).toBe('GENERATED_INDEX')
 expect((await call(url+'/lease','POST',{action:'acquire',tabId:'generated'})).json().code).toBe('GENERATED_INDEX')
 expect(await readFile(actual)).toEqual(disk)
 expect((await call(url)).json().drafts).toEqual([])
 expect((await call('/library/usage')).json().recovery.count).toBe(0)
}),15000)
