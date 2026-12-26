import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {access,constants,lstat,link,rename,unlink} from 'node:fs/promises'
import {lstatSync,realpathSync,type BigIntStats} from 'node:fs'
import type {FastifyInstance} from 'fastify'
import {z} from 'zod'
import type {Config} from './config.js'
import type {Storage} from './storage.js'
import type {Leases} from './leases.js'
import {LanPolicy,allows} from './lan-policy.js'
import {directoryIdentity,type Entry} from './storage/catalog.js'
import type {GeneratedIndexBinding} from './storage/journal.js'
import {checkRoot,durableCreate,fail,fileError,hash,stableRead,identity,norm,validName} from './storage/files.js'
import {generatedMarkdown,validGeneratedMarkdown,type IndexChild} from './storage/generated-index-markdown.js'

const request=z.strictObject({root:z.string().min(1).max(64),path:z.string().max(4096),folderId:z.string().regex(/^[0-9a-f]{32}$/)})
type Root=Config['roots'][number]
type Address=z.infer<typeof request>
type Folder={rootId:string;path:string;folderId?:string}
type Group={folders:Folder[];docs:Entry[]}
type Tree={groups:Map<string,Group>;folders:Map<string,Address>;docs:Map<string,Entry>}
const scoped=(root:string,rel:string)=>root+'\0'+rel
type Failure={root:string;path:string;code:string;message:string}
type Summary={createdCount:number;updatedCount:number;skippedCount:number;failedCount:number;conflictCount:number;failures:Failure[];failuresTruncated:boolean;complete:boolean}
const summary=():Summary=>({createdCount:0,updatedCount:0,skippedCount:0,failedCount:0,conflictCount:0,failures:[],failuresTruncated:false,complete:true})
const conflicts=new Set(['INDEX_OCCUPIED','INDEX_MOVED','INDEX_MISSING','INDEX_EDITED','SHARED','PATH_IDENTITY_CONFLICT','DIRECTORY_CHANGED'])
function recordFailure(out:Summary,root:string,rel:string,error:unknown){
  const e=error as {statusCode?:number;code?:string;message?:string}
  const code=e.statusCode&&e.code?e.code:'FILE_ERROR'
  out.failedCount++;if(conflicts.has(code))out.conflictCount++
  if(out.failures.length<50)out.failures.push({root,path:rel,code,message:e.statusCode?String(e.message??code).slice(0,300):'文件操作失败，请核对目录与权限。'})
  else out.failuresTruncated=true
  out.complete=false
}
const parent=(relative:string)=>relative.includes('/')?relative.slice(0,relative.lastIndexOf('/')):''
const join=(a:string,b:string)=>a?a+'/'+b:b
const collator=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'})
// Distinct legal names can have equal collation weights (02.md/2.md,
// A.md/Á.md). Raw tie-breaking makes sidebar and generated order independent
// of discovery order or modification time.
const compare=(a:string,b:string)=>collator.compare(a,b)||(a<b?-1:a>b?1:0)
const reliable=(s:BigIntStats)=>s.ino!==0n&&s.birthtimeNs>0n
const witness=(s:BigIntStats)=>[identity(s),s.birthtimeNs,s.ctimeNs,s.mtimeNs,s.size,s.mode,s.nlink].join(':')
async function statIf(file:string){try{return await lstat(file,{bigint:true})}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}}
const normalized=(bytes:Buffer)=>bytes.toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')

