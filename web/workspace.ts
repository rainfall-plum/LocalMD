import { watchEvents } from './watch-events'
import { incomingDocument, showDocumentInAddress } from './document-links'
import { documentLinkOverride, setDocumentLinksPreference, DOCUMENT_LINK_PREFERENCE_KEY } from './documentLinkPreference'
import {
  api, ApiError, readSnapshot, docPath, fullPath, message, nameOf, startSession, upload,
  type Catalog, type Draft, type Entry, type Lease, type Mode, type Session, type Snapshot,
} from './api'

type Saving = { baseRev: string; mtimeNs: string; unchanged?: boolean; pending?: boolean }
type DiskEvent = { type: string; docId?: string; epoch?: number }
export type DialogKind = 'history' | 'drafts' | 'conflict' | 'close' | 'takeover' | 'images' | 'settings'
export type Notice = { text: string; error: boolean; file?: Entry }

const tabId = crypto.randomUUID()

// Browser fetch rejects on a dropped connection. A server refusal is different:
// never turn a confirmed lost lease into a retry/acquire/takeover.
const temporarilyUnavailable = (error: unknown) => error instanceof TypeError ||
  (error instanceof ApiError && (error.status >= 500 || error.status === 408 || error.status === 429))

class Workspace {
  session!: Session
  catalog: Catalog = { roots: [], docs: [] }
  loading = true
  online = false
  eventStreamInterrupted = false
  eventSessionExpired = false
  fatal = ''
  tabs: BufferDoc[] = []
  active?: BufferDoc
  closeReview?: { docs: BufferDoc[]; busy: boolean; error: string }
  closedFiles: Entry[] = []
  modal?: DialogKind
  notice?: Notice
  opening?: string
  private revision = 0
  private listeners = new Set<() => void>()
  private opened = false
  private linkPreference = documentLinkOverride()
  get documentLinkOverride() { return this.linkPreference }
  get documentLinks() { return this.linkPreference ?? this.session?.ui.documentLinks ?? true }
  private syncDocumentAddress() {
    showDocumentInAddress(this.documentLinks ? this.active?.id : undefined)
  }
  setDocumentLinks(value: boolean | null) {
    const configDefault = this.session?.ui.documentLinks ?? true
    this.linkPreference = value === configDefault ? null : value
    const persisted = setDocumentLinksPreference(this.linkPreference)
    this.syncDocumentAddress()
    this.update()
    return persisted
  }
  private catalogTimer?: number
  private toastTimer?: number
  private refreshSeq = 0
  private openingSeq = 0

  subscribe = (callback: () => void) => {
    this.listeners.add(callback)
    return () => { this.listeners.delete(callback) }
  }
  snapshot = () => this.revision
  update = () => {
    this.revision++
    this.listeners.forEach(fn => fn())
  }
  notify(text: string, error = false, file?: Entry) {
    clearTimeout(this.toastTimer)
    this.notice = { text, error, file }
    this.update()
    this.toastTimer = window.setTimeout(() => { this.notice = undefined; this.update() }, error || file ? 8000 : 3400)
  }
  dialog(kind?: DialogKind) {
    const reviewed = this.modal === 'conflict' && kind !== 'conflict' ? this.active : undefined
    this.modal = kind
    this.update()
    // Once the review closes, reconcile a disk reversion/convergence normally.
    if (reviewed?.conflict) void reviewed.check()
  }

