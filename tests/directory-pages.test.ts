import { test,expect,vi } from 'vitest'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp,mkdir,readFile,writeFile,rename,rm,stat,lstat,symlink } from 'node:fs/promises'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'
import { randomUUID } from 'node:crypto'
import { allowedNote,directoryMarkdown,parseDirectoryMarkdown,retargetNotes,type DirectoryChild } from '../src/storage/directory-markdown'
import { Storage } from '../src/storage'
import * as filesystem from '../src/storage/files'
import { createVisitorRoutes } from '../src/lan-server'
import { LanPolicy } from '../src/lan-policy'

test('portable Markdown: visible safe links, exact prose, lost anchor preservation and malformed-section rejection',()=>{
  const a:DirectoryChild={id:'f:'+'a'.repeat(32),kind:'doc',name:'A # [1](hello).md',path:'A # [1](hello).md'}
  const b:DirectoryChild={id:'d:'+'b'.repeat(32),kind:'folder',name:'中文目录',path:'中文目录'}
  const token=randomUUID()
  for(const content of ['', 'a','\n','\n\na\n\n','**粗体**\n\n```js\nconst x = 1\n```','[link](https://example.com)\n\n- one']){
    const notes=[{after:null,text:content},{after:a.id,text:content},{after:b.id,text:content}]
    const rendered=directoryMarkdown(token,'Test [dir]',[a,b],notes)
    expect(rendered).toContain('./A%20%23%20%5B1%5D%28hello%29.md')
    expect(parseDirectoryMarkdown(token,rendered)).toEqual(notes)
    expect(parseDirectoryMarkdown(token,rendered.replace('- [','- [changed'))).toBeUndefined()
    expect(parseDirectoryMarkdown(randomUUID(),rendered)).toBeUndefined()
  }
  expect(allowedNote('bad <!-- localmd:x -->')).toBe(false)
  expect(retargetNotes([{after:null,text:'front'},{after:a.id,text:'keep after deleted A'},{after:b.id,text:'tail'}],[b])).toEqual([{after:null,text:'front\n\nkeep after deleted A'},{after:b.id,text:'tail'}])
})
type App=Awaited<ReturnType<typeof createServer>>
async function fixture(fn:(args:{tmp:string;root:string;cfg:ReturnType<typeof loadConfig>;call:ReturnType<typeof api>;restart:()=>Promise<void>;stop:()=>Promise<void>})=>Promise<void>){
  const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-folder-page-')), root=path.join(tmp,'notes')
  await mkdir(path.join(root,'Group','Sub'),{recursive:true})
  await writeFile(path.join(root,'Group','A.md'),'A\r\n');await writeFile(path.join(root,'Group','B.md'),'B\r\n')
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'root',path:root,access:'edit'}];cfg.storage.stateDir=path.join(tmp,'state');cfg.storage.imageDir=path.join(tmp,'images');cfg.lan!.sharesFile=path.join(tmp,'shares.yaml');cfg.scan.settleMs=45
  let app:App|undefined, h:Record<string,string>={}
  function api(){return (url:string,method:'GET'|'PUT'|'POST'|'DELETE'='GET',payload?:object)=>app!.app.inject({url:'/api'+url,method,payload,headers:h})}
  const call=api()
  const restart=async()=>{await app?.close();app=await createServer(cfg);h={host:new URL(app.origin).host,origin:app.origin};const s=await call('/session','POST',{ticket:app.ticket().split('#')[1]});h.cookie=String(s.headers['set-cookie']).split(';')[0];h['x-csrf-token']=s.json().csrf}
  try{await restart();await fn({tmp,root,cfg,call,restart,stop:async()=>{await app?.close();app=undefined}})}finally{await app?.close();if(path.dirname(path.resolve(tmp))!==path.resolve(tmpdir())||!path.basename(tmp).startsWith('LocalMD-folder-page-'))throw Error('Unexpected temporary test path');await rm(tmp,{recursive:true,force:true})}
}
const endpoint='/library/directory-page'
const waitFor=async(check:()=>Promise<boolean>)=>{for(let i=0;i<100;i++){if(await check().catch(()=>false))return;await new Promise(r=>setTimeout(r,80))}throw Error('Timed out awaiting observable filesystem state')}

