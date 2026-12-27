import {ApiError,probeSession,type Session} from './api'

// Never accept a new service/session as though it were only a transport
// interruption. EventSource does not report HTTP status and may reconnect
// natively. Own every retry, verify the same authority before exposing events,
// and leave a changed authority to the explicit protected reconnect path.
export function watchEvents(callbacks: {
  connected: () => void
  interrupted: (expired: boolean, changed?: boolean) => void
  sameSession: (session:Session) => boolean
  message: (event: MessageEvent) => void
}) {
  let source: EventSource | undefined, timer: number | undefined
  let wait = 750, generation = 0, paused = false, ended = false
  function end(expired:boolean,changed=false){
    ended=true
    source?.close();source=undefined
    window.clearTimeout(timer);timer=undefined
    callbacks.interrupted(expired,changed)
  }
  async function verify(current:number):Promise<boolean>{
    let session:Session
    try{session=await probeSession(AbortSignal.timeout(4000))}
    catch(error){
      if(generation===current&&!paused&&!ended&&error instanceof ApiError&&error.status===401)end(true)
      return false
    }
    if(generation!==current||paused||ended)return false
    if(!callbacks.sameSession(session)){end(false,true);return false}
    return true
  }
  function retry() {
    if (paused || ended || timer !== undefined || source) return
    const current = generation
    timer = window.setTimeout(async () => {
      timer = undefined
      const same = await verify(current)
      if (generation !== current || paused || ended || source) return
      if (same) connect()
      else retry()
    }, wait)
    wait = Math.min(wait * 2, 15000)
  }
  function connect() {
    if (paused || ended || source) return
    const next = new EventSource('/api/events')
    source = next
    let verified=false
    const current=++generation
    next.onopen = () => {
      if(source!==next)return
      verified=false
      // Re-probe here too: the process may have changed between the retry
      // probe and open, even if another tab already restored the cookie.
      void verify(current).then(same=>{
        if(source!==next||generation!==current||paused||ended)return
        if(same){verified=true;wait=750;callbacks.connected()}
        else {next.close();source=undefined;generation++;callbacks.interrupted(false);retry()}
      })
    }
    next.onmessage = e => { if (source === next && verified) callbacks.message(e) }
    next.onerror = () => {
      if (source !== next) return
      verified=false
      next.close(); source = undefined;generation++
      callbacks.interrupted(false)
      retry()
    }
  }
  window.addEventListener('pagehide', () => {
    paused = true; generation++
    window.clearTimeout(timer); timer = undefined
    source?.close(); source = undefined
  })
  window.addEventListener('pageshow', (e: PageTransitionEvent) => {
    if (e.persisted) { paused = false; if(!ended)retry() }
  })
  connect()
}
