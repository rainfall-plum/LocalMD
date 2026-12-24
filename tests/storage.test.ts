import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile, link, symlink, rm, unlink, utimes, readdir, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import type { Config } from '../src/config.js';
import { Storage } from '../src/storage.js';
import { hash } from '../src/storage/files.js';
import { Journal } from '../src/storage/journal.js';

let base: string, root: string, file: string, id: string, config: Config, store: Storage;
const events: {type: string; id: unknown}[] = [];
const options = (baseRev: string, text: string, editSeq = 1) => ({
  baseRev, text, editSeq, requestId: randomUUID(), branch: 'editor',
});

async function start() {
  store = new Storage(config, (type, data) => { events.push({ type, id: data.docId }); });
  await store.start();
  id = store.catalog().docs.find(d => d.path === '中文 文档.md')!.docId;
}

beforeEach(async () => {
  events.length = 0;
  base = await mkdtemp(path.join(tmpdir(), 'LocalMD-tests-'));
  root = path.join(base, '文档');
  file = path.join(root, '中文 文档.md');
  await mkdir(root);
  config = parse(await readFile('localmd.example.yaml', 'utf8'));
  config.roots = [{ id: 'notes', path: root, access: 'edit' }];
  config.storage.stateDir = path.join(base, 'state');
  config.storage.imageDir = path.join(base, 'images');
  config.scan.settleMs = 100;
  config.scan.openCheckSeconds = 1;
  await writeFile(file, '\uFEFF初始\r\n正文\r\n');
  await start();
});

afterEach(async () => {
  await store.close();
  if (path.dirname(base) === tmpdir() && path.basename(base).startsWith('LocalMD-tests-')) {
    await rm(base, { recursive: true, force: true, maxRetries: 3 });
  }
});

