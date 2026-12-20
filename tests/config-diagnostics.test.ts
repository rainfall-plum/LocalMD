import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { loadConfig } from '../src/config.js';

it('diagnoses invalid YAML fields in Chinese without modifying the YAML', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'LocalMD-config-'));
  const f = path.join(base, '配置测试.yaml');
  try {
    const invalid = stringify({ roots: [{ id: 'sample', path: path.join(base, 'absent'), access: 'edit' }], server: { port: 'not-a-port' } });
    await writeFile(f, invalid);
    expect(() => loadConfig(f)).toThrow(/LocalMD 配置有误：[\s\S]*server\.port：字段缺失或类型不正确/);
    // No fallback to a rewritten or default user's configuration.
    const { readFile } = await import('node:fs/promises');
    expect(await readFile(f, 'utf8')).toBe(invalid);
  } finally {
    if (path.dirname(base) === tmpdir() && path.basename(base).startsWith('LocalMD-config-')) {
      await rm(base, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});

describe('diagnostic logging configuration', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'LocalMD-log-config-')); });
  afterEach(async () => {
    if (path.dirname(dir) === tmpdir() && path.basename(dir).startsWith('LocalMD-log-config-')) {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  async function load(logging?: unknown) {
    const f = path.join(dir, 'test.yaml');
    await writeFile(f, stringify({
      roots: [{ id: 'sample', path: path.join(dir, 'notes'), access: 'edit' }],
      storage: { stateDir: path.join(dir, 'state'), imageDir: path.join(dir, 'images') },
      ...(logging === undefined ? {} : { logging }),
    }));
    return () => loadConfig(f).logging;
  }
  it('works with existing configs and defaults omitted fields', async () => {
    expect((await load())()).toEqual({ enabled: true, maxFileMiB: 1, retainedFiles: 3 });
    expect((await load({ enabled: false }))()).toEqual({ enabled: false, maxFileMiB: 1, retainedFiles: 3 });
  });
  it('honors boolean switch, maximum size and zero archive retention', async () => {
    expect((await load({ enabled: false, maxFileMiB: 16, retainedFiles: 0 }))()).toEqual({
      enabled: false, maxFileMiB: 16, retainedFiles: 0,
    });
    expect((await load({ maxFileMiB: 1, retainedFiles: 20 }))()).toEqual({
      enabled: true, maxFileMiB: 1, retainedFiles: 20,
    });
  });
  it.each([
    [{ enabled: 'false' }, 'logging.enabled'],
    [{ maxFileMiB: 0 }, 'logging.maxFileMiB'],
    [{ maxFileMiB: 17 }, 'logging.maxFileMiB'],
    [{ maxFileMiB: 2.5 }, 'logging.maxFileMiB'],
    [{ retainedFiles: -1 }, 'logging.retainedFiles'],
    [{ retainedFiles: 21 }, 'logging.retainedFiles'],
    [{ retainedFiles: 2.5 }, 'logging.retainedFiles'],
    [{ unknown: true }, 'logging'],
    [null, 'logging'],
  ])('rejects invalid logging settings: %j', async (value, field) => {
    expect(await load(value)).toThrow(field);
  });
});
