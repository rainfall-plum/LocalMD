import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {access,constants,lstat,link,rename,unlink} from 'node:fs/promises'
import type {BigIntStats} from 'node:fs'
import type {FastifyInstance} from 'fastify'
import {z} from 'zod'
import type {Config} from './config.js'
import type {Storage} from './storage.js'
import type {Leases} from './leases.js'
import {LanPolicy,allows} from './lan-policy.js'
import {directoryIdentity} from './storage/catalog.js'
import type {GeneratedIndexBinding} from './storage/journal.js'
import {checkRoot,durableCreate,fail,fileError,hash,stableRead,identity,norm,validName} from './storage/files.js'
import {generatedMarkdown,validGeneratedMarkdown,type IndexChild} from './storage/generated-index-markdown.js'

const request=z.strictObject({root:z.string().min(1).max(64),path:z.string().max(4096),folderId:z.string().regex(/^[0-9a-f]{32}$/)})
type Root=Config['roots'][number]
const parent=(relative:string)=>relative.includes('/')?relative.slice(0,relative.lastIndexOf('/')):''
const join=(a:string,b:string)=>a?a+'/'+b:b
const collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'})
// Distinct legal names can have equal collation weights (02.md/2.md,
// A.md/Á.md). Raw tie-breaking makes sidebar and generated order independent
// of discovery order or modification time.
const compare=(a:string,b:string)=>collator.compare(a,b)||(a<b?-1:a>b?1:0)
const reliable=(s:BigIntStats)=>s.ino!==0n&&s.birthtimeNs>0n
async function statIf(file:string){try{return await lstat(file,{bigint:true})}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}}
const normalized=(bytes:Buffer)=>bytes.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')

