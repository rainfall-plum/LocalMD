import type { ActiveRenameProof, DraftResult, DraftWrite } from '../src/contracts'
import { workspace } from './workspace'
import { api, ApiError, readSnapshot, docPath, fullPath, message, nameOf, upload,
  type Draft, type Entry, type Lease, type Mode, type Snapshot } from './api'

type Saving = { baseRev?: string; mtimeNs?: string; unchanged?: boolean; pending?: boolean; conflict?: boolean }
type RestoreRequest={version:string;text:string}
// A restored record on a fresh branch is not the active editing branch. Keep its
// provenance and the authority which selected it; commit only that origin's
// exact version, never the active branch's newer draft/recovery checkpoint.
type RestoredOrigin=Readonly<{docId:string;draft:Readonly<Draft>;activeBranch:string;lease:Lease;instanceId:string}>
type SaveTicket={requestId:string;text:string;disk:Snapshot;seq:number;lease:Lease;branch:string;restore?:RestoreRequest;instanceId:string;cleanup?:RestoredOrigin}
type SaveReceipt={baseRev:string;mtimeNs:string;unchanged?:boolean}
class UnconfirmedSave extends Error {
  constructor(){super('原文件保存结果尚未确认，请保留当前文字，重新核对后再保存。')}
}
function confirmedSave(value:Saving):SaveReceipt {
  if(value?.conflict===true)throw new ApiError(409,'替换时检测到外部修改，已保留版本，请查看历史','CONFLICT')
  if(!value||value.pending||typeof value.baseRev!=='string'||!value.baseRev||
    typeof value.mtimeNs!=='string'||!value.mtimeNs)throw new UnconfirmedSave()
  return {baseRev:value.baseRev,mtimeNs:value.mtimeNs,unchanged:value.unchanged}
}
type LeaseRequest = { generation: number; minimumEpoch: number; tabId: string; grant?: Lease }
type LeaseWait = 'none' | 'occupied' | 'retry' | 'blocked'
type HistoryDiskEvent={instanceId:string;seq:number;continuous?:boolean}
type HistoryCheckReason=
  {kind:'unknown'}|
  {kind:'revision';domain:string;rev:string}|
  {kind:'catalog';domain:string;entry:Entry;event:HistoryDiskEvent}
const unknownHistoryCheck:HistoryCheckReason={kind:'unknown'}
// Unknown for HISTORY/WRITES just like any other unknown check. The unique
// instance only identifies a routine timer read with no observed external event.
const routineDiskObservation:HistoryCheckReason=Object.freeze({kind:'unknown'})

// Only this opaque UUID and local sequence counters cross the opaque editor
// frame. Do not export lease tokens, branch IDs, or disk revision identities.
export type HostSourceCommandWitness=Readonly<{domain:string;seq:number;before:string;next:string}>
export type HostHistoryState=Readonly<{domain:string;seq:number;editable:boolean;requestFloor:number;toc?:HostSourceCommandWitness;imageReference?:HostSourceCommandWitness}>
export type HostHistorySnapshot=HostHistoryState & Readonly<{text:string;editorEditable:boolean;outlineDuringRoutineCheck?:true}>
export type HostHistoryRequest=Readonly<{domain:string;requestId:number;before:string;next:string}>
export type HostHistoryReceipt=HostHistoryState & Readonly<{requestId:number;accepted:boolean;text:string;reason?:string}>

// Browser fetch rejects on a dropped connection. A server refusal is different:
// never turn an uncertain renewal into a forced takeover or a replayed save.
const temporarilyUnavailable = (error: unknown) => error instanceof TypeError ||
  (error instanceof ApiError && (error.status >= 500 || error.status === 408 || error.status === 429))
// A well-formed 4xx response (not timeout/rate-limit) is a refusal before
// private draft mutation. Never erase an earlier unresolved attempt on it.
const definitiveDraftRefusal=(error:unknown)=>error instanceof ApiError&&error.status>=400&&error.status<500&&!temporarilyUnavailable(error)

// A small exact-ticket record, not a reference to a closed document's text.
export type ClosingLeaseTicket={docId:string;tabId:string;token:string}
export type ClosingLeaseResult='released'|'retry'|'auth'
export const closingLeaseMessage=(state:ClosingLeaseResult)=>state==='auth'
  ? '会话已失效，无法核对上次编辑权。请保留未保存内容后重新连接。'
  : '标签已关闭，但编辑权释放尚未确认。网络恢复后请重试。'
export async function releaseClosingTicket(ticket:ClosingLeaseTicket,attempts=2):Promise<ClosingLeaseResult>{
  for(let attempt=0;attempt<attempts;attempt++){
    try{
      await api(docPath(ticket.docId)+'/lease','POST',{action:'release',tabId:ticket.tabId,token:ticket.token},true,AbortSignal.timeout(1500))
      return 'released'
    }catch(error){
      // The returned token may have already been released, expired, or been
      // superseded by another owner. Never release that other owner's token.
      if(error instanceof ApiError){
        if(error.code==='LEASE_LOST')return 'released'
        if(error.status===401)return 'auth'
      }
      if(!temporarilyUnavailable(error)&&!(error instanceof DOMException&&error.name==='TimeoutError'))break
    }
  }
  return 'retry'
}

export type PersistenceMode='draft'|'direct'
export type EditorHold={token:string;kind:'transition'|'save';domain:string;source?:string}
type EditorCheckpoint={docId:string;imageReferenceBase?:string;hold?:EditorHold;handled:boolean;resolve:()=>void;reject:(error:Error)=>void}
export function checkpointEditor(docId:string,imageReferenceBase?:string,hold?:EditorHold){
  return new Promise<void>((resolve,reject)=>{
    const detail:EditorCheckpoint={docId,imageReferenceBase,hold,handled:false,resolve,reject}
    window.dispatchEvent(new CustomEvent('localmd:editor-checkpoint',{detail}))
    if(!detail.handled)reject(new Error('编辑器尚未就绪，请稍后重试重命名。'))
  })
}

export function releaseEditorHold(docId:string,token:string){
  window.dispatchEvent(new CustomEvent('localmd:editor-hold-release',{detail:{docId,token}}))
}

