import { mkdtemp, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createServer as reserve } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import type { Config } from '../src/config'
import { createServer } from '../src/server'

type Entry = { root: string; original: string; token: string }
type Doc = { rootId: string; path: string; docId: string }

async function loopbackPort() {
  const socket = reserve()
  await new Promise<void>((ok, fail) => socket.once('error', fail).listen(0, '127.0.0.1', ok))
  try {
    const address = socket.address()
    if (!address || typeof address === 'string') throw new Error('no fixture port')
    return address.port
  } finally { await new Promise<void>((ok, fail) => socket.close(e => e ? fail(e) : ok())) }
}

test('two roots with the same relative name restore independently after a collision and restart', async () => {
  const parent = await realpath(tmpdir())
  const tmp = await mkdtemp(path.join(parent, 'LocalMD-recycle-two-roots-'))
  const roots = ['notes-a', 'notes-b'] as const
  const relative = 'projects/review.md'
  const disk = (root: string) => path.join(tmp, root, relative)
  const a = Buffer.from('\ufeff# A 原件\r\n\r\nA\r\n')
  const b = Buffer.from('# B 原件\n\nB\n')
  const occupant = Buffer.from('later independent file\n')
  const movedOccupant = path.join(tmp, roots[0], 'projects', 'later.txt')
  let service: Awaited<ReturnType<typeof createServer>> | undefined
  let headers: Record<string, string> = {}

  try {
    const cfg = parse(await readFile('localmd.example.yaml', 'utf8')) as Config
    cfg.roots = roots.map(id => ({ id, path: path.join(tmp, id), access: 'edit' }))
    Object.assign(cfg.storage, { stateDir: path.join(tmp, 'state'), imageDir: path.join(tmp, 'images') })
    cfg.lan = { host: '192.0.2.1', port: 17682, sharesFile: path.join(tmp, 'shares.yaml') }
    cfg.plantuml.enabled = false
    for (const id of roots) await mkdir(path.dirname(disk(id)), { recursive: true })
    await writeFile(disk(roots[0]), a)
    await writeFile(disk(roots[1]), b)

    const call = (route: string, payload?: object) => fetch(service!.origin + '/api' + route, {
      method: payload ? 'POST' : 'GET', headers,
      body: payload ? JSON.stringify(payload) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(8000)
    })
    const start = async () => {
      cfg.server.port = await loopbackPort()
      service = await createServer(cfg)
      await service.app.listen({ port: cfg.server.port, host: '127.0.0.1' })
      headers = { origin: service.origin, 'content-type': 'application/json' }
      const s = await call('/session', { ticket: service.ticket().split('#')[1] })
      expect(s.status).toBe(200)
      headers.cookie = s.headers.get('set-cookie')!.split(';')[0]
      headers['x-csrf-token'] = (await s.json()).csrf
    }
    const entries = async (): Promise<Entry[]> => {
      const response = await call('/library/recycle')
      expect(response.status).toBe(200)
      return (await response.json()).entries
    }
    const catalog = async (): Promise<Doc[]> => {
      const response = await call('/catalog')
      expect(response.status).toBe(200)
      return (await response.json()).docs
    }
    const restore = (item: Entry) => call('/library/files', { action: 'restore', root: item.root, token: item.token })
    await start()
    const initial = await catalog()
    expect(initial).toHaveLength(2)
    const ids = roots.map(root => initial.find(d => d.rootId === root && d.path === relative)!.docId)
    expect(ids[0]).not.toBe(ids[1])
    for (const root of roots) {
      const result = await call('/library/files', { action: 'trash', root, source: relative })
      expect(result.status).toBe(200)
      await result.arrayBuffer()
      await expect(readFile(disk(root))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    const both = await entries()
    expect(both).toHaveLength(2)
    const [entryA, entryB] = roots.map(root => both.find(e => e.root === root && e.original === relative)!)
    expect(entryA.token).not.toBe(entryB.token)

    // A normal, unrelated file was written externally at A's former name.
    await writeFile(disk(roots[0]), occupant, { flag: 'wx' })
    const refused = await restore(entryA)
    expect(refused.status).toBe(409)
    expect((await refused.json()).code).toBe('EXISTS')
    expect(await readFile(disk(roots[0]))).toEqual(occupant)
    await expect(readFile(disk(roots[1]))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await entries()).toEqual(both)
    const restoredB = await restore(entryB)
    expect(restoredB.status).toBe(200)
    expect((await restoredB.json()).file.docId).toBe(ids[1])
    expect(await readFile(disk(roots[1]))).toEqual(b)
    expect(await readFile(disk(roots[0]))).toEqual(occupant)
    expect(await entries()).toEqual([entryA])

    await service!.close()
    service = undefined
    await start()
    expect(await entries()).toEqual([entryA])
    await rename(disk(roots[0]), movedOccupant)
    const restoredA = await restore(entryA)
    expect(restoredA.status).toBe(200)
    expect((await restoredA.json()).file.docId).toBe(ids[0])
    expect(await readFile(disk(roots[0]))).toEqual(a)
    expect(await readFile(disk(roots[1]))).toEqual(b)
    expect(await readFile(movedOccupant)).toEqual(occupant)
    expect(await entries()).toEqual([])
    expect(await catalog()).toEqual(expect.arrayContaining(roots.map((rootId, n) =>
      expect.objectContaining({ rootId, path: relative, docId: ids[n] }))))
  } finally {
    try { await service?.close() } finally {
      if (path.dirname(tmp) === parent && path.basename(tmp).startsWith('LocalMD-recycle-two-roots-')) {
        await rm(tmp, { recursive: true, force: true, maxRetries: 3 })
      }
    }
  }
}, 30000)