import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { compareVersions } from './version-diff'
import { AlertTriangle, ArchiveRestore, ArrowDown, ArrowLeft, Check, Copy as CopyIcon, FileClock, FileText, ImageOff, Images, LoaderCircle, X } from 'lucide-react'
import { api, archivedImage, dateTime, message, nameOf, sizeOf, timestamp, type Version } from './api'
import { imageTargets, replaceImage } from './imageRefs'
import { type BufferDoc, workspace as ws } from './workspace'
import { CopyPath, copyValue, nativePath } from './filePaths'

import SettingsPane, { type SettingsView, type WorkspacePreferences } from './SettingsPane'
import './dialogs.css'
import './settings.css'

const dismiss = () => ws.dialog()

type PanelProps = {
  title: ReactNode; children: ReactNode; subtitle?: string; copySubtitle?: string; subtitleAction?: string; context?: string; wide?: boolean; variant?: 'settings'
  onDismiss?: () => void; lightDismiss?: boolean; leading?: ReactNode; badge?: ReactNode; focusKey?: string
}
export function Panel({ title, subtitle, copySubtitle, subtitleAction, context, children, wide = false, variant, onDismiss = dismiss, lightDismiss = false, leading, badge, focusKey }: PanelProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const pointerOutside = useRef(false)
  const id = useId()
  useLayoutEffect(() => {
    const el = ref.current!
    const opener = document.activeElement
    el.showModal()
    heading.current?.focus({ preventScroll: true })
    return () => {
      el.close()
      const fallback = document.querySelector<HTMLElement>('[data-dialog-return]') ?? document.querySelector<HTMLElement>('main button:not(:disabled)')
      const restore = opener instanceof HTMLElement && opener.isConnected && opener !== document.body ? opener : fallback
      if (restore && !document.querySelector('dialog[open]')) restore.focus({ preventScroll: true })
    }
  }, [])
  useLayoutEffect(() => {
    if (focusKey === undefined) return
    heading.current?.focus({ preventScroll: true })
  }, [focusKey])
  function outside(el: HTMLElement, x: number, y: number) {
    const b = el.getBoundingClientRect()
    return x < b.left || x > b.right || y < b.top || y > b.bottom
  }
  return <dialog ref={ref} className={'md-panel' + (wide ? ' wide' : '') + (variant ? ' md-panel-' + variant : '')} aria-labelledby={id} aria-describedby={context ? id + '-context' : undefined}
    onCancel={e => { e.preventDefault(); onDismiss() }}
    onKeyDown={e => {
      // Handle keyboard dismissal before the browser's native close watcher.
      // Repeated Esc can otherwise close a dialog even after a previous cancel was vetoed.
      // Leave IME candidate windows and native select popups to the browser.
      if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing &&
          e.nativeEvent.keyCode !== 229 && !(e.target instanceof HTMLSelectElement)) {
        e.preventDefault(); e.stopPropagation(); if (!e.repeat) onDismiss(); return
      }
      if (e.key !== 'Tab' || e.altKey || e.ctrlKey || e.metaKey) return
      const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')].filter(el => {
        if (!el.getClientRects().length || el.tabIndex < 0 || el.closest('[inert]')) return false
        if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name || el.checked) return true
        return ![...e.currentTarget.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked')].some(radio => radio.name === el.name && radio.form === el.form)
      })
      if (!items.length) { e.preventDefault(); heading.current?.focus(); return }
      if (e.shiftKey && (document.activeElement === items[0] || document.activeElement === heading.current)) {
        e.preventDefault(); items[items.length - 1].focus()
      } else if (!e.shiftKey && document.activeElement === items[items.length - 1]) {
        e.preventDefault(); items[0].focus()
      }
    }}
    onPointerDown={e => { pointerOutside.current = e.button === 0 && e.target === e.currentTarget && outside(e.currentTarget, e.clientX, e.clientY) }}
    onPointerCancel={() => { pointerOutside.current = false }}
    onPointerUp={e => {
      const beganOutside = pointerOutside.current; pointerOutside.current = false
      if (lightDismiss && beganOutside && e.target === e.currentTarget && outside(e.currentTarget, e.clientX, e.clientY)) onDismiss()
    }}>
    <header className="panel-header">
      <div className="panel-heading">
        {leading || badge
          ? <div className="panel-title-row">
              {leading}
              <h2 ref={heading} tabIndex={-1} id={id}>{title}</h2>
              {badge}
            </div>
          : <h2 ref={heading} tabIndex={-1} id={id}>{title}</h2>}
        {subtitle && <p className="panel-subtitle" title={subtitle}>{copySubtitle ? <CopyPath path={copySubtitle} action={subtitleAction}>{subtitle}</CopyPath> : subtitle}</p>}
        {context && <p className="panel-context" id={id + '-context'}>{context}</p>}
      </div>
      <button type="button" className="icon panel-close" title="关闭" aria-label="关闭对话框" onClick={onDismiss}><X /></button>
    </header>
    {children}
  </dialog>
}

