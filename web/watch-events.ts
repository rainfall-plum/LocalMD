// Browser EventSource retries network interruptions itself while CONNECTING,
// but a failed handshake (e.g. HTTP 503/401) can permanently set it to CLOSED.
// Keep at most one native stream or one recovery timer, never replay a write.
export function watchEvents(callbacks: {
  connected: () => void
  interrupted: (expired: boolean) => void
  message: (event: MessageEvent) => void
}) {
  let source: EventSource | undefined, timer: number | undefined
  let wait = 750, generation = 0, paused = false, expired = false
  function retry() {
    if (paused || expired || timer !== undefined || source) return
    const current = generation
    timer = window.setTimeout(async () => {
      timer = undefined
      let status = 0
      try {
        // Empty ticket checks the existing cookie; it cannot mint a new session.
        const r = await fetch('/api/session', { method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' }, body: '{"ticket":""}', signal: AbortSignal.timeout(4000) })
        status = r.status
      } catch { /* server still offline; retain the document */ }
      if (generation !== current || paused) return
      if (status === 401) { expired = true; callbacks.interrupted(true); return }
      if (status === 200) connect()
      else retry()
    }, wait)
    wait = Math.min(wait * 2, 15000)
  }
  function connect() {
    if (paused || expired || source) return
    const next = new EventSource('/api/events')
    source = next
    next.onopen = () => { if (source === next) { wait = 750; callbacks.connected() } }
    next.onmessage = e => { if (source === next) callbacks.message(e) }
    next.onerror = () => {
      if (source !== next) return
      callbacks.interrupted(false)
      if (next.readyState !== EventSource.CLOSED) return
      next.close(); source = undefined; retry()
    }
  }
  window.addEventListener('pagehide', () => {
    paused = true; generation++
    window.clearTimeout(timer); timer = undefined
    source?.close(); source = undefined
  })
  window.addEventListener('pageshow', (e: PageTransitionEvent) => {
    if (e.persisted) { paused = false; connect() }
  })
  connect()
}
