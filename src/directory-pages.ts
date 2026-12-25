import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { access, constants, lstat, link, rename, unlink } from 'node:fs/promises'
import { directoryIdentity } from './storage/catalog.js'
import type { BigIntStats } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { DirectoryBinding } from './storage/journal.js'
import type { Config } from './config.js'
import type { Storage } from './storage.js'
import type { Leases } from './leases.js'
import { LanPolicy,allows } from './lan-policy.js'
import { checkRoot,durableCreate,fail,fileError,hash,stableRead,identity,norm,validName } from './storage/files.js'
import { directoryMarkdown,parseDirectoryMarkdown,retargetNotes,allowedNote,type DirectoryChild,type DirectoryNote,type DirectoryPage } from './storage/directory-markdown.js'

type Root=Config['roots'][number]
const address=z.strictObject({root:z.string().min(1).max(64),path:z.string().max(4096)})
const update=address.extend({revision:z.string().length(64),notes:z.array(z.strictObject({after:z.string().regex(/^[fd]:[a-f0-9]{32}$/).nullable(),text:z.string()})).max(20000)})
const idFor=(root:Root,stat:BigIntStats)=>directoryIdentity(root.id,stat)
const parent=(relative:string)=>relative.includes('/')?relative.slice(0,relative.lastIndexOf('/')):''
const join=(a:string,b:string)=>a?a+'/'+b:b
const collator=new Intl.Collator('zh-CN',{numeric:true})
const missing=(error:unknown)=>(error as NodeJS.ErrnoException)?.code==='ENOENT'
async function statIf(file:string){try{return await lstat(file,{bigint:true})}catch(e){if(!missing(e))throw e}}
function validateNotes(notes:DirectoryNote[],children:DirectoryChild[]){
  const valid=new Set<string|null>([null,...children.map(c=>c.id)]),seen=new Set<string|null>()
  for(const n of notes){
    if(!valid.has(n.after)||seen.has(n.after))fail(409,'DIRECTORY_CHANGED','目录内容已变化，请保留输入并重新载入。')
    if(!allowedNote(n.text))fail(422,'DIRECTORY_FORMAT','说明包含保留的目录标记或无效字符，未保存。')
    seen.add(n.after)
  }
}

