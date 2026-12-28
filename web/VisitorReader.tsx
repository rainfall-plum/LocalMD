import { useEffect, useRef, useState } from 'react'

import {imageCopyHost,imageCopyFailed} from '../editor/image-copy'
import type {NestedOrderedMarkers} from '../shared/listMarkerStyle'

type Props = {
  nestedOrderedMarkers:NestedOrderedMarkers
  docId: string
  value: string
  theme: 'dark' | 'light'
  fullWidth: boolean
  onSearch: () => void
  onFollow: (href: string) => void
  jump?: { anchor: string; seq: number }
  onJumpSent: (seq: number) => void
}

/** Same offline sandbox as the editor, but a different host. It has no write or upload
 * capability and does not bootstrap an editor session. Local HTTP is not a secure
 * context in browsers on a LAN, so the handshake uses getRandomValues, not randomUUID. */
export default function VisitorReader(props: Props) {
  const latest = useRef(props)
  latest.current = props
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [copyError,setCopyError]=useState(0)
  useEffect(()=>{if(!copyError)return;const id=setTimeout(()=>setCopyError(0),5000);return ()=>clearTimeout(id)},[copyError])
  const [outline, setOutline] = useState(false)
  const current = useRef<MessagePort | null>(null)
  const pending = useRef<MessagePort | null>(null)
  const resources = useRef<AbortController | null>(null)

  function appearance(open: boolean) {
    return { type: 'appearance', legacyOrderedMarkers:latest.current.nestedOrderedMarkers, reading: true, theme: latest.current.theme, fullWidth: latest.current.fullWidth,
      toolbar: 'hidden', canSearch: true, outlineOpen: open }
  }
  function teardown() {
    resources.current?.abort()
    resources.current = null
    pending.current?.close()
    pending.current = null
    current.current?.close()
    current.current = null
  }

  useEffect(() => teardown, [])
  useEffect(() => {
    if (ready || failed) return
    const timeout = window.setTimeout(() => { teardown(); setFailed(true) }, 20000)
    return () => clearTimeout(timeout)
  }, [ready, failed])
  useEffect(() => { current.current?.postMessage(appearance(outline)) }, [outline, props.theme, props.fullWidth, props.nestedOrderedMarkers])
  useEffect(() => {
    current.current?.postMessage({ type: 'state', mode: 'sv', readOnly: true, value: props.value })
  }, [props.value])
  const sentJump = useRef(0)
  useEffect(() => {
    if (!ready || !current.current || !props.jump || sentJump.current === props.jump.seq) return
    sentJump.current = props.jump.seq
    current.current.postMessage({ type: 'jump', ...props.jump })
    props.onJumpSent(props.jump.seq)
  }, [ready, props.jump, props.onJumpSent])
  useEffect(() => {
    if (!outline) return
    function close() { setOutline(false) }
    function escape(e: KeyboardEvent) { if (e.key === 'Escape') close() }
    document.addEventListener('click', close, true)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('click', close, true); document.removeEventListener('keydown', escape) }
  }, [outline])

  function connect(frame: Window | null) {
    if (!frame) return
    teardown()
    const ports = new MessageChannel()
    const client = ports.port1
    const imageCopy=imageCopyHost(doc=>current.current===client&&latest.current.docId===doc&&document.hasFocus()&&
      document.activeElement instanceof HTMLIFrameElement&&document.activeElement.contentWindow===frame,()=>setCopyError(n=>n+1))
    pending.current = client
    const controller = new AbortController()
    resources.current = controller
    const challenge = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('')
    client.onmessage = async ({ data }) => {
      if (data?.type === 'hello' && data.challenge === challenge && pending.current === client) {
        pending.current = null
        current.current = client
        if(window.isSecureContext&&typeof navigator.clipboard?.write==='function')client.postMessage({type:'enableImageCopy'})
        client.postMessage(appearance(false))
        client.postMessage({ type: 'state', mode: 'sv', readOnly: true, value: latest.current.value })
        return
      }
      if (current.current !== client) return
      if(imageCopy.command(data,latest.current.docId))return
      switch (data?.type) {
        case 'ready': setReady(true); break
        case 'failed': teardown(); setFailed(true); break
        case 'search': latest.current.onSearch(); break
        case 'follow': if (typeof data.href === 'string') latest.current.onFollow(data.href); break
        case 'outlineToggle': setOutline(data.open === true); break
        case 'resource': {
          if (!Number.isSafeInteger(data.id)) return
          try {
            if (data.kind !== 'image' || typeof data.input !== 'string' || !data.input.length || data.input.length > 4096)
              throw new Error('此资源未共享')
            const doc=latest.current.docId
            const url = '/api/visitor/docs/' + encodeURIComponent(doc) + '/images?path=' + encodeURIComponent(data.input)
            const response = await fetch(url, { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal })
            if (!response.ok || !/^image\/(png|jpeg|gif|webp)\b/i.test(response.headers.get('content-type') ?? ''))
              throw new Error('图片不可用')
            const result = await response.blob()
            if (current.current === client){
              imageCopy.remember(data.id,doc,result)
              client.postMessage({ type: 'reply', id: data.id, result })
            }
          } catch {
            if (current.current === client) client.postMessage({ type: 'reply', id: data.id, error: '资源不可用，已保留原文' })
          }
          break
        }
      }
    }
    frame.postMessage({ type: 'connect', challenge }, '*', [ports.port2])
  }
  if (failed) return <section className="guest-fallback"><p role="status">排版暂不可用，以下为只读原文。</p><pre>{props.value}</pre></section>
  return <>{!!copyError&&<p className="guest-notice" role="status">{imageCopyFailed}</p>}<iframe className="guest-reader" title="Markdown 阅读器" sandbox="allow-scripts" referrerPolicy="no-referrer"
    src="/editor.html" aria-busy={!ready} onLoad={e => connect(e.currentTarget.contentWindow)} /></>
}
