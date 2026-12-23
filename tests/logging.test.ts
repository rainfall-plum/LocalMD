import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile, appendFile } from 'node:fs/promises'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createDiagnosticLog, type DiagnosticLog } from '../src/logging'

vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, appendFile: vi.fn(real.appendFile) }
})

let root: string
let logs: DiagnosticLog[]
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'localmd-log-test-'))
  logs = []
  vi.mocked(appendFile).mockClear()
})
afterEach(async () => {
  try { await Promise.all(logs.map(log => log.close())) }
  finally {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  }
})
function logger(dir: string, options?: Parameters<typeof createDiagnosticLog>[1]) {
  const log = createDiagnosticLog(dir, options)
  logs.push(log)
  return log
}
async function records(file: string) {
  return (await readFile(file, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
}

test('creates nothing while idle and projects only safe logging fields', async () => {
  const dir = path.join(root, 'profile-a')
  const log = logger(dir, { batchDelayMs: 60 })
  await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
  const record = log.record as (event: string, fields?: object) => void
  record('user-controlled-name', { status: 500 })
  record('http.server-error', {
    status: 503, reason: 'timeout', payload: '# private note', path: 'D:/private', token: 'session-secret',
  })
  record('service.ready', { status: Infinity, reason: 'an untrusted path' })
  const close = log.close()
  expect(log.close()).toBe(close)
  await close
  log.record('service.stopped') // no write once closed
  const rows = await records(path.join(dir, 'localmd.log'))
  expect(rows).toEqual([
    { time: expect.any(String), event: 'http.server-error', status: 503, reason: 'timeout' },
    { time: expect.any(String), event: 'service.ready' },
  ])
  expect(await readdir(dir)).toEqual(['localmd.log'])
  expect(appendFile).toHaveBeenCalledTimes(1) // one batched disk write
})

test('rotates by bytes, retains only newest archives, resumes across restarts and leaves unrelated files alone', async () => {
  const dir = path.join(root, 'profile-b')
  await mkdir(dir)
  await writeFile(path.join(dir, 'keep.me'), 'unrelated')
  for (let i = 0; i < 2; i++) {
    const log = logger(dir, { maxBytes: 256, archives: 2 })
    for (let n = 0; n < 30; n++) log.record('service.ready', { status: 200 + i * 30 + n })
    await log.close()
  }
  const set = ['localmd.log.2', 'localmd.log.1', 'localmd.log']
  expect((await readdir(dir)).sort()).toEqual([...set, 'keep.me'].sort())
  const recent: number[] = []
  for (const name of set) {
    const file = path.join(dir, name)
    expect((await stat(file)).size).toBeLessThanOrEqual(256)
    recent.push(...(await records(file)).map(row => row.status as number))
  }
  expect(recent.length).toBeGreaterThan(3)
  expect(recent).toEqual(Array.from({ length: recent.length }, (_, i) => 260 - recent.length + i))
  expect(await readFile(path.join(dir, 'keep.me'), 'utf8')).toBe('unrelated')
})

test('bounds a synchronous burst and coalesces repeated error events', async () => {
  const dir = path.join(root, 'profile-c')
  const log = logger(dir)
  for (let i = 0; i < 50_000; i++) log.record('http.server-error', { status: 500 + i % 100 })
  for (let i = 0; i < 50_000; i++) log.record('service.ready')
  await log.close()
  const rows = await records(path.join(dir, 'localmd.log'))
  expect(rows).toHaveLength(128)
  expect(rows.filter(row => row.event === 'http.server-error')).toHaveLength(1)
  expect(appendFile).toHaveBeenCalledTimes(1)
})

test('logs in independent profile directories and flushes on graceful close', async () => {
  const a = path.join(root, 'profile-d')
  const b = path.join(root, 'profile-e')
  const first = logger(a, { batchDelayMs: 1_000 })
  const second = logger(b, { batchDelayMs: 1_000 })
  first.record('service.stopped')
  second.record('service.ready')
  await Promise.all([first.close(), second.close()])
  expect((await records(path.join(a, 'localmd.log')))[0].event).toBe('service.stopped')
  expect((await records(path.join(b, 'localmd.log')))[0].event).toBe('service.ready')
})

test('disk-full backs off without spinning or affecting callers and can recover', async () => {
  const dir = path.join(root, 'profile-f')
  let tick = 100_000
  vi.spyOn(performance, 'now').mockImplementation(() => tick)
  const log = logger(dir, { batchDelayMs: 0 })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(appendFile).mockRejectedValueOnce(Object.assign(Error('sensitive-path'), { code: 'ENOSPC' }))
  log.record('service.ready')
  await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1), { interval: 3, timeout: 1_000 })
  log.record('service.stopping')
  expect(appendFile).toHaveBeenCalledTimes(1)
  tick += 30_001
  log.record('service.stopped')
  await log.close()
  expect((await records(path.join(dir, 'localmd.log'))).map(row => row.event)).toEqual(['service.stopped'])
  expect(appendFile).toHaveBeenCalledTimes(2)
  expect(warn.mock.calls.flat().join('')).not.toContain('sensitive-path')
})

test.each(['EACCES', 'EPERM'])('ignores %s when writing a log file', async code => {
  const log = logger(path.join(root, 'profile-denied'))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(appendFile).mockRejectedValueOnce(Object.assign(Error('private'), { code }))
  log.record('service.start-failed')
  await expect(log.close()).resolves.toBeUndefined()
  expect(warn).toHaveBeenCalledTimes(1)
})

