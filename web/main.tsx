import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import {
  AlertTriangle, Check, ChevronRight, Columns2, FileText, FolderOpen, History, Images,
  LoaderCircle, LockKeyhole, PanelLeftOpen, PenLine, RefreshCcw, Save, SquarePen, X,
} from 'lucide-react'
import Editor from '../editor/Editor'
import { clock, dateTime, diagram, image, nameOf, sizeOf, timestamp } from './api'
import { workspace as ws, type BufferDoc } from './workspace'
import Sidebar from './Sidebar'
import Dialogs, { Copy } from './Dialogs'
import './styles.css'

const modes = [
  ['wysiwyg', '所见即所得', SquarePen],
  ['ir', '即时渲染', PenLine],
  ['sv', '分屏预览', Columns2],
] as const

function Tabs({ show, expand }: { show: boolean; expand: () => void }) {
  const active = useRef<HTMLDivElement>(null)
  useEffect(() => active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }), [ws.active])
  return <header className="tab-bar">
    {!show && <button className="icon expand" onClick={expand} title="展开侧栏"><PanelLeftOpen /></button>}
    <div className="tabs">
      {ws.tabs.map(doc => <div key={doc.id} className={'tab' + (ws.active === doc ? ' current' : '')} ref={ws.active === doc ? active : undefined}>
        <button className="tab-name" title={doc.label} onClick={() => void ws.open(doc.file)}>
          <FileText size={15} /><span className="truncate">{nameOf(doc.file)}</span>
          {doc.conflict ? <AlertTriangle className="bad" size={13} /> : doc.dirty ? <i /> : !doc.writable && !doc.acquiring && <LockKeyhole size={12} />}
        </button>
        <button className="icon" title={'关闭 ' + nameOf(doc.file)} onClick={() => ws.close(doc)}><X /></button>
      </div>)}
      {ws.opening && !ws.tabs.some(d => d.id === ws.opening) && <LoaderCircle size={16} className="spin" />}
    </div>
    {ws.active && <div className="actions">
      <button className="icon" title="文档图片" onClick={() => ws.dialog('images')}><Images /></button>
      <button className="icon" title="版本历史" onClick={() => ws.dialog('history')}><History /></button>
      <button className="primary save" title="保存原文件 (Ctrl + S)" disabled={!ws.active.editable || ws.active.saving || !!ws.active.uploading}
        onClick={() => void ws.active?.save()}>{ws.active.saving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />}保存</button>
    </div>}
  </header>
}

function Notices({ doc }: { doc: BufferDoc }) {
  return <>
    {doc.missing
      ? <section className="banner warn"><AlertTriangle />文件已移除或暂时不可访问。<Copy doc={doc} /><button onClick={() => void doc.check()}>重试</button></section>
      : doc.disk.access !== 'edit'
        ? <section className="banner"><LockKeyhole />{doc.disk.warning || '当前文档只读'}</section>
        : !doc.lease && !doc.acquiring && <section className="banner"><LockKeyhole />当前标签只读，其他标签可能正在编辑。
          {doc.dirty && <Copy doc={doc} />}<button onClick={() => ws.dialog('takeover')}>接管编辑</button></section>}
    {doc.conflict && <section className="banner warn"><AlertTriangle />检测到外部修改，已保留双方内容。<button onClick={() => ws.dialog('conflict')}>查看差异</button></section>}
    {!!doc.drafts.length && !doc.conflict && <section className="banner"><History />发现 {doc.drafts.length} 份未提交的草稿。<button onClick={() => ws.dialog('drafts')}>查看草稿</button></section>}
    {(doc.error || doc.draftError) && <section className="banner warn"><AlertTriangle />{doc.error || doc.draftError}
      <Copy doc={doc} /><button onClick={() => { doc.error = ''; void doc.flush(); void doc.check() }}>重试检查</button></section>}
  </>
}

function status(doc: BufferDoc) {
  if (doc.saving) return '正在保存…'
  if (doc.uploading) return '正在上传图片…'
  if (doc.conflict) return '发生冲突'
  if (doc.error || doc.draftError) return '等待处理'
  if (doc.acquiring) return '正在打开…'
  if (!doc.editable) return '只读'
  if (doc.dirty) return doc.draftSeq === doc.seq ? '草稿已保存 ' + clock(doc.draftAt) : '未保存'
  return doc.savedAt ? '已写入原文件 ' + clock(doc.savedAt) : '已同步'
}

