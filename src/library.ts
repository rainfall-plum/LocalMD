import { directoryIdentity } from './storage/catalog.js'
import { registerGeneratedIndexes } from './generated-indexes.js'
import { SearchCache, regexWorker, searchHit } from './search.js'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import type { BigIntStats } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { link, lstat, mkdir, readdir, rename, unlink } from 'node:fs/promises'
import type { Config } from './config.js'
import type { Storage } from './storage.js'
import type { Leases } from './leases.js'
import type { DiagnosticLog } from './logging.js'
import { ExplorerPresentation } from './explorer-presentation.js'
import { revealFailure, revealFailureMessage } from './explorer-diagnostics.js'
import { LanPolicy, allows } from './lan-policy.js'
import { checkPath, checkRoot, durableCreate, fail, fileError, identity, inside, norm, stableRead, validName } from './storage/files.js'
import type { Hit } from './contracts.js'
import { createRecycleFiles, recyclePublicationUncertain, transferRecycleFile } from './storage/recycle.js'
import safeRegex from 'safe-regex2'

type BackupState = 'present' | 'missing' | 'unavailable' | 'busy'
const recycleToken = z.string().uuid()
const name=z.string().max(4096)
const order=z.record(name,z.array(name))
const prefs=z.strictObject({revision:z.number().int().nonnegative(),order,pinned:order.nullable(),
  pinnedAt:z.number().int(),favorites:z.array(name),tabs:z.array(name)})
const command=z.strictObject({
  action:z.enum(['create','folder','copy','move','rename','trash','restore','reveal']),
  root:name, source:name.optional(), target:name.optional(), template:name.optional(), token:recycleToken.optional(),
  presentationCheck:z.literal(true).optional(),
  expectedDocId:z.string().regex(/^[0-9a-f]{32}$/).optional(),
  expectedFolderId:z.string().regex(/^[0-9a-f]{32}$/).optional(),
  editor:z.strictObject({token:z.string().min(1).max(256),epoch:z.number().int().positive(),
    tabId:z.string().min(1).max(256),baseRev:z.string().min(1).max(512),branch:z.string().min(1).max(100),
    editSeq:z.number().int().nonnegative(),dirty:z.boolean()}).optional()
})
const query=z.strictObject({q:z.string().min(1).max(128),prefix:name,caseSensitive:z.boolean(),whole:z.boolean(),regex:z.boolean()})

function relative(value:string) {
  if(!value || !value.split('/').every(validName))fail(400,'NAME','请输入有效的相对路径，使用 / 分隔目录。')
  return value
}
async function available(file:string, message='目标已存在，请换一个名称。') {
  try { await lstat(file) } catch(e) {
    if((e as NodeJS.ErrnoException).code==='ENOENT')return
    throw e
  }
  fail(409,'EXISTS',message)
}
async function moveUnique(from:string,to:string,expectedNative?:string) {
  // Exclusive creation on the same volume. Never overwrite a concurrently created file.
  await link(from,to)
  if(expectedNative===undefined){
    try { await unlink(from) } catch(e) { await unlink(to).catch(()=>{}); throw e }
    return
  }
  // Open-document rename carries a checked physical witness. If an external
  // replacement races the link, do not unlink that replacement or bind its ID.
  try {
    const original=await lstat(from,{bigint:true}), linked=await lstat(to,{bigint:true})
    if(identity(original)!==expectedNative||identity(linked)!==expectedNative)
      fail(409,'SOURCE_CHANGED','源文件已变化，未确认重命名，请刷新后核对。')
    await unlink(from)
  } catch(e) {
    const original=await lstat(from,{bigint:true}).catch(()=>undefined), linked=await lstat(to,{bigint:true}).catch(()=>undefined)
    if(original&&linked&&identity(original)===identity(linked)&&original.nlink>1n)
      await unlink(to).catch(()=>{})
    throw e
  }
}

const directoryWitness=(stat:BigIntStats)=>identity(stat)+':'+stat.mtimeNs+':'+stat.ctimeNs

async function renameWindowsDirectory(from:string,to:string,verify:(budget:()=>void)=>Promise<void>) {
  const waits=[70,110,160]
  let deadline=0
  const busy=()=>fail(423,'RENAME_BUSY','Windows 暂时无法重命名目录（可能有文件正在被占用或无写入权限）。请关闭占用文件的程序后重试。')
  const budget=()=>{if(performance.now()>=deadline)busy()}
  for(let attempt=0;;attempt++){
    try {await rename(from,to);return}
    catch(error){
      if(!['EPERM','EACCES','EBUSY'].includes((error as NodeJS.ErrnoException).code??''))throw error
      if(attempt===waits.length)busy()
      deadline ||= performance.now()+580
      if(performance.now()+waits[attempt]!>=deadline)busy()
      await delay(waits[attempt]!)
      budget()
      // Native rename may have failed ambiguously. Retry only a witnessed,
      // unchanged source and a still-free destination, never a failed check
      // or a completed rename. No repeat traversal on ordinary success.
      await verify(budget)
      budget()
    }
  }
}

