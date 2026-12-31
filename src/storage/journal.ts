import type { DraftKind, DraftWrite, DraftResult, LibraryPrefs } from '../contracts.js'
import { renameTreeOrder, type RenamedTree } from './renamed-tree.js'
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config.js';
import { decode, durableCreate, fail, hash } from './files.js';

export interface Draft {
  branch: string;
  kind: DraftKind;
  text: string;
  baseText: string;
  baseRev: string;
  editSeq: number;
  updatedAt: number;
}

// A collision is a permanent quarantine of a legacy case-folded key, not
// proof which former document owns its draft/history. Never reassign it.
export interface PathConflict {
  pathKey: string;
  docId: string;
  rootId: string;
  paths: string[];
}
export interface PathWitness {
  docId: string;
  pathKey: string;
  filename: string;
  fileIdentity: string;
  birthtimeNs?: string;
  detached?: 0|1|2;
}

export interface RecycleEntry {
  token: string;
  root: string;
  original: string;
  doc: string;
  time: number;
  pathKey: string | null;
  restoreKey: string | null;
  trashPending: 0 | 1;
}

export interface Submission {
  requestId: string;
  baseRev: string;
  editSeq: number;
  branch: string;
}

export interface Result { baseRev: string; mtimeNs: string; unchanged?: boolean }

export interface Pending extends Submission {
  doc: string;
  fingerprint: string;
  token: string;
  previous: string;
  candidate: string;
  candidateStored?: true;
  size: number;
  time: number;
}

export type GeneratedIndexBinding={folderId:string;docId:string;rootId:string;token:string;active:number;digest:string;preparedDigest?:string|null}
export class Journal {
  private editProtection=new Map<string,{enabled:boolean;revision:number}>();
  documentProtection(id:string){return this.editProtection.get(id)??{enabled:false,revision:0}}
  setDocumentProtection(id:string,enabled:boolean,revision:number){
    if(!this.writable)fail(507,'STATE_READONLY','状态库不可写，未更改编辑保护。')
    const old=this.documentProtection(id);
    if(old.revision!==revision)fail(409,'PROTECTION_CHANGED','编辑保护状态已更改，请刷新后重试。')
    if(old.enabled===enabled)return old;
    const next={enabled,revision:revision+1};
    this.db.prepare('INSERT OR REPLACE INTO document_edit_protection VALUES(?,?,?)').run(id,enabled?1:0,next.revision);
    this.editProtection.set(id,next);
    return next;
  }
  tableWidths(doc:string):Record<string,number[]>{
    const rows=this.db.prepare('SELECT tableKey,widths FROM document_table_widths WHERE doc=?').all(doc) as {tableKey:string;widths:string}[];
    return Object.fromEntries(rows.map(r=>[r.tableKey,JSON.parse(r.widths)]));
  }
  setTableWidths(doc:string,key:string,widths:number[]|null){
    if(!this.writable)fail(507,'STATE_READONLY','无法保存表格列宽');
    if(widths===null){this.db.prepare('DELETE FROM document_table_widths WHERE doc=? AND tableKey=?').run(doc,key);return}
    const value=JSON.stringify(widths);
    const was=this.db.prepare('SELECT widths FROM document_table_widths WHERE doc=? AND tableKey=?').get(doc,key);
    if(was?.widths===value)return;
    if(!was&&Number(this.db.prepare('SELECT COUNT(*) AS n FROM document_table_widths WHERE doc=?').get(doc)?.n)>=256)
      fail(409,'TABLE_WIDTH_LIMIT','此文档已达自定义表格列宽数量上限');
    this.db.prepare('INSERT OR REPLACE INTO document_table_widths(doc,tableKey,widths) VALUES(?,?,?)').run(doc,key,value);
  }
  readonly generatedIndexDocs=new Map<string,GeneratedIndexBinding>();
  private generatedByFolder=new Map<string,GeneratedIndexBinding>();
  generatedIndex(id:string){return this.generatedByFolder.get(id)}
  generatedIndexes(){return Array.from(this.generatedByFolder.values())}
  prepareGeneratedIndex(id:string,digest:string){
    const row=this.generatedIndexDocs.get(id);
    if(!row?.active)throw new Error('Inactive generated index');
    this.db.prepare('UPDATE generated_directory_indexes SET preparedDigest=? WHERE docId=? AND active=1').run(digest,id);
    row.preparedDigest=digest;
  }
  confirmGeneratedIndex(id:string,digest:string){
    const row=this.generatedIndexDocs.get(id);
    if(!row?.active||(row.digest!==digest&&row.preparedDigest!==digest))throw new Error('Unconfirmed generated index digest');
    this.db.prepare('UPDATE generated_directory_indexes SET digest=?,preparedDigest=NULL WHERE docId=? AND active=1').run(digest,id);
    row.digest=digest;row.preparedDigest=null;
  }
  addGeneratedIndex(row:GeneratedIndexBinding,retired?:GeneratedIndexBinding){
    this.transaction(()=>{
      if(retired)this.db.prepare('UPDATE generated_directory_indexes SET active=0 WHERE docId=? AND active=1').run(retired.docId);
      this.db.prepare('INSERT INTO generated_directory_indexes(folderId,docId,rootId,token,active,digest) VALUES(?,?,?,?,1,?)').run(row.folderId,row.docId,row.rootId,row.token,row.digest);
    });
    if(retired)this.generatedIndexDocs.set(retired.docId,{...retired,active:0});
    this.generatedIndexDocs.set(row.docId,row);this.generatedByFolder.set(row.folderId,row);
  }
  // Compatibility only: previously generated directory notes stay private on LAN.
  // Do not create, migrate, modify, or remove the retired table.
  readonly legacyPrivateDirectoryDocs = new Map<string,{rootId:string;folderId:string}>();
  private db: DatabaseSync;
  private objects: string;
  private limits: Config['history'];
  readonly blocked = new Set<string>();
  readonly writable: boolean;

