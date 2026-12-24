import type { DraftResult } from '../src/contracts'
import { workspace } from './workspace'
import { api, ApiError, readSnapshot, docPath, fullPath, message, nameOf, upload,
  type Draft, type Entry, type Lease, type Mode, type Snapshot } from './api'

type Saving = { baseRev: string; mtimeNs: string; unchanged?: boolean; pending?: boolean }
type LeaseRequest = { generation: number; minimumEpoch: number; tabId: string; grant?: Lease }
type LeaseWait = 'none' | 'occupied' | 'retry' | 'blocked'

// Browser fetch rejects on a dropped connection. A server refusal is different:
// never turn an uncertain renewal into a forced takeover or a replayed save.
const temporarilyUnavailable = (error: unknown) => error instanceof TypeError ||
  (error instanceof ApiError && (error.status >= 500 || error.status === 408 || error.status === 429))

export class BufferDoc {
  lazy = false
  jump?:{offset?:number;length?:number;match?:string;anchor?:string;seq:number}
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
  recycling = false
  private restoring = false
  uploading = 0
  composing = false
  paused = false
  private actionError = ''
  private readError = ''
  get error() { return this.actionError || this.readError }
  set error(value: string) { this.actionError = value }
  draftError = ''
  private receipt?: { rev: string; text: string; time: number }
  get savedAt() {
    const r = this.receipt
    return r && r.rev === this.disk.baseRev && r.text === this.disk.text ? r.time : 0
  }

  // A successful write acknowledges one exact disk version. Reads that only
  // refresh metadata/drafts must keep it; accepting another version must not.
  private acceptDisk(snapshot: Snapshot) {
    if (this.disk === snapshot) return // A 304 returns the prior object.
    this.disk = snapshot
    if (this.receipt) {
      if (this.receipt.rev !== snapshot.baseRev || this.receipt.text !== snapshot.text) this.receipt = undefined
      else this.receipt.text = snapshot.text // Share the accepted buffer's string.
    }
  }
  private renewing = false
  private needsCheck = false
  private checking?: Promise<void>
  private pendingLease?: LeaseRequest
  private leaseGeneration = 0
  private pendingOrdinaryLease = false
  // A new buffer/lifecycle must never reuse the owner ID of an in-flight release.
  private tabId: string = crypto.randomUUID()
  private leaseWait: LeaseWait = 'none'
  private leaseCheckAt = 0
  leaseMessage = ''
  private queuedSave = false
  private draftTimer?: number
  private maxDraftTimer?: number
  private saveTimer?: number
  private draftQueue = Promise.resolve(true)
  private draftNeedsRetry = false

  constructor(file: Entry, disk: Snapshot, readonly allowMarkdownConversion = false) {
    this.file = file
    this.id = file.docId
    this.disk = disk
    this.text = disk.text
    this.mode = workspace.session.ui.mode
    this.drafts = disk.drafts || []
  }
  get url() { return docPath(this.id) }
  get dirty() { return this.disk.text !== this.text }
  // A conflict keeps the old editing baseline, not the current disk's permissions.
  get currentDisk() { return this.conflict ?? this.disk }
  get writable() { return this.currentDisk.access === 'edit' && !!this.lease && !this.leaseUncertain && !this.missing }
  get editable() { return this.writable && !this.conflict && !this.restoring && !this.recycling }
  private get canRequestLease() { return this.currentDisk.access === 'edit' && !this.missing && !this.recycling && !this.lease && !this.acquiring && !this.leaseUncertain }
  get canTakeover() { return this.canRequestLease && this.leaseWait === 'occupied' }
  get canRetryLease() { return this.canRequestLease && this.leaseWait === 'retry' }
  get label() { return fullPath(this.file) }

  private tryOrdinaryLease() {
    if (!this.pendingOrdinaryLease || this.acquiring || workspace.leasesSuspended) return
    this.pendingOrdinaryLease = false
    if (this.canRequestLease && workspace.tabs.includes(this)) void this.acquire(false)
  }

  resumePage() { this.tryOrdinaryLease() }

  resumeLease() {
    this.pendingOrdinaryLease = true
    this.tryOrdinaryLease()
  }

  private waiting(state: LeaseWait, detail = '') {
    this.leaseWait = state
    this.leaseMessage = detail
    this.leaseCheckAt = Date.now()
  }