// An Explorer operation may compete with a transient watcher/backup handle on
// NTFS. Retry the native move only with evidence that it has not changed
// either name; persistent occupancy must still fail this integration test.
// Never apply this helper to the application's file-operation API.
async function nativeMove(from:string,to:string){
  const expected=await lstat(from,{bigint:true}), delays=[40,80,160,320,400], start=Date.now(), errors:string[]=[]
  for(let attempt=0;;attempt++){
    try{
      await rename(from,to)
      const actual=await lstat(to,{bigint:true})
      expect([actual.dev,actual.ino,actual.birthtimeNs]).toEqual([expected.dev,expected.ino,expected.birthtimeNs])
      if(errors.length)console.info('native directory fixture move recovered', {attempts:attempt+1,errors,elapsedMs:Date.now()-start})
      return
    }catch(error){
      const code=(error as NodeJS.ErrnoException).code
      if(process.platform!=='win32'||!['EPERM','EBUSY'].includes(code??'')||attempt===delays.length)throw error
      const source=await lstat(from,{bigint:true})
      expect([source.dev,source.ino,source.birthtimeNs]).toEqual([expected.dev,expected.ino,expected.birthtimeNs])
      await expect(lstat(to)).rejects.toMatchObject({code:'ENOENT'})
      errors.push(code!)
      await new Promise(r=>setTimeout(r,delays[attempt]))
    }
  }
}

