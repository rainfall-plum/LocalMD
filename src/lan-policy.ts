import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { link, lstat, readFile, unlink } from 'node:fs/promises';
import { Document, isSeq, parseDocument } from 'yaml';
import { checkRoot, durableCreate, fail, hash, norm, replaceExisting, stableRead, validName } from './storage/files.js';

export type ShareRef = Readonly<{ root: string; path: string }>;
export type SharePolicy = Readonly<{
  version: 1; enabled: boolean;
  files: readonly ShareRef[]; folders: readonly ShareRef[]; excludeFiles: readonly ShareRef[];
}>;
const lists = ['files', 'folders', 'excludeFiles'] as const;
type List = typeof lists[number];
const empty: SharePolicy = Object.freeze({
  version: 1, enabled: false, files: Object.freeze([]), folders: Object.freeze([]), excludeFiles: Object.freeze([]),
});
const maxBytes = 1024 * 1024;
const invalid = () => fail(422, 'INVALID_LAN_POLICY', '局域网共享清单无效。请检查版本、开关和三项名单；已停止对访客提供文档。');
const changed = () => fail(409, 'LAN_POLICY_CHANGED', '共享清单已被其他程序修改。请刷新后重试。');
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';
const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

function relative(value: unknown, folder: boolean): string | undefined {
  if (typeof value !== 'string' || !value.length || value.length > 32767) return;
  if (folder && value === '.') return '.';
  const parts = value.replaceAll('\\', '/').split('/');
  if (parts.some(part => !validName(part) || part.length > 255)) return;
  if (!folder && !/\.(?:md|markdown)$/i.test(parts.at(-1)!)) return;
  return parts.join('/');
}
const validRoot = (v: unknown): v is string => typeof v === 'string' && /^[\p{L}\d_-]{1,64}$/u.test(v);
// A grant must not use the broad legacy Unicode fold: NTFS can contain
// both K and the Kelvin sign, or dotted-I and i+combining dot.
const grantPath=(p:string)=>process.platform==='win32'?p.replace(/[A-Z]/g,c=>c.toLowerCase()):p;
const key = (r: string, p: string) => r + '\0' + grantPath(p);
// Existing exclusions stay conservative; never reinterpret a denied path
// as allowed merely because the grant comparator became narrower.
const denyKey=(r:string,p:string)=>r+'\0'+norm(p);

function validate(value: unknown): SharePolicy {
  if (!isMap(value) || Object.keys(value).length !== 5 || value.version !== 1 || typeof value.enabled !== 'boolean') return invalid();
  const normalized = (name: List) => {
    const array = value[name];
    if (!Array.isArray(array) || array.length > 10000) return invalid();
    return Object.freeze(array.map((entry: unknown) => {
      if (!isMap(entry) || Object.keys(entry).length !== 2 || !validRoot(entry.root)) return invalid();
      const p = relative(entry.path, name === 'folders');
      if (!p) return invalid();
      return Object.freeze({ root: entry.root, path: p });
    }));
  };
  return Object.freeze({ version: 1, enabled: value.enabled, files: normalized('files'), folders: normalized('folders'), excludeFiles: normalized('excludeFiles') });
}

function parse(bytes: Buffer) {
  try {
    const yaml = parseDocument(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { uniqueKeys: true });
    if (yaml.errors.length || yaml.warnings.length) return invalid();
    const value = validate(yaml.toJS({ maxAliasCount: 0 }));
    return { yaml, value };
  } catch { return invalid(); }
}

type Index = Record<List, Set<string>>;
const indices = new WeakMap<SharePolicy, Index>();
function index(value: SharePolicy): Index {
  let ix = indices.get(value);
  if (!ix) {
    const make = (name: List) => new Set(value[name].map(ref => key(ref.root, ref.path)));
    ix = { files: make('files'), folders: make('folders'), excludeFiles:new Set(value.excludeFiles.map(ref=>denyKey(ref.root,ref.path))) };
    // Only cache snapshots produced by this store; a caller-provided object can be mutable.
    if (Object.isFrozen(value) && lists.every(n => Object.isFrozen(value[n]))) indices.set(value, ix);
  }
  return ix;
}
function covered(folders: Set<string>, root: string, p: string) {
  if (folders.has(key(root, '.'))) return true;
  let i = p.indexOf('/');
  while (i >= 0) {
    if (folders.has(key(root, p.slice(0, i)))) return true;
    i = p.indexOf('/', i + 1);
  }
  return false;
}

