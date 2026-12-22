import { randomUUID } from 'node:crypto'
import { markRecyclePublicationUncertain, moveRecycleStageWindows, recyclePublicationUncertain } from './recycle-publish.js'
import { realpathSync, type BigIntStats } from 'node:fs'
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises'
import path from 'node:path'
import { checkRoot, fail, identity, norm } from './files.js'

export function createRecycleFiles(stateDir: string) {
  // This fixed private child is derived exclusively from the validated state
  // directory, never from a document path or an argument from the client.
  const directory = path.join(stateDir, 'recycle')
  async function check(create = false) {
    const parent = await checkRoot(stateDir)
    if (create) await mkdir(directory).catch(e => {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    })
    const item = await lstat(directory, {bigint:true})
    // Packaged Windows may resolve LocalAppData through a per-process view.
    // Use the same logical resolver already used to validate private state at
    // startup, only for this fixed child. Reject actual links and aliases.
    if (!item.isDirectory() || item.isSymbolicLink() ||
        norm(realpathSync(directory)) !== norm(directory) ||
        identity(parent) !== identity(await checkRoot(stateDir))) {
      fail(403,'RECYCLE_PATH','回收站目录未通过路径校验，操作未执行。')
    }
  }
  function filename(token: string) { return path.join(directory, token) }
  async function stat(token: string) {
    await check()
    const file = filename(token)
    const item = await lstat(file, {bigint:true})
    if (!item.isFile() || item.isSymbolicLink() || item.nlink !== 1n || norm(realpathSync(file)) !== norm(file)) {
      fail(403,'RECYCLE_PATH','回收站文件未通过校验，未还原。')
    }
    return item
  }
  return {check, filename, stat}
}

type GuardFile = () => Promise<BigIntStats>
const same = (a: BigIntStats, b: BigIntStats) => a.isFile() && b.isFile() &&
  a.nlink === 1n && b.nlink === 1n && identity(a) === identity(b) &&
  a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs

function stageMatches(a: BigIntStats, b: BigIntStats, links: bigint) {
  // Rename and link/unlink may change ctime. The inode, bytes, and mtime must
  // remain those of the completed, synced stage.
  return a.isFile() && a.nlink===links && identity(a)===identity(b) &&
    a.size===b.size && a.mtimeNs===b.mtimeNs
}

export { recyclePublicationUncertain } from './recycle-publish.js'

/** Publish only a complete file. A restore can retain its verified source until its identity is committed. */
export async function transferRecycleFile(from:string,to:string,guardSource:GuardFile,guardTarget:()=>Promise<unknown>,retainSource=false) {
  const before = await guardSource()
  await guardTarget()
  const parent = path.dirname(to), initialParent = await lstat(parent,{bigint:true})
  async function checkParent() {
    await guardTarget()
    const current=await lstat(parent,{bigint:true})
    if (!current.isDirectory() || current.isSymbolicLink() || identity(current)!==identity(initialParent))
      fail(403,'RECYCLE_PATH','目标目录已改变，原文件未移动。')
  }
  await checkParent()
  // Fast-path an existing target. Publication below still independently refuses
  // to replace a path created after this check.
  try {
    await lstat(to)
    fail(409,'EEXIST','目标已存在，不会覆盖。')
  } catch(e) { if((e as NodeJS.ErrnoException).code!=='ENOENT') throw e }
  const stage=path.join(parent,'.localmd-recycle-'+randomUUID()+'.tmp')
  const input = await open(from,'r')
  let output: Awaited<ReturnType<typeof open>>|undefined, created: BigIntStats|undefined
  let published=false
  try {
    if (!same(await input.stat({bigint:true}),before)) fail(409,'CHANGED','原文件刚刚发生变化，未移动。')
    output=await open(stage,'wx',0o600)
    created=await output.stat({bigint:true})
    const buffer=Buffer.alloc(64*1024)
    let remaining=before.size
    while(remaining>0n){
      const len=remaining>BigInt(buffer.length)?buffer.length:Number(remaining)
      const {bytesRead}=await input.read(buffer,0,len,null)
      if(!bytesRead)fail(409,'CHANGED','原文件刚刚发生变化，未移动。')
      let written=0
      while(written<bytesRead){
        const {bytesWritten}=await output.write(buffer,written,bytesRead-written,null)
        if(!bytesWritten)fail(507,'NO_SPACE','无法写入目标目录，原文件未移动。')
        written+=bytesWritten
      }
      remaining-=BigInt(bytesRead)
    }
    if(!same(await input.stat({bigint:true}),before))fail(409,'CHANGED','原文件刚刚发生变化，未移动。')
    await output.utimes(Number(before.atimeNs)/1e9,Number(before.mtimeNs)/1e9)
    await output.sync()
    const sealed=await output.stat({bigint:true})
    if(!sealed.isFile() || sealed.nlink!==1n || identity(sealed)!==identity(created) || sealed.size!==before.size)
      fail(409,'CHANGED','暂存文件已改变，原文件未移动。')
    await output.close();output=undefined
    await input.close()
    await checkParent()
    if(!same(await guardSource(),before) || !same(await lstat(stage,{bigint:true}),sealed))
      fail(409,'CHANGED','文件刚刚发生变化，未移动。')
    if(process.platform==='win32') {
      await moveRecycleStageWindows(stage,to)
      published=true
    } else {
      // Atomic no-replace on ordinary Linux filesystems. A volume without
      // hardlinks returns an error with the source retained, never unsafe rename.
      await link(stage,to)
      published=true
      await checkParent()
      if(!stageMatches(await lstat(stage,{bigint:true}),sealed,2n) ||
         !stageMatches(await lstat(to,{bigint:true}),sealed,2n))
        fail(409,'CHANGED','目标文件已改变，原文件未移动。')
      await unlink(stage)
    }
    await checkParent()
    if(!stageMatches(await lstat(to,{bigint:true}),sealed,1n))
      fail(409,'CHANGED','目标文件已改变，原文件未移动。')
    if(!same(await guardSource(),before))fail(409,'CHANGED','原文件刚刚发生变化，未移动。')
    if (retainSource) return async()=>{
      // A failed cleanup must leave the backup, not remove a replacement or
      // the last verified copy after an external write to the destination.
      await checkParent()
      if(!stageMatches(await lstat(to,{bigint:true}),sealed,1n) || !same(await guardSource(),before))
        fail(409,'CHANGED','文件已经变化，已保留回收副本。')
      await unlink(from)
    }
    await unlink(from)
  }catch(e){
    await input.close().catch(()=>{})
    await output?.close().catch(()=>{})
    // Publication may have succeeded before the helper exited, or an external
    // editor may already have changed the new document. Never delete final on
    // error. Preserve the recycle row and uncertain files for manual review.
    if(published || recyclePublicationUncertain(e)) throw markRecyclePublicationUncertain(e)
    if(created) await checkParent().then(async()=>{
      const current=await lstat(stage,{bigint:true})
      if(current.isFile() && current.nlink===1n && identity(current)===identity(created!))await unlink(stage)
    }).catch(()=>{})
    throw e
  }
}