test('external NTFS child/path rename, replacement, empty folder change, colliding index basename and root privacy',async()=>{
 await fixture(async({root,call,restart,tmp,cfg,stop})=>{
   const get=async(p:string)=>{const r=await call(endpoint+'?root=root&path='+encodeURIComponent(p));expect(r.statusCode,r.body).toBe(200);return r.json()}
   const put=async(v:any,notes:any[])=>{const r=await call(endpoint,'PUT',{root:'root',path:v.path,revision:v.revision,notes});expect(r.statusCode,r.body).toBe(200);return r.json()}
   let g=await get('Group');const orig=g.children.find((c:DirectoryChild)=>c.name==='A.md')
   g=await put(g,[{after:orig.id,text:'identity note'}])
   const idx=path.join(root,'Group','Group.md')
   await rename(path.join(root,'Group','A.md'),path.join(root,'Group','External.md'))
   await waitFor(async()=>(await readFile(idx,'utf8')).includes('- [External.md]'))
   g=await get('Group');expect(g.children.find((c:DirectoryChild)=>c.name==='External.md').id).toBe(orig.id)
   await writeFile(path.join(root,'Group','A.md'),'new occupant')
   await waitFor(async()=>(await readFile(idx,'utf8')).includes('- [A.md]'))
   g=await get('Group')
   expect(g.children.find((c:DirectoryChild)=>c.name==='A.md').id).not.toBe(orig.id)
   expect(g.notes).toEqual([{after:orig.id,text:'identity note'}])
   // A simultaneous native rename AND replacement at its old path is explicitly
   // ambiguous under the registry's existing privacy policy. Prose survives;
   // do not assume an original identity or transfer the note to the replacement.
   await rename(path.join(root,'Group','External.md'),path.join(root,'Group','Again.md'))
   await writeFile(path.join(root,'Group','External.md'),'another new occupant')
   await waitFor(async()=>(await readFile(idx,'utf8')).includes('- [Again.md]'))
   g=await get('Group')
   const replacement=g.children.find((c:DirectoryChild)=>c.name==='External.md')
   expect(g.notes.find((n:any)=>n.text.includes('identity note')).after).not.toBe(replacement.id)
   await mkdir(path.join(root,'Group','Empty'));await waitFor(async()=>(await readFile(idx,'utf8')).includes('- [Empty]'))
   await nativeMove(path.join(root,'Group'),path.join(root,'Project'))
   const renamed=path.join(root,'Project','Project.md')
   await waitFor(async()=>(await readFile(renamed,'utf8')).includes('# Project')).catch(async e=>{
      throw Error(e.message+' / '+JSON.stringify({folder:await get('Project'),expected:g.indexDocId,catalog:(await call('/catalog')).json().docs.map((x:any)=>[x.path,x.docId,x.directoryPage])}))
   })
   const p=await get('Project');expect(p.indexDocId).toBe(g.indexDocId);expect(p.folderId).toBe(g.folderId)
   await mkdir(path.join(root,'Group'));await writeFile(path.join(root,'Group','Group.md'),'ordinary unrelated file')
   await waitFor(async()=>(await get('Group')).children.some((c:DirectoryChild)=>c.name==='Group.md'))
   g=await get('Group');expect(g.folderId).not.toBe(p.folderId);expect(g.indexDocId).toBeUndefined();expect(g.notes).toEqual([]);expect(g.writable).toBe(false)
   await writeFile(path.join(root,'Project','Conflicting.md'),'normal collateral')
   await restart()
   const blocked=await call('/library/files','POST',{action:'rename',root:'root',source:'Project',target:'Conflicting'})
   expect(blocked.statusCode).toBe(409);expect(await readFile(renamed,'utf8')).toContain('identity note')
   await nativeMove(path.join(root,'Project'),path.join(root,'Conflicting'))
   await waitFor(async()=>(await get('Conflicting')).notice?.includes('占用'))
   expect(await readFile(path.join(root,'Conflicting','Conflicting.md'),'utf8')).toBe('normal collateral')
   expect(await readFile(path.join(root,'Conflicting','Project.md'),'utf8')).toContain('identity note')
   const owner=await put(await get(''),[{after:null,text:'private root overview'}]);expect(owner.title).toBe('notes')
   expect(await readFile(path.join(root,'notes.md'),'utf8')).toContain('private root overview')
   await stop()
   const policy=new LanPolicy(cfg.lan!.sharesFile);await policy.updateFolder('root','.',true);await policy.updateEnabled(true)
   const store=new Storage(cfg);await store.start()
   const web=path.join(tmp,'visitor-assets');await mkdir(web);await writeFile(path.join(web,'editor.sha256'),'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');await writeFile(path.join(web,'visitor.html'),'<title>test</title>')
   const guest=await createVisitorRoutes({files:store,policy,web})
   try{
     const catalog=await guest.inject('/api/visitor/catalog');expect(catalog.statusCode,catalog.body).toBe(200)
     expect(catalog.json().docs.some((x:any)=>x.id===owner.indexDocId||x.id===p.indexDocId)).toBe(false)
     expect(catalog.json().docs.some((x:any)=>x.path==='Conflicting/B.md')).toBe(true)
     for(const id of [owner.indexDocId,p.indexDocId])expect((await guest.inject('/api/visitor/docs/'+id)).statusCode).toBe(404)
     expect((await guest.inject('/api/library/directory-page?root=root&path=')).statusCode).toBe(404)
   } finally {await guest.close();await store.close()}
 })
},80000)

test('split watcher unlink/add does not move annotations; unrelated saves, restart, namesake and exact-identity return',async()=>{
  await fixture(async({root,tmp,call,restart})=>{
    const dir=path.join(root,'Group'),file=path.join(dir,'Group.md'),outside=path.join(tmp,'temporarily-away.md')
    const get=async()=>(await call(endpoint+'?root=root&path=Group')).json()
    const save=async(v:any,notes:any[])=>{const r=await call(endpoint,'PUT',{root:'root',path:'Group',revision:v.revision,notes});expect(r.statusCode,r.body).toBe(200);return r.json()}
    let v=await get()
    const a=v.children.find((c:DirectoryChild)=>c.name==='A.md').id,b=v.children.find((c:DirectoryChild)=>c.name==='B.md').id,sub=v.children.find((c:DirectoryChild)=>c.name==='Sub').id
    const prose='**夹在两个条目之间**\n\n原样保留\n补充'
    await save(v,[{after:a,text:prose},{after:sub,text:'preceding folder'}])
    await rename(path.join(dir,'A.md'),outside)
    await waitFor(async()=>{const md=await readFile(file,'utf8');return !md.includes('- [A.md]')&&md.includes('<!-- localmd:hold '+a+' -->')})
    v=await get();expect(v.notes).toContainEqual({after:sub,text:'preceding folder\n\n'+prose})
    const n=v.notes.map((r:any)=>r.after===sub?{...r,text:'edited sibling\n\n'+prose}:r)
    await save(v,[...n,{after:b,text:'other save while A missing'}])
    expect(await readFile(file,'utf8')).toContain('<!-- localmd:hold '+a+' -->')
    await restart()
    await writeFile(path.join(dir,'A.md'),'new occupant, never inherits personal note')
    await waitFor(async()=>(await readFile(file,'utf8')).includes('- [A.md]'))
    v=await get();const replacement=v.children.find((c:DirectoryChild)=>c.name==='A.md').id
    expect(replacement).not.toBe(a);expect(v.notes.find((r:any)=>r.after===replacement)).toBeUndefined()
    await rename(outside,path.join(dir,'A 新名.md'))
    await waitFor(async()=>(await readFile(file,'utf8')).includes('- [A 新名.md]'))
    v=await get();expect(v.children.find((c:DirectoryChild)=>c.name==='A 新名.md').id).toBe(a)
    expect(v.notes).toContainEqual({after:a,text:prose});expect(v.notes).toContainEqual({after:b,text:'other save while A missing'});expect(v.notes).toContainEqual({after:sub,text:'edited sibling'})
    const md=await readFile(file,'utf8');expect(md).not.toContain('<!-- localmd:hold '+a);expect(md.split(prose)).toHaveLength(2)
  })
},60000)