  async init() {
    try {
      this.session = await startSession()
      watchEvents({
        connected: () => {
          this.online = true
          this.eventStreamInterrupted = this.eventSessionExpired = false
          if (!this.loading) {
            this.resync()
            window.dispatchEvent(new Event('localmd:lan-status'))
          }
          this.update()
        },
        interrupted: expired => {
          this.online = false
          this.eventStreamInterrupted = true
          this.eventSessionExpired = expired
          this.update()
        },
        message: event => {
          const data: DiskEvent = JSON.parse(event.data)
          if (data.type === 'lan.status') {
            // No document or catalog changed. Only mounted owner settings need to re-read.
            window.dispatchEvent(new Event('localmd:lan-status'))
            return
          }
          const doc = this.tabs.find(d => d.id === data.docId)
          if (data.type === 'lease.revoked') {
            if (doc?.lease && (data.epoch === undefined || data.epoch > doc.lease.epoch)) doc.revoke()
          } else {
            if (data.type === 'doc.changed') void doc?.check()
            this.scheduleCatalog()
          }
        },
      })
      await this.refresh()
      window.addEventListener('storage', event => {
        if (event.key !== DOCUMENT_LINK_PREFERENCE_KEY && event.key !== null) return
        this.linkPreference = documentLinkOverride()
        this.syncDocumentAddress()
        this.update()
      })
      window.setInterval(() => {
        for (const doc of this.tabs) void doc.renew()
      }, this.session.lease.heartbeatSeconds * 1000)
      window.setInterval(() => {
        if (!document.hidden) void this.active?.check()
      }, 12000)
      window.addEventListener('focus', () => this.resync())
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this.tabs.forEach(doc => void doc.flush())
        else this.resync()
      })
      window.addEventListener('beforeunload', event => {
        if (this.tabs.some(d => d.saving || (d.dirty && d.draftSeq !== d.seq))) {
          event.preventDefault()
          event.returnValue = true
        }
      })
      window.addEventListener('pagehide', () => this.tabs.forEach(doc => doc.release()))
    } catch (error) {
      this.fatal = !this.session && error instanceof ApiError && error.status === 401 && incomingDocument() !== null
        ? '请先在本机用启动脚本授权此浏览器，再回到本页点“重新连接”。文档链接本身不授予访问权限。'
        : message(error)
    }
    finally { this.loading = false; this.update() }
  }

  retryInitialConnection() {
    if (this.loading) return
    // No event listeners or document have been initialized if session exchange
    // failed. Keep this shell so an unused memory-only launch ticket can be retried.
    if (this.session) { location.reload(); return }
    this.fatal = ''
    this.loading = true
    this.update()
    void this.init()
  }

  scheduleCatalog() {
    if (this.catalogTimer) return
    this.catalogTimer = window.setTimeout(() => {
      this.catalogTimer = undefined
      void this.refresh().catch(e => this.notify(message(e), true))
    }, 250)
  }
  resync() {
    this.scheduleCatalog()
    for (const doc of this.tabs) {
      void doc.renew()
      void doc.check()
    }
  }
  async refresh() {
    const serial = ++this.refreshSeq
    const catalog = await api<Catalog>('/catalog')
    if (serial !== this.refreshSeq) return
    const previous = new Set(this.catalog.docs.map(item => item.docId))
    this.catalog = catalog
    const byId = new Map(catalog.docs.map(item => [item.docId, item]))
    for (const tab of this.tabs) {
      const file = byId.get(tab.id)
      if (!file) tab.missing = true
      else {
        const changed = tab.missing || file.mtimeNs !== tab.file.mtimeNs || file.access !== tab.file.access
        tab.file = file
        if (changed) void tab.check()
      }
    }
    this.update()
    const linked = this.opened ? null : incomingDocument()
    if (linked !== null) {
      this.opened = true
      if (!this.documentLinks || !linked) showDocumentInAddress()
      // Resolve exclusively in the current authorized catalog; never accept a file path.
      const target = byId.get(linked)
      if (target) await this.open(target)
      else this.notify('此链接对应的文档已移除、已排除或不可访问。请从目录中选择文档。', true)
    } else if (!this.opened && catalog.docs.length) {
      this.opened = true
      for (const file of catalog.docs) {
        if (this.active || this.opening || await this.open(file, true)) break
      }
      if (!this.active && !this.opening) this.notify('没有可打开的文档，请检查文件编码和访问权限。', true)
    } else if (!this.loading) {
      const fresh = catalog.docs.filter(file => !previous.has(file.docId))
      if (fresh.length) this.notify(fresh.length === 1 ? '刚发现 ' + nameOf(fresh[0]) : '刚发现 ' + fresh.length + ' 份文档', false, fresh[0])
    }
  }
  select(doc?: BufferDoc) {
    if (this.active !== doc && this.active?.composing) {
      this.notify('请先完成正在输入的文字，再切换文档。')
      return
    }
    if (this.active !== doc) void this.active?.flush()
    this.modal = undefined
    this.active = doc
    this.syncDocumentAddress()
    if (doc) {
      const filename = nameOf(doc.file)
      const suffix = filename.lastIndexOf('.')
      document.title = suffix > 0 ? filename.slice(0, suffix) : filename
    } else document.title = 'LocalMD'
    this.update()
  }
  async open(file: Entry, silent = false, onSelected?: () => void) {
    if (this.active?.composing && this.active.id !== file.docId) {
      this.notify('请先完成正在输入的文字，再打开其他文档。')
      return false
    }
    if (this.active?.uploading && this.active.id !== file.docId) {
      this.notify('图片正在写入，请稍后切换文档。')
      return false
    }
    const serial = ++this.openingSeq
    this.opening = undefined
    const existing = this.tabs.find(doc => doc.id === file.docId)
    if (existing) { this.select(existing); onSelected?.(); void existing.check(); return true }
    this.opening = file.docId
    this.update()
    try {
      const disk = await readSnapshot(docPath(file.docId))
      if (serial !== this.openingSeq) return false
      const doc = new BufferDoc(file, disk)
      this.tabs.push(doc)
      this.select(doc)
      // Navigation finishes when the file is displayed, not when its independent edit lease settles.
      if (this.active === doc) onSelected?.()
      if (disk.access === 'edit') await doc.acquire()
      return true
    } catch (error) {
      if (!silent) this.notify(message(error), true)
      return false
    } finally {
      if (serial === this.openingSeq) this.opening = undefined
      this.update()
    }
  }
  closingBusy(doc: BufferDoc) { return doc.saving || !!doc.uploading || doc.acquiring || doc.composing }
  rememberClosed(doc: BufferDoc) {
    this.closedFiles=[doc.file,...this.closedFiles.filter(f=>f.docId!==doc.id)].slice(0,20)
  }
  async reopenLast() {
    const file=this.closedFiles.find(f=>this.catalog.docs.some(e=>e.docId===f.docId)&&!this.tabs.some(d=>d.id===f.docId))
    if(file && await this.open(file))this.closedFiles=this.closedFiles.filter(f=>f.docId!==file.docId)
    this.update()
  }
  requestClose(docs: BufferDoc[]) {
    if (this.closeReview || !docs.length) return
    const targets=[...new Set(docs)].filter(d=>this.tabs.includes(d))
    if (targets.some(d=>this.closingBusy(d))) { this.notify('请等待文档完成当前操作。'); return }
    if (targets.some(d=>d.dirty||d.conflict)) {
      this.closeReview={docs:targets,busy:false,error:''};this.update();return
    }
    this.finishClose(targets)
  }
  cancelCloseReview() {
    if(!this.closeReview?.busy){this.closeReview=undefined;this.update()}
  }
  async resolveCloseReview(mode:'draft'|'save') {
    const review=this.closeReview
    if(!review || review.busy)return
    review.busy=true;review.error='';this.update()
    try {
      const confirmed=new Map<BufferDoc,number>()
      for(const d of review.docs) {
        if(!this.tabs.includes(d)||this.closingBusy(d))throw new Error('文档状态已变化，请稍后重试。')
        if(d.dirty||d.conflict) {
          if(mode==='draft') {
            if(!await d.flush() || d.draftSeq!==d.seq)throw new Error(d.label+'：草稿尚未保存。')
          }else if(!d.editable||!await d.save()||d.dirty||d.conflict)throw new Error(d.label+'：未能写入原文件；标签仍然保留。')
        }
        confirmed.set(d,d.seq)
      }
      if(this.closeReview!==review || review.docs.some(d=>!this.tabs.includes(d)||d.seq!==confirmed.get(d)||this.closingBusy(d)||
        ((d.dirty||d.conflict)&&(mode==='save'||d.draftSeq!==d.seq))))
        throw new Error('文档在处理期间发生变化，本次未关闭标签。')
      this.closeReview=undefined
      this.finishClose(review.docs)
    } catch(e){review.error=message(e)}
    finally{review.busy=false;this.update()}
  }
  private finishClose(docs:BufferDoc[]) {
    const closed=new Set(docs)
    const at=this.active ? this.tabs.indexOf(this.active) : -1
    const replacement=this.tabs.slice(at+1).find(d=>!closed.has(d)) ?? this.tabs.slice(0,Math.max(0,at)).reverse().find(d=>!closed.has(d))
    for(const d of docs){d.release();this.rememberClosed(d)}
    this.tabs=this.tabs.filter(d=>!closed.has(d))
    if(this.active && closed.has(this.active)){this.active=undefined;this.select(replacement)}
    else this.update()
  }
  close(doc: BufferDoc, confirmed = false) {
    if (doc.saving || doc.uploading || doc.acquiring || doc.composing) {
      this.notify('正在处理文档，请稍后关闭。')
      return
    }
    if (doc.dirty && !confirmed) { this.select(doc); this.dialog('close'); return }
    const index = this.tabs.indexOf(doc)
    if(index<0)return
    this.rememberClosed(doc)
    doc.release()
    this.tabs = this.tabs.filter(item => item !== doc)
    if (doc === this.active) this.select(this.tabs[index] || this.tabs[index - 1])
    else this.update()
  }
}

