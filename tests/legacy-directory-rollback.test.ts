import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,writeFile,readFile,rename,stat,readdir,rm,realpath} from 'node:fs/promises'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {expect,test} from 'vitest'
import {loadConfig} from '../src/config'
import {createServer} from '../src/server'
import {Storage} from '../src/storage'
import {Journal} from '../src/storage/journal'
import {hash,identity} from '../src/storage/files'
import {LanPolicy} from '../src/lan-policy'
import {createVisitorRoutes} from '../src/lan-server'

type Method='GET'|'POST'|'PUT'|'DELETE'
type Config=ReturnType<typeof loadConfig>
type Receipt={statusCode:number;body:string;json:()=>any;headers:Record<string,unknown>}
const metadata=(cfg:Config,fn:(d:DatabaseSync)=>void)=>{
  const db=new DatabaseSync(path.join(cfg.storage.stateDir,'state.sqlite'))
  try{fn(db)}finally{db.close()}
}
const retiredTable='CREATE TABLE directory_pages(folderId TEXT PRIMARY KEY,docId TEXT UNIQUE NOT NULL,rootId TEXT NOT NULL,token TEXT UNIQUE NOT NULL)'
const retiredBytes=Buffer.from('\uFEFF<!-- localmd:page-v1 00000000-0000-4000-a000-000000000000 0123456789abcdef -->\r\n# Group\r\n\r\n- [not-public-child.md](./not-public-child.md)\r\n\r\nlegacy-private-prose\r\n![private](image.png)\r\n')
const originalBefore=Buffer.from('# 旧历史版本\n')
async function fixture(run:(args:{tmp:string;root:string;cfg:Config;call:(m:Method,p:string,body?:object)=>Promise<Receipt>;start:()=>Promise<void>;stop:()=>Promise<void>})=>Promise<void>){
  const parent=await realpath(tmpdir()),tmp=await mkdtemp(path.join(parent,'LocalMD-retired-directory-')),root=path.join(tmp,'notes')
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:root,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan!.sharesFile=path.join(tmp,'shares.yaml')
  let svc:Awaited<ReturnType<typeof createServer>>|undefined,h:Record<string,string>={}
  const call=(method:Method,url:string,payload?:object)=>svc!.app.inject({method,url:'/api'+url,payload,headers:h})
  const stop=async()=>{await svc?.close();svc=undefined}
  const start=async()=>{
    await stop();svc=await createServer(cfg)
    h={host:new URL(svc.origin).host,origin:svc.origin}
    const auth=await call('POST','/session',{ticket:svc.ticket().split('#')[1]});expect(auth.statusCode,auth.body).toBe(200)
    h.cookie=String(auth.headers['set-cookie']).split(';')[0]!;h['x-csrf-token']=auth.json().csrf
  }
  try{await mkdir(root);await run({tmp,root,cfg,call,start,stop})}
  finally{await stop();expect(path.dirname(tmp)).toBe(parent);expect(path.basename(tmp)).toMatch(/^LocalMD-retired-directory-/);await rm(tmp,{recursive:true,force:true,maxRetries:3})}
}
async function guest(cfg:Config,tmp:string,run:(app:Awaited<ReturnType<typeof createVisitorRoutes>>,files:Storage)=>Promise<void>){
  const files=new Storage(cfg);await files.start()
  const web=path.join(tmp,'fixture-visitor'),policy=new LanPolicy(cfg.lan!.sharesFile)
  await mkdir(web,{recursive:true});await writeFile(path.join(web,'editor.sha256'),'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');await writeFile(path.join(web,'visitor.html'),'<title>fixture</title>')
  const app=await createVisitorRoutes({files,policy,web})
  try{await run(app,files)}finally{await app.close();await files.close()}
}
test('fresh state: no implicit directory index or retired table, ordinary same-name document and directory rename remain normal',async()=>{
  await fixture(async({root,cfg,call,start,stop})=>{
    await mkdir(path.join(root,'Same','Empty'),{recursive:true})
    const old=path.join(root,'Same','Same.md'),body=Buffer.from('# ordinary\r\n');await writeFile(old,body)
    const before=(await stat(old,{bigint:true})).mtimeNs
    await start()
    const cat=(await call('GET','/catalog')).json(),doc=cat.docs[0]
    expect(cat.folders.every((f:any)=>/^[a-f0-9]{32}$/.test(f.folderId))).toBe(true)
    expect(doc).toMatchObject({path:'Same/Same.md',access:'edit'});expect(doc.directoryPage).toBeUndefined()
    expect((await call('GET','/library/directory-page?root=notes&path=Same')).statusCode).toBe(404)
    expect((await call('PUT','/library/directory-page',{root:'notes',path:'Same',revision:'0'.repeat(64),notes:[]})).statusCode).toBe(404)
    expect(await readdir(path.join(root,'Same','Empty'))).toEqual([])
    expect((await stat(old,{bigint:true})).mtimeNs).toBe(before)
    const moved=await call('POST','/library/files',{action:'rename',root:'notes',source:'Same',target:'New'})
    expect(moved.statusCode,moved.body).toBe(200)
    await new Promise(r=>setTimeout(r,600))
    expect(await readdir(path.join(root,'New'))).toEqual(['Empty','Same.md'])
    expect(await readFile(path.join(root,'New','Same.md'))).toEqual(body)
    expect((await call('GET','/docs/'+doc.docId)).json().access).toBe('edit')
    await stop()
    metadata(cfg,db=>expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='directory_pages'").get()).toBeUndefined())
  })
})
test('retired data: ordinary owner editing, search, history/drafts, rename and old-path reuse; LAN body/image and known-name isolation',async()=>{
  await fixture(async({tmp,root,cfg,call,start,stop})=>{
    const group=path.join(root,'Group'),file=path.join(group,'Group.md');await mkdir(group);await writeFile(file,retiredBytes)
    await writeFile(path.join(group,'same-title-copy.md'),retiredBytes)
    await writeFile(path.join(group,'not-public-child.md'),'private descendant')
    await writeFile(path.join(group,'ordinary.md'),'ordinary allowed note')
    const {default:sharp}=await import('sharp')
    await sharp({create:{width:4,height:4,channels:3,background:'#123456'}}).png().toFile(path.join(group,'image.png'))
    const mtime=(await stat(file,{bigint:true})).mtimeNs
    await start()
    const catalogue=async()=>(await call('GET','/catalog')).json().docs as Array<{path:string;docId:string;directoryPage?:boolean}>
    const id=(await catalogue()).find(e=>e.path==='Group/Group.md')!.docId,doc='/docs/'+id
    const read=(await call('GET',doc)).json()
    const draft=await call('PUT',doc+'/drafts/legacy-branch',{baseRev:read.baseRev,baseText:read.text,text:'saved private draft',editSeq:1})
    expect(draft.statusCode,draft.body).toBe(200)
    await stop()
    const journal=new Journal(cfg,true)
    try{journal.record(id,await journal.snapshot(originalBefore),originalBefore.length)}finally{journal.close()}
    const binding=[randomUUID().replaceAll('-',''),id,'notes',randomUUID()]
    metadata(cfg,db=>{db.exec(retiredTable);db.prepare('INSERT INTO directory_pages VALUES(?,?,?,?)').run(...binding)})
    await start()
    const current=(await call('GET',doc)).json()
    expect(current.access).toBe('edit');expect(current.text).toContain('legacy-private-prose')
    expect(current.drafts.some((d:any)=>d.branch==='legacy-branch')).toBe(true)
    expect((await call('GET',doc+'/history')).json().length).toBe(1)
    expect(await readFile(file)).toEqual(retiredBytes);expect((await stat(file,{bigint:true})).mtimeNs).toBe(mtime)
    const search=await call('POST','/library/search',{q:'legacy-private-prose',prefix:'',caseSensitive:false,whole:false,regex:false})
    expect(search.statusCode,search.body).toBe(200);expect(search.json().hits.some((h:any)=>h.docId===id)).toBe(true)
    expect((await catalogue()).find(e=>e.docId===id)?.directoryPage).toBeUndefined()
    const settings=await call('PUT','/library/settings',{revision:0,order:{'in:notes/Group':['f:'+id]},pinned:null,pinnedAt:0,favorites:[],tabs:[]})
    expect(settings.statusCode,settings.body).toBe(200)
    expect((await call('GET','/library/settings')).json().value.order['in:notes/Group']).toEqual(['f:'+id])
    const lock=(await call('POST',doc+'/lease',{action:'acquire',tabId:'legacy-tab'})).json()
    expect(lock.token).toBeTruthy()
    const save=await call('PUT',doc+'/content',{...lock,baseRev:current.baseRev,requestId:randomUUID(),branch:'ordinary-edit',editSeq:1,text:current.text+'normal owner edit\n'})
    expect(save.statusCode,save.body).toBe(200)
    expect((await call('POST',doc+'/lease',{action:'release',tabId:'legacy-tab',token:lock.token})).statusCode).toBe(200)
    const renameNote=await call('POST','/library/files',{root:'notes',action:'rename',source:'Group/Group.md',target:'Group/Owner renamed.md',expectedDocId:id})
    expect(renameNote.statusCode,renameNote.body).toBe(200)
    expect(renameNote.json().file.docId).toBe(id)
    // Existing library policy forbids app renames of folders with unindexed
    // images. Use the real filesystem, while stopped, for this second rename.
    const newRoot=path.join(root,'Renamed');await stop();await rename(group,newRoot)
    const renamed=path.join(newRoot,'Owner renamed.md'),edited=await readFile(renamed),editedTime=(await stat(renamed,{bigint:true})).mtimeNs
    await mkdir(group);await writeFile(file,'ordinary unrelated namesake')
    await start()
    const cat=await catalogue(),namesake=cat.find(e=>e.path==='Group/Group.md')!.docId,copy=cat.find(e=>e.path==='Renamed/same-title-copy.md')!.docId,ordinary=cat.find(e=>e.path==='Renamed/ordinary.md')!.docId,child=cat.find(e=>e.path==='Renamed/not-public-child.md')!.docId
    expect(namesake).not.toBe(id);expect(cat.find(e=>e.docId===id)?.path).toBe('Renamed/Owner renamed.md')
    expect((await call('GET','/docs/'+namesake)).json().drafts).toEqual([])
    expect((await call('GET',doc+'/history')).json().length).toBeGreaterThanOrEqual(2)
    expect((await call('GET',doc)).json().drafts.some((d:any)=>d.branch==='legacy-branch')).toBe(true)
    expect(await readFile(renamed)).toEqual(edited);expect((await stat(renamed,{bigint:true})).mtimeNs).toBe(editedTime)
    await expect(stat(path.join(newRoot,'Renamed.md'))).rejects.toMatchObject({code:'ENOENT'})
    await stop()
    metadata(cfg,db=>{const rows=db.prepare('SELECT * FROM directory_pages').all();expect(rows).toHaveLength(1);expect(Object.values(rows[0])).toEqual(binding)})
    const policy=new LanPolicy(cfg.lan!.sharesFile)
    await policy.updateFolder('notes','.',true);await policy.updateDocument('notes','Renamed/not-public-child.md',false);await policy.updateEnabled(true)
    await guest(cfg,tmp,async(app,store)=>{
      const pub=await app.inject('/api/visitor/catalog');expect(pub.statusCode,pub.body).toBe(200)
      expect(pub.json().docs.some((d:any)=>d.id===id||d.id===child)).toBe(false)
      expect(pub.json().docs.some((d:any)=>d.id===ordinary||d.id===namesake)).toBe(true)
      expect(pub.body).not.toContain('legacy-private-prose');expect(pub.body).not.toContain('not-public-child.md')
      for(const blocked of [id,copy,child]){
        const response=await app.inject('/api/visitor/docs/'+blocked);expect(response.statusCode,response.body).toBe(404)
        expect((await app.inject('/api/visitor/docs/'+blocked+'/images?path=image.png')).statusCode).toBe(404)
      }
      await expect(store.readPublished(id)).rejects.toMatchObject({statusCode:404})
      const open=await app.inject('/api/visitor/docs/'+ordinary);expect(open.statusCode,open.body).toBe(200)
      expect(open.json().text).toBe('ordinary allowed note')
      expect((await app.inject('/api/visitor/docs/'+namesake)).json().text).toBe('ordinary unrelated namesake')
      expect((await app.inject('/api/library/search')).statusCode).toBe(404)
    })
  })
},30000)


test('rollback does not resume a retired pending directory write after external parent move or attach it to a namesake',async()=>{
  await fixture(async({root,cfg,call,start,stop,tmp})=>{
    const old=path.join(root,'Group'),moved=path.join(root,'Moved'),file=path.join(old,'Group.md')
    await mkdir(old);await writeFile(file,retiredBytes);await start()
    const legacy=(await call('GET','/catalog')).json().docs[0].docId,read=(await call('GET','/docs/'+legacy)).json()
    await stop()
    const token=randomUUID(),req=randomUUID(),candidate=Buffer.from(retiredBytes.toString('utf8').replace('legacy-private-prose','unconfirmed write'))
    const state=new Journal(cfg,true)
    try{
      state.prepare({doc:legacy,token,requestId:req,baseRev:read.baseRev,previous:await state.snapshot(retiredBytes),candidate:await state.snapshot(candidate),
        candidateStored:true,fingerprint:'a'.repeat(64),branch:'directory-page',editSeq:1,time:Date.now(),size:retiredBytes.length})
    }finally{state.close()}
    const parent=await stat(old,{bigint:true}),physicalFolderId=hash(JSON.stringify(['notes',identity(parent),String(parent.birthtimeNs)])).slice(0,32)
    metadata(cfg,db=>{db.exec(retiredTable);db.prepare('INSERT INTO directory_pages VALUES(?,?,?,?)').run(physicalFolderId,legacy,'notes',randomUUID())})
    const staged='.localmd-'+token+'.tmp';await writeFile(path.join(old,staged),candidate)
    const originalTime=(await stat(file,{bigint:true})).mtimeNs,tempTime=(await stat(path.join(old,staged),{bigint:true})).mtimeNs
    await rename(old,moved);await mkdir(old);await writeFile(file,'unrelated replacement')
    await mkdir(path.join(root,'Unrelated'));await writeFile(path.join(root,'Unrelated','Group.md'),'ordinary same basename, different physical directory')
    await start()
    await new Promise(r=>setTimeout(r,600))
    const cat=(await call('GET','/catalog')).json().docs,newId=cat.find((d:any)=>d.path==='Moved/Group.md')!.docId
    expect(newId).not.toBe(legacy)
    const unrelated=cat.find((d:any)=>d.path==='Unrelated/Group.md')!.docId
    expect((await call('GET','/docs/'+newId)).json().text).toContain('legacy-private-prose')
    expect(await readFile(path.join(moved,'Group.md'))).toEqual(retiredBytes)
    expect(await readFile(path.join(moved,staged))).toEqual(candidate)
    expect((await stat(path.join(moved,'Group.md'),{bigint:true})).mtimeNs).toBe(originalTime)
    expect((await stat(path.join(moved,staged),{bigint:true})).mtimeNs).toBe(tempTime)
    expect(await readFile(file,'utf8')).toBe('unrelated replacement')
    await expect(stat(path.join(moved,'Moved.md'))).rejects.toMatchObject({code:'ENOENT'})
    await stop()
    metadata(cfg,db=>{
      expect(db.prepare('SELECT docId FROM directory_pages').get()?.docId).toBe(legacy)
      const operation=db.prepare('SELECT pending FROM operations WHERE requestId=?').get(req)
      expect(JSON.parse(String(operation?.pending))).toMatchObject({doc:legacy,requestId:req,token})
    })
    const rule=new LanPolicy(cfg.lan!.sharesFile);await rule.updateFolder('notes','.',true);await rule.updateEnabled(true)
    await guest(cfg,tmp,async(app)=>{
      const visitor=await app.inject('/api/visitor/catalog');expect(visitor.statusCode,visitor.body).toBe(200)
      expect(visitor.json().docs.some((d:any)=>d.id===legacy||d.id===newId||d.path==='Moved/Group.md')).toBe(false)
      expect(visitor.json().docs.some((d:any)=>d.id===unrelated)).toBe(true)
      expect((await app.inject('/api/visitor/docs/'+unrelated)).json().text).toBe('ordinary same basename, different physical directory')
      expect((await app.inject('/api/visitor/docs/'+legacy)).statusCode).toBe(404)
      expect((await app.inject('/api/visitor/docs/'+newId)).statusCode).toBe(404)
      expect((await app.inject('/api/visitor/docs/'+newId+'/images?path=image.png')).statusCode).toBe(404)
    })
  })
},25000)