export function registerGeneratedIndexes(app:FastifyInstance,cfg:Config,files:Storage,locks:Leases){
  let stopped=false,timer:NodeJS.Timeout|undefined,retryTimer:NodeJS.Timeout|undefined,sweep:Promise<void>|undefined
  let pending=false,generation='',retries=0
  const signatures=new Map<string,string>()
  const transient=new Set(['BUSY','EBUSY','EPERM','EACCES','PENDING','CONFLICT','IDENTITY_RECHECK','DIRECTORY_CHANGED','FILE_MOVING','NOT_FOUND','FORBIDDEN'])
  let lan:LanPolicy|undefined
  async function getFolder(rootId:string,rel:string){
    const {index}=files.directoryContext(),root=cfg.roots.find(r=>r.id===rootId)
    if(!root)fail(404,'ROOT','找不到目录根。')
    const parts=rel?rel.split('/'):[]
    if(!parts.every(validName))fail(400,'NAME','目录路径无效。')
    if(parts.length&&(!cfg.scan.recursive||parts.some(p=>cfg.scan.excludeDirs.some(d=>norm(d)===norm(p)))))fail(403,'EXCLUDED','目录不在文库范围。')
    await index.requireOnlineRoot(rootId)
    let dir=root.path,stat=await checkRoot(dir)
    const rootIdentity=identity(stat)
    for(const p of parts){dir=path.join(dir,p);stat=await checkRoot(dir)}
    return {root,dir,stat,rootIdentity,id:directoryIdentity(root.id,stat)}
  }
  function childrenOf(rootId:string,rel:string){
    const {index,journal}=files.directoryContext(),data=index.directoryChildren(rootId,rel),children:IndexChild[]=[]
    for(const folder of data.folders)children.push({id:'d:'+(folder.folderId??folder.path),kind:'folder',name:path.posix.basename(folder.path),path:folder.path})
    for(const doc of data.docs)if(!files.managedIndex(doc.docId))children.push({id:'f:'+doc.docId,docId:doc.docId,kind:'doc',name:path.posix.basename(doc.path),path:doc.path})
    children.sort((a,b)=>a.kind===b.kind?compare(a.name,b.name):a.kind==='folder'?-1:1)
    const order=journal.preferences()?.order?.['in:'+rootId+(rel?'/'+rel:'')]??[]
    const ranks=new Map(order.map((id:string,i:number)=>[id,i]))
    const rank=(c:IndexChild)=>ranks.get(c.kind==='doc'?c.id:'d:'+rootId+'/'+c.path)??order.length
    children.sort((a,b)=>rank(a)-rank(b))
    return children
  }
  function protectTarget(rootId:string,wanted:string,key:string,docId:string){
    const {journal,index}=files.directoryContext()
    if(journal.recycled().some(r=>r.root===rootId&&(r.pathKey===key||norm(r.original)===norm(wanted)))||
       journal.history(docId).length||journal.drafts(docId).length||journal.generatedIndexDocs.has(docId)||
       journal.legacyPrivateDirectoryDocs.has(docId)||journal.blocked.has(docId)||index.witnessOf(docId)||
       journal.preferences()?.favorites?.includes(docId)||journal.preferences()?.tabs?.includes(docId))
      fail(409,'INDEX_OCCUPIED','目标名称有其他文件或历史记录，未覆盖。')
  }
  async function generate(input:z.infer<typeof request>){
    const initial=await getFolder(input.root,input.path)
    if(initial.id!==input.folderId)fail(409,'DIRECTORY_CHANGED','目录身份已变化，请刷新后重试。')
    return locks.run('generated-index:'+initial.id,()=>files.libraryTask(async(index,journal)=>{
      await index.reconcile()
      const f=await getFolder(input.root,input.path)
      if(f.id!==initial.id)fail(409,'DIRECTORY_CHANGED','目录身份已变化。')
      const catalog=index.list()
      // NTFS can resolve several spellings of the same physical directory.
      // Child and preference paths use the canonical catalog spelling.
      if(input.path&&!catalog.folders.some(d=>d.rootId===input.root&&d.path===input.path&&d.folderId===f.id))
        fail(409,'DIRECTORY_CHANGED','目录名称已变化，请刷新后选择实际路径。')
      if(!reliable(f.stat)||f.root.access!=='edit'||!(f.stat.mode&0o222n)||!journal.writable)fail(403,'READ_ONLY','目录不可写或无法验证物理身份。')
      const title=path.basename(f.dir)||f.root.id,name=title+'.md'
      if(!validName(name)||!cfg.scan.extensions.some(x=>x.toLowerCase()==='.md'))fail(403,'EXCLUDED','同名 Markdown 不在文库扫描范围。')
      const wanted=join(input.path,name),target=path.join(f.dir,name),existing=journal.generatedIndex(f.id)
      const result=(docId:string)=>({root:input.root,path:input.path,folderId:f.id,title,generated:true,indexDocId:docId,canGenerate:false,children:childrenOf(input.root,input.path)})
      if(existing){
        let live:ReturnType<typeof index.get>|undefined
        try{live=index.get(existing.docId)}catch{}
        if(live){
          if(live.root.id===input.root&&parent(live.meta.path)===input.path)return result(existing.docId)
          fail(409,'INDEX_MOVED','原目录索引仍存在于其他位置，未重新生成。')
        }
        // The old path is not proof of deletion. Only a detached, absent file
        // with no pending transaction permits an explicit, fresh generation.
        const witness=index.witnessOf(existing.docId)
        if(!witness||witness.detached!==1||journal.blocked.has(existing.docId)||await statIf(witness.filename))
          fail(409,'INDEX_MISSING','原索引身份尚未确认，未重新生成。')
      }
      if(await statIf(target))fail(409,'INDEX_OCCUPIED','存在同名文件，未覆盖或认领。')
      index.pathId(f.root,target)
      const key=await index.pathProbe(f.root)(target),docId=index.baseId(key)
      protectTarget(input.root,wanted,key,docId)
      return locks.reserve([docId],async()=>{
      if(cfg.lan&&allows(await (lan??=new LanPolicy(cfg.lan.sharesFile)).read(),input.root,wanted))
        fail(409,'SHARED','此路径已开放读取，请先调整局域网共享范围。')
      await access(f.dir,constants.W_OK)
      if((await getFolder(input.root,input.path)).id!==f.id)fail(409,'DIRECTORY_CHANGED','目录身份已变化。')
      const token=randomUUID(),bytes=Buffer.from(generatedMarkdown(token,title,childrenOf(input.root,input.path)))
      if(bytes.length>cfg.ui.maxFileMiB*1048576)fail(413,'SIZE','目录索引超过文件大小限制。')
      // A watcher can run after exclusive creation but before SQLite ownership
      // is committed. Keep the generated path out of all ordinary editor/
      // visitor routes until the complete identity has been recorded.
      index.pauseIdentity(key)
      let disk:Awaited<ReturnType<typeof stableRead>>
      try{
        try{await durableCreate(target,bytes)}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')fail(409,'INDEX_OCCUPIED','目标文件已存在，未覆盖。');throw e}
        if((await getFolder(input.root,input.path)).id!==f.id)fail(409,'DIRECTORY_CHANGED','目录生成期间移动，请核对文件。')
        disk=await stableRead(f.root.path,target,cfg.ui.maxFileMiB*1048576,f.rootIdentity,index.checkResolvedDocument)
        if(disk.large||!disk.bytes.equals(bytes))fail(409,'DIRECTORY_CHANGED','索引在生成期间被修改。')
        journal.addGeneratedIndex({folderId:f.id,docId,rootId:input.root,token,active:1,digest:hash(bytes)},existing)
      }finally{index.resumeIdentity(key,target)}
      // This runs in the same JS turn as resume; the native witness is ready
      // before another catalog callback can publish the file or follow a rename.
      index.rememberPath({meta:{docId,rootId:input.root,path:wanted,access:'edit',mtimeNs:String(disk.stat.mtimeNs),size:bytes.length},root:f.root,
        rootIdentity:f.rootIdentity,fileIdentity:identity(disk.stat),birthtimeNs:String(disk.stat.birthtimeNs),filename:target,pathKey:key},disk.stat)
      for(const c of childrenOf(input.root,input.path))if(c.docId&&!index.witnessOf(c.docId))index.rememberPath(index.get(c.docId))
      await index.reconcile()
      return result(docId)
      })
    }))
  }

  async function inspect(binding:GeneratedIndexBinding,rel:string){
    const {index}=files.directoryContext(),f=await getFolder(binding.rootId,rel)
    if(f.id!==binding.folderId||!reliable(f.stat))fail(409,'DIRECTORY_CHANGED','目录身份未确认。')
    const item=index.get(binding.docId)
    if(item.root.id!==binding.rootId||parent(item.meta.path)!==rel)fail(409,'INDEX_MOVED','目录索引不在原目录。')
    const title=path.basename(f.dir)||f.root.id,wanted=join(rel,title+'.md'),body=await files.readGeneratedIndex(binding.docId)
    if(body.access!=='edit'||!validGeneratedMarkdown(binding.token,body.text)||(hash(body.text)!==binding.digest&&hash(body.text)!==binding.preparedDigest))fail(409,'INDEX_EDITED','索引已由外部修改或仍待确认；未覆盖。')
    if(!validName(path.basename(wanted)))fail(403,'EXCLUDED','索引目标名称无效。')
    return {f,item,wanted,body,children:childrenOf(binding.rootId,rel),title}
  }
  // A parent rename must not overwrite a different Markdown file. The old
  // manifest is verified before moving, then checked again before any edit.
  async function alignName(binding:GeneratedIndexBinding,v:Awaited<ReturnType<typeof inspect>>){
    if(v.item.meta.path===v.wanted)return
    const {index,journal}=files.directoryContext(),before=v.item.filename,after=path.join(v.f.root.path,v.wanted)
    if(await files.pathFor(binding.docId)!==before||(await getFolder(binding.rootId,parent(v.wanted))).id!==binding.folderId)fail(409,'DIRECTORY_CHANGED','索引身份变化。')
    const probe=index.pathProbe(v.f.root),from=await probe(before),to=await probe(after)
    if(from===to&&process.platform==='win32'){
      const dest=await lstat(after,{bigint:true}),orig=await lstat(before,{bigint:true})
      if(dest.nlink!==1n||orig.nlink!==1n||identity(dest)!==identity(orig)||identity(orig)!==v.item.fileIdentity)fail(409,'INDEX_OCCUPIED','目标名称被占用。')
      await rename(before,after);await index.reconcile();return
    }
    protectTarget(binding.rootId,v.wanted,to,index.baseId(to))
    if(await statIf(after))fail(409,'INDEX_OCCUPIED','同名文件已存在，未覆盖。')
    const initial=await lstat(before,{bigint:true})
    if(initial.isSymbolicLink()||initial.nlink!==1n||identity(initial)!==v.item.fileIdentity)fail(409,'DIRECTORY_CHANGED','索引文件身份变化。')
    index.pauseIdentity(from);index.pauseIdentity(to)
    try{
      await link(before,after)
      try{
        const a=await lstat(before,{bigint:true}),b=await lstat(after,{bigint:true})
        if(identity(a)!==identity(initial)||identity(b)!==identity(initial))fail(409,'DIRECTORY_CHANGED','索引移动未确认。')
        await unlink(before)
      }catch(e){
        // Remove only our verified second hard link. Never unlink an external
        // replacement if the original path changed during the failed attempt.
        const a=await lstat(before,{bigint:true}).catch(()=>undefined),b=await lstat(after,{bigint:true}).catch(()=>undefined)
        if(a&&b&&identity(a)===identity(initial)&&identity(b)===identity(initial)&&a.nlink>1n)
          await unlink(after).catch(()=>{})
        throw e
      }
      journal.moveIdentities([{from,to,doc:binding.docId}]);index.syncIdentities(journal.aliases(),journal.recycled())
    }finally{index.resumeIdentity(from,before);index.resumeIdentity(to,after)}
    await index.reconcile()
  }

  async function synchronize(binding:GeneratedIndexBinding,rel:string){
    return locks.run('generated-index:'+binding.folderId,()=>locks.run(binding.docId,()=>locks.reserve([binding.docId],async()=>{
      let v=await inspect(binding,rel)
      const desired=generatedMarkdown(binding.token,v.title,v.children)
      if(v.item.meta.path!==v.wanted){
        await files.libraryTask(async()=>{const next=await inspect(binding,rel);if(next.body.baseRev!==v.body.baseRev)fail(409,'DIRECTORY_CHANGED','索引发生外部变化。');await alignName(binding,next)})
        const moved=await inspect(binding,rel)
        if(moved.body.baseRev!==v.body.baseRev||JSON.stringify(moved.children)!==JSON.stringify(v.children))fail(409,'DIRECTORY_CHANGED','索引或目录内容已变化。')
        v=moved
      }
      const {index,journal}=files.directoryContext()
      const observed=hash(v.body.text)
      if(binding.preparedDigest!==null&&binding.preparedDigest!==undefined)journal.confirmGeneratedIndex(binding.docId,observed)
      if(v.body.text!==desired){
        for(const c of v.children)if(c.docId&&!index.witnessOf(c.docId))index.rememberPath(index.get(c.docId))
        const next=hash(desired);journal.prepareGeneratedIndex(binding.docId,next)
        const result=await files.saveGeneratedIndex(binding.docId,{baseRev:v.body.baseRev,requestId:randomUUID(),branch:'generated-index',editSeq:1,text:desired},()=>{
          if(files.directoryContext().journal.generatedIndex(binding.folderId)?.docId!==binding.docId)fail(409,'DIRECTORY_CHANGED','索引绑定已变化。')
        })
        if('pending' in result)fail(423,'PENDING','索引更新待确认。')
        journal.confirmGeneratedIndex(binding.docId,next)
      }
    })))
  }

  // Rebind only a provably identical pending ReplaceFile transaction when the
  // physical parent moved. Both completed and uncommitted staging races use
  // the normal journal's recovery, not a new write of old bytes.
  async function recoverMoved(binding:GeneratedIndexBinding,rel:string){
    await locks.run('generated-index:'+binding.folderId,()=>files.libraryTask(async(index,journal)=>{
      const transactions=journal.pending().filter(p=>p.doc===binding.docId)
      if(transactions.length!==1)return
      const p=transactions[0],w=index.witnessOf(binding.docId),f=await getFolder(binding.rootId,rel)
      if(!w||w.detached||!w.birthtimeNs||w.birthtimeNs==='0'||f.id!==binding.folderId||f.root.access!=='edit'||!p.candidateStored)return
      const target=path.join(f.dir,path.basename(w.filename))
      if(norm(target)===norm(w.filename)||!validName(path.basename(target))||index.baseId(w.pathKey)!==binding.docId)return
      const to=await index.pathProbe(f.root)(target),dest=index.baseId(to)
      if(to===w.pathKey||dest===binding.docId)return
      protectTarget(binding.rootId,join(rel,path.basename(w.filename)),to,dest)
      await locks.reserve([dest],async()=>{
        const bak=path.join(f.dir,'.localmd-'+p.token+'.bak'),tmp=path.join(f.dir,'.localmd-'+p.token+'.tmp'),max=cfg.ui.maxFileMiB*1048576
        const live=await stableRead(f.root.path,target,max,undefined,index.checkResolvedDocument)
        const valid=(d:typeof live)=>{const text=normalized(d.bytes),digest=hash(text);return !d.large&&validGeneratedMarkdown(binding.token,text)&&(digest===binding.digest||digest===binding.preparedDigest)}
        const unchanged=(d:typeof live)=>d.baseRev===p.baseRev&&hash(d.bytes)===p.previous&&identity(d.stat)===w.fileIdentity&&String(d.stat.birthtimeNs)===w.birthtimeNs
        if(!valid(live))return
        const observed=new Map<string,typeof live>([[target,live]])
        let noBackup=false
        if(await statIf(bak)){
          const old=await stableRead(f.root.path,bak,max)
          if(!valid(old)||!unchanged(old)||hash(live.bytes)!==p.candidate)return
          observed.set(bak,old)
        }else{
          if(!unchanged(live)||!await statIf(tmp))return
          const staged=await stableRead(f.root.path,tmp,max)
          if(!valid(staged)||hash(staged.bytes)!==p.candidate)return
          observed.set(tmp,staged);noBackup=true
        }
        for(const [filename,disk] of observed){
          const current=await lstat(filename,{bigint:true})
          if(identity(current)!==identity(disk.stat)||current.ctimeNs!==disk.stat.ctimeNs||current.mtimeNs!==disk.stat.mtimeNs)return
        }
        if(noBackup&&await statIf(bak))return
        if((await getFolder(binding.rootId,rel)).id!==binding.folderId)return
        journal.moveIdentities([{from:w.pathKey,to,doc:binding.docId}]);index.syncIdentities(journal.aliases(),journal.recycled())
        await index.reconcile()
        if(index.get(binding.docId).filename===target)await files.finishGeneratedRecovery(p)
      })
    }))
  }

  function retry(){
    if(stopped||retryTimer||retries>=3)return
    retryTimer=setTimeout(()=>{retryTimer=undefined;schedule(true)},[500,1400,3200][retries++]);retryTimer.unref()
  }
  async function reconcile(force=false){
    const {index,journal}=files.directoryContext()
    if(!journal.generatedIndexDocs.size||(!force&&files.directoryGeneration===generation))return
    if(files.directoryGeneration!==generation)retries=0
    generation=files.directoryGeneration
    const cat=index.list(),folderPaths=new Map<string,string>(),groups=new Map<string,string[]>()
    for(const root of cat.roots)if(root.online&&root.folderId)folderPaths.set(root.folderId,'')
    for(const folder of cat.folders)if(folder.folderId)folderPaths.set(folder.folderId,folder.path)
    for(const entry of [...cat.docs,...cat.folders]){
      const key=entry.rootId+'\0'+parent(entry.path)
      const group=groups.get(key)??[]
      group.push(entry.path+('docId' in entry?'#'+entry.docId:'/'+entry.folderId));groups.set(key,group)
    }
    const order=journal.preferences()?.order??{}
    for(const binding of journal.generatedIndexes()){
      if(stopped)break
      const rel=folderPaths.get(binding.folderId)
      if(rel===undefined)continue // offline or removed folder; never create
      const current=cat.docs.find(d=>d.docId===binding.docId);
      const mark=JSON.stringify([rel,current?.mtimeNs,current?.size,groups.get(binding.rootId+'\0'+rel)?.sort(),order['in:'+binding.rootId+(rel?'/'+rel:'')]])
      if(signatures.get(binding.folderId)===mark&&!journal.blocked.has(binding.docId))continue
      try{
        if(journal.blocked.has(binding.docId))await recoverMoved(binding,rel)
        await synchronize(binding,rel);signatures.set(binding.folderId,mark);files.reportGeneratedIssue(binding.docId)
      }catch(e){
        const code=(e as {code?:string}).code??''
        if(['INDEX_EDITED','INDEX_OCCUPIED','INDEX_MOVED'].includes(code))files.reportGeneratedIssue(binding.docId,(e as Error).message)
        if(transient.has(code))retry()
      }
    }
  }
  function schedule(force=false){
    if(stopped||!files.directoryContext().journal?.generatedIndexDocs.size)return
    if(sweep){pending=true;return}
    if(timer||(!force&&generation===files.directoryGeneration))return
    timer=setTimeout(()=>{timer=undefined;sweep=reconcile(force).catch(()=>{}).finally(()=>{sweep=undefined;if(pending){pending=false;schedule(true)}})},350)
    timer.unref()
  }
  files.watchGeneratedIndexes(schedule)
  app.addHook('onReady',async()=>schedule())
  app.addHook('onClose',async()=>{stopped=true;clearTimeout(timer);clearTimeout(retryTimer);await sweep})
  app.post('/api/library/directory-page',async req=>{
    const input=request.parse(req.body)
    try{const result=await generate(input);schedule(true);return result}catch(e){if((e as {statusCode?:number}).statusCode)throw e;return fileError(e)}
  })
  return {schedule:()=>schedule(true)}
}
