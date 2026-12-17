import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ChevronsDownUp, ChevronDown, ChevronRight, Clock3, FileText, Folder, FolderOpen, ListTree, LockKeyhole, PanelLeftClose, Search, Settings2, X } from 'lucide-react'
import { clock, dateTime, fullPath, nameOf, timestamp, type Catalog, type Entry } from './api'
import { workspace as ws } from './workspace'
const mark = '/mark.svg'

type Tree = { key: string; label: string; online: boolean; children: Map<string, Tree>; docs: Entry[] }
type Row = { depth: number; key: string } & ({ file: Entry } | { dir: Tree; expanded: boolean })
const compare = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare

function buildTree({ roots, docs }: Catalog) {
  const trees = new Map<string, Tree>()
  for (const root of roots) trees.set(root.id, { key: root.id, label: root.id, online: root.online, children: new Map(), docs: [] })
  for (const file of docs) {
    let dir = trees.get(file.rootId)
    if (!dir) continue
    for (const label of file.path.split(/[\\/]/).slice(0, -1)) {
      if (!dir.children.has(label)) dir.children.set(label, { key: dir.key + '/' + label, label, online: true, children: new Map(), docs: [] })
      dir = dir.children.get(label)!
    }
    dir.docs.push(file)
  }
  return trees
}

function rowsOf(trees: Map<string, Tree>, closed: Set<string>) {
  const result: Row[] = []
  const visit = (dir: Tree, depth: number) => {
    const expanded = !closed.has(dir.key)
    result.push({ key: dir.key, dir, depth, expanded })
    if (!expanded) return
    ;[...dir.children.values()].sort((a, b) => compare(a.label, b.label)).forEach(item => visit(item, depth + 1))
    dir.docs.sort((a, b) => compare(a.path, b.path)).forEach(file => result.push({ key: file.docId, file, depth: depth + 1 }))
  }
  trees.forEach(tree => visit(tree, 0))
  return result
}

