import { spawn } from 'node:child_process'
import path from 'node:path'
import { fail } from './files.js'

// File.Move's two-argument overload refuses an existing destination. Both names
// are in one directory: no copy across drives, replace-existing, or shell parsing.
const moveScript = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())) | ConvertFrom-Json
  if ([IO.Path]::GetDirectoryName($p.stage) -cne [IO.Path]::GetDirectoryName($p.final)) { exit 4 }
  for ($current = $p.stage; $current; $current = [IO.Path]::GetDirectoryName($current)) {
    if ([IO.File]::GetAttributes($current) -band [IO.FileAttributes]::ReparsePoint) { exit 4 }
  }
} catch { exit 5 }
try {
  [IO.File]::Move($p.stage,$p.final)
} catch {
  $code = $_.Exception.GetBaseException().HResult -band 65535
  if ($code -eq 80 -or $code -eq 183) { exit 2 }
  exit 3
}
exit 0
`
const moveCommand = Buffer.from(moveScript,'utf16le').toString('base64')
const uncertain = new WeakSet<object>()
export function recyclePublicationUncertain(error: unknown): boolean {
  return error !== null && typeof error === 'object' && uncertain.has(error)
}
export function markRecyclePublicationUncertain(error: unknown): Error | object {
  const e = error !== null && typeof error === 'object' ? error : new Error(String(error))
  uncertain.add(e)
  return e
}

export async function moveRecycleStageWindows(stage: string, final: string): Promise<void> {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
  const status = await new Promise<number|null>((resolve,reject) => {
    const child = spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',moveCommand],{
      windowsHide:true, timeout:20_000, stdio:['pipe','ignore','ignore'],
    })
    child.once('error', e => reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? e : markRecyclePublicationUncertain(e)))
    child.once('close', resolve)
    child.stdin.on('error', () => { /* Close status decides whether publication is known. */ })
    child.stdin.end(Buffer.from(JSON.stringify({stage,final}),'utf8').toString('base64')+'\n')
  })
  if(status===0) return
  if(status===2) fail(409,'EEXIST','目标已存在，不会覆盖。')
  if(status===4) fail(403,'RECYCLE_PATH','目标目录未通过校验，原文件未移动。')
  if(status===5) fail(423,'RECYCLE_STAGE','无法检查暂存文件，原文件未移动。')
  throw markRecyclePublicationUncertain(Object.assign(new Error('无法确认目标文件是否已发布，已保留原文件；请核对后重试。'),{statusCode:423,code:'RECYCLE_PUBLISH'}))
}