  // Only the visible active waiter checks again. Coalesce focus/visibility/SSE;
  // occupied files get at most one idle check per TTL, without asking to take over.
  syncLease(foreground = false) {
    if (this.lease) { void this.renew(); return }
    if (!this.canRequestLease || this.saving || this.composing || workspace.leasesSuspended || workspace.active !== this || document.hidden ||
        (this.leaseWait === 'occupied' && workspace.modal === 'takeover') ||
        (this.leaseWait !== 'occupied' && this.leaseWait !== 'retry')) return
    const delay = foreground ? 1000 : 1000 * (this.leaseWait === 'occupied' ? workspace.session.lease.ttlSeconds : workspace.session.lease.heartbeatSeconds)
    if (Date.now() - this.leaseCheckAt >= delay) this.resumeLease()
  }

  async acquire(takeover = false) {
    if (workspace.leasesSuspended || this.acquiring || this.recycling || this.missing || this.currentDisk.access !== 'edit') return
    if (this.lease || (takeover && !this.canTakeover)) return
    if (this.saving || this.composing) {
      if (!takeover) this.waiting('retry', '当前操作结束后将重新核对编辑权。')
      workspace.update()
      return
    }
    const request: LeaseRequest = { generation: this.leaseGeneration, minimumEpoch: 0, tabId: this.tabId }
    this.pendingLease = request
    this.acquiring = true
    this.pendingOrdinaryLease = false
    workspace.update()
    const eligible = () => request.generation === this.leaseGeneration && this.currentDisk.access === 'edit' &&
      !workspace.leasesSuspended && !this.missing && !this.recycling && workspace.tabs.includes(this)
    const accepts = (lease: Lease) => eligible() && lease.epoch >= request.minimumEpoch
    try {
      const lease = await api<Lease>(this.url + '/lease', 'POST', { action: takeover ? 'takeover' : 'acquire', tabId: request.tabId })
      // Do not expose the token to an editor before reconciling what happened
      // while the request was in flight. Release only this exact returned grant.
      request.grant = lease
      if (accepts(lease)) await this.check(true)
      if (!accepts(lease) || this.readError) {
        if (eligible()) {
          if (lease.epoch < request.minimumEpoch) this.waiting('occupied')
          else this.waiting('retry', '暂时无法核对文档，已暂停编辑。')
        }
        if (request.grant) await this.returnLease(lease, request.tabId)
      } else { this.lease = lease; this.waiting('none'); this.error = '' }
    } catch (error) {
      if (eligible()) {
        if (error instanceof ApiError && error.status === 423 && error.code === 'LEASE_BUSY') this.waiting('occupied')
        else if (temporarilyUnavailable(error) || error instanceof ApiError && error.code === 'FILE_MOVING')
          this.waiting('retry', error instanceof ApiError && error.code === 'FILE_MOVING' ? message(error) : '暂时无法确认编辑权，已暂停编辑。')
        else this.waiting('blocked', message(error))
      }
    } finally {
      this.pendingLease = undefined
      this.acquiring = false
      this.tryOrdinaryLease()
      workspace.update()
    }
  }

