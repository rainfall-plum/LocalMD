import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import {installUiHints} from '../shared/uiHints'
import '../shared/uiHints.css'
import { ChevronRight, FileText, Folder, FolderOpen, PanelLeftOpen, Search, Settings2, X } from 'lucide-react'
import { incomingDocument } from './document-links'
import {nestedOrderedOptions,isNestedOrderedMarkers,type NestedOrderedMarkers} from '../shared/listMarkerStyle'
import VisitorReader from './VisitorReader'
import { resolveSharedLink } from './visitor-links'
import { BrandMark } from './BrandMark'
import { useSharedCatalog, useSharedDocument, type SharedEntry } from './visitor-data'
import './tokens.css'
import './visitor.css'

const compare = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare
type Branch = { key: string; name: string; children: Map<string, Branch>; files: SharedEntry[] }
const branch = (key: string, name: string): Branch => ({ key, name, children: new Map(), files: [] })
const leaf = (path: string) => path.split('/').at(-1) ?? path
const normalized = (s: string) => s.trim().normalize('NFKC').toLocaleLowerCase()
const level = (depth: number) => Math.min(depth, 5)
type Collapse = ReadonlySet<string>

function tree(docs: SharedEntry[]) {
  const roots = new Map<string, Branch>()
  for (const d of docs) {
    let node = roots.get(d.rootId)
    if (!node) { node = branch(d.rootId, d.rootId); roots.set(d.rootId, node) }
    for (const name of d.path.split('/').slice(0, -1)) {
      let child: Branch | undefined = node.children.get(name)
      if (!child) { child = branch(node.key + '/' + name, name); node.children.set(name, child) }
      node = child
    }
    node.files.push(d)
  }
  return [...roots.values()].sort((a,b) => compare(a.name,b.name))
}

function address(id: string) {
  const u = new URL(location.pathname, location.origin)
  u.searchParams.set('doc', id)
  return u.pathname + u.search
}

function Tree({ branches, current, closed, toggle, open }: {
  branches: Branch[]; current?: string; closed: Collapse; toggle: (key: string) => void; open: (id: string) => void
}) {
  function visit(b: Branch, depth: number): ReactNode {
    const expanded = !closed.has(b.key)
    return <li key={'dir:' + b.key}>
      <button type="button" className="guest-tree-row guest-dir" data-directory={b.key} data-level={level(depth)} aria-expanded={expanded} title={b.name} onClick={() => toggle(b.key)}>
        <ChevronRight size={14} className={expanded ? 'guest-down' : ''} aria-hidden="true"/>
        {expanded ? <FolderOpen size={16} aria-hidden="true"/> : <Folder size={16} aria-hidden="true"/>}<span>{b.name}</span>
      </button>
      {expanded && <ul>{[...b.children.values()].sort((a,c) => compare(a.name,c.name)).map(child => visit(child, depth + 1))}
        {[...b.files].sort((a,c) => compare(a.path,c.path)).map(d => <li key={d.id}>
          <a className="guest-tree-row guest-file" href={address(d.id)} data-doc-id={d.id} data-level={level(depth + 1)} aria-current={d.id === current ? 'page' : undefined}
            title={d.rootId + '/' + d.path} onClick={e => {
              if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
              e.preventDefault(); open(d.id)
            }}><FileText size={16} aria-hidden="true"/><span>{leaf(d.path)}</span></a>
        </li>)}</ul>}
    </li>
  }
  return <ul className="guest-tree">{branches.map(b => visit(b, 0))}</ul>
}

