import {test,expect,vi} from 'vitest'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,writeFile,rename,unlink,rm,stat,readdir,realpath,utimes,symlink} from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import * as filesystem from '../src/storage/files'
import {loadConfig} from '../src/config'
import {createServer} from '../src/server'
import {Storage} from '../src/storage'
import {Catalog} from '../src/storage/catalog'
import {createVisitorRoutes} from '../src/lan-server'
import {LanPolicy} from '../src/lan-policy'
import {generatedMarkdown,validGeneratedMarkdown} from '../src/storage/generated-index-markdown'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
// The built-in ESM namespace is sealed on Node. Only this spec's unlink
// wrapper is replaceable; all other filesystem operations remain native.
vi.mock('node:fs/promises',async importOriginal=>{
 const actual=await importOriginal<typeof import('node:fs/promises')>()
 return {...actual,unlink:vi.fn(actual.unlink)}
})
const base='/library/directory-page'
const waitFor=async(f:()=>Promise<boolean>)=>{let error:unknown;for(let i=0;i<125;i++){try{if(await f())return}catch(e){error=e}await new Promise(r=>setTimeout(r,80))}throw Error('目录索引未收敛：'+String(error??''))}
type Receipt={statusCode:number;body:string;json:()=>any;headers:Record<string,unknown>}
type Method='GET'|'PUT'|'POST'|'DELETE'
async function fixture(run:(a:{tmp:string;root:string;cfg:ReturnType<typeof loadConfig>;call:(m:Method,p:string,body?:object)=>Promise<Receipt>;start:()=>Promise<void>;stop:()=>Promise<void>})=>Promise<void>){
  const parent=await realpath(tmpdir()),tmp=await mkdtemp(path.join(parent,'LocalMD-generated-index-')),root=path.join(tmp,'notes'),group=path.join(root,'Group')
  await mkdir(path.join(group,'Sub'),{recursive:true})
  await writeFile(path.join(group,'A.md'),'A\r\n');await writeFile(path.join(group,'B.md'),'B\r\n')
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'root',path:root,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan!.sharesFile=path.join(tmp,'shares.yaml');cfg.scan.settleMs=45
  let svc:Awaited<ReturnType<typeof createServer>>|undefined,h:Record<string,string>={}
  const call=(method:Method,url:string,payload?:object)=>svc!.app.inject({method,url:'/api'+url,payload,headers:h})
  const stop=async()=>{await svc?.close();svc=undefined}
  const start=async()=>{await stop();svc=await createServer(cfg);h={host:new URL(svc.origin).host,origin:svc.origin};const auth=await call('POST','/session',{ticket:svc.ticket().split('#')[1]});expect(auth.statusCode).toBe(200);h.cookie=String(auth.headers['set-cookie']).split(';')[0];h['x-csrf-token']=auth.json().csrf}
  try{await start();await run({tmp,root,cfg,call,start,stop})}finally{await stop();expect(path.dirname(tmp)).toBe(parent);expect(path.basename(tmp)).toMatch(/^LocalMD-generated-index-/);await rm(tmp,{recursive:true,force:true,maxRetries:3})}
}
async function nativeMove(from:string,to:string){
 const origin=await stat(from,{bigint:true}),waits=[40,80,160,320,400]
 for(let i=0;;i++){
   try{await rename(from,to);const moved=await stat(to,{bigint:true});expect([moved.dev,moved.ino,moved.birthtimeNs]).toEqual([origin.dev,origin.ino,origin.birthtimeNs]);return}
   catch(e){
     if(process.platform!=='win32'||!['EPERM','EBUSY'].includes((e as NodeJS.ErrnoException).code??'')||i===waits.length)throw e
     const source=await stat(from,{bigint:true});expect([source.dev,source.ino,source.birthtimeNs]).toEqual([origin.dev,origin.ino,origin.birthtimeNs])
     await expect(stat(to)).rejects.toMatchObject({code:'ENOENT'});await new Promise(r=>setTimeout(r,waits[i]))
   }
 }
}
const catalog=async(call:(m:Method,p:string,body?:object)=>Promise<Receipt>)=>(await call('GET','/catalog')).json()
const create=async(call:(m:Method,p:string,body?:object)=>Promise<Receipt>,rel='Group')=>{
  const cat=await catalog(call),folder=rel?cat.folders.find((f:any)=>f.path===rel):cat.roots[0]
  return call('POST',base,{root:'root',path:rel,folderId:folder.folderId})
}
test('generated link labels preserve Markdown punctuation and percent-encoded file names exactly',()=>{
 const token=randomUUID(),name='中文 [#](100%) ~~A~~ &amp; $x$.md'
 const raw=generatedMarkdown(token,'特殊 ~&$',[{id:'f:test',kind:'doc',name,path:name}])
 expect(raw).toContain('\\~\\~A\\~\\~ \\&amp; \\$x\\$')
 const match=/\]\(\.\/([^)]*)\)/.exec(raw)
 expect(match).toBeTruthy();expect(decodeURIComponent(match![1])).toBe(name)
 expect(validGeneratedMarkdown(token,raw)).toBe(true)
 expect(validGeneratedMarkdown(token,raw+'user extra')).toBe(false)
})
test('real collation ties have deterministic raw name order despite mtime, and escaped labels point to their literal files',async()=>{
 await fixture(async({root,call})=>{
   const g=path.join(root,'Group'),names=['2.md','02.md','A.md','Á.md','B.md','foo~~bar~~.md','A&amp;B.md','$value$.md','中文 (1)#100%.md']
   const collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'})
   expect(collator.compare('2.md','02.md')).toBe(0);expect(collator.compare('A.md','Á.md')).toBe(0)
   const expected=[...names].sort((a,b)=>collator.compare(a,b)||(a<b?-1:a>b?1:0))
   const now=Date.now()-60000
   for(let i=0;i<names.length;i++){
     const p=path.join(g,names[i]);await writeFile(p,'contents of '+names[i]);await utimes(p,new Date(now+i*1000),new Date(now+i*1000))
   }
   await waitFor(async()=>(await catalog(call)).docs.filter((d:any)=>d.path.startsWith('Group/')).length===names.length)
   const cat=await catalog(call),folder=cat.folders.find((f:any)=>f.path==='Group')
   if(process.platform==='win32'){
     const wrong=await call('POST',base,{root:'root',path:'group',folderId:folder.folderId})
     expect(wrong.statusCode,wrong.body).toBe(409);await expect(stat(path.join(g,'Group.md'))).rejects.toMatchObject({code:'ENOENT'})
   }
   const response=await create(call);expect(response.statusCode,response.body).toBe(200)
   const file=path.join(g,'Group.md'),original=await readFile(file,'utf8'),id=response.json().indexDocId
   const links=Array.from(original.matchAll(/^- \[(.*)\]\(\.\/([^)]*)\)$/gm))
   expect(links.map(m=>decodeURIComponent(m[2]))).toEqual(['Sub/Sub.md',...expected])
   for(const [,label,encoded] of links.slice(1)){
     const name=decodeURIComponent(encoded)
     // In CommonMark link text escaped punctuation is literal. Decode this
     // exact representation and verify the relative target on native disk.
     expect(label.replace(/\\(.)/g,'$1')).toBe(name)
     expect(await readFile(path.join(g,name),'utf8')).toBe('contents of '+name)
   }
   expect(original).toContain('[foo\\~\\~bar\\~\\~.md]')
   expect(original).toContain('[A\\&amp;B.md]')
   expect(original).toContain('[\\$value\\$.md]')
   const stamp=(await catalog(call)).docs.find((d:any)=>d.path==='Group/2.md').mtimeNs
   for(let i=0;i<names.length;i++){
     const p=path.join(g,names[i]);await utimes(p,new Date(now+(names.length-i)*1000),new Date(now+(names.length-i)*1000))
   }
   await waitFor(async()=>(await catalog(call)).docs.find((d:any)=>d.path==='Group/2.md').mtimeNs!==stamp)
   await waitFor(async()=>{const r=await call('GET','/docs/'+id);return r.statusCode===200&&!r.json().warning})
   expect(await readFile(file,'utf8')).toBe(original)
 })
},30000)
test('manual-only generation, exact sidebar ordering, links, file operations, rename, restart and no silent recreation',async()=>{
 await fixture(async({root,cfg,call,start,stop})=>{
   const g=path.join(root,'Group'),file=path.join(g,'Group.md')
   const cat=await catalog(call),folder=cat.folders.find((f:any)=>f.path==='Group'),a=cat.docs.find((d:any)=>d.path==='Group/A.md'),b=cat.docs.find((d:any)=>d.path==='Group/B.md')
   expect(cat.roots[0].folderId).toMatch(/^[a-f0-9]{32}$/)
   expect((await call('GET',base+'?root=root&path=Group')).statusCode).toBe(404)
   expect((await call('POST',base,{root:'root',path:'Group',folderId:'0'.repeat(32)})).statusCode).toBe(409)
   await expect(stat(file)).rejects.toMatchObject({code:'ENOENT'})
   const first=await create(call);expect(first.statusCode,first.body).toBe(200)
   const id=first.json().indexDocId,meta=(await catalog(call)).docs.find((d:any)=>d.docId===id)
   expect(meta).toMatchObject({generatedIndex:true,generatedFolderId:folder.folderId,access:'read'})
   const raw=await readFile(file,'utf8'),mtime=(await stat(file,{bigint:true})).mtimeNs
   expect(raw).toContain('# Group\n\n- [Sub](./Sub/Sub.md)\n- [A.md](./A.md)\n- [B.md](./B.md)')
   for(const match of raw.matchAll(/\]\(\.\/([^)]*)\)/g))expect(await stat(path.join(g,decodeURIComponent(match[1])))).toBeTruthy()
   const second=await create(call);expect(second.json().indexDocId).toBe(id);expect((await stat(file,{bigint:true})).mtimeNs).toBe(mtime)
   expect((await call('GET','/docs/'+id)).json().access).toBe('read')
   const search=(q:string)=>call('POST','/library/search',{q,prefix:'',caseSensitive:false,whole:false,regex:false})
   expect((await search('A.md')).json().hits.some((h:any)=>h.docId===id)).toBe(false)
   expect((await search('A')).json().hits.some((h:any)=>h.docId===a.docId)).toBe(true)
   expect((await call('POST','/docs/'+id+'/lease',{action:'acquire',tabId:'tab'})).statusCode).toBe(409)
   expect((await call('PUT','/docs/'+id+'/drafts/test',{baseRev:'x',baseText:'',text:'overwrite',editSeq:1})).statusCode).toBe(409)
   for(const action of ['rename','move','trash','copy'])
     expect((await call('POST','/library/files',{root:'root',action,source:'Group/Group.md',target:'Group/Other.md',expectedDocId:id})).statusCode).toBe(409)
   const prefs=await call('PUT','/library/settings',{revision:0,order:{'in:root/Group':['f:'+b.docId,'f:'+id,'d:root/Group/Sub','f:'+a.docId]},pinned:null,pinnedAt:0,favorites:[],tabs:[]})
   expect(prefs.statusCode,prefs.body).toBe(200)
   await waitFor(async()=>(await readFile(file,'utf8')).includes('- [B.md](./B.md)\n- [Sub](./Sub/Sub.md)\n- [A.md](./A.md)'))
   expect((await call('GET','/library/settings')).json().value.order['in:root/Group']).not.toContain('f:'+id)
   const op=(action:string,source:string,target?:string)=>call('POST','/library/files',{root:'root',action,source,target})
   const rr=await op('rename','Group/A.md','Group/A 新名.md');expect(rr.statusCode,rr.body).toBe(200)
   await waitFor(async()=>(await readFile(file,'utf8')).includes('- [A 新名.md](./A%20%E6%96%B0%E5%90%8D.md)'))
   await mkdir(path.join(g,'External'));await writeFile(path.join(g,'External.md'),'new ordinary')
   await waitFor(async()=>(await readFile(file,'utf8')).includes('- [External.md](./External.md)'))
   const renamed=await op('rename','Group','Moved');expect(renamed.statusCode,renamed.body).toBe(200)
   const target=path.join(root,'Moved','Moved.md')
   await waitFor(async()=>(await readFile(target,'utf8')).includes('# Moved'))
   expect((await catalog(call)).docs.find((d:any)=>d.docId===id)).toMatchObject({path:'Moved/Moved.md',generatedFolderId:folder.folderId,access:'read'})
   await stop();await nativeMove(path.join(root,'Moved'),g);await start()
   await waitFor(async()=>(await readFile(file,'utf8')).includes('# Group'))
   expect((await catalog(call)).docs.find((d:any)=>d.docId===id).path).toBe('Group/Group.md')
   expect(await readFile(path.join(g,'B.md'),'utf8')).toBe('B\r\n')
   // Physical publication can precede journal confirmation on NTFS. Deleting
   // during that interval is deliberately not an ordinary, safe regeneration.
   await waitFor(async()=>{const r=await call('GET','/docs/'+id);return r.statusCode===200&&!r.json().warning&&r.json().text.includes('# Group')})
   await stop();await start()
   await unlink(file);await waitFor(async()=>!(await catalog(call)).docs.some((d:any)=>d.docId===id))
   await new Promise(r=>setTimeout(r,800));await expect(stat(file)).rejects.toMatchObject({code:'ENOENT'})
   const replacement=await create(call)
   if(replacement.statusCode!==200){
     const db=new DatabaseSync(path.join(cfg.storage.stateDir,'state.sqlite'),{readOnly:true})
     try{throw Error(replacement.body+' '+JSON.stringify({witness:db.prepare('SELECT * FROM document_path_witnesses WHERE docId=?').get(id),pending:db.prepare('SELECT pending FROM operations WHERE doc=? AND pending IS NOT NULL').all(id),alias:db.prepare('SELECT * FROM document_aliases WHERE doc=?').all(id)}))}finally{db.close()}
   }
   expect(replacement.json().indexDocId).not.toBe(id)
   expect(await readFile(file,'utf8')).toContain('# Group')
 })
},90000)