async function caseAlias(from:string,to:string) {
  // Both spellings must currently resolve to the same ordinary entry. Reject
  // exact destination entries (including a second spelling in a case-sensitive directory).
  const names=await readdir(path.dirname(from))
  if(!names.includes(path.basename(from)) || names.includes(path.basename(to)))return
  const current=await lstat(from,{bigint:true})
  if(current.isSymbolicLink() || !(current.isDirectory() || (current.isFile() && current.nlink===1n)))return
  const other=await lstat(to,{bigint:true}).catch((error:NodeJS.ErrnoException)=>{
    if(error.code!=='ENOENT')throw error
  })
  if(other && !other.isSymbolicLink() && identity(other)===identity(current))return identity(current)
}
// Never treat a spawned process as a confirmed foreground window. The
// short-lived helper checks the exact Shell folder, selection and HWND.
type RevealResult={opened:true;shown:true;foreground:boolean}
let pendingReveal:{target:string;select:boolean;result:Promise<RevealResult>;presentation?:ExplorerPresentation}|undefined
function openExplorer(target:string,select:boolean,requestedAt:number,log?:DiagnosticLog,ownerSession?:string):Promise<RevealResult|{confirm:string}> {
  // One short-lived Windows helper at a time. Double clicks share their result;
  // never let a second launch steal focus from a still-pending request.
  if(pendingReveal){
    if(pendingReveal.target===target && pendingReveal.select===select)return pendingReveal.result
    fail(429,'EXPLORER_BUSY','资源管理器正在定位上一个目标，请稍后再试。')
  }
  const presentation=ownerSession?new ExplorerPresentation(ownerSession,requestedAt):undefined
  const result=requestExplorer(target,select,requestedAt,log,presentation).finally(()=>{pendingReveal=undefined})
  pendingReveal={target,select,result,presentation}
  return presentation?Promise.race([presentation.challenge,result]):result
}
async function requestExplorer(target:string,select:boolean,requestedAt:number,log?:DiagnosticLog,presentation?:ExplorerPresentation):Promise<RevealResult> {
  if(process.platform!=='win32')fail(400,'SYSTEM','请复制路径后在本机文件管理器中打开。')
  if(!process.env.SystemRoot)fail(503,'EXPLORER_UNAVAILABLE','无法打开资源管理器，请复制路径后在本机打开。')
  const exe=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe')
  const code=await new Promise<number|null>(resolve=>{
    const child=spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-STA','-File',
      path.resolve('scripts/reveal-in-explorer.ps1'),'-Target',target,'-Mode',select?'select':'folder','-RequestUtcMs',String(requestedAt),...(presentation?['-ConfirmVisual']:[])],
      {windowsHide:true,shell:false,stdio:presentation?['pipe','pipe','ignore']:'ignore',timeout:8000})
    if(presentation && child.stdout && child.stdin){
      // One fixed message from the helper, no shell commands, paths or user input on stdin.
      child.stdin.on('error',()=>{})
      let prefix='';child.stdout.setEncoding('utf8');child.stdout.on('data',(data:string)=>{
        if(prefix.length>32)return
        prefix+=data
        if(/^CHECK\r?\n$/.test(prefix))presentation.request(ok=>child.stdin?.end(ok?'YES\n':'NO\n'))
      })
    }
    child.once('error',()=>resolve(-1)).once('exit',n=>resolve(n))
  })
  if(code===0||code===10)return {opened:true,shown:true,foreground:code===0}
  const failure=revealFailure(code)
  if(failure){
    log?.record('explorer.reveal-failed',{status:failure.status,reason:failure.reason})
    fail(failure.status,failure.code,revealFailureMessage(failure,select))
  }
  if(code===-1 || code===1 || code===13){
    // Preserve the original open operation if the optional Windows activation
    // helper is unavailable or fails *before* handing off to Explorer.
    const opened=await new Promise<boolean>(resolve=>{
      const child=spawn(path.join(process.env.SystemRoot!,'explorer.exe'),[(select?'/select,':'')+'"'+target+'"'],
        {windowsVerbatimArguments:true,windowsHide:false,stdio:'ignore',shell:false})
      child.once('error',()=>resolve(false)).once('spawn',()=>{child.unref();resolve(true)})
    })
    if(opened){
      const failure=revealFailure(code,true)!
      log?.record('explorer.reveal-failed',{status:failure.status,reason:failure.reason})
      fail(failure.status,failure.code,revealFailureMessage(failure,select))
    }
  }
  fail(503,'EXPLORER_UNAVAILABLE','无法打开资源管理器，请复制路径后在本机打开。')
}
export function registerLibrary(app:FastifyInstance,cfg:Config,files:Storage,locks:Leases,cookieName:string,logDir?:string,log?:DiagnosticLog) {
  const generatedIndexes=registerGeneratedIndexes(app,cfg,files,locks)
  let cache:SearchCache|undefined
  app.addHook('onClose',async()=>cache?.close())
  const templates=path.resolve('templates/zh-CN')
  const bin=createRecycleFiles(cfg.storage.stateDir)
  app.get('/api/library/settings',async()=>({value:files.preferences()}))
  app.put('/api/library/settings',async req=>{
    const {revision,...value}=prefs.parse(req.body)
    const managed=files.directoryContext().journal.generatedIndexDocs
    if(managed.size)for(const groups of [value.order,value.pinned])if(groups)for(const group of Object.keys(groups))
      groups[group]=groups[group].filter(k=>!(k.startsWith('f:')&&files.managedIndex(k.slice(2))))
    const result=files.savePreferences(revision,value)
    generatedIndexes.schedule()
    return result
  })
  app.get('/api/library/templates',async()=> (await readdir(templates,{withFileTypes:true}))
    .filter(e=>e.isFile() && e.name.endsWith('.md')).map(e=>e.name).sort())
  async function managedSizes(dir:string,re:RegExp) {
    const sizes=new Map<string,number>()
    try {
      await checkRoot(dir)
      for(const d of await readdir(dir,{withFileTypes:true})){
        const file=path.join(dir,d.name)
        if(d.isFile() && re.test(d.name)){
          const stat=await lstat(file)
          if(stat.isFile() && stat.nlink===1)sizes.set(d.name,stat.size)
        }else if(dir===cfg.storage.imageDir && d.isDirectory() && /^[a-f0-9]{2}$/.test(d.name)){
          for(const [name,size] of await managedSizes(file,re))sizes.set(name,size)
        }
      }
    }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
    return sizes
  }
  const images=()=>managedSizes(cfg.storage.imageDir,/^[a-f0-9]{64}\.(png|webp|jpe?g|gif)$/)
  const total=(values:Map<string,number>)=>Array.from(values.values()).reduce((a,b)=>a+b,0)
  // This status is a snapshot, not proof of file provenance or authorisation to restore.
  // Probe only known journal tokens, never enumerate directories or read document contents.
  const transfers = new Set<string>()
  async function backupLeaf(token:unknown):Promise<BackupState> {
    if(typeof token!=='string' || !recycleToken.safeParse(token).success)return 'unavailable'
    if(transfers.has(token))return 'busy'
    try {
      const item=await lstat(bin.filename(token))
      return item.isFile() && item.nlink===1 ? 'present':'unavailable'
    } catch(e) { return (e as NodeJS.ErrnoException).code==='ENOENT'?'missing':'unavailable' }
  }
  async function binReadable() {
    try {await bin.check();return true} catch {return false}
  }
  app.get('/api/library/recycle',async()=>{
    const entries=files.recycled().map(({root,original,token})=>({root,original,token,backup:'unavailable' as BackupState}))
    if(entries.length && await binReadable()){
      let next=0
      async function probe() {
        while(next<entries.length){
          const row=entries[next++]
          row.backup=await backupLeaf(row.token)
        }
      }
      await Promise.all(Array.from({length:Math.min(4,entries.length)},probe))
      // ENOENT can mean the directory went offline during the batch, not that a
      // particular backup was lost. Fail closed and leave every journal row intact.
      if(entries.some(r=>r.backup==='missing') && !await binReadable()){
        for(const row of entries)row.backup='unavailable'
      }
    }
    return {entries}
  })
  async function requireRecycleBackup(token:string) {
    try {await bin.stat(token)} catch(e) {
      // Preserve existing path-validation denials. A temporarily inaccessible
      // private directory or leaf must not be reported as a missing document.
      if(e && typeof e==='object' && 'statusCode' in e)throw e
      if((e as NodeJS.ErrnoException).code==='ENOENT' && await binReadable())
        fail(409,'RECYCLE_UNRESOLVED','未找到回收副本。请查看文档原位置；回收记录已保留。')
      fail(503,'RECYCLE_UNAVAILABLE','暂时无法核对回收副本。请检查磁盘后刷新状态。')
    }
  }
  const optionalInventory=async(read:()=>Promise<Map<string,number>>)=>{
    try {return await read()}catch{return null}
  }
  app.get('/api/library/usage',async()=>{
    const {docs,roots}=files.catalog()
    const [logInventory,imageInventory]=await Promise.all([
      logDir?optionalInventory(()=>managedSizes(logDir,/^localmd\.log(?:\.\d+)?$/)):new Map<string,number>(),
      optionalInventory(images)
    ])
    const logs=logInventory===null?null:total(logInventory)
    const imageBytes=imageInventory===null?null:total(imageInventory)
    const stats=files.usage(), visible=new Set(docs.map(d=>d.docId)), draftRows=files.draftSummary()
    return {...stats,documents:docs.length,bytes:docs.reduce((n,d)=>n+d.size,0),
      images:imageBytes,logs,canOpenLogs:logs!==null&&!!logDir&&!!cfg.logging?.enabled,
      draftDocs:draftRows.filter(row=>visible.has(String(row.doc))),
      unlocatedDraftDocs:draftRows.filter(row=>!visible.has(String(row.doc))),
      offline:roots.filter(r=>!r.online).map(r=>r.id)}
  })
  app.get<{Params:{id:string}}>('/api/library/unlocated-drafts/:id',async req=>
    files.unlocatedDraftList(z.string().regex(/^[a-f0-9]{32}$/).parse(req.params.id)));
  app.get<{Params:{id:string;branch:string}}>('/api/library/unlocated-drafts/:id/:branch',async req=>
    files.unlocatedDraftText(z.string().regex(/^[a-f0-9]{32}$/).parse(req.params.id),z.string().min(1).max(100).parse(req.params.branch)));
  app.post('/api/library/logs',async()=>{
    const requestedAt=Date.now()
    if(!logDir||!cfg.logging?.enabled||process.platform!=='win32')fail(404,'LOGS','日志未启用')
    try{await checkRoot(logDir)}catch{fail(403,'LOG_DIR','无法安全打开日志目录。')}
    return openExplorer(logDir,false,requestedAt,log)
  })
  app.get('/api/library/audit',async(req,reply)=>{
    const candidates=await optionalInventory(images)
    const unreadable:string[]=[]
    let stopped=false
    reply.raw.once('close',()=>{stopped=true})
    for(const {docId} of files.ownerEntries()){
      if(stopped)break
      const record=await files.searchRecord(docId).catch(()=>undefined)
      if(!record){unreadable.push(docId);continue}
      if(candidates)for(const m of record.text.matchAll(/[0-9a-f]{64}/gi)){
        for(const ext of ['jpg','jpeg','gif','png','webp'])candidates.delete(m[0].toLowerCase()+'.'+ext)
      }
    }
    return {unreadable,candidates:candidates===null?null:Array.from(candidates.keys())}
  })
  app.post('/api/library/search',async(req,reply)=>{
    const {q,prefix,caseSensitive,whole,regex}=query.parse(req.body)
    const pattern=regex?q:q.replace(/[.*+?^$()|[\]\\]/g,'\\$&')
    let match:RegExp
    const flags=caseSensitive?'u':'iu'
    try {
      match=new RegExp(pattern,flags)
      if(whole)match=new RegExp('(?<![\\p{L}\\p{N}_])(?:'+pattern+')(?![\\p{L}\\p{N}_])',flags)
    }
    catch {fail(400,'REGEX','无效的正则表达式。')}
    // Syntax and complexity are separate checks; never run a rejected pattern.
    if(regex && !safeRegex(q))fail(400,'REGEX','表达式过于复杂。')
    const hits:Hit[]=[]
    const index=cache??=new SearchCache()
    const engine=regex?regexWorker(match):undefined
    let skipped=0,stopped=false
    reply.raw.once('close',()=>{stopped=true})
    const docs=files.ownerEntries().filter(d=>!prefix || (d.rootId+'/'+d.path).startsWith(prefix+'/'))
    let cursor=0
    async function worker() {
      while(!stopped && hits.length<200 && cursor<docs.length) {
        const {docId}=docs[cursor++]!
        const text=await index.text(files,docId,regex?'':q).catch(()=>undefined)
        if (text===undefined) {skipped++;continue}
        if(engine){hits.push(...(await engine.scan(docId,text)).slice(0,200-hits.length));continue}
        let line=0
        for(const value of text.split('\n')) {
          line++
          const found=match.exec(value)
          if(!found?.[0])continue
          if(hits.length>=200)break
          hits.push(searchHit(docId,line,value,found))
        }
      }
    }
    try {await Promise.all(Array.from({length:engine?1:4},worker))}
    finally {await engine?.close()}
    return {hits,skipped,limited:hits.length>=200}
  })

  app.post('/api/library/confirm-explorer',async req=>{
    const input=z.strictObject({token:z.string().uuid(),allow:z.boolean()}).parse(req.body)
    const job=pendingReveal
    if(!job?.presentation?.answer(req.cookies[cookieName]??'',input.token,input.allow))fail(409,'EXPLORER_EXPIRED','本次定位确认已过期。')
    return job!.result
  })
  app.post('/api/library/files',async req=>{
    const data=command.parse(req.body)
    const {action}=data
    const root=cfg.roots.find(r=>r.id===data.root)
    if(!root)fail(404,'ROOT','找不到文档根目录')
    const requestedAt=action==='reveal'?Date.now():0
    let reveal:{target:string;select:boolean}|undefined
    if(data.expectedFolderId&&(action!=='reveal'||data.expectedDocId))
      fail(400,'SOURCE','目录定位请求不匹配。')
    if(data.editor&&(action!=='rename'||!data.expectedDocId))
      fail(400,'EDITOR_RENAME','仅支持当前编辑文档重命名。')
    const owner=data.editor?{...data.editor,id:data.expectedDocId!,session:req.cookies[cookieName]!}:undefined
    // Same lock ordering as save/restore: document queue first, storage
    // transaction second. Never wait for the lease queue while holding storage.
    let retryFolderId:string|undefined,awaitingIndexes:Promise<boolean>[]=[]
    const transact=()=>files.libraryTask(async(index,journal)=>{
      await index.requireOnlineRoot(root.id)
      if(root.access!=='edit' && action!=='reveal')fail(403,'READ_ONLY','目录只读')
      const checkDir=async(dir:string)=>{
        if(dir===root.path)return
        if(!inside(root.path,dir) || !cfg.scan.recursive)fail(403,'OUTSIDE','不允许此目录')
        let current=root.path
        for(const part of path.relative(root.path,dir).split(path.sep)) {
          if(!validName(part)||cfg.scan.excludeDirs.some(x=>norm(x)===norm(part)))fail(403,'EXCLUDED','目录已排除')
          current=path.join(current,part)
          await checkRoot(current)
        }
      }
      const source=data.source?relative(data.source):''
      const from=path.join(root.path,source)
      if(retryFolderId){
        const current=await checkRoot(from).catch(()=>undefined)
        if(!current||directoryIdentity(root.id,current)!==retryFolderId)fail(409,'SOURCE_CHANGED','目录已发生移动或被替换，未重命名。')
      }
      const docs=index.visibleEntries().filter(d=>d.rootId===root.id)
      const doc=docs.find(d=>d.path===source)
      // An owner form can outlive the path it was opened for. Check its
      // intended document while holding the library transaction, before any
      // target creation, lease changes or filesystem operation. Omitted IDs
      // retain the legacy path-based API for older callers and folder actions.
      if(data.expectedDocId!==undefined && doc?.docId!==data.expectedDocId)
        fail(409,'SOURCE_CHANGED','文档位置已变化或原位置已被其他文件占用。请关闭当前窗口，重新选择文档。')
      if(owner&&(!doc||doc.docId!==owner.id))
        fail(409,'SOURCE_CHANGED','文档位置已变化，请重新选择文档。')
      if(doc&&action!=='reveal'&&files.managedIndex(doc.docId))fail(409,'GENERATED_INDEX','目录索引固定在第一项，不能单独修改。')
      if(action==='reveal'){
        const dir=doc?path.dirname(from):from
        await checkDir(dir)
        // A stale folder context menu may still name a replaced directory.
        // The old physical identity must match the actual native directory,
        // not just its catalog path. Keep legacy path-only requests compatible.
        if(data.expectedFolderId&&(doc||directoryIdentity(root.id,await checkRoot(dir))!==data.expectedFolderId))
          fail(409,'SOURCE_CHANGED','目录已移动或被替换，请重新选择目录。')
        if(doc){
          const item=index.get(doc.docId)
          const actual=await checkPath(root.path,from,item.rootIdentity,index.checkResolvedDocument)
          // The catalog can still describe the old physical file just after
          // an external rename and replacement. Verify the stat already read
          // by checkPath before handing the path over to the native shell.
          if(data.expectedDocId&&(identity(actual)!==item.fileIdentity||String(actual.birthtimeNs)!==item.birthtimeNs))
            fail(409,'SOURCE_CHANGED','文档位置已变化或原位置已被其他文件占用。请重新选择文档。')
        }
        reveal={target:doc?from:dir,select:!!doc}
        return {}
      }
      const claimPath=index.pathProbe(root);
      const recycled=journal.recycled()
      const entry=action==='restore'?recycled.find(r=>r.token===data.token && r.root===root.id):undefined
      const syncIdentities=()=>index.syncIdentities(journal.aliases(),journal.recycled())
      const reserved=(relativePath:string,key:string)=>recycled.some(r=>r.root===root.id &&
        (r.pathKey ? r.pathKey===key : norm(r.original)===norm(relativePath)&&r.doc===index.baseId(key)))
      if(action==='restore' && !entry)fail(404,'BIN','回收记录不存在')
      // Missing backup takes precedence over a same-name destination. Moving a
      // possibly already-restored original is not an appropriate recovery step.
      if(entry)await requireRecycleBackup(data.token!)
      const target=action==='trash'?'':relative(entry?String(entry.original):data.target??'')
      const to=path.join(root.path,target)
      if(owner&&path.dirname(from)!==path.dirname(to))fail(400,'EDITOR_RENAME','打开的文档仅支持在原目录内重命名。')
      const policy=await new LanPolicy(cfg.lan?.sharesFile??'localmd-shares.yaml').read()
      const privatePath=(p:string,currentPolicy=policy)=>{
        if(allows(currentPolicy,root.id,p))fail(409,'SHARED','该路径已共享，请先取消共享再操作。')
      }
      let casingEntry:string|undefined
      if(target){
        await checkDir(path.dirname(to))
        if(process.platform==='win32' && (action==='rename' || (action==='move' && doc)) &&
            source && from!==to && path.dirname(from)===path.dirname(to) && norm(from)===norm(to))
          casingEntry=await caseAlias(from,to)
        if(!casingEntry)await available(to,entry?.trashPending?
          '移入回收站尚未确认，原位置还有文件。请先在资源管理器核对并保留原文件和回收副本，再尝试还原。':undefined)
        privatePath(target)
      }
      if(action==='folder'){
        if(!cfg.scan.recursive || cfg.scan.excludeDirs.some(x=>norm(x)===norm(path.basename(to))))fail(400,'EXCLUDED','该目录不在扫描范围内')
        await mkdir(to)
      } else if(action==='create'||action==='copy'){
        const key=await claimPath(to)
        if(reserved(target,key))
          fail(409,'RECYCLED','此路径仍有待还原的文档，请换一个名称。')
        let bytes=Buffer.from('')
        if(action==='copy'){
          if(!doc)fail(404,'SOURCE','找不到文档')
          const item=index.get(doc.docId)
          const disk=await stableRead(root.path,from,cfg.ui.maxFileMiB*1048576,item.rootIdentity,index.checkResolvedDocument)
          index.assertObservedFile(item,disk.stat)
          if(files.managedIndex(doc.docId,disk.stat))fail(409,'GENERATED_INDEX','目录索引固定在第一项，不能单独修改。')
          if(disk.large)fail(413,'SIZE','文档过大')
          bytes=Buffer.from(disk.bytes)
        } else if(data.template) {
          if(!validName(data.template)||!data.template.endsWith('.md'))fail(400,'TEMPLATE','无效模板')
          const disk=await stableRead(templates,path.join(templates,data.template),1048576)
          if(disk.large)fail(413,'SIZE','模板过大')
          const now=new Date()
          const date=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-')
          const values:Record<string,string>={date,title:path.parse(to).name,time:now.toTimeString().slice(0,5),weekday:now.toLocaleDateString('zh-CN',{weekday:'long'})}
          bytes=Buffer.from(disk.bytes.toString().replace(/\{\{(date|title|time|weekday)\}\}/g,(_,key)=>values[key]!))
        }
        await durableCreate(to,bytes)
      } else if(entry){
        const key=await claimPath(to)
        // Old entries retain their original alias check. For new entries the
        // exact path key itself records the physical root that authorized trash.
        const legacyVerified=()=>index.legacyOccupancy(root.id,target,key)?.token===entry.token
        const oldIdElsewhere=[...index.aliases].some(([other,id])=>other!==key&&id===entry.doc)
        if ((entry.pathKey ? entry.pathKey!==key : !legacyVerified()) || oldIdElsewhere ||
            recycled.some(r=>r.token!==entry.token&&r.doc===entry.doc) || journal.blocked.has(entry.doc)) {
          fail(409,'IDENTITY','原位置的文档身份与回收记录不一致。已保留回收副本，请先在资源管理器核对原目录及旧版改名位置，不要覆盖文件。')
        }
        const token=entry.token
        if ((entry.restoreKey && entry.restoreKey!==key) || recycled.some(r=>r.token!==token&&
             (r.restoreKey===key || (r.trashPending && r.pathKey===key))))
          fail(409,'RECYCLE_REVIEW','此路径另有未确认的回收操作。请先在资源管理器核对原位置及回收记录。')
        transfers.add(token)
        index.pauseIdentity(key)
        let mappingReady=true
        try {
          journal.beginRestore(token,key)
          let cleanBackup: (()=>Promise<void>)|undefined
          try {
            cleanBackup=await transferRecycleFile(bin.filename(token),to,()=>bin.stat(token),async()=>{
              await index.requireOnlineRoot(root.id)
              await checkDir(path.dirname(to))
            },true)
          } catch(e) {
            if(recyclePublicationUncertain(e)){
              mappingReady=false
              fail(409,'RECYCLE_REVIEW','还原未能确认完成。请核对文档原位置和回收站；回收记录已保留。')
            }
            if(!entry.restoreKey){
              mappingReady=false
              journal.clearRestore(token)
              mappingReady=true
            }
            throw e
          }
          mappingReady=false
          try {
            journal.restoreRecycle(entry,key)
            syncIdentities()
            mappingReady=true
          } catch {
            fail(409,'RECYCLE_REVIEW','还原未能确认完成。请核对文档原位置和回收站；回收记录已保留。')
          }
          // Only discard the verified private source after the identity
          // transaction. Interruption or failed cleanup leaves both copies.
          await cleanBackup?.().catch(()=>{})
        } finally {if(mappingReady)index.resumeIdentity(key,to);transfers.delete(token)}
      } else {
        if(!source)fail(400,'SOURCE','缺少原路径')
        await checkDir(path.dirname(from))
        const members=doc?[doc]:docs.filter(d=>d.path.startsWith(source+'/'))
        const renamed = doc ? undefined : new Map<string,string>()
        const folderIds=!doc&&process.platform==='win32'?new Map<string,string>():undefined
        const known=doc?undefined:new Set(members.map(d=>path.join(root.path,d.path)))
        const changed=()=>fail(409,'SOURCE_CHANGED','源目录或其中的文件已变化。未重命名，请刷新目录并重新选择。')
        const inspect=async(dir:string,seen?:Set<string>,budget=()=>{}):Promise<void>=>{
          budget()
          if(folderIds){
            const stat=await lstat(dir,{bigint:true})
            if(!stat.isDirectory()||stat.isSymbolicLink())changed()
            if(seen){
              if(folderIds.get(dir)!==directoryWitness(stat))changed()
              seen.add(dir)
            }else folderIds.set(dir,directoryWitness(stat))
          }
          const relativeDir=path.relative(root.path,dir).split(path.sep).join('/')
          if(!seen)renamed!.set(root.id+'/'+relativeDir,root.id+'/'+target+relativeDir.slice(source.length))
          for(const child of await readdir(dir,{withFileTypes:true})){
            budget()
            const file=path.join(dir,child.name)
            if(child.isDirectory() && !child.isSymbolicLink() && !cfg.scan.excludeDirs.some(x=>norm(x)===norm(child.name)))await inspect(file,seen,budget)
            else if(!known!.has(file))fail(409,'OTHER_FILES','目录包含未收录的内容，请在资源管理器中处理。')
          }
        }
        let parentIdentity:string|undefined
        if(!doc){
          if(action!=='rename'||path.dirname(from)!==path.dirname(to))fail(400,'DIR','文件夹仅支持同级重命名')
          await checkDir(from)
          const binding=journal.generatedIndex(directoryIdentity(root.id,await checkRoot(from)))
          if(binding){
            const own=members.find(m=>m.docId===binding.docId),candidate=path.join(from,path.basename(to)+'.md')
            if(own&&norm(path.join(root.path,own.path))!==norm(candidate))await available(candidate,'目录内已有与新目录同名的文件，未覆盖。')
          }
          if(cfg.scan.excludeDirs.some(x=>norm(x)===norm(path.basename(to))))fail(403,'EXCLUDED','目标目录已排除')
          if(folderIds)parentIdentity=identity(await checkRoot(path.dirname(from)))
          // Only derived-index work gets a bounded foreground retry. Do not
          // wait for an actual editor lease, or wait while holding storage.
          if(!members.some(item=>locks.occupied(item.docId))){
            const waiting=generatedIndexes.pendingFor(members.map(item=>item.docId))
            if(waiting.length){
              retryFolderId??=directoryIdentity(root.id,await checkRoot(from))
              awaitingIndexes=waiting
              fail(409,'INDEX_SYNC_BUSY','目录索引正在同步，请稍后重试。')
            }
          }
          await inspect(from)
        }
        return locks.reserve(members.map(item=>item.docId),async()=>{
          const pairs=[]
          let activeKeys:{from:string;to:string}|undefined
          const fileWitnesses=folderIds?new Map<string,{identity:string;from:string;to:string}>():undefined
          for(const item of members){
            if(item.access!=='edit')fail(409,'BUSY','文档只读，无法修改路径。')
            if(journal.blocked.has(item.docId))fail(409,'BUSY','文档存在未决保存，请先核对保存状态。')
            if(!owner&&locks.occupied(item.docId))fail(409,'BUSY','文档仍有编辑权未释放，请稍后重试。')
            privatePath(item.path)
            await files.pathFor(item.docId,true,!doc)
            if(target){
              const dest=target+item.path.slice(source.length)
              privatePath(dest)
              const key=await claimPath(path.join(root.path,dest))
              const destId=index.baseId(key)
              const fromKey=await claimPath(path.join(root.path,item.path))
              if(owner)activeKeys={from:fromKey,to:key}
              fileWitnesses?.set(item.docId,{identity:index.get(item.docId).fileIdentity,from:fromKey,to:key})
              if(fromKey!==key){
                if(reserved(dest,key))fail(409,'RECYCLED','此路径仍有待还原的文档，请换一个名称。')
                if(destId!==item.docId && (journal.history(destId).length || journal.drafts(destId).length || recycled.some(r=>r.doc===destId)))
                  fail(409,'HISTORY','目标存在历史记录，请换一个名称。')
                pairs.push({from:fromKey,to:key,doc:item.docId,legacyToken:index.legacyOccupancy(root.id,item.path,fromKey)?.token})
              }
            }
          }
          if(action==='trash' && doc){
            await bin.check(true)
            const token=randomUUID()
            const item=index.get(doc.docId)
            const key=await claimPath(from)
            const legacy=index.legacyOccupancy(root.id,source,key)?.token
            index.pauseIdentity(key)
            transfers.add(token)
            let mappingReady=true
            try {
              const previous=journal.recycle(token,root.id,source,doc.docId,key,legacy)
              mappingReady=false
              syncIdentities()
              try {
                await transferRecycleFile(from,bin.filename(token),()=>checkPath(root.path,from,item.rootIdentity,index.checkResolvedDocument),()=>bin.check())
              }catch(e){
                // Keep the durable pause on uncertainty: the original still on disk
                // must not be shown as a new document between this failure and a restart.
                if(recyclePublicationUncertain(e))fail(409,'RECYCLE_REVIEW','移入回收站未能确认完成。请在资源管理器核对原位置和回收记录，保留文件，不要覆盖。')
                try {
                  journal.cancelRecycle(token,key,previous,legacy)
                  syncIdentities()
                  mappingReady=true
                } catch {
                  fail(409,'RECYCLE_REVIEW','移入回收站未能确认完成。请在资源管理器核对原位置和回收记录，保留文件，不要覆盖。')
                }
                throw e
              }
              try {
                journal.finishRecycle(token)
                syncIdentities()
                mappingReady=true
              } catch {
                fail(409,'RECYCLE_REVIEW','移入回收站未能确认完成。请在资源管理器核对原位置和回收记录，保留文件，不要覆盖。')
              }
            }finally{if(mappingReady)index.resumeIdentity(key,from);transfers.delete(token)}
          }else{
            if(casingEntry){
              await index.requireOnlineRoot(root.id)
              await checkDir(doc?path.dirname(from):from)
              if(await caseAlias(from,to)!==casingEntry)fail(409,'EXISTS','目标已变化，请刷新后重试。')
            }
            // Active rename is the only operation allowed while this exact
            // lease is live. Revalidate after all other path/permission checks.
            let expectedNative:string|undefined
            if(owner) {
              expectedNative=await files.verifyActiveRename(owner.id,from,owner)
              locks.checkEditor(owner.id,owner.session,owner)
              if(casingEntry&&casingEntry!==expectedNative)changed()
            }
            const move=doc && !casingEntry
              ? (a:string,b:string)=>moveUnique(a,b,expectedNative)
              : rename
            if(activeKeys){index.pauseIdentity(activeKeys.from);index.pauseIdentity(activeKeys.to)}
            try {
            if(folderIds)await renameWindowsDirectory(from,to,async budget=>{
              await index.requireOnlineRoot(root.id)
              if(identity(await checkRoot(path.dirname(from)))!==parentIdentity)changed()
              await checkDir(from)
              const targetFree=async()=>{
                if(casingEntry){
                  if(await caseAlias(from,to)!==casingEntry)fail(409,'EXISTS','目标已变化，请刷新后重试。')
                }else await available(to)
              }
              await targetFree()
              const seen=new Set<string>()
              await inspect(from,seen,budget)
              if(seen.size!==folderIds.size)changed()
              const newPolicy=await new LanPolicy(cfg.lan?.sharesFile??'localmd-shares.yaml').read()
              privatePath(target,newPolicy)
              const probe=index.pathProbe(root)
              for(const member of members){
                budget()
                privatePath(member.path,newPolicy)
                const dest=target+member.path.slice(source.length)
                privatePath(dest,newPolicy)
                const original=path.join(root.path,member.path)
                const witness=fileWitnesses!.get(member.docId)!
                if(await files.pathFor(member.docId,true,true)!==original ||
                   identity(await lstat(original,{bigint:true}))!==witness.identity ||
                   await probe(original)!==witness.from ||
                   await probe(path.join(root.path,dest))!==witness.to)changed()
              }
              // NTFS updates directory stamps when a child is created, deleted,
              // or atomically replaced. A member verified earlier in this pass
              // must not be replaced before the directory rename is retried.
              for(const [dir,witness] of folderIds){
                budget()
                const stat=await lstat(dir,{bigint:true})
                if(!stat.isDirectory()||stat.isSymbolicLink()||directoryWitness(stat)!==witness)changed()
              }
              if(identity(await checkRoot(path.dirname(from)))!==parentIdentity)changed()
              // Check again immediately before attempting the actual rename.
              await targetFree()
            })
            else {
              if(expectedNative&&identity(await lstat(from,{bigint:true}))!==expectedNative)changed()
              await move(from,to)
              // A competing external edit must not be silently attached to this ID.
              if(expectedNative&&identity(await lstat(to,{bigint:true}))!==expectedNative)
                fail(409,'SOURCE_CHANGED','重命名后文件身份变化，请在资源管理器核对两处文件。')
            }
            if(pairs.length || renamed){
              let revision: number | undefined
              try {revision=journal.moveIdentities(pairs,renamed)}catch(e){await move(to,from);throw e}
              if(pairs.length)syncIdentities()
              if(revision!==undefined)files.publishPreferences(revision)
            }
            } finally {
              if(activeKeys){index.resumeIdentity(activeKeys.from,from);index.resumeIdentity(activeKeys.to,to)}
            }
          }
          await index.reconcile()
          const file=index.visibleEntries().find(d=>d.rootId===root.id && d.path===target)
          if(owner&&file?.docId!==owner.id)fail(409,'SOURCE_CHANGED','重命名结果尚未核对，请刷新目录确认。')
          return {file}
        },owner)
      }
      await index.reconcile()
      return {file:index.visibleEntries().find(d=>d.rootId===root.id && d.path===target)}
    })
    const retryStarted=Date.now()
    const result=await (async()=>{
      for(let attempt=0;;attempt++){
        try{return await (owner?locks.run(owner.id,transact):transact())}
        catch(e:any){
          const remaining=1000-(Date.now()-retryStarted)
          if(e?.code==='INDEX_SYNC_BUSY'&&awaitingIndexes.length&&remaining>0&&attempt<3){
            // The transaction has exited. Re-run its full path, identity,
            // policy and lease checks afterwards; never force a release.
            let handle:NodeJS.Timeout|undefined
            const completed=await Promise.race([Promise.allSettled(awaitingIndexes).then(()=>true),
              new Promise<boolean>(resolve=>{handle=setTimeout(()=>resolve(false),remaining)})])
            clearTimeout(handle);awaitingIndexes=[]
            if(completed)continue
          }
          if(e.statusCode)throw e
          fileError(e)
        }
      }
    })()
    // Waiting for the desktop must not hold the document write queue.
    if(reveal)return openExplorer(reveal.target,reveal.select,requestedAt,log,data.presentationCheck?req.cookies[cookieName]:undefined)
    generatedIndexes.schedule()
    return result
  })
}
