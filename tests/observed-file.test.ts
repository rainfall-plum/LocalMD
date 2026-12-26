import {test,expect} from 'vitest'
import {mkdtemp,mkdir,writeFile,readFile,rename,stat,realpath,rm,utimes} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {parse} from 'yaml'
import type {Config} from '../src/config'
import {Storage} from '../src/storage'
import {createServer} from '../src/server'

const enc=(text:string)=>Buffer.from('\uFEFF'+text.replaceAll('\n','\r\n'))
async function fixture<T>(run:(root:string,cfg:Config)=>Promise<T>,settle=50){
  const parent=await realpath(tmpdir()),dir=await mkdtemp(path.join(parent,'LocalMD-observed-file-')),root=path.join(dir,'notes');
  const cfg=parse(await readFile('localmd.example.yaml','utf8')) as Config;
  cfg.roots=[{id:'notes',path:root,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});
  cfg.lan={host:'auto',port:17681,sharesFile:path.join(dir,'shares.yaml')};
  cfg.scan.settleMs=settle;cfg.scan.reconcileSeconds=60;cfg.logging.enabled=false;cfg.plantuml.enabled=false;
  try{await mkdir(root);return await run(root,cfg)}finally{
    expect(path.dirname(dir)).toBe(parent);expect(path.basename(dir)).toMatch(/^LocalMD-observed-file-/);
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}
const eventually=async(probe:()=>Promise<boolean>)=>{
  for(let attempt=0;attempt<120;attempt++){
    // The Windows atomic replacement briefly denies simultaneous file reads.
    try{if(await probe())return}catch(err){
      if(process.platform!=='win32'||(err as NodeJS.ErrnoException).code!=='EBUSY'||attempt===119)throw err
    }
    await new Promise(r=>setTimeout(r,75))
  }
  throw Error('Expected ordinary file operation did not converge')
}

test('an unopened ordinary file atomically replaced before its watcher update waits for rescan; later save and move preserve bytes',async()=>{
 await fixture(async(root,cfg)=>{
   const file=path.join(root,'Unopened.md'),next=path.join(root,'next.tmp')
   await writeFile(file,enc('# First\n\nOriginal\n'))
   const storage=new Storage(cfg)
   try{
     await storage.start()
     const {index}=storage.directoryContext(),entry=storage.catalog().docs[0]!,id=entry.docId
     const indexed=index.get(id),first=await stat(file,{bigint:true});
     expect(index.witnessOf(id)).toBeUndefined()
     const replacement='# Second\n\nExternal editor change\n'
     // Ordinary atomic-write behavior of an external editor, in a disposable directory.
     await writeFile(next,enc(replacement));await rename(next,file)
     const observed=await stat(file,{bigint:true})
     expect(observed.ino).not.toBe(first.ino)
     expect(index.get(id).fileIdentity).toBe(indexed.fileIdentity)
     expect(()=>index.assertObservedFile(indexed,observed)).toThrow()
     await expect(storage.snapshot(id,'fixture')).rejects.toMatchObject({statusCode:409,code:'IDENTITY_RECHECK'})
     await expect(storage.pathFor(id,true)).rejects.toMatchObject({statusCode:409,code:'IDENTITY_RECHECK'})
     expect(await readFile(file)).toEqual(enc(replacement));expect(index.witnessOf(id)).toBeUndefined()
     await index.reconcile()
     const current=await storage.snapshot(id,'fixture');expect(current.body?.text).toBe(replacement)
     expect(current.body?.access).toBe('edit');expect(()=>index.assertObservedFile(index.get(id),observed)).not.toThrow()
     const saved=replacement+'Accepted change.\n'
     const result=await storage.save(id,{requestId:randomUUID(),baseRev:current.body!.baseRev,text:saved,branch:'normal-edit',editSeq:1})
     expect('pending' in result).toBe(false);expect(await readFile(file)).toEqual(enc(saved));expect(storage.history(id)).toHaveLength(1)
     const moved=path.join(root,'Moved.md');await rename(file,moved);await index.reconcile()
     expect(storage.catalog().docs.find(d=>d.path==='Moved.md')?.docId).toBe(id)
     expect((await storage.snapshot(id,'fixture')).body?.text).toBe(saved)
     expect(await readFile(moved)).toEqual(enc(saved))
     // A fresh path occupant is a normal independent note, not the moved history.
     await writeFile(file,enc('# New file\n'));await index.reconcile()
     const fresh=storage.catalog().docs.find(d=>d.path==='Unopened.md')!
     expect(fresh.docId).not.toBe(id);expect(storage.history(fresh.docId)).toHaveLength(0)
     expect((await storage.snapshot(fresh.docId,'fixture')).body?.text).toBe('# New file\n')
   }finally{await storage.close()}
 },60000)
},30000)

test('native ctime change of ordinary same-size note after equal-mtime write is noticed, with exact source and history retained',async()=>{
 await fixture(async(root,cfg)=>{
   const file=path.join(root,'Normal.md');await writeFile(file,'# A\nbody A\n')
   const fixed=new Date('2023-01-01T00:00:00.000Z');await utimes(file,fixed,fixed)
   const events:string[]=[],storage=new Storage(cfg,(kind,data)=>{if(kind==='catalog.upsert')events.push(String(data.docId))})
   try{
     await storage.start();const id=storage.catalog().docs[0]!.docId,{index}=storage.directoryContext()
     const first=await stat(file,{bigint:true}),stamp=index.nativeChangeStamp(id)
     expect((await storage.snapshot(id,'fixture')).body?.text).toBe('# A\nbody A\n')
     await new Promise(r=>setTimeout(r,35));await writeFile(file,'# B\nbody B\n');await utimes(file,fixed,fixed)
     const later=await stat(file,{bigint:true});expect([later.ino,later.mtimeNs,later.size]).toEqual([first.ino,first.mtimeNs,first.size])
     expect(later.ctimeNs).not.toBe(first.ctimeNs)
     await index.reconcile();expect(index.nativeChangeStamp(id)).not.toBe(stamp)
     expect(events).toContain(id);expect((await storage.snapshot(id,'fixture')).body?.text).toBe('# B\nbody B\n')
     expect(await readFile(file,'utf8')).toBe('# B\nbody B\n');expect(storage.history(id)).toHaveLength(0)
   }finally{await storage.close()}
 })
},30000)

test('normal owner directory generation, ordinary leased save and rename, re-open after restart leave index and note consistent',async()=>{
 await fixture(async(root,cfg)=>{
   const group=path.join(root,'Group'),file=path.join(group,'A.md'),neighbor=path.join(group,'B.md')
   await mkdir(path.join(group,'Sub'),{recursive:true});await writeFile(file,enc('# Alpha\n'));await writeFile(neighbor,enc('# Neighbor\n'))
   await writeFile(path.join(group,'Sub','C.md'),enc('# Third\n'))
   let service:Awaited<ReturnType<typeof createServer>>|undefined;let headers:Record<string,string>={}
   const call=(method:'GET'|'PUT'|'POST',url:string,payload?:object)=>service!.app.inject({method,url:'/api'+url,headers,payload})
   const ok=async(method:'GET'|'PUT'|'POST',url:string,payload?:object)=>{const r=await call(method,url,payload);expect(r.statusCode,r.body).toBe(200);return r.json()}
   const start=async()=>{service=await createServer(cfg);headers={host:new URL(service.origin).host,origin:service.origin};const auth=await call('POST','/session',{ticket:service.ticket().split('#')[1]});expect(auth.statusCode).toBe(200);headers.cookie=String(auth.headers['set-cookie']).split(';')[0];headers['x-csrf-token']=auth.json().csrf}
   try{
     await start();let c=await ok('GET','/catalog');const folder=c.folders.find((d:any)=>d.path==='Group'),doc=c.docs.find((d:any)=>d.path==='Group/A.md')
     const gen=await ok('POST','/library/directory-page',{root:'notes',path:'Group',folderId:folder.folderId});expect(gen.createdCount).toBe(2)
     const generated=path.join(group,'Group.md'),originalIndex=await readFile(generated)
     expect(originalIndex.toString()).toContain('./Sub/Sub.md');expect((await ok('GET','/docs/'+gen.indexDocId)).access).toBe('read')
     const initial=await ok('GET','/docs/'+doc.docId),lease=await ok('POST','/docs/'+doc.docId+'/lease',{action:'acquire',tabId:'fixture-tab'})
     const saved='# Alpha\n\nOrdinary edit\n'
     await ok('PUT','/docs/'+doc.docId+'/content',{token:lease.token,epoch:lease.epoch,requestId:randomUUID(),baseRev:initial.baseRev,branch:'fixture-branch',editSeq:1,text:saved})
     await ok('POST','/docs/'+doc.docId+'/lease',{action:'release',tabId:'fixture-tab',token:lease.token})
     expect(await readFile(file)).toEqual(enc(saved));expect(await readFile(generated)).toEqual(originalIndex)
     await ok('POST','/library/files',{action:'rename',root:'notes',source:'Group/A.md',target:'Group/Changed.md',expectedDocId:doc.docId})
     await eventually(async()=> (await readFile(generated,'utf8')).includes('./Changed.md'))
     expect(await readFile(neighbor)).toEqual(enc('# Neighbor\n'))
     expect(await readFile(path.join(group,'Changed.md'))).toEqual(enc(saved))
     await service!.close();service=undefined;await start()
     c=await ok('GET','/catalog');expect(c.docs.find((d:any)=>d.path==='Group/Changed.md')?.docId).toBe(doc.docId)
     expect(c.docs.find((d:any)=>d.path==='Group/Group.md')).toMatchObject({docId:gen.indexDocId,generatedIndex:true,access:'read'})
     expect((await ok('GET','/docs/'+doc.docId)).text).toBe(saved)
     expect((await ok('GET','/docs/'+gen.indexDocId)).access).toBe('read')
     expect(await readFile(generated,'utf8')).toContain('./Changed.md')
     expect(await readFile(neighbor)).toEqual(enc('# Neighbor\n'))
   }finally{await service?.close()}
 })
},45000)

// All files below are disposable local owner notes. A successful normal
// generation creates the actual binding; subsequent operations are ordinary
// filesystem moves and document creation, not simulated privilege checks.
async function seedIndex(root:string,cfg:Config) {
  const group=path.join(root,'Group');await mkdir(group);await writeFile(path.join(group,'A.md'),enc('# Ordinary note\n'));
  const service=await createServer(cfg),headers:Record<string,string>={host:new URL(service.origin).host,origin:service.origin};
  try{
    const auth=await service.app.inject({method:'POST',url:'/api/session',headers,payload:{ticket:service.ticket().split('#')[1]}});
    expect(auth.statusCode).toBe(200);headers.cookie=String(auth.headers['set-cookie']).split(';')[0];headers['x-csrf-token']=auth.json().csrf;
    const cat=(await service.app.inject({method:'GET',url:'/api/catalog',headers})).json();
    const folder=cat.folders.find((d:any)=>d.path==='Group'&&d.rootId==='notes');
    const gen=await service.app.inject({method:'POST',url:'/api/library/directory-page',headers,payload:{root:'notes',path:'Group',folderId:folder.folderId}});
    expect(gen.statusCode,gen.body).toBe(200);
    const file=path.join(group,'Group.md');
    return {id:gen.json().indexDocId as string,folderId:folder.folderId as string,file,group,bytes:await readFile(file),native:await stat(file,{bigint:true})};
  }finally{await service.close()}
}
test('ordinary same-name note in a new physical parent receives a fresh identity, never the old generated witness',async()=>{
 await fixture(async(root,cfg)=>{
   const old=await seedIndex(root,cfg),archived=path.join(path.dirname(root),'Archived originals');
   // Move the original folder aside in the disposable fixture, then create
   // a genuinely new parent and ordinary same-name Markdown file.
   await rename(old.group,archived);await mkdir(old.group);const newText='# New independent local note\n';
   await writeFile(old.file,enc(newText));
   const storage=new Storage(cfg);
   try{
     await storage.start();const {index,journal}=storage.directoryContext();
     const fresh=storage.catalog().docs.find(d=>d.path==='Group/Group.md')!;
     expect(fresh.docId).not.toBe(old.id);expect(fresh.generatedIndex).toBeUndefined();expect(fresh.access).toBe('edit');
     const snap=await storage.snapshot(fresh.docId,'ordinary');
     expect(snap.body?.text).toBe(newText);expect(storage.history(fresh.docId)).toHaveLength(0);
     expect(journal.generatedIndexDocs.get(old.id)?.folderId).toBe(old.folderId);
     const witness=index.witnessOf(old.id)!;
     expect(witness.fileIdentity).toBe(old.native.dev.toString(16)+'-'+old.native.ino.toString(16));expect(witness.birthtimeNs).toBe(String(old.native.birthtimeNs));expect(witness.detached).toBe(1);
     const saved=newText+'Normal edit.\n';
     await storage.save(fresh.docId,{requestId:randomUUID(),baseRev:snap.body!.baseRev,text:saved,branch:'ordinary-new',editSeq:1});
     expect(await readFile(old.file)).toEqual(enc(saved));expect(await readFile(path.join(archived,'Group.md'))).toEqual(old.bytes);
     expect(index.witnessOf(old.id)).toEqual(witness);
   }finally{await storage.close()}
 })
},30000)
test('ordinary same-name note in an existing parent is independent when the moved original is physically witnessed in another local root',async()=>{
 await fixture(async(root,cfg)=>{
   const other=path.join(path.dirname(root),'other notes');await mkdir(other);cfg.roots.push({id:'other',path:other,access:'edit'});
   const old=await seedIndex(root,cfg),moved=path.join(other,'Archive.md');
   await rename(old.file,moved);
   const created='# A new ordinary local document\n';await writeFile(old.file,enc(created));
   // A copy with identical bytes is a different physical entity and remains
   // an ordinary document. No sharing or visitor service is started.
   const copy=path.join(other,'Copy.md');await writeFile(copy,old.bytes);
   const storage=new Storage(cfg);
   try{
     await storage.start();const {index,journal}=storage.directoryContext();
     const cat=storage.catalog().docs,fresh=cat.find(d=>d.rootId==='notes'&&d.path==='Group/Group.md')!,
       original=cat.find(d=>d.rootId==='other'&&d.path==='Archive.md')!,copied=cat.find(d=>d.rootId==='other'&&d.path==='Copy.md')!;
     expect(fresh.docId).not.toBe(old.id);expect(fresh.generatedIndex).toBeUndefined();
     expect((await storage.snapshot(fresh.docId,'ordinary')).body?.text).toBe(created);
     expect((await storage.snapshot(fresh.docId,'ordinary')).body?.access).toBe('edit');
     expect(original.docId).not.toBe(old.id);expect(original.generatedIndex).toBe(true);expect(original.access).toBe('read');
     expect(copied.generatedIndex).toBeUndefined();expect(copied.access).toBe('edit');
     expect(await readFile(old.file)).toEqual(enc(created));expect(await readFile(moved)).toEqual(old.bytes);expect(await readFile(copy)).toEqual(old.bytes);
     expect(journal.generatedIndexDocs.get(old.id)?.rootId).toBe('notes');
     const oldWitness=index.witnessOf(old.id)!;expect(oldWitness.detached).toBe(1);
     expect(oldWitness.birthtimeNs).toBe(String(old.native.birthtimeNs));
     expect(index.witnessOf(original.docId)).toBeUndefined();
     await index.reconcile();expect(index.witnessOf(old.id)).toEqual(oldWitness);
     expect(await readFile(moved)).toEqual(old.bytes);
   }finally{await storage.close()}
 })
},30000)

test('an ambiguous external atomic replacement of an existing generated file is left intact without recording its physical identity as the bound original',async()=>{
 await fixture(async(root,cfg)=>{
   const old=await seedIndex(root,cfg),temp=path.join(old.group,'external.tmp');
   const external='# Externally edited local index\n';await writeFile(temp,external);await rename(temp,old.file);
   const storage=new Storage(cfg);
   try{
     await storage.start();const {index}=storage.directoryContext();
     const current=storage.catalog().docs.find(d=>d.path==='Group/Group.md')!;
     // The original physical parent did not change and the former native file
     // is not witnessed at a new location. Do not guess, overwrite or rebind.
     expect(current.docId).toBe(old.id);const witness=index.witnessOf(old.id)!;
     const snap=await storage.snapshot(old.id,'fixture');
     expect(snap.body?.access).toBe('read');expect(snap.body?.warning).toMatch(/身份尚未确认/);
     expect(await readFile(old.file,'utf8')).toBe(external);
     expect(witness.birthtimeNs).toBe(String(old.native.birthtimeNs));expect(index.witnessOf(old.id)).toEqual(witness);
     await index.reconcile();expect(index.witnessOf(old.id)).toEqual(witness);expect(await readFile(old.file,'utf8')).toBe(external);
   }finally{await storage.close()}
 })
},30000)