function Dialog({ label, close, drawer = false, onShown, children }: { label: string; close: () => void; drawer?: boolean; onShown?: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const outsidePress = useRef<number | null>(null)
  const dismiss = useRef(close)
  dismiss.current = close
  useLayoutEffect(() => {
    const d = ref.current!
    const previous = document.activeElement
    d.setAttribute('closedby', 'any')
    // Chrome's sandboxed reader has a separate input surface. A DOM hit test
    // can see the native backdrop one paint before that surface stops accepting
    // input. Give the reader's pointer lockout a paint before exposing the dialog.
    // Lock the previous surface immediately, including keyboard activation in
    // the short interval before the native modal enters the top layer.
    const background = [...(d.parentElement?.children ?? [])].filter(
      (node): node is HTMLElement => node instanceof HTMLElement && node !== d && !node.inert)
    for (const node of background) node.inert = true
    const stop = new AbortController()
    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.isComposing && !e.repeat && !d.open) {
        e.preventDefault(); e.stopPropagation(); dismiss.current()
      }
    }, { capture:true, signal:stop.signal })
    const show = () => { if (d.isConnected) { d.showModal(); stop.abort(); onShown?.() } }
    let frame = 0
    if (document.querySelector('.guest-reader')) {
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(show) })
    } else show()
    return () => {
      cancelAnimationFrame(frame); stop.abort()
      for (const node of background) node.inert = false
      d.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll:true })
    }
  }, [onShown])
  function hitsBackdrop(e: PointerEvent<HTMLDialogElement>) {
    if (e.target !== e.currentTarget) return false
    const r = e.currentTarget.getBoundingClientRect()
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
  }
  return <dialog aria-label={label} ref={ref} className={'guest-dialog' + (drawer ? ' guest-drawer' : '')}
    onCancel={e => { e.preventDefault(); close() }} onClose={close}
    onPointerDown={e => {
      // Native light dismiss on current browsers; require an outside press AND
      // release on older browsers so selecting text never accidentally dismisses.
      outsidePress.current = !('closedBy' in e.currentTarget) && e.button === 0 && hitsBackdrop(e) ? e.pointerId : null
    }} onPointerUp={e => {
      const matches = outsidePress.current === e.pointerId
      outsidePress.current = null
      if (matches && hitsBackdrop(e)) close()
    }} onPointerCancel={() => { outsidePress.current = null }}>{children}</dialog>
}

