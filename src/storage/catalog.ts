import { watch, type FSWatcher } from 'chokidar';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { lstatSync, realpathSync, type BigIntStats, type Dirent } from 'node:fs';
import path from 'node:path';
import { compileDocumentExclusions } from '../document-exclusions.js';
import type { Config } from '../config.js';
import type { Journal, PathConflict, PathWitness, RecycleEntry } from './journal.js';
import { checkRoot, fail, hash, identity, inside, norm, validName } from './files.js';

export const directoryIdentity=(rootId:string,s:BigIntStats)=>hash(JSON.stringify([rootId,identity(s),String(s.birthtimeNs)])).slice(0,32);
type Folder={rootId:string;path:string;folderId?:string};
const knownFolderId=(root:string,s:BigIntStats)=>s.ino!==0n&&s.birthtimeNs>0n?directoryIdentity(root,s):undefined;
type Root = Config['roots'][number];
type Access = Root['access'];
export type Emit = (type: string, data: Record<string, unknown>) => void;
export interface Entry {
  docId: string;
  rootId: string;
  path: string;
  access: Access;
  mtimeNs: string;
  size: number;
  userReadOnly?:boolean;
  userReadOnlyRevision?:number;
  generatedIndex?:boolean;
  generatedFolderId?:string;
  generatedIndexIssue?:string|null;
}

export interface Item {
  meta: Entry;
  filename: string;
  root: Root;
  rootIdentity: string;
  fileIdentity: string;
  birthtimeNs: string;
  ctimeNs: string;
  pathKey: string;
}

export class Catalog {
  aliases = new Map<string,string>();
  private recycledIds = new Set<string>();
  private legacySlots = new Map<string,RecycleEntry>();
  private pausedPaths = new Set<string>();
  private unresolvedRecyclePaths = new Set<string>();
  private entries = new Map<string, Item>();
  private conflictKeys = new Map<string,PathConflict>();
  private conflictDocs = new Set<string>();
  private witnesses = new Map<string,PathWitness>();
  private witnessFiles = new Map<string,Set<string>>();
  private witnessRecheck?: Promise<void>;
  private pathJournal?: Journal;
  private publicGeneration = 0;
  get publishedGeneration() { return this.publicGeneration; }
  private online = new Map<string, string>();
  private extensions: Set<string>;
  private exclude: Set<string>;
  private excludeFile: (name: string) => boolean;
  private watch?: FSWatcher;
  private timer?: NodeJS.Timeout;
  private debounce?: NodeJS.Timeout;
  private folderRecheck?: NodeJS.Timeout;
  private changes = new Map<string, string>();
  private burstDirs = new Set<string>();
  private subtrees = new Set<string>();
  private folders = new Map<string,Folder>();
  private rootFolders=new Map<string,string>();
  private full = false;
  private running?: Promise<void>;
  private closed = false;
  private ready = false;

  constructor(private config: Config, private emit: Emit, private changed: (id: string) => void) {
    this.excludeFile = compileDocumentExclusions(config.scan.excludeFiles);
    this.extensions = new Set(config.scan.extensions);
    this.exclude = new Set(config.scan.excludeDirs.map(norm));
  }

  private markdown(name: string) {
    return validName(name) && this.extensions.has(path.extname(name).toLowerCase()) && !this.excludeFile(name);
  }

  // A case-only rename on Windows can leave a stale catalog spelling until
  // the watcher reconciles. Use the actual spelling already resolved by checkPath.
  readonly checkResolvedDocument = (filename: string) => {
    if (this.excludeFile(path.basename(filename))) fail(404, 'NOT_FOUND', '文档不存在或目录离线');
  };

  private rootFor(filename: string) {
    return this.config.roots.find(r => inside(r.path, filename) || norm(filename) === norm(r.path));
  }

  private allowed(root: Root, filename: string) {
    const parts = path.relative(root.path, filename).split(path.sep);
    return (this.config.scan.recursive || parts.length <= 1) &&
      parts.every(part => validName(part) && !this.exclude.has(norm(part)));
  }

  private keyFor(root: Root, key: string, filename: string) {
    return hash(JSON.stringify([root.id,key,norm(filename)])).slice(0,32);
  }
  private recycleSlot(rootId: string, relative: string) { return rootId+'\0'+norm(relative); }

  syncIdentities(aliases: Map<string,string>, records: RecycleEntry[]) {
    this.aliases = aliases;
    this.recycledIds = new Set(records.map(r=>r.doc));
    this.unresolvedRecyclePaths = new Set();
    for (const row of records) {
      if (row.restoreKey) this.unresolvedRecyclePaths.add(row.restoreKey);
      if (row.trashPending && row.pathKey) this.unresolvedRecyclePaths.add(row.pathKey);
    }
    this.legacySlots.clear();
    const counts = new Map<string,number>(), docs = new Map<string,number>();
    for (const row of records) {
      const slot=this.recycleSlot(row.root,row.original);
      counts.set(slot,(counts.get(slot)??0)+1);
      docs.set(row.doc,(docs.get(row.doc)??0)+1);
    }
    for (const row of records) {
      const slot=this.recycleSlot(row.root,row.original);
      if (!row.pathKey && counts.get(slot)===1 && docs.get(row.doc)===1) this.legacySlots.set(slot,row);
    }
    for (const [id,item] of this.entries) if (!this.identityMatches(item)) this.remove(id);
  }