test('watcher cannot publish an ordinary writable file during exclusive generation before binding',async()=>{
 await fixture(async({root,call})=>{
   const file=path.join(root,'Group','Group.md'),actual=filesystem.durableCreate
   let written!:()=>void,release!:()=>void
   const ready=new Promise<void>(r=>{written=r}),blocked=new Promise<void>(r=>{release=r})
   const hook=vi.spyOn(filesystem,'durableCreate').mockImplementation(async(...args)=>{
     await actual(...args)
     if(args[0]===file){written();await blocked}
   })
   const generating=create(call)
   try{
     await Promise.race([ready,generating.then(r=>{throw Error('generation resolved before pause: '+r.body)})])
     expect(await stat(file)).toBeTruthy()
     await new Promise(r=>setTimeout(r,550))
     expect((await catalog(call)).docs.some((d:any)=>d.path==='Group/Group.md')).toBe(false)
     const guessed=filesystem.hash(JSON.stringify(['root',filesystem.identity(await stat(root,{bigint:true})),filesystem.norm(file)])).slice(0,32)
     expect((await call('GET','/docs/'+guessed)).statusCode).toBe(404)
     expect((await call('POST','/docs/'+guessed+'/lease',{action:'acquire',tabId:'attempt'})).statusCode).toBeGreaterThanOrEqual(400)
     expect((await call('PUT','/docs/'+guessed+'/drafts/attempt',{baseRev:'x',baseText:'',text:'must not write',editSeq:1})).statusCode).toBeGreaterThanOrEqual(400)
     expect((await call('PUT','/docs/'+guessed+'/content',{token:'invalid',epoch:1,requestId:randomUUID(),baseRev:'x',branch:'attempt',editSeq:1,text:'must not write'})).statusCode).toBeGreaterThanOrEqual(400)
     release()
     const response=await generating;expect(response.statusCode,response.body).toBe(200)
     expect((await catalog(call)).docs.find((d:any)=>d.docId===response.json().indexDocId)).toMatchObject({generatedIndex:true,access:'read'})
   }finally{release();await generating.catch(()=>{});hook.mockRestore()}
 })
},15000)