export const workspace = new Workspace()

export class BufferDoc {
  id: string
  file: Entry
  disk: Snapshot
  text: string
  mode: Mode
  lease?: Lease
  leaseUncertain = false
  branch = crypto.randomUUID() as string
  seq = 0
  draftSeq = -1
  draftAt = 0
  drafts: Draft[]
  conflict?: Snapshot
  missing = false
  acquiring = false
  saving = false
  private restoring = false
  uploading = 0
  composing = false
  paused = false
  private actionError = ''
  private readError = ''
  get error() { return this.actionError || this.readError }
  set error(value: string) { this.actionError = value }
  draftError = ''
  savedAt = 0
  private renewing = false
  private needsCheck = false
  private checking = false
  private queuedSave = false
  private draftTimer?: number
  private maxDraftTimer?: number
  private saveTimer?: number
  private draftQueue = Promise.resolve(true)
  private draftNeedsRetry = false

  constructor(file: Entry, disk: Snapshot) {
    this.file = file
    this.id = file.docId
    this.disk = disk
    this.text = disk.text
    this.mode = workspace.session.ui.mode
    this.drafts = disk.drafts || []
  }
  get url() { return docPath(this.id) }
  get dirty() { return this.disk.text !== this.text }
  get writable() { return this.disk.access === 'edit' && !!this.lease && !this.leaseUncertain && !this.missing }
  get editable() { return this.writable && !this.conflict && !this.restoring }
  get label() { return fullPath(this.file) }