  onLeaseRevoked(epoch?: number) {
    if (this.pendingLease) this.pendingLease.minimumEpoch = Math.max(this.pendingLease.minimumEpoch, epoch ?? Infinity)
    if (this.lease && (epoch === undefined || epoch > this.lease.epoch)) {
      this.loseLease()
      this.waiting('occupied')
      workspace.notify('其他标签页已接管，当前文档已转为只读。', true)
    }
  }
  async renew() {
    if (!this.lease || this.renewing || this.recycling) return
    this.renewing = true
    const ticket = this.lease
    try {
      const renewed = await api<Lease>(this.url + '/lease', 'POST', { action: 'renew', token: ticket.token, tabId: this.tabId })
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
      if (!temporarilyUnavailable(error)) {
        this.loseLease()
        if (error instanceof ApiError && error.code === 'LEASE_LOST') {
          // An expired token does not prove another editor exists. Ask normally;
          // keep dirty text paused and never replay the interrupted file action.
          this.waiting('retry', '正在重新核对编辑权。')
          if (workspace.active === this && !document.hidden && !this.saving && !this.composing) this.resumeLease()
        } else if (error instanceof ApiError && error.code === 'FILE_MOVING') this.waiting('retry', message(error))
        else this.waiting('blocked', message(error))
        workspace.update()
        return
      }
      // Freeze writes until the server validates precisely the same lease again.
      clearTimeout(this.saveTimer)
      this.leaseUncertain = true
      workspace.update()
    } finally { this.renewing = false }
  }
  private loseLease() {
    this.lease = undefined
    this.leaseUncertain = false
    this.paused = true
    clearTimeout(this.saveTimer)
    void this.flush()
  }
  private returnLease(lease: Lease, tabId: string) {
    return api(this.url + '/lease', 'POST', { action: 'release', tabId, token: lease.token }, true).catch(() => {})
  }
  // In-page close can be followed immediately by rename or reopen. Wait
  // only for the precise token and tab that this buffer actually held.
  private async returnClosedLease(lease:Lease,tabId:string) {
    for(let attempt=0;attempt<2;attempt++){
      try {
        await api(this.url+'/lease','POST',{action:'release',tabId,token:lease.token},true,AbortSignal.timeout(1500))
        return true
      }catch(error){
        // The old token is already gone, or has been superseded. A genuine
        // foreign owner is still checked independently by subsequent actions.
        if(error instanceof ApiError && error.code==='LEASE_LOST')return true
        if(!temporarilyUnavailable(error) && !(error instanceof DOMException && error.name==='TimeoutError'))return false
      }
    }
    return false
  }
  release(persisted = false, confirmedClose = false): Promise<boolean> {
    const acknowledgements:Promise<boolean>[]=[]
    const giveBack=(lease:Lease,tabId:string)=>{
      if(confirmedClose)acknowledgements.push(this.returnClosedLease(lease,tabId))
      else void this.returnLease(lease,tabId)
    }
    ++this.leaseGeneration
    this.pendingOrdinaryLease = persisted && (!!this.lease || this.acquiring || this.pendingOrdinaryLease)
    this.cancelTimers()
    this.leaseUncertain = false
    if (!persisted) this.waiting('none')
    const pending = this.pendingLease
    if (pending?.grant) {
      giveBack(pending.grant, pending.tabId)
      pending.grant = undefined
    }
    if (this.lease) {
      giveBack(this.lease, this.tabId)
      this.lease = undefined
    }
    this.tabId = crypto.randomUUID()
    return Promise.all(acknowledgements).then(results=>results.every(Boolean))
  }

  /** Keep this buffer mounted until the server has actually moved the original. */
  async saveAndRecycle(move: () => Promise<void>) {
    if (this.conflict) throw new Error('文档有外部修改。请先处理冲突，再移到回收站。')
    if (workspace.closingBusy(this)) throw new Error('文档正在输入、保存或上传。请完成后重试。')
    if (!this.editable) throw new Error('当前标签没有编辑权，无法自动保存。请在持有编辑权的页面操作。')
    const seq = this.seq, token = this.lease!.token
    if (this.dirty && !await this.save())
      throw new Error(this.error || '未能保存原文件，已保留编辑标签。')
    // Undo can leave a pending draft deletion even when the buffer looks clean.
    if (seq > 0 && this.draftSeq !== seq && !await this.flush())
      throw new Error('草稿尚未同步，已保留编辑标签。')
    if (this.seq !== seq || this.dirty || !this.editable || this.lease?.token !== token ||
        workspace.closingBusy(this) || !workspace.tabs.includes(this))
      throw new Error('编辑内容或编辑权已变化，本次未移动文档。')

    this.recycling = true
    this.cancelTimers()
    workspace.update()
    try {
      // Normal tab teardown sends release without waiting. A file operation MUST
      // wait for its acknowledgement; never take over or release a foreign lease.
      await api(this.url + '/lease', 'POST', { action: 'release', tabId: this.tabId, token })
      this.lease = undefined
      await move()
    } catch (error) {
      this.lease = undefined
      this.recycling = false
      // A network failure need not mean the move failed. Reconcile the path
      // before trying to regain our own lease. No second move is issued.
      await this.check()
      if (!this.missing && workspace.tabs.includes(this)) await this.acquire(false)
      throw error
    } finally {
      this.recycling = false
      workspace.update()
    }
  }