test('unmaterialized folder IDs resolve native rename with namesake replacement, independent of doc catalogue',async()=>{
  await fixture(async({root,call,restart})=>{
    const old=path.join(root,'Group','Sub')
    const get=async(p:string)=>{const r=await call(endpoint+'?root=root&path='+encodeURIComponent(p));expect(r.statusCode,r.body).toBe(200);return r.json()}
    const initial=await get('Group/Sub'), parent=await get('Group')
    expect(initial.indexDocId).toBeUndefined();expect(initial.children).toEqual([])
    expect(parent.children.find((c:DirectoryChild)=>c.path==='Group/Sub').id).toBe('d:'+initial.folderId)
    const witnesses=[]
    for(let i=0;i<3;i++){
      const name='复验原空目录-'+i, target=path.join(root,'Group',name)
      const before=await get('Group/Sub')
      await nativeMove(old,target)
      await mkdir(old)
      await writeFile(path.join(old,'替身.md'),'different entity '+i)
      const replacement=await get('Group/Sub'), moved=await get('Group/'+name)
      expect(moved.folderId).toBe(before.folderId);expect(replacement.folderId).not.toBe(before.folderId)
      const start=Date.now()
      await waitFor(async()=>{
        const folders=(await call('/catalog')).json().folders
        return folders.some((f:any)=>f.folderId===before.folderId&&f.path==='Group/'+name)
          && folders.some((f:any)=>f.folderId===replacement.folderId&&f.path==='Group/Sub')
          && folders.filter((f:any)=>f.folderId===before.folderId).length===1
      })
      witnesses.push(Date.now()-start)
      const after=await get('Group/'+name);expect(after.folderId).toBe(before.folderId)
      // Next pass uses a fresh physical replacement. No metadata/file is ever
      // written in the empty original folder merely for its identity.
      await expect(stat(path.join(target,name+'.md'))).rejects.toMatchObject({code:'ENOENT'})
    }
    await restart();expect((await get('Group/复验原空目录-0')).folderId).toBe(initial.folderId)
    expect((await get('Group/复验原空目录-0')).children).toEqual([])
    console.info('native namesake folder catalogue convergence (ms)',witnesses)
  })
},45000)

