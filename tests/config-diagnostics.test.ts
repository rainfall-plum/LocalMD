import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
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
