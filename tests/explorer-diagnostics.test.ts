import { expect, test } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { revealFailure, revealFailureMessage } from '../src/explorer-diagnostics.js'
import { createDiagnosticLog, type DiagnosticFields } from '../src/logging.js'

const background = [
  [11,'presentation-not-confirmed'], [15,'initial-not-browser'], [16,'initial-intent-unverified'],
  [17,'later-input-changed'], [18,'later-foreground-changed'],
] as const

test.each(background)('confirmed target but background (%s)', (code,reason) => {
  const failure=revealFailure(code)!
  expect(failure).toEqual({status:409,code:'EXPLORER_BACKGROUND',reason})
  expect(revealFailureMessage(failure,true)).toMatch(/^已选中目标文档/)
  expect(revealFailureMessage(failure,false)).toMatch(/^已定位目标目录/)
  expect(revealFailureMessage(failure,true).includes('Windows 未将')).toBe(code===11)
})

test.each([
  [12,'target-unconfirmed'], [19,'target-no-longer-confirmed'], [null,'helper-no-result']
] as const)('never claim a selection was confirmed when it was not (%s)', (code,reason) => {
  const failure=revealFailure(code)!
  expect(failure).toEqual({status:503,code:'EXPLORER_UNCONFIRMED',reason})
  expect(revealFailureMessage(failure,true)).toMatch(/尚未确认目标文档已选中/)
  expect(revealFailureMessage(failure,false)).toMatch(/尚未确认目标目录窗口/)
})
test('preserves native success and fallback contract', () => {
  for(const code of [0,10,-1,1,13,255])expect(revealFailure(code)).toBeUndefined()
  for(const code of [-1,1,13])
    expect(revealFailure(code,true)).toEqual({status:503,code:'EXPLORER_UNCONFIRMED',reason:'helper-fallback'})
  expect(revealFailure(14)).toEqual({status:503,code:'EXPLORER_WINDOW_STATE',reason:'window-state-unconfirmed'})
})

test('diagnostic events stay bounded and use only fixed reasons/status, with no input context', async () => {
  const dir=await mkdtemp(path.join(os.tmpdir(),'localmd-reveal-log-test-'))
  const log=createDiagnosticLog(dir,{batchDelayMs:1000})
  try {
    const failure=revealFailure(17)!
    const fields={status:failure.status,reason:failure.reason,path:'PRIVATE_PATH',credential:'PRIVATE_TICKET',pid:1234}
    for(let i=0;i<10000;i++)log.record('explorer.reveal-failed', fields)
    // A listener that passes arbitrary strings cannot bypass the allowlist.
    log.record('http.server-error',{status:503,reason:'PRIVATE_REASON'} as unknown as DiagnosticFields)
    await log.close()
    const text=await readFile(path.join(dir,'localmd.log'),'utf8')
    expect(text).not.toContain('PRIVATE')
    expect(text.trim().split('\n').map(line=>JSON.parse(line))).toEqual([
      {time:expect.any(String),event:'explorer.reveal-failed',status:409,reason:'later-input-changed'},
      {time:expect.any(String),event:'http.server-error',status:503},
    ])
  } finally {await log.close();await rm(dir,{recursive:true,force:true})}
})