  async acquire(takeover = false) {
    if (this.acquiring || this.disk.access !== 'edit') return
    this.acquiring = true
    workspace.update()
    try {
      this.lease = await api<Lease>(this.url + '/lease', 'POST', { action: takeover ? 'takeover' : 'acquire', tabId })
      this.error = ''
      await this.check()
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 423)) this.error = message(error)
    } finally {
      this.acquiring = false
      workspace.update()
    }
  }
  async renew() {
    if (!this.lease || this.renewing) return
    this.renewing = true
    const ticket = this.lease
    try {
      const renewed = await api<Lease>(this.url + '/lease', 'POST', { action: 'renew', token: ticket.token, tabId })
      if (this.lease !== ticket) return
      this.lease = renewed
      if (this.leaseUncertain) { this.leaseUncertain = false; workspace.update() }
      // Only checkpoint this branch. Never replay a file save or history restore.
      if (this.draftNeedsRetry && !this.composing && this.seq !== this.draftSeq) {
        this.draftNeedsRetry = false
        void this.flush()
      }
    } catch (error) {
      if (this.lease !== ticket) return
      if (!temporarilyUnavailable(error)) { this.revoke(message(error)); return }
      // Freeze writes until the server validates precisely the same lease again.
      clearTimeout(this.saveTimer)
      this.leaseUncertain = true
      workspace.update()
    } finally { this.renewing = false }
  }
  revoke(reason = '其他标签页已接管，当前文档已转为只读。') {
    this.lease = undefined
    this.leaseUncertain = false
    this.paused = true
    clearTimeout(this.saveTimer)
    void this.flush()
    workspace.notify(reason, true)
  }
  release() {
    this.cancelTimers()
    this.leaseUncertain = false
    if (this.lease) {
      void api(this.url + '/lease', 'POST', { action: 'release', tabId, token: this.lease.token }, true).catch(() => {})
      this.lease = undefined
    }
  }

  setComposing(active: boolean) {
    this.composing = active
    this.schedule()
    // The editor publishes completed text before the composition-end reply.
    if (!active && this.needsCheck) void this.check()
    workspace.update()
  }

  async check() {
    if (this.saving || this.checking || this.composing) { this.needsCheck = true; return }
    this.needsCheck = false
    this.checking = true
    const baseline = this.disk
    try {
      const incoming = await readSnapshot(this.url, this.conflict ?? baseline)
      this.readError = ''
      if (this.saving || this.composing || this.disk !== baseline) { this.needsCheck = true; return }
      this.missing = false
      this.drafts = (incoming.drafts || []).filter(d => d.branch !== this.branch)
      if (incoming.access !== 'edit' && this.lease) this.release()
      if (this.conflict && workspace.active === this && workspace.modal === 'conflict') {
        // The dialog owns a live, user-editable merge buffer. Disk reversion to
        // the base, or convergence with the local editor, is still a new
        // revision to review; unmounting the dialog would discard that buffer.
        this.conflict = incoming
      } else if (incoming.baseRev === baseline.baseRev || incoming.text === baseline.text) {
        this.disk = incoming
        this.conflict = undefined
      } else if (!this.dirty || incoming.text === this.text) {
        this.disk = incoming
        this.text = incoming.text
        this.conflict = undefined
        this.cancelTimers()
        if (workspace.active === this) workspace.notify('已刷新外部修改 · ' + nameOf(this.file))
      } else {
        this.conflict = incoming
        this.paused = true
        clearTimeout(this.saveTimer)
        void this.flush()
      }
    } catch (error) {
      if (error instanceof ApiError && [403, 404, 410].includes(error.status)) { this.missing = true; this.readError = '' }
      else this.readError = message(error)
    } finally {
      this.checking = false
      workspace.update()
      if (this.needsCheck && !this.saving && !this.composing) void this.check()
    }
  }

  edit(value: string, pause = false) {
    if (!this.editable || value === this.text) return
    this.text = value
    this.seq++
    this.paused = pause
    this.error = ''
    this.schedule()
    workspace.update()
  }
  private cancelTimers() {
    clearTimeout(this.saveTimer)
    clearTimeout(this.draftTimer)
    clearTimeout(this.maxDraftTimer)
    this.maxDraftTimer = undefined
  }
  schedule() {
    clearTimeout(this.saveTimer)
    clearTimeout(this.draftTimer)
    if (this.composing) return
    const cfg = workspace.session.save
    this.draftTimer = window.setTimeout(() => void this.flush(), cfg.draftDelayMs)
    this.maxDraftTimer ??= window.setTimeout(() => void this.flush(), cfg.draftMaxWaitMs)
    if (this.dirty && !this.paused && cfg.mode === 'auto' && this.editable && !this.uploading) {
      this.saveTimer = window.setTimeout(() => void this.save(), cfg.idleMs)
    }
  }
  flush() {
    clearTimeout(this.draftTimer)
    clearTimeout(this.maxDraftTimer)
    this.maxDraftTimer = undefined
    if (this.composing || this.draftSeq === this.seq || !this.seq) return this.draftQueue
    const { text, branch, disk, seq } = this
    const url = this.url + '/drafts/' + encodeURIComponent(branch)
    this.draftQueue = this.draftQueue.then(async () => {
      try {
        if (disk.text !== text) {
          await api(url, 'PUT', { text, editSeq: seq, baseRev: disk.baseRev, baseText: disk.text })
        } else await api(url, 'DELETE')
        if (branch === this.branch) {
          this.draftError = ''
          this.draftNeedsRetry = false
          this.draftAt = Date.now()
          this.draftSeq = seq
        }
        return true
      } catch (error) {
        if (this.branch === branch) {
          this.draftNeedsRetry = temporarilyUnavailable(error)
          this.draftError = '草稿未保存 · ' + message(error)
        }
        return false
      } finally { workspace.update() }
    })
    return this.draftQueue
  }
  async discard(draft: Draft) {
    await api(this.url + '/drafts/' + encodeURIComponent(draft.branch), 'DELETE')
    this.drafts = this.drafts.filter(item => item.branch !== draft.branch)
    workspace.update()
  }
  restore(draft: Draft) {
    if (!this.editable || this.dirty || this.saving) return
    this.branch = draft.branch
    this.seq = this.draftSeq = draft.editSeq
    this.draftAt = draft.updatedAt
    this.text = draft.text
    this.drafts = this.drafts.filter(item => item.branch !== draft.branch)
    this.paused = true
    if (draft.baseRev !== this.disk.baseRev && draft.baseText !== this.disk.text && this.dirty) {
      this.conflict = this.disk
      this.disk = { ...this.disk, text: draft.baseText, baseRev: draft.baseRev }
    }
    workspace.dialog(this.conflict ? 'conflict' : undefined)
  }
  async resolve(disk: Snapshot, text?: string) {
    if (this.conflict?.baseRev !== disk.baseRev || !this.writable) {
      workspace.notify('磁盘版本或编辑权限已变化，请重新核对。', true)
      return
    }
    if (!(await this.flush())) return
    if (this.conflict?.baseRev !== disk.baseRev || !this.writable) return
    this.disk = disk
    this.conflict = undefined
    this.paused = true
    if (text === undefined || text === disk.text) {
      this.branch = crypto.randomUUID()
      this.seq = 0
      this.draftSeq = -1
      this.text = disk.text
      workspace.dialog()
      await this.check()
    } else {
      this.text = text
      this.seq++
      workspace.dialog()
      await this.save()
    }
  }
  async save(restore?: { version: string; text: string }) {
    if (this.saving) { if (!restore) this.queuedSave = true; return false }
    if (this.conflict) { if (workspace.active === this) workspace.dialog('conflict'); return false }
    if (!this.lease || !this.editable || this.composing || this.uploading) return false
    if (restore && this.dirty) return false
    if (!restore && !this.dirty) { workspace.notify('原文件已是最新版本'); return true }
    this.saving = true
    this.restoring = !!restore
    this.error = ''
    this.cancelTimers()
    const { text, disk, seq, lease, branch } = this
    const requestId = crypto.randomUUID()
    workspace.update()
    let ok = false
    try {
      await this.flush()
      if (this.lease?.token !== lease.token || this.leaseUncertain) return false
      let saved: Saving
      try {
        saved = await api<Saving>(this.url + (restore ? '/restore' : '/content'), restore ? 'POST' : 'PUT', {
          ...lease, ...(restore ? { version: restore.version } : { text }),
          editSeq: seq, branch, baseRev: disk.baseRev, requestId,
        })
      } catch (error) {
        // A dropped response can follow a successful write. Never replay it under a new key.
        if (error instanceof ApiError && error.code !== 'PENDING') throw error
        this.needsCheck = true
        saved = await api<Saving>('/operations/' + requestId).catch(() => { throw error })
      }
      if (saved.pending) {
        this.needsCheck = true
        saved = await api<Saving>('/operations/' + requestId)
      }
      if (!saved.baseRev || saved.pending) throw new Error('写入结果待确认，请重新核对磁盘文件。')
      const savedText = restore?.text ?? text
      if (restore) this.text = savedText
      this.disk = { ...disk, text: savedText, baseRev: saved.baseRev }
      this.savedAt = Date.now()
      this.paused = false
      this.draftError = ''
      if (this.seq === seq) this.draftSeq = seq
      else {
        // A newer draft may have already reached the server on the old baseline.
        this.seq++
        this.draftSeq = -1
        this.schedule()
      }
      this.needsCheck = true
      workspace.scheduleCatalog()
      ok = true
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        this.needsCheck = true
        workspace.notify(message(error), true)
      }
      else {
        if (error instanceof ApiError && error.status === 423) void this.renew()
        this.error = message(error)
      }
      this.paused = true
    } finally {
      this.saving = false
      this.restoring = false
      workspace.update()
      if (this.needsCheck) { this.needsCheck = false; await this.check() }
      if (this.queuedSave) {
        this.queuedSave = false
        if (ok && this.dirty) void this.save()
      }
    }
    return ok
  }

  async putImage(file: File) {
    if (!this.lease || !this.editable) throw new Error('当前文档只读')
    this.uploading++
    clearTimeout(this.saveTimer)
    workspace.update()
    try { return await upload(this.id, this.lease.token, file) }
    finally {
      this.uploading--
      this.schedule()
      workspace.update()
    }
  }
}