  loadPathJournal(journal: Journal) {
    this.pathJournal=journal;
    this.witnesses.clear();
    this.witnessFiles.clear();
    for(const row of journal.pathWitnesses().values())this.setWitness(row,false);
    for(const conflict of journal.pathConflicts()) {
      this.conflictKeys.set(conflict.pathKey,conflict);
      this.conflictDocs.add(conflict.docId);
    }
  }

  // Do not change the legacy key or infer a Unicode case equivalence from JS.
  // On an uncommon spelling change, ask the filesystem for the canonical path.
  private sameActualPath(a:string,b:string) {
    if(a===b)return true;
    try {return realpathSync.native(a)===realpathSync.native(b)} catch {return false}
  }

  private quarantine(item: Item, prior: {filename:string}) {
    const conflict:PathConflict={pathKey:item.pathKey,docId:item.meta.docId,rootId:item.root.id,
      paths:[path.relative(item.root.path,prior.filename).split(path.sep).join('/'),item.meta.path]};
    this.conflictKeys.set(conflict.pathKey,conflict);
    this.conflictDocs.add(conflict.docId);
    // Hold this key in memory even if the private journal is unavailable.
    // Never allow a later scan/removal to transfer it to the other document.
    try {this.pathJournal?.recordPathConflict(conflict)} catch {console.warn('LocalMD: path collision quarantine could not be persisted.')}
    this.remove(conflict.docId);
    this.publicGeneration++;
    if(this.ready)this.emit('catalog.folders',{rootId:item.root.id});
  }

  assertNoPathConflict(id:string) {
    if(this.conflictDocs.has(id))fail(409,'PATH_IDENTITY_CONFLICT','文档名称在当前磁盘上存在身份冲突，已隔离原文、草稿和历史。请使用资源管理器核对文件并更名。');
  }