test('same-name ordinary/retired notes remain ordinary; explicit generation collision and externally altered generated bytes are protected',async()=>{
 await fixture(async({root,cfg,call,start,stop})=>{
   const g=path.join(root,'Group'),file=path.join(g,'Group.md'),old=Buffer.from('<!-- localmd:page-v1 retired -->\n# USER original')
   await writeFile(file,old);await stop();await start()
   const id=(await catalog(call)).docs.find((d:any)=>d.path==='Group/Group.md').docId;await stop()
   const db=new DatabaseSync(path.join(cfg.storage.stateDir,'state.sqlite'))
   try{db.exec('CREATE TABLE directory_pages(folderId TEXT PRIMARY KEY,docId TEXT UNIQUE NOT NULL,rootId TEXT NOT NULL,token TEXT UNIQUE NOT NULL)');db.prepare('INSERT INTO directory_pages VALUES(?,?,?,?)').run('old-folder',id,'root','old-token')}finally{db.close()}
   await start()
   const collision=await create(call);expect(collision.statusCode,collision.body).toBe(409);expect(await readFile(file)).toEqual(old)
   const ordinary=(await catalog(call)).docs.find((d:any)=>d.docId===id);expect(ordinary.generatedIndex).toBeUndefined();expect(ordinary.access).toBe('edit')
   const sub=await create(call,'Group/Sub');expect(sub.statusCode,sub.body).toBe(200)
   const subfile=path.join(g,'Sub','Sub.md'),newId=sub.json().indexDocId,original=await readFile(subfile,'utf8'),token=/directory-index-v1 ([0-9a-f-]{36}) /.exec(original)![1]
   expect(validGeneratedMarkdown(token,original)).toBe(true)
   // Even a self-consistent replacement marker with its own valid checksum
   // cannot claim the last generated hash from the private binding.
   const changed=generatedMarkdown(token,'owner altered',[]);await writeFile(subfile,changed)
   await writeFile(path.join(g,'Sub','New.md'),'child')
   await waitFor(async()=>!!(await catalog(call)).docs.find((d:any)=>d.docId===newId)?.generatedIndexIssue)
   expect(await readFile(subfile,'utf8')).toBe(changed)
   expect((await call('GET','/docs/'+newId)).json().warning).toContain('外部修改')
   await stop()
   const verify=new DatabaseSync(path.join(cfg.storage.stateDir,'state.sqlite'))
   try{expect(verify.prepare('SELECT docId FROM directory_pages').get()?.docId).toBe(id);expect(verify.prepare('SELECT count(*) AS n FROM directory_pages').get()?.n).toBe(1)}finally{verify.close()}
 })
},45000)