function PanelActions({ detail, secondary, children }: { detail?: ReactNode; secondary?: ReactNode; children: ReactNode }) {
  return <footer className="panel-footer">
    {detail && <div className="panel-action-detail">{detail}</div>}
    <div className="panel-actions">
      {secondary && <div className="panel-secondary">{secondary}</div>}
      <div className="panel-primary">{children}</div>
    </div>
  </footer>
}

function Busy({ children }: { children: ReactNode }) {
  return <span className="panel-busy" role="status"><LoaderCircle size={15} className="spin" aria-hidden="true" />{children}</span>
}

function Diff({ from, to, before, after }: { from: string; to: string; before: string; after: string }) {
  const {parts,approximate} = useMemo(() => compareVersions(from, to), [from, to])
  const contentId = useId()
  const content = useRef<HTMLPreElement>(null)
  const firstChange = useRef<HTMLSpanElement>(null)
  const firstIndex = parts.findIndex(part => part.added || part.removed)
  // A different comparison always starts at its own top, not at a previous jump's offset.
  useLayoutEffect(() => { if (content.current) content.current.scrollTop = 0 }, [parts])
  const jump = () => {
    const pane = content.current
    const line = firstChange.current?.getClientRects()[0]
    if (!pane || !line) return
    // Bound the scroll to the diff: scrollIntoView can also move the dialog's body.
    const top = pane.getBoundingClientRect().top + pane.clientTop
    const inset = Number.parseFloat(getComputedStyle(pane).paddingTop) || 0
    pane.scrollTop += line.top - top - inset
  }

  return <div className="diff" role="region" aria-label={before + "与" + after + "的差异"}>
    {from === to
      ? <p className="diff-same" role="status">两个版本的内容相同。</p>
      : <div className="legend">
        <span className="removed">− {before}</span><span className="added">+ {after}</span>
        {firstIndex >= 0 && <button type="button" className="diff-jump" aria-controls={contentId} onClick={jump}>
          <ArrowDown size={14} aria-hidden="true" />跳到首处变更
        </button>}
      </div>}
    {approximate && <p className="panel-context">差异范围较大，已按区段标示；区段内可能包含未改动的行。</p>}
    <pre id={contentId} ref={content} tabIndex={0} aria-label="差异内容">{parts.map((part, i) => <span ref={i === firstIndex ? firstChange : undefined} className={part.added ? 'added' : part.removed ? 'removed' : ''} key={i}>{part.value}</span>)}</pre>
  </div>
}

