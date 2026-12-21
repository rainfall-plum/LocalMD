import { watch, type FSWatcher } from 'chokidar';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { compileDocumentExclusions } from '../document-exclusions.js';
import type { Config } from '../config.js';
import { checkRoot, fail, hash, identity, inside, norm, validName } from './files.js';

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
}

export interface Item {
  meta: Entry;
  filename: string;
  root: Root;
  rootIdentity: string;
  fileIdentity: string;
}

export class Catalog {
  aliases = new Map<string,string>();
  private entries = new Map<string, Item>();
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
  private folders = new Map<string,{rootId:string;path:string}>();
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

  private docId(root: Root, key: string, filename: string) {
    const pathKey=hash(JSON.stringify([root.id, key, norm(filename)])).slice(0, 32);
    return this.aliases.get(pathKey) ?? pathKey;
  }

  private async inspect(root: Root, key: string, filename: string): Promise<Item | undefined> {
    const s = await lstat(filename, { bigint: true });
    if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1n) return;
    const access = (s.mode & 0o222n) ? root.access : 'read';
    const docId = this.docId(root, key, filename);
    return {
      meta: { docId, rootId: root.id, path: path.relative(root.path, filename).split(path.sep).join('/'),
        access, mtimeNs: String(s.mtimeNs), size: Number(s.size) },
      filename, root, rootIdentity: key, fileIdentity: identity(s),
    };
  }

  private update(item: Item, force = false) {
    const { docId } = item.meta;
    const previous = this.entries.get(docId);
    this.entries.set(docId, item);
    if (!previous || previous.meta.path !== item.meta.path) this.publicGeneration++;
    if (!this.ready) return;
    if (!previous || previous.fileIdentity !== item.fileIdentity || JSON.stringify(previous.meta) !== JSON.stringify(item.meta)) {
      this.emit('catalog.upsert', { ...item.meta });
      force = true;
    }
    if (previous && force) this.changed(docId);
  }

  private remove(docId: string) {
    if (!this.entries.delete(docId)) return;
    this.publicGeneration++;
    if (this.ready) this.emit('catalog.remove', { docId });
  }

  private async scanRoot(root: Root, base = root.path) {
    let key: string;
    try {
      key = identity(await checkRoot(root.path));
    } catch {
      if (this.online.delete(root.id)) {
        this.publicGeneration++;
        if (this.ready) this.emit('root.status', { rootId: root.id, online: false });
      }
      return;
    }
    if (this.online.get(root.id) !== key) {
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
          if (!this.folders.has(dir)) changed = true;
          this.folders.set(dir,{rootId:root.id,path:path.relative(root.path,dir).split(path.sep).join('/')});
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
                unseen.delete(item.meta.docId);
                this.update(item);
              }
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code !== 'ENOENT') unseen.delete(this.docId(root, key, filename));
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
    if (!this.closed) for (const id of unseen) this.remove(id);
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
    const id=this.docId(root,key,filename);
    if(norm(this.entries.get(id)?.filename ?? '')===norm(filename)) this.remove(id);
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
    if (filename) this.changes.set(norm(filename), filename);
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
    const item = this.entries.get(id);
    if (!item || this.online.get(item.root.id) !== item.rootIdentity) fail(404, 'NOT_FOUND', '文档不存在或目录离线');
    return item;
  }

  visibleEntries() {
    const docs: Entry[] = [];
    for (const item of this.entries.values()) {
      if (this.online.get(item.root.id) === item.rootIdentity) docs.push({ ...item.meta });
    }
    return docs;
  }

  list() {
    const docs = this.visibleEntries();
    docs.sort((a, b) => {
      if (a.mtimeNs !== b.mtimeNs) return BigInt(a.mtimeNs) > BigInt(b.mtimeNs) ? -1 : 1;
      return a.rootId.localeCompare(b.rootId, 'en') || a.path.localeCompare(b.path, 'en');
    });
    return { folders: [...this.folders.values()].filter(d=>this.online.has(d.rootId)), roots: this.config.roots.map(r => ({ ...r, online: this.online.has(r.id) })), docs };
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
    return hash(JSON.stringify([root.id,key,norm(filename)])).slice(0,32);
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
