import { expect, test } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loadConfig } from '../src/config.js'
import { createDiagnosticLog } from '../src/logging.js'
import { createServer } from '../src/server.js'

test('only unexpected authenticated HTTP failures are logged, with no raw error or request data', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'localmd-api-log-'))
  const logs = path.join(root, 'logs')
  const log = createDiagnosticLog(logs)
  let server: Awaited<ReturnType<typeof createServer>> | undefined
  try {
    const notes = path.join(root, 'notes')
    await mkdir(notes)
    await writeFile(path.join(notes, 'note.md'), '# Fixture')
    const cfg = loadConfig('localmd.example.yaml')
    cfg.roots = [{ id: 'notes', path: notes, access: 'edit' }]
    cfg.storage.stateDir = path.join(root, 'state')
    cfg.storage.imageDir = path.join(root, 'images')
    cfg.plantuml.enabled = false
    server = await createServer(cfg, log)
    server.app.get('/api/log-fixture', async () => { throw Error('RAW_PRIVATE_SENTINEL') })
    const host = new URL(server.origin).host
    const headers = { host, origin: server.origin }
    const health = await server.app.inject({ url: '/api/health', headers })
    expect(health.statusCode).toBe(200)
    const forbidden = await server.app.inject({ url: '/api/log-fixture', headers })
    expect(forbidden.statusCode).toBe(401)
    const session = await server.app.inject({
      url: '/api/session', method: 'POST', headers, payload: { ticket: server.ticket().split('#')[1] },
    })
    expect(session.statusCode).toBe(200)
    const cookie = String(session.headers['set-cookie']).split(';')[0]
    const failed = await server.app.inject({ url: '/api/log-fixture?opaque=QUERY_SENTINEL', headers: { ...headers, cookie } })
    expect(failed.statusCode).toBe(500)
    expect(failed.body).not.toContain('RAW_PRIVATE_SENTINEL')
    await log.close()
    const text = await readFile(path.join(logs, 'localmd.log'), 'utf8')
    expect(text).not.toContain('SENTINEL')
    expect(text).not.toContain(cookie)
    expect(text.trim().split('\n').map(line => JSON.parse(line))).toEqual([
      { time: expect.any(String), event: 'http.server-error', status: 500 },
    ])
  } finally {
    try { await server?.close() } finally {
      await log.close()
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  }
})
