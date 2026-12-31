import {afterEach,beforeEach,describe,expect,it} from 'vitest'
import {mkdir,mkdtemp,readFile,writeFile,stat,rename,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import type {Config} from '../src/config.js'
import {parse} from 'yaml'
import {Storage} from '../src/storage.js'
import {createServer} from '../src/server.js'
import {tableWidthKey,validWidths} from '../src/table-widths.js'
let base:string,file:string,cfg:Config
let storage:Storage|undefined,server:Awaited<ReturnType<typeof createServer>>|undefined
const original='\ufeff| Name | Value |\r\n|---|---|\r\n| A | 1 |\r\n'
const key='tw1-'+'a'.repeat(64)
beforeEach(async()=>{
 base=await mkdtemp(path.join(tmpdir(),'lmd-width-state-'))
 const folder=path.join(base,'notes');await mkdir(folder);file=path.join(folder,'table.md');await writeFile(file,original)
 cfg=parse(await readFile('localmd.example.yaml','utf8'));cfg.roots=[{id:'notes',path:folder,access:'edit'}];cfg.scan.settleMs=50
 cfg.storage.stateDir=path.join(base,'state');cfg.storage.imageDir=path.join(base,'images')
 cfg.logging.enabled=cfg.plantuml.enabled=false;cfg.lan={host:'auto',port:17681,sharesFile:path.join(base,'shares.yaml')}
})
afterEach(async()=>{
 await storage?.close();storage=undefined;await server?.close();server=undefined
 if(path.dirname(base)===tmpdir()&&path.basename(base).startsWith('lmd-width-state-'))await rm(base,{recursive:true,force:true})
})
describe('private table width metadata',()=>{
 it('persists through restart and witnessed rename without writing content/drafts/history or applying to a replacement',async()=>{
  storage=new Storage(cfg);await storage.start()
  const id=storage.catalog().docs[0].docId, stamp=(await stat(file,{bigint:true})).mtimeNs
  await storage.setTableWidths(id,key,[128,88],()=>{});expect(await storage.tableWidths(id)).toEqual({[key]:[128,88]})
  await storage.close();storage=new Storage(cfg);await storage.start()
  expect(await storage.tableWidths(id)).toEqual({[key]:[128,88]})
  expect(storage.history(id)).toHaveLength(0);expect(storage.drafts(id)).toHaveLength(0)
  const next=path.join(path.dirname(file),'renamed.md');await rename(file,next)
  await expect.poll(()=>storage!.catalog().docs.some(d=>d.path==='renamed.md'&&d.docId===id),{timeout:8000}).toBe(true)
  expect(await storage.tableWidths(id)).toEqual({[key]:[128,88]})
  expect(await readFile(next,'utf8')).toBe(original);expect((await stat(next,{bigint:true})).mtimeNs).toBe(stamp)
  await writeFile(file,original);await expect.poll(()=>storage!.catalog().docs.find(d=>d.path==='table.md')?.docId,{timeout:8000}).toBeTruthy()
  const other=storage.catalog().docs.find(d=>d.path==='table.md')!.docId
  expect(other).not.toBe(id);expect(await storage.tableWidths(other)).toEqual({})
  await storage.setTableWidths(id,key,null,()=>{});expect(await storage.tableWidths(id)).toEqual({})
 },16000)
 it('allows owner read but refuses layout writes when the document is protected, generated, or reservation changes',async()=>{
  storage=new Storage(cfg);await storage.start();const id=storage.catalog().docs[0].docId
  await expect(storage.setTableWidths(id,key,[90,110],()=>{throw Error('lost lease')})).rejects.toThrow('lost lease')
  await storage.setDocumentProtection(id,true,0)
  await expect(storage.setTableWidths(id,key,[90,110],()=>{})).rejects.toMatchObject({code:'USER_READ_ONLY'})
  expect(await storage.tableWidths(id)).toEqual({})
  await storage.setDocumentProtection(id,false,1)
  storage.directoryContext().journal.addGeneratedIndex({docId:id,rootId:'notes',folderId:'fixture',token:'fixture',active:1,digest:'fixture'})
  await expect(storage.setTableWidths(id,key,[90,110],()=>{})).rejects.toMatchObject({code:'GENERATED_INDEX'})
 })
 it('requires the owner session, CSRF, current lease epoch, an opaque key and a bounded integer array',async()=>{
  server=await createServer(cfg);const host=new URL(server.origin).host
  const auth:Record<string,string>={host,origin:server.origin}
  const session=await server.app.inject({method:'POST',url:'/api/session',headers:auth,payload:{ticket:server.ticket().split('#')[1]}})
  auth.cookie=String(session.headers['set-cookie']).split(';')[0];auth['x-csrf-token']=session.json().csrf
  const id=(await server.app.inject({url:'/api/catalog',headers:auth})).json().docs[0].docId,url='/api/docs/'+id+'/table-widths'
  const lease=(await server.app.inject({method:'POST',url:'/api/docs/'+id+'/lease',headers:auth,payload:{action:'acquire',tabId:'width-test'}})).json()
  const payload={token:lease.token,epoch:lease.epoch,tableKey:key,widths:[400,60]}
  const put=(data:object,headers=auth)=>server!.app.inject({method:'PUT',url,headers,payload:data})
  expect((await server.app.inject({url,headers:{host}})).statusCode).toBe(401)
  expect((await put(payload,{...auth,'x-csrf-token':'bad'})).statusCode).toBe(403)
  expect((await put({...payload,epoch:lease.epoch+1})).statusCode).toBe(423)
  for(const invalid of [[41,80],[80,4097],[48.5,99],['text',99],[50],Array(65).fill(42)]){
    expect(validWidths(invalid)).toBe(false);expect((await put({...payload,widths:invalid})).statusCode).toBe(400)
  }
  expect(tableWidthKey.test('Name | Value')).toBe(false);expect((await put({...payload,tableKey:'Name | Value'})).statusCode).toBe(400)
  expect((await put({...payload,content:'NEVER STORED'})).statusCode).toBe(400)
  expect((await put(payload)).statusCode).toBe(200)
  expect((await server.app.inject({url,headers:auth})).json()).toEqual({[key]:[400,60]})
 })
})