describe('storage', () => {
  it('keeps source bytes on no-op, backs up, restores and deduplicates retries', async () => {
    const initial = await store.read(id);
    expect(initial.text).toBe('初始\n正文\n');
    expect((await store.save(id, options(initial.baseRev, initial.text))).unchanged).toBe(true);
    expect(store.history(id)).toHaveLength(0);
    const update = options(initial.baseRev, '版本 B\n');
    const result = await store.save(id, update);
    if ('pending' in result) throw Error('Unexpected pending save');
    expect(await store.save(id, update)).toEqual(result);
    expect(store.operation(update.requestId)).toEqual(result);
    store.putDraft(id, update.branch, { ...update, baseText: initial.text });
    expect(store.drafts(id)).toHaveLength(0);
    await expect(store.save(id, { ...update, text: '不同内容' })).rejects.toMatchObject({ statusCode: 409 });
    expect(await readFile(file, 'utf8')).toBe('\uFEFF版本 B\r\n');
    expect(store.history(id)).toHaveLength(1);
    const old = store.history(id)[0].version;
    expect(await store.version(id, old)).toEqual({ text: initial.text });
    await store.restore(id, old, options(result.baseRev, 'ignored'));
    expect(await readFile(file, 'utf8')).toBe('\uFEFF初始\r\n正文\r\n');
    expect(store.history(id)).toHaveLength(2);
    expect((await readdir(root)).filter(name => name.startsWith('.localmd-'))).toEqual([]);
  }, 20000);

  it('detects disk edits, does not overwrite deleted files and rechecks lease before replacement', async () => {
    const before = await store.read(id);
    await writeFile(file, 'edited externally');
    await expect(store.save(id, options(before.baseRev, 'bad'))).rejects.toMatchObject({ statusCode: 409 });
    const current = await store.read(id);
    let checks = 0;
    await expect(store.save(id, options(current.baseRev, 'bad'), () => {
      if (++checks > 1) throw Object.assign(new Error('expired'), { statusCode: 423 });
    })).rejects.toMatchObject({ statusCode: 423 });
    expect(await readFile(file, 'utf8')).toBe('edited externally');
    expect(store.history(id)).toHaveLength(0);
    await unlink(file);
    await expect(store.save(id, options(current.baseRev, 'bad'))).rejects.toMatchObject({ statusCode: 404 });
    expect(await readdir(root)).toEqual([]);
  });

  it('tracks nested drag-in, ignores excluded files, detects an external edit and removes a deleted item', async () => {
    await store.read(id);
    const child = path.join(root, 'sub');
    await mkdir(child);
    await mkdir(path.join(root, '.git'));
    await writeFile(path.join(root, '.git', 'ignored.md'), 'ignored');
    await writeFile(path.join(child, 'NEW.MD'), 'fresh');
    await utimes(path.join(child, 'NEW.MD'), new Date(), new Date(Date.now() + 30000));
    await writeFile(file, 'changed');
    await vi.waitFor(() => {
      expect(store.catalog().docs.map(d => d.path)).toEqual(['sub/NEW.MD', '中文 文档.md']);
      expect(events).toContainEqual({ type: 'doc.changed', id });
    }, { timeout: 5000 });
    await unlink(path.join(child, 'NEW.MD'));
    await vi.waitFor(() => expect(store.catalog().docs).toHaveLength(1), { timeout: 5000 });
  }, 12000);

  it('keeps later drafts and independent branches across restarts', async () => {
    const initial = await store.read(id);
    const data = { ...options(initial.baseRev, 'latest', 4), baseText: initial.text };
    store.putDraft(id, 'editor', data);
    store.putDraft(id, 'editor', { ...data, text: 'stale', editSeq: 2 });
    store.putDraft(id, 'other', { ...data, text: 'other' });
    await store.save(id, options(initial.baseRev, 'earlier', 3));
    await store.close();
    await start();
    expect(store.drafts(id).map(d => d.text).sort()).toEqual(['latest', 'other']);
    store.deleteDraft(id, 'other');
    expect(store.drafts(id)).toHaveLength(1);
  }, 15000);

  it('preserves a draft when the file disappears, never recreates the file, and isolates a new occupant', async () => {
    const before = await store.read(id);
    await unlink(file);
    await vi.waitFor(() => expect(store.catalog().docs).toHaveLength(0), { timeout: 4000 });
    store.putDraft(id, 'editor', { ...options(before.baseRev, 'recover me'), baseText: before.text });
    expect(await readdir(root)).toEqual([]);
    expect(store.unlocatedDraftText(id,'editor').text).toBe('recover me');
    await writeFile(file, 'externally restored');
    await vi.waitFor(() => expect(store.catalog().docs).toHaveLength(1), { timeout: 4000 });
    const occupant=store.catalog().docs[0].docId;
    expect(occupant).not.toBe(id);
    await expect(store.read(id)).rejects.toMatchObject({statusCode:404,code:'NOT_FOUND'});
    expect(() => store.drafts(id)).toThrow();
    expect(store.unlocatedDraftList(id)).toEqual([expect.objectContaining({branch:'editor'})]);
    expect(store.unlocatedDraftText(id,'editor').text).toBe('recover me');
    expect((await store.read(occupant)).text).toBe('externally restored');
    expect(store.drafts(occupant)).toEqual([]);
    expect(store.history(occupant)).toEqual([]);
    expect(await readFile(file,'utf8')).toBe('externally restored');
  }, 10000);

  it('keeps identity and draft across an ordinary atomic external save without an observed missing path', async () => {
    const before=await store.read(id);
    store.putDraft(id,'editor',{ ...options(before.baseRev,'preserved draft'),baseText:before.text });
    const replacement=path.join(base,'replacement.tmp');
    await writeFile(replacement,'atomic replacement bytes');
    await rename(replacement,file);
    await vi.waitFor(async()=>expect((await store.read(id)).text).toBe('atomic replacement bytes'),{timeout:4000});
    expect(store.catalog().docs.map(d=>d.docId)).toEqual([id]);
    expect(store.drafts(id)[0].text).toBe('preserved draft');
    expect(()=>store.unlocatedDraftList(id)).toThrow();
    expect(await readFile(file,'utf8')).toBe('atomic replacement bytes');
  },10000);

  it('refuses to overwrite when a backup cannot be verified', async () => {
    const initial = await store.read(id);
    const digest = hash(await readFile(file));
    const dir = path.join(config.storage.stateDir, 'objects', digest.slice(0, 2));
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, digest), 'not the expected bytes');
    await expect(store.save(id, options(initial.baseRev, 'must not appear'))).rejects.toMatchObject({code: 'BAD_OBJECT'});
    expect(await readFile(file, 'utf8')).toBe('\uFEFF初始\r\n正文\r\n');
    expect(store.history(id)).toHaveLength(0);
  });

  it('limits history while keeping the latest pre-save version', async () => {
    config.history.maxVersions = 1;
    const initial = await store.read(id);
    const first = await store.save(id, options(initial.baseRev, 'one'));
    if ('pending' in first) throw Error('Unexpected pending save');
    await store.save(id, options(first.baseRev, 'two', 2));
    expect(store.history(id)).toHaveLength(1);
    expect((await store.version(id, store.history(id)[0].version)).text).toBe('one');
  }, 15000);

  it('blocks malformed files, read-only roots, hard links and redirected directories', async () => {
    await writeFile(file, Buffer.from([0xff, 0xfe, 0x00]));
    let doc = await store.read(id);
    expect(doc.access).toBe('read');
    await expect(store.save(id, options(doc.baseRev, 'bad'))).rejects.toMatchObject({ statusCode: 422 });
    await writeFile(file, 'a\nb\r\n');
    expect((await store.read(id)).access).toBe('read');
    await writeFile(file, 'plain');
    const other = path.join(base, 'hardlink.md');
    await link(file, other);
    await expect(store.read(id)).rejects.toMatchObject({ statusCode: 403 });
    await unlink(other);
    const privateDir = path.join(base, 'outside');
    await mkdir(privateDir);
    await writeFile(path.join(privateDir, 'photo.png'), 'sensitive');
    await symlink(privateDir, path.join(root, 'junction'), 'junction');
    await expect(store.readImage(id, 'junction/photo.png')).rejects.toMatchObject({ statusCode: 403 });
    await store.close();
    config.roots[0].access = 'read';
    await start();
    doc = await store.read(id);
    expect(doc.access).toBe('read');
    await expect(store.save(id, options(doc.baseRev, 'bad'))).rejects.toMatchObject({ statusCode: 403 });
  });

  it('reads local and managed images while denying path escapes', async () => {
    const image = Buffer.from('image data');
    await writeFile(path.join(root, 'a b.png'), image);
    expect(await store.readImage(id, 'a%20b.png')).toEqual(image);
    const key = hash(image);
    await mkdir(path.join(config.storage.imageDir, key.slice(0, 2)), { recursive: true });
    const target = path.join(config.storage.imageDir, key.slice(0, 2), key + '.png');
    await writeFile(target, image);
    expect(await store.readImage(id, 'localmd-asset:' + key)).toEqual(image);
    expect(await store.readImage(id, path.relative(root, target))).toEqual(image);
    for (const src of ['../outside.png', '%2e%2e/secret.png', 'file:///D:/private.png', 'https://example.org/a.png']) {
      await expect(store.readImage(id, src)).rejects.toMatchObject({ statusCode: 403 });
    }
  });

  it('recovers an interrupted transaction after replacement without writing the document again', async () => {
    const initial = await store.read(id);
    await store.close();
    const journal = new Journal(config, true);
    const old = await readFile(file);
    const token = randomUUID();
    const requestId = randomUUID();
    journal.prepare({
      doc: id, fingerprint: 'test', previous: await journal.snapshot(old), token, time: Date.now(),
      candidate: hash('new'), size: old.length, editSeq: 1, branch: 'editor', requestId, baseRev: initial.baseRev,
    });
    journal.close();
    await writeFile(path.join(root, '.localmd-' + token + '.bak'), old);
    await writeFile(file, 'new');
    await start();
    expect(await readFile(file, 'utf8')).toBe('new');
    expect(store.operation(requestId)).toMatchObject({ baseRev: (await store.read(id)).baseRev });
    expect(store.history(id)).toHaveLength(1);
    expect((await store.version(id, store.history(id)[0].version)).text).toBe(initial.text);
  });
});