  setComposing(active: boolean) {
    this.composing = active
    this.schedule()
    // The editor publishes completed text before the composition-end reply.
    if (!active && this.needsCheck) void this.check()
    workspace.update()
  }

  async check(afterLease = false): Promise<void> {
    if (this.lazy) return
    if (afterLease && this.checking) {
      // Wait for an observation begun after the grant arrived if there was
      // already an older read in flight. An already queued read is sufficient.
      await this.checking
      return this.checking ?? this.check()
    }
    if (this.saving || this.checking || this.composing) {
      this.needsCheck = true
      return this.checking
    }
    this.needsCheck = false
    this.checking = this.checkDisk(this.disk, this.currentDisk).finally(() => {
      this.checking = undefined
      this.tryOrdinaryLease()
      workspace.update()
      if (this.needsCheck && !this.saving && !this.composing) void this.check()
    })
    return this.checking
  }

  private async checkDisk(baseline: Snapshot, current: Snapshot) {
    try {
      const incoming = await readSnapshot(this.url, current)
      this.readError = ''
      if (this.saving || this.composing || this.disk !== baseline) { this.needsCheck = true; return }
      const wasMissing = this.missing
      this.missing = false
      this.drafts = (incoming.drafts || []).filter(d => d.branch !== this.branch)
      const lostAccess = incoming.access !== 'edit' && (current.access === 'edit' || !!this.lease)
      if (lostAccess) this.release()
      if ((wasMissing || current.access === 'read') && incoming.access === 'edit' && !this.lease) this.pendingOrdinaryLease = true
      let checkpoint = lostAccess
      if (this.conflict && workspace.active === this && workspace.modal === 'conflict') {
        // The dialog owns a live, user-editable merge buffer. Disk reversion to
        // the base, or convergence with the local editor, is still a new
        // revision to review; unmounting the dialog would discard that buffer.
        this.conflict = incoming
      } else if (incoming === baseline || (!incoming.truncated && incoming.text === baseline.text)) {
        this.acceptDisk(incoming)
        this.conflict = undefined
      } else if (!this.dirty || (!incoming.truncated && incoming.text === this.text)) {
        this.acceptDisk(incoming)
        this.text = incoming.text
        this.conflict = undefined
        this.cancelTimers()
        if (workspace.active === this) workspace.notify('已刷新外部修改 · ' + nameOf(this.file))
      } else {
        this.conflict = incoming
        this.paused = true
        clearTimeout(this.saveTimer)
        checkpoint = true
      }
      if (checkpoint && this.dirty) void this.flush()
    } catch (error) {
      if (error instanceof ApiError && [403, 404, 410].includes(error.status)) {
        if (!this.missing) ++this.leaseGeneration
        this.pendingOrdinaryLease = false
        this.missing = true
        this.readError = ''
      } else this.readError = message(error)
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
          const result = await api<DraftResult>(url, 'PUT', { text, editSeq: seq, baseRev: disk.baseRev, baseText: disk.text })
          if (!result.saved || result.editSeq !== seq) throw new Error('草稿版本已变化，请保留当前内容并核对其他草稿。')
        } else await api(url, 'DELETE', { editSeq: seq })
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
    await api(this.url + '/drafts/' + encodeURIComponent(draft.branch), 'DELETE', { editSeq: draft.editSeq, exact: true })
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
    this.acceptDisk(disk)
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
      this.acceptDisk({ ...disk, text: savedText, baseRev: saved.baseRev })
      if (!saved.unchanged) this.receipt = { rev: saved.baseRev, text: savedText, time: Date.now() }
      // A prior write can be acknowledged after its lease was lost. Record the
      // actual commit, but do not arm a new automatic write under another grant.
      this.paused = this.lease?.token !== lease.token || this.leaseUncertain
      this.draftError = ''
      if (this.seq === seq) this.draftSeq = seq
      else {
        // A newer draft may have already reached the server on the old baseline.
        this.seq++
        this.draftSeq = -1
        this.schedule()
      }
      this.needsCheck = true
      if(!workspace.online)workspace.scheduleCatalog()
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
        if (ok && this.dirty && this.lease?.token === lease.token && !this.leaseUncertain) void this.save()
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
