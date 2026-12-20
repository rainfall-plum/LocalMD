import { appendFile, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'

const events = [
  'service.starting', 'service.ready', 'service.stopping', 'service.stopped',
  'service.start-failed', 'service.stop-failed', 'control.open', 'control.stop',
  'control.rejected', 'http.server-error', 'lan.status-changed',
  'storage.read-only', 'storage.recovery-deferred', 'storage.prune-failed',
] as const
const reasons = [
  'port-in-use', 'access-denied', 'unavailable', 'timeout', 'invalid', 'starting',
  'stopping', 'internal', 'enabled', 'disabled',
] as const
export type DiagnosticEvent = typeof events[number]
export type DiagnosticReason = typeof reasons[number]
export type DiagnosticFields = { status?: number; reason?: DiagnosticReason }
export type DiagnosticLog = {
  record(event: DiagnosticEvent, fields?: DiagnosticFields): void
  close(): Promise<void>
}
export type DiagnosticLogOptions = {
  maxBytes?: number
  archives?: number
  batchDelayMs?: number
  backoffMs?: number
}
const allowedEvents = new Set<string>(events)
const allowedReasons = new Set<string>(reasons)
const rateLimited = new Set<DiagnosticEvent>([
  'http.server-error', 'control.rejected', 'storage.read-only',
  'storage.recovery-deferred', 'storage.prune-failed',
])
const MAX_QUEUE = 128
const MAX_BATCH_BYTES = 16 * 1024
const REPEAT_INTERVAL_MS = 5_000

function bounded(value: number | undefined, fallback: number, min: number, max: number) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.floor(value))) : fallback
}
function absent(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

// One writer per private profile. No directory scans or timers while idle, and
// only fixed filenames below the supplied private directory can be rotated.
export function createDiagnosticLog(directory: string, options: DiagnosticLogOptions = {}): DiagnosticLog {
  const maxBytes = bounded(options.maxBytes, 1024 * 1024, 256, 16 * 1024 * 1024)
  const archives = bounded(options.archives, 3, 0, 20)
  const delay = bounded(options.batchDelayMs, 200, 0, 5_000)
  const backoff = bounded(options.backoffMs, 30_000, 0, 300_000)
  const file = path.join(directory, 'localmd.log')
  const queue: { text: string; bytes: number }[] = []
  const lastEvent = new Map<DiagnosticEvent, number>()
  let timer: NodeJS.Timeout | undefined
  let pending: Promise<void> | undefined
  let closing: Promise<void> | undefined
  let size: number | undefined
  let retryAfter = 0
  let warned = false

  async function regularSize(name: string) {
    try {
      const item = await lstat(name)
      if (!item.isFile() || item.nlink !== 1) throw Error('invalid-log-file')
      return item.size
    } catch (error) {
      if (absent(error)) return undefined
      throw error
    }
  }
  async function existingSize() {
    await mkdir(directory, { recursive: true })
    if (!(await lstat(directory)).isDirectory()) throw Error('invalid-log-directory')

    // A changed configuration takes effect during the first actual write, not
    // at idle startup. Touch only exact owned names, never directories/links.
    const current = await regularSize(file)
    const remove: string[] = []
    for (const name of await readdir(directory)) {
      const archive = /^localmd\.log\.(20|1[0-9]|[1-9])$/.exec(name)
      if (!archive) continue
      const target = path.join(directory, name)
      const previous = await regularSize(target)
      if (previous !== undefined && (Number(archive[1]) > archives || previous > maxBytes))
        remove.push(target)
    }
    if (current !== undefined && current > maxBytes) remove.push(file)
    for (const target of remove) await rm(target, { force: true })
    return current !== undefined && current <= maxBytes ? current : 0
  }
  async function rotate() {
    // Descending rename keeps the number of files bounded. If interrupted, a
    // later run will still discover the correct current log length.
    if (archives === 0) {
      if (await regularSize(file) !== undefined) await rm(file, { force: true })
    } else {
      const oldest = file + '.' + archives
      if (await regularSize(oldest) !== undefined) await rm(oldest, { force: true })
      for (let i = archives - 1; i >= 0; i--) {
        const source = i === 0 ? file : file + '.' + i
        if (await regularSize(source) === undefined) continue
        const target = file + '.' + (i + 1)
        if (await regularSize(target) !== undefined) throw Error('log-archive-in-use')
        try { await rename(source, target) }
        catch (error) { if (!absent(error)) throw error }
      }
    }
    size = 0
  }
  async function drain() {
    try {
      while (queue.length) {
        size ??= await existingSize()
        if (size + queue[0].bytes > maxBytes) await rotate()
        const limit = Math.min(maxBytes - size!, MAX_BATCH_BYTES)
        let bytes = 0, count = 0
        while (count < queue.length && bytes + queue[count].bytes <= limit) {
          bytes += queue[count].bytes
          count++
        }
        // A fixed-format record is always smaller than the minimum file cap.
        if (!count) throw Error('invalid-log-record')
        const payload = queue.splice(0, count).map(line => line.text).join('')
        await appendFile(file, payload, { encoding: 'utf8', mode: 0o600 })
        size! += bytes
      }
    } catch {
      // File locks, disk exhaustion, or missing permissions must not affect
      // note operations. Retry only when a new event arrives after backoff.
      size = undefined
      retryAfter = performance.now() + backoff
      queue.length = 0
      if (!warned) {
        warned = true
        console.warn('LocalMD 诊断日志暂不可写，不影响文档操作。')
      }
    }
  }
  function flush() {
    if (!pending && queue.length) {
      pending = drain().finally(() => {
        pending = undefined
        schedule()
      })
    }
    return pending ?? Promise.resolve()
  }
  function schedule() {
    if (!pending && !timer && !closing && queue.length) {
      timer = setTimeout(() => {
        timer = undefined
        void flush()
      }, delay).unref()
    }
  }
  return {
    record(event, fields) {
      if (closing || !allowedEvents.has(event) || queue.length >= MAX_QUEUE) return
      const now = performance.now()
      if (now < retryAfter) return
      if (rateLimited.has(event)) {
        const previous = lastEvent.get(event)
        if (previous !== undefined && now - previous < REPEAT_INTERVAL_MS) return
        lastEvent.set(event, now)
      }
      // Explicit projection and runtime allowlists, even when called by JS.
      const reason = fields?.reason
      const status = fields?.status
      const text = JSON.stringify({
        time: new Date().toISOString(), event,
        ...(typeof reason === 'string' && allowedReasons.has(reason) ? { reason } : {}),
        ...(typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
          ? { status } : {}),
      }) + '\n'
      queue.push({ text, bytes: Buffer.byteLength(text) })
      schedule()
    },
    close() {
      if (!closing) {
        clearTimeout(timer)
        timer = undefined
        closing = (async () => { do { await flush() } while (queue.length) })()
      }
      return closing
    },
  }
}