test('a lower cap and retention prune only older owned files at the next run’s first write', async () => {
  const dir = path.join(root, 'profile-smaller')
  const file = path.join(dir, 'localmd.log')
  const previous = logger(dir, { maxBytes: 512, archives: 3 })
  for (let n = 0; n < 26; n++) previous.record('service.ready', { status: 200 + n })
  await previous.close()
  // Ensure a previous (oversized) file exists in each position to be pruned.
  for (const name of [file, file + '.1', file + '.2', file + '.3']) {
    expect((await stat(name)).size).toBeGreaterThan(256)
  }
  await writeFile(file + '.99', 'not an owned name')
  await writeFile(path.join(dir, 'keep.me'), 'unrelated')
  const smaller = logger(dir, { maxBytes: 256, archives: 1 })
  // In particular no cleanup occurs while idle or when logging is disabled.
  expect(await readdir(dir)).toHaveLength(6)
  smaller.record('service.ready')
  await smaller.close()
  expect((await readdir(dir)).sort()).toEqual(['keep.me', 'localmd.log', 'localmd.log.99'])
  expect((await stat(file)).size).toBeLessThanOrEqual(256)
  expect((await records(file))[0].event).toBe('service.ready')
  expect(await readFile(file + '.99', 'utf8')).toBe('not an owned name')
})

test('a directory with the name of a log archive is never removed', async () => {
  const dir = path.join(root, 'profile-nonregular')
  const collision = path.join(dir, 'localmd.log.3')
  await mkdir(collision, { recursive: true })
  await writeFile(path.join(collision, 'sentinel'), 'do not touch')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const log = logger(dir, { archives: 0 })
  log.record('service.ready')
  await log.close()
  expect(await readFile(path.join(collision, 'sentinel'), 'utf8')).toBe('do not touch')
  await expect(stat(path.join(dir, 'localmd.log'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(warn).toHaveBeenCalledTimes(1)
});

const full = 'C'.repeat(256)
test.each([
  [2, ['prior 1', 'prior 2', 'oldest']], // before any archive move
  [2, ['prior 1', null, 'prior 2']],     // after .2 -> .3; cursor not advanced
  [1, ['prior 1', null, 'prior 2']],     // cursor advanced
  [1, [null, 'prior 1', 'prior 2']],    // after .1 -> .2; cursor not advanced
  [0, [null, 'prior 1', 'prior 2']],    // only the final active-file promotion remains
] as const)('resumes an interrupted archive rotation idempotently: cursor %s, files %j', async (step, files) => {
  const file = path.join(root, 'localmd.log')
  await writeFile(file + '.rotate-' + step, full)
  await Promise.all(files.map((body, i) => body === null ? Promise.resolve() : writeFile(file + '.' + (i + 1), body)))
  // A configuration change after the interruption is applied AFTER recovery.
  const log = logger(root, { maxBytes: 256, archives: 2 })
  log.record('service.ready')
  await log.close()
  expect((await readdir(root)).sort()).toEqual(['localmd.log', 'localmd.log.1', 'localmd.log.2'])
  expect(await readFile(file + '.1', 'utf8')).toBe(full)
  expect(await readFile(file + '.2', 'utf8')).toBe('prior 1')
  expect((await records(file))[0].event).toBe('service.ready')
})

test.skipIf(process.platform !== 'win32').each(['', '.1', '.2'])(
  'Windows sharing lock %j: protected archives survive a failed rotation and the next logger recovers', async lockSuffix => {
    const file = path.join(root, 'localmd.log')
    const initial = [full, 'last archive', 'oldest archive']
    for (const [i, data] of initial.entries()) await writeFile(i ? file + '.' + i : file, data)
    const lock = spawn(path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference='Stop'; $h=[IO.File]::Open($env:LOCALMD_TEST_LOG_LOCK,'Open','Read','ReadWrite');" +
        "try{[Console]::WriteLine('ready');[void][Console]::ReadLine()}finally{$h.Dispose()}"],
      { windowsHide: true, stdio: 'pipe', env: { ...process.env, LOCALMD_TEST_LOG_LOCK: file + lockSuffix } })
    const finished = once(lock, 'close')
    try {
      const ready = once(lock.stdout, 'data')
      const signalled = await Promise.race([ready.then(([bytes]) => bytes.toString().trim()), finished.then(() => 'closed')])
      expect(signalled).toBe('ready')
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const writer = logger(root, { maxBytes: 256, archives: 2 })
      writer.record('service.ready')
      await writer.close()
      expect(warn).toHaveBeenCalledTimes(1)
      // Nothing could replace .2: ALL old archives must still be recoverable.
      expect(await readFile(file + '.1', 'utf8')).toBe(initial[1])
      expect(await readFile(file + '.2', 'utf8')).toBe(initial[2])
      const pending = (await readdir(root)).filter(name => name.includes('.rotate-'))
      expect(pending).toHaveLength(lockSuffix ? 1 : 0)
      expect(await readFile(lockSuffix ? path.join(root, pending[0]) : file, 'utf8')).toBe(full)
    } finally {
      lock.stdin.end('\n')
      await finished
    }
    const next = logger(root, { maxBytes: 256, archives: 2 })
    next.record('service.stopped')
    await next.close()
    expect((await readdir(root)).sort()).toEqual(['localmd.log', 'localmd.log.1', 'localmd.log.2'])
    expect(await readFile(file + '.1', 'utf8')).toBe(full)
    expect(await readFile(file + '.2', 'utf8')).toBe(initial[1])
    expect((await records(file))[0].event).toBe('service.stopped')
  }, 15_000)
