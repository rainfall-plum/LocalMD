import { generateContents } from './outlineText'
import { folderAt, generationNotice, historyAddress, parentFolder, readOnlyFolderAddress, sameFolder, type FolderAddress, type FolderInfo, type IndexGenerationResult } from './folderView'
import { LibraryState, remember, resume, startup } from './libraryState'
import { watchEvents } from './watch-events'
import { incomingDocument, showDocumentInAddress } from './document-links'
import { documentLinkOverride, setDocumentLinksPreference, DOCUMENT_LINK_PREFERENCE_KEY } from './documentLinkPreference'
import { api, ApiError, readSnapshot, docPath, message, nameOf, startSession, probeSession, type Catalog, type Entry, type Mode, type Session } from './api'
import { BufferDoc, checkpointEditor, releaseEditorHold, closingLeaseMessage, releaseClosingTicket, type ClosingLeaseResult, type ClosingLeaseTicket } from './BufferDoc'
import type { ActiveRenameProof } from '../src/contracts'
import {isNestedOrderedMarkers,type NestedOrderedMarkers} from '../shared/listMarkerStyle'
import { asBool, readPref, tryWritePref } from './navPrefs'
export { BufferDoc } from './BufferDoc'

type PendingClosingLease={ticket:ClosingLeaseTicket;until:number;pending?:Promise<ClosingLeaseResult>}
type DiskEvent = Partial<Entry> & { seq:number; instanceId:string; type: string; docId?: string; epoch?: number; revision?:string; requestId?:string }
export type DialogKind = 'history' | 'drafts' | 'conflict' | 'takeover' | 'images' | 'settings'
export type FileReceipt = {label:string;file?:Entry}
export type Notice = { text: string; error: boolean; file?: Entry; receipt?: FileReceipt; catalogRetry?: 'available'|'pending' }

export type PersistenceMode='draft'|'direct'
type SaveTrigger='manual'|'auto'
type ModeChoice='retain'|'save'|'discard'
type ModeResult={choice:ModeChoice;status:'done'|'failed';message?:string}
export type ModeReview={target:PersistenceMode;docs:BufferDoc[];busy:boolean;error:string;results:Record<string,ModeResult>}
type SearchTarget={line:number;column?:number;match:string;mode:Mode}
type TravelTarget={direction:number;target:string;previous?:string}
type DirectTarget=
  {kind:'document';file:Entry;onSelected?:()=>void;stillWanted?:()=>boolean;silent?:boolean;search?:SearchTarget;mode?:Mode;travel?:TravelTarget}|
  {kind:'folder';address:FolderAddress;replace?:boolean;expectedIndex?:string;stillWanted?:()=>boolean;onSelected?:()=>void;travel?:TravelTarget}|
  {kind:'close';stillWanted?:()=>boolean;travel?:TravelTarget}
type DirectPending={target:DirectTarget;resolve:(ok:boolean)=>void}
type FrozenDoc={doc:BufferDoc;token:string;domain:string}
const isPersistenceMode=(v:unknown):v is PersistenceMode=>v==='draft'||v==='direct'
const isSaveTrigger=(v:unknown):v is SaveTrigger=>v==='manual'||v==='auto'
function workspacePreference<T>(key:string,initial:T,valid:(value:unknown)=>boolean):T{
  try{const raw=sessionStorage.getItem('localmd.session.'+key);if(raw!==null){const value:unknown=JSON.parse(raw);if(valid(value))return value as T}}catch{}
  return readPref(key,initial,valid)
}
function writeWorkspacePreference(key:string,value:unknown){
  const saved=tryWritePref(key,value)
  try{sessionStorage.setItem('localmd.session.'+key,JSON.stringify(value))}catch{return false}
  return saved
}
const directResume=()=>workspacePreference<{id:string;mode:Mode}|null>('directSessionDoc',null,v=>v===null||
  !!v&&typeof v==='object'&&typeof (v as {id?:unknown}).id==='string'&&['wysiwyg','ir','sv'].includes((v as {mode:string}).mode))

