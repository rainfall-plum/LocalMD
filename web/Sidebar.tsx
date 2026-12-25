import { tools } from './LibraryTools'
import { SearchCode } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { Check, ChevronsDownUp, ChevronDown, ChevronRight, Clock3, FileText, Folder, FolderOpen, ListTree, LockKeyhole, PanelLeftClose, Pin, RotateCcw, Search, Settings2, X } from 'lucide-react'
import { clock, dateTime, fullPath, nameOf, timestamp, type Catalog, type Entry } from './api'
import { workspace as ws } from './workspace'
import { BrandMark } from './BrandMark'
import { FileCaption, compactParentLabels, distinctParentLabels } from './navigationLabels'
import { readPref, writePref, asBool } from './navPrefs'

import { Panel, PanelActions } from './Panel'
import type { Move } from './useReorder'
import { useTreePointerSort } from './useTreePointerSort'
import { groupOf, itemId, reorder, sorted, type Order } from './treeOrder'

type Tree = { key: string; label: string; online: boolean; children: Map<string, Tree>; docs: Entry[] }
type Row = { depth: number; key: string } & ({ file: Entry } | { dir: Tree; expanded: boolean })
const compare = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' }).compare

function buildTree({ roots, docs, folders }: Catalog) {
  const trees = new Map<string, Tree>()
  for (const root of roots) trees.set(root.id, { key: root.id, label: root.id, online: root.online, children: new Map(), docs: [] })
  function ensure(rootId:string, parts:string[]) {
    let dir = trees.get(rootId)
    if (!dir) return
    for (const label of parts) {
      if (!dir.children.has(label)) dir.children.set(label, { key: dir.key + '/' + label, label, online: true, children: new Map(), docs: [] })
      dir = dir.children.get(label)!
    }
    return dir
  }
  for (const folder of folders ?? []) ensure(folder.rootId,folder.path.split('/'))
  for (const file of docs) ensure(file.rootId,file.path.split(/[\\/]/).slice(0,-1))?.docs.push(file)
  return trees
}

