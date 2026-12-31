import { randomUUID } from 'node:crypto'
import { mkdir,mkdtemp,readFile,writeFile,stat,rename,rm,chmod } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach,beforeEach,describe,expect,it } from 'vitest'
import { parse } from 'yaml'
import type { Config } from '../src/config.js'
import { Storage } from '../src/storage.js'
let base:string,filename:string,cfg:Config,storage:Storage,id:string
const original='\ufeff# 原文\r\n\r\n正文\r\n'
const events:string[]=[]
async function start(){
 storage=new Storage(cfg,(type)=>events.push(type));await storage.start()
}
beforeEach(async()=>{
 base=await mkdtemp(path.join(tmpdir(),'lmd-edit-protection-'));const root=path.join(base,'notes')
 await mkdir(root);filename=path.join(root,'note.md');await writeFile(filename,original)
 cfg=parse(await readFile('localmd.example.yaml','utf8'));cfg.roots=[{id:'notes',path:root,access:'edit'}]
 cfg.storage.stateDir=path.join(base,'state');cfg.storage.imageDir=path.join(base,'images')
 cfg.scan.settleMs=50;events.length=0
 await start();id=storage.catalog().docs[0].docId
})
afterEach(async()=>{await storage?.close();if(path.dirname(base)===tmpdir()&&path.basename(base).startsWith('lmd-edit-protection-'))await rm(base,{recursive:true,force:true})})
const until=async(fn:()=>boolean)=>{
 const deadline=Date.now()+8000;while(!fn()&&Date.now()<deadline)await new Promise(r=>setTimeout(r,75))
 expect(fn()).toBe(true)
}
describe('user document editing protection',()=>{
 it('is independently persisted, invalidates a conditional snapshot, preserves bytes and history',async()=>{
  const before=await storage.snapshot(id,'instance'),stamp=(await stat(filename,{bigint:true})).mtimeNs
  expect(before.body?.access).toBe('edit')
  expect(await storage.setDocumentProtection(id,true,0)).toEqual({enabled:true,revision:1})
  const locked=await storage.snapshot(id,'instance',before.etag)
  expect(locked.body).toMatchObject({access:'read',userReadOnly:true,userReadOnlyRevision:1})
  expect(locked.etag).not.toBe(before.etag);expect(events).toContain('catalog.upsert')
  expect(storage.catalog().docs[0]).toMatchObject({access:'edit',userReadOnly:true,userReadOnlyRevision:1})
  expect(await storage.pathFor(id,true)).toBe(filename) // organization remains possible
  await expect(storage.editablePathFor(id)).rejects.toMatchObject({code:'USER_READ_ONLY'})
  expect(await readFile(filename,'utf8')).toBe(original);expect((await stat(filename,{bigint:true})).mtimeNs).toBe(stamp)
  expect(storage.history(id)).toHaveLength(0)
  await storage.close();await start()
  expect(await storage.read(id)).toMatchObject({access:'read',userReadOnly:true})
  await expect(storage.setDocumentProtection(id,false,0)).rejects.toMatchObject({code:'PROTECTION_CHANGED'})
  expect(await storage.setDocumentProtection(id,false,1)).toEqual({enabled:false,revision:2})
  expect(await storage.read(id)).toMatchObject({access:'edit',userReadOnly:false,userReadOnlyRevision:2})
 })
 it('retains private drafts while editing is protected and reloads external changes',async()=>{
  const before=await storage.read(id)
  const write={baseRev:before.baseRev,text:'保留的草稿',branch:'test',editSeq:1,requestId:randomUUID()}
  storage.putDraft(id,'test',{...write,baseText:before.text})
  await storage.setDocumentProtection(id,true,0)
  await expect(storage.save(id,write)).rejects.toMatchObject({code:'USER_READ_ONLY'})
  expect(storage.drafts(id)).toMatchObject([{text:'保留的草稿'}])
  await writeFile(filename,'外部修改\n')
  const disk=await storage.read(id);expect(disk).toMatchObject({access:'read',text:'外部修改\n'})
  expect(storage.drafts(id)).toHaveLength(1)
  await storage.setDocumentProtection(id,false,1)
  await expect(storage.save(id,write)).rejects.toMatchObject({code:'CONFLICT'})
  expect(await readFile(filename,'utf8')).toBe('外部修改\n')
 })
 it('follows a witnessed external rename but does not transfer to a new occupant of the old path',async()=>{
  await storage.setDocumentProtection(id,true,0)
  const target=path.join(path.dirname(filename),'renamed.md');await rename(filename,target)
  await until(()=>storage.catalog().docs.some(d=>d.path==='renamed.md'&&d.docId===id))
  expect(await storage.read(id)).toMatchObject({userReadOnly:true,access:'read'})
  await writeFile(filename,'新文档\n')
  await until(()=>storage.catalog().docs.some(d=>d.path==='note.md'))
  const next=storage.catalog().docs.find(d=>d.path==='note.md')!
  expect(next.docId).not.toBe(id);expect(next.userReadOnly).toBeUndefined()
  expect(await storage.read(next.docId)).toMatchObject({access:'edit'})
 })
 it('does not offer editing protection as a way to unlock an actual generated index',async()=>{
  const {journal}=storage.directoryContext()
  journal.addGeneratedIndex({docId:id,rootId:'notes',folderId:'fixture',token:'fixture',active:1,digest:'fixture'})
  expect(storage.catalog().docs[0]).toMatchObject({generatedIndex:true,access:'read'})
  await expect(storage.setDocumentProtection(id,false,0)).rejects.toMatchObject({code:'GENERATED_INDEX'})
  expect(journal.documentProtection(id)).toEqual({enabled:false,revision:0})
 })
 it('cannot grant filesystem write access by clearing local protection',async()=>{
  await storage.setDocumentProtection(id,true,0)
  const previous=(await stat(filename)).mode & 0o777
  try{
   // On Windows this sets the native read-only file attribute (not an ACL).
   await chmod(filename,0o444)
   expect((await stat(filename)).mode & 0o222).toBe(0)
   await storage.setDocumentProtection(id,false,1)
   expect(await storage.read(id)).toMatchObject({access:'read',userReadOnly:false})
   await expect(storage.setDocumentProtection(id,true,2)).rejects.toMatchObject({code:'READ_ONLY'})
  }finally{await chmod(filename,previous)}
 })
})
