import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import * as fileOps from '../src/storage/files.js';
import { parse } from 'yaml';
import type { Config } from '../src/config.js';
import { Storage } from '../src/storage.js';
import { Journal } from '../src/storage/journal.js';

it.each(['displaced backup', 'staged temporary'])('reconciles %s without overwriting a later external edit', async (artifact) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'LocalMD-recovery-'));
  const root = path.join(scratch, 'notes');
  const file = path.join(root, '中文 文档.md');
  const cfg: Config = parse(await readFile('localmd.example.yaml', 'utf8'));
  cfg.roots = [{ id: 'notes', path: root, access: 'edit' }];
  cfg.storage.stateDir = path.join(scratch, 'state');
  cfg.storage.imageDir = path.join(scratch, 'images');
  await mkdir(root);
  await writeFile(file, 'original bytes');
  const initial = new Storage(cfg);
  let recovered: Storage | undefined;
  try {
    await initial.start();
    const id = initial.catalog().docs[0].docId;
    const snapshot = await initial.read(id);
    await initial.close();
    const token = randomUUID();
    const requestId = randomUUID();
    const draft = 'saved candidate';
    const txn = new Journal(cfg, true);
    try {
      const original = await txn.snapshot(Buffer.from('original bytes'));
      const candidate = await txn.snapshot(Buffer.from(draft));
      txn.putDraft(id, 'test-branch', { text: draft, baseText: snapshot.text, baseRev: snapshot.baseRev, editSeq: 1 });
      const pending = {
        doc: id, token, requestId, fingerprint: 'fixture', time: Date.now(),
        previous: original, candidate, candidateStored: true as const, size: 14,
        baseRev: snapshot.baseRev, branch: 'test-branch', editSeq: 1,
      };
      txn.prepare(pending);
    } finally { txn.close(); }
    await writeFile(path.join(root, '.localmd-' + token + (artifact === 'displaced backup' ? '.bak' : '.tmp')),
      artifact === 'displaced backup' ? 'original bytes' : draft);
    await writeFile(file, 'latest external revision');

    recovered = new Storage(cfg);
    await recovered.start();
    expect(await readFile(file, 'utf8')).toBe('latest external revision');
    expect((await recovered.read(id)).access).toBe('edit');
    expect(recovered.drafts(id).map(d => d.text)).toEqual([draft]);
    expect(() => recovered!.operation(requestId)).toThrowError(expect.objectContaining({ code: 'CONFLICT' }));
    const copies = await Promise.all(recovered.history(id).map(v => recovered!.version(id, v.version)));
    expect(copies.map(v => v.text).sort()).toEqual(['original bytes', draft].sort());
  } finally {
    if (recovered) await recovered.close();
    else await initial.close().catch(() => {});
    if (path.dirname(scratch) === tmpdir() && path.basename(scratch).startsWith('LocalMD-recovery-')) {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}, 15000);

it.each([
  { code: 'CONFLICT', status: 409, uncertain: false },
  { code: 'REPLACE_FAILED', status: 423, uncertain: true },
])('distinguishes a confirmed pre-replace conflict from $code', async ({ code, status, uncertain }) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'LocalMD-recovery-'));
  const root = path.join(scratch, 'notes');
  const file = path.join(root, 'probe.md');
  const cfg: Config = parse(await readFile('localmd.example.yaml', 'utf8'));
  cfg.roots = [{ id: 'notes', path: root, access: 'edit' }];
  cfg.storage.stateDir = path.join(scratch, 'state');
  cfg.storage.imageDir = path.join(scratch, 'images');
  const store = new Storage(cfg);
  const substitute = vi.spyOn(fileOps, 'replaceExisting').mockImplementation(async () => {
    await writeFile(file, 'external revision');
    fileOps.fail(status, code, 'isolated test: failure at replacement boundary');
  });
  try {
    await mkdir(root);
    await writeFile(file, 'original revision');
    await store.start();
    const id = store.catalog().docs[0].docId;
    const original = await store.read(id);
    const requestId = randomUUID();
    const opts = { baseRev: original.baseRev, branch: 'test', editSeq: 1, requestId, text: 'editor candidate' };
    store.putDraft(id, opts.branch, { ...opts, baseText: original.text });
    if (uncertain) {
      await expect(store.save(id, opts)).resolves.toMatchObject({ pending: true, requestId });
      expect(store.operation(requestId)).toMatchObject({ pending: true });
    } else {
      await expect(store.save(id, opts)).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
      expect(() => store.operation(requestId)).toThrowError(expect.objectContaining({ code: 'UNKNOWN_OPERATION' }));
    }
    expect((await store.read(id)).access).toBe(uncertain ? 'read' : 'edit');
    expect(await readFile(file, 'utf8')).toBe('external revision');
    expect(store.drafts(id).map(d => d.text)).toEqual(['editor candidate']);
  } finally {
    substitute.mockRestore();
    await store.close().catch(() => {});
    if (path.dirname(scratch) === tmpdir() && path.basename(scratch).startsWith('LocalMD-recovery-')) {
      await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}, 15000);