  constructor(config: Config, writable: boolean) {
    this.objects = path.join(config.storage.stateDir, 'objects');
    this.limits = config.history;
    this.writable = writable;
    const db = this.db = new DatabaseSync(writable ? path.join(config.storage.stateDir, 'state.sqlite') : ':memory:');
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS generated_directory_indexes(folderId TEXT NOT NULL,docId TEXT PRIMARY KEY,rootId TEXT NOT NULL,token TEXT UNIQUE NOT NULL,active INTEGER NOT NULL,digest TEXT NOT NULL,preparedDigest TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS one_active_directory_index ON generated_directory_indexes(folderId) WHERE active=1;
      CREATE TABLE IF NOT EXISTS document_table_widths(doc TEXT NOT NULL,tableKey TEXT NOT NULL,widths TEXT NOT NULL,PRIMARY KEY(doc,tableKey));
      CREATE TABLE IF NOT EXISTS document_edit_protection(doc TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS document_aliases(pathKey TEXT PRIMARY KEY,doc TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS document_path_conflicts(pathKey TEXT PRIMARY KEY,docId TEXT NOT NULL,rootId TEXT NOT NULL,paths TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS document_conflicts_doc ON document_path_conflicts(docId);
      CREATE TABLE IF NOT EXISTS document_path_witnesses(docId TEXT PRIMARY KEY,pathKey TEXT NOT NULL,filename TEXT NOT NULL,fileIdentity TEXT NOT NULL,birthtimeNs TEXT,detached INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS recycle(token TEXT PRIMARY KEY, root TEXT, original TEXT, doc TEXT, time INTEGER);
      CREATE TABLE IF NOT EXISTS recycle_bindings(token TEXT PRIMARY KEY, pathKey TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS recycle_restore_attempts(token TEXT PRIMARY KEY, pathKey TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS recycle_trash_attempts(token TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS library_settings(id INTEGER PRIMARY KEY, revision INTEGER, value TEXT);
      CREATE TABLE IF NOT EXISTS drafts (
        doc TEXT, branch TEXT, text TEXT, baseText TEXT, baseRev TEXT,
        editSeq INTEGER, updatedAt INTEGER,
        kind TEXT NOT NULL DEFAULT 'draft' CHECK(kind IN ('draft','recovery')),
        PRIMARY KEY(doc,branch)
      );
      CREATE TABLE IF NOT EXISTS draft_revisions(doc TEXT PRIMARY KEY,revision INTEGER NOT NULL);
      ${['INSERT','UPDATE','DELETE'].map(op => `
        CREATE TRIGGER IF NOT EXISTS draft_revision_${op} AFTER ${op} ON drafts BEGIN
          INSERT INTO draft_revisions VALUES(${op === 'DELETE' ? 'OLD' : 'NEW'}.doc,1)
          ON CONFLICT(doc) DO UPDATE SET revision=revision+1;
        END;`).join('')}
      CREATE TABLE IF NOT EXISTS saved_sequences (
        doc TEXT, branch TEXT, editSeq INTEGER, updatedAt INTEGER, PRIMARY KEY(doc,branch)
      );
      CREATE TABLE IF NOT EXISTS versions (
        version TEXT PRIMARY KEY, doc TEXT, object TEXT, time INTEGER, size INTEGER
      );
      CREATE INDEX IF NOT EXISTS versions_document ON versions(doc, time DESC);
      CREATE TABLE IF NOT EXISTS object_cleanup_queue(object TEXT PRIMARY KEY NOT NULL);
      CREATE TABLE IF NOT EXISTS operations (
        requestId TEXT PRIMARY KEY, doc TEXT, fingerprint TEXT, pending TEXT, result TEXT, time INTEGER
      );
      CREATE UNIQUE INDEX IF NOT EXISTS one_writer ON operations(doc) WHERE pending IS NOT NULL;
    `);
    for(const row of db.prepare('SELECT doc,enabled,revision FROM document_edit_protection').all())
      this.editProtection.set(String(row.doc),{enabled:Number(row.enabled)===1,revision:Number(row.revision)});
    // A branch has one immutable kind for its entire life, including after
    // deletion/save. Keep just its metadata, not a second copy of the text.
    // Do not add a column to saved_sequences: older binaries insert its four
    // fields positionally, and a direct branch may first save without ever
    // having created a recovery record.
    this.transaction(() => {
      const legacy = !db.prepare('PRAGMA table_info(drafts)').all().some(row=>row.name==='kind');
      if(legacy)db.exec("ALTER TABLE drafts ADD COLUMN kind TEXT NOT NULL DEFAULT 'draft' CHECK(kind IN ('draft','recovery'))");
      db.exec(`
        CREATE TABLE IF NOT EXISTS draft_branch_kinds (
          doc TEXT, branch TEXT, kind TEXT NOT NULL CHECK(kind IN ('draft','recovery')),
          PRIMARY KEY(doc,branch)
        );
        INSERT OR IGNORE INTO draft_branch_kinds(doc,branch,kind) SELECT doc,branch,kind FROM drafts;
      `);
      // These old watermarks predate recovery kinds. Normal draft branches
      // must remain normal even if their last record was already consumed.
      if(legacy)db.exec("INSERT OR IGNORE INTO draft_branch_kinds(doc,branch,kind) SELECT doc,branch,'draft' FROM saved_sequences");
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS draft_kind_check_insert BEFORE INSERT ON drafts
          WHEN EXISTS(SELECT 1 FROM draft_branch_kinds WHERE doc=NEW.doc AND branch=NEW.branch AND kind<>NEW.kind)
          BEGIN SELECT RAISE(ABORT,'draft branch kind changed'); END;
        CREATE TRIGGER IF NOT EXISTS draft_kind_check_update BEFORE UPDATE OF kind ON drafts
          WHEN OLD.kind<>NEW.kind
          BEGIN SELECT RAISE(ABORT,'draft branch kind changed'); END;
        CREATE TRIGGER IF NOT EXISTS draft_kind_remember AFTER INSERT ON drafts BEGIN
          INSERT OR IGNORE INTO draft_branch_kinds(doc,branch,kind) VALUES(NEW.doc,NEW.branch,NEW.kind);
        END;
      `);
    });
    // Additive migration: legacy witnesses cannot establish a birth time.
    const witnessColumns=new Set(db.prepare('PRAGMA table_info(document_path_witnesses)').all().map(r=>String(r.name)));
    if(!witnessColumns.has('birthtimeNs'))db.exec('ALTER TABLE document_path_witnesses ADD COLUMN birthtimeNs TEXT');
    if(!witnessColumns.has('detached'))db.exec('ALTER TABLE document_path_witnesses ADD COLUMN detached INTEGER NOT NULL DEFAULT 0');
    for(const raw of db.prepare('SELECT * FROM generated_directory_indexes').all()){
      const row=raw as unknown as GeneratedIndexBinding;
      this.generatedIndexDocs.set(row.docId,row);
      if(row.active)this.generatedByFolder.set(row.folderId,row);
    }
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='directory_pages'").get()) {
      for (const row of db.prepare('SELECT docId,rootId,folderId FROM directory_pages').all()) {
        if (typeof row.docId === 'string' && typeof row.rootId === 'string' && typeof row.folderId === 'string')
          this.legacyPrivateDirectoryDocs.set(row.docId,{rootId:row.rootId,folderId:row.folderId});
      }
    }
    db.prepare('DELETE FROM operations WHERE pending IS NULL AND time < ?').run(Date.now() - 30 * 86400000);
    db.prepare('DELETE FROM saved_sequences WHERE updatedAt < ?').run(Date.now() - 30 * 86400000);
    for (const item of this.pending()) this.blocked.add(item.doc);
  }

  close() { this.db.close(); }

  aliases() {
    return new Map(this.db.prepare('SELECT * FROM document_aliases').all().map(r=>[String(r.pathKey),String(r.doc)]));
  }
  pathConflicts(): PathConflict[] {
    return this.db.prepare('SELECT * FROM document_path_conflicts').all().map(r=>({
      pathKey:String(r.pathKey),docId:String(r.docId),rootId:String(r.rootId),paths:JSON.parse(String(r.paths)) as string[],
    }));
  }
  recordPathConflict(row: PathConflict) {
    this.db.prepare('INSERT OR IGNORE INTO document_path_conflicts VALUES(?,?,?,?)').run(row.pathKey,row.docId,row.rootId,JSON.stringify(row.paths));
  }
  pathWitnesses() {
    return new Map(this.db.prepare('SELECT * FROM document_path_witnesses').all().map(r=>{
      const row={docId:String(r.docId),pathKey:String(r.pathKey),filename:String(r.filename),fileIdentity:String(r.fileIdentity),birthtimeNs:r.birthtimeNs==null?undefined:String(r.birthtimeNs),detached:Number(r.detached) as 0|1|2};
      return [row.docId,row] as const;
    }));
  }
  recordPathWitness(row: PathWitness) {
    this.db.prepare('INSERT OR REPLACE INTO document_path_witnesses(docId,pathKey,filename,fileIdentity,birthtimeNs,detached) VALUES(?,?,?,?,?,?)')
      .run(row.docId,row.pathKey,row.filename,row.fileIdentity,row.birthtimeNs??null,row.detached??0);
  }
  // Separate a disappeared document's durable private state from any future
  // occupant of its old path. The witness permits later proven relocation.
  detachWitness(row:PathWitness,ambiguous=false) {
    return this.transaction(()=>{
      const current=this.db.prepare('SELECT doc FROM document_aliases WHERE pathKey=?').get(row.pathKey)?.doc??row.pathKey;
      if(current!==row.docId || this.blocked.has(row.docId))return undefined;
      const next=randomUUID().replaceAll('-','');
      this.assignAlias(row.pathKey,next);
      this.recordPathWitness({...row,detached:ambiguous?2:1});
      return next;
    });
  }
  relocateWitness(prior:PathWitness,next:PathWitness,destinationId:string) {
    return this.transaction(()=>{
      const old=this.db.prepare('SELECT doc FROM document_aliases WHERE pathKey=?').get(prior.pathKey)?.doc??prior.pathKey;
      const dest=this.db.prepare('SELECT doc FROM document_aliases WHERE pathKey=?').get(next.pathKey)?.doc??next.pathKey;
      if(dest!==destinationId || this.blocked.has(prior.docId) || prior.detached===2 ||
         (prior.detached ? old===prior.docId || !!this.db.prepare('SELECT 1 FROM document_aliases WHERE doc=? LIMIT 1').get(prior.docId) : old!==prior.docId))return undefined;
      if(this.db.prepare('SELECT 1 FROM document_path_witnesses WHERE docId=?').get(destinationId) ||
         this.editProtection.has(destinationId) ||
         this.db.prepare('SELECT 1 FROM drafts WHERE doc=? LIMIT 1').get(destinationId) ||
         this.db.prepare('SELECT 1 FROM versions WHERE doc=? LIMIT 1').get(destinationId) ||
         this.db.prepare('SELECT 1 FROM recycle WHERE doc=? LIMIT 1').get(destinationId) ||
         this.blocked.has(destinationId))return undefined;
      const prefs=this.preferences();
      if(prefs?.favorites.includes(destinationId)||prefs?.tabs.includes(destinationId))return undefined;
      const replacement=prior.detached?String(old):randomUUID().replaceAll('-','');
      if(!prior.detached)this.assignAlias(prior.pathKey,replacement);
      this.assignAlias(next.pathKey,prior.docId);
      this.recordPathWitness({...next,detached:0});
      return replacement;
    });
  }
  orphanDraftList(doc:string) {
    return this.db.prepare('SELECT branch,updatedAt,kind FROM drafts WHERE doc=? ORDER BY updatedAt DESC').all(doc);
  }
  orphanDraftText(doc:string,branch:string) {
    return this.db.prepare('SELECT text,kind FROM drafts WHERE doc=? AND branch=?').get(doc,branch) as {text:string;kind:DraftKind}|undefined;
  }
  moveIdentities(pairs: {from:string;to:string;doc:string;legacyToken?:string}[], renamed?: RenamedTree) {
    return this.transaction(()=>{
      const assign=this.db.prepare('INSERT OR REPLACE INTO document_aliases VALUES(?,?)');
      for(const pair of pairs) {
        if (pair.legacyToken) this.bindLegacyRecycle(pair.legacyToken, pair.from);
        assign.run(pair.to,pair.doc);
        assign.run(pair.from,randomUUID().replaceAll('-',''));
      }
      if (!renamed) return;
      const current: LibraryPrefs | null = this.preferences();
      if (!current) return;
      const order = renameTreeOrder(current.order,renamed);
      const pinned = current.pinned === null ? null : renameTreeOrder(current.pinned,renamed);
      if (order === current.order && pinned === current.pinned) return;
      const {revision,...value} = current;
      this.db.prepare('UPDATE library_settings SET revision=?,value=? WHERE id=1')
        .run(revision+1, JSON.stringify({...value,order,pinned}));
      return revision+1;
    });
  }
  recycled() {
    return this.db.prepare(`SELECT r.*,b.pathKey,a.pathKey AS restoreKey,t.token IS NOT NULL AS trashPending
      FROM recycle r LEFT JOIN recycle_bindings b USING(token) LEFT JOIN recycle_restore_attempts a USING(token)
      LEFT JOIN recycle_trash_attempts t USING(token) ORDER BY r.time DESC`)
      .all() as unknown as RecycleEntry[];
  }
  private insertRecycleBinding(token: string, pathKey: string) {
    this.db.prepare('INSERT INTO recycle_bindings VALUES(?,?)').run(token,pathKey);
  }
  private bindLegacyRecycle(token: string, pathKey: string) {
    // Explicitly moving a legacy occupant may bind the proven original slot,
    // never its history. The alias check retains the original root witness.
    const row = this.db.prepare('SELECT doc FROM recycle WHERE token=?').get(token);
    const alias = this.db.prepare('SELECT doc FROM document_aliases WHERE pathKey=?').get(pathKey);
    if (!row || row.doc !== (alias?.doc ?? pathKey)) {
      fail(409, 'IDENTITY', '原路径身份与回收记录不一致，请先核对。');
    }
    this.insertRecycleBinding(token,pathKey);
  }
  private assignAlias(pathKey: string, doc: string) {
    this.db.prepare('INSERT OR REPLACE INTO document_aliases VALUES(?,?)').run(pathKey,doc);
  }
  beginRestore(token: string, pathKey: string) {
    this.db.prepare('INSERT OR IGNORE INTO recycle_restore_attempts VALUES(?,?)').run(token,pathKey);
  }
  clearRestore(token: string) {
    this.db.prepare('DELETE FROM recycle_restore_attempts WHERE token=?').run(token);
  }
  finishRecycle(token: string) {
    this.db.prepare('DELETE FROM recycle_trash_attempts WHERE token=?').run(token);
  }
  private forgetRecycle(token: string) {
    this.clearRestore(token);
    this.finishRecycle(token);
    this.db.prepare('DELETE FROM recycle_bindings WHERE token=?').run(token);
    this.db.prepare('DELETE FROM recycle WHERE token=?').run(token);
  }
  recycle(token: string, root: string, original: string, doc: string, pathKey: string, legacyToken?: string) {
    return this.transaction(()=>{
      const previous = this.db.prepare('SELECT doc FROM document_aliases WHERE pathKey=?').get(pathKey)?.doc as string | undefined;
      if (legacyToken) this.bindLegacyRecycle(legacyToken,pathKey);
      this.db.prepare('INSERT INTO recycle VALUES(?,?,?,?,?)').run(token,root,original,doc,Date.now());
      this.insertRecycleBinding(token,pathKey);
      this.db.prepare('INSERT INTO recycle_trash_attempts VALUES(?)').run(token);
      this.assignAlias(pathKey,randomUUID().replaceAll('-',''));
      return previous;
    });
  }
  cancelRecycle(token: string, pathKey: string, previous: string | undefined, legacyToken?: string) {
    this.transaction(()=>{
      if (previous === undefined) this.db.prepare('DELETE FROM document_aliases WHERE pathKey=?').run(pathKey);
      else this.assignAlias(pathKey,previous);
      if (legacyToken) this.db.prepare('DELETE FROM recycle_bindings WHERE token=?').run(legacyToken);
      this.forgetRecycle(token);
    });
  }
  restoreRecycle(entry: RecycleEntry, pathKey: string) {
    this.transaction(()=>{
      this.assignAlias(pathKey,entry.doc);
      this.forgetRecycle(entry.token);
    });
  }
  preferences() {
    const row = this.db.prepare('SELECT revision,value FROM library_settings WHERE id=1').get();
    return row ? { ...JSON.parse(String(row.value)), revision: Number(row.revision) } : null;
  }

  updatePreferences(revision: number, value: object) {
    if (!this.writable) fail(507, 'READ_ONLY', '工作区设置不可写');
    return this.transaction(() => {
      const current = this.preferences();
      if ((current?.revision ?? 0) !== revision) fail(409,'STALE_PREFS','其他页面已更新工作区，请重试。');
      this.db.prepare('INSERT OR REPLACE INTO library_settings VALUES(1,?,?)').run(revision+1, JSON.stringify(value));
      return { ...value, revision: revision+1 };
    });
  }

  draftSummary() {
    return this.db.prepare(`SELECT doc,count(*) AS count,max(updatedAt) AS modified,
      sum(kind='draft') AS draftCount,sum(kind='recovery') AS recoveryCount
      FROM drafts GROUP BY doc ORDER BY modified DESC`).all();
  }
  usage() {
    const count = (sql:string) => this.db.prepare(sql).get();
    const totals = count(`SELECT count(*) AS count,coalesce(sum(bytes),0) AS bytes,
      coalesce(sum(kind='recovery'),0) AS recoveryCount,
      coalesce(sum(CASE WHEN kind='recovery' THEN bytes ELSE 0 END),0) AS recoveryBytes
      FROM (SELECT kind,length(cast(text as blob))+length(cast(baseText as blob)) AS bytes FROM drafts)`)!;
    const drafts={count:Number(totals.count),bytes:Number(totals.bytes)};
    const recovery={count:Number(totals.recoveryCount),bytes:Number(totals.recoveryBytes)};
    return {
      versions: count('SELECT count(*) AS count,coalesce(sum(size),0) AS bytes FROM versions'),
      // Retain the meaning of the old aggregate while exposing both kinds.
      drafts,
      normalDrafts:{count:drafts.count-recovery.count,bytes:drafts.bytes-recovery.bytes},
      recovery,
      recycleCount: count('SELECT count(*) AS count FROM recycle')?.count ?? 0,
      pending: this.blocked.size,
      database: count('SELECT page_count*page_size AS bytes FROM pragma_page_count,pragma_page_size')?.bytes
    };
  }

  changeStamp(doc: string) {
    return this.db.prepare('SELECT revision FROM draft_revisions WHERE doc=?').get(doc)?.revision ?? 0;
  }

  private transaction<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  hasDraftCheckpoint(doc:string,branch:string,editSeq:number,baseRev:string) {
    return !!this.db.prepare('SELECT 1 FROM drafts WHERE doc=? AND branch=? AND editSeq=? AND baseRev=?')
      .get(doc,branch,editSeq,baseRev);
  }

  drafts(doc: string): Draft[] {
    return this.db.prepare('SELECT branch,text,baseText,baseRev,editSeq,updatedAt,kind FROM drafts WHERE doc=? ORDER BY updatedAt DESC')
      .all(doc) as unknown as Draft[];
  }

  putDraft(doc: string, branch: string, draft: DraftWrite): DraftResult {
    if (!this.writable) fail(507, 'READ_ONLY', '状态库无法写入，草稿未持久化');
    return this.transaction<DraftResult>(() => {
      const kind = draft.kind ?? 'draft';
      const known = this.db.prepare('SELECT kind FROM draft_branch_kinds WHERE doc=? AND branch=?').get(doc,branch);
      if (known && known.kind !== kind)
        fail(409, 'DRAFT_KIND_CHANGED', '草稿或恢复分支的类型已确定，请使用新的分支。');
      const floor = this.db.prepare('SELECT editSeq FROM saved_sequences WHERE doc=? AND branch=?').get(doc, branch);
      const old = this.db.prepare('SELECT * FROM drafts WHERE doc=? AND branch=?').get(doc, branch);
      const editSeq = Math.max(Number(floor?.editSeq ?? -1), Number(old?.editSeq ?? -1));
      const updatedAt = Date.now();
      if (draft.editSeq < editSeq || draft.editSeq <= Number(floor?.editSeq ?? -1))
        return { saved: false, status: 'stale', editSeq, updatedAt };
      if (old && draft.editSeq === editSeq) {
        const same = old.text === draft.text && old.baseRev === draft.baseRev && old.baseText === draft.baseText;
        return { saved: same, status: same ? 'unchanged' : 'conflict', editSeq, updatedAt: Number(old.updatedAt) };
      }
      this.db.prepare('INSERT OR REPLACE INTO drafts(doc,branch,text,baseText,baseRev,editSeq,updatedAt,kind) VALUES(?,?,?,?,?,?,?,?)')
        .run(doc,branch,draft.text,draft.baseText,draft.baseRev,draft.editSeq,updatedAt,kind);
      return { saved: true, status: 'updated', editSeq: draft.editSeq, updatedAt };
    });
  }

  deleteDraft(doc: string, branch: string, seq?: number, exact = false) {
    if (!this.writable) fail(507, 'READ_ONLY', '状态库无法写入');
    this.transaction(() => {
      const row = this.db.prepare('SELECT editSeq FROM drafts WHERE doc=? AND branch=?').get(doc, branch);
      const limit = seq ?? Number(row?.editSeq ?? -1);
      if ((exact && row?.editSeq !== seq) || (row && Number(row.editSeq) > limit))
        fail(409, 'DRAFT_CHANGED', '草稿已更新，请重新核对。');
      if (limit < 0) return;
      this.db.prepare('DELETE FROM drafts WHERE doc=? AND branch=?').run(doc, branch);
      this.db.prepare(`INSERT INTO saved_sequences VALUES(?,?,?,?)
        ON CONFLICT(doc,branch) DO UPDATE SET editSeq=max(editSeq,excluded.editSeq),updatedAt=excluded.updatedAt`)
        .run(doc,branch,limit,Date.now());
    });
  }

  overVersionLimit(doc: string) {
    return !!this.db.prepare('SELECT 1 FROM versions WHERE doc=? AND doc NOT IN (SELECT docId FROM document_path_conflicts) LIMIT 1 OFFSET ?').get(doc,this.limits.maxVersions);
  }

  history(doc: string) {
    return this.db.prepare('SELECT version,time,size FROM versions WHERE doc=? ORDER BY time DESC,rowid DESC')
      .all(doc) as unknown as Array<{ version: string; time: number; size: number }>;
  }

  private filename(key: string) {
    if (!/^[0-9a-f]{64}$/.test(key)) fail(500, 'BAD_OBJECT', '版本对象标识错误');
    return path.join(this.objects, key.slice(0, 2), key);
  }

  async object(key: string) {
    const bytes = await readFile(this.filename(key));
    if (hash(bytes) !== key) fail(500, 'BAD_OBJECT', '版本副本校验失败，已停止操作');
    return bytes;
  }

  async version(doc: string, version: string) {
    const row = this.db.prepare('SELECT object FROM versions WHERE doc=? AND version=?').get(doc, version);
    if (!row) fail(404, 'NO_VERSION', '未找到该版本');
    const bytes = await this.object(String(row.object));
    return { text: decode(bytes).text, bytes };
  }

  async snapshot(bytes: Buffer) {
    const key = hash(bytes);
    const file = this.filename(key);
    try {
      await this.object(key);
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.' + randomUUID() + '.part';
    await durableCreate(tmp, bytes);
    try {
      await rename(tmp, file);
    } catch (error) {
      // durableCreate succeeded, so this staging file belongs to this call.
      await unlink(tmp).catch(() => {});
      throw error;
    }
    await this.object(key);
    return key;
  }

  operation(requestId: string, fingerprint?: string) {
    const row = this.db.prepare('SELECT fingerprint,result,doc FROM operations WHERE requestId=?').get(requestId);
    if (!row) return;
    if (fingerprint && row.fingerprint !== fingerprint) fail(409, 'IDEMPOTENCY', '请求标识已用于其他内容');
    const result = row.result ? JSON.parse(String(row.result)) as Result & { conflict?: boolean } : undefined;
    if (result?.conflict) fail(409, 'CONFLICT', '替换时检测到外部修改，已保留版本，请查看历史');
    return { doc: String(row.doc), result };
  }

  pending(): Pending[] {
    return this.db.prepare('SELECT pending FROM operations WHERE pending IS NOT NULL').all()
      .map(row => JSON.parse(String(row.pending)) as Pending);
  }

  prepare(p: Pending) {
    this.db.prepare('INSERT INTO operations(requestId,doc,fingerprint,pending,time) VALUES(?,?,?,?,?)')
      .run(p.requestId, p.doc, p.fingerprint, JSON.stringify(p), p.time);
    this.blocked.add(p.doc);
  }

  cancel(p: Pending) {
    this.db.prepare('DELETE FROM operations WHERE requestId=? AND pending IS NOT NULL').run(p.requestId);
    this.blocked.delete(p.doc);
  }

  record(doc: string, key: string, size: number, time = Date.now()) {
    this.db.prepare('INSERT INTO versions(version,doc,object,time,size) VALUES(?,?,?,?,?)')
      .run(randomUUID(), doc, key, time, size);
  }

  finish(doc: string, opts: Submission, fingerprint: string, result: Result, pending?: Pending, preserveDraft = false,
    additional: ReadonlyArray<{ key: string; size: number }> = [], unchangedDraftText?:string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if(unchangedDraftText!==undefined){
        const row=this.db.prepare('SELECT editSeq,text FROM drafts WHERE doc=? AND branch=?').get(doc,opts.branch);
        // An explicit strict no-op consumes only the reviewed record, not
        // an older/different draft just because the original bytes matched.
        // A subsequently advanced branch remains protected by the existing
        // deletion ceiling; absence is an idempotently completed cleanup.
        if(row&&Number(row.editSeq)<=opts.editSeq&&
           (Number(row.editSeq)!==opts.editSeq||row.text!==unchangedDraftText))
          fail(409,'CONFLICT','已选择的草稿版本发生变化，未清理草稿。');
      }
      if (pending) {
        this.record(doc, pending.previous, pending.size, pending.time);
        for (const { key, size } of additional) this.record(doc, key, size, pending.time);
        this.db.prepare('UPDATE operations SET pending=NULL,result=? WHERE requestId=?')
          .run(JSON.stringify(preserveDraft ? { ...result, conflict: true } : result), opts.requestId);
      } else {
        this.db.prepare('INSERT INTO operations(requestId,doc,fingerprint,result,time) VALUES(?,?,?,?,?)')
          .run(opts.requestId, doc, fingerprint, JSON.stringify(result), Date.now());
      }
      if (!preserveDraft) {
        this.db.prepare('DELETE FROM drafts WHERE doc=? AND branch=? AND editSeq<=?')
          .run(doc, opts.branch, opts.editSeq);
        this.db.prepare(`
          INSERT INTO saved_sequences VALUES(?,?,?,?)
          ON CONFLICT(doc,branch) DO UPDATE SET editSeq=max(editSeq,excluded.editSeq), updatedAt=excluded.updatedAt
        `).run(doc, opts.branch, opts.editSeq, Date.now());
      }
      this.db.exec('COMMIT');
      this.blocked.delete(doc);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Only retry explicit candidates from earlier writes, never scan the object tree.
  // Call under the save queue, before snapshot staging or after recovery.
  async retryObjectCleanup() {
    const rows = this.db.prepare('SELECT object FROM object_cleanup_queue ORDER BY rowid LIMIT 16').all();
    if (!rows.length) return;
    const pinned = new Set(this.pending().flatMap(p => [p.previous, p.candidate]));
    // Check at most one pass over version metadata for the whole retry batch.
    const keys = rows.map(row => String(row.object));
    const placeholders = keys.map(() => '?').join(',');
    const used = new Set(this.db.prepare('SELECT DISTINCT object FROM versions WHERE object IN (' + placeholders + ')')
      .all(...keys).map(row => String(row.object)));
    const done = this.db.prepare('DELETE FROM object_cleanup_queue WHERE object=?');
    // Rotate blocked work to the back so one Windows reader cannot starve later objects.
    const later = this.db.prepare('INSERT OR REPLACE INTO object_cleanup_queue(object) VALUES(?)');
    for (const key of keys) {
      if (pinned.has(key)) { later.run(key); continue; }
      if (used.has(key) || await this.tryUnlinkObject(key)) done.run(key);
      else later.run(key);
    }
  }

  private async tryUnlinkObject(key: string) {
    const file = this.filename(key);
    try { await unlink(file); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
  }

  // Called only with the save queue held. A staged object is not a historical
  // version unless explicitly recorded, and a pending write can still need it.
  async discardUnused(...keys: string[]) {
    const candidates = new Set(keys);
    for (const p of this.pending()) {
      candidates.delete(p.previous);
      candidates.delete(p.candidate);
    }
    const used = this.db.prepare('SELECT 1 FROM versions WHERE object=? LIMIT 1');
    for (const key of candidates) {
      if (!used.get(key) && !await this.tryUnlinkObject(key))
        this.db.prepare('INSERT OR IGNORE INTO object_cleanup_queue(object) VALUES(?)').run(key);
    }
  }

  // Called under the same single-writer queue as prepare and finish. Keep the
  // newest snapshot per document and every object pinned by a pending commit.
  async prune() {
    await this.retryObjectCleanup();
    const { maxVersions, maxDays, maxTotalMiB } = this.limits;
    const oldest = Date.now() - maxDays * 86400000;
    // Counting shared blobs more than once gives a conservative upper bound:
    // skip ranking only when all limits are certainly met.
    // Quarantined history is intentionally preserved outside the ordinary
    // retention budget. It must neither trigger repeated rankings nor evict
    // unrelated ordinary versions. Keep the conservative fast-path estimate.
    const protectedIds='SELECT docId FROM document_path_conflicts UNION SELECT docId FROM document_path_witnesses WHERE detached<>0';
    const eligible = 'doc NOT IN ('+protectedIds+')';
    const usage = this.db.prepare('SELECT min(time) AS oldest, total(size) AS bytes FROM versions WHERE '+eligible).get()!;
    if (usage.oldest === null ||
        (Number(usage.oldest) >= oldest && Number(usage.bytes) <= maxTotalMiB * 1048576 &&
         !this.db.prepare('SELECT 1 FROM versions WHERE '+eligible+' GROUP BY doc HAVING count(*) > ? LIMIT 1').get(maxVersions))) return;
    const rows = this.db.prepare(`
      SELECT doc,version,object,time,size,ROW_NUMBER() OVER(PARTITION BY doc ORDER BY time DESC,rowid DESC) AS position
      FROM versions WHERE ${eligible} ORDER BY time ASC,rowid ASC
    `).all();
    const references = new Map<string, number>();
    let total = 0;
    for (const row of rows) {
      const key = String(row.object);
      if (!references.has(key)) total += Number(row.size);
      references.set(key, (references.get(key) ?? 0) + 1);
    }
    const pinned = new Set(this.pending().flatMap(p => [p.previous, p.candidate]));
    // A version removed from the ordinary budget may share its object with
    // a quarantined version. Never unlink that still-referenced object.
    const protectedObjects=new Set(this.db.prepare('SELECT DISTINCT object FROM versions WHERE doc IN ('+protectedIds+')').all().map(r=>String(r.object)));
    const drop = this.db.prepare('DELETE FROM versions WHERE version=?');
    const mark = this.db.prepare('INSERT OR IGNORE INTO object_cleanup_queue(object) VALUES(?)');
    const done = this.db.prepare('DELETE FROM object_cleanup_queue WHERE object=?');
    for (const row of rows) {
      const key = String(row.object);
      if (row.position === 1 || pinned.has(key)) continue;
      if (Number(row.position) <= maxVersions && Number(row.time) >= oldest && total <= maxTotalMiB * 1048576) continue;
      const count = references.get(key)! - 1;
      references.set(key, count);
      if (count === 0) total -= Number(row.size);
      if (count === 0 && !protectedObjects.has(key)) {
        // Persist the cleanup intent in the same transaction that drops the last
        // row: an NTFS lock or a process exit must not orphan the physical blob.
        this.transaction(() => { drop.run(row.version!); mark.run(key); });
        if (await this.tryUnlinkObject(key)) done.run(key);
      } else drop.run(row.version!);
    }
  }
}