export class BufferDoc {
  editorHold?:string
  private _persistenceMode:PersistenceMode
  get persistenceMode(){return this._persistenceMode}
  private persistenceTimersPaused=false
  private recoveryTimer?:number
  // Keep the first unprotected edit's deadline independent of the timer.
  // Holds, compositions and in-flight original commits temporarily disarm
  // the timer but must not restart the entire fifteen-second window.
  private recoveryDueAt?:number
  private recoveryRetryAt=0
  private recoveryFlight?:Promise<boolean>
  private recoveryAgain=false
  private recoveryNeedsRetry=false
  private recoveryRecord?:Draft
  // Freeze the actual submitted recovery version until acknowledged. Losing
  // a response does not prove the private row was never committed.
  private recoveryAttempt?:Readonly<DraftWrite & {branch:string}>
  recoverySeq=-1
  recoveryAt=0
  recoveryError=''
  private get recoveryDirty(){return this.dirty||!!this.pendingSave&&!this.pendingSave.cleanup||!!this.conflict}
  // Distinguish a durable recovery receipt from the original's commit.
  get checkpointCovered(){
    if(this.persistenceMode==='draft')return !this.seq||this.draftSeq===this.seq&&!this.draftError
    if(!this.recoveryDirty)return !this.recoveryRecord&&!this.recoveryAttempt&&!this.recoveryFlight
    return this.recoveryRecord?.branch===this.branch&&this.recoverySeq===this.seq&&
      this.recoveryRecord.text===this.text&&this.recoveryRecord.baseRev===this.disk.baseRev&&!this.recoveryError
  }
  get hasUnpersistedWork(){
    return this.dirty||!!this.conflict||!!this.pendingSave||!!this.saveFlight||
      this.persistenceMode==='draft'&&!this.checkpointCovered||this.persistenceMode==='direct'&&!!(this.recoveryRecord||this.recoveryAttempt)
  }
  lazy = false
  jump?:{offset?:number;length?:number;match?:string;anchor?:string;seq:number}
  id: string
  file: Entry
  disk: Snapshot
  text: string
  mode: Mode
  private historyDomainId=crypto.randomUUID()
  private historyRequestFloor=0
  private historyReviewPending=false
  // Only the editor that started this IME composition may finish its ordinary
  // edit before a continuous, same-authority disk notification cuts history.
  // The host still blocks every history replay while composing/under review.
  private composingDiskBarrier?:{domain:string;observed:boolean}
  private historyObservation=0
  private historyLeaseUncertain=false
  // Track only exact, not-yet-seen acknowledgements of our own recent
  // saves. They are consumed by the matching event and discarded on a new
  // authority/transport break or any established external generation.
  private historyOwnRevisions=new Map<string,number>()
  private historySaveEvents?:{revisions:Set<string>;unknown:boolean;events:Map<string,HistoryDiskEvent>}
  private historyOwnCatalog?:{domain:string;rev:string;mtimeNs:string;rootId:string;path:string;access:Entry['access'];until:number;event?:HistoryDiskEvent}
  private pendingHistoryCheck?:HistoryCheckReason
  private runningHistoryCheck?:HistoryCheckReason
  private historyLastEvent?:{instanceId:string;seq:number}
  private imageReferenceWitness?:HostSourceCommandWitness
  private tocWitness?:HostSourceCommandWitness
  private pendingToc?:{domain:string;completion:Promise<boolean>;settle:(accepted:boolean)=>void}
  get tocInProgress(){return !!this.pendingToc}
  private resetHistoryDomain(){
    this.tocWitness=undefined;this.imageReferenceWitness=undefined
    // A command accepted under an older lease/document generation cannot
    // make a waiting explicit save write the newly authoritative buffer.
    const pending=this.pendingToc;this.pendingToc=undefined;pending?.settle(false)
    this.composingDiskBarrier=undefined
    this.historyDomainId=crypto.randomUUID()
    this.historyRequestFloor=0
    this.historyOwnRevisions.clear()
    this.historyOwnCatalog=undefined
  }
  private rememberOwnHistoryRevision(rev:string){
    // Ordinary events normally arrive before/just after the HTTP response.
    // Bounded outstanding receipts avoid accumulating past revision identities.
    const now=Date.now()
    for(const [key,until] of this.historyOwnRevisions)if(until<now)this.historyOwnRevisions.delete(key)
    this.historyOwnRevisions.set(rev,now+30000)
    if(this.historyOwnRevisions.size>8)this.historyOwnRevisions.delete(this.historyOwnRevisions.keys().next().value!)
  }
  private _lease?:Lease
  get lease(){return this._lease}
  set lease(value:Lease|undefined){
    // Object identity changes on ordinary renewals, grant identity does not.
    // A revoke, new grant (even for the same owner), or epoch/token change is
    // a new editing authority. The grant fields stay exclusively in host.
    if(this._lease?.token!==value?.token||this._lease?.epoch!==value?.epoch){this.resetHistoryDomain();this.historyLeaseUncertain=false}
    this._lease=value
  }
  leaseUncertain = false
  private _branch=crypto.randomUUID() as string
  get branch(){return this._branch}
  set branch(value:string){
    if(this._branch!==value){this.resetHistoryDomain();this.restoredActiveCheckpoint=undefined}
    this._branch=value
  }
  seq = 0
  draftSeq = -1
  draftAt = 0
  drafts: Draft[]
  conflict?: Snapshot
  private _missing=false
  get missing(){return this._missing}
  set missing(value:boolean){
    if(this._missing!==value)this.resetHistoryDomain()
    this._missing=value
  }
  acquiring = false
  saving = false
  recycling = false
  renaming = false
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
  private queuedExplicit = false
  private restoredOrigin?:RestoredOrigin
  // The equal restore creates a fresh ordinary activity branch. Only an
  // acknowledged (or exactly re-observed) stored seq can bound its clean
  // deletion, not an undo seq which never reached the journal. Another
  // owner may have recovered this same branch while our request was delayed.
  private restoredActiveCheckpoint?:{branch:string;confirmedSeq:number;unconfirmed?:DraftWrite}
  private ownsRestoredOrigin(origin:RestoredOrigin){
    return this.restoredOrigin===origin&&this.id===origin.docId&&this.branch===origin.activeBranch&&
      this.lease?.token===origin.lease.token&&this.lease?.epoch===origin.lease.epoch&&
      !this.leaseUncertain&&!workspace.sessionBoundary&&workspace.session.instanceId===origin.instanceId&&workspace.tabs.includes(this)
  }
  get hasRestoredDraftToClean(){
    const origin=this.restoredOrigin
    return !!origin&&this.ownsRestoredOrigin(origin)&&!this.dirty&&!this.conflict&&!this.currentDisk.truncated&&
      this.editable&&this.text===origin.draft.text
  }
  private saveFlight?:Promise<boolean>
  private pendingSave?:SaveTicket
  private forceConflictReview=false
  get saveOutcomeUnknown(){return !!this.pendingSave&&!this.saving}
  private draftTimer?: number
  private maxDraftTimer?: number
  private saveTimer?: number
  private draftQueue = Promise.resolve(true)
  private draftNeedsRetry = false

