import { useEffect, useState } from 'react'

export type SharedEntry = { id: string; rootId: string; path: string; title: string }
type Catalog = { roots: { id: string }[]; docs: SharedEntry[] }
type Document = SharedEntry & { text: string; revision?: string; truncated?: boolean }
type Load<T> = { key: string; status: 'loading' | 'ready' | 'denied' | 'unavailable'; data?: T }
const empty = { roots: [], docs: [] }
const idPattern = /^[0-9a-f]{32}$/
const catalogInterval = 4000
const documentInterval = 5000

function catalog(v: Catalog): Catalog {
  if (!Array.isArray(v.roots) || !Array.isArray(v.docs)) throw new Error()
  const known = new Set(v.roots.filter(r => typeof r?.id === 'string').map(r => r.id))
  const docs = v.docs.filter(d => d && idPattern.test(d.id) && known.has(d.rootId) && typeof d.path === 'string' && typeof d.title === 'string')
  const shown = new Set(docs.map(d => d.rootId))
  return { roots: v.roots.filter(r => shown.has(r.id)), docs }
}
function doc(v: Document, url: string): Document {
  if (!v || typeof v.text !== 'string' || !idPattern.test(v.id) || !url.endsWith('/' + v.id)) throw new Error()
  return v
}

// Keep only the current URL's validated body. HTTP storage is disabled; the
// server rechecks authorization and existence before returning an empty 304.
function useRead<T>(url: string, interval: number, parse: (raw: any, url: string) => T): Load<T> {
  const [load, setLoad] = useState<Load<T>>({ key: '', status: 'loading' })
  useEffect(() => {
    setLoad({ key: url, status: 'loading' })
    if (!url) return
    let alive = true, timer = 0, last = 0
    let active: AbortController | undefined
    let etag: string | undefined
    function clear(status: 'denied' | 'unavailable') {
      etag = undefined
      if (alive) setLoad({ key: url, status })
    }
    async function check() {
      if (!alive || active || document.hidden) return
      clearTimeout(timer)
      const controller = new AbortController()
      active = controller
      const deadline = setTimeout(() => controller.abort(), 10000)
      last = Date.now()
      const sent = etag
      try {
        const r = await fetch(url, {
          cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
          ...(sent ? { headers: { 'If-None-Match': sent } } : {})
        })
        if (!alive) return
        if (r.status === 403 || r.status === 404 || r.status === 410) { clear('denied'); return }
        if (r.status === 304 && sent) {
          // A 304 deliberately leaves the current document and the reader's
          // scroll, selection and open fold state alone.
          return
        }
        if (!r.ok) throw new Error()
        const data = parse(await r.json(), url)
        if (alive && !controller.signal.aborted) {
          etag = r.headers.get('ETag') ?? undefined
          setLoad({ key: url, status: 'ready', data })
        }
      } catch {
        clear('unavailable')
      } finally {
        clearTimeout(deadline)
        active = undefined
        if (alive && !document.hidden) timer = window.setTimeout(check, interval)
      }
    }
    function resume() { if (Date.now() - last > 500) void check() }
    function visibility() { if (document.hidden) clearTimeout(timer); else void check() }
    function restore(e: PageTransitionEvent) { if (e.persisted) void check() }
    void check()
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    window.addEventListener('pageshow', restore)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      alive = false; clearTimeout(timer); active?.abort()
      window.removeEventListener('focus', resume); window.removeEventListener('online', resume)
      window.removeEventListener('pageshow', restore); document.removeEventListener('visibilitychange', visibility)
    }
  }, [url, interval, parse])
  return load.key === url ? load : { key: url, status: 'loading' }
}
export function useSharedCatalog() {
  const state = useRead('/api/visitor/catalog', catalogInterval, catalog)
  return { ...state, data: state.data ?? empty }
}
export function useSharedDocument(id?: string) {
  return useRead(id && idPattern.test(id) ? '/api/visitor/docs/' + id : '', documentInterval, doc)
}