test.skipIf(process.platform!=='win32').each([false,true])('NTFS ReplaceFile publication race with parent rename: preserve or verify before rebind (external edit=%s)',async(otherEdit)=>{
 await fixture(async({root,call,restart})=>{
   const get=async(p:string)=>(await call(endpoint+'?root=root&path='+encodeURIComponent(p))).json()
   const put=async(v:any,body:string)=>call(endpoint,'PUT',{root:v.root,path:v.path,revision:v.revision,notes:[{after:null,text:body}]})
   let v=await get('Group');const first=await put(v,'original prose');expect(first.statusCode,first.body).toBe(200);v=first.json()
   const old=path.join(root,'Group'),next=path.join(root,'After'),unconfirmed=path.join(next,'Group.md'),desired=path.join(next,'After.md')
   const prototype=Storage.prototype as unknown as {complete:(...a:any[])=>Promise<any>}
   const complete=prototype.complete;let moved=false
   const hook=vi.spyOn(prototype,'complete').mockImplementation(async function(this:Storage,...args:any[]){
     if(!moved&&args[1].doc===v.indexDocId){
       moved=true;await rename(old,next)
       if(otherEdit){const raw=await readFile(unconfirmed,'utf8');await writeFile(unconfirmed,raw.replace('new prose','independent external edit'))}
     }
     return complete.apply(this,args)
   })
   try{
     const attempt=await put(v,'new prose');expect(moved).toBe(true);expect(attempt.statusCode,attempt.body).toBe(423)
   }finally{hook.mockRestore()}
   if(!otherEdit){
     await waitFor(async()=>(await readFile(desired,'utf8')).includes('new prose'))
     const page=await get('After');expect(page.indexDocId).toBe(v.indexDocId);expect(page.notes).toEqual([{after:null,text:'new prose'}])
     expect((await call('/docs/'+v.indexDocId+'/history')).json().length).toBeGreaterThan(0)
     const raw=await readFile(desired,'utf8');await writeFile(desired,Buffer.from('\uFEFF'+raw.replaceAll('\n','\r\n')))
     const rr=await put(await get('After'),'**保存**\n\n换行🙂');expect(rr.statusCode,rr.body).toBe(200)
     const bytes=await readFile(desired);expect(bytes.subarray(0,3)).toEqual(Buffer.from([0xef,0xbb,0xbf]));expect(bytes.toString('utf8')).toContain('**保存**\r\n\r\n换行🙂')
   }else{
     await restart();await waitFor(async()=>(await get('After')).writable===false)
     const kept=await readFile(unconfirmed)
     expect(kept.toString()).toContain('independent external edit')
     expect((await put(await get('After'),'must not write')).statusCode).toBe(409)
     expect((await call('/library/files','POST',{root:'root',action:'trash',source:'After/Group.md'})).statusCode).toBe(409)
     expect(await readFile(unconfirmed)).toEqual(kept);await expect(stat(desired)).rejects.toMatchObject({code:'ENOENT'})
   }
 })
},45000)

test.skipIf(process.platform!=='win32').each(['none','external-edit','staged-edit','namesake'])('parent renamed after staging before ReplaceFile (change=%s)',async(change)=>{
  await fixture(async({root,call,restart})=>{
    const get=async(p:string)=>(await call(endpoint+'?root=root&path='+encodeURIComponent(p))).json()
    const put=async(v:any,body:string)=>call(endpoint,'PUT',{root:v.root,path:v.path,revision:v.revision,notes:[{after:null,text:body}]})
    let v=await get('Group');const first=await put(v,'original note');expect(first.statusCode,first.body).toBe(200);v=first.json()
    const old=path.join(root,'Group'),next=path.join(root,'Moved'),live=path.join(next,'Group.md'),target=path.join(next,'Moved.md')
    const replace=filesystem.replaceExisting
    let moved=false,staged:string|undefined,previousBytes:Buffer|undefined,stagedBytes:Buffer|undefined
    const hook=vi.spyOn(filesystem,'replaceExisting').mockImplementationOnce(async(...args)=>{
      await nativeMove(old,next);moved=true;staged=path.join(next,path.basename(args[1]))
      if(change==='external-edit')await writeFile(live,(await readFile(live,'utf8')).replace('original note','external edit'))
      if(change==='staged-edit')await writeFile(staged,'unexpected stage contents')
      if(change==='namesake')await writeFile(target,'ordinary original of a different file')
      previousBytes=await readFile(live);stagedBytes=await readFile(staged)
      await expect(stat(path.join(next,path.basename(args[2])))).rejects.toMatchObject({code:'ENOENT'})
      await replace(...args)
    })
    try{
      const attempt=await put(v,'not committed yet');expect(moved).toBe(true);expect(attempt.statusCode,attempt.body).toBe(423)
    }finally{hook.mockRestore()}
    if(change==='none'){
      await waitFor(async()=>(await readFile(target,'utf8')).includes('# Moved')).catch(async error=>{
        const page=await get('Moved');throw Error(error.message+' '+JSON.stringify({page,catalog:(await call('/catalog')).json()}))
      })
      const page=await get('Moved');expect(page.indexDocId).toBe(v.indexDocId);expect(page.notes).toEqual([{after:null,text:'original note'}])
      expect(await readFile(target,'utf8')).not.toContain('not committed yet')
      await expect(stat(staged!)).rejects.toMatchObject({code:'ENOENT'});await expect(stat(live)).rejects.toMatchObject({code:'ENOENT'})
    }else if(change==='namesake'){
      await waitFor(async()=>{const g=await get('Moved');return g.indexDocId===v.indexDocId&&!g.writable&&g.notice?.includes('占用')})
      expect(await readFile(live)).toEqual(previousBytes)
      expect(await readFile(target,'utf8')).toBe('ordinary original of a different file')
    }else{
      await restart();expect((await get('Moved')).writable).toBe(false)
      expect(await readFile(live)).toEqual(previousBytes);expect(await readFile(staged!)).toEqual(stagedBytes)
      await expect(stat(target)).rejects.toMatchObject({code:'ENOENT'})
      expect((await put(await get('Moved'),'do not overwrite')).statusCode).toBe(409)
    }
  })
},45000)