/** Membership only: owner can prepare shares while off. Guest requests must independently require enabled. */
export function allows(value: SharePolicy, root: string, filename: string): boolean {
  const p = relative(filename, false);
  if (!validRoot(root) || !p) return false;
  const ix = index(value), id = key(root, p);
  return !ix.excludeFiles.has(denyKey(root,p)) && (ix.files.has(id) || covered(ix.folders, root, p));
}

/** Scope of a folder rule; file exceptions always take precedence in allows(). */
export function folderState(value: SharePolicy, root: string, folder: string) {
  const p = relative(folder, true);
  if (!validRoot(root) || !p) return invalid();
  const folders = index(value).folders;
  const explicit = folders.has(key(root, p));
  const inherited = p !== '.' && covered(folders, root, p);
  return { shared: explicit || inherited, explicit, inherited };
}

const queues = new Map<string, Promise<unknown>>();
const refreshAfterMs = 2000;
const sameStamp = (a:BigIntStats,b:BigIntStats) =>
  a.ino !== 0n && a.ino === b.ino && a.dev === b.dev && a.size === b.size &&
  a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs &&
  a.mode === b.mode && a.nlink === b.nlink;
export class LanPolicy {
  readonly file: string;
  private readonly parent: string;
  private cached?: { bytes: Buffer; value: SharePolicy; stamp: BigIntStats; readAt: number };
  constructor(file: string, private readonly now = () => performance.now()) {
    if (!path.isAbsolute(file) || !validName(path.basename(file)) || !/\.ya?ml$/i.test(file)) {
      fail(422, 'INVALID_LAN_PATH', '共享清单需要指向本机 YAML 文件。');
    }
    this.file = path.resolve(file);
    this.parent = path.dirname(this.file);
  }
  private async disk() {
    try {
      const result = await stableRead(this.parent, this.file, maxBytes + 1);
      if (result.large || result.bytes.length > maxBytes) return invalid();
      return result;
    } catch (e) { if (!missing(e)) throw e; return undefined; }
  }
  private async bytes(): Promise<Buffer | undefined> { return (await this.disk())?.bytes; }
  private async stamp() {
    try {
      // The parent must still be the real directory, and the pathname must still
      // name a regular file with one link. Metadata alone cannot relax those checks.
      await checkRoot(this.parent);
      const entry = await lstat(this.file, { bigint: true });
      if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1n || entry.size > BigInt(maxBytes)) return invalid();
      return entry;
    } catch (e) { if (!missing(e)) throw e; return undefined; }
  }
  async read(): Promise<SharePolicy> {
    // Never expose the transitional file while an in-process compare-and-replace is underway.
    await queues.get(norm(this.file))?.catch(() => {});
    const cached = this.cached;
    // Measure age from the beginning of the check, not successful completion:
    // a slow read must not extend the freshness window.
    const started = this.now();
    try {
      if (cached && started - cached.readAt < refreshAfterMs) {
        const stamp = await this.stamp();
        if (!stamp) { this.cached = undefined; return empty; }
        if (sameStamp(stamp, cached.stamp)) return cached.value;
      }
      // Normal saves/atomic replacement invalidate the cache immediately by
      // metadata. A periodic verified read also covers tools which preserve it.
      const live = await this.disk();
      if (!live) { this.cached = undefined; return empty; }
      const value = cached?.bytes.equals(live.bytes) ? cached.value : parse(live.bytes).value;
      this.cached = { bytes: live.bytes, value, stamp: live.stat, readAt: started };
      return value;
    } catch (error) {
      this.cached = undefined;
      throw error;
    }
  }
  private async mutate(change: (yaml: Document, value: SharePolicy) => boolean): Promise<SharePolicy> {
    const pathKey = norm(this.file);
    const update = async () => {
      this.cached = undefined;
      const before = await this.bytes();
      const { yaml, value } = before ? parse(before) : { yaml: new Document(empty), value: empty };
      if (!change(yaml, value)) return value;
      const next = validate(yaml.toJS({ maxAliasCount: 0 }));
      let text = yaml.toString({ lineWidth: 0 });
      if (before?.includes(Buffer.from('\r\n'))) text = text.replace(/\r?\n/g, '\r\n');
      if (before?.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) text = '\uFEFF' + text;
      const bytes = Buffer.from(text);
      if (bytes.length > maxBytes) return invalid();
      const parent = path.dirname(this.file);
      await checkRoot(parent);
      const token = '.localmd-lan-' + randomUUID();
      const tmp = path.join(parent, token + '.tmp'), displaced = path.join(parent, token + '.bak');
      await durableCreate(tmp, bytes);
      try {
        const live = await this.bytes();
        if (before ? !live?.equals(before) : live !== undefined) return changed();
        if (!before) {
          // Atomic create-if-absent: do not overwrite a manual first-time setup.
          try { await link(tmp, this.file); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return changed(); throw e; }
        } else {
          // Windows holds the destination against writes, verifies the expected hash,
          // and atomically replaces it keeping the actual displaced version.
          await replaceExisting(this.file, tmp, displaced, hash(before));
          const prior = await readFile(displaced);
          if (!prior.equals(before)) {
            // Another editor replaced the pathname during commit. Restore that actual version,
            // but never overwrite a *subsequent* manual edit. Keep the recovery file on errors.
            const rejected = path.join(parent, token + '-rejected.bak');
            const current = await this.bytes();
            if (current?.equals(bytes)) {
              await replaceExisting(this.file, displaced, rejected, hash(bytes));
              const moved = await readFile(rejected);
              if (moved.equals(bytes)) await unlink(rejected);
            }
            return changed();
          }
          await unlink(displaced);
        }
        return next;
      } finally { await unlink(tmp).catch(e => { if (!missing(e)) throw e; }); }
    };
    const operation = (queues.get(pathKey) ?? Promise.resolve()).catch(() => {}).then(update);
    queues.set(pathKey, operation);
    try { return await operation; } finally { if (queues.get(pathKey) === operation) queues.delete(pathKey); }
  }
  async updateEnabled(enabled: boolean) {
    if (typeof enabled !== 'boolean') return invalid();
    return this.mutate((yaml, current) => {
      if (current.enabled === enabled) return false;
      yaml.set('enabled', enabled);
      return true;
    });
  }
  async updateFolder(root: string, folder: string, allowed: boolean) {
    const p = relative(folder, true);
    if (!validRoot(root) || !p || typeof allowed !== 'boolean') return invalid();
    return this.mutate((yaml, current) => {
      const state = folderState(current, root, p);
      if (state.shared === allowed) return false;
      if (state.inherited) fail(409, 'FOLDER_INHERITED', '此目录由上级目录共享；请在上级目录修改。');
      const seq = yaml.get('folders', true);
      if (!isSeq(seq)) return invalid();
      if (allowed) seq.items.push(yaml.createNode({ root, path: p }));
      else seq.items = seq.items.filter((_, i) => key(current.folders[i].root, current.folders[i].path) !== key(root, p));
      return true;
    });
  }

  async updateDocument(root: string, filename: string, allowed: boolean) {
    const p = relative(filename, false);
    if (!validRoot(root) || !p || typeof allowed !== 'boolean') return invalid();
    return this.mutate((yaml, current) => {
      if (allows(current, root, p) === allowed) return false;
      const inherits = covered(index(current).folders, root, p);
      const id = key(root, p);
      if(allowed && current.excludeFiles.some(ref=>denyKey(ref.root,ref.path)===denyKey(root,p) && key(ref.root,ref.path)!==id))
        fail(409,'SHARE_PATH_CONFLICT','另一个 Unicode 拼写有拒绝规则，无法确认此开放操作；请核对共享配置。');
      for (const name of ['files', 'excludeFiles'] as const) {
        const seq = yaml.get(name, true);
        if (!isSeq(seq)) return invalid();
        // Keep comments/unknown spelling on unrelated entries instead of serializing a new list.
        seq.items = seq.items.filter((_, i) => key(current[name][i].root, current[name][i].path) !== id);
        if (name === (allowed ? 'files' : 'excludeFiles') && (allowed ? !inherits : inherits)) {
          seq.items.push(yaml.createNode({ root, path: p }));
        }
      }
      return true;
    });
  }
}