test('visitor cannot see generated private path links, nor read copied marker, while ordinary sibling works',async()=>{
 await fixture(async({tmp,root,cfg,call,stop})=>{
   const created=await create(call);expect(created.statusCode,created.body).toBe(200)
   const id=created.json().indexDocId,raw=await readFile(path.join(root,'Group','Group.md'))
   await stop();await writeFile(path.join(root,'Group','Copy.md'),raw)
   const policy=new LanPolicy(cfg.lan!.sharesFile);await policy.updateFolder('root','.',true);await policy.updateDocument('root','Group/B.md',false);await policy.updateEnabled(true)
   const files=new Storage(cfg);await files.start()
   const web=path.join(tmp,'guest');await mkdir(web);await writeFile(path.join(web,'editor.sha256'),'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');await writeFile(path.join(web,'visitor.html'),'<title>fixture</title>')
   const guest=await createVisitorRoutes({files,policy,web})
   try{
     const docs=files.catalog().docs,copy=docs.find(d=>d.path==='Group/Copy.md')!.docId,a=docs.find(d=>d.path==='Group/A.md')!.docId
     const catalog=await guest.inject('/api/visitor/catalog');expect(catalog.statusCode).toBe(200)
     expect(catalog.json().docs.some((d:any)=>d.id===id||d.path==='Group/B.md')).toBe(false)
     for(const blocked of [id,copy]){
       expect((await guest.inject('/api/visitor/docs/'+blocked)).statusCode).toBe(404)
       expect((await guest.inject('/api/visitor/docs/'+blocked+'/images?path=image.png')).statusCode).toBe(404)
     }
     expect((await guest.inject('/api/visitor/docs/'+a)).statusCode).toBe(200)
   }finally{await guest.close();await files.close()}
 })
},30000)


