import { realpathSync, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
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

/** Exclusive, durable copy before unlinking. Works across Windows volumes. */
export async function transferRecycleFile(from:string,to:string,guardSource:GuardFile,guardTarget:()=>Promise<unknown>) {
  const before = await guardSource()
  await guardTarget()
  const input = await open(from,'r')
  let output: Awaited<ReturnType<typeof open>>|undefined, created: BigIntStats|undefined
  try {
    if (!same(await input.stat({bigint:true}),before)) fail(409,'CHANGED','原文件刚刚发生变化，未移动。')
    output = await open(to,'wx',0o600)
    created = await output.stat({bigint:true})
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
    await output.close();output=undefined
    await input.close()
    await guardTarget()
    const dest=await lstat(to,{bigint:true})
    if(!dest.isFile() || dest.nlink!==1n || identity(dest)!==identity(created) || dest.size!==before.size)
      fail(409,'CHANGED','目标文件刚刚发生变化，原文件未移动。')
    if(!same(await guardSource(),before))fail(409,'CHANGED','原文件刚刚发生变化，未移动。')
    await unlink(from)
  }catch(e){
    await input.close().catch(()=>{})
    await output?.close().catch(()=>{})
    // Only roll back the file our exclusive open created, and only while its
    // parent still passes the normal guard. Never remove someone else's file.
    if(created) await guardTarget().then(async()=>{
      if(identity(await lstat(to,{bigint:true}))===identity(created!))await unlink(to)
    }).catch(()=>{})
    throw e
  }
}
