import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'

test('real filesystem rename, replacement, private draft recovery and owner isolation', async () => {
  const {stdout}=await promisify(execFile)(process.execPath,['tests/external-rename-drafts.cjs'],{
    timeout:35000,windowsHide:true,env:{...process.env,LOCALMD_RENAME_EVIDENCE:''}
  })
  const report=JSON.parse(stdout.trim().split('\n').at(-1))
  expect(report).toMatchObject({status:'pass',cleanup:true,portsReleased:true})
  expect(report.cases).toHaveLength(8)
},40000)