function DocumentView({ doc }: { doc: BufferDoc }) {
  const { format, warning } = doc.disk
  const eol = format?.eol === '\r\n' ? 'CRLF' : format?.eol === '\r' ? 'CR' : 'LF'
  const large = doc.file.size > ws.session.ui.maxFileMiB * 1048576
  return <>
    <div className="document-bar">
      <div className="breadcrumb" title={doc.label}><FolderOpen size={15} />
        {doc.label.split('/').map((part, i) => <span key={i}>{i > 0 && <ChevronRight size={13} />}<span className="truncate">{part}</span></span>)}
      </div>
      {!large && <div className="selector" aria-label="编辑模式">
        {modes.map(([mode, title, Icon]) => <button key={mode} title={title} aria-label={title} aria-pressed={doc.mode === mode}
          disabled={doc.composing || !!doc.uploading} onClick={() => {
            if (doc.mode === mode) return
            void doc.flush()
            doc.mode = mode
            ws.update()
          }}><Icon size={15} /><span>{title}</span></button>)}
      </div>}
    </div>
    <Notices doc={doc} />
    <div className="editing">
      {large || (warning && !doc.text) ? <pre className="raw">{doc.text || warning}</pre> :
        <Editor docId={doc.id} value={doc.text} mode={doc.mode} readOnly={!doc.editable}
          onChange={text => doc.edit(text)} onSave={() => void doc.save()} onUpload={file => doc.putImage(file)}
          resolveImage={path => image(doc.id, path)} renderPlantUML={source => diagram(doc.id, source)}
          onComposing={active => { doc.composing = active; doc.schedule(); ws.update() }}
          onError={error => ws.notify(error, true)} />}
    </div>
    <footer className="status">
      <span className={doc.conflict || doc.error || doc.draftError ? 'bad' : ''}>
        {doc.editable ? doc.dirty ? <PenLine size={13} /> : <Check size={14} /> : <LockKeyhole size={12} />}{status(doc)}
      </span>
      <span>{ws.session.save.mode === 'auto' ? '自动保存' : '手动保存'}</span>
      <span className="push">{doc.text.length.toLocaleString('zh-CN')} 字符</span>
      <span className="optional" title={'修改于 ' + dateTime(timestamp(doc.file.mtimeNs))}>{sizeOf(doc.file.size)}</span>
      <span className="optional">{format?.bom ? 'UTF-8 BOM' : 'UTF-8'}</span><span className="optional">{eol}</span>
    </footer>
  </>
}

function Empty() {
  return <div className="empty">
    <div className="empty-icon"><FolderOpen size={34} /></div>
    <h1>{ws.catalog.docs.length ? '选择一份文档' : '等待 Markdown 文档'}</h1>
    {ws.catalog.docs.length ? <>
      <p>从左侧打开文件，或按 Ctrl + K 搜索。</p>
      <button className="plain" onClick={() => void ws.open(ws.catalog.docs[0])}><FileText size={16} />打开最近修改的文档</button>
    </> : <>
      <p>将 .md 文件放入以下目录，LocalMD 会自动识别。</p>
      {ws.catalog.roots.map(root => <code key={root.id}>{root.path}{!root.online && '（目录离线）'}</code>)}
      <button className="plain" onClick={() => ws.resync()}><RefreshCcw size={14} />重新检查</button>
    </>}
  </div>
}

function App() {
  useSyncExternalStore(ws.subscribe, ws.snapshot)
  const input = useRef<HTMLInputElement>(null)
  const [show, setShow] = useState(() => window.innerWidth >= 800)
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.isComposing) return
      const key = event.key.toLowerCase()
      if (key === 's' || key === 'k') event.preventDefault()
      if (ws.modal) return
      if (key === 's') void ws.active?.save()
      if (key === 'k') { setShow(true); requestAnimationFrame(() => input.current?.focus()) }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  if (ws.loading || ws.fatal) return <div className="empty">
    <img src="/mark.svg" width={44} height={44} alt="" /><h1>LocalMD</h1>
    {ws.fatal ? <><p>{ws.fatal}</p><button className="plain" onClick={() => location.reload()}>重新连接</button></> : <p>正在读取文档目录…</p>}
  </div>
  return <div className="app">
    {show && <><button aria-label="收起侧栏" className="shade" onClick={() => setShow(false)} />
      <Sidebar input={input} close={() => setShow(false)} onOpen={() => { if (window.innerWidth < 800) setShow(false) }} /></>}
    <main>
      <Tabs show={show} expand={() => setShow(true)} />
      {ws.active ? <DocumentView doc={ws.active} /> : <Empty />}
    </main>
    <Dialogs />
    {ws.notice && <div className="toast" role="status">
      {ws.notice.error ? <AlertTriangle size={16} /> : <Check size={16} />}
      <span>{ws.notice.text}</span>
      {ws.notice.file && <button onClick={() => { if (ws.notice?.file) void ws.open(ws.notice.file); ws.notice = undefined; ws.update() }}>打开</button>}
      <button className="icon" title="关闭提示" onClick={() => { ws.notice = undefined; ws.update() }}><X /></button>
    </div>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
void ws.init()