export function registerGeneratedIndexes(app:FastifyInstance,cfg:Config,files:Storage,locks:Leases){
  let stopped=false,timer:NodeJS.Timeout|undefined,retryTimer:NodeJS.Timeout|undefined,sweep:Promise<void>|undefined
  let pending=false,generation='',retries=0,explicitBusy=false
  const signatures=new Map<string,string>()
  const activeSyncs=new Map<string,Promise<boolean>>()
  const transient=new Set(['BUSY','EBUSY','EPERM','EACCES','PENDING','CONFLICT','IDENTITY_RECHECK','DIRECTORY_CHANGED','FILE_MOVING','NOT_FOUND','FORBIDDEN','INDEX_MEMBERS_PENDING'])
  let lan:LanPolicy|undefined
  // Only the last verified live index of that physical child directory may
  // become a file link. Unmaterialized, moved, invalid or conflicted indexes
  // fall back to the actual directory link.
  const verifiedTargets=new Map<string,{docId:string;path:string;stamp:string}>()
  function snapshot():Tree{
    const {index}=files.directoryContext(),cat=index.list()
    const groups=new Map<string,Group>(),folders=new Map<string,Address>()
    const group=(root:string,rel:string)=>{const key=scoped(root,rel),old=groups.get(key);if(old)return old;const next:Group={folders:[],docs:[]};groups.set(key,next);return next}
    for(const root of cat.roots)if(root.online&&root.folderId){folders.set(root.folderId,{root:root.id,path:'',folderId:root.folderId})}
    for(const folder of cat.folders){
      group(folder.rootId,parent(folder.path)).folders.push(folder)
      if(folder.folderId){folders.set(folder.folderId,{root:folder.rootId,path:folder.path,folderId:folder.folderId})}
    }
    for(const doc of cat.docs)group(doc.rootId,parent(doc.path)).docs.push(doc)
    return {groups,folders,docs:new Map(cat.docs.map(d=>[d.docId,d]))}
  }
  function rememberTarget(binding:GeneratedIndexBinding,itemPath:string,observed:BigIntStats){
    try{
      const current=files.directoryContext().index.get(binding.docId),disk=lstatSync(current.filename,{bigint:true})
      const dir=lstatSync(path.dirname(current.filename),{bigint:true})
      if(current.meta.path!==itemPath||!disk.isFile()||disk.isSymbolicLink()||disk.nlink!==1n||
         witness(disk)!==witness(observed)||!dir.isDirectory()||dir.isSymbolicLink()||
         directoryIdentity(binding.rootId,dir)!==binding.folderId)throw Error()
      verifiedTargets.set(binding.folderId,{docId:binding.docId,path:itemPath,stamp:witness(disk)})
    }catch{verifiedTargets.delete(binding.folderId);signatures.delete(binding.folderId)}
  }
  function childTarget(folder:Folder,name:string){
    if(!folder.folderId)return undefined
    const {journal,index}=files.directoryContext(),valid=verifiedTargets.get(folder.folderId)
    const binding=journal.generatedIndex(folder.folderId)
    if(!valid||!binding||valid.docId!==binding.docId||journal.blocked.has(binding.docId))return undefined
    try{
      const live=index.get(binding.docId)
      if(live.root.id!==folder.rootId||parent(live.meta.path)!==folder.path||live.meta.path!==valid.path)throw Error()
      // Verify the direct linked child on disk, not every file in the library.
      // A namesake appearing before the watcher catches a move is not the
      // previously verified generated document, and must not be linked.
      const disk=lstatSync(live.filename,{bigint:true}),dir=lstatSync(path.dirname(live.filename),{bigint:true})
      if(!disk.isFile()||disk.isSymbolicLink()||disk.nlink!==1n||witness(disk)!==valid.stamp||
         !dir.isDirectory()||dir.isSymbolicLink()||directoryIdentity(folder.rootId,dir)!==folder.folderId)throw Error()
      return name+'/'+path.posix.basename(live.meta.path)
    }catch{
      verifiedTargets.delete(folder.folderId);signatures.delete(folder.folderId);schedule(true)
      return undefined
    }
  }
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
  function childrenOf(rootId:string,rel:string,tree?:Tree){
    const {index,journal}=files.directoryContext(),data=tree?tree.groups.get(scoped(rootId,rel))??{docs:[],folders:[]}:index.directoryChildren(rootId,rel),children:IndexChild[]=[]
    for(const folder of data.folders){
      const name=path.posix.basename(folder.path),target=childTarget(folder,name)
      children.push({id:'d:'+(folder.folderId??folder.path),kind:'folder',name,path:folder.path,...(target?{target}:{})})
    }
    for(const doc of data.docs)if(!files.managedIndex(doc.docId))children.push({id:'f:'+doc.docId,docId:doc.docId,kind:'doc',name:path.posix.basename(doc.path),path:doc.path})
    children.sort((a,b)=>a.kind===b.kind?compare(a.name,b.name):a.kind==='folder'?-1:1)
    const order=journal.preferences()?.order?.['in:'+rootId+(rel?'/'+rel:'')]??[]
    const ranks=new Map(order.map((id:string,i:number)=>[id,i]))
    const rank=(c:IndexChild)=>ranks.get(c.kind==='doc'?c.id:'d:'+rootId+'/'+c.path)??order.length
    children.sort((a,b)=>rank(a)-rank(b))
    return children
  }

  function requireFolderWitness(rootId:string,dir:string,folderId:string){
    const observed=lstatSync(dir,{bigint:true})
    if(!observed.isDirectory()||observed.isSymbolicLink()||directoryIdentity(rootId,observed)!==folderId||norm(realpathSync(dir))!==norm(dir))
      fail(409,'DIRECTORY_CHANGED','目录身份已变化。')
  }

  async function requireMatchingChildren(rootId:string,rel:string,folderId:string,tree?:Tree,ownDocId?:string){
    const {index}=files.directoryContext()
    const before=await getFolder(rootId,rel)
    if(before.id!==folderId)fail(409,'DIRECTORY_CHANGED','目录身份已变化。')
    const members=tree?tree.groups.get(scoped(rootId,rel))??{docs:[],folders:[]}:index.directoryChildren(rootId,rel)
    let matches=false
    try{
      matches=await index.directoryMembersMatch(rootId,rel,members,ownDocId)
    }catch(e){
      if(!['ENOENT','ENOTDIR','EACCES','EPERM','EBUSY'].includes((e as NodeJS.ErrnoException).code??''))throw e
    }
    // Even two empty directories have distinct physical identities. Recheck
    // the entire authorized path after the asynchronous member observation,
    // before creating or replacing an index in a possibly reused pathname.
    const after=await getFolder(rootId,rel)
    if(after.id!==folderId||after.rootIdentity!==before.rootIdentity||after.dir!==before.dir)
      fail(409,'DIRECTORY_CHANGED','目录身份已变化。')
    if(!matches)fail(409,'INDEX_MEMBERS_PENDING','目录结构正在同步，请稍后重试。')
  }

  function protectTarget(rootId:string,wanted:string,key:string,docId:string){
    const {journal,index}=files.directoryContext()
    if(journal.recycled().some(r=>r.root===rootId&&(r.pathKey===key||norm(r.original)===norm(wanted)))||
       journal.history(docId).length||journal.drafts(docId).length||journal.generatedIndexDocs.has(docId)||
       journal.legacyPrivateDirectoryDocs.has(docId)||journal.blocked.has(docId)||index.witnessOf(docId)||
       journal.preferences()?.favorites?.includes(docId)||journal.preferences()?.tabs?.includes(docId))
      fail(409,'INDEX_OCCUPIED','目标名称有其他文件或历史记录，未覆盖。')
  }
  async function planCreation(input:Address,tree:Tree){
    const {index,journal}=files.directoryContext(),f=await getFolder(input.root,input.path)
    const canonical=tree.folders.get(input.folderId)
    if(f.id!==input.folderId||!canonical||canonical.root!==input.root||canonical.path!==input.path)
      fail(409,'DIRECTORY_CHANGED','目录身份或名称已变化，请刷新后重试。')
    if(!reliable(f.stat))fail(403,'READ_ONLY','无法验证目录物理身份。')
    const title=path.basename(f.dir)||f.root.id,name=title+'.md'
    if(!validName(name)||!cfg.scan.extensions.some(x=>x.toLowerCase()==='.md'))fail(403,'EXCLUDED','同名 Markdown 不在文库扫描范围。')
    const wanted=join(input.path,name),target=path.join(f.dir,name),existing=journal.generatedIndex(f.id)
    if(existing){
      let live:ReturnType<typeof index.get>|undefined
      try{live=index.get(existing.docId)}catch{}
      if(live){
        if(live.root.id!==input.root||parent(live.meta.path)!==input.path)
          fail(409,'INDEX_MOVED','原目录索引仍存在于其他位置，未重新生成。')
        // Stopping recursion is allowed only at an existing verified binding,
        // never merely at a matching filename or old SQLite row.
        const verified=await inspect(existing,input.path,tree,true)
        rememberTarget(existing,verified.item.meta.path,verified.disk)
        return {kind:'existing' as const,binding:existing,f,title}
      }
      const witness=index.witnessOf(existing.docId)
      if(!witness||witness.detached!==1||journal.blocked.has(existing.docId)||await statIf(witness.filename))
        fail(409,'INDEX_MISSING','原索引身份尚未确认，未重新生成。')
    }
    if(f.root.access!=='edit'||!(f.stat.mode&0o222n)||!journal.writable)fail(403,'READ_ONLY','目录不可写。')
    if(await statIf(target))fail(409,'INDEX_OCCUPIED','存在同名文件，未覆盖或认领。')
    index.pathId(f.root,target)
    const key=await index.pathProbe(f.root)(target),docId=index.baseId(key)
    protectTarget(input.root,wanted,key,docId)
    if(cfg.lan&&allows(await (lan??=new LanPolicy(cfg.lan.sharesFile)).read(),input.root,wanted))
      fail(409,'SHARED','此路径已开放读取，请先调整局域网共享范围。')
    await access(f.dir,constants.W_OK)
    return {kind:'new' as const,f,title,wanted,target,key,docId,existing}
  }
  async function generateOne(input:Address,tree:Tree){
    return locks.run('generated-index:'+input.folderId,()=>files.libraryTask(async(index,journal)=>{
      const plan=await planCreation(input,tree)
      if(plan.kind==='existing')return {docId:plan.binding.docId,created:false}
      const {f,title,wanted,target,key,docId,existing}=plan
      return locks.reserve([docId],async()=>{
        await requireMatchingChildren(input.root,input.path,f.id,tree)
        const token=randomUUID(),bytes=Buffer.from(generatedMarkdown(token,title,childrenOf(input.root,input.path,tree)))
        if(bytes.length>cfg.ui.maxFileMiB*1048576)fail(413,'SIZE','目录索引超过文件大小限制。')
        requireFolderWitness(input.root,f.dir,f.id)
        index.pauseIdentity(key)
        let disk:Awaited<ReturnType<typeof stableRead>>
        try{
          try{await durableCreate(target,bytes)}catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')fail(409,'INDEX_OCCUPIED','目标文件已存在，未覆盖。');throw e}
          if((await getFolder(input.root,input.path)).id!==f.id)fail(409,'DIRECTORY_CHANGED','目录生成期间移动，请核对文件。')
          disk=await stableRead(f.root.path,target,cfg.ui.maxFileMiB*1048576,f.rootIdentity,index.checkResolvedDocument)
          if(disk.large||!disk.bytes.equals(bytes))fail(409,'DIRECTORY_CHANGED','索引在生成期间被修改。')
          journal.addGeneratedIndex({folderId:f.id,docId,rootId:input.root,token,active:1,digest:hash(bytes)},existing)
        }finally{index.resumeIdentity(key,target)}
        const item={meta:{docId,rootId:input.root,path:wanted,access:'edit' as const,mtimeNs:String(disk.stat.mtimeNs),size:bytes.length},root:f.root,
          rootIdentity:f.rootIdentity,fileIdentity:identity(disk.stat),birthtimeNs:String(disk.stat.birthtimeNs),ctimeNs:String(disk.stat.ctimeNs),filename:target,pathKey:key}
        index.rememberPath(item,disk.stat)
        for(const c of childrenOf(input.root,input.path,tree))if(c.docId&&!index.witnessOf(c.docId)){try{index.rememberPath(index.get(c.docId))}catch{}}
        // Publish only this short, verified mutation. A recursive request must
        // not perform a complete corpus rescan for every directory.
        await index.touched(item)
        if(index.get(docId).filename!==target)fail(409,'DIRECTORY_CHANGED','索引已生成但位置随后变化，请核对。')
        rememberTarget(journal.generatedIndex(f.id)!,wanted,disk.stat)
        return {docId,created:true}
      })
    }))
  }

  async function inspect(binding:GeneratedIndexBinding,rel:string,tree?:Tree,readOnlyOk=false){
    const {index,journal}=files.directoryContext(),f=await getFolder(binding.rootId,rel)
    if(f.id!==binding.folderId||!reliable(f.stat))fail(409,'DIRECTORY_CHANGED','目录身份未确认。')
    const item=index.get(binding.docId)
    if(item.root.id!==binding.rootId||parent(item.meta.path)!==rel)fail(409,'INDEX_MOVED','目录索引不在原目录。')
    const title=path.basename(f.dir)||f.root.id,wanted=join(rel,title+'.md'),before=await lstat(item.filename,{bigint:true})
    const body=await files.readGeneratedIndex(binding.docId),disk=await lstat(item.filename,{bigint:true})
    if(witness(before)!==witness(disk)||index.get(binding.docId).filename!==item.filename||
       !disk.isFile()||disk.isSymbolicLink()||disk.nlink!==1n||(await getFolder(binding.rootId,rel)).id!==binding.folderId)
      fail(409,'DIRECTORY_CHANGED','索引验证期间发生移动或修改。')
    if(journal.blocked.has(binding.docId))fail(423,'PENDING','索引保存仍待确认。')
    if(!validGeneratedMarkdown(binding.token,body.text)||(hash(body.text)!==binding.digest&&hash(body.text)!==binding.preparedDigest))fail(409,'INDEX_EDITED','索引已由外部修改；未覆盖。')
    if(!readOnlyOk&&body.access!=='edit')fail(403,'READ_ONLY','索引只读，未修改。')
    if(!validName(path.basename(wanted)))fail(403,'EXCLUDED','索引目标名称无效。')
    return {f,item,wanted,body,disk,children:childrenOf(binding.rootId,rel,tree),title}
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

  async function synchronize(binding:GeneratedIndexBinding,rel:string,tree?:Tree){
    const task=locks.run('generated-index:'+binding.folderId,()=>locks.run(binding.docId,()=>locks.reserve([binding.docId],async()=>{
      let v=await inspect(binding,rel,tree,true)
      let changed=false
      const desired=generatedMarkdown(binding.token,v.title,v.children)
      if((v.item.meta.path!==v.wanted||v.body.text!==desired)&&v.body.access!=='edit')fail(403,'READ_ONLY','索引只读，未修改。')
      if(v.item.meta.path!==v.wanted){
        await files.libraryTask(async()=>{const next=await inspect(binding,rel,tree);if(next.body.baseRev!==v.body.baseRev)fail(409,'DIRECTORY_CHANGED','索引发生外部变化。');await alignName(binding,next)})
        const moved=await inspect(binding,rel,tree)
        if(moved.body.baseRev!==v.body.baseRev||JSON.stringify(moved.children)!==JSON.stringify(v.children))fail(409,'DIRECTORY_CHANGED','索引或目录内容已变化。')
        v=moved;changed=true
      }
      const {index,journal}=files.directoryContext()
      const observed=hash(v.body.text)
      if(binding.preparedDigest!==null&&binding.preparedDigest!==undefined)journal.confirmGeneratedIndex(binding.docId,observed)
      if(v.body.text!==desired){
        await requireMatchingChildren(binding.rootId,rel,binding.folderId,tree,binding.docId)
        // The direct folder can be unchanged while the child's index inside
        // it is physically replaced. Never publish a .md link calculated
        // before the asynchronous member check (nor while waiting to commit).
        const checkLinks=()=>{
          requireFolderWitness(binding.rootId,v.f.dir,binding.folderId)
          if(generatedMarkdown(binding.token,v.title,childrenOf(binding.rootId,rel,tree))!==desired)
            fail(409,'INDEX_MEMBERS_PENDING','目录结构正在同步，请稍后重试。')
        }
        checkLinks()
        for(const c of v.children)if(c.docId&&!index.witnessOf(c.docId)){try{index.rememberPath(index.get(c.docId))}catch{}}
        const next=hash(desired);journal.prepareGeneratedIndex(binding.docId,next)
        const result=await files.saveGeneratedIndex(binding.docId,{baseRev:v.body.baseRev,requestId:randomUUID(),branch:'generated-index',editSeq:1,text:desired},()=>{
          if(files.directoryContext().journal.generatedIndex(binding.folderId)?.docId!==binding.docId)fail(409,'DIRECTORY_CHANGED','索引绑定已变化。')
          checkLinks()
        })
        if('pending' in result)fail(423,'PENDING','索引更新待确认。')
        journal.confirmGeneratedIndex(binding.docId,next);changed=true
        v=await inspect(binding,rel,tree,true)
      }
      rememberTarget(binding,v.wanted,v.disk)
      return changed
    })))
    activeSyncs.set(binding.docId,task)
    try{return await task}finally{if(activeSyncs.get(binding.docId)===task)activeSyncs.delete(binding.docId)}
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
  function reportProblem(binding:GeneratedIndexBinding|undefined,error:unknown){
    if(!binding)return
    const e=error as {code?:string;message?:string}
    // A delayed member snapshot does not make a previously verified index
    // file invalid. Keep its parent link if childTarget still verifies that
    // exact physical file and directory; other failures revoke the cache.
    if(e.code!=='INDEX_MEMBERS_PENDING')verifiedTargets.delete(binding.folderId)
    signatures.delete(binding.folderId)
    if(['INDEX_EDITED','INDEX_OCCUPIED','INDEX_MOVED','INDEX_MISSING','READ_ONLY'].includes(e.code??''))
      files.reportGeneratedIssue(binding.docId,e.message)
  }
  async function reconcile(force=false){
    const {journal,index}=files.directoryContext()
    if(!journal.generatedIndexDocs.size||(!force&&files.directoryGeneration===generation))return
    if(files.directoryGeneration!==generation)retries=0
    generation=files.directoryGeneration
    const tree=snapshot()
    // Direct child target availability is resolved after its own synchronization,
    // never by constructing a speculative same-name .md path.
    const active=journal.generatedIndexes().map(binding=>({binding,node:tree.folders.get(binding.folderId)}))
      .filter(row=>row.node!==undefined).sort((a,b)=>b.node!.path.split('/').length-a.node!.path.split('/').length||b.node!.path.length-a.node!.path.length)
    for(const {binding,node} of active){
      if(stopped)break
      const rel=node!.path,current=tree.docs.get(binding.docId)
      const links=childrenOf(binding.rootId,rel,tree)
      const mark=JSON.stringify([rel,current?.path,current?.mtimeNs,current?.size,index.nativeChangeStamp(binding.docId),links])
      if(signatures.get(binding.folderId)===mark&&verifiedTargets.get(binding.folderId)?.docId===binding.docId&&!journal.blocked.has(binding.docId))continue
      try{
        if(journal.blocked.has(binding.docId))await recoverMoved(binding,rel)
        await synchronize(binding,rel,tree);signatures.set(binding.folderId,mark);files.reportGeneratedIssue(binding.docId)
      }catch(e){
        reportProblem(binding,e)
        if(transient.has((e as {code?:string}).code??''))retry()
      }
    }
  }
  async function runExplicit<T>(operation:()=>Promise<T>){
    if(explicitBusy)fail(429,'INDEX_BUSY','已有目录索引任务正在进行，请稍后重试。')
    explicitBusy=true;clearTimeout(timer);timer=undefined
    try{
      await sweep
      // Only one full scan at explicit task start. Child publication updates
      // its own catalog entry immediately; queued watcher events are coalesced.
      await files.libraryTask(async index=>index.reconcile())
      return await operation()
    }finally{explicitBusy=false;pending=false;schedule(true)}
  }
  async function walk(input:Address,tree:Tree,out:Summary,visited:Set<string>,update:boolean,top=false){
    if(visited.has(input.folderId))return
    visited.add(input.folderId)
    const {journal}=files.directoryContext()
    let plan:Awaited<ReturnType<typeof planCreation>>
    try{
      const binding=journal.generatedIndex(input.folderId)
      if(binding&&journal.blocked.has(binding.docId))await recoverMoved(binding,input.path)
      plan=await planCreation(input,tree)
      if(plan.kind==='existing'&&!update){out.skippedCount++;return}
    }catch(e){
      reportProblem(journal.generatedIndex(input.folderId),e)
      if(top)throw e
      recordFailure(out,input.root,input.path,e);return
    }
    // The tree is the exact initial filtered catalog, rather than an unchecked
    // filesystem recursion. Every visited node is still validated physically.
    const folders=tree.groups.get(scoped(input.root,input.path))?.folders??[]
    for(const child of folders){
      if(stopped)break
      if(!child.folderId){recordFailure(out,child.rootId,child.path,Object.assign(new Error('无法确认子目录物理身份。'),{statusCode:409,code:'DIRECTORY_CHANGED'}));continue}
      await walk({root:child.rootId,path:child.path,folderId:child.folderId},tree,out,visited,update)
    }
    try{
      if(plan.kind==='existing'){
        if(await synchronize(plan.binding,input.path,tree))out.updatedCount++;else out.skippedCount++
        files.reportGeneratedIssue(plan.binding.docId)
      }else{
        const result=await generateOne(input,tree)
        if(result.created)out.createdCount++;else out.skippedCount++
      }
    }catch(e){reportProblem(journal.generatedIndex(input.folderId),e);recordFailure(out,input.root,input.path,e)}
  }
  function schedule(force=false){
    if(stopped||!files.directoryContext().journal?.generatedIndexDocs.size)return
    if(explicitBusy||sweep){pending=true;return}
    if(timer||(!force&&generation===files.directoryGeneration))return
    timer=setTimeout(()=>{timer=undefined;sweep=reconcile(force).catch(()=>{}).finally(()=>{sweep=undefined;if(pending){pending=false;schedule(true)}})},350)
    timer.unref()
  }
  files.watchGeneratedIndexes(schedule)
  app.addHook('onReady',async()=>schedule())
  app.addHook('onClose',async()=>{stopped=true;clearTimeout(timer);clearTimeout(retryTimer);await sweep})
  app.post('/api/library/directory-page',async req=>{
    const input=request.parse(req.body)
    try{
      return await runExplicit(async()=>{
        const tree=snapshot(),out=summary()
        await walk(input,tree,out,new Set(),false,true)
        const binding=files.directoryContext().journal.generatedIndex(input.folderId),verified=verifiedTargets.get(input.folderId)
        const generated=!!binding&&verified?.docId===binding.docId
        return {...out,root:input.root,path:input.path,folderId:input.folderId,title:input.path?path.posix.basename(input.path):path.basename(cfg.roots.find(r=>r.id===input.root)!.path),
          generated,canGenerate:!generated,...(generated?{indexDocId:binding!.docId}:{}),children:childrenOf(input.root,input.path,tree)}
      })
    }catch(e){if((e as {statusCode?:number}).statusCode)throw e;return fileError(e)}
  })
  app.post('/api/library/directory-indexes/update',async()=>{
    try{
      return await runExplicit(async()=>{
        const tree=snapshot(),out=summary(),visited=new Set<string>(),{journal,index}=files.directoryContext()
        const known=journal.generatedIndexes().flatMap(binding=>{
          const node=tree.folders.get(binding.folderId)
          if(node)return [node]
          const w=index.witnessOf(binding.docId),root=cfg.roots.find(r=>r.id===binding.rootId)
          const relative=w&&root?path.relative(root.path,path.dirname(w.filename)).split(path.sep).join('/'):''
          recordFailure(out,binding.rootId,relative,Object.assign(new Error('原管理目录不存在、未连接或身份尚未确认。'),{statusCode:409,code:'INDEX_MISSING'}))
          return []
        })
        const managed=new Set(known.map(n=>scoped(n.root,n.path)))
        const ancestors=known.filter(n=>{
          let p=n.path
          while(p){p=parent(p);if(managed.has(scoped(n.root,p)))return false}
          return true
        })
        for(const node of ancestors)await walk(node,tree,out,visited,true)
        // An invalid ancestor must not suppress another independently managed
        // descendant. Only its own already-authorized branch remains eligible.
        for(const node of known)if(!visited.has(node.folderId))await walk(node,tree,out,visited,true)
        return out
      })
    }catch(e){if((e as {statusCode?:number}).statusCode)throw e;return fileError(e)}
  })
  return {schedule:()=>schedule(true),pendingFor:(ids:string[])=>ids.flatMap(id=>{const task=activeSyncs.get(id);return task?[task]:[]})}
}