  // Track native identity only for documents the owner actually accessed.
  // A reverse index keeps routine catalog scans O(1) per file.
  private setWitness(row:PathWitness,persist=true) {
    const old=this.witnesses.get(row.docId);
    if(old?.fileIdentity!==row.fileIdentity && old){
      const previous=this.witnessFiles.get(old.fileIdentity);
      previous?.delete(row.docId);
      if(previous?.size===0)this.witnessFiles.delete(old.fileIdentity);
    }
    if(persist)this.pathJournal?.recordPathWitness(row);
    this.witnesses.set(row.docId,row);
    const byFile=this.witnessFiles.get(row.fileIdentity)??new Set<string>();
    byFile.add(row.docId);
    this.witnessFiles.set(row.fileIdentity,byFile);
  }
  rememberPath(item:Item,stat?:BigIntStats) {
    this.requireIdentity(item);
    const row:PathWitness={docId:item.meta.docId,pathKey:item.pathKey,filename:item.filename,
      fileIdentity:stat?identity(stat):item.fileIdentity,birthtimeNs:stat?String(stat.birthtimeNs):item.birthtimeNs,detached:0};
    const old=this.witnesses.get(row.docId);
    if(old?.pathKey===row.pathKey&&old.filename===row.filename&&old.fileIdentity===row.fileIdentity&&old.birthtimeNs===row.birthtimeNs&&!old.detached)return;
    this.setWitness(row);
  }
  // Native replacement of a watched path can mean an ordinary atomic save OR
  // a moved original and a different occupant. Before exposing its private
  // state, coalesce one reconciliation; never overwrite the old witness first.
  async recheckWitness(item:Item,stat:BigIntStats) {
    const prior=this.witnesses.get(item.meta.docId);
    if(!prior || prior.pathKey!==item.pathKey ||
       (prior.fileIdentity===identity(stat)&&(!prior.birthtimeNs||prior.birthtimeNs===String(stat.birthtimeNs))))return;
    if(this.pathJournal?.blocked.has(item.meta.docId))fail(423,'PENDING','未决保存正在核对，暂不关联新的文件身份。');
    if(!this.witnessRecheck)this.witnessRecheck=this.reconcile().finally(()=>{this.witnessRecheck=undefined});
    await this.witnessRecheck;
    this.requireIdentity(item);
    const actual=this.entries.get(item.meta.docId);
    if(!actual || actual.filename!==item.filename || actual.fileIdentity!==identity(stat) || actual.birthtimeNs!==String(stat.birthtimeNs))
      fail(409,'IDENTITY_RECHECK','文件身份正在变化，请刷新后再试。');
    this.rememberPath(actual,stat);
  }
  witnessOf(id:string) { return this.witnesses.get(id); }
  // This lookup is a read-only quarantine proof, not a relocation of a
  // document ID, history, draft, or grant between configured roots.
  hasPhysicalWitness(id:string,accept:(previousId:string)=>boolean,observed?:BigIntStats) {
    const item=this.entries.get(id);
    if(!item||!this.identityMatches(item))return false;
    const fileIdentity=observed?identity(observed):item.fileIdentity;
    const birthtimeNs=observed?String(observed.birthtimeNs):item.birthtimeNs;
    if(fileIdentity.endsWith('-0')||BigInt(birthtimeNs)<=0n)return false;
    for(const priorId of this.witnessFiles.get(fileIdentity)??[]){
      if(priorId===id||!accept(priorId))continue;
      const prior=this.witnesses.get(priorId);
      if(prior?.birthtimeNs===birthtimeNs)return true;
    }
    return false;
  }
  // A first access may have no persisted path witness yet. The stable read
  // still has a native identity: do not authorize from a stale Catalog entry
  // while the watcher is replacing that entry. Existing identities can be
  // reconciled by recheckWitness; a still-stale entry is briefly unavailable.
  assertObservedFile(item:Item,observed:BigIntStats) {
    this.requireIdentity(item);
    const current=this.entries.get(item.meta.docId);
    if(!current||current.filename!==item.filename||current.fileIdentity!==identity(observed)||
       current.birthtimeNs!==String(observed.birthtimeNs))
      fail(409,'IDENTITY_RECHECK','文件身份正在变化，请刷新后再试。');
  }
  nativeChangeStamp(id:string) {
    const item=this.entries.get(id);
    return item&&[item.fileIdentity,item.birthtimeNs,item.ctimeNs].join(':');
  }
  private pathStat(filename:string) {
    try{return lstatSync(filename,{bigint:true})}catch(error){
      if(['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code??''))return null;
      return undefined; // inaccessible is not proof of disappearance
    }
  }
  private canDetach(row:PathWitness) {
    return !!this.pathJournal?.writable && !row.detached && !this.conflictDocs.has(row.docId) &&
      !this.conflictKeys.has(row.pathKey) && !this.pausedPaths.has(row.pathKey) &&
      !this.unresolvedRecyclePaths.has(row.pathKey) && !this.recycledIds.has(row.docId) &&
      !this.pathJournal.blocked.has(row.docId) && this.baseId(row.pathKey)===row.docId;
  }
  private detach(row:PathWitness,ambiguous=false) {
    if(!this.canDetach(row))return false;
    const next=this.pathJournal!.detachWitness(row,ambiguous);
    if(!next)return false;
    this.aliases.set(row.pathKey,next);
    this.setWitness({...row,detached:ambiguous?2:1},false);
    this.remove(row.docId);
    return true;
  }
  private detachMissing(row:PathWitness) {
    if(this.canDetach(row)&&this.pathStat(row.filename)===null)this.detach(row);
  }
  // A generated index belongs to its original physical folder and native
  // document witness. A different physical folder reusing its former path is
  // not that index. A witnessed original in another configured root is also
  // positive evidence that the former pathname is a separate occupant.
  // Only separate the former alias; never adopt the other root or transfer
  // the index's original binding/history to the new occupant.
  private separateGeneratedOccupant(item:Item) {
    const journal=this.pathJournal;
    if(!journal?.writable||!journal.generatedIndexDocs.size||
       item.fileIdentity.endsWith('-0')||BigInt(item.birthtimeNs)<=0n)return;
    const same=(row:PathWitness,s:BigIntStats)=>identity(s)===row.fileIdentity&&String(s.birthtimeNs)===row.birthtimeNs;
    const reliable=(row:PathWitness)=>!row.fileIdentity.endsWith('-0')&&!!row.birthtimeNs&&BigInt(row.birthtimeNs)>0n;
    const confirm=(candidate:Item)=>{
      const stat=this.pathStat(candidate.filename);
      if(!stat||!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1n||
         identity(stat)!==candidate.fileIdentity||String(stat.birthtimeNs)!==candidate.birthtimeNs)return false;
      try{return norm(realpathSync.native(candidate.filename))===norm(candidate.filename)}catch{return false}
    };
    const separate=(row:PathWitness,original:Item)=>{
      const binding=journal.generatedIndexDocs.get(row.docId),root=binding&&this.config.roots.find(r=>r.id===binding.rootId);
      if(!binding||!root||root.id===original.root.id||!this.canDetach(row)||!reliable(row)||
         original.fileIdentity!==row.fileIdentity||original.birthtimeNs!==row.birthtimeNs||!inside(root.path,row.filename))return false;
      const rootKey=this.online.get(root.id),parent=this.pathStat(root.path),old=this.pathStat(row.filename);
      if(!rootKey||!parent?.isDirectory()||parent.isSymbolicLink()||identity(parent)!==rootKey||
         this.keyFor(root,rootKey,row.filename)!==row.pathKey||old===undefined||old&&same(row,old))return false;
      try{
        if(norm(realpathSync.native(root.path))!==norm(root.path)||
           old&&norm(realpathSync.native(row.filename))!==norm(row.filename))return false;
      }catch{return false}
      if(!confirm(original)||!this.detach(row))return false;
      this.queue(false,row.filename);return true;
    };
    const own=this.witnesses.get(item.meta.docId),binding=journal.generatedIndexDocs.get(item.meta.docId);
    if(own&&binding&&own.pathKey===item.pathKey&&reliable(own)&&this.canDetach(own)&&
       (own.fileIdentity!==item.fileIdentity||own.birthtimeNs!==item.birthtimeNs)){
      const dir=this.pathStat(path.dirname(item.filename));
      const parentId=dir?.isDirectory()&&!dir.isSymbolicLink()?knownFolderId(item.root.id,dir):undefined;
      const original=[...this.entries.values()].find(c=>c.root.id!==item.root.id&&c.fileIdentity===own.fileIdentity&&c.birthtimeNs===own.birthtimeNs);
      const differentFolder=!!parentId&&parentId!==binding.folderId&&confirm(item);
      if((differentFolder&&this.detach(own))||(!differentFolder&&original&&separate(own,original))){
        const id=this.mappedId(item.root.id,item.meta.path,item.pathKey);
        if(id)item.meta.docId=id;
      }
    }
    // The destination may be scanned *after* the original pathname. In that
    // case invalidate only the original alias and queue its normal rescan.
    const matches=[...(this.witnessFiles.get(item.fileIdentity)??[])].map(id=>this.witnesses.get(id)!).filter(row=>
      row.docId!==item.meta.docId&&journal.generatedIndexDocs.has(row.docId)&&row.birthtimeNs===item.birthtimeNs&&this.canDetach(row));
    if(matches.length===1)separate(matches[0]!,item);
  }
  // Same root, unique native file reference AND birth time. A legacy witness
  // lacking birth time, inaccessible paths, destination state and simultaneous
  // replacements are not proof of relocation. Keep their drafts separately.
  private adoptMovedWitness(item:Item) {
    const journal=this.pathJournal;
    if(!journal?.writable)return;
    const candidates=[...(this.witnessFiles.get(item.fileIdentity)??[])].map(id=>this.witnesses.get(id)!)
      .filter(row=>row.docId!==item.meta.docId && (row.pathKey!==item.pathKey||row.detached===1) &&
        row.detached!==2 && !this.conflictDocs.has(row.docId) && !this.conflictKeys.has(row.pathKey) &&
        !this.recycledIds.has(row.docId) && !journal.blocked.has(row.docId) &&
        !this.pausedPaths.has(row.pathKey) && !this.unresolvedRecyclePaths.has(row.pathKey) &&
        inside(item.root.path,row.filename) && this.keyFor(item.root,item.rootIdentity,row.filename)===row.pathKey &&
        (row.detached===1||this.canDetach(row)));
    if(candidates.length!==1)return;
    const prior=candidates[0]!;
    const old=this.pathStat(prior.filename);
    if(old===undefined)return;
    if(old && identity(old)===item.fileIdentity && prior.pathKey!==item.pathKey)return; // another spelling/physical link, not a rename
    if(old && !prior.detached){
      // Both names now exist, with different native files. It is unsafe to
      // attach former private state to either based on timing alone.
      if(this.detach(prior,true))this.queue(false,prior.filename);
      return;
    }
    if(!prior.birthtimeNs || prior.birthtimeNs==='0' || prior.birthtimeNs!==item.birthtimeNs){
      if(old===null)this.detach(prior);
      return;
    }
    const confirmed=this.pathStat(item.filename);
    if(!confirmed || !confirmed.isFile() || confirmed.isSymbolicLink() || confirmed.nlink!==1n ||
        identity(confirmed)!==item.fileIdentity || String(confirmed.birthtimeNs)!==item.birthtimeNs)return;
    const next:PathWitness={docId:prior.docId,pathKey:item.pathKey,filename:item.filename,
      fileIdentity:item.fileIdentity,birthtimeNs:item.birthtimeNs,detached:0};
    const destination=item.meta.docId;
    const oldAlias=journal.relocateWitness(prior,next,destination);
    if(!oldAlias){if(old===null)this.detach(prior);return}
    this.aliases.set(prior.pathKey,oldAlias);
    this.aliases.set(item.pathKey,prior.docId);
    this.setWitness(next,false);
    this.remove(destination);
    item.meta.docId=prior.docId;
  }

  pauseIdentity(key: string) { this.pausedPaths.add(key); }
  resumeIdentity(key: string, file: string) { this.pausedPaths.delete(key); this.queue(false,file); }
  baseId(pathKey: string) { return this.aliases.get(pathKey) ?? pathKey; }
  legacyOccupancy(rootId: string, relative: string, pathKey: string) {
    const record=this.legacySlots.get(this.recycleSlot(rootId,relative));
    return record?.doc===this.baseId(pathKey) ? record : undefined;
  }
  private mappedId(rootId: string, relative: string, pathKey: string) {
    const ordinary=this.baseId(pathKey);
    if (!this.recycledIds.has(ordinary)) return ordinary;
    // Old releases left the recycled ID on its path. A unique, witnessed slot
    // gets a stable live ID without reassigning any existing history or drafts.
    const legacy=this.legacyOccupancy(rootId,relative,pathKey);
    if (legacy) return hash(JSON.stringify(['recycle-occupant',legacy.token,pathKey])).slice(0,32);
    // An old alias moved elsewhere or otherwise ambiguous must not resolve to
    // a recycled document's history, content or shares.
    return undefined;
  }
  private identityMatches(item: Item) {
    return !this.conflictKeys.has(item.pathKey) && !this.conflictDocs.has(item.meta.docId) &&
      !this.pausedPaths.has(item.pathKey) && !this.unresolvedRecyclePaths.has(item.pathKey) &&
      this.mappedId(item.root.id,item.meta.path,item.pathKey)===item.meta.docId;
  }
  requireIdentity(item: Item) {
    this.assertNoPathConflict(item.meta.docId);
    if (this.online.get(item.root.id)!==item.rootIdentity || !this.identityMatches(item)) {
      fail(404, 'NOT_FOUND', '文档不存在或目录离线');
    }
  }

  private async inspect(root: Root, key: string, filename: string): Promise<Item | undefined> {
    const s = await lstat(filename, { bigint: true });
    if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1n) return;
    const access = (s.mode & 0o222n) ? root.access : 'read';
    const pathKey = this.keyFor(root,key,filename);
    if (this.pausedPaths.has(pathKey) || this.unresolvedRecyclePaths.has(pathKey)) return;
    const relative = path.relative(root.path,filename).split(path.sep).join('/');
    const docId = this.mappedId(root.id,relative,pathKey);
    if (!docId) return;
    return {
      meta: { docId, rootId: root.id, path: relative,
        access, mtimeNs: String(s.mtimeNs), size: Number(s.size) },
      filename, root, rootIdentity: key, fileIdentity: identity(s), birthtimeNs:String(s.birthtimeNs),ctimeNs:String(s.ctimeNs), pathKey,
    };
  }

  private update(item: Item, force = false) {
    if (!this.identityMatches(item)) return;
    this.separateGeneratedOccupant(item);
    this.adoptMovedWitness(item);
    if (!this.identityMatches(item)) return;
    const { docId } = item.meta;
    const previous = this.entries.get(docId);
    const witness=this.witnesses.get(docId);
    for(const prior of [previous,witness]) {
      if(prior?.pathKey===item.pathKey && prior.fileIdentity!==item.fileIdentity &&
         !this.sameActualPath(prior.filename,item.filename)) {
        this.quarantine(item,prior);
        return;
      }
    }
    this.entries.set(docId, item);
    // An application-controlled move or a case-only rename already has the
    // same mapped ID. Update the persisted location without reassigning it.
    if(witness && !witness.detached && witness.fileIdentity===item.fileIdentity &&
       (!this.pathJournal?.generatedIndexDocs.has(docId)||witness.birthtimeNs===item.birthtimeNs)&&
       (witness.pathKey!==item.pathKey || witness.filename!==item.filename))this.rememberPath(item);
    if (!previous || previous.meta.path !== item.meta.path) this.publicGeneration++;
    if (!this.ready) return docId;
    if (!previous || previous.fileIdentity !== item.fileIdentity || previous.birthtimeNs!==item.birthtimeNs ||
         previous.ctimeNs!==item.ctimeNs || JSON.stringify(previous.meta) !== JSON.stringify(item.meta)) {
      this.emit('catalog.upsert', { ...item.meta });
      force = true;
    }
    if (previous && force) this.changed(docId);
    return docId;
  }

  private remove(docId: string) {
    if (!this.entries.delete(docId)) return;
    this.publicGeneration++;
    if (this.ready) this.emit('catalog.remove', { docId });
  }

  private async scanRoot(root: Root, base = root.path) {
    let key: string,newFolderId:string|undefined;
    const previousFolderId=this.rootFolders.get(root.id);
    try {
      const stat=await checkRoot(root.path);key=identity(stat);newFolderId=knownFolderId(root.id,stat);
      if(newFolderId)this.rootFolders.set(root.id,newFolderId);else this.rootFolders.delete(root.id);
    } catch {
      this.rootFolders.delete(root.id);
      if (this.online.delete(root.id)) {
        this.publicGeneration++;
        if (this.ready) this.emit('root.status', { rootId: root.id, online: false });
      }
      return;
    }
    if (this.online.get(root.id) !== key||previousFolderId!==newFolderId) {
      base = root.path;
      this.online.set(root.id, key);
      this.publicGeneration++;
      if (this.ready) this.emit('root.status', { rootId: root.id, online: true });
    }
    const unseen = new Set<string>();
    for (const item of this.entries.values()) if (item.root.id === root.id && inside(base,item.filename)) unseen.add(item.meta.docId);
    const missing = new Set([...this.folders.keys()].filter(dir=>dir===base || inside(base,dir)));
    let changed = false;
    const dirs = [base];
    for (let i = 0; i < dirs.length && !this.closed; i++) {
      const dir = dirs[i]!;
      try {
        if (norm(await realpath(dir)) !== norm(dir)) continue;
        const children = await readdir(dir, { withFileTypes: true });
        if (dir !== root.path) {
          missing.delete(dir);
          const stat=await lstat(dir,{bigint:true});
          if(!stat.isDirectory()||stat.isSymbolicLink())continue;
          const folderId=knownFolderId(root.id,stat);
          if(this.folders.get(dir)?.folderId!==folderId)changed=true;
          this.folders.set(dir,{rootId:root.id,path:path.relative(root.path,dir).split(path.sep).join('/'),folderId});
        }
        const files: string[] = [];
        for (const child of children) {
          if (child.isSymbolicLink() || !validName(child.name) || this.exclude.has(norm(child.name))) continue;
          const filename = path.join(dir, child.name);
          if (child.isDirectory() && this.config.scan.recursive) dirs.push(filename);
          if (child.isFile() && this.markdown(child.name)) files.push(filename);
        }
        for (let start = 0; start < files.length && !this.closed; start += 32) {
          await Promise.all(files.slice(start, start + 32).map(async filename => {
            try {
              const item = await this.inspect(root, key, filename);
              if (item) {
                unseen.delete(this.update(item)??item.meta.docId);
              }
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
                const relative=path.relative(root.path,filename).split(path.sep).join('/');
                const id=this.mappedId(root.id,relative,this.keyFor(root,key,filename));
                if (id) unseen.delete(id);
              }
            }
          }));
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        for (const pending of missing) if (pending===dir || inside(dir,pending)) missing.delete(pending);
        // A temporary permission error must not look like deleting a complete tree.
        for (const id of unseen) {
          const prior = this.entries.get(id);
          if (prior && prior.rootIdentity === key && inside(dir, prior.filename)) unseen.delete(id);
        }
      }
    }
    for(const dir of missing) this.folders.delete(dir);
    if (this.ready && (changed || missing.size)) this.emit('catalog.folders',{rootId:root.id});
    if (!this.closed) {
      for (const id of unseen) {
        const row=this.witnesses.get(id), prior=this.entries.get(id);
        if(row && prior?.pathKey===row.pathKey && prior.rootIdentity===key)this.detachMissing(row);
        this.remove(id);
      }
      // At cold start a witnessed original may have been removed while the
      // service was stopped. Detach only after confirming the path is absent.
      for(const row of this.witnesses.values()){
        if(!row.detached && !this.entries.has(row.docId) && inside(base,row.filename) &&
           this.keyFor(root,key,row.filename)===row.pathKey)this.detachMissing(row);
      }
    }
  }

  private async refresh(filename: string) {
    const root = this.rootFor(filename);
    if (!root || !this.allowed(root, filename) || !this.markdown(path.basename(filename))) return;
    const key = this.online.get(root.id);
    if (!key) { this.full = true; return; }
    try {
      const actual = await realpath(filename);
      if (norm(actual) === norm(filename) && this.markdown(path.basename(actual))) {
        const item = await this.inspect(root, key, actual);
        if (item) return this.update(item, true);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return;
    }
    const relative=path.relative(root.path,filename).split(path.sep).join('/');
    const id=this.mappedId(root.id,relative,this.keyFor(root,key,filename));
    if(id && norm(this.entries.get(id)?.filename ?? '')===norm(filename)){
      const row=this.witnesses.get(id);
      if(row && row.pathKey===this.keyFor(root,key,filename))this.detachMissing(row);
      this.remove(id);
    }
  }

  private async flush() {
    if (this.running) return this.running;
    this.running = (async () => {
      while (!this.closed && (this.full || this.changes.size || this.subtrees.size)) {
        const all = this.full;
        this.full = false;
        const files = [...this.changes.values()];
        this.changes.clear();
        const dirs = [...this.subtrees].sort((a,b)=>a.length-b.length);
        this.subtrees.clear();
        if (all) for (const root of this.config.roots) await this.scanRoot(root);
        else {
          const parents = new Set<string>();
          for (const dir of dirs) {
            const root = this.rootFor(dir);
            if (!root || (dir!==root.path && !this.allowed(root,dir))) continue;
            let parent = path.dirname(dir);
            while (parent!==path.dirname(parent) && !parents.has(parent)) parent=path.dirname(parent);
            if(parents.has(parent)) continue;
            await this.scanRoot(root,dir);
            parents.add(dir);
          }
          for (const file of files) await this.refresh(file);
        }
      }
    })();
    try { await this.running; } finally { this.running = undefined; }
  }

  private queue(full: boolean, filename?: string) {
    if (this.closed) return;
    this.full ||= full;
    // NTFS and String.toLowerCase() do not always group the same filenames.
    // Preserve both notifications so a real colliding entry cannot be missed.
    if (filename) this.changes.set(filename, filename);
    if (!this.ready || this.debounce) return;
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      this.flush().catch(() => { this.full = true; });
    }, 80);
  }