function Conflict({ doc }: { doc: BufferDoc }) {
  const incoming = doc.conflict!
  const [left, setLeft] = useState<'mine' | 'base'>('mine')
  const [manual, setManual] = useState(false)
  const [text, setText] = useState(doc.text)
  const [reviewedRev, setReviewedRev] = useState(incoming.baseRev)
  const stale = reviewedRev !== incoming.baseRev
  const [confirmExit, setConfirmExit] = useState<'dismiss' | 'switch'>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const editedMerge = useRef(false)
  const mergeField = useRef<HTMLTextAreaElement>(null)
  const safeChoice = useRef<HTMLButtonElement>(null)
  const mergeToggle = useRef<HTMLButtonElement>(null)
  const focusToggle = useRef(false)
  const leave = () => {
    if (busy) return
    if (confirmExit) { setConfirmExit(undefined); return }
    if (editedMerge.current && text !== doc.text) setConfirmExit('dismiss')
    else dismiss()
  }
  useLayoutEffect(() => {
    if (confirmExit) safeChoice.current?.focus({ preventScroll: true })
    else if (manual) mergeField.current?.focus()
    else if (focusToggle.current) { focusToggle.current = false; mergeToggle.current?.focus({ preventScroll: true }) }
  }, [confirmExit, manual])
  const toggleMerge = () => {
    if (!manual) { setManual(true); return }
    if (editedMerge.current && text !== doc.text) { setConfirmExit('switch'); return }
    setManual(false)
  }
  const discardMerge = () => {
    if (confirmExit === 'dismiss') { dismiss(); return }
    focusToggle.current = true; setText(doc.text); editedMerge.current = false; setConfirmExit(undefined); setManual(false)
  }
  async function resolve(content?: string) {
    if (busy || stale || confirmExit || !doc.writable) return
    setError(''); setBusy(true)
    try { await doc.resolve(incoming, content) }
    catch (e) { setError(message(e)) }
    finally { setBusy(false) }
  }
  const unavailable = !doc.writable || stale || busy
  return <Panel wide onDismiss={leave} title={<><AlertTriangle size={19} /> 处理外部修改</>} subtitle={doc.label} copySubtitle={nativePath(doc.file.rootId, doc.file.path)}
    context="磁盘内容已更改，自动保存已暂停。">
    <div className="dialog-content conflict">
      {stale && <div className="panel-callout panel-warning">
        <p role="status">磁盘内容再次变化，请核对最新差异。</p>
        <button type="button" className="plain" disabled={busy} onClick={() => setReviewedRev(incoming.baseRev)}>已核对最新磁盘版</button>
      </div>}
      <div className="compare-options">
        <div className="selector" role="group" aria-label="与磁盘版本比较">
          <button aria-pressed={left === 'mine'} onClick={() => setLeft('mine')}>我的版本</button>
          <button aria-pressed={left === 'base'} onClick={() => setLeft('base')}>原始版本</button>
        </div>
        <span>与磁盘版比较</span>
      </div>
      <Diff from={left === 'mine' ? doc.text : doc.disk.text} to={incoming.text}
        before={left === 'mine' ? '我的版本' : '原始版本'} after="磁盘版本" />
      {manual && <label className="merge">合并结果<textarea ref={mergeField} spellCheck={false} readOnly={busy} value={text} onChange={e => { editedMerge.current = true; setText(e.target.value) }} /></label>}
      {(error || doc.draftError || doc.error) && <p className="panel-callout panel-error" role="alert">{error || doc.draftError || doc.error}</p>}
    </div>
    {confirmExit ? <PanelActions detail={<p className="panel-error-text" role="alert">{confirmExit === 'switch' ? '退出合并会放弃尚未应用的手动合并文本，原文件不会改变。' : '关闭会放弃尚未应用的手动合并文本，原文件不会改变。'}</p>}>
      <button ref={safeChoice} className="plain" onClick={() => setConfirmExit(undefined)}>继续合并</button>
      <button className="plain danger" onClick={discardMerge}>放弃这次合并</button>
    </PanelActions> : <PanelActions
      detail={busy ? <Busy>正在处理版本…</Busy> : !doc.writable ? '当前只读，无法应用版本。' : stale ? '核对最新磁盘版后才能应用。' :
        manual ? '保存合并结果会写入原文件。' : '采用磁盘版不会写回文件；保留我的版本会写入原文件。'}
      secondary={<button ref={mergeToggle} className="plain" disabled={busy} onClick={toggleMerge}>{manual ? '退出合并' : '手动合并'}</button>}>
      {!manual && <button className="plain" disabled={unavailable} onClick={() => void resolve()}>采用磁盘版</button>}
      <button className="primary" disabled={unavailable} onClick={() => void resolve(manual ? text : doc.text)}>{manual ? '保存合并结果' : '保留我的版本'}</button>
    </PanelActions>}
  </Panel>
}