test('owner directory workflow: lazy create, CAS, order, source bytes, history, inner/outer rename, external edit, persistence',async()=>{
  await fixture(async({root,call,restart})=>{
    const get=async(p='Group')=>{const r=await call(endpoint+'?root=root&path='+encodeURIComponent(p));expect(r.statusCode,r.body).toBe(200);return r.json()}
    const put=async(v:any,notes:any[])=>call(endpoint,'PUT',{root:'root',path:v.path,revision:v.revision,notes})
    const op=async(action:string,source:string,target='')=>call('/library/files','POST',{root:'root',action,source,target})
    let v=await get();const a=v.children.find((c:DirectoryChild)=>c.name==='A.md'), b=v.children.find((c:DirectoryChild)=>c.name==='B.md')
    expect(v.writable).toBe(true);expect(v.indexDocId).toBeUndefined()
    const backing=path.join(root,'Group','Group.md');await expect(stat(backing)).rejects.toMatchObject({code:'ENOENT'})
    let res=await put(v,[{after:a.id,text:'夹在两个文档之间\n\n下一段'}, {after:null,text:'front'}]);expect(res.statusCode,res.body).toBe(200)
    const stale=v;v=res.json();const indexId=v.indexDocId
    expect((await put(stale,[{after:null,text:'stale'}])).statusCode).toBe(409)
    expect(v.children.map((c:DirectoryChild)=>c.name)).toEqual(['Sub','A.md','B.md'])
    let content=await readFile(backing,'utf8');expect(content.indexOf('夹在')).toBeGreaterThan(content.indexOf('- [A.md]'));expect(content.indexOf('夹在')).toBeLessThan(content.indexOf('- [B.md]'))
    expect((await call('/catalog')).json().docs.find((d:any)=>d.docId===indexId).directoryPage).toBe(true)
    expect((await call('/docs/'+indexId+'/lease','POST',{action:'acquire',tabId:'tab'})).statusCode).toBe(409)
    for(const action of ['rename','trash','move','copy'])expect((await op(action,'Group/Group.md','Group/Other.md')).statusCode).toBe(409)
    res=await put(v,[{after:a.id,text:'更新说明'}]);expect(res.statusCode,res.body).toBe(200);v=res.json()
    expect((await call('/docs/'+indexId+'/history')).json().length).toBeGreaterThan(0)
    res=await op('rename','Group/A.md','Group/ZZ.md');expect(res.statusCode,res.body).toBe(200)
    expect((await get()).notes).toContainEqual({after:a.id,text:'更新说明'})
    content=await readFile(backing,'utf8');expect(content).toContain('- [ZZ.md](./ZZ.md)');expect(content).not.toContain('- [A.md]')
    res=await op('rename','Group','Renamed');expect(res.statusCode,res.body).toBe(200)
    const rpath=path.join(root,'Renamed','Renamed.md')
    content=await readFile(rpath,'utf8');expect(content).toContain('# Renamed');expect(content).not.toContain('Group.md')
    v=await get('Renamed');expect(v.indexDocId).toBe(indexId)
    await restart();v=await get('Renamed');expect(v.notes).toEqual([{after:a.id,text:'更新说明'}])
    await writeFile(rpath,content.replace('更新说明','外部修改的新内容'))
    expect((await put(v,[{after:a.id,text:'stale'}])).statusCode).toBe(409)
    expect((await get('Renamed')).notes).toEqual([{after:a.id,text:'外部修改的新内容'}])
    res=await op('rename','Renamed','Group');expect(res.statusCode,res.body).toBe(200)
    expect(await readFile(backing,'utf8')).toContain('外部修改的新内容')
    res=await op('rename','Group','Renamed');expect(res.statusCode,res.body).toBe(200)
    res=await op('trash','Renamed/ZZ.md');expect(res.statusCode,res.body).toBe(200)
    v=await get('Renamed');expect(v.notes.map((n:any)=>n.text).join('')).toContain('外部修改的新内容')
    expect(await readFile(path.join(root,'Renamed','B.md'),'utf8')).toBe('B\r\n')
    expect(v.children.find((c:DirectoryChild)=>c.docId===b.docId)).toBeTruthy()
  })
},60000)