test('empty and root indexes only on demand; external parent collision preserves both documents and reports mismatch',async()=>{
 await fixture(async({root,call})=>{
   const g=path.join(root,'Group'),empty=path.join(g,'Sub'),emptyFile=path.join(empty,'Sub.md')
   const e=await create(call,'Group/Sub');expect(e.statusCode,e.body).toBe(200)
   expect(await readFile(emptyFile,'utf8')).toMatch(/# Sub\n\n$/)
   const rootResponse=await create(call,'');expect(rootResponse.statusCode,rootResponse.body).toBe(200)
   expect(await readFile(path.join(root,'notes.md'),'utf8')).toContain('- [Group](./Group/Group.md)')
   const response=await create(call);expect(response.statusCode,response.body).toBe(200)
   const id=response.json().indexDocId
   // Confirm the generated index's settled revision before capturing bytes.
   await waitFor(async()=>{const r=await call('GET','/docs/'+id);return r.statusCode===200&&!r.json().warning})
   const other=path.join(g,'Moved.md');await writeFile(other,'ordinary same-name collision')
   await waitFor(async()=>(await readFile(path.join(g,'Group.md'),'utf8')).includes('[Moved.md]'))
   await waitFor(async()=>{const r=await call('GET','/docs/'+id);return r.statusCode===200&&!r.json().warning&&r.json().text.includes('[Moved.md]')})
   const before=await readFile(path.join(g,'Group.md'))
   const denied=await call('POST','/library/files',{root:'root',action:'rename',source:'Group',target:'Moved'})
   expect(denied.statusCode).toBe(409);expect(await readFile(other,'utf8')).toBe('ordinary same-name collision')
   const moved=path.join(root,'Moved');await nativeMove(g,moved)
   await waitFor(async()=>!!(await catalog(call)).docs.find((d:any)=>d.docId===id)?.generatedIndexIssue)
   expect(await readFile(path.join(moved,'Moved.md'),'utf8')).toBe('ordinary same-name collision')
   expect(await readFile(path.join(moved,'Group.md'))).toEqual(before)
   const cat=await catalog(call);expect(cat.docs.find((d:any)=>d.docId===id)?.generatedFolderId).toBe(cat.folders.find((f:any)=>f.path==='Moved').folderId)
   expect(cat.docs.find((d:any)=>d.path==='Moved/Moved.md')?.generatedIndex).toBeUndefined()
 })
},45000)

test.skipIf(process.platform!=='win32').each(['pre-publish','post-publish'])('native parent move interrupts generated index transaction (%s)',async(stage)=>{
 await fixture(async({root,call})=>{
   const created=await create(call);expect(created.statusCode,created.body).toBe(200)
   const id=created.json().indexDocId,old=path.join(root,'Group'),moved=path.join(root,'Moved'),target=path.join(moved,'Moved.md')
   let interrupted=false
   const replace=filesystem.replaceExisting
   const prototype=Storage.prototype as unknown as {complete:(...args:any[])=>Promise<any>}
   const complete=prototype.complete
   const hook=stage==='pre-publish'?vi.spyOn(filesystem,'replaceExisting').mockImplementationOnce(async(...args)=>{
     await nativeMove(old,moved);interrupted=true;await replace(...args)
   }):vi.spyOn(prototype,'complete').mockImplementation(async function(this:Storage,...args:any[]){
     if(!interrupted&&args[1].doc===id){await nativeMove(old,moved);interrupted=true}
     return complete.apply(this,args)
   })
   try{
     await writeFile(path.join(old,'New.md'),'native child')
     await waitFor(async()=>interrupted&&((await readFile(target,'utf8')).includes('# Moved'))&&((await readFile(target,'utf8')).includes('[New.md]')))
     const cat=await catalog(call);expect(cat.docs.find((d:any)=>d.docId===id)).toMatchObject({path:'Moved/Moved.md',generatedIndex:true,access:'read'})
     expect(await readFile(path.join(moved,'New.md'),'utf8')).toBe('native child')
     await waitFor(async()=>{const r=await call('GET','/docs/'+id);return r.statusCode===200&&!r.json().warning})
     expect((await readdir(moved)).some(n=>/^\.localmd-.*\.(bak|tmp)$/.test(n))).toBe(false)
   }finally{hook.mockRestore()}
 })
},45000)

test.skipIf(process.platform!=='win32')('native link publication followed by temporary unlink denial cleans only proved duplicate then retries',async()=>{
 await fixture(async({root,call})=>{
   const created=await create(call),id=created.json().indexDocId
   expect(created.statusCode,created.body).toBe(200)
   const old=path.join(root,'Group'),moved=path.join(root,'Moved'),from=path.join(moved,'Group.md'),to=path.join(moved,'Moved.md')
   const actual=vi.mocked(fs.unlink).getMockImplementation()!;let injected=false
   const hook=vi.mocked(fs.unlink).mockImplementation(async file=>{
     if(!injected&&String(file)===from){
       const a=await stat(from,{bigint:true}),b=await stat(to,{bigint:true})
       expect(a.ino).toBe(b.ino);expect(a.nlink).toBe(2n)
       injected=true;throw Object.assign(new Error('fixture temporary sharing violation'),{code:'EPERM'})
     }
     return actual(file)
   })
   try{
     await nativeMove(old,moved)
     await waitFor(async()=>injected&&(await readFile(to,'utf8')).includes('# Moved'))
     expect((await catalog(call)).docs.find((d:any)=>d.docId===id)?.path).toBe('Moved/Moved.md')
     await expect(stat(from)).rejects.toMatchObject({code:'ENOENT'})
   }finally{hook.mockImplementation(actual)}
 })
},45000)


test('recursive generation stops valid existing branches; update completes only managed subtrees, bottom-up, with real child links and partial failures',async()=>{
 await fixture(async({tmp,root,cfg,call,start,stop})=>{
   const group=path.join(root,'Group'),sub=path.join(group,'Sub'),outside=path.join(tmp,'outside')
   const prior=await create(call,'Group/Sub');expect(prior.statusCode,prior.body).toBe(200)
   const childId=prior.json().indexDocId,childIndex=path.join(sub,'Sub.md')
   await mkdir(path.join(sub,'NewDeep','Leaf'),{recursive:true})
   await mkdir(path.join(group,'Tree','Mid'),{recursive:true});await mkdir(path.join(group,'Empty'))
   await mkdir(path.join(group,'Same','Untouched'),{recursive:true})
   await writeFile(path.join(group,'Same','Same.md'),'ordinary original')
   await mkdir(path.join(group,'Legacy','Untouched'),{recursive:true})
   const retired='<!-- localmd:page-v1 old -->\nlegacy prose';await writeFile(path.join(group,'Legacy','Legacy.md'),retired)
   await mkdir(outside);await symlink(outside,path.join(group,'Outside link'),process.platform==='win32'?'junction':'dir')
   const excluded=cfg.scan.excludeDirs[0]
   if(excluded){await mkdir(path.join(group,excluded));await writeFile(path.join(group,excluded,'secret.md'),'ignored')}
   await mkdir(path.join(root,'Independent','Leaf'),{recursive:true})
   const ordinary=await readFile(path.join(group,'A.md')),ordinaryTime=(await stat(path.join(group,'A.md'),{bigint:true})).mtimeNs
   const order:string[]=[]
   const actual=filesystem.durableCreate
   const hook=vi.spyOn(filesystem,'durableCreate').mockImplementation(async(...args)=>{
     await actual(...args)
     if(args[0].startsWith(root)&&Buffer.from(args[1]).toString('utf8').startsWith('<!-- localmd:directory-index-v1 '))order.push(path.relative(root,args[0]).split(path.sep).join('/'))
   })
   try{
     const first=await create(call)
     expect(first.statusCode,first.body).toBe(200)
     const v=first.json();expect(v).toMatchObject({createdCount:4,skippedCount:1,failedCount:2,conflictCount:2,complete:false,generated:true})
     expect(v.failures.map((f:any)=>f.path).sort()).toEqual(['Group/Legacy','Group/Same'])
     expect(order.at(-1)).toBe('Group/Group.md');expect(order.indexOf('Group/Tree/Mid/Mid.md')).toBeLessThan(order.indexOf('Group/Tree/Tree.md'))
     expect(await readFile(path.join(group,'Group.md'),'utf8')).toContain('[Sub](./Sub/Sub.md)')
     expect(await readFile(path.join(group,'Group.md'),'utf8')).toContain('[Tree](./Tree/Tree.md)')
     expect(await readFile(path.join(group,'Group.md'),'utf8')).toContain('[Empty](./Empty/Empty.md)')
     expect(await readFile(path.join(group,'Group.md'),'utf8')).toContain('[Same](./Same/)')
     expect(await readFile(path.join(group,'Group.md'),'utf8')).not.toContain('./Same/Same.md')
     expect(await readFile(path.join(group,'Legacy','Legacy.md'),'utf8')).toBe(retired)
     for(const missing of [path.join(sub,'NewDeep','NewDeep.md'),path.join(group,'Same','Untouched','Untouched.md'),path.join(root,'notes.md'),path.join(root,'Independent','Independent.md'),path.join(outside,'Outside link.md')])
       await expect(stat(missing)).rejects.toMatchObject({code:'ENOENT'})
     if(excluded)await expect(stat(path.join(group,excluded,excluded+'.md'))).rejects.toMatchObject({code:'ENOENT'})
     await waitFor(async()=>(await readFile(childIndex,'utf8')).includes('[NewDeep](./NewDeep/)'))
     expect((await catalog(call)).docs.find((d:any)=>d.docId===childId)?.generatedIndex).toBe(true)
     // An already-manual valid descendant is not recreated by the parent
     // operation. Explicit update, however, visits the managed branch.
     await mkdir(path.join(group,'Extra','Leaf'),{recursive:true})
     order.length=0
     const update=await call('POST','/library/directory-indexes/update')
     expect(update.statusCode,update.body).toBe(200)
     const result=update.json();expect(result).toMatchObject({createdCount:4,failedCount:2,conflictCount:2,complete:false})
     expect(result.updatedCount).toBeGreaterThanOrEqual(2)
     expect(order.indexOf('Group/Sub/NewDeep/Leaf/Leaf.md')).toBeLessThan(order.indexOf('Group/Sub/NewDeep/NewDeep.md'))
     expect(order.indexOf('Group/Extra/Leaf/Leaf.md')).toBeLessThan(order.indexOf('Group/Extra/Extra.md'))
     expect(await readFile(childIndex,'utf8')).toContain('[NewDeep](./NewDeep/NewDeep.md)')
     expect(await readFile(path.join(group,'Group.md'),'utf8')).toContain('[Extra](./Extra/Extra.md)')
     await expect(stat(path.join(root,'Independent','Independent.md'))).rejects.toMatchObject({code:'ENOENT'})
     await expect(stat(path.join(root,'notes.md'))).rejects.toMatchObject({code:'ENOENT'})
     const treeFile=path.join(group,'Tree','Tree.md'),altered=(await readFile(treeFile,'utf8'))+'\nUSER added content'
     await writeFile(treeFile,altered)
     await waitFor(async()=>(await readFile(path.join(group,'Group.md'),'utf8')).includes('[Tree](./Tree/)'))
     const partial=await call('POST','/library/directory-indexes/update')
     expect(partial.statusCode,partial.body).toBe(200);expect(partial.json()).toMatchObject({createdCount:0,conflictCount:3,failedCount:3,complete:false})
     expect(await readFile(treeFile,'utf8')).toBe(altered)
     expect(await readFile(path.join(group,'Same','Same.md'),'utf8')).toBe('ordinary original')
     expect(await readFile(path.join(group,'A.md'))).toEqual(ordinary);expect((await stat(path.join(group,'A.md'),{bigint:true})).mtimeNs).toBe(ordinaryTime)
     // A closed-service move and rename: existing generated identities follow
     // the actual physical folders. A new folder remains a directory link
     // until another explicit update.
     const ids=(await catalog(call)).docs
     const extraId=ids.find((d:any)=>d.path==='Group/Extra/Extra.md').docId,deepId=ids.find((d:any)=>d.path==='Group/Sub/NewDeep/NewDeep.md').docId
     await stop()
     await nativeMove(path.join(group,'Extra'),path.join(group,'Renamed Extra'))
     await nativeMove(path.join(sub,'NewDeep'),path.join(group,'Empty','NewDeep'))
     await mkdir(path.join(group,'Fresh'));await nativeMove(path.join(group,'A.md'),path.join(group,'A renamed.md'))
     await start()
     await waitFor(async()=>(await readFile(path.join(group,'Group.md'),'utf8')).includes('[Renamed Extra](./Renamed%20Extra/Renamed%20Extra.md)'))
     await waitFor(async()=>(await readFile(path.join(group,'Empty','Empty.md'),'utf8')).includes('[NewDeep](./NewDeep/NewDeep.md)'))
     await waitFor(async()=>(await readFile(childIndex,'utf8')).includes('NewDeep')===false)
     const latest=(await catalog(call)).docs
     expect(latest.find((d:any)=>d.docId===extraId)?.path).toBe('Group/Renamed Extra/Renamed Extra.md')
     expect(latest.find((d:any)=>d.docId===deepId)?.path).toBe('Group/Empty/NewDeep/NewDeep.md')
     expect(await readFile(path.join(group,'Group.md'),'utf8')).toContain('[Fresh](./Fresh/)')
     await expect(stat(path.join(group,'Fresh','Fresh.md'))).rejects.toMatchObject({code:'ENOENT'})
     expect(await readFile(path.join(group,'A renamed.md'))).toEqual(ordinary)
     const final=await call('POST','/library/directory-indexes/update');expect(final.statusCode,final.body).toBe(200)
     expect(final.json()).toMatchObject({createdCount:1,failedCount:3})
     expect(await readFile(path.join(group,'Group.md'),'utf8')).toContain('[Fresh](./Fresh/Fresh.md)')
   }finally{hook.mockRestore()}
 })
},120000)

test('no managed index tree: explicit update is a no-op and overlapping explicit requests cannot race',async()=>{
 await fixture(async({root,call})=>{
   const untouched=await call('POST','/library/directory-indexes/update')
   expect(untouched.statusCode,untouched.body).toBe(200)
   expect(untouched.json()).toMatchObject({createdCount:0,updatedCount:0,skippedCount:0,failedCount:0,complete:true})
   await expect(stat(path.join(root,'notes.md'))).rejects.toMatchObject({code:'ENOENT'})
   const actual=filesystem.durableCreate,file=path.join(root,'Group','Sub','Sub.md')
   let reached!:()=>void,release!:()=>void
   const ready=new Promise<void>(r=>{reached=r}),gate=new Promise<void>(r=>{release=r})
   const hook=vi.spyOn(filesystem,'durableCreate').mockImplementation(async(...args)=>{await actual(...args);if(args[0]===file){reached();await gate}})
   const first=create(call)
   try{
     await Promise.race([ready,first.then(r=>{throw Error('recursive request completed too early '+r.body)})])
     expect((await call('POST','/library/directory-indexes/update')).statusCode).toBe(429)
     const other=await create(call);expect(other.statusCode,other.body).toBe(429)
     // The first descendant exists on disk but is still private/unpublished.
     expect((await catalog(call)).docs.some((d:any)=>d.path==='Group/Sub/Sub.md')).toBe(false)
     await expect(stat(path.join(root,'Group','Group.md'))).rejects.toMatchObject({code:'ENOENT'})
     release()
     const result=await first;expect(result.statusCode,result.body).toBe(200);expect(result.json()).toMatchObject({createdCount:2,complete:true})
     expect(await readFile(path.join(root,'Group','Group.md'),'utf8')).toContain('[Sub](./Sub/Sub.md)')
   }finally{release();await first.catch(()=>{});hook.mockRestore()}
 })
},25000)


test('folder rename waits only for a proven generated-index sync, never an ordinary active editor lease',async()=>{
 await fixture(async({root,call})=>{
   const created=await create(call);expect(created.statusCode,created.body).toBe(200)
   const id=created.json().indexDocId,cat=await catalog(call),ordinary=cat.docs.find((d:any)=>d.path==='Group/A.md').docId
   const ordinaryBytes=await readFile(path.join(root,'Group','A.md'))
   const lease=await call('POST','/docs/'+ordinary+'/lease',{action:'acquire',tabId:'real-editor'})
   expect(lease.statusCode,lease.body).toBe(200)
   const actual=Storage.prototype.readGeneratedIndex
   let reached!:()=>void,release!:()=>void,blocked=false
   const ready=new Promise<void>(r=>{reached=r}),gate=new Promise<void>(r=>{release=r})
   const hook=vi.spyOn(Storage.prototype,'readGeneratedIndex').mockImplementation(async function(this:Storage,docId:string){
     const result=await actual.call(this,docId)
     if(docId===id&&!blocked){blocked=true;reached();await gate}
     return result
   })
   const renameFolder=()=>call('POST','/library/files',{root:'root',action:'rename',source:'Group',target:'Moved'})
   // Observe the actual first internal rejection after the ordinary lease
   // is released. A sleeping test client cannot prove that rename entered
   // the generated-sync wait, and spending 80ms of its 1s safety budget
   // introduces an artificial deadline race.
   const storage=Storage.prototype as unknown as {libraryTask:(action:any)=>Promise<any>},libraryTask=storage.libraryTask
   let pending:Promise<Receipt>|undefined,waiting!:()=>void,waitingAt=0,requestedAt=0
   const waitingForIndex=new Promise<void>(r=>{waiting=r})
   const queueHook=vi.spyOn(storage,'libraryTask').mockImplementation(function(this:Storage,action){
     const task=libraryTask.call(this,action)
     void task.catch(e=>{if(requestedAt&&e.code==='INDEX_SYNC_BUSY'&&!waitingAt){waitingAt=performance.now();waiting()}})
     return task
   })
   try{
     await writeFile(path.join(root,'Group','New.md'),'manual ordinary child')
     await ready
     // The true editor conflict must return without waiting even though an
     // internal derived-index reservation is concurrently blocked.
     const denied=await Promise.race([renameFolder(),new Promise<never>((_,reject)=>setTimeout(()=>reject(Error('real lease was waited on')),700))])
     expect(denied.statusCode,denied.body).toBe(409)
     expect(denied.json().code,denied.body).toBe('BUSY')
     expect((await call('POST','/docs/'+ordinary+'/lease',{action:'release',tabId:'real-editor',token:lease.json().token})).statusCode).toBe(200)
     let returned=false
     requestedAt=performance.now()
     pending=renameFolder();void pending.then(()=>{returned=true})
     await Promise.race([waitingForIndex,pending.then(r=>{throw Error('rename completed before proven index wait '+r.body)})])
     expect(returned).toBe(false)
     const releasedAt=performance.now()
     release()
     const moved=await pending
     const timing={waitMs:waitingAt-requestedAt,releaseAfterWaitMs:releasedAt-waitingAt,afterReleaseMs:performance.now()-releasedAt}
     console.log('proven index sync wait',JSON.stringify({...timing,status:moved.statusCode}))
     expect(moved.statusCode,moved.body+' '+JSON.stringify(timing)).toBe(200)
     await waitFor(async()=>(await readFile(path.join(root,'Moved','Moved.md'),'utf8')).includes('[New.md]'))
     expect(await readFile(path.join(root,'Moved','A.md'))).toEqual(ordinaryBytes)
     await waitFor(async()=>{const doc=(await catalog(call)).docs.find((d:any)=>d.docId===id);return doc?.path==='Moved/Moved.md'})
     const current=await call('GET','/docs/'+id);expect(current.statusCode,current.body).toBe(200)
   }finally{release();await pending?.catch(()=>{});hook.mockRestore();queueHook.mockRestore()}
 })
},30000)


test('folder replacement during generated-sync wait is rejected using the original physical directory identity',async()=>{
 await fixture(async({root,call})=>{
   const created=await create(call);expect(created.statusCode,created.body).toBe(200)
   const id=created.json().indexDocId,original=path.join(root,'Group'),elsewhere=path.join(root,'Elsewhere')
   const before=await readFile(path.join(original,'B.md'))
   const actual=Storage.prototype.readGeneratedIndex
   let reached!:()=>void,release!:()=>void,blocked=false
   const ready=new Promise<void>(r=>{reached=r}),gate=new Promise<void>(r=>{release=r})
   const hook=vi.spyOn(Storage.prototype,'readGeneratedIndex').mockImplementation(async function(this:Storage,docId:string){
     const result=await actual.call(this,docId)
     if(docId===id&&!blocked){blocked=true;reached();await gate}
     return result
   })
   const storage=Storage.prototype as unknown as {libraryTask:(action:any)=>Promise<any>},libraryTask=storage.libraryTask
   let waiting!:()=>void
   const waitingForIndex=new Promise<void>(r=>{waiting=r})
   const queueHook=vi.spyOn(storage,'libraryTask').mockImplementation(function(this:Storage,action){
     const task=libraryTask.call(this,action)
     void task.catch(e=>{if(e.code==='INDEX_SYNC_BUSY')waiting()})
     return task
   })
   let pending:Promise<Receipt>|undefined
   try{
     await writeFile(path.join(original,'New.md'),'new child');await ready
     pending=call('POST','/library/files',{root:'root',action:'rename',source:'Group',target:'Wrong'})
     await Promise.race([waitingForIndex,pending.then(r=>{throw Error('rename completed before sync wait '+r.body)})])
     await nativeMove(original,elsewhere);await mkdir(original)
     await writeFile(path.join(original,'survivor.md'),'different folder must not move')
     release()
     const denied=await pending;expect(denied.statusCode,denied.body).toBe(409);expect(denied.json().code).toBe('SOURCE_CHANGED')
     await expect(stat(path.join(root,'Wrong'))).rejects.toMatchObject({code:'ENOENT'})
     expect(await readFile(path.join(original,'survivor.md'),'utf8')).toBe('different folder must not move')
     expect(await readFile(path.join(elsewhere,'B.md'))).toEqual(before)
     await waitFor(async()=>(await readFile(path.join(elsewhere,'Elsewhere.md'),'utf8')).includes('[New.md]'))
   }finally{release();await pending?.catch(()=>{});hook.mockRestore();queueHook.mockRestore()}
 })
},30000)


test('native batch rename/add/delete waits for a complete immediate directory snapshot and writes only one durable index revision',async()=>{
 await fixture(async({root,cfg,call,start,stop})=>{
   await stop();cfg.scan.settleMs=1000;await start()
   const response=await create(call);expect(response.statusCode,response.body).toBe(200)
   const id=response.json().indexDocId,group=path.join(root,'Group'),file=path.join(group,'Group.md')
   await new Promise(r=>setTimeout(r,1500))
   const original=await readFile(file,'utf8'),a=await stat(path.join(group,'A.md'),{bigint:true}),raw=await readFile(path.join(group,'A.md'))
   const operations=()=>{const db=new DatabaseSync(path.join(cfg.storage.stateDir,'state.sqlite'),{readOnly:true})
     try{return db.prepare('SELECT COUNT(*) AS n FROM operations WHERE doc=? AND pending IS NULL').get(id)!.n as number}finally{db.close()}}
   const before=operations(),samples:string[]=[]
   await nativeMove(path.join(group,'A.md'),path.join(group,'A renamed.md'))
   await writeFile(path.join(group,'New.md'),'native new')
   await unlink(path.join(group,'B.md'))
   await waitFor(async()=>{
     const text=await readFile(file,'utf8');samples.push(text)
     const r=await call('GET','/docs/'+id)
     return r.statusCode===200&&!r.json().warning&&r.json().text===text&&
       text.includes('- [A renamed.md](./A%20renamed.md)')&&text.includes('- [New.md](./New.md)')&&!text.includes('[B.md]')
   })
   const final=await readFile(file,'utf8')
   await new Promise(r=>setTimeout(r,1500))
   expect(await readFile(file,'utf8')).toBe(final)
   expect(operations()-before).toBe(1)
   expect(samples.every(s=>s===original||s===final)).toBe(true)
   expect(await readFile(path.join(group,'A renamed.md'))).toEqual(raw)
   expect((await stat(path.join(group,'A renamed.md'),{bigint:true})).mtimeNs).toBe(a.mtimeNs)
 })
},20000)

test('a pending child member scan does not downgrade the still-valid parent link or rewrite its index',async()=>{
 await fixture(async({root,cfg,call,start,stop})=>{
   await stop()
   const group=path.join(root,'Group'),sub=path.join(group,'Sub')
   await writeFile(path.join(sub,'A.md'),'keep original\r\n')
   await writeFile(path.join(sub,'B.md'),'remove fixture\r\n')
   cfg.scan.settleMs=1000;await start()
   const response=await create(call);expect(response.statusCode,response.body).toBe(200)
   const cat=await catalog(call),parentId=response.json().indexDocId,childId=cat.docs.find((d:any)=>d.path==='Group/Sub/Sub.md').docId
   const parentFile=path.join(group,'Group.md'),childFile=path.join(sub,'Sub.md')
   await new Promise(r=>setTimeout(r,1500))
   const parentRaw=await readFile(parentFile),parentMtime=(await stat(parentFile,{bigint:true})).mtimeNs,original=await readFile(childFile,'utf8')
   expect(parentRaw.toString()).toContain('- [Sub](./Sub/Sub.md)')
   const ops=(id:string)=>{const db=new DatabaseSync(path.join(cfg.storage.stateDir,'state.sqlite'),{readOnly:true})
     try{return db.prepare('SELECT COUNT(*) AS n FROM operations WHERE doc=? AND pending IS NULL').get(id)!.n as number}finally{db.close()}}
   const parentCount=ops(parentId),childCount=ops(childId),samples:string[]=[]
   await nativeMove(path.join(sub,'A.md'),path.join(sub,'A renamed.md'))
   await writeFile(path.join(sub,'New.md'),'native new')
   await unlink(path.join(sub,'B.md'))
   await waitFor(async()=>{
     samples.push(await readFile(childFile,'utf8'))
     expect(await readFile(parentFile)).toEqual(parentRaw)
     const r=await call('GET','/docs/'+childId)
     return r.statusCode===200&&!r.json().warning&&r.json().text.includes('- [A renamed.md](./A%20renamed.md)')&&
       r.json().text.includes('- [New.md](./New.md)')&&!r.json().text.includes('[B.md]')&&r.json().text===samples.at(-1)
   })
   const final=await readFile(childFile,'utf8')
   await new Promise(r=>setTimeout(r,1500))
   expect(await readFile(parentFile)).toEqual(parentRaw)
   expect((await stat(parentFile,{bigint:true})).mtimeNs).toBe(parentMtime)
   expect(ops(parentId)-parentCount).toBe(0)
   expect(ops(childId)-childCount).toBe(1)
   expect(samples.every(s=>s===original||s===final)).toBe(true)
 })
},20000)

test('directory moved during member verification cannot publish an index into a same-name empty replacement',async()=>{
 await fixture(async({root,call})=>{
   const group=path.join(root,'Group'),empty=path.join(group,'Sub'),moved=path.join(group,'Moved')
   const before=await stat(empty,{bigint:true}),actual=Catalog.prototype.directoryMembersMatch
   let entered!:()=>void,release!:()=>void
   const ready=new Promise<void>(r=>{entered=r}),gate=new Promise<void>(r=>{release=r})
   let paused=false
   const hook=vi.spyOn(Catalog.prototype,'directoryMembersMatch').mockImplementation(async function(this:Catalog,...args){
     const result=await actual.apply(this,args)
     if(!paused&&args[1]==='Group/Sub'&&!args[3]){paused=true;expect(result).toBe(true);entered();await gate}
     return result
   })
   const response=create(call,'Group/Sub')
   try{
     await Promise.race([ready,response.then(r=>{throw Error('generation completed before gate '+r.body)})])
     await nativeMove(empty,moved);await mkdir(empty)
     const replacement=await stat(empty,{bigint:true})
     expect([replacement.ino,replacement.birthtimeNs]).not.toEqual([before.ino,before.birthtimeNs])
     release()
     const result=await response;expect(result.statusCode,result.body).toBe(200)
     expect(result.json()).toMatchObject({createdCount:0,failedCount:1,generated:false,failures:[{code:'DIRECTORY_CHANGED'}]})
     // Neither the replacement nor the moved original should acquire a
     // physical document from the rejected operation.
     expect(await readdir(empty)).toEqual([])
     expect(await readdir(moved)).toEqual([])
     await waitFor(async()=>(await catalog(call)).folders.some((f:any)=>f.path==='Group/Moved'))
     expect((await catalog(call)).docs.some((d:any)=>d.generatedIndex)).toBe(false)
   }finally{release();await response.catch(()=>{});hook.mockRestore()}
 })
},15000)

test('a child index physically replaced during member verification cannot be linked by a newly published parent index',async()=>{
 await fixture(async({root,call})=>{
   const response=await create(call);expect(response.statusCode,response.body).toBe(200)
   const g=path.join(root,'Group'),parent=path.join(g,'Group.md'),child=path.join(g,'Sub','Sub.md'),id=response.json().indexDocId
   expect(await readFile(parent,'utf8')).toContain('- [Sub](./Sub/Sub.md)')
   await new Promise(r=>setTimeout(r,750))
   const actual=Catalog.prototype.directoryMembersMatch,replace=filesystem.replaceExisting
   let entered!:()=>void,release!:()=>void
   const ready=new Promise<void>(r=>{entered=r}),gate=new Promise<void>(r=>{release=r})
   let paused=false
   const writes:string[]=[]
   const hook=vi.spyOn(Catalog.prototype,'directoryMembersMatch').mockImplementation(async function(this:Catalog,...args){
     const result=await actual.apply(this,args)
     if(!paused&&args[1]==='Group'&&args[3]===id&&result){paused=true;entered();await gate}
     return result
   })
   const writeHook=vi.spyOn(filesystem,'replaceExisting').mockImplementation(async(...args)=>{
     if(args[0]===parent)writes.push(await readFile(args[1],'utf8'))
     return replace(...args)
   })
   const replacement=Buffer.from('# ordinary external replacement\r\n')
   try{
     await writeFile(path.join(g,'New.md'),'new ordinary')
     await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('parent write gate not reached')),8000))])
     await unlink(child);await writeFile(child,replacement)
     release()
     await waitFor(async()=>{
       const raw=await readFile(parent,'utf8'),r=await call('GET','/docs/'+id)
       return r.statusCode===200&&!r.json().warning&&r.json().text===raw&&raw.includes('- [New.md](./New.md)')&&raw.includes('- [Sub](./Sub/)')
     })
     expect(writes.length).toBeGreaterThan(0)
     expect(writes.every(raw=>!raw.includes('./Sub/Sub.md'))).toBe(true)
     expect(await readFile(child)).toEqual(replacement)
   }finally{release();hook.mockRestore();writeHook.mockRestore()}
 })
},20000)