  async start() {
    const cfg = this.config.scan;
    const watcher = this.watch = watch(this.config.roots.map(root => root.path), {
      ignoreInitial: true,
      followSymlinks: false,
      depth: cfg.recursive ? undefined : 0,
      atomic: true,
      awaitWriteFinish: { stabilityThreshold: cfg.settleMs, pollInterval: Math.min(cfg.settleMs, 100) },
      ignored: (filename, stats) => {
        const root = this.rootFor(filename);
        if (!root || norm(filename) === norm(root.path)) return false;
        // Chokidar also calls this without stats. Never prune a directory
        // just because its basename (e.g. "drafts.md") matches a file rule.
        return !this.allowed(root, filename) || (stats?.isFile() === true && this.excludeFile(path.basename(filename))) || /^\.localmd-.*\.(tmp|bak)$/i.test(path.basename(filename));
      },
    });
    watcher.on('all', (event, file) => {
      if (event === 'addDir' || event === 'unlinkDir') {
        this.burstDirs.add(file);
        this.subtrees.add(file);
        this.queue(false);
        // A rapid unlink can cancel Chokidar's pending add while the subtree
        // scan has already observed the new file. Reconcile after the burst.
        clearTimeout(this.folderRecheck);
        this.folderRecheck = setTimeout(() => {
          for(const dir of this.burstDirs)this.subtrees.add(dir);
          this.burstDirs.clear();
          this.queue(false);
        }, Math.max(800, cfg.settleMs * 2));
      }
      else if (this.markdown(path.basename(file))) this.queue(false, file);
    });
    watcher.on('error', () => this.queue(true));
    const ready = new Promise<void>(resolve => {
      const timeout = setTimeout(resolve, 10_000);
      watcher.once('ready', () => { clearTimeout(timeout); resolve(); });
    });
    this.full = true;
    await Promise.all([ready, this.flush()]);
    await this.flush();
    this.ready = true;
    this.timer = setInterval(() => this.queue(true), cfg.reconcileSeconds * 1000);
  }