function relative(ns: string) {
  const date = new Date(timestamp(ns))
  const today = new Date()
  if (date.toDateString() === today.toDateString()) return clock(date.getTime())
  today.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return '昨天'
  return date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

function FileRow({ file, recent, onOpen }: { file: Entry; recent?: boolean; onOpen: () => void }) {
  const selected = ws.active?.id === file.docId
  return <button type="button" className={'file-row' + (selected ? ' selected' : '')} aria-current={selected || undefined}
    onClick={() => { void ws.open(file); onOpen() }} title={fullPath(file) + ' · ' + dateTime(timestamp(file.mtimeNs))}>
    <FileText size={15} /><span className="truncate">{nameOf(file)}</span>
    {file.access === 'read' && <LockKeyhole size={12} />}
    {recent && <time>{relative(file.mtimeNs)}</time>}
  </button>
}

const rowHeight = 33
function FileTree({ rows, toggle, onOpen }: { rows: Row[]; toggle: (key: string) => void; onOpen: () => void }) {
  const viewport = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState(0)
  const [height, setHeight] = useState(600)
  const id = ws.active?.id
  useLayoutEffect(() => {
    const el = viewport.current!
    const resize = new ResizeObserver(() => setHeight(el.clientHeight))
    resize.observe(el)
    return () => resize.disconnect()
  }, [])
  useEffect(() => {
    const el = viewport.current!
    const i = rows.findIndex(row => 'file' in row && row.file.docId === id)
    if (i >= 0 && (i * rowHeight < el.scrollTop || (i + 1) * rowHeight > el.scrollTop + el.clientHeight)) {
      el.scrollTop = Math.max(0, i * rowHeight - el.clientHeight / 2)
    }
  }, [id])
  const start = Math.max(0, Math.min(rows.length - 1, Math.floor(offset / rowHeight)) - 10)
  const end = Math.min(rows.length, start + Math.ceil(height / rowHeight) + 20)
  return <div className="tree-body" ref={viewport} onScroll={e => setOffset(e.currentTarget.scrollTop)}>
    <div style={{ height: start * rowHeight }} />
    {rows.slice(start, end).map(row => <div key={row.key} className="tree-row" style={{ paddingLeft: Math.min(8, row.depth) * 13 }}>
      {'dir' in row
        ? <button type="button" className={'folder-row' + (row.depth ? '' : ' root-row')} onClick={() => toggle(row.key)} aria-expanded={row.expanded}
            title={row.depth ? row.key : ws.catalog.roots.find(root => root.id === row.key)?.path}>
            {row.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {row.expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
            <span className="truncate">{row.dir.label}</span>
            {!row.dir.online && <small className="bad">离线</small>}
          </button>
        : <FileRow file={row.file} onOpen={onOpen} />}
    </div>)}
    <div style={{ height: Math.max(0, rows.length - end) * rowHeight }} />
  </div>
}

type SidebarProps = { input: RefObject<HTMLInputElement | null>; close: () => void; onOpen: () => void }
export default function Sidebar({ input, close, onOpen }: SidebarProps) {
  const [query, setQuery] = useState('')
  const [closed, setClosed] = useState(new Set<string>())
  const [recentOpen, setRecentOpen] = useState(true)
  const [allRecent, setAllRecent] = useState(false)
  const { catalog, active } = ws
  const filter = query.trim().toLowerCase()
  const trees = useMemo(() => buildTree(catalog), [catalog])
  const rows = useMemo<Row[]>(() => filter
    ? catalog.docs.filter(f => fullPath(f).toLowerCase().includes(filter)).map(file => ({ file, depth: 0, key: file.docId }))
    : rowsOf(trees, closed), [filter, catalog, trees, closed])
  useEffect(() => {
    if (active) setClosed(old => new Set([...old].filter(key => !active.label.startsWith(key + '/'))))
  }, [active])
  function toggle(key: string) {
    setClosed(old => {
      const next = new Set(old)
      if (old.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const allClosed = [...trees.keys()].every(key => closed.has(key))
  return <aside className="sidebar">
    <header className="brand"><img src={mark} alt="" width={30} height={30} /><strong>LocalMD</strong>
      <button className="icon push" title="收起侧栏" onClick={close}><PanelLeftClose /></button>
    </header>
    <div className="search"><Search size={16} /><input ref={input} aria-label="搜索文件" placeholder="搜索文件" value={query}
      onChange={e => setQuery(e.target.value)} onKeyDown={e => {
        if (e.key === 'Escape') { setQuery(''); input.current?.blur() }
        if (e.key === 'Enter' && filter && rows[0] && 'file' in rows[0]) { void ws.open(rows[0].file); onOpen() }
      }} />
      {query ? <button className="icon" title="清空搜索" onClick={() => setQuery('')}><X /></button> : <kbd>Ctrl K</kbd>}
    </div>
    {!filter && <section className="recent">
      <div className="section-heading">
        <button className="heading-label" onClick={() => setRecentOpen(!recentOpen)} aria-expanded={recentOpen}>
          <Clock3 size={15} />最近修改{recentOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        {recentOpen && catalog.docs.length > 5 && <button className="subtle push" onClick={() => setAllRecent(!allRecent)}>{allRecent ? '收起' : '全部'}</button>}
      </div>
      {recentOpen && <div className="recent-items">
        {allRecent
          ? <FileTree rows={catalog.docs.map(file => ({ file, depth: 0, key: file.docId }))} toggle={toggle} onOpen={onOpen} />
          : catalog.docs.slice(0, 5).map(file => <FileRow key={file.docId} file={file} recent onOpen={onOpen} />)}
        {!catalog.docs.length && <p className="muted empty-small">暂无文档</p>}
      </div>}
    </section>}
    <div className="section-heading">
      <span className="heading-label"><ListTree size={16} />{filter ? '搜索结果' : '目录树'}<span className="count">{filter ? rows.length : catalog.docs.length}</span></span>
      {!filter && <button className="icon push" title={allClosed ? '展开目录' : '折叠目录'} onClick={() => setClosed(new Set(allClosed ? [] : trees.keys()))}><ChevronsDownUp /></button>}
    </div>
    {rows.length ? <FileTree key={filter ? 'search' : 'tree'} rows={rows} toggle={toggle} onOpen={onOpen} />
      : <p className="muted empty-small">{filter ? '没有匹配的文件' : '暂无目录'}</p>}
    <footer className="side-bottom"><span className={'dot' + (ws.online ? '' : ' disconnected')} />
      {ws.online ? '本机监听中' : '正在重连'}<button className="icon push" title="查看配置" onClick={() => ws.dialog('settings')}><Settings2 /></button>
    </footer>
  </aside>
}