  constructor(file: Entry, disk: Snapshot, readonly allowMarkdownConversion = false, persistenceMode:PersistenceMode='draft') {
    this._persistenceMode=persistenceMode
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
  get userReadOnly(){return this.file.userReadOnly===true||this.currentDisk.userReadOnly===true}
  get protectionOwner(){return this.lease&&!this.leaseUncertain?{...this.lease,tabId:this.tabId}:undefined}
  get writable() { return !this.userReadOnly && this.currentDisk.access === 'edit' && !!this.lease && !this.leaseUncertain && !this.missing }
  get editable() { return this.writable && !this.conflict && !this.restoring && !this.recycling }
  private get canRequestLease() { return !this.userReadOnly && this.currentDisk.access === 'edit' && !this.missing && !this.recycling && !this.lease && !this.acquiring && !this.leaseUncertain }
  get canTakeover() { return this.canRequestLease && this.leaseWait === 'occupied' }
  get canRetryLease() { return this.canRequestLease && this.leaseWait === 'retry' }
  get label() { return fullPath(this.file) }

  // A history command is narrower than ordinary input: a transient save,
  // rename, composition or uncertain observation must not advance a cursor.
  // Those temporary gates do not erase an otherwise unchanged authority.
  historySnapshot(ownerAllowed=true):HostHistorySnapshot{
    const editorEditable=ownerAllowed&&this.editable&&!this.editorHold&&!this.lazy&&!this.currentDisk.truncated&&
      !workspace.leasesSuspended&&workspace.active===this&&workspace.tabs.includes(this)
    const stable=editorEditable&&!workspace.closingBusy(this)&&!this.editorHold&&!this.pendingSave&&!workspace.closeReview&&!workspace.modal&&
      !workspace.eventStreamInterrupted&&!workspace.eventSessionExpired&&!this.readError&&
      !this.historyReviewPending&&!this.historyLeaseUncertain
    const editable=stable&&this.verifiedHistoryCheck(this.runningHistoryCheck)&&this.verifiedHistoryCheck(this.pendingHistoryCheck)
    return {domain:this.historyDomainId,seq:this.seq,editable,requestFloor:this.historyRequestFloor,text:this.text,editorEditable,...(stable&&!editable&&this.onlyRoutineObservation()?{outlineDuringRoutineCheck:true as const}:{}),toc:this.tocWitness,imageReference:this.imageReferenceWitness}
  }
  private knownRevision(rev=this.currentDisk.baseRev):HistoryCheckReason{return {kind:'revision',domain:this.historyDomainId,rev}}
  private verifiedHistoryCheck(reason:HistoryCheckReason|undefined){
    if(!reason)return true
    if(reason.kind==='unknown'||reason.domain!==this.historyDomainId)return false
    if(reason.kind==='revision')return reason.rev===this.currentDisk.baseRev
    const own=this.historyOwnCatalog,e=reason.entry,event=reason.event
    // A catalog mtime is NOT a version proof. Exempt only the single
    // continuous upsert directly preceding our own exact revision event,
    // from this same saved authority, with the acknowledged identity.
    return !!own&&own.domain===this.historyDomainId&&own.rev===this.currentDisk.baseRev&&own.until>=Date.now()&&
      own.event?.instanceId===event.instanceId&&own.event.seq===event.seq+1&&
      own.event.continuous!==false&&event.continuous!==false&&e.docId===this.id&&
      e.rootId===own.rootId&&e.path===own.path&&e.access===own.access&&e.mtimeNs===own.mtimeNs&&
      this.file.rootId===e.rootId&&this.file.path===e.path&&this.file.access===e.access
  }
  private queueCheck(reason:HistoryCheckReason){
    this.needsCheck=true
    const prior=this.pendingHistoryCheck
    if(!prior)this.pendingHistoryCheck=reason
    else if(prior.kind==='unknown'||reason.kind==='unknown'||prior.domain!==reason.domain)this.pendingHistoryCheck=unknownHistoryCheck
    else if(prior.kind==='revision'&&reason.kind==='revision'){
      if(prior.rev!==reason.rev)this.pendingHistoryCheck=unknownHistoryCheck
    }else if(prior.kind==='revision'&&reason.kind==='catalog')this.pendingHistoryCheck=reason
    else if(prior.kind==='catalog'&&reason.kind==='catalog'&&
      (prior.event.seq!==reason.event.seq||prior.event.instanceId!==reason.event.instanceId))this.pendingHistoryCheck=unknownHistoryCheck
    // An exact revision check following a catalog observation does not
    // erase that observation: it must independently match the own receipt.
  }
  checkCatalogEntry(entry:Entry,event?:HistoryDiskEvent){
    return this.check(false,event?{kind:'catalog',domain:this.historyDomainId,entry,event}:unknownHistoryCheck)
  }
  // Keep the preexisting ordinary edit and draft/save scheduling. In
  // particular, composition and the ordered rename checkpoint still publish
  // legitimate text; only an obsolete domain (or existing permissions) fails.
  acceptEditorChange(domain:string,value:string,ownerAllowed=true){
    if(!ownerAllowed||this.editorHold||domain!==this.historyDomainId||!this.editable||this.lazy||
      workspace.leasesSuspended||!workspace.tabs.includes(this))return false
    this.edit(value)
    return this.text===value
  }
  acceptHistoryChange(request:HostHistoryRequest,ownerAllowed=true):HostHistoryReceipt{
    const reply=(accepted:boolean,reason?:string):HostHistoryReceipt=>{
      const {editorEditable:_,outlineDuringRoutineCheck:_outline,...snapshot}=this.historySnapshot(ownerAllowed)
      return {...snapshot,requestId:request.requestId,accepted,...(reason?{reason}:{})}
    }
    if(!Number.isSafeInteger(request.requestId)||request.requestId<=0||typeof request.domain!=='string'||
      typeof request.before!=='string'||typeof request.next!=='string')return reply(false,'invalid-request')
    if(request.domain!==this.historyDomainId)return reply(false,'stale-domain')
    if(request.requestId<=this.historyRequestFloor)return reply(false,'duplicate-request')
    // Consume every valid same-domain request number, even a rejected one.
    // This bounded high-water mark survives a remount; no old request can
    // be replayed after an intervening edit returns to the same source text.
    this.historyRequestFloor=request.requestId
    if(!this.historySnapshot(ownerAllowed).editable)return reply(false,'not-editable')
    if(request.before!==this.text)return reply(false,'stale-source')
    if(request.next===this.text)return reply(false,'no-change')
    const seq=this.seq
    this.edit(request.next) // one accepted host edit, no direct PUT/save/lease
    if(this.historyDomainId!==request.domain||this.text!==request.next||this.seq!==seq+1)
      return reply(false,'not-accepted')
    return reply(true)
  }
  syncHistoryState(domain:string,requestId:number,ownerAllowed=true):HostHistoryReceipt{
    // A lost receipt cannot be guessed from DOM state. A sync does not
    // replay content; consume that request number if its authority is
    // still current so a late duplicate cannot mutate later.
    if(domain===this.historyDomainId&&Number.isSafeInteger(requestId)&&requestId>this.historyRequestFloor)
      this.historyRequestFloor=requestId
    const {editorEditable:_,outlineDuringRoutineCheck:_outline,...snapshot}=this.historySnapshot(ownerAllowed)
    return {...snapshot,requestId,accepted:false,reason:'sync'}
  }
  onHistoryStreamInterrupted(){
    this.historyOwnRevisions.clear()
    this.historyOwnCatalog=undefined
    this.historyLeaseUncertain=!!this.lease
    if(this.persistenceMode==='direct'&&this.recoveryDirty&&!this.checkpointCovered)void this.checkpointRecovery()
  }
  onDiskChanged(revision?:string,event?:HistoryDiskEvent){
    if(event&&Number.isSafeInteger(event.seq)){
      const last=this.historyLastEvent
      if(last&&event.instanceId===last.instanceId&&event.seq<=last.seq)return
      if(last&&event.instanceId!==last.instanceId){
        this.resetHistoryDomain()
        this.historyLeaseUncertain=!!this.lease
        this.historyReviewPending=true
        ++this.historyObservation
        workspace.update()
      }
      this.historyLastEvent=event
    }
    const until=revision===undefined?undefined:this.historyOwnRevisions.get(revision)
    if(revision!==undefined)this.historyOwnRevisions.delete(revision)
    const own=until!==undefined&&until>=Date.now()
    const catalog=this.historyOwnCatalog
    if(own&&catalog&&catalog.rev===revision&&catalog.domain===this.historyDomainId&&
      !catalog.event&&event&&event.continuous!==false)catalog.event=event
    // An own save's event can arrive ahead of its HTTP receipt. Do not
    // guess from equal display text: collect the observed revisions until
    // the exact saved revision is known. Any other revision is external.
    if(!own&&(revision===undefined||revision!==this.currentDisk.baseRev)){
      ++this.historyObservation
      this.historyReviewPending=true
      if(this.historySaveEvents){
        if(revision!==undefined&&this.historySaveEvents.revisions.size<2){
          this.historySaveEvents.revisions.add(revision)
          if(event&&event.continuous!==false&&!this.historySaveEvents.events.has(revision))this.historySaveEvents.events.set(revision,event)
          if(event?.continuous===false)this.historySaveEvents.unknown=true
        }
        else if(revision===undefined||!this.historySaveEvents.revisions.has(revision))this.historySaveEvents.unknown=true
      }else{
        const ime=this.composingDiskBarrier
        if(this.composing&&ime&&ime.domain===this.historyDomainId&&typeof revision==='string'&&
          event?.continuous===true&&this.editable&&!this.lazy&&!this.historyLeaseUncertain&&
          workspace.active===this&&workspace.tabs.includes(this)&&!workspace.leasesSuspended&&
          !workspace.eventStreamInterrupted&&!workspace.eventSessionExpired){
          // A disk notification is not a new lease. Preserve only this live
          // composition's ordinary write on the existing ordered editor port.
          // reviewPending already rejects history until the server reread.
          ime.observed=true
        }else this.resetHistoryDomain()
      }
      workspace.update()
    }
    void this.check(false,revision===undefined||event?.continuous===false?
      unknownHistoryCheck:this.knownRevision(own?this.currentDisk.baseRev:revision))
  }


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
  pauseForSessionBoundary(){
    // Preserve the host text and any composition still finishing. Do not
    // reset the live editor or retry saves/drafts under a different session.
    this.paused=true
    this.cancelTimers()
  }
  syncLease(foreground = false) {
    if(workspace.sessionBoundary)return
    if (this.lease) { void this.renew(); return }
    if (!this.canRequestLease || this.saving || this.composing || workspace.leasesSuspended || workspace.active !== this || document.hidden ||
        (this.leaseWait === 'occupied' && workspace.modal === 'takeover') ||
        (this.leaseWait !== 'occupied' && this.leaseWait !== 'retry')) return
    const delay = foreground ? 1000 : 1000 * (this.leaseWait === 'occupied' ? workspace.session.lease.ttlSeconds : workspace.session.lease.heartbeatSeconds)
    if (Date.now() - this.leaseCheckAt >= delay) this.resumeLease()
  }

  async acquire(takeover = false) {
    if (workspace.sessionBoundary || workspace.leasesSuspended || this.acquiring || this.recycling || this.missing || this.userReadOnly || this.currentDisk.access !== 'edit') return
    if (this.lease || this.renaming || (takeover && !this.canTakeover)) return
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
    const eligible = () => request.generation === this.leaseGeneration && !this.userReadOnly && this.currentDisk.access === 'edit' &&
      !workspace.leasesSuspended && !this.missing && !this.recycling && workspace.tabs.includes(this)
    const accepts = (lease: Lease) => eligible() && lease.epoch >= request.minimumEpoch
    try {
      if(!takeover){
        const closed=await workspace.retryOwnClosingLease(this.id)
        if(!eligible())return
        if(closed!=='released'){this.waitForClosedLease(closed);return}
      }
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
    if (workspace.sessionBoundary || !this.lease || this.renewing || this.recycling) return
    this.renewing = true
    const ticket = this.lease
    try {
      const renewed = await api<Lease>(this.url + '/lease', 'POST', { action: 'renew', token: ticket.token, tabId: this.tabId })
      if (this.lease !== ticket) return
      const historyWasUncertain=this.historyLeaseUncertain
      this.lease = renewed
      this.historyLeaseUncertain=false
      if (this.leaseUncertain||historyWasUncertain) { this.leaseUncertain = false; workspace.update() }
      // Only checkpoint this branch. Never replay a file save or history restore.
      if(this.persistenceMode==='direct'&&this.recoveryNeedsRetry&&!this.composing&&!this.checkpointCovered){
        this.recoveryNeedsRetry=false
        void this.checkpointRecovery()
      }
      if (this.persistenceMode==='draft'&&this.draftNeedsRetry && !this.composing && this.seq !== this.draftSeq) {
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
  waitForClosedLease(state:ClosingLeaseResult){
    this.waiting(state==='auth'?'blocked':'retry',closingLeaseMessage(state))
    workspace.update()
  }
  // Invalidate the local generation synchronously before giving back only
  // those concrete leases it held. Keep the small tickets for confirmed close.
  takeClosingLeases(persisted=false):ClosingLeaseTicket[]{
    const tickets:ClosingLeaseTicket[]=[]
    const collect=(lease:Lease,tabId:string)=>{
      if(!tickets.some(t=>t.token===lease.token&&t.tabId===tabId))tickets.push({docId:this.id,token:lease.token,tabId})
    }
    ++this.leaseGeneration
    this.pendingOrdinaryLease = persisted && (!!this.lease || this.acquiring || this.pendingOrdinaryLease)
    this.cancelTimers()
    this.leaseUncertain = false
    if (!persisted) this.waiting('none')
    const pending = this.pendingLease
    if (pending?.grant) {
      collect(pending.grant,pending.tabId)
      pending.grant = undefined
    }
    if(this.lease){collect(this.lease,this.tabId);this.lease=undefined}
    this.tabId=crypto.randomUUID()
    return tickets
  }
  release(persisted=false) {
    for(const ticket of this.takeClosingLeases(persisted))
      void api(docPath(ticket.docId)+'/lease','POST',{action:'release',tabId:ticket.tabId,token:ticket.token},true).catch(()=>{})
  }

  /** Confirm the most recent editor input and the exact durable draft before
   * changing only the path of this open document. Keep its existing lease. */
  async renameOpen<T>(perform:(proof:ActiveRenameProof)=>Promise<T>){
    if(!this.editable||this.pendingSave||this.saveFlight||workspace.closingBusy(this)||workspace.closeReview||
       this.persistenceMode==='direct'&&(!this.editorHold||this.dirty))
      throw new Error('当前文档正在输入、保存、核对或只读，请完成操作后重命名。')
    this.renaming=true
    this.cancelTimers()
    workspace.update()
    try{
      // The native modal owns input; still accept a queued iframe change until
      // its checkpoint reply arrives on the very same ordered MessagePort.
      if(workspace.active===this&&!this.editorHold)await checkpointEditor(this.id)
      const {seq,branch,disk,text,lease}=this,tabId=this.tabId
      if(!lease||this.composing||!this.editable)throw new Error('文档或编辑权已变化，请重新核对后重命名。')
      const dirty=disk.text!==text
      if(this.persistenceMode==='draft'&&(dirty||seq>0&&this.draftSeq!==seq)&&(!await this.flush()||this.draftSeq!==seq))
        throw new Error('最新草稿尚未可靠保存。已保留编辑标签，请重试。')
      if(this.seq!==seq||this.branch!==branch||this.disk.baseRev!==disk.baseRev||this.text!==text||
          this.lease?.token!==lease.token||this.tabId!==tabId||!this.editable||this.composing||
          !workspace.tabs.includes(this)||this.saving||this.uploading||
          (this.persistenceMode==='draft'&&dirty&&(this.draftSeq!==seq||this.draftError))||
          (this.persistenceMode==='direct'&&dirty))
        throw new Error('文档内容或编辑权已变化。未重命名，请稍后重试。')
      return await perform({...lease,tabId,branch,editSeq:seq,baseRev:disk.baseRev,dirty})
    } finally {
      this.renaming=false
      if(workspace.tabs.includes(this)){
        if(this.needsCheck)void this.check(false,null)
        if(this.dirty||this.persistenceMode==='draft'&&this.draftSeq!==this.seq&&this.seq>0)this.schedule()
      }
      workspace.update()
    }
  }

  /** Keep this buffer mounted until the server has actually moved the original. */
  async saveAndRecycle(move: () => Promise<void>) {
    if(this.pendingSave||this.saveFlight||this.persistenceMode==='direct'&&(!this.editorHold||this.dirty))
      throw new Error('原文件保存结果尚未确认，请重新核对后再操作。')
    if (this.conflict) throw new Error('文档有外部修改。请先处理冲突，再移到回收站。')
    if (workspace.closingBusy(this)) throw new Error('文档正在输入、保存或上传。请完成后重试。')
    if (!this.editable) throw new Error('当前标签没有编辑权，无法自动保存。请在持有编辑权的页面操作。')
    const seq = this.seq, token = this.lease!.token
    if (this.dirty && !await this.save())
      throw new Error(this.error || '未能保存原文件，已保留编辑标签。')
    // Undo can leave a pending draft deletion even when the buffer looks clean.
    if (this.persistenceMode==='draft'&&seq > 0 && this.draftSeq !== seq && !await this.flush())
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
    if(active&&!this.composing)this.composingDiskBarrier={domain:this.historyDomainId,observed:false}
    if(!active){
      const ime=this.composingDiskBarrier
      this.composingDiskBarrier=undefined
      // The iframe posts its final source before composing:false on the same
      // port. Cut the old history even if the disk later reverts to the base.
      if(ime?.observed&&ime.domain===this.historyDomainId)this.resetHistoryDomain()
    }
    this.composing = active
    this.schedule()
    // The editor publishes completed text before the composition-end reply.
    if (!active && this.needsCheck) void this.check(false,null)
    workspace.update()
  }

  // An external observation, uncertain lease, or combined unknown check must
  // never inherit the timer's display-only hint.
  private onlyRoutineObservation(){
    const r=this.runningHistoryCheck,p=this.pendingHistoryCheck
    return (r===routineDiskObservation||p===routineDiskObservation)&&
      (!r||r===routineDiskObservation)&&(!p||p===routineDiskObservation)
  }
  checkPeriodically(){return this.check(false,routineDiskObservation)}
  async check(afterLease = false,reason:HistoryCheckReason|null=unknownHistoryCheck,validator?:Snapshot): Promise<void> {
    if (this.lazy) return
    const wasRoutine=this.onlyRoutineObservation()
    const wasUncertain=!this.verifiedHistoryCheck(this.pendingHistoryCheck)||!this.verifiedHistoryCheck(this.runningHistoryCheck)
    if(reason||!this.pendingHistoryCheck)this.queueCheck(afterLease?unknownHistoryCheck:reason??unknownHistoryCheck)
    if((!wasUncertain&&!this.verifiedHistoryCheck(this.pendingHistoryCheck))||wasRoutine!==this.onlyRoutineObservation())workspace.update()
    if (afterLease && this.checking) {
      // Wait for an observation begun after the grant arrived if there was
      // already an older read in flight. An already queued read is sufficient.
      await this.checking
      return this.checking ?? this.check(false,null)
    }
    if (this.saving || this.checking || this.composing || this.renaming) return this.checking
    this.needsCheck = false
    this.runningHistoryCheck=this.pendingHistoryCheck
    this.pendingHistoryCheck=undefined
    this.checking = this.checkDisk(this.disk, this.currentDisk, validator).finally(() => {
      this.checking = undefined
      this.runningHistoryCheck=undefined
      this.tryOrdinaryLease()
      workspace.update()
      if (this.needsCheck && !this.saving && !this.composing && !this.renaming) void this.check(false,null)
    })
    return this.checking
  }

  private async checkDisk(baseline: Snapshot, current: Snapshot, validator?:Snapshot) {
    const observation=this.historyObservation
    try {
      const incoming = await readSnapshot(this.url, validator??current)
      this.readError = ''
      if (this.saving || this.composing || this.disk !== baseline) { this.queueCheck(unknownHistoryCheck); return }
      // Compare server revisions, not displayed text or catalog mtime.
      // BOM/CRLF or physical identity changes can normalize to identical text.
      // A genuine external generation invalidates history even on convergence.
      if(incoming.baseRev!==current.baseRev||incoming.text!==current.text)this.resetHistoryDomain()
      const wasMissing = this.missing
      this.missing = false
      this.drafts = (incoming.drafts || []).filter(d => d.branch !== this.branch)
      const lostAccess = incoming.access !== 'edit' && (current.access === 'edit' || !!this.lease)
      if (lostAccess) this.release()
      if ((wasMissing || current.access === 'read') && incoming.access === 'edit' && !this.lease) this.pendingOrdinaryLease = true
      let checkpoint = lostAccess
      if(this.pendingSave){
        // The old baseline and current editor text stay pinned until the
        // operation receipt resolves. A GET alone cannot prove which write
        // occurred, especially when two versions converge to the same text.
        if(incoming.baseRev!==baseline.baseRev&&incoming.text!==this.pendingSave.text&&
          incoming.text!==baseline.text)this.conflict=incoming
        this.historyReviewPending=true
        if(lostAccess&&this.dirty)void this.flush()
        return
      }
      if(this.forceConflictReview){
        // A definitive failed CAS, including an operation lookup conflict,
        // is reviewed against the actual new disk even when local text was
        // undone to the previous baseline while the request was in flight.
        if(incoming.baseRev===baseline.baseRev&&incoming.text===baseline.text){
          this.forceConflictReview=false
          this.conflict=undefined
          this.acceptDisk(incoming)
        }else{
          this.conflict=incoming
          this.paused=true
          clearTimeout(this.saveTimer)
          checkpoint=true
        }
      }else if (this.conflict && workspace.active === this && workspace.modal === 'conflict') {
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
        this.noteRecoveryDeadline()
        if (workspace.active === this) workspace.notify('已刷新外部修改 · ' + nameOf(this.file))
      } else {
        this.conflict = incoming
        this.paused = true
        clearTimeout(this.saveTimer)
        checkpoint = true
      }
      if(observation===this.historyObservation)this.historyReviewPending=false
      if(checkpoint&&(this.persistenceMode==='direct'?this.recoveryDirty:this.dirty))void this.flush()
      else if(this.persistenceMode==='direct'&&this.recoveryNeedsRetry&&this.recoveryDirty&&!this.checkpointCovered)
        this.armRecoveryTimer()
    } catch (error) {
      if (error instanceof ApiError && [403, 404, 410].includes(error.status)) {
        if (!this.missing) ++this.leaseGeneration
        this.pendingOrdinaryLease = false
        this.missing = true
        this.readError = ''
      } else this.readError = message(error)
    }
  }

  beginTocCommand(){
    if(this.pendingToc||!this.editable||this.saving||this.composing||this.uploading||workspace.active!==this||workspace.leasesSuspended)return
    // A TOC command is intentionally paused for review, not an implicit
    // auto-save. Clear a previously scheduled idle save; the checkpoint may
    // publish more input while the command is pending.
    clearTimeout(this.saveTimer)
    let settle!:(accepted:boolean)=>void
    const completion=new Promise<boolean>(resolve=>{settle=resolve})
    const command={domain:this.historyDomainId,completion,settle}
    this.pendingToc=command
    const current=()=>this.pendingToc===command&&this.historyDomainId===command.domain&&workspace.active===this&&
      workspace.tabs.includes(this)&&!workspace.leasesSuspended&&this.editable&&!this.saving&&!this.composing&&!this.uploading
    const finish=(accepted:boolean)=>{
      if(this.pendingToc!==command)return
      const ok=accepted&&current()
      this.pendingToc=undefined
      // Existing draft/idle policy for ordinary edits resumes if the command
      // was declined or made no change. A generated TOC remains paused.
      this.schedule();workspace.update();command.settle(ok)
    }
    workspace.update()
    return {current,finish}
  }
  edit(value: string, pause = false, hostCommand?:'toc'|'imageReference') {
    if (!this.editable || this.editorHold || value === this.text) return
    const command=hostCommand?{domain:this.historyDomainId,seq:this.seq+1,before:this.text,next:value}:undefined
    this.tocWitness=hostCommand==='toc'?command:undefined
    this.imageReferenceWitness=hostCommand==='imageReference'?command:undefined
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
    clearTimeout(this.recoveryTimer);this.recoveryTimer=undefined
  }
  pausePersistenceTimers(){this.persistenceTimersPaused=true;this.cancelTimers()}
  resumePersistenceTimers(){this.persistenceTimersPaused=false;this.schedule()}
  private noteRecoveryDeadline(){
    if(this.persistenceMode!=='direct')return
    if(!this.recoveryDirty||this.checkpointCovered){
      this.recoveryDueAt=undefined
      clearTimeout(this.recoveryTimer);this.recoveryTimer=undefined
    }else this.recoveryDueAt??=Date.now()+15000
  }
  private armRecoveryTimer(){
    this.noteRecoveryDeadline()
    if(this.recoveryDueAt===undefined||this.recoveryTimer!==undefined||workspace.sessionBoundary||
      this.persistenceTimersPaused||this.composing||this.renaming||this.saving)return
    const remaining=Math.max(0,Math.max(this.recoveryDueAt,this.recoveryRetryAt)-Date.now())
    this.recoveryTimer=window.setTimeout(()=>{
      this.recoveryTimer=undefined
      void this.checkpointRecovery()
    },remaining)
  }
  schedule() {
    clearTimeout(this.saveTimer)
    clearTimeout(this.draftTimer)
    if(this.persistenceMode==='direct')this.noteRecoveryDeadline()
    if (workspace.sessionBoundary||this.composing||this.renaming||this.persistenceTimersPaused) return
    const cfg = workspace.session.save
    if(this.persistenceMode==='draft'){
      this.draftTimer=window.setTimeout(()=>void this.flush(),cfg.draftDelayMs)
      this.maxDraftTimer??=window.setTimeout(()=>void this.flush(),cfg.draftMaxWaitMs)
    }else if(this.recoveryDirty){
      this.armRecoveryTimer()
    }else{
      clearTimeout(this.recoveryTimer);this.recoveryTimer=undefined
      if((this.recoveryRecord||this.recoveryAttempt)&&!this.saving)void this.checkpointRecovery()
      else if(!this.recoveryRecord&&!this.recoveryAttempt&&!this.recoveryFlight&&this.recoveryError)this.clearRecoveryRecord()
    }
    const trigger=(workspace as typeof workspace & {saveTrigger?:'manual'|'auto'}).saveTrigger??cfg.mode
    if (this.dirty && !this.paused && !this.pendingToc && !this.pendingSave && trigger === 'auto' && this.editable && !this.uploading) {
      this.saveTimer = window.setTimeout(() => void this.save(undefined,false), cfg.idleMs)
    }
  }
  flush() {
    if(this.persistenceMode==='direct')return this.checkpointRecovery()
    clearTimeout(this.draftTimer)
    clearTimeout(this.maxDraftTimer)
    this.maxDraftTimer = undefined
    if(workspace.sessionBoundary)return Promise.resolve(false)
    if (this.composing || this.draftSeq === this.seq || !this.seq) return this.draftQueue
    const { text, branch, disk, seq } = this
    const protectedActivity=this.restoredActiveCheckpoint?.branch===branch?this.restoredActiveCheckpoint:undefined
    const url = this.url + '/drafts/' + encodeURIComponent(branch)
    this.draftQueue = this.draftQueue.then(async () => {
      if(workspace.sessionBoundary)return false
      try {
        if (disk.text !== text) {
          const submitted={text,editSeq:seq,baseRev:disk.baseRev,baseText:disk.text}
          const previous=protectedActivity?.unconfirmed
          if(protectedActivity)protectedActivity.unconfirmed=submitted
          let result:DraftResult
          try{result=await api<DraftResult>(url,'PUT',submitted)}
          catch(error){if(protectedActivity&&definitiveDraftRefusal(error))protectedActivity.unconfirmed=previous;throw error}
          if (!result.saved || result.editSeq !== seq) throw new Error('草稿版本已变化，请保留当前内容并核对其他草稿。')
          if(protectedActivity){protectedActivity.confirmedSeq=seq;protectedActivity.unconfirmed=undefined}
        } else if(protectedActivity){
          // A lost PUT receipt is not evidence that this row belongs to us.
          // Accept only the exact original text/base/seq observed in storage;
          // an absent or different row stays unresolved, never broad-delete.
          const uncertain=protectedActivity.unconfirmed
          if(uncertain){
            const fresh=await readSnapshot(this.url)
            const observed=fresh.drafts?.find(d=>d.branch===branch)
            if(!observed||observed.editSeq!==uncertain.editSeq||observed.text!==uncertain.text||
               observed.baseRev!==uncertain.baseRev||observed.baseText!==uncertain.baseText||observed.kind==='recovery')
              throw new Error('活动草稿版本尚未确认，请核对已保留的草稿。')
            protectedActivity.confirmedSeq=uncertain.editSeq
            protectedActivity.unconfirmed=undefined
          }
          // Non-exact DELETE is retryable when a prior DELETE already removed
          // the row, but the monotonic limit MUST be the known stored seq.
          if(protectedActivity.confirmedSeq>=0)await api(url,'DELETE',{editSeq:protectedActivity.confirmedSeq})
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
  // Exceptional persistence only. One recovery flight and one latest slot
  // share the pre-existing draft queue so the original's commit cannot race
  // an older recovery-row acknowledgement.
  checkpointRecovery(cleanSave=false):Promise<boolean>{
    if(this.persistenceMode!=='direct')return this.flush()
    clearTimeout(this.recoveryTimer);this.recoveryTimer=undefined
    // Only an explicit pending equal-source cleanup may drain its separate
    // clean activity branch while saving. No new recovery PUT in that path.
    if(workspace.sessionBoundary||this.composing||this.saving&&!cleanSave||cleanSave&&this.recoveryDirty)return Promise.resolve(false)
    if(this.recoveryFlight){
      this.recoveryAgain=true
      return this.recoveryFlight
    }
    if(this.checkpointCovered){this.noteRecoveryDeadline();return Promise.resolve(true)}
    if(!this.recoveryDirty&&!this.recoveryRecord&&!this.recoveryAttempt){this.noteRecoveryDeadline();return Promise.resolve(true)}
    const branch=this.branch,instance=workspace.session.instanceId
    const same=()=>this.persistenceMode==='direct'&&this.branch===branch&&!workspace.sessionBoundary&&workspace.session.instanceId===instance
    const flight=this.draftQueue.then(async()=>{
      let ok=true
      do{
        this.recoveryAgain=false
        if(!same()||this.composing||this.saving&&!cleanSave||cleanSave&&this.recoveryDirty)return false
        const {text,disk,seq}=this,protect=this.recoveryDirty
        // This submitted snapshot covers the previous window only if the
        // server acknowledges it. Edits during this request establish their
        // own next deadline without waiting-then-resetting on acknowledgement.
        const coveredDue=this.recoveryDueAt
        this.recoveryDueAt=undefined
        const url=this.url+'/drafts/'+encodeURIComponent(branch)
        try{
          if(protect){
            const old=this.recoveryRecord
            if(old?.branch===branch&&old.editSeq===seq&&old.baseRev===disk.baseRev&&old.text===text&&!this.recoveryError)continue
            const submitted={kind:'recovery' as const,text,baseRev:disk.baseRev,baseText:disk.text,editSeq:seq}
            const previous=this.recoveryAttempt
            this.recoveryAttempt={branch,...submitted}
            let result:DraftResult
            try{result=await api<DraftResult>(url,'PUT',submitted,false,AbortSignal.timeout(6000))}
            catch(error){if(same()&&definitiveDraftRefusal(error))this.recoveryAttempt=previous;throw error}
            if(!result.saved||result.editSeq!==seq)throw new Error('恢复副本版本已变化，请核对。')
            if(same()){
              this.recoveryRecord={branch,...submitted,updatedAt:result.updatedAt}
              this.recoveryAttempt=undefined
              this.recoverySeq=seq;this.recoveryAt=result.updatedAt
            }
          }else if(this.recoveryRecord||this.recoveryAttempt){
            const attempt=this.recoveryAttempt
            if(attempt){
              const fresh=await readSnapshot(this.url)
              if(!same())return false
              const observed=fresh.drafts?.find(d=>d.branch===attempt.branch)
              if(!observed||observed.kind!=='recovery'||observed.editSeq!==attempt.editSeq||
                observed.text!==attempt.text||observed.baseRev!==attempt.baseRev||observed.baseText!==attempt.baseText)
                throw new Error('恢复副本版本尚未确认，请核对已保留的副本。')
              this.recoveryRecord=observed
              this.recoveryAttempt=undefined
              this.recoverySeq=observed.editSeq;this.recoveryAt=observed.updatedAt
            }
            // Use the confirmed stored seq, never a later unpersisted undo
            // seq, even when that undo returned to the exact original bytes.
            const record=this.recoveryRecord
            if(!record||record.branch!==branch||!same())return false
            await api(url,'DELETE',{editSeq:record.editSeq},false,AbortSignal.timeout(6000))
            if(same())this.clearRecoveryRecord()
          }
          if(same()){this.recoveryError='';this.recoveryNeedsRetry=false;this.recoveryRetryAt=0}
        }catch(error){
          ok=false
          if(same()){
            this.recoveryError='恢复副本未保存 · '+message(error)
            this.recoveryNeedsRetry=temporarilyUnavailable(error)||error instanceof DOMException&&error.name==='TimeoutError'
            // No per-key spin on a failed checkpoint. Keep the expired
            // deadline, but pace a new edit's automatic attempt. Explicit
            // recovery checks and exact lease renewal remain available.
            this.recoveryDueAt=Math.min(coveredDue??Date.now(),this.recoveryDueAt??Infinity)
            this.recoveryRetryAt=Date.now()+10000
          }
        }
        if(!same())return false
      }while(ok&&this.recoveryAgain)
      if(ok&&same())this.armRecoveryTimer()
      return ok
    }).finally(()=>{
      if(this.recoveryFlight===flight)this.recoveryFlight=undefined
      this.recoveryAgain=false
      workspace.update()
    })
    this.recoveryFlight=flight
    this.draftQueue=flight
    return flight
  }
  private clearRecoveryRecord(){
    this.recoveryRecord=undefined;this.recoveryAttempt=undefined;this.recoverySeq=-1;this.recoveryAt=0
    this.recoveryError='';this.recoveryNeedsRetry=false;this.recoveryRetryAt=0
    if(!this.recoveryDirty)this.recoveryDueAt=undefined
  }
  private retainRecoveryRecord(){
    const old=this.recoveryRecord
    if(old&&!this.drafts.some(d=>d.branch===old.branch))this.drafts=[old,...this.drafts]
    this.clearRecoveryRecord()
  }
  persistForTransition(){return this.saveLatest()}
  // Called only after the workspace froze the editor and settled earlier
  // operations. A retained direct branch is copied to a NEW normal branch,
  // never retyped or silently deleted from private recovery storage.
  async setPersistenceMode(mode:PersistenceMode,options?:{retainDirty?:boolean}):Promise<boolean>{
    if(mode===this.persistenceMode)return true
    if(this.pendingSave||this.saveFlight||this.saving||this.composing||this.uploading||this.renaming||this.recycling||workspace.sessionBoundary)return false
    await this.draftQueue
    if(this.pendingSave||this.saveFlight||this.saving||workspace.sessionBoundary)return false
    const prior=this.persistenceMode,branch=this.branch,seq=this.seq,text=this.text,disk=this.disk,lease=this.lease
    const preserve=prior==='direct'&&mode==='draft'&&options?.retainDirty===true
    if((this.dirty||this.conflict)&&!preserve)return false
    const newBranch=crypto.randomUUID()
    const retained=preserve&&(this.dirty||!!this.conflict)
    const same=()=>this.persistenceMode===prior&&this.branch===branch&&this.seq===seq&&this.text===text&&this.disk===disk&&
      this.lease?.token===lease?.token&&this.lease?.epoch===lease?.epoch&&!workspace.sessionBoundary&&!this.pendingSave&&!this.saveFlight
    if(retained){
      try{
        const result=await api<DraftResult>(this.url+'/drafts/'+encodeURIComponent(newBranch),'PUT',{
          text,baseText:disk.text,baseRev:disk.baseRev,editSeq:1
        },false,AbortSignal.timeout(6000))
        if(!result.saved||result.editSeq!==1||!same())return false
        this.draftAt=result.updatedAt
      }catch(error){this.error=message(error);workspace.update();return false}
    }else if(!same())return false
    this.cancelTimers()
    this.recoveryDueAt=undefined;this.recoveryRetryAt=0
    if(prior==='direct')this.retainRecoveryRecord()
    this._persistenceMode=mode
    this.branch=newBranch
    this.seq=retained?1:0
    this.draftSeq=retained?1:-1
    if(!retained)this.draftAt=0
    this.draftError='';this.draftNeedsRetry=false
    this.paused=!!retained
    this.schedule();workspace.update()
    return true
  }
  async discardCurrentBranchForMigration():Promise<boolean>{
    if(!await this.settleForTransition())return false
    await this.draftQueue
    const {seq,branch,text,disk}=this
    const same=()=>this.seq===seq&&this.branch===branch&&this.text===text&&this.disk===disk&&!this.pendingSave&&!this.saveFlight&&!workspace.sessionBoundary
    try{
      const incoming=await readSnapshot(this.url)
      if(!same())return false
      const row=incoming.drafts?.find(d=>d.branch===branch)
      if(row){
        await api(this.url+'/drafts/'+encodeURIComponent(branch),'DELETE',{editSeq:row.editSeq,exact:true})
        if(!same())return false
      }
      this.drafts=this.drafts.filter(d=>d.branch!==branch)
      if(this.persistenceMode==='direct'){
        this.clearRecoveryRecord()
        if(this.dirty||this.conflict)this.seq++
      }else{
        // If a later step of migration fails, this still-open buffer holds
        // dirty text. Do not claim its deleted checkpoint is persisted. A
        // new sequence can be checkpointed above the exact DELETE's floor.
        this.draftSeq=this.dirty||this.conflict?-1:seq
        if(this.dirty||this.conflict)this.seq++
        this.draftAt=0;this.draftError=''
      }
      workspace.update()
      return true
    }catch(error){this.error=message(error);workspace.update();return false}
  }
  async discard(draft: Draft) {
    await api(this.url + '/drafts/' + encodeURIComponent(draft.branch), 'DELETE', { editSeq: draft.editSeq, exact: true })
    this.drafts = this.drafts.filter(item => item.branch !== draft.branch)
    if(this.restoredOrigin?.draft.branch===draft.branch&&this.restoredOrigin.draft.editSeq===draft.editSeq)
      this.restoredOrigin=undefined
    workspace.update()
  }
  restore(draft: Draft) {
    if (!this.editable || this.dirty || this.saving || this.pendingSave || this.saveFlight) return
    // Restoring a previously persisted draft is a new source branch
    // baseline, even if its branch identifier coincides with this buffer.
    const recovery=(draft as Draft & {kind?:string}).kind==='recovery'
    // The equal-text case needs an explicit original-file no-op save to
    // consume the selected source. Do not adopt that branch or let a timer
    // delete/update it just because its content happens to match the disk.
    const equal=draft.text===this.disk.text
    const newBranch=this.persistenceMode==='direct'||recovery||equal
    this.restoredOrigin=undefined
    if(this.branch===draft.branch)this.resetHistoryDomain()
    if(this.persistenceMode==='direct'){
      this.retainRecoveryRecord()
      this.recoveryDueAt=undefined;clearTimeout(this.recoveryTimer);this.recoveryTimer=undefined
    }
    this.branch=newBranch?crypto.randomUUID():draft.branch
    this.seq=equal?0:newBranch?1:draft.editSeq
    this.draftSeq=newBranch?-1:draft.editSeq
    this.draftAt=newBranch?0:draft.updatedAt
    this.text=draft.text
    if(newBranch){
      this.restoredOrigin={docId:this.id,draft:{...draft},activeBranch:this.branch,lease:this.lease!,instanceId:workspace.session.instanceId}
      if(this.persistenceMode==='draft')this.restoredActiveCheckpoint={branch:this.branch,confirmedSeq:-1}
    }
    if(!newBranch)this.drafts=this.drafts.filter(item=>item.branch!==draft.branch)
    this.paused = true
    if (draft.baseRev !== this.disk.baseRev && draft.baseText !== this.disk.text && this.dirty) {
      this.conflict = this.disk
      this.disk = { ...this.disk, text: draft.baseText, baseRev: draft.baseRev }
    }
    if(newBranch&&!equal)this.schedule()
    workspace.dialog(this.conflict ? 'conflict' : undefined)
  }
  async resolve(disk: Snapshot, text?: string) {
    if (this.pendingSave||this.saveFlight||this.conflict?.baseRev !== disk.baseRev || !this.writable) {
      workspace.notify('磁盘版本或编辑权限已变化，请重新核对。', true)
      return
    }
    if (!(await this.flush())) return
    if (this.conflict?.baseRev !== disk.baseRev || !this.writable) return
    this.resetHistoryDomain()
    this.acceptDisk(disk)
    this.forceConflictReview=false
    this.conflict = undefined
    this.paused = true
    if (text === undefined || text === disk.text) {
      if(this.persistenceMode==='direct')this.retainRecoveryRecord()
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
  // Ordinary writes share a single flight and one coalesced trailing request.
  // Callers waiting while a PUT is in flight observe its actual receipt, not
  // the previous "queued, return false" placeholder.
  save(restore?:RestoreRequest,explicit=true):Promise<boolean>{
    if(this.saveFlight){
      if(restore)return Promise.resolve(false)
      this.queuedSave=true
      this.queuedExplicit ||= explicit
      return this.saveFlight
    }
    const initial=this.pendingSave
    const branch=initial?.branch??this.branch,lease=initial?.lease??this.lease,instance=initial?.instanceId??workspace.session.instanceId
    const sameAuthority=()=>this.branch===branch&&!workspace.sessionBoundary&&workspace.session.instanceId===instance&&
      this.lease?.token===lease?.token&&this.lease?.epoch===lease?.epoch&&!this.leaseUncertain
    const saveAndRetireOrigin=async(request:RestoreRequest|undefined,manual:boolean)=>{
      const ok=await this.saveOne(request,false,manual)
      // Direct mode and restored recovery copies use a new activity branch.
      // Committing it does not retire the selected origin. When the exact
      // restored text is now on disk, consume that independent record using
      // the existing strict no-op operation in this same explicit save flight.
      // No cleanup follows a failed/uncertain write, a changed authority, or
      // divergent editor text; all original CAS and version checks still apply.
      if(ok&&manual&&!request&&sameAuthority()&&this.hasRestoredDraftToClean)
        return this.saveOne(undefined,false,true)
      return ok
    }
    const flight=Promise.resolve().then(async()=>{
      let ok=await saveAndRetireOrigin(restore,explicit)
      while(ok&&this.queuedSave){
        if(!sameAuthority())return false
        const nextExplicit=this.queuedExplicit
        this.queuedSave=false
        this.queuedExplicit=false
        if(!this.dirty&&!this.pendingSave&&!(nextExplicit&&this.hasRestoredDraftToClean))break
        ok=await saveAndRetireOrigin(undefined,nextExplicit)
      }
      return ok
    }).finally(()=>{
      if(this.saveFlight===flight)this.saveFlight=undefined
      this.queuedSave=false
      this.queuedExplicit=false
      workspace.update()
    })
    this.saveFlight=flight
    return flight
  }
  // A transition can demand confirmation of every input before leaving,
  // rather than treating a successful older snapshot as the latest one.
  async saveLatest():Promise<boolean>{
    const branch=this.branch,lease=this.lease
    const requiredWrite=this.dirty||!!this.pendingSave||!!this.saveFlight
    while(this.saveFlight||this.pendingSave||this.dirty){
      if(this.branch!==branch||workspace.sessionBoundary||this.conflict)return false
      if(!await this.save(undefined,false))return false
      if(requiredWrite&&(this.lease?.token!==lease?.token||this.lease?.epoch!==lease?.epoch||this.leaseUncertain))return false
    }
    return this.branch===branch&&!this.conflict&&!this.missing&&!workspace.sessionBoundary&&!this.pendingSave&&!this.dirty
  }
  // Do not make any new submission merely to settle a previous request.
  async settleForTransition():Promise<boolean>{
    if(this.saveFlight){await this.saveFlight}
    if(this.saveFlight)return false
    if(this.pendingSave&&!workspace.sessionBoundary){
      const flight=Promise.resolve().then(()=>this.saveOne(undefined,true)).finally(()=>{
        if(this.saveFlight===flight)this.saveFlight=undefined
        workspace.update()
      })
      this.saveFlight=flight
      if(!await flight)return false
    }
    if(this.checking)await this.checking
    return !this.saveFlight&&!this.pendingSave&&!this.saving
  }
  onSaveResolved(requestId:string){
    if(this.pendingSave?.requestId===requestId&&!this.saveFlight&&!workspace.sessionBoundary)
      void this.settleForTransition()
  }
  private async saveOne(restore?:RestoreRequest,settleOnly=false,explicit=false) {
    if(workspace.sessionBoundary){workspace.notify('会话需要重新连接，当前文字仍保留，未写入原件。',true);return false}
    // A real manual save during a host TOC action belongs to that exact
    // action and document. Do not consume it as an 'already latest' no-op
    // or persist only the older dirty text while the checkpoint is pending.
    const pending=this.pendingToc
    if(pending){
      if(restore)return false
      const accepted=await pending.completion
      if(!accepted||this.pendingToc||pending.domain!==this.historyDomainId||workspace.active!==this||
          !workspace.tabs.includes(this)||workspace.leasesSuspended)return false
    }
    if(this.renaming||this.saving)return false
    const outstanding=this.pendingSave
    const cleanup=explicit&&!restore&&this.hasRestoredDraftToClean?this.restoredOrigin:undefined
    if(outstanding&&(restore||outstanding.instanceId!==workspace.session.instanceId||outstanding.branch!==this.branch))return false
    if(!outstanding){
      if(settleOnly)return true
      if(this.conflict){if(workspace.active===this)workspace.dialog('conflict');return false}
      if(!this.lease||!this.editable||this.composing||this.uploading)return false
      if(restore&&this.dirty)return false
      if(!restore&&!this.dirty&&!cleanup){workspace.notify('原文件已是最新版本');return true}
    }else if(this.composing||this.uploading)return false
    const ticket:SaveTicket=outstanding??{
      text:this.text,disk:this.disk,seq:this.seq,lease:this.lease!,branch:this.branch,restore,
      requestId:crypto.randomUUID(),instanceId:workspace.session.instanceId,cleanup
    }
    restore=ticket.restore
    this.saving = true
    this.restoring = !!restore
    const priorHistoryDomain=this.historyDomainId,priorReview=this.historyReviewPending,priorFile=this.file
    const historyEvents={revisions:new Set<string>(),unknown:false,events:new Map<string,HistoryDiskEvent>()}
    this.historySaveEvents=historyEvents
    this.error = ''
    this.cancelTimers()
    const {text,disk,seq,lease,branch,requestId}=ticket
    let confirmedCleanupSnapshot:Snapshot|undefined
    workspace.update()
    let ok = false
    try {
      const query=()=>api<Saving>('/operations/'+requestId)
      const submit=()=>api<Saving>(this.url+(restore?'/restore':'/content'),restore?'POST':'PUT',{
        ...lease,...(restore?{version:restore.version}:{text}),
        editSeq:ticket.cleanup?.draft.editSeq??seq,branch:ticket.cleanup?.draft.branch??branch,
        ...(ticket.cleanup?{unchangedOnly:true}:{}),baseRev:disk.baseRev,requestId
      })
      let saved:Saving
      if(outstanding){
        this.queueCheck(unknownHistoryCheck)
        try{saved=await query()}
        catch(error){
          // Only an explicit user retry of an operation that the server says
          // is absent can re-submit. Re-read the exact current disk/authority;
          // the same id, text and fingerprint are mandatory. An automatic or
          // navigation drain never blindly replays an unconfirmed write.
          if(!explicit||restore||!(error instanceof ApiError)||error.status!==404||error.code!=='UNKNOWN_OPERATION')throw error
          const same=()=>!workspace.sessionBoundary&&workspace.session.instanceId===ticket.instanceId&&
            this.branch===branch&&this.disk.baseRev===disk.baseRev&&this.editable&&!this.conflict&&
            this.lease?.token===lease.token&&this.lease?.epoch===lease.epoch&&!this.leaseUncertain&&
            (!ticket.cleanup||this.ownsRestoredOrigin(ticket.cleanup))
          if(!same())throw new UnconfirmedSave()
          const fresh=await readSnapshot(this.url)
          if(!same()||fresh.access!=='edit'||fresh.truncated||fresh.baseRev!==disk.baseRev||fresh.text!==disk.text)
            throw new UnconfirmedSave()
          try{saved=await submit()}catch(retryError){
            if(!temporarilyUnavailable(retryError)&&!(retryError instanceof ApiError&&retryError.code==='PENDING'))throw retryError
            saved=await query()
          }
          if(saved?.pending)saved=await query()
        }
      }else{
        if(this.persistenceMode==='direct'){
          await this.draftQueue
          if(ticket.cleanup&&!this.checkpointCovered){
            if(!this.hasRestoredDraftToClean||this.seq!==seq||this.disk.baseRev!==disk.baseRev||
              !await this.checkpointRecovery(true))return false
          }
        }else if(ticket.cleanup){
          // A restored origin has its own branch, but the user may since have
          // edited this active branch, checkpointed it and undone back to
          // the original. Finish that branch's existing clean checkpoint
          // first. The protected flush's bound is a confirmed stored seq,
          // not the local undo seq; it cannot delete a newer editor's row.
          await this.draftQueue
          if(!this.hasRestoredDraftToClean||this.seq!==seq||this.disk.baseRev!==disk.baseRev)return false
          if(seq>0&&this.draftSeq!==seq&&!await this.flush())return false
        }else await this.flush()
        if(workspace.sessionBoundary||this.lease?.token!==lease.token||this.lease?.epoch!==lease.epoch||
           this.branch!==branch||this.leaseUncertain||
           ticket.cleanup&&(!this.ownsRestoredOrigin(ticket.cleanup)||this.seq!==seq||this.text!==text||this.disk.baseRev!==disk.baseRev||!this.hasRestoredDraftToClean))return false
        // Keep this exact ticket until a definitive response. Errors after a
        // physical replacement may be transport errors or server failures.
        this.pendingSave=ticket
        try{
          saved=await submit()
        }catch(error){
          const ambiguous=temporarilyUnavailable(error)||error instanceof ApiError&&error.code==='PENDING'
          if(!ambiguous){
            // A well-defined refusal of the original request is conclusive.
            this.pendingSave=undefined
            throw error
          }
          this.queueCheck(unknownHistoryCheck)
          saved=await query()
        }
        if(saved?.pending){
          this.queueCheck(unknownHistoryCheck)
          saved=await query()
        }
      }
      const receipt=confirmedSave(saved)
      if(ticket.cleanup){
        // Do not apply a cleanup receipt to ordinary save bookkeeping: the
        // origin and active seq differ, no original bytes changed, and input
        // may have continued while this request was in flight. Re-read the
        // authoritative list before reporting removal. If that read fails,
        // retain the same ticket and query its operation on explicit retry.
        if(receipt.unchanged!==true||receipt.baseRev!==disk.baseRev)throw new UnconfirmedSave()
        const fresh=await readSnapshot(this.url)
        if(workspace.sessionBoundary||workspace.session.instanceId!==ticket.instanceId||this.branch!==branch||
          fresh.truncated||fresh.access!=='edit'||!Array.isArray(fresh.drafts))throw new UnconfirmedSave()
        const selected=fresh.drafts?.find(d=>d.branch===ticket.cleanup!.draft.branch)
        if(selected&&selected.editSeq<=ticket.cleanup.draft.editSeq)throw new UnconfirmedSave()
        // Revalidate the same authoritative response when reconciling disk/history
        // below. Never skip the second GET: its ETag includes file and journal
        // changes, so a concurrent edit or sibling draft still returns fresh data.
        confirmedCleanupSnapshot=fresh
        this.pendingSave=undefined
        if(this.restoredOrigin===ticket.cleanup)this.restoredOrigin=undefined
        this.drafts=(fresh.drafts||[]).filter(d=>d.branch!==this.branch)
        workspace.notify(selected?'已恢复记录出现更新，已保留新版供核对。':'已清理已恢复记录，原文件未改动。',!!selected)
        this.queueCheck(unknownHistoryCheck)
        ok=true
        return true
      }
      this.pendingSave=undefined
      if(this.branch!==branch||workspace.sessionBoundary)return false
      const savedText = restore?.text ?? text
      const externalDuringSave=historyEvents.unknown||[...historyEvents.revisions].some(rev=>rev!==receipt.baseRev)
      if(restore||externalDuringSave)this.resetHistoryDomain()
      if (restore) this.text = savedText
      this.acceptDisk({ ...disk, text: savedText, baseRev: receipt.baseRev })
      if(!restore&&!externalDuringSave&&!receipt.unchanged&&!historyEvents.revisions.has(receipt.baseRev)&&!workspace.eventStreamInterrupted&&!this.historyLeaseUncertain)
        this.rememberOwnHistoryRevision(receipt.baseRev)
      if (!receipt.unchanged) this.receipt = { rev: receipt.baseRev, text: savedText, time: Date.now() }
      // A prior write can be acknowledged after its lease was lost. Record the
      // actual commit, but do not arm a new automatic write under another grant.
      this.paused = this.lease?.token !== lease.token || this.leaseUncertain
      this.draftError = ''
      const activeCheckpoint=this.restoredActiveCheckpoint
      if(activeCheckpoint?.branch===branch){
        activeCheckpoint.confirmedSeq=Math.max(activeCheckpoint.confirmedSeq,seq)
        if(activeCheckpoint.unconfirmed&&activeCheckpoint.unconfirmed.editSeq<=seq)activeCheckpoint.unconfirmed=undefined
      }
      if(this.persistenceMode==='direct'){
        // finish clears this exact branch only through the acknowledged seq.
        if((!this.recoveryRecord||this.recoveryRecord.editSeq<=seq)&&(!this.recoveryAttempt||this.recoveryAttempt.editSeq<=seq))this.clearRecoveryRecord()
        if(this.seq!==seq){this.seq++;this.schedule()}
      }else if (this.seq === seq) this.draftSeq = seq
      else {
        // A newer draft may have already reached the server on the old baseline.
        this.seq++
        this.draftSeq = -1
        this.schedule()
      }
      const exactOwn=!restore&&!externalDuringSave&&this.historyDomainId===priorHistoryDomain&&this.branch===branch&&
        this.lease?.token===lease.token&&this.lease?.epoch===lease.epoch&&!this.leaseUncertain&&
        !this.historyLeaseUncertain&&!workspace.eventStreamInterrupted&&!workspace.eventSessionExpired&&
        this.file.rootId===priorFile.rootId&&this.file.path===priorFile.path&&this.file.access===priorFile.access
      if(exactOwn){
        // No preexisting review or uncertain event is cleared. A single early
        // same-revision event has now received its exact HTTP acknowledgement.
        if(!priorReview&&historyEvents.revisions.size===1&&historyEvents.revisions.has(receipt.baseRev))this.historyReviewPending=false
        this.historyOwnCatalog={domain:priorHistoryDomain,rev:receipt.baseRev,mtimeNs:receipt.mtimeNs,
          rootId:this.file.rootId,path:this.file.path,access:this.file.access,until:Date.now()+30000,event:historyEvents.events.get(receipt.baseRev)}
      }
      this.queueCheck(exactOwn?this.knownRevision(receipt.baseRev):unknownHistoryCheck)
      if(!workspace.online)workspace.scheduleCatalog()
      ok = true
    } catch (error) {
      // A conflict receipt is not an acknowledged save, including a
      // recovered conflict:true reply. Other lookup failures remain unknown.
      if(error instanceof ApiError&&error.status===409&&error.code==='CONFLICT'){
        this.pendingSave=undefined
        if(!ticket.cleanup){
          this.forceConflictReview=true
          this.receipt=undefined
        }
      }
      if(this.pendingSave){
        this.error=new UnconfirmedSave().message
        this.queueCheck(unknownHistoryCheck)
      }
      if (error instanceof ApiError && error.status === 409) {
        this.queueCheck(unknownHistoryCheck)
        if(!this.pendingSave)this.error=message(error)
        workspace.notify(message(error), true)
      }
      else {
        if (error instanceof ApiError && error.status === 423) void this.renew()
        if(!this.pendingSave)this.error = message(error)
      }
      this.paused = true
    } finally {
      // Failed/uncertain own writes cannot claim events as our own.
      if(!ok&&(historyEvents.unknown||historyEvents.revisions.size))this.resetHistoryDomain()
      this.historySaveEvents=undefined
      this.saving = false
      this.restoring = false
      workspace.update()
      if (this.needsCheck) await this.check(false,null,confirmedCleanupSnapshot)
      if(this.persistenceMode==='direct'){
        this.noteRecoveryDeadline()
        if(!ok&&this.recoveryDirty)void this.checkpointRecovery()
        else if(this.dirty||this.recoveryRecord||this.recoveryAttempt)this.schedule()
      }else if(ticket.cleanup&&(this.dirty||!this.checkpointCovered))this.schedule()
    }
    return ok
  }

  async putImage(file: File) {
    if (this.editorHold||this.renaming||!this.lease || !this.editable) throw new Error('当前文档只读或正在重命名')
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