  async requireOnlineRoot(id: string) {
    const root = this.config.roots.find(candidate => candidate.id === id);
    const expected = this.online.get(id);
    if (!expected || !root || identity(await checkRoot(root.path)) !== expected) {
      fail(404, 'NOT_FOUND', '目录不存在、已改变或未连接');
    }
  }

  get(id: string) {
    this.assertNoPathConflict(id);
    const item = this.entries.get(id);
    if (!item) fail(404, 'NOT_FOUND', '文档不存在或目录离线');
    this.requireIdentity(item);
    return item;
  }


  // Before publishing a changed directory index, check only the immediate
  // members against the snapshot that produced it. Chokidar may publish an
  // unlink before the corresponding stable add; writing that partial tree
  // makes an unnecessary durable replacement and can expose a false link.
  // Keep the normal scan/exclusion/identity rules. Never recurse or read note
  // contents, and never use this observation to authorize editing a document.
  async directoryMembersMatch(rootId:string,relative:string,expected:{docs:Entry[];folders:Folder[]},ownDocId?:string) {
    const root=this.config.roots.find(r=>r.id===rootId),key=this.online.get(rootId);
    if(!root||!key)return false;
    const dir=path.join(root.path,...relative.split('/').filter(Boolean));
    const docs=new Map(expected.docs.filter(d=>d.docId!==ownDocId).map(d=>[path.posix.basename(d.path),d.docId]));
    const folders=new Map(expected.folders.map(f=>[path.posix.basename(f.path),f.folderId]));
    for(const child of await readdir(dir,{withFileTypes:true})){
      if(child.isSymbolicLink()||!validName(child.name)||this.exclude.has(norm(child.name)))continue;
      const filename=path.join(dir,child.name);
      if(child.isDirectory()&&this.config.scan.recursive){
        const s=await lstat(filename,{bigint:true});
        if(!s.isDirectory()||s.isSymbolicLink()||!folders.has(child.name)||folders.get(child.name)!==knownFolderId(rootId,s))return false;
        folders.delete(child.name);
      }
      if(child.isFile()&&this.markdown(child.name)){
        const item=await this.inspect(root,key,filename);
        if(!item||!this.identityMatches(item))continue;
        if(item.meta.docId===ownDocId){
          // Only ignore this exact currently bound physical index. A new file
          // at its previous name during a rename is not an index exclusion.
          const own=this.entries.get(ownDocId);
          if(!own||own.filename!==item.filename||own.fileIdentity!==item.fileIdentity||own.birthtimeNs!==item.birthtimeNs)return false;
          continue;
        }
        if(docs.get(child.name)!==item.meta.docId)return false;
        docs.delete(child.name);
      }
    }
    return !docs.size&&!folders.size&&this.online.get(rootId)===key;
  }

