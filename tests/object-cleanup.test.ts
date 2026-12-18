import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import type { Config } from '../src/config.js';
import { Storage } from '../src/storage.js';
import { durableCreate, hash } from '../src/storage/files.js';
import { Journal } from '../src/storage/journal.js';

vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, rename: vi.fn(real.rename), open: vi.fn(real.open) };
});

let directory: string, notes: string, file: string, cfg: Config, store: Storage | undefined;
const initial = '# Synthetic original\r\n';
const next = '# Synthetic candidate\r\n';
const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
const expired = Object.assign(Error('synthetic cancelled save'), { statusCode: 423, code: 'LEASE_LOST' });
const busy = Object.assign(Error('synthetic volume busy'), { code: 'EBUSY' });

async function start() {
  store = new Storage(cfg);
  await store.start();
  return { storage: store, id: store.catalog().docs[0]!.docId };
}

async function leaves() {
  return (await readdir(path.join(cfg.storage.stateDir, 'objects'), { recursive: true })).map(p => path.basename(p));
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'LocalMD-object-cleanup-'));
  notes = path.join(directory, 'notes');
  file = path.join(notes, 'example.md');
  cfg = parse(await readFile('localmd.example.yaml', 'utf8'));
  cfg.roots = [{ id: 'notes', path: notes, access: 'edit' }];
  cfg.storage.stateDir = path.join(directory, 'state');
  await mkdir(notes);
  await writeFile(file, initial);
});
afterEach(async () => {
  vi.mocked(rename).mockReset();
  vi.mocked(open).mockReset();
  await store?.close();
  store = undefined;
  if (path.dirname(directory) === tmpdir() && path.basename(directory).startsWith('LocalMD-object-cleanup-')) {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

it('cleans both snapshots on abort, leaving original bytes and draft intact', async () => {
  const { storage, id } = await start();
  const original = await storage.read(id);
  const opts = { text: next, branch: 'draft', requestId: randomUUID(), baseRev: original.baseRev, editSeq: 1 };
  storage.putDraft(id, opts.branch, { ...opts, baseText: original.text });
  let checks = 0;
  await expect(storage.save(id, opts, () => {
    if (++checks > 1) throw expired;
  })).rejects.toBe(expired);
  expect(await readFile(file, 'utf8')).toBe(initial);
  expect(storage.history(id)).toEqual([]);
  expect(storage.drafts(id)).toHaveLength(1);
  expect(storage.drafts(id)[0]?.text).toBe(next);
  expect(await leaves()).not.toContain(hash(initial));
  expect(await leaves()).not.toContain(hash(next));
  expect(await readdir(notes)).toEqual(['example.md']);
});

it('cleans owned partial files and the unreferenced snapshot if the second snapshot rename fails', async () => {
  const { storage, id } = await start();
  const original = await storage.read(id);
  vi.mocked(rename).mockImplementation((source, target) => path.basename(String(target)) === hash(next)
    ? Promise.reject(busy) : realFs.rename(source, target));
  await expect(storage.save(id, { text: next, branch: 'draft', requestId: randomUUID(), baseRev: original.baseRev, editSeq: 1 }))
    .rejects.toMatchObject({ code: 'BUSY' });
  const remaining = await leaves();
  expect(remaining.some(name => name.endsWith('.part'))).toBe(false);
  expect(remaining).not.toContain(hash(initial));
  expect(remaining).not.toContain(hash(next));
  expect(await readFile(file, 'utf8')).toBe(initial);
});

it('recovery cleans orphaned staging but keeps snapshots pinned by history and another pending save', async () => {
  const { storage, id } = await start();
  const original = await storage.read(id);
  await storage.close();
  store = undefined;
  const journal = new Journal(cfg, true);
  const token = randomUUID();
  const temporary = path.join(notes, '.localmd-' + token + '.tmp');
  const history = '# Distinct historical content\n';
  const pending = '# Distinct pending content\n';
  try {
    journal.record('historical-document', await journal.snapshot(Buffer.from(history)), Buffer.byteLength(history));
    const previous = await journal.snapshot(Buffer.from(initial));
    const candidate = await journal.snapshot(Buffer.from(next));
    const unrelated = await journal.snapshot(Buffer.from(pending));
    const template = {
      requestId: randomUUID(), doc: id, fingerprint: 'recovery', previous, candidate, candidateStored: true as const,
      token, time: Date.now(), size: Buffer.byteLength(initial), baseRev: original.baseRev, branch: 'draft', editSeq: 1,
    };
    journal.prepare(template);
    journal.prepare({ ...template, requestId: randomUUID(), doc: 'pending-offline-document', previous: unrelated });
    await writeFile(temporary, next);
    // Attempted cleanup of referenced objects must neither remove a history
    // object nor a pending candidate, even if explicit candidates are passed.
    await journal.discardUnused(hash(history), candidate, unrelated);
    expect(await journal.object(hash(history))).toEqual(Buffer.from(history));
    expect(await journal.object(candidate)).toEqual(Buffer.from(next));
    expect(await journal.object(unrelated)).toEqual(Buffer.from(pending));
  } finally { journal.close(); }
  await start();
  expect(await readFile(file, 'utf8')).toBe(initial);
  expect(await readdir(notes)).toEqual(['example.md']);
  const remaining = await leaves();
  expect(remaining).not.toContain(hash(initial));
  expect(remaining).toEqual(expect.arrayContaining([hash(next), hash(history), hash(pending)]));
});

it('removes only its own incomplete durable file on I/O failure, not an existing file', async () => {
  const staged = path.join(directory, 'staged.part');
  const existing = path.join(directory, 'existing.part');
  await writeFile(existing, 'do not touch');
  await expect(durableCreate(existing, Buffer.from('replacement'))).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await readFile(existing, 'utf8')).toBe('do not touch');
  vi.mocked(open).mockImplementation(async (...args) => {
    const handle = await realFs.open(...args);
    if (String(args[0]) === staged) {
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async () => {
        await write('partial bytes');
        throw busy;
      };
    }
    return handle;
  });
  await expect(durableCreate(staged, Buffer.from(next))).rejects.toBe(busy);
  expect(await readdir(directory)).not.toContain(path.basename(staged));
});