export function registerDirectoryPages(app:FastifyInstance,cfg:Config,files:Storage,locks:Leases){
  let stopped=false,timer:NodeJS.Timeout|undefined,pending=false,sweep:Promise<void>|undefined,generation=''
  const signatures=new Map<string,string>()
  let retryTimer:NodeJS.Timeout|undefined,retries=0
  const recoverable=new Set(['BUSY','EBUSY','EPERM','EACCES','PENDING','CONFLICT','IDENTITY_RECHECK','DIRECTORY_CHANGED','FILE_MOVING'])
  // Embedded hosts may inject non-normalized config for features they never
  // activate. Never read a relative/default share list from the process CWD.
  let lan:LanPolicy|undefined
  const getFolder=async(rootId:string,rel:string)=>{
    const {index}=files.directoryContext()
    const root=cfg.roots.find(r=>r.id===rootId)
    if(!root)fail(404,'ROOT','找不到文档根目录')
    const parts=rel?rel.split('/'):[]
    if(!parts.every(validName))fail(400,'NAME','目录路径无效')
    if(parts.length&&(!cfg.scan.recursive||parts.some(p=>cfg.scan.excludeDirs.some(d=>norm(d)===norm(p)))))fail(403,'EXCLUDED','目录不在文库范围内')
    await index.requireOnlineRoot(rootId)
    let dir=root.path,stat=await checkRoot(dir)
    for(const part of parts){dir=path.join(dir,part);stat=await checkRoot(dir)}
    return {root,dir,stat,id:idFor(root,stat)}
  }
  async function inspect(rootId:string,rel:string){
    const {index,journal}=files.directoryContext(),f=await getFolder(rootId,rel)
    const catalog=index.directoryChildren(rootId,rel), title=path.basename(f.dir)||rootId, wanted=join(rel,title+'.md')
    const reliable=f.stat.ino!==0n&&f.stat.birthtimeNs>0n
    const binding=reliable?journal.directoryBinding(f.id):undefined
    const dirs=catalog.folders.filter(e=>e.rootId===rootId&&e.path&&parent(e.path)===rel)
    const children:DirectoryChild[]=[], order=journal.preferences()?.order?.['in:'+rootId+(rel?'/'+rel:'')]??[]
    for(const d of dirs)children.push({id:'d:'+d.folderId,kind:'folder',path:d.path,name:path.posix.basename(d.path)})
    for(const d of catalog.docs){
      if(d.rootId!==rootId||parent(d.path)!==rel||files.managedDirectoryDoc(d.docId))continue
      children.push({id:'f:'+d.docId,kind:'doc',docId:d.docId,path:d.path,name:path.posix.basename(d.path)})
    }
    const ranks=new Map<string,number>(order.map((k:string,i:number)=>[k,i]))
    const rank=(c:DirectoryChild)=>ranks.get(c.kind==='doc'?c.id:'d:'+rootId+'/'+c.path)??Infinity
    children.sort((a,b)=>rank(a)-rank(b)||(a.kind===b.kind?collator.compare(a.name,b.name):a.kind==='folder'?-1:1))
    let writable=f.root.access==='edit'&&journal.writable&&!!(f.stat.mode&0o222n),notice:string|undefined,baseRev='',raw='',source=''
    let notes:DirectoryNote[]=[], originalNotes:DirectoryNote[]=[]
    const deny=(why:string)=>{writable=false;notice=why}
    if(!writable)deny('此目录只读，可打开条目但不能保存说明。')
    if(!reliable)deny('此存储未提供可靠的目录身份，只能浏览目录条目。')
    // Invalid or excluded root basenames still admit browsing; never improvise a backing name.
    if(!validName(title+'.md')||cfg.scan.extensions.every(x=>x.toLowerCase()!=='.md'))deny('目录名称无法生成可编辑的 Markdown 说明。')
    let occupied=await statIf(path.join(f.dir,title+'.md'))
    if(!binding&&occupied)deny('已有同名文件，未将它当作目录说明。请先为普通文件改名。')
    if(binding){
      const doc=catalog.docs.find(d=>d.docId===binding.docId&&d.rootId===rootId&&parent(d.path)===rel)
      if(!doc)deny('目录说明已移动、删除或身份未确认，原说明不会被覆盖。')
      else{
        source=doc.path
        const body=await files.readDirectoryIndex(doc.docId)
        baseRev=body.baseRev; raw=body.text
        if(body.access!=='edit')deny(body.warning??'目录说明只读。')
        const parsed=parseDirectoryMarkdown(binding.token,raw)
        if(!parsed)deny('目录说明的文件标记已改变，已停止自动写入；请在资源管理器核对原文件。')
        else {originalNotes=parsed;notes=retargetNotes(parsed,children)}
        if(source!==wanted&&occupied&&!(process.platform==='win32'&&norm(source)===norm(wanted)&&occupied.nlink===1n&&identity(occupied)===index.get(doc.docId).fileIdentity))deny('目录说明的新名称已被占用；旧文件和同名文件均已保留。')
      }
    }else if(writable){
      // Resolve path policies even before the index exists.
      try{index.pathId(f.root,path.join(f.dir,title+'.md'))}catch(err){if(!(err as {statusCode?:number}).statusCode)throw err;deny('目录说明的名称已被排除或存在身份冲突，不能写入。')}
    }
    const page:DirectoryPage={root:rootId,path:rel,folderId:f.id,title,children,notes,revision:hash(JSON.stringify([f.id,baseRev,source,children.map(c=>[c.id,c.name])])),writable,...(notice?{notice}:{}),...(binding?{indexDocId:binding.docId}:{})}
    return {page,binding,baseRev,raw,source,wanted,originalNotes,folder:f}
  }
  type View=Awaited<ReturnType<typeof inspect>>
  const forDisplay=async(root:string,rel:string)=>(await inspect(root,rel)).page
  function protectCreation(v:View,key:string,docId:string){
    const {journal}=files.directoryContext()
    if(journal.recycled().some(r=>r.root===v.page.root&&(r.pathKey===key||norm(r.original)===norm(v.wanted)))||journal.history(docId).length||journal.drafts(docId).length||journal.directoryDocs.has(docId)||journal.blocked.has(docId))
      fail(409,'DIRECTORY_OCCUPIED','该文件名关联回收记录、历史或草稿，未创建目录说明。')
  }
  // Runs inside storage's file-operation queue, never replaces an occupied path.
  async function alignName(v:View){
    if(!v.binding||v.source===v.wanted)return
    const {binding,folder:f}=v, {index,journal}=files.directoryContext()
    const before=path.join(f.root.path,v.source),after=path.join(f.root.path,v.wanted)
    const item=index.get(binding.docId)
    if(await files.pathFor(binding.docId)!==before||idFor(f.root,await checkRoot(f.dir))!==v.page.folderId)fail(409,'DIRECTORY_CHANGED','目录身份已变化。')
    const probe=index.pathProbe(f.root),from=await probe(before),to=await probe(after)
    if(from===to&&process.platform==='win32'){
      const dest=await lstat(after,{bigint:true});
      const orig=await lstat(before,{bigint:true});
      if(orig.nlink!==1n||dest.nlink!==1n||identity(dest)!==identity(orig)||identity(orig)!==item.fileIdentity)fail(409,'EXISTS','目标名称已占用，未覆盖。')
      await rename(before,after);await index.reconcile();return
    }
    protectCreation(v,to,index.baseId(to))
    if(await statIf(after))fail(409,'EXISTS','目录说明的新名称已被占用。')
    const initial=await lstat(before,{bigint:true})
    if(initial.isSymbolicLink()||initial.nlink!==1n||identity(initial)!==item.fileIdentity)fail(409,'DIRECTORY_CHANGED','目录说明文件身份已变化。')
    await link(before,after)
    const a=await lstat(before,{bigint:true}),b=await lstat(after,{bigint:true})
    if(identity(a)!==identity(initial)||identity(b)!==identity(initial))fail(409,'DIRECTORY_CHANGED','目录说明重命名未确认；保留文件供核对。')
    await unlink(before)
    journal.moveIdentities([{from,to,doc:binding.docId}]);index.syncIdentities(journal.aliases(),journal.recycled())
    await index.reconcile()
  }
  async function persist(rootId:string,rel:string,revision:string|undefined,input:DirectoryNote[]|undefined){
    const f=await getFolder(rootId,rel)
    return locks.run('directory:'+f.id,async()=>{
      let view=await inspect(rootId,rel)
      const {page}=view
      if(revision!==undefined&&page.revision!==revision)fail(409,'DIRECTORY_CHANGED','目录或说明已有更新，请保留输入并重新加载。')
      if(!page.writable){if(!input)return page;fail(409,'DIRECTORY_READONLY',page.notice??'目录不可写')}
      const notes=input??page.notes
      validateNotes(notes,page.children)
      if(!view.binding){
        if(!input||!notes.some(n=>n.text))return page
        await files.libraryTask(async(index,journal)=>{
          view=await inspect(rootId,rel)
          if(!view.page.writable||view.page.revision!==revision||view.binding)fail(409,'DIRECTORY_CHANGED','目录已变化，未创建文件。')
          const {root,dir}=view.folder,file=path.join(root.path,view.wanted)
          const key=await index.pathProbe(root)(file),docId=index.baseId(key)
          protectCreation(view,key,docId)
          if(cfg.lan&&allows(await (lan??=new LanPolicy(cfg.lan.sharesFile)).read(),rootId,view.wanted))fail(409,'SHARED','此目标路径已共享。请取消共享后再创建私有目录说明。')
          await access(dir,constants.W_OK)
          if(idFor(root,await checkRoot(dir))!==page.folderId)fail(409,'DIRECTORY_CHANGED','目录身份已变化。')
          const token=randomUUID(), bytes=Buffer.from(directoryMarkdown(token,page.title,page.children,notes))
          if(bytes.length>cfg.ui.maxFileMiB*1048576)fail(413,'SIZE','目录说明过大。')
          for(const c of page.children)if(c.docId&&!index.witnessOf(c.docId))index.rememberPath(index.get(c.docId))
          try{await durableCreate(file,bytes)}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')fail(409,'EXISTS','目标已存在，未覆盖。');throw e}
          // Crash before recording ownership leaves an ordinary colliding file,
          // never a guessed owner. Recovery does not delete that file.
          await index.requireOnlineRoot(rootId)
          if(idFor(root,await checkRoot(dir))!==page.folderId)fail(409,'DIRECTORY_CHANGED','目录在创建期间移动，保留文件供核对。')
          const born=await stableRead(root.path,file,cfg.ui.maxFileMiB*1048576,undefined,index.checkResolvedDocument)
          if(born.large||!born.bytes.equals(bytes))fail(409,'DIRECTORY_CHANGED','说明在创建期间变化，未绑定文件。')
          journal.bindDirectory({folderId:page.folderId,docId,rootId,token})
          await index.reconcile()
          index.rememberPath(index.get(docId))
        })
      }else{
        const {binding}=view
        const desired=directoryMarkdown(binding.token,page.title,page.children,notes,view.originalNotes)
        if(desired===view.raw&&view.source===view.wanted)return page
        await locks.run(binding.docId,()=>locks.reserve([binding.docId],async()=>{
          if(view.source!==view.wanted){
            await files.libraryTask(async()=>{const current=await inspect(rootId,rel);if(!current.page.writable||current.page.revision!==view.page.revision)fail(409,'DIRECTORY_CHANGED','目录已改变。');await alignName(current)})
            const after=await inspect(rootId,rel)
            // Rename may change only the name. Never rebase previously prepared
            // text onto a newer baseRev, even while the app holds its own mutex.
            if(!after.page.writable||after.binding?.token!==binding.token||after.binding.docId!==binding.docId||
                after.baseRev!==view.baseRev||after.page.folderId!==page.folderId||
                JSON.stringify(after.page.children)!==JSON.stringify(page.children))fail(409,'DIRECTORY_CHANGED','目录说明在更名期间发生了变化，未覆盖。')
            view=after
          }
          if(desired!==view.raw){
            const {index}=files.directoryContext()
            for(const c of view.page.children)if(c.docId&&!index.witnessOf(c.docId))index.rememberPath(index.get(c.docId))
            const result=await files.saveDirectory(binding.docId,{baseRev:view.baseRev,requestId:randomUUID(),branch:'directory-page',editSeq:Date.now(),text:desired},()=>{
              if(files.directoryContext().journal.directoryBinding(page.folderId)?.docId!==binding.docId)fail(409,'DIRECTORY_CHANGED','目录身份发生变化。')
            })
            if('pending' in result)fail(423,'PENDING','目录说明保存尚待确认。')
          }
        }))
      }
      return forDisplay(rootId,rel)
    })
  }

  // An Explorer rename can occur between ReplaceFileW publishing the new
  // bytes and the journal recording the actual displaced bytes. Both files
  // move with their physical directory. Do not infer identity from a name.
  async function recoverMovedIndex(row:DirectoryBinding,rel:string){
    await locks.run('directory:'+row.folderId,()=>files.libraryTask(async(index,journal)=>{
      const pending=journal.pending().filter(p=>p.doc===row.docId)
      if(pending.length!==1)return
      const p=pending[0], w=index.witnessOf(row.docId), f=await getFolder(row.rootId,rel)
      if(!w||w.detached||!w.birthtimeNs||w.birthtimeNs==='0'||f.id!==row.folderId||f.root.access!=='edit')return
      const target=path.join(f.dir,path.basename(w.filename))
      if(norm(target)===norm(w.filename)||!validName(path.basename(target))||!p.candidateStored)return
      if(index.baseId(w.pathKey)!==row.docId)return
      const to=await index.pathProbe(f.root)(target), destination=index.baseId(to)
      if(to===w.pathKey||destination===row.docId||journal.directoryDocs.has(destination)||index.witnessOf(destination)||
          journal.blocked.has(destination)||journal.history(destination).length||journal.drafts(destination).length||
          journal.recycled().some(r=>r.doc===destination||r.pathKey===to)||
          journal.preferences()?.favorites?.includes(destination)||journal.preferences()?.tabs?.includes(destination))return
      await locks.reserve([destination],async()=>{
        const bak=path.join(f.dir,'.localmd-'+p.token+'.bak'),tmp=path.join(f.dir,'.localmd-'+p.token+'.tmp'),max=cfg.ui.maxFileMiB*1048576
        const live=await stableRead(f.root.path,target,max,undefined,index.checkResolvedDocument)
        const valid=(d:typeof live)=>!d.large&&!!parseDirectoryMarkdown(row.token,d.bytes.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n'))
        if(!valid(live))return
        const oldIdentity=(d:typeof live)=>identity(d.stat)===w.fileIdentity&&String(d.stat.birthtimeNs)===w.birthtimeNs
        const unchanged=(d:typeof live)=>d.baseRev===p.baseRev&&hash(d.bytes)===p.previous&&oldIdentity(d)
        const observed=new Map<string,typeof live>([[target,live]]), absent:string[]=[]
        const backup=await statIf(bak)
        if(backup){
          const old=await stableRead(f.root.path,bak,max)
          if(!valid(old)||!unchanged(old)||hash(live.bytes)!==p.candidate)return
          observed.set(bak,old)
        }else{
          // The parent can move after staging, before ReplaceFile publishes
          // anything. No backup plus the original inode AND exact old revision
          // prove that the live note did not change. Recover cancels that
          // uncommitted operation; it does not resume or apply its candidate.
          if(!unchanged(live))return
          absent.push(bak)
          if(!await statIf(tmp))return
          const staged=await stableRead(f.root.path,tmp,max)
          if(!valid(staged)||hash(staged.bytes)!==p.candidate)return
          observed.set(tmp,staged)
        }
        // Check all observed names, physical state, and the folder witness
        // immediately before moving the alias. No disk rename/overwrite here.
        for(const [filename,disk] of observed){
          const current=await lstat(filename,{bigint:true})
          if(identity(current)!==identity(disk.stat)||current.ctimeNs!==disk.stat.ctimeNs||current.mtimeNs!==disk.stat.mtimeNs)return
        }
        for(const filename of absent)if(await statIf(filename))return
        if(idFor(f.root,await checkRoot(f.dir))!==row.folderId)return
        journal.moveIdentities([{from:w.pathKey,to,doc:row.docId}]);index.syncIdentities(journal.aliases(),journal.recycled())
        await index.reconcile()
        if(index.get(row.docId).filename!==target)return
        await files.finishDirectoryRecovery(p)
      })
    }))
  }

  async function reconcile(force=false){
    const {index,journal}=files.directoryContext()
    if(!journal.directoryDocs.size)return
    if(!force&&files.directoryGeneration===generation)return
    if(generation!==files.directoryGeneration)retries=0
    generation=files.directoryGeneration
    // One catalogue pass, no disk IO for unrelated managed directories. A
    // text-only change to an ordinary document never needs a manifest rewrite.
    const snapshot=index.list(), groups=new Map<string,string[]>()
    for(const e of [...snapshot.docs,...snapshot.folders]){
      const key=e.rootId+'\0'+parent(e.path)
      if(!groups.has(key))groups.set(key,[])
      groups.get(key)!.push(e.path+('docId' in e?'#'+e.docId:'/'+e.folderId))
    }
    const order=journal.preferences()?.order??{}
    for(const row of journal.directoryBindings()){
      if(stopped)break
      try{
        if(journal.blocked.has(row.docId)){
          const known=snapshot.folders.find(f=>f.rootId===row.rootId&&f.folderId===row.folderId)
          if(known)await recoverMovedIndex(row,known.path)
        }
        const item=index.get(row.docId)
        const rel=parent(item.meta.path),group=groups.get(row.rootId+'\0'+rel)??[]
        const mark=JSON.stringify([item.meta.path,group.sort(),order['in:'+row.rootId+(rel?'/'+rel:'')]])
        if(signatures.get(row.folderId)===mark)continue
        const f=await getFolder(row.rootId,rel)
        if(f.id===row.folderId){const result=await persist(row.rootId,rel,undefined,undefined);if(result.writable)signatures.set(row.folderId,mark)}
      }catch(error){
        // Editor saves and Windows file locks can briefly make a valid index busy.
        // Bounded retries coalesce; no polling when idle or persistent failures.
        if(!stopped&&!retryTimer&&retries<3&&recoverable.has((error as {code?:string}).code??'')){
          retryTimer=setTimeout(()=>{retryTimer=undefined;if(!stopped)schedule(true)},[500,1400,3200][retries++]);retryTimer.unref()
        }
      }
    }
  }
  function schedule(force=false){
    if(stopped||timer||!files.directoryContext().journal?.directoryDocs.size||(!force&&files.directoryGeneration===generation))return
    timer=setTimeout(()=>{timer=undefined
      if(sweep){pending=true;return}
      sweep=reconcile(force).catch(()=>{}).finally(()=>{sweep=undefined;if(pending){pending=false;schedule(true)}})
    },350)
    timer.unref()
  }
  files.watchDirectoryPages(schedule)
  app.addHook('onReady',async()=>{schedule()})
  app.addHook('onClose',async()=>{stopped=true;clearTimeout(timer);clearTimeout(retryTimer);await sweep})
  const apiError=(error:unknown):never=>{if((error as {statusCode?:number}).statusCode)throw error;return fileError(error)}
  app.get('/api/library/directory-page',async req=>{
    const a=address.parse(req.query)
    return getFolder(a.root,a.path).then(f=>locks.run('directory:'+f.id,()=>forDisplay(a.root,a.path))).catch(apiError)
  })
  app.put('/api/library/directory-page',{bodyLimit:cfg.ui.maxFileMiB*1048576*4+1048576},async req=>{const a=update.parse(req.body);return persist(a.root,a.path,a.revision,a.notes).catch(apiError)})
  return {reconcile:()=>reconcile(true)}
}