type Theme = 'system' | 'light' | 'dark'
const prefKey = 'localmd.visitor.appearance.v1'
function preferences(): { theme: Theme; full: boolean; nestedOrderedMarkers:NestedOrderedMarkers } {
  try {
    const p = JSON.parse(localStorage.getItem(prefKey) || '{}')
    return { theme: p.theme === 'dark' || p.theme === 'light' ? p.theme : 'system', full: p.full === true, nestedOrderedMarkers:isNestedOrderedMarkers(p.nestedOrderedMarkers)?p.nestedOrderedMarkers:'decimal' }
  } catch { return { theme:'system', full:false, nestedOrderedMarkers:'decimal' } }
}
function useMedia(query: string) {
  const [matches, set] = useState(() => matchMedia(query).matches)
  useEffect(() => { const m = matchMedia(query); const update = () => set(m.matches); update()
    m.addEventListener('change', update); return () => m.removeEventListener('change', update) }, [query])
  return matches
}
function GuestApp() {
  useEffect(() => installUiHints(), [])
  const catalog = useSharedCatalog()
  const [id, setId] = useState(incomingDocument)
  const [jump, setJump] = useState<{ id: string; anchor: string; seq: number }>()
  const jumpSequence = useRef(0)
  const [linkNotice, setLinkNotice] = useState(0)
  const active = catalog.data.docs.find(d => d.id === id) ?? (id === null ? catalog.data.docs[0] : undefined)
  const loaded = useSharedDocument(active?.id)
  const [q, setQ] = useState('')
  const [closed, setClosed] = useState<Collapse>(new Set())
  const [searchClosed, setSearchClosed] = useState<Collapse>(new Set())
  const [settings, setSettings] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const narrow = useMedia('(max-width: 720px)')
  const systemDark = useMedia('(prefers-color-scheme: dark)')
  const [prefs, setPrefs] = useState(preferences)
  const [saveFailed, setSaveFailed] = useState(false)
  const theme = prefs.theme === 'system' ? systemDark ? 'dark' : 'light' : prefs.theme
  const input = useRef<HTMLInputElement>(null)
  const drawerButton = useRef<HTMLButtonElement>(null)
  const searchOnOpen = useRef(false)
  const drawerShown = useCallback(() => {
    if (searchOnOpen.current) { searchOnOpen.current = false; input.current?.focus(); input.current?.select() }
  }, [])
  const shown = catalog.status === 'ready' && active && loaded.status === 'ready' && loaded.data?.id === active.id ? loaded.data : null
  const query = normalized(q)
  const matches = useMemo(() => query
    ? catalog.data.docs.filter(d => [d.rootId + '/' + d.path, d.title].some(s => normalized(s).includes(query)))
    : catalog.data.docs, [catalog.data.docs, query])
  const branches = useMemo(() => tree(matches), [matches])
  function toggle(key: string) {
    const update = query ? setSearchClosed : setClosed
    update(previous => { const next = new Set(previous); if (!next.delete(key)) next.add(key); return next })
  }
  const search = useCallback(() => {
    if (settings) return
    if (narrow && !drawer) { searchOnOpen.current = true; setDrawer(true); return }
    requestAnimationFrame(() => { input.current?.focus(); input.current?.select() })
  }, [settings,narrow,drawer])
  function choose(next: string, anchor?: string) {
    if (incomingDocument() !== next) history.pushState(null, '', address(next))
    setJump(anchor ? { id: next, anchor, seq: ++jumpSequence.current } : undefined)
    setLinkNotice(0); setId(next); setDrawer(false)
  }
  function follow(from: string, href: string) {
    if (!shown || shown.id !== from || catalog.status !== 'ready') return
    const target = resolveSharedLink(shown, href, catalog.data.docs)
    if (target) choose(target.entry.id, target.anchor)
    else setLinkNotice(n => n + 1)
  }
  useEffect(() => {
    if (!linkNotice) return
    const timer = window.setTimeout(() => setLinkNotice(0), 3000)
    return () => clearTimeout(timer)
  }, [linkNotice])
  function change(p: typeof prefs) {
    setPrefs(p)
    try { localStorage.setItem(prefKey, JSON.stringify(p)); setSaveFailed(false) }
    catch { setSaveFailed(true) }
  }
  useEffect(() => {
    const pop = () => { setJump(undefined); setLinkNotice(0); setId(incomingDocument()); setDrawer(false) }
    function key(e: KeyboardEvent) {
      if (!e.isComposing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search() }
    }
    window.addEventListener('popstate', pop); document.addEventListener('keydown',key)
    return () => { window.removeEventListener('popstate',pop); document.removeEventListener('keydown',key) }
  }, [search])
  useEffect(() => {
    if (id === null && active) { history.replaceState(null, '', address(active.id)); setId(active.id) }
  }, [id, active])
  useEffect(() => { if (!narrow) setDrawer(false) }, [narrow])
  useEffect(() => { if (!drawer) searchOnOpen.current = false }, [drawer])
  useEffect(() => { document.documentElement.dataset.theme = theme
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#262623' : '#f7f6f3')
  }, [theme])
  useEffect(() => {
    document.title = shown ? leaf(shown.path).replace(/\.(?:md|markdown)$/i, '') : '共享文档'
  }, [shown])
  const catalogBlocked = catalog.status === 'denied' || catalog.status === 'unavailable'
  const navigation = <nav aria-label="已共享文档" className="guest-nav">
    <div className="guest-brand"><BrandMark size={20}/><strong>LocalMD</strong>{narrow && <button className="guest-icon" aria-label="关闭目录" onClick={() => setDrawer(false)}><X size={18}/></button>}</div>
    <label className="guest-search"><Search size={16} aria-hidden="true"/><input ref={input} type="search" aria-label="搜索共享文档"
      placeholder="搜索共享文档" value={q} onChange={e => {
        const next = e.target.value
        if (normalized(next) !== query) setSearchClosed(new Set())
        setQ(next)
      }} onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && query && matches.length === 1) {
          e.preventDefault(); choose(matches[0].id)
        }
      }}/></label>
    <h2>已共享文档</h2>
    <div className="guest-tree-scroll">
      {branches.length > 0 ? <Tree branches={branches} current={active?.id} closed={query ? searchClosed : closed} toggle={toggle} open={choose}/> :
        <p className="guest-muted" role="status">{catalog.status === 'loading' ? '正在获取目录…' : catalogBlocked ? '目录暂不可用' : query ? '未找到匹配的文档' : '暂无共享文档'}</p>}
    </div>
  </nav>
  const closeButton = (name: string, action: () => void) => <button className="guest-icon" aria-label={name} onClick={action}><X size={18} aria-hidden="true"/></button>
  const message = catalogBlocked ? '无法访问共享服务' : catalog.status === 'loading' ? '正在获取目录…' :
    (id !== null && !active) || loaded.status === 'denied' ? '文档未共享或已移除' :
    loaded.status === 'unavailable' ? '暂时无法读取此文档' :
    !active ? '暂无共享文档' : '正在打开文档…'
  return <div className="guest-shell" data-modal-open={settings || (narrow && drawer) || undefined}>
    {!narrow && navigation}
    {narrow && drawer && <Dialog drawer label="文档目录" onShown={drawerShown} close={() => setDrawer(false)}>{navigation}</Dialog>}
    <main className="guest-main">
      <header className="guest-bar">
        {narrow && <button ref={drawerButton} className="guest-icon" aria-label="打开目录" aria-expanded={drawer} onClick={() => setDrawer(true)}><PanelLeftOpen size={18} aria-hidden="true"/></button>}
        <div className="guest-location" title={shown ? shown.rootId + '/' + shown.path : '共享文档'}>
          <span>{shown?.rootId ?? '共享文档'}</span>{shown && <><ChevronRight size={13} aria-hidden="true"/><strong>{shown.path}</strong></>}
        </div><span className="guest-readonly">只读</span>
        <button className="guest-icon" aria-label="阅读设置" title="阅读设置" onClick={() => setSettings(true)}><Settings2 size={18} aria-hidden="true"/></button>
      </header>
      {linkNotice > 0 && <p className="guest-link-notice" role="status">链接对应的文档不可访问。</p>}
      {shown ? <>{shown.truncated && <p className="guest-notice" role="status">文档较大，仅显示开头部分。</p>}
        <VisitorReader key={shown.id} docId={shown.id} value={shown.text} theme={theme} fullWidth={prefs.full} nestedOrderedMarkers={prefs.nestedOrderedMarkers} onSearch={search}
          onFollow={href => follow(shown.id, href)} jump={jump?.id === shown.id ? jump : undefined}
          onJumpSent={seq => setJump(current => current?.seq === seq ? undefined : current)}/></> :
        <section className="guest-empty" aria-live="polite"><BrandMark size={26}/><h1>{message}</h1>
          {message === '文档未共享或已移除' && <p>从目录选择其他共享文档。</p>}
          {message === '暂时无法读取此文档' && <p>连接恢复后会自动重试，当前不显示旧内容。</p>}
          {message === '暂无共享文档' && <p>此工作区还没有可供阅读的文档。</p>}
          {message === '无法访问共享服务' && <p>检查局域网连接，或请本机编辑者确认共享已开启。</p>}
          {narrow && branches.length > 0 && !active && <button onClick={() => setDrawer(true)}>查看目录</button>}
        </section>}
    </main>
    {settings && <Dialog label="阅读设置" close={() => setSettings(false)}>
      <div className="guest-dialog-title"><h2>阅读设置</h2>{closeButton('关闭阅读设置', () => setSettings(false))}</div>
      <div className="guest-pref-row"><div id="guest-theme">主题</div><div className="guest-segment" role="radiogroup" aria-labelledby="guest-theme">
        {([['system','跟随系统'],['light','浅色'],['dark','深色']] as const).map(([key, label]) => <label key={key}><input name="guest-theme" type="radio" checked={prefs.theme === key}
          onChange={() => change({...prefs, theme:key})}/><span>{label}</span></label>)}
      </div></div>
      <div className="guest-pref-row"><span id="guest-markers">子级有序列表编号</span><div className="guest-segment" role="radiogroup" aria-labelledby="guest-markers">
        {nestedOrderedOptions.map(([key,label])=><label key={key}><input name="guest-markers" type="radio" checked={prefs.nestedOrderedMarkers===key}
          onChange={()=>change({...prefs,nestedOrderedMarkers:key})}/><span>{label}</span></label>)}
      </div></div>
      <div className="guest-pref-row"><span id="guest-wide">全宽阅读</span><button type="button" role="switch" aria-labelledby="guest-wide" aria-checked={prefs.full}
        className="guest-switch" onClick={() => change({...prefs,full:!prefs.full})}><span aria-hidden="true"><i/></span></button></div>
      <p className="guest-pref-note" role="status">{saveFailed ? '浏览器未保存，本次阅读仍然生效。' : '仅影响此浏览器中的阅读显示。'}</p>
    </Dialog>}
  </div>
}
createRoot(document.getElementById('root')!).render(<GuestApp/>)