  directoryChildren(rootId:string,dir:string) {
    const prefix=dir?dir+'/':'';
    const immediate=(relative:string)=>relative.startsWith(prefix)&&relative.length>prefix.length&&relative.indexOf('/',prefix.length)===-1;
    return {
      docs:this.visibleEntries().filter(d=>d.rootId===rootId&&immediate(d.path)),
      folders:[...this.folders.values()].filter(d=>d.rootId===rootId&&immediate(d.path))
    };
  }
  visibleEntries() {
    const docs: Entry[] = [];
    for (const item of this.entries.values()) {
      if (this.online.get(item.root.id) === item.rootIdentity && this.identityMatches(item)) docs.push({ ...item.meta });
    }
    return docs;
  }

  list() {
    const docs = this.visibleEntries();
    docs.sort((a, b) => {
      if (a.mtimeNs !== b.mtimeNs) return BigInt(a.mtimeNs) > BigInt(b.mtimeNs) ? -1 : 1;
      return a.rootId.localeCompare(b.rootId, 'en') || a.path.localeCompare(b.path, 'en');
    });
    const conflicts=[...this.conflictKeys.values()].map(({rootId,paths})=>({rootId,paths:[...paths]}));
    return { folders: [...this.folders.values()].filter(d=>this.online.has(d.rootId)), roots: this.config.roots.map(r => ({ ...r, online: this.online.has(r.id), folderId:this.rootFolders.get(r.id) })), docs,
      ...(conflicts.length?{pathConflicts:conflicts}:{}) };
  }