test('unconfigured sharing policy cannot block startup or browsing, nor authorize creation',async()=>{
  await fixture(async({root,call,cfg,restart})=>{
    cfg.lan!.sharesFile='relative-invalid-list.yaml';await restart()
    const read=await call(endpoint+'?root=root&path=Group');expect(read.statusCode).toBe(200)
    const write=await call(endpoint,'PUT',{root:'root',path:'Group',revision:read.json().revision,notes:[{after:null,text:'private'}]})
    expect(write.statusCode).toBe(422);expect(write.json().code).toBe('INVALID_LAN_PATH')
    await expect(stat(path.join(root,'Group','Group.md'))).rejects.toMatchObject({code:'ENOENT'})
  })
})

test('existing names, mixed ownership, shared/private, malformed metadata and untrusted path protections',async()=>{
  await fixture(async({root,call,cfg,tmp,restart})=>{
    const file=path.join(root,'Group','Group.md')
    const get=async(p='Group')=>(await call(endpoint+'?root=root&path='+encodeURIComponent(p))).json()
    const put=async(v:any,text:string)=>call(endpoint,'PUT',{root:'root',path:v.path,revision:v.revision,notes:[{after:null,text}]})
    await writeFile(file,'normal existing note');await restart()
    let v=await get();expect(v.writable).toBe(false);expect(v.indexDocId).toBeUndefined();expect((await put(v,'wrong')).statusCode).toBe(409);expect(await readFile(file,'utf8')).toBe('normal existing note')
    await rename(file,path.join(root,'Group','Old.md'));await restart()
    const policy=new LanPolicy(cfg.lan!.sharesFile)
    await policy.updateDocument('root','Group/Group.md',true)
    v=await get();expect((await put(v,'private')).statusCode).toBe(409)
    await policy.updateDocument('root','Group/Group.md',false)
    let rr=await put(await get(),'private');expect(rr.statusCode,rr.body).toBe(200);v=rr.json()
    await writeFile(file,(await readFile(file,'utf8')).replace('<!-- localmd:child','<!-- localmd:corrupt'))
    const damaged=await readFile(file);v=await get();expect(v.writable).toBe(false);expect((await put(v,'wrong')).statusCode).toBe(409);expect(await readFile(file)).toEqual(damaged)
    for(const p of ['../','Group/../Group','C:/Windows','Group//Sub'])expect((await call(endpoint+'?root=root&path='+encodeURIComponent(p))).statusCode).toBe(400)
    const outside=path.join(tmp,'outside');await mkdir(outside);await symlink(outside,path.join(root,'Other'),process.platform==='win32'?'junction':'dir')
    expect((await call(endpoint+'?root=root&path=Other')).statusCode).toBe(403)
  })
},60000)
