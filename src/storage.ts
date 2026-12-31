import { randomUUID } from 'node:crypto';
import { lstatSync, type BigIntStats } from 'node:fs';
import { access, constants, lstat, mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from './config.js';
import type { DiagnosticLog } from './logging.js';
import { Catalog, type Emit, type Entry, type Item } from './storage/catalog.js';
import { checkPath, decode, durableCreate, encode, fail, fileError, hash, identity, inside, norm, replaceExisting, stableRead, validName } from './storage/files.js';
import type { ActiveRenameProof, DraftWrite } from './contracts.js';
import { Journal, type Pending, type Result, type Submission } from './storage/journal.js';
import {validGeneratedMarkdown} from './storage/generated-index-markdown.js';

type Options = Submission & { text: string; unchangedOnly?: true };
type Outcome = Result | { pending: true; requestId: string; unchanged?: never };
type Check = () => void;
const noop = () => {};
const mimeExtensions = ['png', 'jpeg', 'jpg', 'gif', 'webp'];
const exists = async (file: string) => lstat(file).then(() => true, e => {
  if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  return false;
});

function auxiliary(item: Item, token: string) {
  if (!/^[a-f0-9-]{36}$/.test(token)) fail(500, 'BAD_JOURNAL', '恢复记录异常');
  const name = path.join(path.dirname(item.filename), '.localmd-' + token);
  return { tmp: name + '.tmp', bak: name + '.bak' };
}

type Observed = { revision: string; stamp: string; seen: number; verified: number };
type PublicBody = { text: string; truncated: boolean; revision: string }
type PublicStat = { etag: string; stamp: string; verified: number }
type PublicSnapshot = { etag: string; stamp: string; body?: PublicBody }

const observationTtlMs = 60_000, fullVerifyMs = 60_000;
const statStamp = (s: BigIntStats) => [s.dev, s.ino, s.size, s.ctimeNs, s.mtimeNs, s.mode, s.nlink].join(':');

export class Storage {
  private index: Catalog;
  private journal!: Journal;
  private maxBytes: number;
  private periodic?: NodeJS.Timeout;
  private pruneTimer?: NodeJS.Timeout;
  private recoveryTimer?: NodeJS.Timeout;
  private activeCommit?: string;
  private preparing = new Set<string>();
  private openDocs = new Map<string, Observed>();
  private publishedStamps = new Map<string, PublicStat>();
  private draftable = new Set<string>();
  private checking = new Set<string>();
  private recheck = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private closing = false;

  constructor(private config: Config, private emit: Emit = noop, private readonly log?: DiagnosticLog) {
    this.index = new Catalog(config, (type,data)=>{
      if(type==='catalog.upsert'&&this.journal)data={...data,...this.protectionMeta(String(data.docId))};
      if(type==='catalog.upsert'&&this.journal&&this.managedIndex(String(data.docId))){data={...data,...this.generatedMeta(String(data.docId))};this.directoryEpoch++;}
      emit(type,data);
      if(type==='catalog.folders')this.directoryEpoch++;
      if(type.startsWith('catalog.')||type==='root.status')this.directoryListener?.();
    }, id => { void this.checkOpen(id, true); });
    this.maxBytes = config.ui.maxFileMiB * 1048576;
  }

  private directoryEpoch=0;
  get directoryGeneration(){return this.index.publishedGeneration+':'+this.directoryEpoch}
  private directoryListener?:()=>void;
  watchGeneratedIndexes(cb:()=>void){this.directoryListener=cb}
  directoryContext(){return {index:this.index,journal:this.journal}}
  // A native same-volume move between configured roots deliberately does
  // not migrate document IDs/private state. Keep physically witnessed
  // generated files read-only and private without adopting a new location.
  private relocatedGeneratedDocument(id:string,observed?:BigIntStats){
    return !!this.journal.generatedIndexDocs.size&&this.index.hasPhysicalWitness(id,prior=>this.journal.generatedIndexDocs.has(prior),observed);
  }
  managedIndex(id:string,observed?:BigIntStats){
    if(this.journal.generatedIndexDocs.has(id)||this.relocatedGeneratedDocument(id,observed))return true;
    if(!this.journal.generatedIndexDocs.size||!this.journal.blocked.size)return false;
    return this.pendingGeneratedDocument(id);
  }
  private generatedIndexIssues=new Map<string,string>();
  private generatedMeta(id:string){
    const binding=this.journal.generatedIndexDocs.get(id);
    return {generatedIndex:true,access:'read' as const,generatedFolderId:binding?.active?binding.folderId:undefined,
      generatedIndexIssue:this.generatedIndexIssues.get(id)??(!binding&&this.relocatedGeneratedDocument(id)?'目录索引已移动，原绑定尚未确认。':null)};
  }
  reportGeneratedIssue(id:string,notice?:string){
    if(this.generatedIndexIssues.get(id)===notice)return;
    if(notice)this.generatedIndexIssues.set(id,notice);else this.generatedIndexIssues.delete(id);
    try{this.emit('catalog.upsert',{...this.index.get(id).meta,...this.generatedMeta(id)});}catch{}
  }
  private protectGeneratedIndex(id:string,observed?:BigIntStats){
    if(this.managedIndex(id,observed))fail(409,'GENERATED_INDEX','目录索引为只读，由应用维护。');
  }
  private protectionMeta(id:string) {
    const {enabled,revision}=this.journal.documentProtection(id);
    return revision?{userReadOnly:enabled,userReadOnlyRevision:revision}:{};
  }
  setDocumentProtection(id:string,enabled:boolean,revision:number){
    return this.libraryTask(async()=>{
      const item=this.index.get(id);
      await this.pathFor(id,enabled); // underlying filesystem permission, not the local editing preference
      this.protectGeneratedIndex(id);
      if(enabled){
        const {doc}=await this.readRecord(id);
        if(doc.warning||doc.truncated||item.meta.access!=='edit')fail(403,'READ_ONLY','该文件本身只读，无法设置编辑保护。');
      }
      const fresh=this.index.get(id);
      if(fresh!==item&&fresh.filename!==item.filename)fail(409,'SOURCE_CHANGED','文档位置已变化，请重试。');
      const next=this.journal.setDocumentProtection(id,enabled,revision);
      this.emit('catalog.upsert',{...fresh.meta,...this.protectionMeta(id)});
      return next;
    });
  }
  async tableWidths(id:string){await this.pathFor(id);return this.journal.tableWidths(id)}
  async setTableWidths(id:string,key:string,widths:number[]|null,recheck:()=>void){
    await this.editablePathFor(id);this.assertEditorProtection(id);recheck();
    this.journal.setTableWidths(id,key,widths);
  }
  private assertEditorProtection(id:string){
    if(this.journal.documentProtection(id).enabled)fail(403,'USER_READ_ONLY','文档已设为只读，可在文档操作中取消编辑保护。');
  }
  async editablePathFor(id:string){
    this.assertEditorProtection(id);
    return this.pathFor(id,true);
  }
  private storageWarning(event: 'storage.read-only' | 'storage.recovery-deferred' | 'storage.prune-failed', message: string) {
    if (this.log) this.log.record(event);
    else console.warn(message);
  }

  async start() {
    try {
      await mkdir(this.config.storage.stateDir, { recursive: true });
      this.journal = new Journal(this.config, true);
    } catch {
      this.journal = new Journal(this.config, false);
      this.storageWarning('storage.read-only', '状态库不可写，LocalMD 将以只读模式运行');
    }
    this.index.loadPathJournal(this.journal);
    this.index.syncIdentities(this.journal.aliases(),this.journal.recycled());
    await this.index.start();
    for (const p of this.journal.pending()) await this.recover(p);
    // One bounded pass for deferred historical objects; no disk scan or idle timer.
    this.queue = this.queue.then(() => this.journal.retryObjectCleanup())
      .catch(() => this.storageWarning('storage.prune-failed', '历史清理未完成，保留待处理记录'));
    this.recoveryTimer = setInterval(() => {
      if (!this.journal.blocked.size || this.closing) return;
      this.queue = this.queue.then(async () => {
        for (const p of this.journal.pending()) await this.recover(p);
      }).catch(() => this.storageWarning('storage.recovery-deferred', '未决保存暂时无法检查，已保留恢复记录'));
    }, this.config.scan.reconcileSeconds * 1000);
    this.periodic = setInterval(() => {
      for (const id of this.openDocs.keys()) void this.checkOpen(id);
    }, this.config.scan.openCheckSeconds * 1000);
  }

  async close() {
    this.closing = true;
    clearInterval(this.periodic);
    clearInterval(this.recoveryTimer);
    await this.queue;
    if (this.pruneTimer) { clearTimeout(this.pruneTimer); await this.prune(); }
    await this.index.close();
    this.journal?.close();
  }

  libraryTask<T>(action:(index:Catalog,journal:Journal)=>Promise<T>) {
    if(this.closing || !this.journal.writable) fail(503,'UNAVAILABLE','工作区不可写');
    const task=this.queue.then(()=>action(this.index,this.journal));
    this.queue=task.then(noop,noop);
    return task;
  }
  recycled(){return this.journal.recycled()}
  preferences() { return this.journal.preferences(); }
  savePreferences(revision:number,value:object) {
    const saved=this.journal.updatePreferences(revision,value);
    this.publishPreferences(saved.revision);
    return saved;
  }
  publishPreferences(revision:number) { this.emit('library.settings',{revision}); }
  draftSummary(){
    return this.journal.draftSummary().map(row=>({doc:String(row.doc),count:Number(row.count),draftCount:Number(row.draftCount),
      recoveryCount:Number(row.recoveryCount),modified:Number(row.modified),lastPath:this.index.witnessOf(String(row.doc))?.filename??''}));
  }
  private requireUnlocatedDraft(id:string) {
    if(this.index.visibleEntries().some(file=>file.docId===id))
      fail(409,'DOCUMENT_AVAILABLE','文档已重新定位，请直接在该文档中查看草稿。');
  }
  unlocatedDraftList(id:string) {
    this.requireUnlocatedDraft(id);
    return this.journal.orphanDraftList(id);
  }
  unlocatedDraftText(id:string,branch:string) {
    this.requireUnlocatedDraft(id);
    const draft=this.journal.orphanDraftText(id,branch);
    if(!draft)fail(404,'DRAFT_NOT_FOUND','草稿不存在或已变化。');
    return draft;
  }
  usage() { return this.journal.usage(); }
  async verifySearchSource(id:string,stamp:string) {
    const verified=await this.livePublishedStamp(this.index.get(id))===stamp;
    return verified&&!this.managedIndex(id);
  }
  async searchRecord(id:string,byteLimit=this.maxBytes) {
    const item=this.index.get(id);
    const maxBytes=Math.min(this.maxBytes,byteLimit);
    if(item.meta.size>maxBytes)return;
    const disk=await this.current(item,false,maxBytes);
    if(this.managedIndex(id,disk.stat))return;
    if(!disk.large) {
      const info=decode(disk.bytes,false);
      if(info.warning?.includes('二进制') || info.warning?.includes('解码'))return;
      return {text:info.text,stamp:this.publishedStamp(item,disk.stat)};
    }
  }
  catalog() {
    const data = this.index.list();
    const pending=this.pendingLegacyFolders(true);
    for (const doc of data.docs) {
      if(this.journal.generatedIndexDocs.has(doc.docId)||this.relocatedGeneratedDocument(doc.docId)||this.candidateInFolder(doc,pending))Object.assign(doc,this.generatedMeta(doc.docId));
      if (!this.journal.writable || this.isPending(doc.docId)) doc.access = 'read';
      Object.assign(doc,this.protectionMeta(doc.docId));
    }
    return data;
  }

  private generatedWitnessMismatch(id:string,stat:BigIntStats) {
    const prior=this.journal.generatedIndexDocs.has(id)?this.index.witnessOf(id):undefined;
    return !!prior&&!!prior.birthtimeNs&&BigInt(prior.birthtimeNs)>0n&&!prior.fileIdentity.endsWith('-0')&&
      (prior.fileIdentity!==identity(stat)||prior.birthtimeNs!==String(stat.birthtimeNs));
  }
  private rememberObservedPath(item:Item,stat:BigIntStats) {
    const id=item.meta.docId;
    if(!this.generatedWitnessMismatch(id,stat)&&(!this.managedIndex(id,stat)||this.journal.generatedIndexDocs.has(id)))
      this.index.rememberPath(item,stat);
  }
  private async checkObserved(item:Item,stat:BigIntStats) {
    // Do not reassign an ordinary path witness to a physically relocated
    // generated index. Its original binding remains independent of its new
    // directory, including while the catalog is still catching up.
    if(!this.relocatedGeneratedDocument(item.meta.docId,stat)&&!this.generatedWitnessMismatch(item.meta.docId,stat))
      await this.index.recheckWitness(item,stat);
    this.index.assertObservedFile(item,stat);
  }
  private async current(item: Item, committedReplacement = false, maxBytes=this.maxBytes) {
    const disk=await stableRead(item.root.path, item.filename, maxBytes, item.rootIdentity, this.index.checkResolvedDocument);
    this.index.requireIdentity(item);
    if(!committedReplacement)await this.checkObserved(item,disk.stat);
    return disk;
  }

  private isPending(id: string) {
    return this.activeCommit !== id && this.journal.blocked.has(id);
  }

  private remember(id: string, revision: string, stat: BigIntStats, seen = Date.now()) {
    const observed = { revision, stamp: statStamp(stat), verified: Date.now(), seen };
    this.openDocs.delete(id);
    this.openDocs.set(id, observed);
    if (this.openDocs.size > 32) this.openDocs.delete(this.openDocs.keys().next().value!);
    return observed;
  }

  private async checkOpen(id: string, watchEvent = false) {
    const previous = this.openDocs.get(id);
    if (this.closing || !previous) return;
    if (this.checking.has(id)) { if (watchEvent) this.recheck.add(id); return; }
    // A successful browser check refreshes interest; an abandoned tab must not
    // keep a directory on a permanent whole-file polling schedule.
    if (Date.now() - previous.seen >= observationTtlMs) { this.openDocs.delete(id); return; }
    this.checking.add(id);
    try {
      const item = this.index.get(id);
      if (item.meta.size > this.maxBytes || this.journal.blocked.has(id)) return;
      if (!watchEvent && Date.now() - previous.verified < fullVerifyMs &&
          statStamp(await checkPath(item.root.path, item.filename, item.rootIdentity, this.index.checkResolvedDocument)) === previous.stamp) return;
      const disk = await this.current(item);
      if (previous === this.openDocs.get(id) && !this.closing) {
        this.remember(id, disk.baseRev, disk.stat, previous.seen);
        if (disk.baseRev !== previous.revision) this.emit('doc.changed', { docId: id, revision: disk.baseRev });
      }
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404 && previous === this.openDocs.get(id)) this.openDocs.delete(id);
      // Removal and unavailable roots are reported by the catalog.
    } finally {
      this.checking.delete(id);
      if (this.recheck.delete(id)) void this.checkOpen(id, true);
    }
  }

  private assertWritable(item: Item) {
    if (!this.journal.writable) fail(507, 'STATE_READONLY', '状态库不可写，禁止修改原件');
    if (this.journal.blocked.has(item.meta.docId)) fail(423, 'PENDING', '存在未决保存，请检查恢复文件');
    if (item.meta.access !== 'edit') fail(403, 'READ_ONLY', '该文件只读');
  }

  async pathFor(id: string, write = false, parentRename = false) {
    if(write&&!parentRename)this.protectGeneratedIndex(id);
    const item = this.index.get(id);
    try {
      const s = await checkPath(item.root.path, item.filename, item.rootIdentity, this.index.checkResolvedDocument);
      if (write) {
        this.assertWritable(item);
        if (!(s.mode & 0o222n)) fail(403, 'READ_ONLY', '文件只读');
        await access(item.filename, constants.W_OK);
      }
      this.index.requireIdentity(item);
      await this.checkObserved(item,s);
      if(write&&!parentRename)this.protectGeneratedIndex(id,s);
      this.rememberObservedPath(item,s);
      return item.filename;
    } catch (error) { fileError(error); }
  }

  // Called inside the existing library transaction and document lease queue.
  // Verify the exact disk baseline and the durable recovery branch, not just a
  // frontend status flag. No original content is written by this operation.
  async verifyActiveRename(id:string,filename:string,proof:ActiveRenameProof) {
    const item=this.index.get(id);
    if(item.filename!==filename)fail(409,'SOURCE_CHANGED','文档位置已变化，请重新选择文档。');
    this.assertWritable(item);
    const disk=await this.current(item);
    this.protectGeneratedIndex(id,disk.stat);
    if(disk.baseRev!==proof.baseRev)fail(409,'CONFLICT','磁盘内容已变化，请先核对文档再重命名。');
    if(disk.large||decode(disk.bytes,disk.large).warning||!(disk.stat.mode & 0o222n))
      fail(403,'READ_ONLY','当前文档不可写，未重命名。');
    if(proof.dirty&&!this.journal.hasDraftCheckpoint(id,proof.branch,proof.editSeq,proof.baseRev))
      fail(409,'DRAFT_NOT_CONFIRMED','最新草稿未可靠保存，未重命名。请重试保存草稿。');
    return identity(disk.stat);
  }

  private async readRecord(id: string, generatedSync = false) {
    const item = this.index.get(id);
    try {
      const disk = await this.current(item);
      const managed=this.managedIndex(id,disk.stat),unconfirmed=this.generatedWitnessMismatch(id,disk.stat);
      if(generatedSync&&unconfirmed)fail(409,'DIRECTORY_CHANGED','目录索引的原始文件身份尚未确认。');
      this.rememberObservedPath(item,disk.stat);
      const info = decode(disk.bytes, disk.large);
      if (this.isPending(id)) info.warning = '存在未决保存，已保留原件、临时备份与恢复记录';
      if (!this.journal.writable) info.warning = '状态库不可写，已进入只读模式';
      const access: 'read' | 'edit' = info.warning || !(disk.stat.mode & 0o222n) ? 'read' : item.meta.access;
      const observed = this.remember(id, disk.baseRev, disk.stat);
      if(managed&&!generatedSync){
        const binding=this.journal.generatedIndexDocs.get(id);
        if(binding&&(!validGeneratedMarkdown(binding.token,info.text)||(hash(info.text)!==binding.digest&&hash(info.text)!==binding.preparedDigest)))info.warning='目录索引已由外部修改，原文不会自动覆盖。';
        if(unconfirmed)info.warning='目录索引的原始文件身份尚未确认，原文不会自动覆盖。';
        if(!binding&&this.relocatedGeneratedDocument(id,disk.stat))info.warning='目录索引已移动，原绑定尚未确认。';
      }
      if (access === 'edit'&&!managed) this.draftable.add(id);
      const doc = { ...info, ...this.protectionMeta(id), access:managed&&!generatedSync||this.journal.documentProtection(id).enabled&&!generatedSync?'read' as const:access, baseRev: disk.baseRev, ...(disk.large ? { truncated: true as const } : {}) };
      return { doc, observed, policy: this.policy(id, item,disk.stat) };
    } catch (error) { fileError(error); }
  }

  async readGeneratedIndex(id:string){
    if(!this.journal.generatedIndexDocs.has(id))fail(409,'GENERATED_INDEX','目录索引身份已变。');
    return (await this.readRecord(id,true)).doc;
  }
  async read(id: string) { return (await this.readRecord(id)).doc; }

  // Visitor validators cache only a bounded set of stamps, never saved content or owner state.
  // ACL, path identity and existence are checked against disk before serving a conditional hit.
  private async livePublishedStamp(item: Item, publicOnly=false) {
    const live = await checkPath(item.root.path, item.filename, item.rootIdentity, this.index.checkResolvedDocument);
    await access(item.filename, constants.R_OK);
    this.index.assertObservedFile(item,live);
    if(publicOnly)this.assertPublicDocument(item.meta,live);
    return this.publishedStamp(item, live);
  }
  private publishedStamp(item: Item, stat: BigIntStats) {
    return statStamp(stat)+'\0'+item.meta.path;
  }
  async readPublished(id: string, match?: (tag: string) => boolean): Promise<PublicSnapshot> {
    try {
      const item = this.index.get(id);
      this.assertPublicDocument(item.meta);
      const prev = this.publishedStamps.get(id);
      if (prev && match?.(prev.etag) && Date.now() - prev.verified < fullVerifyMs &&
          await this.livePublishedStamp(item,true) === prev.stamp) {
        return { etag: prev.etag, stamp: prev.stamp };
      }
      const disk = await this.current(item);
      this.assertPublicDocument(item.meta,disk.stat);
      // Retired directory notes may include links to private descendants. The
      // on-disk prefix also guards a copied note or an unavailable legacy DB.
      if (/^\uFEFF?<!-- localmd:(?:page-v1|directory-index-v1) /.test(disk.bytes.subarray(0,96).toString('utf8')))
        fail(404,'NOT_FOUND','文档不在共享范围');
      // The guest must not receive internal device/inode/timestamp fields from baseRev.
      const revision = hash(JSON.stringify([id, item.meta.path, disk.baseRev]));
      const etag = '"' + revision + '"', stamp = this.publishedStamp(item, disk.stat);
      this.publishedStamps.delete(id);
      this.publishedStamps.set(id, { etag, stamp, verified: Date.now() });
      if (this.publishedStamps.size > 64) this.publishedStamps.delete(this.publishedStamps.keys().next().value!);
      return match?.(etag) ? { etag, stamp } : {
        etag, stamp, body: { text: decode(disk.bytes, disk.large).text, truncated: disk.large, revision },
      };
    } catch (error) {
      this.publishedStamps.delete(id);
      fileError(error);
    }
  }
  async confirmPublished(id: string, stamp: string) {
    try { const item=this.index.get(id); this.assertPublicDocument(item.meta); return await this.livePublishedStamp(item,true) === stamp; }
    catch (error) { this.publishedStamps.delete(id); fileError(error); }
  }
  /** Resolve a tree selection without accepting any path from the browser. */
  async folderShareRef(selector: string): Promise<{ root: string; path: string }> {
    const rootId = /^r:([\p{L}\d_-]{1,64})$/u.exec(selector)?.[1];
    if (rootId) {
      try { await this.index.requireOnlineRoot(rootId); } catch (error) { fileError(error); }
      return { root: rootId, path: '.' };
    }
    // Sidebar builds directories from catalog document paths. The witness must
    // still exist under the same root and level; renames/deletion need a fresh menu.
    const hit = /^d:([0-9a-f]{32}):([1-9]\d{0,4})$/.exec(selector);
    if (!hit) fail(404, 'NOT_FOUND', '目录不在当前文件树中');
    const meta = this.index.get(hit[1]).meta, parts = meta.path.split('/'), depth = Number(hit[2]);
    if (depth >= parts.length) fail(404, 'NOT_FOUND', '目录不在当前文件树中');
    await this.pathFor(meta.docId);
    return { root: meta.rootId, path: parts.slice(0, depth).join('/') };
  }

  // A retired save interrupted during parent rename can have acquired a
  // provisional new catalog ID. Preserve the previous LAN quarantine without
  // exposing any folder-page identity or initiating recovery. Build only the
  // small set of pending names; inspect parent metadata only for those names.
  private pendingLegacyFolders(generated=false){
    const names=new Map<string,Set<string>>();
    for(const id of this.journal.blocked){
      const old=generated?this.journal.generatedIndexDocs.get(id):this.journal.legacyPrivateDirectoryDocs.get(id),w=old&&this.index.witnessOf(id);
      if(!old||!w)continue;
      const key=JSON.stringify([old.rootId,norm(path.basename(w.filename))]);
      const ids=names.get(key)??new Set<string>();
      ids.add(old.folderId);names.set(key,ids);
    }
    return names;
  }
  private candidateInFolder(meta:Entry,pending:Map<string,Set<string>>){
    if(!pending.size)return false;
    const folders=pending.get(JSON.stringify([meta.rootId,norm(path.basename(meta.path))]));
    if(!folders)return false;
    try{
      const item=this.index.get(meta.docId),dir=lstatSync(path.dirname(item.filename),{bigint:true});
      if(!dir.isDirectory()||dir.isSymbolicLink()||dir.ino===0n||dir.birthtimeNs<=0n)return true;
      return folders.has(hash(JSON.stringify([meta.rootId,identity(dir),String(dir.birthtimeNs)])).slice(0,32));
    }catch{return true;}
  }
  private pendingGeneratedDocument(id:string){
    const pending=this.pendingLegacyFolders(true);
    if(!pending.size)return false;
    // Orphan draft access must not be lost merely because no ordinary live file remains.
    try{return this.candidateInFolder(this.index.get(id).meta,pending)}catch{return false;}
  }
  private privateLegacyDocument(meta:Entry,legacy=this.pendingLegacyFolders(),generated=this.pendingLegacyFolders(true),observed?:BigIntStats){
    return this.journal.legacyPrivateDirectoryDocs.has(meta.docId)||this.journal.generatedIndexDocs.has(meta.docId)||
      this.relocatedGeneratedDocument(meta.docId,observed)||
      (!!this.journal.legacyPrivateDirectoryDocs.size&&this.index.hasPhysicalWitness(meta.docId,prior=>this.journal.legacyPrivateDirectoryDocs.has(prior),observed))||
      this.candidateInFolder(meta,legacy)||this.candidateInFolder(meta,generated);
  }
  private assertPublicDocument(meta:Entry,observed?:BigIntStats) {
    if (this.privateLegacyDocument(meta,undefined,undefined,observed)) fail(404,'NOT_FOUND','文档不在共享范围');
  }
  publishedMeta(id: string) { const meta=this.index.get(id).meta; this.assertPublicDocument(meta); return { ...meta }; }
  get publishedGeneration() { return this.index.publishedGeneration; }
  publishedEntries() {
    const pending=this.pendingLegacyFolders(), generated=this.pendingLegacyFolders(true);
    return this.index.visibleEntries().filter(e=>!this.privateLegacyDocument(e,pending,generated));
  }
  ownerEntries() {
    const pending=this.pendingLegacyFolders(true);
    // Generated link lists are navigation, not an additional body of text.
    // Keep all ordinary and retired user-authored notes searchable.
    return this.index.visibleEntries().filter(e=>!this.journal.generatedIndexDocs.has(e.docId)&&!this.relocatedGeneratedDocument(e.docId)&&!this.candidateInFolder(e,pending));
  }

  private policy(id: string, item: Item, observed?:BigIntStats) {
    return [item.meta.access, this.journal.writable, this.isPending(id),this.managedIndex(id,observed),this.journal.documentProtection(id).revision].join(':');
  }

  async snapshot(id: string, instance: string, validator?: string) {
    const tag = (row: Observed, policy: string) => '"' + hash(JSON.stringify(
      [instance, id, row.revision, row.stamp, policy, this.journal.changeStamp(id)])) + '"';
    const previous = this.openDocs.get(id);
    if (validator && previous && Date.now() - previous.verified < fullVerifyMs) {
      const item = this.index.get(id);
      try {
        const s = await checkPath(item.root.path, item.filename, item.rootIdentity, this.index.checkResolvedDocument);
        await access(item.filename, constants.R_OK);
        this.index.requireIdentity(item);
        if (this.openDocs.get(id) === previous && previous.stamp === statStamp(s) &&
            validator === tag(previous, this.policy(id, item,s))) {
          previous.seen = Date.now();
          return { etag: validator };
        }
      } catch (error) { fileError(error); }
    }
    const { doc, observed, policy } = await this.readRecord(id);
    return { etag: tag(observed, policy), body: { ...doc, drafts: this.drafts(id) } };
  }

  async readImage(id: string, source: string) {
    const item = this.index.get(id);
    await this.pathFor(id);
    const library = this.config.storage.imageDir;
    const max = this.config.storage.maxImageMiB * 1048576;
    let filename: string;
    const asset = /^localmd-asset:([0-9a-f]{64})$/.exec(source)?.[1];
    try {
      if (asset) {
        const base = path.join(library, asset.slice(0, 2), asset);
        let found: string | undefined;
        for (const extension of mimeExtensions) {
          if (await exists(base + '.' + extension)) { found = base + '.' + extension; break; }
        }
        if (!found) fail(404, 'NO_IMAGE', '未找到图片');
        filename = found;
      } else {
        let decoded: string;
        try { decoded = decodeURIComponent(source.split(/[?#]/)[0]); }
        catch { fail(400, 'BAD_IMAGE', '无效图片路径'); }
        if (path.isAbsolute(decoded) || decoded.split(/[\\/]/).some(p => p !== '.' && p !== '..' && !validName(p))) {
          fail(403, 'IMAGE_PATH', '不能访问此图片路径');
        }
        filename = path.resolve(path.dirname(item.filename), decoded);
      }
      if (!mimeExtensions.includes(path.extname(filename).slice(1).toLowerCase())) fail(403, 'IMAGE_TYPE', '图片格式不支持');
      const managed = inside(library, filename);
      const key = path.parse(filename).name;
      if (managed && (!/^[0-9a-f]{64}$/.test(key) || path.dirname(filename) !== path.join(library, key.slice(0, 2)))) {
        fail(403, 'IMAGE_PATH', '仅可访问已登记的图片');
      }
      if (!managed && path.relative(item.root.path, filename).split(path.sep).some(p =>
        this.config.scan.excludeDirs.some(excluded => excluded.toLowerCase() === p.toLowerCase()))) {
        fail(403, 'EXCLUDED', '图片目录被排除');
      }
      const image = await stableRead(managed ? library : item.root.path, filename, max, managed ? undefined : item.rootIdentity);
      if (image.large) fail(413, 'IMAGE_SIZE', '图片超过大小限制');
      if (managed && hash(image.bytes) !== key) fail(422, 'IMAGE_HASH', '图片缓存校验失败');
      this.index.requireIdentity(item);
      return image.bytes;
    } catch (error) { fileError(error); }
  }

  history(id: string) {
    this.index.get(id);
    return this.journal.history(id);
  }

  async version(id: string, version: string) {
    await this.pathFor(id);
    try {
      const { text } = await this.journal.version(id, version);
      return { text };
    } catch (error) { fileError(error); }
  }

  drafts(id: string) {
    this.index.get(id);
    return this.journal.drafts(id);
  }

  putDraft(id: string, branch: string, data: DraftWrite) {
    this.protectGeneratedIndex(id);
    // A tab may need to flush after a move, deletion or drive disconnect.
    // This permission only persists a recovery branch in the private store.
    // It grants no file access and is forgotten on restart.
    this.index.assertNoPathConflict(id);
    if (!this.draftable.has(id)) {
      const item=this.index.get(id);
      if(item.root.access!=='edit') fail(403,'READ_ONLY','目录只读');
      if(!this.index.witnessOf(id))this.index.rememberPath(item);
    }
    if (Buffer.byteLength(data.text) > this.maxBytes || Buffer.byteLength(data.baseText) > this.maxBytes)
      fail(413, 'DRAFT_SIZE', '草稿超过大小限制');
    return this.journal.putDraft(id, branch, data);
  }

  deleteDraft(id: string, branch: string, seq?: number, exact = false) {
    this.protectGeneratedIndex(id);
    this.index.assertNoPathConflict(id);
    if (!this.draftable.has(id) || exact) this.index.get(id);
    this.journal.deleteDraft(id, branch, seq, exact);
    return { deleted: true };
  }

  operation(requestId: string) {
    const op = this.journal.operation(requestId);
    if (!op) fail(404, 'UNKNOWN_OPERATION', '未找到保存记录');
    this.index.get(op.doc);
    return op.result ?? { pending: true };
  }

  saveGeneratedIndex(id:string,opts:Options,check:Check){
    if(!this.journal.generatedIndexDocs.has(id))fail(409,'GENERATED_INDEX','目录索引身份已变。');
    return this.enqueue(id,opts,check,{text:opts.text});
  }
  save(id: string, opts: Options, check: Check = noop) {
    this.protectGeneratedIndex(id);
    return this.enqueue(id, opts, ()=>{this.protectGeneratedIndex(id);check();}, { text: opts.text },true,opts.unchangedOnly===true);
  }

  restore(id: string, version: string, opts: Submission, check: Check = noop) {
    this.protectGeneratedIndex(id);
    return this.enqueue(id, opts, ()=>{this.protectGeneratedIndex(id);check();}, { version },true);
  }

  private async prune() {
    this.pruneTimer = undefined;
    await this.journal.prune().catch(() => this.storageWarning('storage.prune-failed', '历史清理未完成，保留已有版本'));
  }

  private enqueue(id: string, opts: Submission, check: Check, content: { text: string } | { version: string },ordinary=false,unchangedOnly=false): Promise<Outcome> {
    if (this.closing) fail(503, 'CLOSING', '服务正在退出');
    // Bounded speculative reads for independent documents. All CAS checks,
    // staging, replacement and recovery remain serialized. A changed stamp
    // discards the speculative bytes before they can reach the journal.
    let prepared: Promise<Awaited<ReturnType<Storage['current']>> | undefined> | undefined;
    // A restored-draft cleanup must use a fresh read under the writer queue,
    // not a snapshot taken before waiting for earlier writes.
    if (!unchangedOnly && this.preparing.size < 2 && !this.preparing.has(id)) {
      this.preparing.add(id);
      prepared = Promise.resolve().then(()=>this.current(this.index.get(id))).catch(()=>undefined);
    }
    const task = this.queue.then(async (): Promise<Outcome> => {
      try {
        const item = this.index.get(id);
        check();
        // Keep existing operation fingerprints byte-compatible; a strict
        // no-op request must never deduplicate against a real save.
        const fingerprint = hash(JSON.stringify([id, opts.baseRev, opts.branch, opts.editSeq, content,
          ...(unchangedOnly?[{unchangedOnly:true}]:[])]));
        const existing = this.journal.operation(opts.requestId, fingerprint);
        if (existing) {
          if (existing.result) return existing.result;
          return { pending: true, requestId: opts.requestId };
        }
        this.assertWritable(item);
        if(ordinary)this.assertEditorProtection(id);
        const initial = await prepared;
        const disk = initial && await this.livePublishedStamp(item) === this.publishedStamp(item,initial.stat)
          ? initial : await this.current(item);
        if(ordinary)this.protectGeneratedIndex(id,disk.stat);
        else if(this.generatedWitnessMismatch(id,disk.stat))fail(409,'DIRECTORY_CHANGED','目录索引的原始文件身份尚未确认。');
        this.rememberObservedPath(item,disk.stat);
        if (disk.baseRev !== opts.baseRev) fail(409, 'CONFLICT', '磁盘内容已更改，请对比后选择');
        const info = decode(disk.bytes, disk.large);
        if (info.warning) fail(422, 'UNSAFE_WRITE', info.warning);
        if (!(disk.stat.mode & 0o222n)) fail(403, 'READ_ONLY', '文件只读');
        const bytes = 'version' in content
          ? (await this.journal.version(id, content.version)).bytes
          : encode(content.text, info.format);
        if (bytes.length > this.maxBytes) fail(413, 'TOO_LARGE', '文档超过大小限制');
        if (bytes.equals(disk.bytes)) {
          // Same bytes are necessary, but a reopened path must also still
          // be the actual observed file/revision. Keep cleanup immediately
          // adjacent to the last identity/lease verification.
          if(unchangedOnly&&await this.livePublishedStamp(item)!==this.publishedStamp(item,disk.stat))
            fail(409,'CONFLICT','核对草稿期间原文件已变化，未清理草稿。');
          const result = { baseRev: disk.baseRev, mtimeNs: String(disk.stat.mtimeNs), unchanged: true };
          check();
          if(unchangedOnly&&'text' in content)
            this.journal.finish(id, opts, fingerprint, result,undefined,false,[],content.text);
          else this.journal.finish(id, opts, fingerprint, result);
          return result;
        }
        if(unchangedOnly)fail(409,'CONFLICT','草稿与原文件内容已不一致，未写入或清理草稿。');
        const previous = await this.journal.snapshot(disk.bytes);
        const stagedSnapshots = [previous];
        let p: Pending;
        try {
          // A successful replace followed by an external change can remove the
          // candidate before restart. Keep a verified copy until reconciliation.
          const candidate = await this.journal.snapshot(bytes);
          stagedSnapshots.push(candidate);
          p = {
            doc: id, fingerprint, previous, token: randomUUID(), time: Date.now(), size: disk.bytes.length,
            candidate, candidateStored: true, editSeq: opts.editSeq, requestId: opts.requestId,
            baseRev: opts.baseRev, branch: opts.branch,
          };
          this.journal.prepare(p);
        } catch (error) {
          await this.journal.discardUnused(...stagedSnapshots).catch(noop);
          throw error;
        }
        const { tmp, bak } = auxiliary(item, p.token);
        this.activeCommit = id;
        let staged = false, replacing = false;
        try {
          await durableCreate(tmp, bytes);
          staged = true;
          const latest = await this.current(item);
          if (latest.baseRev !== opts.baseRev) fail(409, 'CONFLICT', '保存前磁盘内容已更改');
          check();
          if(ordinary)this.protectGeneratedIndex(id,latest.stat);
          replacing = true;
          await replaceExisting(item.filename, tmp, bak, previous);
        } catch (error) {
          // ReplaceFileW may report a partial failure. File existence alone
          // does not establish that the original bytes survived the call.
          // This code is emitted by the Windows helper only when the final
          // hash rejects the save before File.Replace is called.
          const preReplaceConflict = !!error && typeof error === 'object' &&
            'code' in error && error.code === 'CONFLICT';
          const knownNotCommitted = !replacing || !await exists(bak) &&
            (preReplaceConflict || await this.current(item).then(current => current.baseRev === p.baseRev, () => false));
          if (knownNotCommitted) {
            this.journal.cancel(p);
            if (staged) await unlink(tmp).catch(noop);
            await this.journal.discardUnused(...stagedSnapshots).catch(noop);
            throw error;
          }
          fail(423, 'PENDING', '替换结果未确认，已保留恢复记录');
        }
        const result = await this.complete(item, p);
        // Enforce hard per-document limits immediately. Coalesce global scans,
        // keeping garbage collection on the same writer queue as snapshot staging.
        if (this.journal.overVersionLimit(id)) {
          clearTimeout(this.pruneTimer);
          await this.prune();
        } else if (!this.pruneTimer) {
          this.pruneTimer = setTimeout(() => {
            this.queue = this.queue.then(() => this.prune());
          }, 1500).unref();
        }
        return result;
      } catch (error) {
        if (this.activeCommit === id && this.journal.blocked.has(id)) {
          return { pending: true, requestId: opts.requestId };
        }
        fileError(error);
      } finally {
        if(prepared) this.preparing.delete(id);
        this.activeCommit = undefined;
      }
    });
    this.queue = task.then(noop, noop);
    return task;
  }

  private async complete(item: Item, p: Pending) {
    const { bak } = auxiliary(item, p.token);
    const actual = await stableRead(item.root.path, bak, this.maxBytes, item.rootIdentity);
    if (actual.large) fail(423, 'PENDING', '实际备份超出限制，已保留现场');
    const actualHash = await this.journal.snapshot(actual.bytes);
    const disk = await this.current(item,true);
    if (disk.large) fail(423, 'PENDING', '外部版本超出限制，已保留现场');
    const candidateDisplaced = hash(disk.bytes) !== p.candidate;
    const race = actualHash !== p.previous || candidateDisplaced;
    const additional = [];
    if (actualHash !== p.previous) additional.push({ key: actualHash, size: actual.bytes.length });
    if (candidateDisplaced && p.candidateStored && actualHash !== p.candidate) {
      const candidate = await this.journal.object(p.candidate);
      additional.push({ key: p.candidate, size: candidate.length });
    }
    const result = { baseRev: disk.baseRev, mtimeNs: String(disk.stat.mtimeNs) };
    this.journal.finish(p.doc, p, p.fingerprint, result, p, race, additional);
    await unlink(bak).catch(noop);
    if (p.candidateStored) await this.journal.discardUnused(p.candidate).catch(noop);
    this.remember(p.doc, disk.baseRev, disk.stat);
    // A successful managed CAS may advance the physical witness, but a
    // displaced candidate after an external race cannot establish ownership.
    if(!race||!this.journal.generatedIndexDocs.has(p.doc))this.index.rememberPath(item,disk.stat);
    await this.index.touched(item);
    this.emit('doc.changed', { docId: p.doc, revision: disk.baseRev });
    this.emit('save.resolved', { docId: p.doc, revision: disk.baseRev, requestId: p.requestId });
    if (race) fail(409, 'CONFLICT', '替换时检测到外部修改，已保留版本，请查看历史');
    return result;
  }

  async finishGeneratedRecovery(p:Pending){
    if(!this.journal.generatedIndexDocs.has(p.doc))fail(409,'GENERATED_INDEX','目录索引身份已变。');
    await this.recover(p);
    if(this.journal.blocked.has(p.doc))fail(423,'PENDING','目录索引待确认。');
  }
  private async recover(p: Pending) {
    try {
      const item = this.index.get(p.doc);
      const { tmp, bak } = auxiliary(item, p.token);
      const disk = await this.current(item,true);
      await this.journal.object(p.previous);
      if (await exists(bak)) {
        // Reconcile both a confirmed replacement and a recognizable later
        // edit. complete() only records versions; it never writes the document.
        if (!disk.large) await this.complete(item, p);
      } else if (disk.baseRev === p.baseRev) {
        if (await exists(tmp)) {
          const temp = await stableRead(item.root.path, tmp, this.maxBytes, item.rootIdentity);
          if (temp.large || hash(temp.bytes) !== p.candidate) return;
          await unlink(tmp);
        }
        this.journal.cancel(p);
        await this.journal.discardUnused(p.previous, ...(p.candidateStored ? [p.candidate] : [])).catch(noop);
        this.emit('doc.changed', { docId: p.doc, revision: disk.baseRev });
      } else if (!disk.large && await exists(tmp)) {
        // A verified staged candidate and a different live document prove
        // that it is unsafe to resume the original write. Retain the staged
        // bytes as a version; keep the live document and draft intact.
        const staged = await stableRead(item.root.path, tmp, this.maxBytes, item.rootIdentity);
        if (staged.large || hash(staged.bytes) !== p.candidate) return;
        const candidate = await this.journal.snapshot(staged.bytes);
        const result = { baseRev: disk.baseRev, mtimeNs: String(disk.stat.mtimeNs) };
        this.journal.finish(p.doc, p, p.fingerprint, result, p, true, [{ key: candidate, size: staged.bytes.length }]);
        await unlink(tmp).catch(noop);
        this.remember(p.doc, disk.baseRev, disk.stat);
        await this.index.touched(item);
        this.emit('doc.changed', { docId: p.doc, revision: disk.baseRev });
        this.emit('save.resolved', { docId: p.doc, revision: disk.baseRev, requestId: p.requestId });
      }
    } catch {
      // Retain evidence and keep the document read-only until the situation
      // can be reconciled on a subsequent launch. Never recreate a missing file.
    }
  }
}
