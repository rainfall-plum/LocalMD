import { appendFile, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'

const events = [
  'service.starting', 'service.ready', 'service.stopping', 'service.stopped',
  'service.start-failed', 'service.stop-failed', 'control.open', 'control.stop',
  'control.rejected', 'http.server-error', 'lan.status-changed',
  'storage.read-only', 'storage.recovery-deferred', 'storage.prune-failed', 'explorer.reveal-failed',
] as const
const reasons = [
  'port-in-use', 'access-denied', 'unavailable', 'timeout', 'invalid', 'starting',
  'stopping', 'internal', 'enabled', 'disabled',
  'initial-not-browser', 'initial-intent-unverified', 'later-input-changed', 'later-foreground-changed',
  'presentation-not-confirmed', 'target-no-longer-confirmed', 'target-unconfirmed', 'window-state-unconfirmed',
  'helper-fallback', 'helper-no-result',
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
  'storage.recovery-deferred', 'storage.prune-failed', 'explorer.reveal-failed',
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
  // The staged active log is also the rotation cursor. Moving the current log
  // must succeed before touching archives (e.g. an NTFS reader can forbid
  // renames). No log bytes are copied, and there is at most one staged file.
  const staged = (step: number) => file + '.rotate-' + step
  async function finishRotation(step: number) {
    for (; step > 0; step--) {
      const from = file + '.' + step, to = file + '.' + (step + 1)
      if (await regularSize(from) !== undefined) {
        await regularSize(to) // Never replace a directory, link or hard-linked file.
        await rename(from, to) // Atomic replacement on the same volume.
      }
      // If a process stops between these renames, "from" is already absent.
      // Replaying this step keeps its new destination rather than deleting it.
      if (await regularSize(staged(step - 1)) !== undefined) throw Error('log-rotation-collision')
      await rename(staged(step), staged(step - 1))
    }
    await regularSize(file + '.1')
    await rename(staged(0), file + '.1')
  }
  async function existingSize() {
    await mkdir(directory, { recursive: true })
    if (!(await lstat(directory)).isDirectory()) throw Error('invalid-log-directory')

    // A changed configuration takes effect during the first actual write, not
    // at idle startup. Touch only exact owned names, never directories/links.
    let names = await readdir(directory)
    const pending = names.flatMap(name => {
      const m = /^localmd\.log\.rotate-(0|[1-9]|1[0-9])$/.exec(name)
      return m ? [Number(m[1])] : []
    })
    if (pending.length > 1) throw Error('log-rotation-collision')
    if (pending.length) {
      await regularSize(staged(pending[0]))
      await finishRotation(pending[0])
      names = await readdir(directory) // Retention may have changed since the interruption.
    }
    const current = await regularSize(file)
    const remove: string[] = []
    for (const name of names) {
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
    if (await regularSize(file) !== undefined) {
      if (archives === 0) await rm(file)
      else {
        const step = archives - 1
        if (await regularSize(staged(step)) !== undefined) throw Error('log-rotation-collision')
        await rename(file, staged(step))
        await finishRotation(step)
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
