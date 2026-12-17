import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { diffLines } from 'diff'
import { AlertTriangle, ArchiveRestore, Check, Copy as CopyIcon, FileClock, FileText, Images, LoaderCircle, Settings2, X } from 'lucide-react'
import { api, archivedImage, dateTime, message, nameOf, sizeOf, type Version } from './api'
import { imageTargets, replaceImage } from './imageRefs'
import { type BufferDoc, workspace as ws } from './workspace'

const dismiss = () => ws.dialog()

function Panel({ title, children, wide = false }: { title: ReactNode; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return <dialog ref={ref} className={wide ? 'wide' : ''} onCancel={dismiss}>
    <header>{title}<button className="icon push" title="关闭" onClick={dismiss}><X /></button></header>
    {children}
  </dialog>
}

function compare(a: string, b: string) {
  if (a.length + b.length < 1_000_000) {
    const diff = diffLines(a, b, { timeout: 120 })
    if (diff) return diff
  }
  return [{ value: a, added: false, removed: true }, { value: b, added: true, removed: false }]
}

function Diff({ from, to, before, after }: { from: string; to: string; before: string; after: string }) {
  const parts = useMemo(() => compare(from, to), [from, to])
  return <div className="diff">
    <div className="legend"><span className="removed">− {before}</span><span className="added">+ {after}</span></div>
    <pre>{parts.map((part, i) => <span className={part.added ? 'added' : part.removed ? 'removed' : ''} key={i}>{part.value}</span>)}</pre>
  </div>
}

function Conflict({ doc }: { doc: BufferDoc }) {
  const incoming = doc.conflict!
  const [left, setLeft] = useState<'mine' | 'base'>('mine')
  const [manual, setManual] = useState(false)
  const [text, setText] = useState(doc.text)
  const [initial] = useState(incoming.baseRev)
  return <Panel wide title={<><AlertTriangle size={19} /> 处理外部修改</>}>
    <div className="dialog-content conflict">
      <p>{nameOf(doc.file)} 在其他程序中发生了变化。自动保存已暂停。</p>
      {initial !== incoming.baseRev && <p className="bad">磁盘内容再次变化，请核对最新差异。</p>}
      <div className="selector">
        <button aria-pressed={left === 'mine'} onClick={() => setLeft('mine')}>我的版本</button>
        <button aria-pressed={left === 'base'} onClick={() => setLeft('base')}>原始版本</button>
      </div>
      <Diff from={left === 'mine' ? doc.text : doc.disk.text} to={incoming.text}
        before={left === 'mine' ? '我的版本' : '原始版本'} after="磁盘版本" />
      {manual && <label className="merge">合并结果<textarea spellCheck={false} value={text} onChange={e => setText(e.target.value)} /></label>}
      {doc.draftError && <p className="bad">{doc.draftError}</p>}
    </div>
    <footer>
      <button className="plain" onClick={() => setManual(!manual)}>{manual ? '退出合并' : '手动合并'}</button>
      <button className="plain push" disabled={!doc.writable} onClick={() => void doc.resolve(incoming)}>采用磁盘版</button>
      <button className="primary" disabled={!doc.writable} onClick={() => void doc.resolve(incoming, manual ? text : doc.text)}>{manual ? '保存合并结果' : '保留我的版本'}</button>
    </footer>
  </Panel>
}

function History({ doc, drafts }: { doc: BufferDoc; drafts: boolean }) {
  const [versions, setVersions] = useState<Version[]>()
  const [index, setIndex] = useState(0)
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState<{ version: string; text: string }>()
  const [confirm, setConfirm] = useState<'delete' | 'restore'>()
  const draft = drafts ? doc.drafts[index] : undefined
  const version = versions?.[index]?.version
  const text = drafts ? draft?.text : loaded?.version === version ? loaded?.text : undefined
  useEffect(() => {
    if (drafts) return
    api<Version[]>(doc.url + '/history').then(setVersions).catch(e => setError(message(e)))
  }, [doc, drafts])
  useEffect(() => {
    if (!version) return
    let live = true
    setError('')
    api<{ text: string }>(doc.url + '/history/' + encodeURIComponent(version)).then(data => {
      if (live) setLoaded({ version, text: data.text })
    }).catch(e => { if (live) setError(message(e)) })
    return () => { live = false }
  }, [version, doc])
  const entries = drafts ? doc.drafts.map(d => ({ time: d.updatedAt, size: new Blob([d.text]).size, version: d.branch })) : versions
  const allow = doc.editable && !doc.dirty && !doc.saving && text !== undefined
  return <Panel wide title={<><FileClock size={19} /> {drafts ? '恢复草稿' : '版本历史'}<span className="muted truncate">{nameOf(doc.file)}</span></>}>
    <div className="dialog-content history">
      {error && <p className="bad">{error}</p>}
      {!entries && !error && <LoaderCircle className="spin" />}
      {entries?.length === 0 && <div className="empty-panel"><ArchiveRestore />{drafts ? '没有其他草稿' : '暂无历史版本。每次保存修改前会备份原文件。'}</div>}
      {!!entries?.length && <>
        <div className="version-list">{entries.map((entry, i) =>
          <button key={entry.version} aria-pressed={i === index} onClick={() => { setIndex(i); setConfirm(undefined) }}>
            <strong>{dateTime(entry.time)}</strong><span>{sizeOf(entry.size)}</span>
          </button>)}</div>
        {text !== undefined && <Diff from={doc.text} to={text} before="当前内容" after={drafts ? '草稿' : '历史版本'} />}
      </>}
    </div>
    <footer>
      {doc.dirty && <span className="muted">请先保存当前修改</span>}
      {draft && <button className="plain" disabled={!doc.writable} onClick={() => {
        if (confirm !== 'delete') { setConfirm('delete'); return }
        void doc.discard(draft).then(() => { setIndex(0); setConfirm(undefined) }).catch(e => setError(message(e)))
      }}>{confirm === 'delete' ? '确认永久丢弃' : '丢弃草稿'}</button>}
      <button className="plain push" onClick={dismiss}>取消</button>
      <button className="primary" disabled={!allow} onClick={() => {
        if (!allow) return
        if (draft) doc.restore(draft)
        else {
          if (confirm !== 'restore') { setConfirm('restore'); return }
          doc.edit(text, true)
          dismiss()
          void doc.save()
        }
      }}>{drafts ? '恢复到编辑区' : confirm === 'restore' ? '确认写入原文件' : '恢复此版本'}</button>
    </footer>
  </Panel>
}

function ImageLibrary({ doc }: { doc: BufferDoc }) {
  const [items, setItems] = useState<Array<{ path: string; src?: string; managed?: string; error?: string }>>([])
  const [proposal, setProposal] = useState<{ base: string; next: string }>()
  const [error, setError] = useState('')
  const paths = useMemo(() => [...new Set(imageTargets(doc.text).map(m => m.path))].reverse(), [doc.text])
  useEffect(() => {
    let live = true
    const urls: string[] = []
    const load = async () => {
      setItems([])
      for (const path of paths) {
        if (!live) return
        try {
          const { blob, managed } = await archivedImage(doc.id, path)
          if (!live) return
          const src = URL.createObjectURL(blob)
          urls.push(src)
          setItems(old => [...old, { path, src, managed }])
        } catch (e) {
          if (live) setItems(old => [...old, { path, error: message(e) }])
        }
      }
    }
    void load()
    return () => { live = false; urls.forEach(src => URL.revokeObjectURL(src)) }
  }, [doc, paths])
  return <Panel wide title={<><Images size={19} /> 文档图片</>}>
    <div className="dialog-content">
      {error && <p className="bad">{error}</p>}
      {proposal ? <Diff from={proposal.base} to={proposal.next} before="现有引用" after="集中图片库" /> :
        !paths.length ? <div className="empty-panel"><Images />当前文档未找到 Markdown 图片。可在编辑器中粘贴或拖入图片。</div> :
        <div className="gallery">{items.map(item => <article key={item.path}>
          {item.src ? <img src={item.src} alt="" /> : <p className="bad">{item.error}</p>}
          <span className="truncate" title={item.path}>{item.path}</span>
          {item.src && (!item.managed ? <small className="bad">集中库不可用</small> : item.path === item.managed
            ? <small><Check size={13} /> 已入库</small>
            : <button className="plain" disabled={!doc.editable} onClick={() => {
              const base = doc.text
              const next = replaceImage(base, item.path, item.managed!)
              if (next === base) setError('无法定位原始引用，请在分屏模式手动修改。')
              else setProposal({ base, next })
            }}>改用集中副本</button>)}
        </article>)}</div>}
    </div>
    <footer>
      <button className="plain push" onClick={() => proposal ? setProposal(undefined) : dismiss()}>{proposal ? '取消' : '关闭'}</button>
      {proposal && <button className="primary" disabled={!doc.editable || proposal.base !== doc.text}
        onClick={() => { doc.edit(proposal.next, true); dismiss() }}>应用到编辑区</button>}
    </footer>
  </Panel>
}

function Settings() {
  return <Panel title={<><Settings2 size={18} /> 工作区配置</>}>
    <div className="dialog-content settings">
      <p>编辑项目里的 <code>localmd.yaml</code> 并重启服务后生效。</p>
      <h3>监听目录</h3>
      {ws.catalog.roots.map(root => <div className="root-info" key={root.id}>
        <span><strong>{root.id}</strong>{root.online ? root.access === 'edit' ? '可编辑' : '只读' : '离线'}</span>
        <code>{root.path}</code>
      </div>)}
      <h3>保存方式</h3>
      <p>{ws.session.save.mode === 'auto' ? '停止输入 ' + ws.session.save.idleMs / 1000 + ' 秒后保存原文件' : '手动保存原文件（Ctrl + S）'}，空闲 {ws.session.save.draftDelayMs / 1000} 秒后保存草稿。</p>
      <h3>访问范围</h3>
      <p>仅限本机 · {location.host}</p>
    </div>
    <footer><button className="primary push" onClick={dismiss}>完成</button></footer>
  </Panel>
}

export default function Dialogs() {
  const doc = ws.active
  if (ws.modal === 'settings') return <Settings />
  if (!doc || !ws.modal) return null
  if (ws.modal === 'history' || ws.modal === 'drafts') return <History doc={doc} drafts={ws.modal === 'drafts'} />
  if (ws.modal === 'conflict' && doc.conflict) return <Conflict doc={doc} />
  if (ws.modal === 'images') return <ImageLibrary doc={doc} />
  if (ws.modal === 'takeover') return <Panel title={<><FileText size={18} /> 接管编辑权</>}>
    <div className="dialog-content">其他标签将转为只读。接管后会重新核对磁盘内容，未保存的草稿可单独恢复。</div>
    <footer><button className="plain push" onClick={dismiss}>取消</button><button className="primary" onClick={() => { dismiss(); void doc.acquire(true) }}>确认接管</button></footer>
  </Panel>
  if (ws.modal === 'close') return <Panel title={<><FileText size={18} /> 关闭文档</>}>
    <div className="dialog-content">
      <p>“{nameOf(doc.file)}”的修改尚未写入原文件。</p>
      {doc.draftError && <p className="bad">{doc.draftError}</p>}
      {doc.error && <p className="bad">{doc.error}</p>}
    </div>
    <footer>
      <button className="plain" onClick={dismiss}>取消</button>
      <button className="plain push" disabled={doc.saving} onClick={async () => {
        if (await doc.flush() && doc.draftSeq === doc.seq) ws.close(doc, true)
      }}>保留草稿并关闭</button>
      <button className="primary" disabled={!doc.editable || doc.saving} onClick={async () => {
        if (await doc.save() && !doc.dirty) ws.close(doc, true)
      }}>保存并关闭</button>
    </footer>
  </Panel>
  return null
}

export function Copy({ doc }: { doc: BufferDoc }) {
  return <button className="text-button" onClick={() => void navigator.clipboard.writeText(doc.text).then(() => ws.notify('已复制正文')).catch(() => ws.notify('无法访问剪贴板', true))}><CopyIcon size={14} /> 复制正文</button>
}