  async reconcile() {
    this.full=true;
    await this.flush();
    if(this.full)await this.flush();
  }
  pathId(root: Root, filename:string) {
    const key=this.online.get(root.id);
    if(!key || !inside(root.path,filename) || !this.allowed(root,filename) || !this.markdown(path.basename(filename)))
      fail(403,'EXCLUDED','目标路径不在可编辑文库范围内');
    const pathKey=this.keyFor(root,key,filename);
    if(this.conflictKeys.has(pathKey))fail(409,'PATH_IDENTITY_CONFLICT','目标名称已隔离，不能修改、回收或还原。请换新名称。');
    const relative=path.relative(root.path,filename).split(path.sep).join('/');
    const docId=this.mappedId(root.id,relative,pathKey);
    if(docId)this.assertNoPathConflict(docId);
    const prior=(docId?this.entries.get(docId):undefined)??(docId?this.witnesses.get(docId):undefined);
    if(prior?.pathKey===pathKey && !this.sameActualPath(prior.filename,filename)) {
      fail(409,'PATH_IDENTITY_CONFLICT','目标名称可能与另一文档身份冲突。请换新名称。');
    }
    return pathKey;
  }
  // Mutations may arrive before a watcher event. Probe only candidate path
  // components (not a full catalog scan), and share directory listings within
  // a folder rename. Reject if another physical spelling claims the same key.
  pathProbe(root:Root) {
    const cached=new Map<string,Promise<Map<string,Dirent[]>>>();
    const listing=(dir:string)=>{
      let task=cached.get(dir);
      if(!task){
        task=readdir(dir,{withFileTypes:true}).then(items=>{
          const groups=new Map<string,Dirent[]>();
          for(const item of items){const k=norm(item.name);const group=groups.get(k);if(group)group.push(item);else groups.set(k,[item]);}
          return groups;
        },(e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT'||e.code==='ENOTDIR')return new Map();throw e});
        cached.set(dir,task);
      }
      return task;
    };
    return async(filename:string)=>{
      const key=this.pathId(root,filename);
      if(process.platform!=='win32')return key;
      let dirs=[root.path];
      const parts=path.relative(root.path,filename).split(path.sep);
      for(let i=0;i<parts.length&&dirs.length;i++){
        const next:string[]=[];
        for(const dir of dirs){
          const matches=(await listing(dir)).get(norm(parts[i]!))??[];
          for(const child of matches){
            const candidate=path.join(dir,child.name);
            if(i===parts.length-1){
              if(!this.sameActualPath(candidate,filename))
                fail(409,'PATH_IDENTITY_CONFLICT','目标路径与另一实际文件的名称冲突。请换新名称。');
            }else if(child.isDirectory()&&!child.isSymbolicLink())next.push(candidate);
            if(next.length>64)fail(409,'PATH_IDENTITY_CONFLICT','该路径包含过多身份冲突的名称。请使用资源管理器核对。');
          }
        }
        dirs=next;
      }
      return key;
    };
  }

  async touched(item: Item) {
    try { await this.refresh(item.filename); } catch { this.queue(true); }
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.debounce);
    clearTimeout(this.folderRecheck);
    await this.watch?.close();
    await this.running;
  }
}