// Keep disclosure state for this workspace session, including when its drawer unmounts.
// New folders, a fresh launch and newly registered roots always start collapsed.
let sessionOpen = new Set<string>()
function folderKeys(tree: Tree, into = new Set<string>()) {
  into.add(tree.key)
  for (const child of tree.children.values()) folderKeys(child, into)
  return into
}
function rowsOf(trees: Map<string, Tree>, opened: Set<string>, order: Order) {
  const result: Row[] = []
  const folder = (dir: Tree, depth: number): Row => ({ key: dir.key, dir, depth, expanded: opened.has(dir.key) })
  function visit(rows: Row[]) {
    const ordered=sorted(rows, order)
    for (const row of [...ordered.filter(r=>'file' in r&&r.file.directoryPage),...ordered.filter(r=>!('file' in r&&r.file.directoryPage))]) {
      result.push(row)
      if (!('dir' in row) || !row.expanded) continue
      const depth = row.depth + 1
      const folders = [...row.dir.children.values()].sort((a, b) => compare(a.label, b.label))
      const files = [...row.dir.docs].sort((a, b) => compare(a.path, b.path))
      visit([...folders.map(dir => folder(dir, depth)), ...files.map(file => ({ key: file.docId, file, depth }))])
    }
  }
  visit(Array.from(trees.values(), tree => folder(tree, 0)))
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

function FileRow({ file, recent, onOpen, option, context, flatContext }: { file: Entry; recent?: boolean; onOpen: () => void; option?: { index: number; highlighted: boolean; total:number }; context?: string; flatContext?: string }) {
  const selected = ws.active?.id === file.docId || ws.folder?.data.indexDocId === file.docId
  const name = nameOf(file), filepath = fullPath(file), date = recent ? relative(file.mtimeNs) : undefined
  return <button type="button" className={'file-row' + (selected && !recent && !option ? ' selected' : '') + (option?.highlighted ? ' highlighted' : '')} aria-current={selected || undefined}
    data-menu-doc={option ? undefined : file.docId} id={option ? 'quick-result-' + option.index : undefined} role={option ? 'option' : undefined} aria-selected={option?.highlighted} tabIndex={option ? -1 : undefined}
    aria-posinset={option ? option.index+1 : undefined} aria-setsize={option?.total}
    onMouseDown={option ? e=>e.preventDefault() : undefined}
    onClick={() => { void ws.open(file, false, onOpen) }} aria-label={option ? name+' '+filepath : flatContext ? name+' '+filepath+(date?' '+date:'') : date ? name+' '+date : name}
    title={filepath + ' · ' + dateTime(timestamp(file.mtimeNs))}>
    <FileText size={15} />{option ? <span className="result-text"><FileCaption name={name} /><small className="truncate" aria-hidden="true">{context ?? filepath}</small></span> : flatContext
      ? <span className="flat-file-caption"><FileCaption name={name} /><small className="truncate flat-file-context" aria-hidden="true">{flatContext}</small></span>
      : <FileCaption name={name} />}
    {file.access === 'read' && <LockKeyhole size={12} />}
    {selected && option && <Check className="result-current" size={14} aria-hidden="true" />}
    {date && <time>{date}</time>}
  </button>
}

const rowHeight = 33
function FileTree({ rows, toggle, onOpen, cursor, hidden, searchTerm, recent, contexts, recentContexts, locate, move }: { move?: Move; locate?: {id:string}; rows: Row[]; toggle: (key: string) => void; onOpen: () => void; cursor?: number; hidden?:boolean; searchTerm?:string; recent?:boolean; contexts?: ReadonlyMap<string, string>; recentContexts?: ReadonlyMap<string, string> }) {
  const viewport = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState(0)
  const [height, setHeight] = useState(600)
  const id = ws.active?.id
  const anchored = useRef<string | undefined>(undefined)
  const heightPerRow = cursor === undefined ? rowHeight : 48
  useLayoutEffect(() => {
    const el = viewport.current!
    const resize = new ResizeObserver(() => setHeight(el.clientHeight))
    resize.observe(el)
    return () => resize.disconnect()
  }, [])
  // Different searches can have the same number of matches. Reset both the
  // real scroll and virtual window before paint; watcher refreshes keep both.
  useLayoutEffect(() => {
    if (searchTerm !== undefined) { viewport.current!.scrollTop = 0; setOffset(0) }
  }, [searchTerm])
  useEffect(() => {
    const el = viewport.current!
    if (hidden || recent || (cursor === undefined && anchored.current === id)) return
    const i = cursor ?? rows.findIndex(row => 'file' in row && row.file.docId === id)
    if (i >= 0 && cursor === undefined) anchored.current = id
    if (i >= 0 && (i * heightPerRow < el.scrollTop || (i + 1) * heightPerRow > el.scrollTop + el.clientHeight)) {
      el.scrollTop = Math.max(0, i * heightPerRow - el.clientHeight / 2)
    }
  }, [id, cursor, heightPerRow, rows.length, hidden, recent])
  useLayoutEffect(() => {
    if (!locate || hidden || recent || cursor !== undefined) return
    const i = rows.findIndex(row => 'file' in row && row.file.docId === locate.id)
    if (i >= 0 && viewport.current) {
      viewport.current.scrollTop = Math.max(0, i * heightPerRow - viewport.current.clientHeight / 2)
      setOffset(viewport.current.scrollTop)
    }
  }, [locate])
  const dragProps = useTreePointerSort(viewport, move)
  function handlers(row: Row) {
    if (!move || ('file' in row&&row.file.directoryPage)) return
    const id = itemId(row)
    return {
      ...dragProps(id, groupOf(row), 'dir' in row ? row.dir.label : nameOf(row.file)),
      onKeyDown(event: KeyboardEvent) {
        if (!event.altKey || event.ctrlKey || event.shiftKey || event.metaKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
        event.preventDefault()
        const down = event.key === 'ArrowDown'
        const peers = rows.filter(r => groupOf(r) === groupOf(row)&&!('file' in r&&r.file.directoryPage))
        const target = peers[peers.indexOf(row) + (down ? 1 : -1)]
        if (target) {
          move?.(id, itemId(target), down)
          const button = event.target as HTMLElement
          requestAnimationFrame(() => button.scrollIntoView({ block: 'nearest' }))
        }
      }
    }
  }
  const start = Math.max(0, Math.min(rows.length - 1, Math.floor(offset / heightPerRow)) - 10)
  const end = Math.min(rows.length, start + Math.ceil(height / heightPerRow) + 20)
  return <div className="tree-body" hidden={hidden} ref={viewport} role={cursor === undefined ? undefined : "listbox"} aria-label={cursor === undefined ? undefined : "搜索结果"} id={cursor === undefined ? undefined : "quick-results"} onScroll={e => setOffset(e.currentTarget.scrollTop)}>
    <div style={{ height: start * heightPerRow }} />
    {rows.slice(start, end).map((row, n) => <div key={itemId(row)} {...handlers(row)} className="tree-row" style={{ height: heightPerRow, paddingLeft: Math.min(8, row.depth) * 13 }}>
      {'dir' in row
        ? <button type="button" className={'folder-row' + (row.depth ? '' : ' root-row')} data-menu-folder={row.key} onClick={() => toggle(row.key)} aria-expanded={row.expanded}
            title={row.depth ? row.key : ws.catalog.roots.find(root => root.id === row.key)?.path}>
            {row.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {row.expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
            <span className="truncate">{row.dir.label}</span>
            {!row.dir.online && <small className="bad">离线</small>}
          </button>
        : <FileRow file={row.file} recent={recent} onOpen={onOpen} context={contexts?.get(row.file.docId)} flatContext={recentContexts?.get(row.file.docId)} option={cursor === undefined ? undefined : { index: start+n, highlighted: cursor === start+n, total:rows.length }} />}
    </div>)}
    <div style={{ height: Math.max(0, rows.length - end) * heightPerRow }} />
  </div>
}

type SidebarProps = { catalog:Catalog; activeId?:string; preferences:typeof ws.library.value; request?: { term:string; locate?:Entry }; input: RefObject<HTMLInputElement | null>; close: () => void; onOpen: () => void }
function Sidebar({ catalog, preferences, request, input, close, onOpen }: SidebarProps) {
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState(() => sessionOpen)
  const [locate,setLocate]=useState<{id:string}>()
  const [cursor, setCursor] = useState<string>()
  const [searching,setSearching] = useState(false)
  const searchBox=useRef<HTMLDivElement>(null)
  const resultsBox=useRef<HTMLElement>(null)
  const suppressFocus=useRef(false)
  const [recentOpen, setRecentOpen] = useState(() => readPref('recentOpen',true,asBool))
  const [allRecent, setAllRecent] = useState(false)
  useEffect(()=>{if(request?.locate){const file=request.locate;setSearching(false);setQuery('');setOpened(old=>{const next=new Set(old);let key=file.rootId;next.add(key);for(const part of file.path.split(/[\\/]/).slice(0,-1)){key+='/'+part;next.add(key)}return next});setLocate({id:file.docId})}else if(request){setSearching(true);setQuery(request.term);setCursor(undefined);input.current?.focus()}},[request,input])
  // Explorer copies native paths (often quoted), while the catalog stores
  // logical root IDs and slash-separated relative names. Resolve only against
  // the configured roots, never by reading the pasted path from disk.
  const filter=useMemo(()=>{
    const pathQuery=query.trim().replace(/^"([^"]+)"$/,'$1').replaceAll('\\','/')
    const q=pathQuery.toLowerCase()
    for(const root of catalog.roots){
      const base=root.path.replaceAll('\\','/').replace(/\/+$/,'').toLowerCase()
      if(base && (q===base||q.startsWith(base+'/')))return {text:q.slice(base.length).replace(/^\//,''),rootId:root.id}
    }
    // A breadcrumb supplies a catalog path beginning with the exact root ID.
    // Searching that path as a substring also matched "旧项目/…" for "项目/…".
    const slash=pathQuery.indexOf('/')
    if(slash>0){
      const root=catalog.roots.find(root=>root.id===pathQuery.slice(0,slash))
      if(root)return {text:pathQuery.slice(slash+1).toLowerCase(),rootId:root.id}
    }
    return {text:q}
  },[query,catalog.roots])
  const trees = useMemo(() => buildTree(catalog), [catalog])
  const {order,pinned,pinnedAt,favorites} = preferences
  const [confirmRestore, setConfirmRestore] = useState<string>()
  const changedGroups = useMemo(()=>pinned?Object.keys(order).filter(group=>JSON.stringify(order[group])!==JSON.stringify(pinned[group])).length:0,[order,pinned])
  const favoriteFiles = useMemo(()=>catalog.docs.filter(d=>favorites.includes(d.docId)),[catalog,favorites])
  const favoriteContexts = useMemo(()=>compactParentLabels(favoriteFiles),[favoriteFiles])
  const recentFiles = useMemo(()=>recentOpen ? allRecent ? catalog.docs : catalog.docs.slice(0, 5) : [],[catalog.docs,recentOpen,allRecent])
  const recentContexts = useMemo(()=>compactParentLabels(recentFiles),[recentFiles])
  const restoreLabel = pinned ? '恢复上次固定的目录排序' : '恢复全部目录默认排序'
  useEffect(()=>setConfirmRestore(undefined),[pinnedAt])
  const treeRows = useMemo(() => rowsOf(trees, opened, order), [trees, opened, order])
  function applyOrder(next: Order) {
    void ws.library.change({order:next})
  }
  function pinOrder() {
    // Capture unmodified and collapsed groups too, without opening them on screen.
    const all = new Set<string>()
    for (const root of trees.values()) folderKeys(root, all)
    const snapshot: Order = {}
    for (const row of rowsOf(trees, all, order)) {
      if('file' in row&&row.file.directoryPage)continue
      const group = groupOf(row)
      ;(snapshot[group] ??= []).push(itemId(row))
    }
    const next = { ...order, ...snapshot }
    void ws.library.change({order:next,pinned:next,pinnedAt:Date.now()},'已固定当前排序，之后可随时恢复。')
  }
  function restoreOrder() {
    setConfirmRestore(undefined)
    if (!confirmRestore || confirmRestore==='*') applyOrder(pinned ?? {})
    else {
      const next={...order}
      if(pinned?.[confirmRestore])next[confirmRestore]=pinned[confirmRestore]
      else delete next[confirmRestore]
      applyOrder(next)
    }
  }
  useEffect(()=>{
    function sort(e: Event) {
      const {key,by}=(e as CustomEvent<{key:string;by:string}>).detail
      const group='in:'+key
      if(by==='restore'){setConfirmRestore(group);return}
      const all=new Set<string>()
      for(const root of trees.values())folderKeys(root,all)
      const siblings=rowsOf(trees,all,order).filter(row=>groupOf(row)===group&&!('file' in row&&row.file.directoryPage))
      const ids=()=>siblings.map(itemId)
      if(by==='pin'){
        void ws.library.change({pinned:{...(pinned??order),[group]:ids()},pinnedAt:Date.now()},'已固定该目录的排序')
        return
      }
      const label=(r:Row)=>'dir' in r?r.dir.label:nameOf(r.file)
      const time=(r:Row)=>'dir' in r?0:timestamp(r.file.mtimeNs)
      siblings.sort((a,b)=>by==='time'?time(b)-time(a):compare(label(a),label(b))*(by==='desc'?-1:1))
      applyOrder({...order,[group]:ids()})
    }
    window.addEventListener('localmd:sort',sort)
    return ()=>window.removeEventListener('localmd:sort',sort)
  },[trees,order,pinned])
  function move(from: string, to: string, after: boolean) {
    const next = reorder(treeRows.filter(row=>!('file' in row&&row.file.directoryPage)), from, to, after, order)
    if (next) applyOrder(next)
  }
  const rows=useMemo<Row[]>(()=>{
    if(!searching)return []
    const matches:Row[]=[]
    for(const file of catalog.docs){
      if(filter.rootId!==undefined && file.rootId!==filter.rootId)continue
      const candidate=(filter.rootId!==undefined?file.path:fullPath(file)).toLowerCase()
      const row={file,depth:0,key:file.docId}
      // A complete pasted path denotes that document, even if a more
      // recently changed "file.md.backup.md" starts with the same path.
      if(candidate===filter.text && (filter.rootId!==undefined||filter.text.includes('/')))return [row]
      if(filter.rootId!==undefined?candidate.startsWith(filter.text):candidate.includes(filter.text))matches.push(row)
    }
    return matches
  },[searching,filter,catalog.docs])
  const searchContexts = useMemo(() => distinctParentLabels(rows.flatMap(row => 'file' in row ? [row.file] : [])), [rows])
  useLayoutEffect(()=>{sessionOpen=opened},[opened])
  useEffect(()=>{
    const alter=(event:Event)=>{
      const detail=(event as CustomEvent<{key:string;open:boolean}>).detail
      let tree:Tree|undefined
      for(const root of trees.values()){
        if(detail.key===root.key||detail.key.startsWith(root.key+'/')){
          tree=root
          for(const part of detail.key.slice(root.key.length+1).split('/').filter(Boolean))tree=tree?.children.get(part)
          break
        }
      }
      if(!tree)return
      const keys=folderKeys(tree)
      setOpened(old=>{const next=new Set(old);for(const key of keys)detail.open?next.add(key):next.delete(key);return next})
    }
    window.addEventListener('localmd:folder-disclosure',alter)
    return ()=>window.removeEventListener('localmd:folder-disclosure',alter)
  },[trees])
  useEffect(() => writePref('recentOpen',recentOpen),[recentOpen])
  // A watcher refresh can reorder results while the user is holding a choice.
  // Keep that document selected; if it disappears, Enter must not open a replacement.
  const current = cursor === undefined ? (rows.length ? 0 : -1) : rows.findIndex(row => row.key === cursor)
  function dismissSearch(keepFocus=false) {
    setQuery('');setCursor(undefined);setSearching(false)
    if(keepFocus){
      suppressFocus.current=true
      input.current?.focus({preventScroll:true})
      suppressFocus.current=false
    }
  }
  useEffect(()=>{
    if(!searching)return
    const outside=(e:PointerEvent)=>{
      const target=e.target as Node
      if(!searchBox.current?.contains(target)&&!resultsBox.current?.contains(target))dismissSearch()
    }
    const blur=()=>{if(document.activeElement?.tagName==='IFRAME')dismissSearch()}
    document.addEventListener('pointerdown',outside,true)
    window.addEventListener('blur',blur)
    return ()=>{document.removeEventListener('pointerdown',outside,true);window.removeEventListener('blur',blur)}
  },[searching])
  function accept() { dismissSearch(); input.current?.blur(); onOpen() }
  function searchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return
    if(e.key==='Escape'&&searching){e.preventDefault();dismissSearch(true);return}
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setSearching(true)
      if (rows.length) {
        const next = current < 0 ? (e.key === 'ArrowDown' ? 0 : rows.length - 1)
          : Math.max(0, Math.min(rows.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1)))
        setCursor(rows[next].key)
      }
      return
    }
    if (e.key === 'Enter' && rows[current] && 'file' in rows[current]) {e.preventDefault();void ws.open(rows[current].file, false, accept)}
  }
  function toggle(key: string) {
    setOpened(old => {
      const next = new Set(old)
      if (old.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const allClosed = [...trees.keys()].every(key => !opened.has(key))
  return <aside className="sidebar" aria-label="文件导航">
    <header className="brand"><BrandMark size={21} /><strong>LocalMD</strong>
      <button className="icon push" title="收起侧栏" onClick={close}><PanelLeftClose /></button>
    </header>
    <div className="search" ref={searchBox}><Search size={16} aria-hidden="true" /><input ref={input} type="text" autoComplete="off" role="combobox" aria-autocomplete="list" aria-controls={searching ? 'quick-results' : undefined} aria-describedby={searching && !rows.length ? 'quick-empty-description' : undefined} aria-expanded={searching} aria-activedescendant={searching && current >= 0 ? 'quick-result-'+current : undefined} aria-label="搜索文件" placeholder={searching?"文件名或路径":"搜索"} value={query}
      onFocus={()=>{if(!suppressFocus.current)setSearching(true)}} onPointerDown={()=>setSearching(true)} onChange={e => {setSearching(true);setQuery(e.target.value);setCursor(undefined)}} onKeyDown={searchKey} />
      {searching ? <button className="icon search-close" type="button" title="关闭搜索 (Esc)" aria-label="关闭搜索" onMouseDown={e=>e.preventDefault()} onClick={()=>dismissSearch(true)}><X /></button> : <kbd className="search-shortcut">Ctrl K</kbd>}
    </div>
    {!!favoriteFiles.length&&!searching&&<section className="sidebar-favorites" aria-label="收藏">
      <div className="section-heading">收藏</div>
      {favoriteFiles.map(file=><FileRow key={file.docId} file={file} flatContext={favoriteContexts.get(file.docId)} onOpen={onOpen}/>)}
    </section>}
    <section className="recent"  hidden={searching}>
      <div className="section-heading">
        <button className="heading-label" onClick={() => setRecentOpen(!recentOpen)} aria-expanded={recentOpen}>
          <Clock3 size={15} />最近修改{recentOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        {recentOpen && catalog.docs.length > 5 && <button className="subtle push" aria-expanded={allRecent} aria-controls="recent-items" onClick={() => setAllRecent(!allRecent)}>{allRecent ? '收起' : '全部'}</button>}
      </div>
      {recentOpen && <div className="recent-items" id="recent-items">
        {allRecent
          ? <FileTree rows={recentFiles.map(file => ({ file, depth: 0, key: file.docId }))} toggle={toggle} onOpen={onOpen} recent recentContexts={recentContexts} />
          : recentFiles.map(file => <FileRow key={file.docId} file={file} recent flatContext={recentContexts.get(file.docId)} onOpen={onOpen} />)}
        {!catalog.docs.length && <p className="muted empty-small">暂无文档</p>}
      </div>}
    </section>
    <div className="section-heading" hidden={searching}>
      <span className="heading-label" title="拖动同级文件夹或文档排序，也可按 Alt + ↑ / ↓"><ListTree size={16} />文件<span className="count">{catalog.docs.length}</span></span>
      <button className={'icon push tree-pin'+(changedGroups?' modified':'')} title={pinnedAt?'固定当前目录排序 · 上次固定于 '+dateTime(pinnedAt)+' · '+changedGroups+' 个目录已调整':'固定当前目录排序'} aria-label="固定当前目录排序" disabled={!trees.size} onClick={pinOrder}>
        <Pin fill={pinned ? 'currentColor' : 'none'} />
      </button>
      <button className="icon" title={restoreLabel} aria-label={restoreLabel}
        disabled={!pinned && !Object.keys(order).length} onClick={() => setConfirmRestore('*')}>
        <RotateCcw />
      </button>
      <button className="icon" title={allClosed ? '展开目录' : '折叠目录'} onClick={() => {const next=new Set<string>();if(allClosed)for(const tree of trees.values())folderKeys(tree,next);setOpened(next)}}><ChevronsDownUp /></button>
    </div>
    {treeRows.length ? <FileTree move={move} rows={treeRows} locate={locate} toggle={toggle} onOpen={onOpen} hidden={searching} />
      : <p className="muted empty-small" hidden={searching}>暂无目录</p>}
    {searching&&<section className="search-results" ref={resultsBox} aria-label="快速搜索">
      <div className="search-heading"><span>{query.trim()?'搜索结果':'最近修改'}</span><span aria-live="polite">{rows.length} 个</span></div>
      {rows.length ? <FileTree rows={rows} toggle={toggle} onOpen={accept} cursor={current} searchTerm={query} contexts={searchContexts} />
        : <div className="search-empty"><div id="quick-results" role="listbox" aria-label="搜索结果"/><div id="quick-empty-description"><p>没有匹配的文件</p><p className="muted">{query.trim()?'试试简短的文件名或目录名。':'当前没有可搜索的文件。'}</p></div></div>}
      <div className="search-hints" aria-hidden="true"><span><kbd>↑ ↓</kbd> 选择</span><span><kbd>↵</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span></div>
    </section>}
    <footer className="side-bottom"><button className="nav-settings" title="设置" onClick={() => ws.dialog('settings')}><Settings2 size={16} />设置</button>
      <button className="icon push" aria-label="全文搜索" title="全文搜索 (Ctrl + Shift + F)" onClick={()=>tools({action:'search'})}><SearchCode/></button>
    </footer>
    {confirmRestore && <Panel variant="confirm" lightDismiss title={confirmRestore==='*'?restoreLabel:'恢复当前目录排序'} leading={<RotateCcw size={18} />}
      onDismiss={() => setConfirmRestore(undefined)}>
      <div className="dialog-content">
        <p>{confirmRestore!=='*'? '将恢复「'+confirmRestore.slice(3)+'」的同级顺序，其他目录保持不变。' : pinned ? '将恢复上次固定的顺序，替换之后的排序调整。' : '将清除所有目录的手动排序，恢复默认顺序。'}</p>
        <small>仅改变侧边栏的显示顺序，磁盘上的文件和文件夹不会移动。</small>
      </div>
      <PanelActions>
        <button className="plain" onClick={() => setConfirmRestore(undefined)}>取消</button>
        <button className="primary" onClick={restoreOrder}>确认恢复</button>
      </PanelActions>
    </Panel>}
  </aside>
}

export default memo(Sidebar)