function History({ doc, drafts }: { doc: BufferDoc; drafts: boolean }) {
  const [versions, setVersions] = useState<Version[]>()
  const [selection, setSelection] = useState<string>()
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState<{ version: string; text: string }>()
  const [confirm, setConfirm] = useState<{ action: 'delete' | 'restore'; signature: string }>()
  const [busy, setBusy] = useState(false)
  const cancelConfirm = useRef<HTMLButtonElement>(null)
  const restoreButton = useRef<HTMLButtonElement>(null)
  const discardButton = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef<'delete' | 'restore' | undefined>(undefined)
  const entries = drafts ? doc.drafts.map(d => ({ time: d.updatedAt, size: new Blob([d.text]).size, version: d.branch })) : versions
  const selected = entries?.find(entry => entry.version === selection) ?? entries?.[0]
  const draft = drafts ? doc.drafts.find(d => d.branch === selected?.version) : undefined
  const version = drafts ? undefined : selected?.version
  const text = drafts ? draft?.text : loaded?.version === version ? loaded?.text : undefined
  // Bind any irreversible confirmation to its actual target, including a
  // draft's revision, rather than to a row that may move or be replaced.
  const signature = draft ? JSON.stringify([draft.branch, draft.updatedAt, draft.editSeq]) : version
  const pending = confirm?.signature === signature ? confirm?.action : undefined
  useEffect(() => {
    if (drafts) return
    let live = true
    api<Version[]>(doc.url + '/history').then(items => { if (live) setVersions(items) })
      .catch(e => { if (live) setError(message(e)) })
    return () => { live = false }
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
  useLayoutEffect(() => {
    if (pending) { cancelConfirm.current?.focus({ preventScroll: true }); return }
    const target = restoreFocus.current
    restoreFocus.current = undefined
    if (target) (target === 'delete' ? discardButton : restoreButton).current?.focus({ preventScroll: true })
  }, [pending])
  const cancelPending = () => { restoreFocus.current = pending; setConfirm(undefined) }
  const allow = doc.editable && !doc.dirty && !doc.saving && text !== undefined
  const leave = () => { if (busy) return; if (pending) cancelPending(); else dismiss() }
  async function discard() {
    if (busy || !draft || !doc.writable || !signature) return
    if (pending !== 'delete') { setConfirm({ action: 'delete', signature }); return }
    setBusy(true); setError('')
    try { await doc.discard(draft); setSelection(undefined); setConfirm(undefined) }
    catch (e) { setError(message(e)); setConfirm(undefined) }
    finally { setBusy(false) }
  }
  function restore() {
    if (!allow || !signature) return
    if (draft) { doc.restore(draft); return }
    if (pending !== 'restore') { setConfirm({ action: 'restore', signature }); return }
    if (!version || text === undefined) return
    dismiss()
    void doc.save({ version, text })
  }
  const emptyHistory = !drafts && !error && entries?.length === 0
  return <Panel wide={!emptyHistory} lightDismiss={!pending && !busy} onDismiss={leave}
    title={<><FileClock size={19} /> {drafts ? '恢复草稿' : '版本历史'}</>} subtitle={doc.label} copySubtitle={nativePath(doc.file.rootId, doc.file.path)}
    context={drafts ? '草稿可恢复到编辑区，不会直接写入原文件。' : entries?.length ? '选择一个历史版本，先比对，再决定是否恢复。' : undefined}>
    <div className={'dialog-content history' + (emptyHistory ? ' empty-history' : '')}>
      {error && <p className="panel-callout panel-error" role="alert">{error}</p>}
      {!entries && !error && <div className="panel-loading"><Busy>正在读取版本…</Busy></div>}
      {entries?.length === 0 && <div className="empty-panel" role="status"><ArchiveRestore aria-hidden="true" />{drafts ? '没有其他草稿' : '暂无历史版本。每次保存修改前会备份原文件。'}</div>}
      {!!entries?.length && <div className="history-grid">
        <section className="history-versions">
          <h3>{drafts ? '草稿' : '历史版本'} <span>{entries.length}</span></h3>
          <div className="version-list" role="group" aria-label={drafts ? '草稿列表' : '版本列表'}>{entries.map(entry =>
            <button key={entry.version} disabled={busy} aria-pressed={entry.version === selected?.version} onClick={() => { setSelection(entry.version); setConfirm(undefined) }}>
              <strong>{dateTime(entry.time)}</strong><span>{sizeOf(entry.size)}</span>
            </button>)}</div>
        </section>
        {text !== undefined ? <Diff from={doc.text} to={text} before="当前内容" after={drafts ? '草稿' : '历史版本'} /> : !error && <div className="panel-loading"><Busy>正在读取差异…</Busy></div>}
      </div>}
    </div>
    {pending ? <PanelActions detail={busy ? <Busy>正在丢弃草稿…</Busy> : <p className={pending === 'delete' ? 'panel-error-text' : ''} role="status">{pending === 'delete' ? '所选草稿将永久丢弃，原文件不会改变。' : '所选版本将写入原文件，当前版本会先备份。'}</p>}>
      <button ref={cancelConfirm} className="plain" disabled={busy} onClick={cancelPending}>返回</button>
      {pending === 'delete'
        ? <button className="plain danger" disabled={busy || !doc.writable} onClick={() => void discard()}>确认永久丢弃</button>
        : <button className="primary" disabled={!allow} onClick={restore}>确认写入原文件</button>}
    </PanelActions> : <PanelActions
      detail={selected && doc.dirty ? '请先保存当前修改。' : !doc.editable && selected ? '当前文档只读，无法恢复。' : undefined}
      secondary={draft && <button ref={discardButton} className="plain danger" disabled={!doc.writable} onClick={() => void discard()}>丢弃草稿</button>}>
      <button className="plain" onClick={dismiss}>{emptyHistory ? '关闭' : '取消'}</button>
      {selected && <button ref={restoreButton} className="primary" disabled={!allow} onClick={restore}>{drafts ? '恢复到编辑区' : '恢复此版本'}</button>}
    </PanelActions>}
  </Panel>
}

export function ImageLibrary({ doc, onDismiss=dismiss }: { doc: BufferDoc; onDismiss?:()=>void }) {
  const [items, setItems] = useState<Array<{ path: string; src?: string; managed?: string; error?: string }>>([])
  const [proposal, setProposal] = useState<{ base: string; next: string; path: string }>()
  const [previewPath, setPreviewPath] = useState('')
  const [actualSize, setActualSize] = useState(false)
  const thumbs = useRef(new Map<string, HTMLButtonElement>())
  const proposalButtons = useRef(new Map<string, HTMLButtonElement>())
  const proposalBack = useRef<HTMLButtonElement>(null)
  const returnTo = useRef<{ path: string; from: 'proposal' | 'preview' } | undefined>(undefined)
  const zoomToggle = useRef<HTMLButtonElement>(null)
  const preview = previewPath ? items.find(item => item.path === previewPath && item.src) : undefined
  const closePreview = () => { returnTo.current = { path: previewPath, from: 'preview' }; setPreviewPath(''); setActualSize(false) }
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
  const leaveProposal = () => { if (proposal) returnTo.current = { path: proposal.path, from: 'proposal' }; setProposal(undefined) }
  useLayoutEffect(() => {
    if (preview) { zoomToggle.current?.focus({ preventScroll: true }); return }
    if (proposal) { proposalBack.current?.focus({ preventScroll: true }); return }
    const origin = returnTo.current
    returnTo.current = undefined
    if (origin) (origin.from === 'proposal' ? proposalButtons : thumbs).current.get(origin.path)?.focus()
  }, [preview, proposal])
  const staleProposal = !!proposal && proposal.base !== doc.text
  return <Panel wide={!!preview || !!proposal || paths.length > 2} lightDismiss={!proposal} onDismiss={preview ? closePreview : proposal ? leaveProposal : onDismiss}
    title={<><Images size={19} /> {preview ? '图片预览' : proposal ? '确认图片引用' : '文档图片'}</>}
    subtitle={preview?.path ?? proposal?.path ?? doc.label}
    copySubtitle={preview?.path ?? proposal?.path ?? nativePath(doc.file.rootId, doc.file.path)}
    subtitleAction={preview || proposal ? '复制图片引用' : '复制文件路径'}
    context={preview ? undefined : proposal ? '先比对引用。应用只会修改编辑区，不会直接写入原文件。' : '查看当前文档引用的图片和集中库状态。'}>
    <div className="dialog-content media-content">
      {error && <p className="bad" role="alert">{error}</p>}
      {preview ? <div className={'gallery-preview' + (actualSize ? ' original-size' : '')} tabIndex={0} role="region" aria-label="图片内容"><img src={preview.src} alt={preview.path} /></div> :
        proposal ? <Diff from={proposal.base} to={proposal.next} before="现有引用" after="集中图片库" /> :
        !paths.length ? <div className="empty-panel"><Images />当前文档未找到 Markdown 图片。可在编辑器中粘贴或拖入图片。</div> :
        <><div className={paths.length === 1 ? 'gallery gallery-single' : 'gallery'}>{items.map(item => <article key={item.path}>
          {item.src ? <button className="image-thumb" aria-label={'预览 ' + item.path}
            ref={el => { if (el) thumbs.current.set(item.path, el); else thumbs.current.delete(item.path) }}
            onClick={() => { setActualSize(false); setPreviewPath(item.path) }}><img src={item.src} alt="" /></button> : <span className="gallery-unavailable" aria-hidden="true"><ImageOff size={18} /></span>}
          <div className="gallery-path"><CopyPath path={item.path} action="复制图片引用">{item.path}</CopyPath></div>
          {!item.src && <p className="bad">{item.error}</p>}
          {item.src && (!item.managed ? <small className="bad">集中库不可用</small> : item.path === item.managed
            ? <small><Check size={13} /> 已入库</small>
            : <button className="plain" disabled={!doc.editable}
              ref={el => { if (el) proposalButtons.current.set(item.path, el); else proposalButtons.current.delete(item.path) }} onClick={() => {
              const base = doc.text
              const next = replaceImage(base, item.path, item.managed!)
              if (next === base) setError('无法定位原始引用，请在分屏模式手动修改。')
              else setProposal({ base, next, path: item.path })
            }}>改用集中副本</button>)}
        </article>)}</div>{items.length < paths.length && <p className="panel-loading" role="status">正在读取图片（{items.length}/{paths.length}）…</p>}</>}
    </div>
    <PanelActions detail={staleProposal ? <p className="panel-error-text" role="status">编辑区内容已变化，请返回并重新生成差异。</p> : undefined}
      secondary={preview && <button ref={zoomToggle} className="plain" aria-pressed={actualSize} onClick={() => setActualSize(!actualSize)}>{actualSize ? '适应窗口' : '查看原始尺寸'}</button>}>
      <button ref={proposalBack} className="plain" onClick={() => preview ? closePreview() : proposal ? leaveProposal() : onDismiss()}>{preview ? '返回图片列表' : proposal ? '返回图片列表' : '关闭'}</button>
      {proposal && <button className="primary" disabled={!doc.editable || staleProposal}
        onClick={() => { doc.edit(proposal.next, true); onDismiss() }}>应用到编辑区</button>}
    </PanelActions>
  </Panel>
}

function CloseDocument({ doc }: { doc: BufferDoc }) {
  const [pending, setPending] = useState<'draft' | 'save'>()
  const [error, setError] = useState('')
  const busy = !!pending || doc.saving
  async function close(mode: 'draft' | 'save') {
    if (busy) return
    setError(''); setPending(mode)
    try {
      if (mode === 'draft') {
        if (await doc.flush() && doc.draftSeq === doc.seq) ws.close(doc, true)
      } else if (await doc.save() && !doc.dirty) ws.close(doc, true)
    } catch (e) { setError(message(e)) }
    finally { setPending(undefined) }
  }
  return <Panel title={<><FileText size={18} /> 关闭文档</>} subtitle={doc.label} copySubtitle={nativePath(doc.file.rootId, doc.file.path)} onDismiss={() => { if (!busy) dismiss() }}
    context="编辑区的修改尚未写入原文件。">
    <div className="dialog-content">
      <dl className="panel-details close-details">
        <dt>保留草稿</dt><dd>只保存到 LocalMD 草稿；原文件不变。</dd>
        <dt>保存原文件</dt><dd>{doc.editable ? '先写入原文件，成功后再关闭。' : '当前不能写入原文件，可返回处理或保留草稿。'}</dd>
      </dl>
      {(error || doc.draftError || doc.error) && <p className="panel-callout panel-error" role="alert">{error || doc.draftError || doc.error}</p>}
    </div>
    <PanelActions detail={pending ? <Busy>{pending === 'draft' ? '正在保留草稿…' : '正在保存原文件…'}</Busy> : undefined}
      secondary={<button className="plain" disabled={busy} onClick={dismiss}>取消</button>}>
      <button className={doc.editable ? 'plain' : 'primary'} disabled={busy} onClick={() => void close('draft')}>保留草稿并关闭</button>
      {doc.editable && <button className="primary" disabled={busy} onClick={() => void close('save')}>保存并关闭</button>}
    </PanelActions>
  </Panel>
}

function SettingsDialog({ preferences }: { preferences: WorkspacePreferences }) {
  const [view, setView] = useState<SettingsView>('preferences')
  return <Panel variant="settings" lightDismiss focusKey={view}
    leading={view === 'local'
      ? <button type="button" className="icon panel-back" title="返回设置" aria-label="返回设置" onClick={() => setView('preferences')}><ArrowLeft size={18} aria-hidden="true" /></button>
      : undefined}
    badge={view === 'local' ? <span className="settings-badge">只读</span> : undefined}
    title={view === 'local' ? '本机配置' : '设置'}>
    <SettingsPane preferences={preferences} view={view} onViewChange={setView} />
  </Panel>
}

export default function Dialogs({ preferences }: { preferences: WorkspacePreferences }) {
  const doc = ws.active
  const review=ws.closeReview
  if(review){
    const changed=review.docs.filter(d=>d.dirty||d.conflict)
    return <Panel title="关闭标签" subtitle={`将关闭 ${review.docs.length} 个标签`} context="以下修改尚未写入原文件。保存失败时，所有标签都会保留。" onDismiss={()=>ws.cancelCloseReview()}>
      <div className="dialog-content"><ul className="close-review-list">{changed.map(d=><li key={d.id}><CopyPath path={nativePath(d.file.rootId, d.file.path)} action="复制文件路径">{d.label}</CopyPath>{d.conflict?'（外部修改）':''}</li>)}</ul>
        {review.error&&<p role="alert" className="panel-callout panel-error">{review.error}</p>}</div>
      <PanelActions detail={review.busy?<Busy>正在处理…</Busy>:'保留草稿不会写入原文件。'} secondary={<button className="plain" disabled={review.busy} onClick={()=>ws.cancelCloseReview()}>取消</button>}>
        <button className="plain" disabled={review.busy} onClick={()=>void ws.resolveCloseReview('draft')}>保留草稿并关闭</button>
        <button className="primary" disabled={review.busy||changed.some(d=>!d.editable)} onClick={()=>void ws.resolveCloseReview('save')}>保存并关闭</button>
      </PanelActions></Panel>
  }
  if (ws.modal === 'settings') return <SettingsDialog preferences={preferences} />
  if (!doc || !ws.modal) return null
  if (ws.modal === 'history' || ws.modal === 'drafts') return <History key={doc.id + ws.modal} doc={doc} drafts={ws.modal === 'drafts'} />
  if (ws.modal === 'conflict' && doc.conflict) return <Conflict key={doc.id} doc={doc} />
  if (ws.modal === 'images') return <ImageLibrary key={doc.id} doc={doc} />
  if (ws.modal === 'takeover') return <Panel title={<><FileText size={18} /> 接管编辑权</>} subtitle={doc.label} copySubtitle={nativePath(doc.file.rootId, doc.file.path)}
    context="其他标签页会转为只读。">
    <div className="dialog-content"><p>接管后会重新核对磁盘内容。其他标签页中尚未保存的草稿可以单独恢复。</p></div>
    <PanelActions><button className="plain" onClick={dismiss}>取消</button><button className="primary" onClick={() => { dismiss(); void doc.acquire(true) }}>确认接管</button></PanelActions>
  </Panel>
  if (ws.modal === 'close') return <CloseDocument key={doc.id} doc={doc} />
  return null
}

export function Copy({ doc }: { doc: BufferDoc }) {
  return <button className="text-button" onClick={() => void copyValue(doc.text, { success: '已复制正文' })}><CopyIcon size={14} /> 复制正文</button>
}

export function DocumentInfo({ doc, onDismiss }: { doc: BufferDoc; onDismiss: () => void }) {
  const format = doc.disk.format
  const path = nativePath(doc.file.rootId, doc.file.path)
  return <Panel title={<><FileText size={18} /> 文档信息</>} onDismiss={onDismiss} lightDismiss>
    <div className="dialog-content"><dl className="panel-details">
      <dt>文件名</dt><dd>{nameOf(doc.file)}</dd>
      <dt>文件路径</dt><dd><CopyPath path={path} action="复制文件路径" /></dd>
      <dt>磁盘大小</dt><dd>{sizeOf(doc.file.size)}</dd>
      <dt>最后修改</dt><dd>{dateTime(timestamp(doc.file.mtimeNs))}</dd>
      <dt>编码 / 换行</dt><dd>{format ? (format.bom ? 'UTF-8 BOM' : 'UTF-8') + ' · ' + (format.eol === '\r\n' ? 'CRLF' : format.eol === '\r' ? 'CR' : 'LF') : '不可用'}</dd>
      <dt>编辑权限</dt><dd>{doc.editable ? '可编辑' : '只读'}</dd>
      <dt>保存方式</dt><dd>{ws.session.save.mode === 'auto' ? '自动保存到原文件' : '手动保存到原文件'}</dd>
    </dl></div>
    <PanelActions><button className="primary" onClick={onDismiss}>完成</button></PanelActions>
  </Panel>
}

export function Shortcuts({ onDismiss }: { onDismiss: () => void }) {
  return <Panel title="快捷键说明" onDismiss={onDismiss} lightDismiss>
    <div className="dialog-content"><dl className="panel-details shortcuts">
      <dt>搜索文件</dt><dd><kbd>Ctrl</kbd> + <kbd>K</kbd></dd>
      <dt>保存原文件</dt><dd><kbd>Ctrl</kbd> + <kbd>S</kbd></dd>
      <dt>选择搜索结果</dt><dd><kbd>↑</kbd> / <kbd>↓</kbd></dd>
      <dt>打开选中的结果</dt><dd><kbd>Enter</kbd></dd>
      <dt>关闭当前文档（主界面）</dt><dd><kbd>Alt</kbd> + <kbd>W</kbd></dd>
      <dt>关闭一个标签</dt><dd>鼠标中键点击标签</dd>
      <dt>跳转到文内标题（编辑时）</dt><dd><kbd>Ctrl</kbd> + 单击目录链接</dd>
      <dt>关闭菜单、浮层或对话框</dt><dd><kbd>Esc</kbd></dd>
      <dt>切换控件焦点</dt><dd><kbd>Tab</kbd> / <kbd>Shift</kbd> + <kbd>Tab</kbd></dd>
    </dl></div><PanelActions><button className="primary" onClick={onDismiss}>完成</button></PanelActions>
  </Panel>
}