function directoryHistoryStep(){
  const value=history.state?.localmdDirectoryStep
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:undefined
}
class Workspace {
  directory?:FolderAddress
  private folderMemo?:{catalog:Catalog;target:FolderAddress;info:FolderInfo|undefined}
  get currentFolder(){
    const target=this.directory
    if(!target)return
    if(this.folderMemo?.target!==target||this.folderMemo.catalog!==this.catalog)
      this.folderMemo={target,catalog:this.catalog,info:folderAt(this.catalog,target)}
    return this.folderMemo.info
  }
  private authoredNumbering=readPref<NestedOrderedMarkers|null>('nestedOrderedMarkers',null,isNestedOrderedMarkers)
  get nestedOrderedMarkers(){return this.authoredNumbering??'decimal'}
  get newOrderedMarkers(){return this.authoredNumbering??undefined}
  // Freeze the pre-upgrade browser display choice before editing the new default.
  // Never rewrite or guess the formatting of old files just because Settings opened.
  readonly legacyOrderedMarkers=readPref<NestedOrderedMarkers>('legacyOrderedMarkers',this.nestedOrderedMarkers,isNestedOrderedMarkers)
  setNestedOrderedMarkers(value:NestedOrderedMarkers){
    if(!isNestedOrderedMarkers(value))return false
    const frozen=tryWritePref('legacyOrderedMarkers',this.legacyOrderedMarkers)
    this.authoredNumbering=value;this.update();return frozen&&tryWritePref('nestedOrderedMarkers',value)
  }
  directoryHeading=readPref<number>('directoryHeading',1,v=>Number.isInteger(v)&&Number(v)>=1&&Number(v)<=6)
  setDirectoryHeading(value:number){
    if(!Number.isInteger(value)||value<1||value>6)return false
    this.directoryHeading=value;this.update();return tryWritePref('directoryHeading',value)
  }
  private directoryStep=0
  private directoryPop=0
  private directoryNavigating=false
  private pushDirectoryHistory(state:Record<string,unknown>){
    this.directoryStep++
    history.pushState({...state,localmdDirectoryStep:this.directoryStep},'')
  }
  private syncDirectoryHistory(){
    if(!this.directory)return
    const current=this.currentFolder
    if(current&&this.directory.folderId&&!sameFolder(current,this.directory))return
    const address=current?readOnlyFolderAddress(current):this.directory
    if(current&&(this.directory.path!==address.path||this.directory.folderId!==address.folderId))this.directory=address
    if(this.directoryNavigating)return
    if(address.folderId){
      const before=historyAddress(history.state?.localmdDirectoryPage)
      if(!before||before.path!==address.path||!sameFolder(before,address))
        history.replaceState({...history.state,localmdDirectoryPage:address,localmdDirectoryDoc:null},'')
    }
    this.syncDocumentAddress()
  }
  private currentLocation(){
    return this.directory?'dir:'+JSON.stringify(this.directory):this.active?.id
  }
  private rememberLocation(){
    const value=this.currentLocation()
    if(value){this.back=[...this.back.slice(-99),value];this.forward=[]}
  }
  async openFolder(address:FolderAddress,replace=false,stillWanted?:()=>boolean,expectedIndex?:string){
    if(this.editProtectionMutation)return false
    if(this.persistenceMode==='direct')return this.supersedeDirect({kind:'folder',address,replace,stillWanted,expectedIndex})
    if(this.modeReview)return false
    if(this.active?.composing||this.active?.uploading){this.notify('请先完成当前编辑或上传。');return false}
    if(stillWanted&&!stillWanted())return false
    const serial=++this.openingSeq
    this.opening=undefined
    let found=folderAt(this.catalog,address)
    // Catalogue event publication may be briefly behind a native rename.
    // Recheck authorized catalog by physical identity, never by a replacement path.
    if(!found&&address.folderId){
      for(const wait of [0,160,400,800]){
        if(wait)await new Promise(resolve=>setTimeout(resolve,wait))
        if(serial!==this.openingSeq||(stillWanted&&!stillWanted()))return false
        try{await this.refresh()}catch(e){if(serial===this.openingSeq)this.notify(message(e),true);return false}
        if(serial!==this.openingSeq||(stillWanted&&!stillWanted()))return false
        found=folderAt(this.catalog,address)
        if(found)break
      }
    }
    if(!found?.online||expectedIndex&&found.index?.docId!==expectedIndex){
      this.notify('无法确认原目录或索引的身份，请从侧栏重新选择。',true);return false
    }
    if(this.active?.composing||this.active?.uploading){this.notify('请先完成当前编辑或上传。');return false}
    if(serial!==this.openingSeq||(stillWanted&&!stillWanted()))return false
    if(this.directory&&sameFolder(this.directory,found)){this.directory=readOnlyFolderAddress(found);this.syncDirectoryHistory();this.syncActiveTitle();this.update();return true}
    if(!replace&&!this.navigating&&!this.directoryNavigating)this.rememberLocation()
    if(!replace&&!this.directoryNavigating){
      history.replaceState({...history.state,localmdDirectoryDoc:this.active?.id??null},'')
      this.pushDirectoryHistory({...history.state,localmdDirectoryPage:undefined,localmdDirectoryDoc:null})
    }
    // Keep all existing document buffers and their draft protection untouched.
    void this.active?.flush()
    this.active=undefined;this.directory=readOnlyFolderAddress(found);this.opened=true;this.viewSeq++;this.modal=undefined
    // During browser traversal this entry already exists; update its canonical
    // directory spelling after a verified rename, without adding another entry.
    if(found.folderId)history.replaceState({...history.state,localmdDirectoryPage:this.directory,localmdDirectoryDoc:null},'')
    this.syncDocumentAddress();this.syncActiveTitle();this.update();return true
  }
  private async restoreDirectoryHistory(){
    const target=historyAddress(history.state?.localmdDirectoryPage),step=directoryHistoryStep(),doc=incomingDocument()||history.state?.localmdDirectoryDoc
    if(!target&&!this.directory&&step===undefined)return
    const serial=++this.directoryPop,stillWanted=()=>serial===this.directoryPop
    this.openingSeq++;this.opening=undefined
    if(step===this.directoryStep){this.directoryNavigating=false;this.syncDirectoryHistory();return}
    this.directoryNavigating=true
    try{
      let opened=false
      if(target)opened=await this.openFolder(target,true,stillWanted)
      else{
        const file=this.catalog.docs.find(d=>d.docId===doc)
        if(file)opened=await this.open(file,false,undefined,stillWanted)
        else if(doc)this.notify('历史文档已不可用。',true)
        else if(!this.active?.composing&&!this.active?.uploading){if(this.persistenceMode==='direct')opened=await this.supersedeDirect({kind:'close',stillWanted});else {this.select();opened=true}}
      }
      if(!stillWanted())return
      if(opened){if(step!==undefined)this.directoryStep=step;return}
      if(step!==undefined&&step!==this.directoryStep)history.go(this.directoryStep-step)
    }finally{if(stillWanted())this.directoryNavigating=false}
  }
  private generating=new Set<string>()
  directoryGenerationReport?:{folderId:string;result:IndexGenerationResult}
  directoryMaintenanceBusy=false
  setDirectoryMaintenanceBusy(value:boolean){if(this.directoryMaintenanceBusy!==value){this.directoryMaintenanceBusy=value;this.update()}}
  generatingDirectory(_id?:string){return this.generating.size>0}
  async generateIndex(request:FolderAddress){
    if(this.directoryMaintenanceBusy)return
    const folder=request.folderId?folderAt(this.catalog,request):undefined
    if(!folder||!folder.writable||folder.boundIndex||!folder.folderId||this.generatingDirectory(folder.folderId))return
    this.generating.add(folder.folderId);this.update()
    try{
      const result=await api<IndexGenerationResult>('/library/directory-page','POST',readOnlyFolderAddress(folder))
      const detail=generationNotice(result),receipt={label:'递归生成目录索引'}
      if(detail.error)this.directoryGenerationReport={folderId:folder.folderId,result}
      else if(this.directoryGenerationReport?.folderId===folder.folderId)this.directoryGenerationReport=undefined
      this.lastFileReceipt=receipt;this.showNotice({...detail,receipt})
      // A partial result can have created many valid indexes. Refresh them,
      // never repeat the mutation to recover from a catalogue read failure.
      await this.refresh().catch(e=>{
        if(this.lastFileReceipt===receipt&&this.notice?.receipt===receipt)
          this.showNotice({text:detail.text+' 目录暂未刷新：'+message(e),error:true,receipt,catalogRetry:'available'})
      })
    }catch(e){
      const unknown=!(e instanceof ApiError)||e.status>=500
      this.notify(unknown?'递归生成结果暂未确认；可能已保留部分生成文件，不会自动重试。'+message(e):message(e),true)
      // A lost response does not prove that the operation failed before any
      // child committed. Reconcile visible state with one read only.
      await this.refresh().catch(()=>{})
    }
    finally{this.generating.delete(folder.folderId);this.update()}
  }
  session!: Session
  catalog: Catalog = { roots: [], docs: [] }
  loading = true
  online = false
  eventStreamInterrupted = false
  eventSessionExpired = false
  eventReconnectRequired = false
  reconnectingSession = false
  get sessionBoundary(){return this.eventSessionExpired||this.eventReconnectRequired}
  fatal = ''
  persistenceMode=workspacePreference<PersistenceMode>('persistenceMode','draft',isPersistenceMode)
  saveTriggerOverride=workspacePreference<SaveTrigger|null>('saveTrigger',null,v=>v===null||isSaveTrigger(v))
  get saveTrigger():SaveTrigger{return this.saveTriggerOverride??this.session?.save.mode??'manual'}
  setSaveTrigger(value:SaveTrigger|null){
    if(value!==null&&!isSaveTrigger(value)||this.modeReview||this.navigationPending)return false
    this.saveTriggerOverride=value
    const saved=writeWorkspacePreference('saveTrigger',value)
    for(const doc of this.tabs)if(!doc.lazy)doc.schedule()
    if(!saved)this.notify('保存时机已在当前工作区生效，浏览器未保存该偏好。',true)
    this.update();return saved
  }
  modeReview?:ModeReview
  private modeFrozen:FrozenDoc[]=[]
  private modeProofs=new Map<BufferDoc,{seq:number;text:string;domain:string}>()
  editorMountGeneration=0
  private directWanted?:DirectPending
  private directRunning=false
  private directFileMutation=false
  private editProtectionMutation=false
  get navigationPending(){return this.directRunning||!!this.directWanted||this.directFileMutation||this.editProtectionMutation}
  tabs: BufferDoc[] = []
  active?: BufferDoc
  closeReview?: { docs: BufferDoc[]; busy: boolean; error: string; single: boolean }
  closedFiles: Entry[] = []
  private closingReleases = new Map<string,PendingClosingLease[]>()
  private closingCleanup?:number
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
    showDocumentInAddress(this.documentLinks ? this.currentFolder?.index?.docId??this.active?.id : undefined)
  }
  setDocumentLinks(value: boolean | null) {
    const configDefault = this.session?.ui.documentLinks ?? true
    this.linkPreference = value === configDefault ? null : value
    const persisted = setDocumentLinksPreference(this.linkPreference)
    this.syncDocumentAddress()
    this.update()
    return persisted
  }
  allowMarkdownConversion = readPref('allowMarkdownConversion',false,asBool)
  setAllowMarkdownConversion(value: boolean) {
    this.allowMarkdownConversion = value
    const persisted = tryWritePref('allowMarkdownConversion',value)
    this.update()
    return persisted
  }
  autoContextPanel = readPref('autoContextPanel',true,asBool)
  setAutoContextPanel(value:boolean){
    this.autoContextPanel=value
    const persisted=tryWritePref('autoContextPanel',value)
    this.update()
    return persisted
  }
  selectionToolbar = readPref('selectionToolbar',true,asBool)
  setSelectionToolbar(value:boolean){
    this.selectionToolbar=value
    const persisted=tryWritePref('selectionToolbar',value)
    this.update()
    return persisted
  }
  blockEditing = readPref('blockEditing',false,asBool)
  setBlockEditing(value:boolean){
    this.blockEditing=value
    const persisted=tryWritePref('blockEditing',value)
    this.update()
    return persisted
  }
  showHeadingActions = readPref('showHeadingActions',true,asBool)
  setShowHeadingActions(value:boolean){
    this.showHeadingActions=value
    const persisted=tryWritePref('showHeadingActions',value)
    this.update()
    return persisted
  }
  private catalogTimer?: number
  private toastTimer?: number
  private refreshSeq = 0
  private appliedRefreshSeq = 0
  private viewSeq = 0
  private lastFileReceipt?: FileReceipt
  private openingSeq = 0
  leasesSuspended = false
  private recyclingIds = new Set<string>()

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
    this.showNotice({text,error,file})
  }
  private showNotice(notice:Notice) {
    clearTimeout(this.toastTimer)
    this.notice = notice
    if(!notice.catalogRetry)
      this.toastTimer = window.setTimeout(() => { this.notice = undefined; this.update() }, notice.error || notice.file ? 8000 : 3400)
    this.update()
  }
  // The mutation has already committed. Reads may fail or arrive after the user
  // changes documents; neither a catalog retry nor an automatic open repeats the POST.
  fileCommitted(receipt:FileReceipt) {
    this.lastFileReceipt=receipt
    this.showNotice({text:receipt.label+'成功',error:false,file:receipt.file,receipt})
    if(receipt.file){
      const view=this.viewSeq
      void this.open(receipt.file,false,undefined,()=>this.viewSeq===view&&!this.modal&&!this.closeReview&&!document.querySelector('dialog[open]'))
    }
    void this.refresh().catch(e=>this.catalogReadError(e,receipt))
  }
  private catalogReadError(error:unknown,receipt?:FileReceipt) {
    if(!receipt){
      // A background read started before a newer operation must not overwrite its receipt.
      if(!this.notice?.receipt)this.notify(message(error),true)
      return
    }
    if(receipt!==this.lastFileReceipt || (this.notice && this.notice.receipt!==receipt))return
    this.showNotice({text:receipt.label+'成功，但目录暂未刷新：'+message(error),error:true,file:receipt.file,receipt,catalogRetry:'available'})
  }
  retryFileCatalog(receipt:FileReceipt) {
    const notice=this.notice
    if(notice?.receipt!==receipt || notice.catalogRetry!=='available')return
    this.showNotice({...notice,catalogRetry:'pending'})
    void this.refresh().catch(e=>this.catalogReadError(e,receipt))
  }
  dialog(kind?: DialogKind) {
    if(kind!==this.modal)this.viewSeq++
    const reviewed = this.modal === 'conflict' && kind !== 'conflict' ? this.active : undefined
    this.modal = kind
    this.update()
    // Once the review closes, reconcile a disk reversion/convergence normally.
    if (reviewed?.conflict) void reviewed.check()
  }

  library = new LibraryState(this.update,(text,error)=>this.notify(text,error))
  private seq = -1
  private instance = ''
  private pendingEntryTimer?: number
  private pendingEntries = new Map<string, Entry>()
  private pendingEntryEvents = new Map<string,{instanceId:string;seq:number}|null>()
  private applyDelta(data: DiskEvent) {
    const id=data.docId
    if (!id || !data.rootId || !data.path || !data.access || !data.mtimeNs || data.size===undefined) return false
    const {rootId,path,access,mtimeNs,size}=data
    const current=this.catalog.docs.find(d=>d.docId===id)
    // New paths may include new ancestors or permission changes. Reconcile those in one batch.
    if(!current || current.rootId!==rootId || current.path!==path || current.access!==access || data.generatedIndex!==current.generatedIndex || data.generatedFolderId!==current.generatedFolderId || data.generatedIndexIssue!==current.generatedIndexIssue||data.userReadOnly!==current.userReadOnly||data.userReadOnlyRevision!==current.userReadOnlyRevision)return false
    // A coalesced catalog group is not a unique save receipt.
    this.pendingEntryEvents.set(id,this.pendingEntries.has(id)?null:{instanceId:data.instanceId,seq:data.seq})
    this.pendingEntries.set(id,{...current,docId:id,rootId,path,access,mtimeNs,size})
    // The number of distinct IDs is not a scheduling flag: repeated events
    // for the same file still belong to this single coalescing window.
    if(this.pendingEntryTimer===undefined)this.pendingEntryTimer=window.setTimeout(()=>{
      this.pendingEntryTimer=undefined
      if(!this.pendingEntries.size)return
      const docs=this.catalog.docs.map(d=>this.pendingEntries.get(d.docId)??d)
      docs.sort((a,b)=>a.mtimeNs===b.mtimeNs?a.rootId.localeCompare(b.rootId,'en')||a.path.localeCompare(b.path,'en'):BigInt(a.mtimeNs)>BigInt(b.mtimeNs)?-1:1)
      for(const tab of this.tabs) {
        const fresh=this.pendingEntries.get(tab.id)
        if(fresh){const event=this.pendingEntryEvents.get(tab.id)??undefined;tab.file=fresh;void tab.checkCatalogEntry(fresh,event)}
      }
      this.pendingEntries.clear();this.pendingEntryEvents.clear()
      this.catalog={...this.catalog,docs}
      this.syncDirectoryHistory();this.syncActiveTitle();this.update()
    },100)
    return true
  }
  async init() {
    try {
      this.session = await startSession()
      this.directoryStep=directoryHistoryStep()??0
      history.replaceState({...history.state,localmdDirectoryStep:this.directoryStep},'')
      await this.library.load().catch(e=>this.notify(message(e),true))
      watchEvents({
        sameSession: next=>!!next.instanceId&&next.instanceId===this.session.instanceId&&next.csrf===this.session.csrf,
        connected: () => {
          this.online = true
          this.eventStreamInterrupted = this.eventSessionExpired = this.eventReconnectRequired = false
          if (!this.loading) {
            this.library.sync()
            this.resync()
            window.dispatchEvent(new Event('localmd:lan-status'))
          }
          this.update()
        },
        interrupted: (expired,changed=false) => {
          this.online = false
          this.eventStreamInterrupted = true
          this.eventSessionExpired = expired
          this.eventReconnectRequired = changed
          for(const doc of this.tabs){
            doc.onHistoryStreamInterrupted()
            if(this.sessionBoundary)doc.pauseForSessionBoundary()
          }
          this.update()
        },
        message: event => {
          const data: DiskEvent = JSON.parse(event.data)
          const continuous=this.instance===data.instanceId && this.seq+1===data.seq
          if (!continuous && !this.loading)this.scheduleCatalog()
          this.seq=data.seq
          if(data.type==='library.settings'){this.library.sync();return}
          if (data.type === 'lan.status') {
            // No document or catalog changed. Only mounted owner settings need to re-read.
            window.dispatchEvent(new Event('localmd:lan-status'))
            return
          }
          const doc = this.tabs.find(d => d.id === data.docId)
          if(data.type==='save.resolved'){
            // This notification never authorizes a new write. BufferDoc only
            // resolves the exact outstanding ticket under its existing ID.
            if(typeof data.requestId==='string')doc?.onSaveResolved(data.requestId)
            return
          }
          if (data.type === 'lease.revoked') {
            doc?.onLeaseRevoked(data.epoch)
          } else {
            if (data.type === 'doc.changed') {doc?.onDiskChanged(data.revision,{instanceId:data.instanceId,seq:data.seq,continuous});return}
            if (continuous && data.type==='catalog.upsert' && this.applyDelta(data))return
            this.scheduleCatalog()
          }
        },
      })
      window.addEventListener('pagehide', event => {
        this.leasesSuspended = true
        this.rememberSession()
        for (const doc of this.tabs) {
          if(this.persistenceMode==='direct'){
            if(doc.dirty&&!doc.checkpointCovered)void doc.checkpointRecovery()
            if(!doc.saving&&!doc.saveOutcomeUnknown)doc.release(event.persisted)
          }else {void doc.flush();doc.release(event.persisted)}
        }
        // One bounded keepalive attempt for already closed tabs whose previous
        // acknowledgement failed; no persistent token or background poll.
        this.pruneClosingLeases()
        for(const records of this.closingReleases.values())for(const record of records)
          if(!record.pending)void this.retryClosingRecord(record,1)
      })
      window.addEventListener('pageshow', event => {
        if (!event.persisted) return
        this.leasesSuspended = false
        for (const doc of this.tabs) doc.resumePage()
        this.resync()
      })
      await this.refresh()
      window.addEventListener('popstate',()=>void this.restoreDirectoryHistory())
      window.addEventListener('storage', event => {
        if (event.key === DOCUMENT_LINK_PREFERENCE_KEY || event.key === null) {
          this.linkPreference = documentLinkOverride()
          this.syncDocumentAddress()
        } else if (event.key !== 'localmd.ui.allowMarkdownConversion') return
        if (event.key === 'localmd.ui.allowMarkdownConversion' || event.key === null)
          this.allowMarkdownConversion = readPref('allowMarkdownConversion',false,asBool)
        this.update()
      })
      window.setInterval(() => {
        for (const doc of this.tabs) doc.syncLease()
      }, this.session.lease.heartbeatSeconds * 1000)
      window.setInterval(() => {
        if (!document.hidden&&!this.sessionBoundary) void this.active?.checkPeriodically()
      }, 12000)
      window.addEventListener('focus', () => this.resync())
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) this.tabs.forEach(doc => {
          if(this.persistenceMode==='direct'){if(doc.dirty&&!doc.checkpointCovered)void doc.checkpointRecovery()}
          else void doc.flush()
        })
        else this.resync()
      })
      window.addEventListener('beforeunload', event => {
        if (this.tabs.some(d => this.persistenceMode==='direct'?
          d.hasUnpersistedWork||d.dirty||d.saveOutcomeUnknown||d.composing||!!d.uploading:
          d.saving || (d.dirty && d.draftSeq !== d.seq)) || this.navigationPending||!!this.modeReview ||
            this.sessionBoundary&&this.hasUnfinishedSessionWork()) {
          event.preventDefault()
          event.returnValue = true
        }
      })

    } catch (error) {
      this.fatal = !this.session && error instanceof ApiError && error.status === 401
        ? '本机会话未能建立，请确认 LocalMD 服务已启动，然后点击“重新连接”。'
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

  // A restored cookie authorizes the browser, not this live page's old
  // CSRF, in-flight writes, lease/history domain or editor selection. Do not
  // mutate the current API credential or automatically replay old actions.
  private hasUnfinishedSessionWork(){
    return !!this.closeReview||!!this.modeReview||this.navigationPending||this.tabs.some(d=>d.dirty||!!d.conflict||d.saving||d.composing||!!d.uploading||
      d.renaming||d.recycling||d.acquiring||d.tocInProgress||(this.persistenceMode==='direct'?d.hasUnpersistedWork||d.saveOutcomeUnknown:d.seq>0&&d.draftSeq!==d.seq)||this.closingBusy(d))
  }
  async reconnectAuthorizedPage(){
    if(this.reconnectingSession||!this.sessionBoundary)return
    const keep=()=>this.notify('本页还有未保存或未完成的编辑。已保留当前文字，请先复制需要的内容；不要刷新或关闭本页。',true)
    if(this.hasUnfinishedSessionWork()){keep();return}
    this.reconnectingSession=true;this.update()
    try{
      // A 401 from the passive probe means this clean page must bootstrap
      // on reload. Keep the old page's CSRF unchanged until then.
      const next=await probeSession(AbortSignal.timeout(4000)).catch(error=>{
        if(error instanceof ApiError&&error.status===401)return undefined
        throw error
      })
      if(next&&(!next.instanceId||!next.csrf))throw Error('会话回执不完整')
      if(this.hasUnfinishedSessionWork()){keep();return}
      this.rememberSession()
      // Clean page only; fresh init will obtain a new per-instance CSRF,
      // catalog and lease. No previously submitted write is replayed.
      location.reload()
    }catch(error){
      this.notify(message(error),true)
    }finally{this.reconnectingSession=false;this.update()}
  }

  scheduleCatalog() {
    if (this.catalogTimer||this.sessionBoundary) return
    this.catalogTimer = window.setTimeout(() => {
      this.catalogTimer = undefined
      if(this.sessionBoundary)return
      const receipt=this.notice?.receipt
      void this.refresh().catch(e => this.catalogReadError(e,receipt))
    }, 250)
  }
  resync() {
    if(this.sessionBoundary)return
    this.scheduleCatalog()
    for (const doc of this.tabs) {
      doc.syncLease(true)
      void doc.check()
    }
  }
  async refresh() {
    const serial = ++this.refreshSeq
    const receipt=this.notice?.receipt
    const catalog = await api<Catalog & {instanceId:string;eventSeq:number}>('/catalog').catch(e=>{
      if(serial<this.appliedRefreshSeq)return undefined
      throw e
    })
    if (!catalog || serial !== this.refreshSeq) return
    this.appliedRefreshSeq=serial
    if(receipt && this.notice?.receipt===receipt && this.notice.catalogRetry){
      clearTimeout(this.toastTimer)
      this.notice=undefined
    }
    if(this.instance===catalog.instanceId && this.seq>catalog.eventSeq)this.scheduleCatalog()
    this.seq=catalog.eventSeq
    this.instance=catalog.instanceId
    clearTimeout(this.pendingEntryTimer);this.pendingEntryTimer=undefined
    this.pendingEntries.clear();this.pendingEntryEvents.clear()
    const previous = new Set(this.catalog.docs.map(item => item.docId))
    this.catalog = catalog
    const byId = new Map(catalog.docs.map(item => [item.docId, item]))
    for (const tab of this.tabs) {
      const file = byId.get(tab.id)
      if (!file) {if(!tab.renaming)tab.missing = true}
      else {
        const changed = tab.missing || file.path!==tab.file.path || file.rootId!==tab.file.rootId || file.mtimeNs !== tab.file.mtimeNs || file.access !== tab.file.access || file.userReadOnly!==tab.file.userReadOnly || file.userReadOnlyRevision!==tab.file.userReadOnlyRevision
        tab.file = file
        if (changed) void tab.check()
      }
    }
    this.syncDirectoryHistory();this.syncActiveTitle()
    this.update()
    const savedDirectory=!this.opened&&historyAddress(history.state?.localmdDirectoryPage)
    if(savedDirectory){this.opened=true;await this.openFolder(savedDirectory,true);return}
    const linked = this.opened ? null : incomingDocument()
    const preference=this.opened?'':startup()
    if(linked===null && preference.startsWith('doc:')){
      const file=byId.get(preference.slice(4))
      this.opened=true
      if(file)await this.open(file)
      else this.notify('指定的启动文档不可用，请到「设置 → 工作区 → 启动时」重新选择。',true)
      return
    }
    if(preference==='resume'&&this.persistenceMode==='direct'&&linked===null){
      const saved=directResume()
      if(saved){
        const file=byId.get(saved.id)
        if(file){
          this.opened=true
          if(file.generatedIndex)await this.open(file)
          else await this.supersedeDirect({kind:'document',file,mode:saved.mode})
          return
        }
      }
    }
    if(preference==='resume'&&this.persistenceMode==='draft'){
      const state=resume()
      for(const saved of state.tabs){
        const file=byId.get(saved.id)
        if(!file || file.generatedIndex || this.tabs.some(t=>t.id===saved.id))continue
        const doc=new BufferDoc(file,{text:'',access:'read',baseRev:'',drafts:[]})
        doc.lazy=true
        doc.mode=saved.mode
        this.tabs.push(doc)
      }
      if(linked===null && this.tabs.length){
        this.opened=true
        await this.open(this.tabs.find(t=>t.id===state.active)?.file??this.tabs[0].file)
        return
      }
    }
    if (linked===null && preference==='blank')this.opened=true
    if (linked !== null) {
      this.opened = true
      if (!this.documentLinks || !linked) showDocumentInAddress()
      // Resolve exclusively in the current authorized catalog; never accept a file path.
      const target = byId.get(linked)
      if (target){
        const saved=this.persistenceMode==='direct'?directResume():null
        if(saved?.id===target.docId&&!target.generatedIndex)await this.supersedeDirect({kind:'document',file:target,mode:saved.mode})
        else await this.open(target)
      }else this.notify('此链接对应的文档已移除、已排除或不可访问。请从目录中选择文档。', true)
    } else if (!this.opened && catalog.docs.length) {
      this.opened = true
      for (const file of [...catalog.docs.filter(d=>!d.generatedIndex),...catalog.docs.filter(d=>d.generatedIndex)]) {
        if (this.active || this.directory || this.opening || await this.open(file, true)) break
      }
      if (!this.active && !this.directory && !this.opening) this.notify('没有可打开的文档，请检查文件编码和访问权限。', true)
    } else if (!this.loading) {
      const fresh = catalog.docs.filter(file => !previous.has(file.docId))
      if (fresh.length && !this.notice?.receipt && !receipt) this.notify(fresh.length === 1 ? '刚发现 ' + nameOf(fresh[0]) : '刚发现 ' + fresh.length + ' 份文档', false, fresh[0])
    }
  }
  back:string[]=[]
  forward:string[]=[]
  private navigating=false
  async travel(direction:number) {
    if(this.modeReview)return
    if(this.persistenceMode==='direct'){
      const from=direction<0?this.back:this.forward,target=from.at(-1)
      if(!target)return
      const travel={direction,target,previous:this.currentLocation()}
      if(target.startsWith('dir:')){
        await this.supersedeDirect({kind:'folder',address:JSON.parse(target.slice(4)) as FolderAddress,travel})
      }else{
        const file=this.catalog.docs.find(d=>d.docId===target)
        if(!file){this.notify('该文档已不可用');return}
        const next=file.generatedIndex?this.folderTargetFor(file,{travel}):{kind:'document' as const,file,travel}
        if(next)await this.supersedeDirect(next)
      }
      return
    }
    const [from,to]=direction<0?[this.back,this.forward]:[this.forward,this.back]
    const target=from.pop(), previous=this.currentLocation()
    if(target?.startsWith('dir:')){
      const saved=JSON.parse(target.slice(4)) as FolderAddress
      this.navigating=true
      try{if(await this.openFolder(saved)){if(previous)to.push(previous)}else from.push(target)}finally{this.navigating=false;this.update()}
      return
    }
    const file=this.catalog.docs.find(d=>d.docId===target)
    if(!file)return this.notify('该文档已不可用')
    this.navigating=true
    try {
      if(await this.open(file)){if(previous)to.push(previous)}
      else from.push(file.docId)
    }finally{this.navigating=false;this.update()}
  }
  async makeToc() {
    const d=this.active
    if(!d?.editable||d.composing||d.uploading||this.navigationPending||this.modeReview)return
    const command=d.beginTocCommand()
    if(!command)return this.notify('文档正在处理其他操作，请稍后更新目录。',true)
    let accepted=false
    try{
      // The host settings dialog does not own the live editor selection.
      // Checkpoint pending input before calculating a replacement TOC.
      if(document.querySelector('iframe.lmd-editor,textarea.lmd-source'))await checkpointEditor(d.id)
      if(!command.current())return this.notify('活动文档或编辑权限已变化，未更新目录。',true)
      const next=generateContents(d.text)
      if(next===d.text){accepted=true;return this.notify('目录已是最新')}
      d.mode='sv'
      d.edit(next,true,'toc')
      accepted=d.text===next
      if(accepted)this.notify('目录已更新，请在分屏中核对后保存。')
    }catch(error){this.notify(message(error),true)}
    finally{command.finish(accepted)}
  }
  async jump(file:Entry,line:number,match:string,mode:Mode='wysiwyg',column?:number):Promise<boolean>{
    if(this.persistenceMode==='direct'){
      const search={line,match,mode,column}
      if(this.active?.id===file.docId&&!this.navigationPending){
        const doc=this.active,position=this.searchPosition(doc.text,search)
        if(!position||doc.currentDisk.truncated||doc.composing||doc.uploading||this.modeReview){
          this.notify('内容已变化或正在编辑，请重新搜索。',true);return false
        }
        if(doc.mode!==mode)doc.mode=mode
        doc.jump=position;this.rememberSession();this.update();return true
      }
      return this.supersedeDirect({kind:'document',file,search})
    }
    // An explicit target need not wait for the independent edit-lease handshake.
    return this.open(file,false,()=>{
      const doc=this.active
      if(doc?.id!==file.docId)return
      if(doc.composing||doc.uploading)return this.notify('请先结束输入或上传，再打开搜索结果。',true)
      const lines=doc.text.split('\n'),row=lines[line-1]
      const at=column??row?.indexOf(match)??-1
      if(at<0||row?.slice(at,at+match.length)!==match)return this.notify('内容已发生变化，请重新搜索。',true)
      const offset=lines.slice(0,line-1).reduce((n,s)=>n+s.length+1,0)+at
      if(doc.currentDisk.truncated)return this.notify('文档现已超过编辑上限，请重新搜索。',true)
      if(doc.mode!==mode){void doc.flush();doc.mode=mode}
      doc.jump={offset,length:match.length,match,seq:Date.now()}
      this.rememberSession();this.update()
    })
  }
  async follow(href:string,sourceId?:string) {
    const doc=this.active
    if(!doc||sourceId!==undefined&&doc.id!==sourceId)return
    const [link,anchor]=href.split('#')
    const parts=doc.file.path.split('/').slice(0,-1)
    try {
      for(const part of decodeURIComponent(link).split('/')){
        if(part==='..'){if(!parts.length)throw Error();parts.pop()}
        else if(part!=='.')parts.push(part)
      }
    }catch{return this.notify('链接路径无效。',true)}
    const path=parts.join('/')
    const file=this.catalog.docs.find(f=>f.rootId===doc.file.rootId&&f.path===path)
    if(!file)return this.notify('链接对应的文档不在当前文库中。',true)
    if(await this.open(file)&&anchor&&this.active?.id===file.docId){
      this.active.jump={anchor:'#'+anchor,seq:Date.now()}
      this.update()
    }
  }
  rememberSession() {
    if(this.persistenceMode==='direct'){
      if(startup()==='resume')writeWorkspacePreference('directSessionDoc',this.active?{id:this.active.id,mode:this.active.mode}:null)
    }else remember(this.tabs,this.active?.id)
  }
  select(doc?:BufferDoc){
    if(this.persistenceMode==='direct'){if(doc)void this.open(doc.file);else void this.supersedeDirect({kind:'close'});return}
    if(this.modeReview)return
    this.selectCommitted(doc)
  }
  private selectCommitted(doc?: BufferDoc,flushOld=true) {
    if(doc?.lazy){void this.open(doc.file);return}
    if (this.active !== doc && this.active?.composing) {
      this.notify('请先完成正在输入的文字，再切换文档。')
      return
    }
    if(this.directory){
      if(!this.navigating&&!this.directoryNavigating)this.rememberLocation()
      this.directory=undefined
      const state={...history.state,localmdDirectoryPage:undefined,localmdDirectoryDoc:doc?.id??null}
      if(this.directoryNavigating)history.replaceState(state,'');else this.pushDirectoryHistory(state)
    }else if(typeof history!=='undefined'&&history.state?.localmdDirectoryStep!==undefined){
      history.replaceState({...history.state,localmdDirectoryDoc:doc?.id??null},'')
    }
    this.viewSeq++
    if(!this.navigating && this.active && doc && this.active!==doc){
      this.back=[...this.back.slice(-99),this.active.id]
      this.forward=[]
    }
    if (flushOld&&this.active !== doc) void this.active?.flush()
    this.modal = undefined
    this.active = doc
    this.rememberSession()
    this.syncDocumentAddress()
    this.syncActiveTitle()
    this.update()
  }
  private syncActiveTitle(){
    if(this.directory){document.title=this.currentFolder?.title??'目录暂不可用';return}
    const doc=this.active
    if(doc){
      const filename=nameOf(doc.file),suffix=filename.lastIndexOf('.')
      document.title=suffix>0?filename.slice(0,suffix):filename
    }else document.title='LocalMD'
  }
  // Local document input protection is separate from ordinary draft flush.
  // The iframe must send its final change before the ordered hold ACK.
  private async freezeDoc(doc:BufferDoc,active:boolean):Promise<FrozenDoc>{
    if(doc.composing||doc.uploading||doc.renaming||doc.recycling||doc.acquiring||doc.tocInProgress)
      throw Error('请先完成正在输入、上传或维护的文档操作。')
    if(!this.tabs.includes(doc)||this.sessionBoundary||this.leasesSuspended)
      throw Error('工作区或服务会话已变化，请重新核对。')
    const domain=doc.historySnapshot().domain,token=crypto.randomUUID()
    doc.pausePersistenceTimers()
    try{
      if(active&&typeof document!=='undefined'&&document.querySelector('iframe.lmd-editor,textarea.lmd-source'))
        await checkpointEditor(doc.id,undefined,{token,kind:'transition',domain,source:doc.text})
      if((active&&this.active!==doc)||!this.tabs.includes(doc)||doc.historySnapshot().domain!==domain||
          doc.composing||doc.uploading||doc.renaming||doc.recycling||doc.acquiring||doc.tocInProgress)
        throw Error('文档或编辑权限已变化，请重试。')
      doc.editorHold=token
      this.update()
      return {doc,token,domain}
    }catch(error){
      releaseEditorHold(doc.id,token)
      if(this.tabs.includes(doc))doc.resumePersistenceTimers()
      throw error
    }
  }
  private thawDoc(held:FrozenDoc){
    const {doc,token}=held
    if(doc.editorHold===token)doc.editorHold=undefined
    releaseEditorHold(doc.id,token)
    if(this.tabs.includes(doc))doc.resumePersistenceTimers()
  }
  private frozenCurrent(held?:FrozenDoc){
    return !held||this.active===held.doc&&this.tabs.includes(held.doc)&&held.doc.editorHold===held.token&&
      !held.doc.composing&&!held.doc.uploading&&!held.doc.recycling&&!held.doc.renaming&&held.doc.historySnapshot().domain===held.domain&&!this.sessionBoundary&&!this.leasesSuspended
  }
  private supersedeDirect(target:DirectTarget):Promise<boolean>{
    if(this.modeReview||this.closeReview||this.directFileMutation||this.sessionBoundary||this.leasesSuspended){this.notify('请先完成保存模式、关闭或会话核对操作。');return Promise.resolve(false)}
    // The browser has already changed the history entry during a popstate.
    // Do not let a separate UI click overwrite it before rollback/commit.
    if(this.directoryNavigating&&!target.stillWanted){this.notify('请先完成浏览器历史导航。');return Promise.resolve(false)}
    if(target.stillWanted&&!target.stillWanted())return Promise.resolve(false)
    // Only the latest target may display a document. Never cancel an
    // already submitted original write, whose result is not yet known.
    return new Promise(resolve=>{
      this.directWanted?.resolve(false)
      this.directWanted={target,resolve}
      if(!this.directRunning){this.directRunning=true;void this.runDirect()}
      this.update()
    })
  }
  private folderTargetFor(file:Entry,extra:{onSelected?:()=>void;stillWanted?:()=>boolean;silent?:boolean;travel?:TravelTarget}={}):DirectTarget|undefined{
    if(!file.generatedFolderId){if(!extra.silent)this.notify('索引的目录身份尚未确认。',true);return}
    return {kind:'folder',address:{root:file.rootId,path:parentFolder(file.path),folderId:file.generatedFolderId},replace:this.loading,expectedIndex:file.docId,
      onSelected:extra.onSelected,stillWanted:extra.stillWanted,travel:extra.travel}
  }
  private searchPosition(text:string,target:SearchTarget){
    const lines=text.split('\n'),row=lines[target.line-1],at=target.column??row?.indexOf(target.match)??-1
    if(at<0||row?.slice(at,at+target.match.length)!==target.match)return
    return {offset:lines.slice(0,target.line-1).reduce((n,s)=>n+s.length+1,0)+at,length:target.match.length,match:target.match,seq:Date.now()}
  }
  private markDirectTravel(target:DirectTarget){
    const t=target.travel
    if(t){
      const [from,to]=t.direction<0?[this.back,this.forward]:[this.forward,this.back]
      if(from.at(-1)===t.target){from.pop();if(t.previous)to.push(t.previous)}
    }
  }
  private async runDirect(){
    let held:FrozenDoc|undefined
    const old=this.active
    try{
      if(old){
        held=await this.freezeDoc(old,true)
        // A prior read-only or clean document need not fabricate a save;
        // settleForTransition also guards any in-flight or unknown receipt.
        if(!await old.settleForTransition()||!this.frozenCurrent(held))
          throw Error('保存结果或编辑权限尚未核对，已保留当前文档。')
        if((old.dirty||old.conflict)&&!await old.persistForTransition())
          throw Error(old.error||'当前文档尚未成功保存，已保留当前文档。')
        if(!this.frozenCurrent(held)||old.dirty||old.conflict||old.saving||old.saveOutcomeUnknown)
          throw Error('未能确认当前文档的最新保存结果。')
      }
      while(this.directWanted){
        const pending=this.directWanted,target=pending.target
        const stillWanted=()=>this.directWanted===pending&&(!target.stillWanted||target.stillWanted())&&
          this.persistenceMode==='direct'&&this.frozenCurrent(held)
        if(!stillWanted()){if(this.directWanted===pending){this.directWanted=undefined;pending.resolve(false)}continue}
        try{
          let file:Entry|undefined,disk:Awaited<ReturnType<typeof readSnapshot>>|undefined,folder:FolderInfo|undefined,position:ReturnType<Workspace['searchPosition']>=undefined
          let effective=target
          if(target.kind==='document'){
            file=this.catalog.docs.find(d=>d.docId===target.file.docId)
            if(!file||this.recyclingIds.has(file.docId))throw Error('目标文档已不可用。')
            if(file.generatedIndex){
              const next=this.folderTargetFor(file,target)
              if(!next)throw Error('目标索引目录已不可用。')
              effective=next
            }else if(old?.id===file.docId){
              // User chose the original document again while a different
              // target was pending. Retain the original iframe.
              if(target.search){
                position=this.searchPosition(old.text,target.search)
                if(!position||old.currentDisk.truncated)throw Error('内容已发生变化或超过编辑上限，请重新搜索。')
                old.mode=target.search.mode;old.jump=position
              }
              this.markDirectTravel(target);this.rememberSession();this.update()
              this.directWanted=undefined;pending.resolve(true);target.onSelected?.();break
            }else{
              disk=await readSnapshot(docPath(file.docId))
              if(!stillWanted()){if(this.directWanted===pending){this.directWanted=undefined;pending.resolve(false)}continue}
              file=this.catalog.docs.find(d=>d.docId===file!.docId)
              if(!file||this.recyclingIds.has(file.docId))throw Error('目标文档已不可用。')
              if(file.generatedIndex){
                const next=this.folderTargetFor(file,target)
                if(!next)throw Error('目标索引目录已不可用。')
                effective=next
              }else if(target.search){
                position=this.searchPosition(disk.text,target.search)
                if(!position||disk.truncated)throw Error('内容已发生变化或超过编辑上限，请重新搜索。')
              }
            }
          }
          if(effective.kind==='folder'){
            folder=folderAt(this.catalog,effective.address)
            if(!folder&&effective.address.folderId){
              for(const wait of [0,160,400,800]){
                if(wait)await new Promise(resolve=>setTimeout(resolve,wait))
                if(!stillWanted())break
                await this.refresh()
                if(!stillWanted())break
                folder=folderAt(this.catalog,effective.address)
                if(folder)break
              }
            }
            if(!folder?.online||effective.expectedIndex&&folder.index?.docId!==effective.expectedIndex)
              throw Error('无法确认原目录或索引的身份，请从侧栏重新选择。')
          }
          if(!stillWanted()){if(this.directWanted===pending){this.directWanted=undefined;pending.resolve(false)}continue}
          if(old&&(old.dirty||old.conflict||old.saveOutcomeUnknown||old.saving))
            throw Error('文档内容在切换期间发生变化，已保留当前文档。')
          // Only here commit the new location, with no intermediate empty
          // render, no hidden old BufferDoc and no target lease before save.
          const previousNavigating=this.navigating
          if(effective.travel)this.navigating=true
          try{
            if(effective.kind==='folder'&&folder&&this.directory&&sameFolder(this.directory,folder)){
              this.directory=readOnlyFolderAddress(folder);this.syncDirectoryHistory();this.syncActiveTitle();this.update()
            }else{
              if(effective.kind==='folder'&&!effective.replace&&!this.navigating&&!this.directoryNavigating)this.rememberLocation()
              if(effective.kind==='folder'&&!effective.replace&&!this.directoryNavigating){
                history.replaceState({...history.state,localmdDirectoryDoc:old?.id??null},'')
                this.pushDirectoryHistory({...history.state,localmdDirectoryPage:undefined,localmdDirectoryDoc:null})
              }
              const next=effective.kind==='document'&&file&&disk?new BufferDoc(file,disk,this.allowMarkdownConversion,'direct'):undefined
              if(next&&effective.kind==='document'){
                if(effective.mode)next.mode=effective.mode
                if(effective.search&&position){next.mode=effective.search.mode;next.jump=position}
              }
              if(old){this.releaseClosed(old);if(effective.kind==='close')this.rememberClosed(old)}
              this.tabs=next?[next]:[]
              if(effective.kind==='folder'&&folder){
                this.active=undefined;this.directory=readOnlyFolderAddress(folder);this.opened=true;this.viewSeq++;this.modal=undefined
                if(folder.folderId)history.replaceState({...history.state,localmdDirectoryPage:this.directory,localmdDirectoryDoc:null},'')
                this.rememberSession();this.syncDocumentAddress();this.syncActiveTitle();this.update()
              }else this.selectCommitted(next,false)
              if(next&&disk?.access==='edit')void this.acquireOpened(next)
            }
            this.markDirectTravel(effective)
          }finally{this.navigating=previousNavigating}
          this.directWanted=undefined;pending.resolve(true)
          if(effective.kind!=='close')effective.onSelected?.()
          break
        }catch(error){
          // A superseded read has no visible failure or callback.
          if(this.directWanted!==pending)continue
          this.directWanted=undefined
          if(target.kind!=='document'||!target.silent)this.notify(message(error),true)
          pending.resolve(false);break
        }
      }
    }catch(error){
      const pending=this.directWanted
      if(pending){this.directWanted=undefined;pending.resolve(false)}
      this.notify(message(error),true)
    }finally{
      if(held)this.thawDoc(held)
      this.directRunning=false
      this.update()
      if(this.directWanted){this.directRunning=true;void this.runDirect()}
    }
  }
  private async acquireOpened(doc:BufferDoc){
    const closed=await this.retryOwnClosingLease(doc.id)
    if(!this.tabs.includes(doc))return
    if(closed!=='released')doc.waitForClosedLease(closed)
    else if(this.leasesSuspended)doc.resumeLease()
    else await doc.acquire()
  }

  async requestMode(target:PersistenceMode):Promise<boolean>{
    if(!isPersistenceMode(target)||target===this.persistenceMode||this.modeReview||this.navigationPending||this.closeReview)return false
    const review:ModeReview={target,docs:[],busy:true,error:'',results:{}}
    this.modeReview=review
    this.openingSeq++;this.opening=undefined
    this.update()
    try{
      // Keep every live buffer and timer frozen until review is confirmed
      // or cancelled; lazy session metadata has no editor or dirty text.
      this.modeFrozen=[];this.modeProofs.clear()
      for(const doc of this.tabs.filter(d=>!d.lazy)){
        const held=await this.freezeDoc(doc,doc===this.active)
        this.modeFrozen.push(held)
      }
      for(const {doc} of this.modeFrozen){
        if(!await doc.settleForTransition())throw Error(doc.label+'：保存结果尚未核对。')
      }
      review.docs=this.tabs.filter(d=>!d.lazy&&(d.dirty||d.conflict))
      review.busy=false;this.update()
      if(!review.docs.length)return await this.confirmModeReview({})
      return true
    }catch(error){
      this.modeReview=undefined
      this.thawMode()
      this.notify(message(error),true);return false
    }
  }
  private thawMode(){
    const held=this.modeFrozen;this.modeFrozen=[];this.modeProofs.clear()
    for(const doc of held)this.thawDoc(doc)
    this.update()
  }
  cancelModeReview(){
    if(!this.modeReview||this.modeReview.busy)return
    this.modeReview=undefined;this.thawMode()
  }
  private finishModeReview(){
    this.modeReview=undefined
    // A persistence policy change is not document navigation. Keep its settings
    // parent and let the review return there without reopening or resetting it.
    if(this.modal!=='settings')this.modal=undefined
    const saved=writeWorkspacePreference('persistenceMode',this.persistenceMode)
    this.rememberSession();this.syncDocumentAddress();this.syncActiveTitle();this.thawMode()
    if(!saved)this.notify('保存模式已在当前工作区生效，浏览器未保存该偏好。',true)
  }
  async confirmModeReview(choices:Record<string,ModeChoice>):Promise<boolean>{
    const review=this.modeReview
    if(!review||review.busy)return false
    review.busy=true;review.error='';this.update()
    const current=()=>this.modeReview===review&&!this.sessionBoundary&&!this.leasesSuspended&&
      this.modeFrozen.every(({doc,token})=>this.tabs.includes(doc)&&doc.editorHold===token&&!doc.composing&&!doc.uploading&&!doc.saving&&!doc.recycling&&!doc.renaming)
    try{
      for(const doc of review.docs){
        const choice=choices[doc.id]
        const prior=review.results[doc.id]
        if(prior?.status==='done'){
          const proof=this.modeProofs.get(doc)
          if(prior.choice!==choice||!proof||doc.seq!==proof.seq||doc.text!==proof.text||doc.historySnapshot().domain!==proof.domain)
            throw Error(doc.label+'：已完成项或文档状态发生变化，请取消后重新核对。')
          continue
        }
        if(choice!=='retain'&&choice!=='save'&&!(choice==='discard'&&review.target==='direct'))
          throw Error('请确认每份未保存文档的处理方式。')
      }
      if(review.target==='draft'){
        // Direct has at most one buffer. A retained normal branch and the
        // workspace policy are committed in the same continuation: no
        // additional fallible operation may follow a successful policy fork.
        if(this.tabs.length>1||this.tabs[0]!==this.active||!current())throw Error('工作区状态已变化，请取消后重新核对。')
        const doc=this.active,choice=doc&&choices[doc.id]
        if(doc){
          try{
            if(choice==='save'&&(!await doc.saveLatest()||doc.dirty||doc.conflict||doc.saveOutcomeUnknown))
              throw Error(doc.error||'未能确认原文件已经保存。')
            if(!current())throw Error('文档状态已变化，请稍后重试。')
            if(!await doc.setPersistenceMode('draft',{retainDirty:choice==='retain'}))
              throw Error(doc.error||'未能开始新的草稿保存分支。')
          }catch(error){
            if(choice)review.results[doc.id]={choice,status:'failed',message:message(error)}
            throw error
          }
        }
        this.persistenceMode='draft'
        this.finishModeReview()
        return true
      }
      // Preflight the active original before deleting an explicitly
      // discarded branch. Re-read it by identity at the actual commit.
      if(this.active){
        const file=this.catalog.docs.find(d=>d.docId===this.active?.id&&!d.generatedIndex)
        if(!file)throw Error('当前文档已不可用，已保留原工作区。')
        await readSnapshot(docPath(file.docId))
        if(!current())throw Error('文档状态已变化，请取消后重新核对。')
      }
      // Save or retain before any explicitly destructive branch operation.
      // A later failure does not roll back an already acknowledged original.
      const ordered=[...review.docs].sort((a,b)=>Number(choices[a.id]==='discard')-Number(choices[b.id]==='discard'))
      for(const doc of ordered){
        const choice=choices[doc.id]
        const prior=review.results[doc.id]
        if(prior?.status==='done'&&prior.choice===choice)continue
        if(!current())throw Error('工作区状态已变化，请取消后重新核对。')
        let ok=false
        try{
          if(choice==='save')ok=await doc.saveLatest()&&!doc.dirty&&!doc.conflict&&!doc.saveOutcomeUnknown
          else if(choice==='retain')ok=await doc.flush()&&doc.checkpointCovered
          else if(choice==='discard')ok=await doc.discardCurrentBranchForMigration()
          if(!ok)throw Error(doc.error||doc.draftError||'未能确认所选处理结果。')
          review.results[doc.id]={choice,status:'done'}
          this.modeProofs.set(doc,{seq:doc.seq,text:doc.text,domain:doc.historySnapshot().domain})
        }catch(error){
          review.results[doc.id]={choice,status:'failed',message:message(error)}
          throw Error(doc.label+'：'+message(error))
        }
        this.update()
      }
      if(!current()||[...this.modeProofs].some(([doc,p])=>doc.seq!==p.seq||doc.text!==p.text||doc.historySnapshot().domain!==p.domain))
        throw Error('工作区状态已变化，请取消后重新核对。')
      if(review.target==='direct'){
        // A retained/discarded active draft must not silently be reinterpreted
        // as direct text. Load its original by identity while old tabs remain.
        const active=this.active
        let next:BufferDoc|undefined
        if(active){
          const file=this.catalog.docs.find(d=>d.docId===active.id&&!d.generatedIndex)
          if(!file)throw Error('当前文档已不可用，已保留原工作区。')
          const disk=await readSnapshot(docPath(file.docId))
          if(!current()||this.active!==active||!this.catalog.docs.some(d=>d.docId===file.docId&&!d.generatedIndex))
            throw Error('当前文档位置已变化，未切换保存模式。')
          next=new BufferDoc(this.catalog.docs.find(d=>d.docId===file.docId)!,disk,this.allowMarkdownConversion,'direct')
          next.mode=active.mode
        }
        // Finish pending cleanup for previously clean ordinary branches.
        for(const doc of this.tabs.filter(d=>!d.lazy&&!d.dirty&&!d.conflict&&d.seq>0&&d.draftSeq!==d.seq)){
          if(!await doc.flush()||doc.draftSeq!==doc.seq)throw Error(doc.label+'：草稿尚未核对。')
        }
        if(!current()||[...this.modeProofs].some(([doc,p])=>doc.seq!==p.seq||doc.text!==p.text||doc.historySnapshot().domain!==p.domain))
          throw Error('工作区状态已变化，未切换保存模式。')
        remember(this.tabs,this.active?.id)
        for(const doc of this.tabs)this.releaseClosed(doc)
        this.tabs=next?[next]:[]
        this.active=next
        this.editorMountGeneration++
        this.persistenceMode='direct'
        if(next?.currentDisk.access==='edit')void this.acquireOpened(next)
      }
      this.finishModeReview()
      return true
    }catch(error){review.error=message(error);return false}
    finally{review.busy=false;this.update()}
  }

  private canOpen(file: Entry) {
    if (this.recyclingIds.has(file.docId)) {
      this.notify('文档正在移到回收站，请稍后重试。')
      return false
    }
    if (this.active?.composing && this.active.id !== file.docId) {
      this.notify('请先完成正在输入的文字，再打开其他文档。')
      return false
    }
    if (this.active?.uploading && this.active.id !== file.docId) {
      this.notify('图片正在写入，请稍后切换文档。')
      return false
    }
    return true
  }
  async open(file: Entry, silent = false, onSelected?: () => void, stillWanted?: () => boolean):Promise<boolean> {
    // Menus/search results can carry an older catalogue object. Resolve the
    // current classification before choosing an editor.
    file=this.catalog.docs.find(d=>d.docId===file.docId)??file
    if(this.modeReview||this.editProtectionMutation)return false
    if(this.persistenceMode==='direct'){
      if((stillWanted&&!stillWanted())||!this.canOpen(file))return false
      if(this.active?.id===file.docId&&!this.navigationPending){
        this.modal=undefined;this.viewSeq++;this.update();onSelected?.();void this.active.check();return true
      }
      const target=file.generatedIndex?this.folderTargetFor(file,{onSelected,stillWanted,silent}):{kind:'document' as const,file,onSelected,stillWanted,silent}
      return target?this.supersedeDirect(target):false
    }
    if(file.generatedIndex){
      if(!file.generatedFolderId){if(!silent)this.notify('索引的目录身份尚未确认。',true);return false}
      const opened=await this.openFolder({root:file.rootId,path:parentFolder(file.path),folderId:file.generatedFolderId},this.loading,stillWanted,file.docId)
      if(opened)onSelected?.()
      return opened
    }
    if ((stillWanted&&!stillWanted())||!this.canOpen(file)) return false
    const serial = ++this.openingSeq
    this.opening = undefined
    const existing = this.tabs.find(doc => doc.id === file.docId)
    if (existing && !existing.lazy) { this.select(existing); onSelected?.(); void existing.check(); return true }
    this.opening = file.docId
    this.update()
    try {
      const disk = await readSnapshot(docPath(file.docId))
      if (serial !== this.openingSeq || (stillWanted && !stillWanted()) || !this.canOpen(file)) return false
      // The snapshot was read by identity; its entry may have been moved
      // while a cached link, history item or slow request was pending.
      const current=this.catalog.docs.find(entry=>entry.docId===file.docId)??file
      if(current.generatedIndex)return await this.open(current,silent,onSelected,stillWanted)
      const doc = new BufferDoc(current, disk, this.allowMarkdownConversion,'draft')
      if(existing) {
        const i=this.tabs.indexOf(existing)
        if(i<0)return false
        doc.mode=existing.mode
        this.tabs[i]=doc
      }else this.tabs.push(doc)
      this.sortPinned()
      this.select(doc)
      // Navigation finishes when the file is displayed, not when its independent edit lease settles.
      if (this.active === doc) onSelected?.()
      if (disk.access === 'edit') {
        const closed=await this.retryOwnClosingLease(doc.id)
        // A second Close while the old release is in flight must not acquire
        // an editor lease on an already removed buffer.
        if(!this.tabs.includes(doc))return true
        if(closed!=='released')doc.waitForClosedLease(closed)
        else if (this.leasesSuspended) doc.resumeLease()
        else await doc.acquire()
      }
      return true
    } catch (error) {
      if (!silent && serial===this.openingSeq && (!stillWanted || stillWanted())) this.notify(message(error), true)
      return false
    } finally {
      if (serial === this.openingSeq) this.opening = undefined
      this.update()
    }
  }
  isPinned(id:string){return this.library.value.tabs.includes(id)}
  sortPinned(){this.tabs.sort((a,b)=>Number(this.isPinned(b.id))-Number(this.isPinned(a.id)))}
  togglePin(id:string) {
    if(this.persistenceMode==='direct'||this.modeReview)return
    void this.library.toggle(id,'tabs')
    this.sortPinned()
    this.rememberSession()
    this.update()
  }
  moveTab(from: string, to: string, after: boolean) {
    if(this.persistenceMode==='direct'||this.modeReview)return
    const doc = this.tabs.find(d => d.id === from)
    if (!doc || from === to || this.closeReview) return
    const rest = this.tabs.filter(d => d !== doc)
    const index = rest.findIndex(d => d.id === to)
    if (index < 0) return
    rest.splice(index + Number(after), 0, doc)
    this.tabs = rest
    this.sortPinned()
    this.rememberSession()
    this.update()
  }
  closingBusy(doc: BufferDoc) { return doc.recycling || doc.renaming || doc.saving || !!doc.uploading || doc.acquiring || doc.composing }
  rememberClosed(doc: BufferDoc) {
    this.closedFiles=[doc.file,...this.closedFiles.filter(f=>f.docId!==doc.id)].slice(0,20)
  }
  async reopenLast() {
    const closed=this.closedFiles.find(f=>!this.tabs.some(d=>d.id===f.docId)&&this.catalog.docs.some(e=>e.docId===f.docId))
    const file=closed&&this.catalog.docs.find(entry=>entry.docId===closed.docId)
    if(file && await this.open(file))this.closedFiles=this.closedFiles.filter(f=>f.docId!==file.docId)
    this.update()
  }
  matchesFileSource(root:string,source:string,docId:string){
    return this.catalog.docs.some(file=>file.docId===docId&&file.rootId===root&&file.path===source)
  }
  private pruneClosingLeases(){
    clearTimeout(this.closingCleanup)
    this.closingCleanup=undefined
    const now=Date.now()
    let earliest=Infinity
    for(const [id,records] of this.closingReleases){
      const live=records.filter(r=>r.until>now)
      if(!live.length)this.closingReleases.delete(id)
      else {
        this.closingReleases.set(id,live)
        for(const r of live)earliest=Math.min(earliest,r.until)
      }
    }
    // A single in-memory cleanup timer performs no network work.
    if(Number.isFinite(earliest))this.closingCleanup=window.setTimeout(()=>this.pruneClosingLeases(),Math.max(1,earliest-now))
  }
  private retryClosingRecord(record:PendingClosingLease,attempts=2){
    if(record.pending)return record.pending
    const pending=releaseClosingTicket(record.ticket,attempts).then(state=>{
      record.pending=undefined
      if(state==='released'){
        const id=record.ticket.docId,next=(this.closingReleases.get(id)??[]).filter(r=>r!==record)
        if(next.length)this.closingReleases.set(id,next);else this.closingReleases.delete(id)
        this.pruneClosingLeases()
      }
      return state
    })
    record.pending=pending
    return pending
  }
  async retryOwnClosingLease(id:string):Promise<ClosingLeaseResult>{
    if(!this.closingReleases.has(id))return 'released'
    this.pruneClosingLeases()
    const records=this.closingReleases.get(id)??[]
    const results=await Promise.all(records.map(r=>this.retryClosingRecord(r)))
    return results.includes('auth')?'auth':results.includes('retry')?'retry':'released'
  }
  async awaitOwnClosingReleases(root:string,source:string,id?:string,folder=false) {
    const ids=id?[id]:this.catalog.docs.filter(file=>file.rootId===root &&
      (folder?file.path.startsWith(source+'/'):file.path===source)).map(file=>file.docId)
    const results=await Promise.all(ids.filter(docId=>this.closingReleases.has(docId)).map(docId=>this.retryOwnClosingLease(docId)))
    const failed=results.includes('auth')?'auth':results.includes('retry')?'retry':undefined
    if(failed)throw new Error(closingLeaseMessage(failed))
  }
  private releaseClosed(doc:BufferDoc) {
    const tickets=doc.takeClosingLeases()
    if(!tickets.length)return
    const until=Date.now()+this.session.lease.ttlSeconds*1000+3000
    const records=this.closingReleases.get(doc.id)??[]
    const added=tickets.map(ticket=>({ticket,until}))
    this.closingReleases.set(doc.id,[...records,...added])
    this.pruneClosingLeases()
    void Promise.all(added.map(r=>this.retryClosingRecord(r))).then(results=>{
      const failed=results.includes('auth')?'auth':results.includes('retry')?'retry':undefined
      if(failed)this.notify(closingLeaseMessage(failed),true)
    })
  }

  private async withDirectFileHold<T>(doc:BufferDoc,action:()=>Promise<T>):Promise<T>{
    if(this.persistenceMode!=='direct')return action()
    if(this.navigationPending||this.modeReview||this.active!==doc)throw Error('请先完成工作区切换。')
    this.directFileMutation=true;this.update()
    let held:FrozenDoc|undefined
    try{
      held=await this.freezeDoc(doc,true)
      if(!await doc.settleForTransition()||!this.frozenCurrent(held)||
          (doc.dirty||doc.conflict)&&!await doc.persistForTransition()||
          !this.frozenCurrent(held)||doc.dirty||doc.conflict||doc.saving||doc.saveOutcomeUnknown)
        throw Error(doc.error||'当前文档尚未成功保存，未执行文件操作。')
      return await action()
    }finally{
      if(held)this.thawDoc(held)
      this.directFileMutation=false;this.update()
    }
  }
  async setDocumentReadOnly(file:Entry,enabled:boolean){
    if(this.navigationPending||this.modeReview||this.closeReview||this.sessionBoundary||this.leasesSuspended||this.opening){
      this.notify('请先完成当前工作区操作。',true);return
    }
    const current=this.catalog.docs.find(d=>d.docId===file.docId)
    if(!current||current.generatedIndex||(!current.userReadOnly&&current.access!=='edit')||
      current.userReadOnlyRevision!==file.userReadOnlyRevision){
      this.notify('文档位置或编辑权限已变化，请重新选择。',true);return
    }
    const doc=this.tabs.find(d=>d.id===file.docId&&!d.lazy)
    this.editProtectionMutation=true;this.update()
    let held:FrozenDoc|undefined
    try{
      if(doc&&enabled){
        if(doc.conflict||doc.leaseUncertain||doc.missing||doc.editorHold)
          throw Error('请先核对文件内容和编辑权限。')
        held=await this.freezeDoc(doc,doc===this.active)
        if(!await doc.settleForTransition())throw Error('保存结果尚未核对。')
        {
          if(doc.persistenceMode==='direct'){
            if(doc.dirty&&!await doc.persistForTransition()||doc.dirty||doc.conflict||doc.saveOutcomeUnknown)
              throw Error('原文件尚未可靠保存，编辑保护未更改。')
          }else if((doc.dirty||doc.seq>0&&doc.draftSeq!==doc.seq)&&(!await doc.flush()||doc.draftSeq!==doc.seq))
            throw Error('草稿尚未可靠保存，编辑保护未更改。')
          if(doc.dirty&&!doc.protectionOwner)throw Error('编辑权限已变化，原草稿仍保留。')
        }
        if(!this.tabs.includes(doc)||doc.editorHold!==held.token||doc.historySnapshot().domain!==held.domain||doc.conflict||doc.composing||doc.uploading||this.sessionBoundary||this.leasesSuspended)
          throw Error('文档状态已变化，请重新操作。')
      }
      const result=await api<{enabled:boolean;revision:number}>(docPath(current.docId)+'/edit-protection','PUT',{
        enabled,revision:current.userReadOnlyRevision??0,...(doc?.protectionOwner?{owner:doc.protectionOwner}:{})})
      const apply=(entry:Entry)=>entry.docId===current.docId&&(entry.userReadOnlyRevision??0)<=result.revision?{...entry,userReadOnly:result.enabled,userReadOnlyRevision:result.revision}:entry
      this.catalog={...this.catalog,docs:this.catalog.docs.map(apply)}
      this.refreshSeq++ // ignore an older in-flight full catalogue
      this.pendingEntries.delete(current.docId);this.pendingEntryEvents.delete(current.docId)
      if(doc&&this.tabs.includes(doc)){
        doc.file=apply(doc.file)
        if(doc.file.userReadOnly)doc.release()
        await doc.check(true)
      }
      this.notify(enabled?'已设为只读 · '+nameOf(current):'已取消编辑保护 · '+nameOf(current)+(doc?.currentDisk.access==='read'||current.access==='read'?'（文件本身仍只读）':''))
    }catch(error){this.notify(message(error),true)}
    finally{
      if(held)this.thawDoc(held)
      this.editProtectionMutation=false;this.scheduleCatalog();this.update()
    }
  }
  async renameDocument(root:string,source:string,target:string,id:string|undefined,
                       perform:(proof?:ActiveRenameProof)=>Promise<{file?:Entry}>){
    if(this.navigationPending||this.modeReview)throw Error('请先完成工作区切换。')
    await this.awaitOwnClosingReleases(root,source,id)
    if(id&&!this.matchesFileSource(root,source,id))throw new Error('文档位置已变化，请重新选择文档。')
    const opened=id?this.tabs.find(d=>d.id===id&&!d.lazy):undefined
    if(!opened)return perform()
    return this.withDirectFileHold(opened,async()=>{
    if(!opened.lease){
      if(opened.dirty||opened.conflict||opened.acquiring||opened.leaseUncertain)
        throw new Error('当前标签的内容或编辑权尚未核对。请先恢复编辑权、可靠保存内容后重命名。')
      return perform()
    }
    if(source.split('/').slice(0,-1).join('/')!==target.split('/').slice(0,-1).join('/'))
      throw new Error('打开的文档仅支持在原目录内重命名；移动前请关闭编辑标签。')
    return opened.renameOpen(async proof=>{
      if(!this.matchesFileSource(root,source,id!))throw new Error('文档位置已变化，请重新选择文档。')
      const result=await perform(proof),entry=result.file
      if(!entry||entry.docId!==id||entry.rootId!==root||entry.path!==target)
        throw new Error('重命名结果尚未确认，请刷新目录核对。')
      // The verified response is authoritative for this ID. Do not replace the
      // live BufferDoc or select another tab; an older outstanding GET must
      // not restore the stale name before the next full catalog refresh.
      this.refreshSeq++
      this.pendingEntries.delete(id!);this.pendingEntryEvents.delete(id!)
      opened.file=entry
      this.catalog={...this.catalog,docs:this.catalog.docs.map(f=>f.docId===entry.docId?entry:f)}
      this.closedFiles=this.closedFiles.map(f=>f.docId===entry.docId?entry:f)
      this.syncActiveTitle()
      this.update()
      return result
    })
    })
  }
  async recycleDocument(root: string, source: string, expectedDocId?:string) {
    if(this.navigationPending||this.modeReview)throw Error('请先完成工作区切换。')
    // Never flush or recycle another document that reused a stale form\x27s path.
    if(expectedDocId&&!this.matchesFileSource(root,source,expectedDocId))
      throw new Error('文档位置已变化或原位置已被其他文件占用。请关闭当前窗口，重新选择文档。')
    await this.awaitOwnClosingReleases(root,source,expectedDocId)
    if(expectedDocId&&!this.matchesFileSource(root,source,expectedDocId))
      throw new Error('文档位置已变化，请重新选择文档。')
    const tab = this.tabs.find(d => d.file.rootId === root && d.file.path === source && (!expectedDocId||d.id===expectedDocId))
    const file = tab?.file ?? this.catalog.docs.find(f => f.rootId === root && f.path === source)
    if (!file || this.opening === file.docId || this.recyclingIds.has(file.docId) || this.closeReview)
      throw new Error('文档状态正在变化，请稍后重试。')
    const move = async () => {
      try { await api('/library/files', 'POST', {action:'trash', root, source, expectedDocId:expectedDocId??file.docId}) }
      catch (e) {
        if (e instanceof ApiError && e.code === 'BUSY')
          throw new Error('文档仍被占用。请在持有编辑权的页面操作，或稍后重试。')
        throw e
      }
    }
    // A restored workspace may have an unopened placeholder with no buffer or
    // lease. Let the server enforce ownership just like a closed document.
    this.recyclingIds.add(file.docId)
    try {
      if(tab&&!tab.lazy)await this.withDirectFileHold(tab,async()=>{
        await tab.saveAndRecycle(move)
        this.closedFiles=this.closedFiles.filter(f=>f.docId!==file.docId)
        if(this.tabs.includes(tab))await this.finishClose([tab],false)
      })
      else{
        await move()
        this.closedFiles=this.closedFiles.filter(f=>f.docId!==file.docId)
        if(tab&&this.tabs.includes(tab))await this.finishClose([tab],false)
      }
    } finally { this.recyclingIds.delete(file.docId) }
  }
  close(doc: BufferDoc) {
    this.requestClose([doc], 'single')
  }
  requestClose(docs: BufferDoc[], scope: 'single' | 'all' | 'group' = 'group') {
    if (this.closeReview || this.modeReview || this.editProtectionMutation || !docs.length) return
    if(this.persistenceMode==='direct'){
      if(this.active&&docs.includes(this.active))void this.supersedeDirect({kind:'close'})
      return
    }
    const targets = [...new Set(docs)].filter(d => this.tabs.includes(d))
    if (!targets.length) return
    if (targets.some(d => this.closingBusy(d))) {
      this.notify('请等待文档完成当前操作。')
      return
    }
    if (scope === 'all') {
      // A late snapshot must not reopen the workspace after Close All.
      this.openingSeq++
      this.opening = undefined
    }
    if (targets.some(d => d.dirty || d.conflict)) {
      this.closeReview = { docs: targets, busy: false, error: '', single: scope === 'single' }
      this.update()
      return
    }
    void this.finishClose(targets)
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
      await this.finishClose(review.docs)
    } catch(e){review.error=message(e)}
    finally{review.busy=false;this.update()}
  }
  private async finishClose(docs: BufferDoc[], remember = true) {
    // Undo can restore the disk text before the queued draft DELETE runs.
    // Release cancels timers, so complete this branch's cleanup first.
    const review = this.closeReview
    const pending = this.persistenceMode==='direct'?[]:docs.filter(d => !d.dirty && d.seq > 0 && d.draftSeq !== d.seq)
    if (pending.length) {
      const versions = docs.map(d => d.seq)
      const results = await Promise.all(pending.map(d => d.flush()))
      const changed = docs.some((d, i) => !this.tabs.includes(d) || d.seq !== versions[i] || this.closingBusy(d))
      if (changed || this.closeReview !== review || results.includes(false) || pending.some(d => d.dirty || d.draftSeq !== d.seq)) {
        const error = '文档状态已变化或草稿清理失败，本次未关闭标签。'
        if (review) review.error = error
        else this.notify(error, true)
        return
      }
    }
    this.closeReview = undefined
    const closed = new Set(docs)
    const at = this.active ? this.tabs.indexOf(this.active) : -1
    const replacement = this.tabs.slice(at + 1).find(d => !closed.has(d))
      ?? this.tabs.slice(0, Math.max(0, at)).reverse().find(d => !closed.has(d))
    for (const d of docs) {
      this.releaseClosed(d)
      if (remember) this.rememberClosed(d)
    }
    this.tabs = this.tabs.filter(d => !closed.has(d))
    this.rememberSession()
    if (this.active && closed.has(this.active)) {
      this.active = undefined
      this.selectCommitted(replacement,this.persistenceMode!=='direct')
      this.update()
    } else this.update()
  }
}

export const workspace = new Workspace()
