import path from 'node:path';
import os from 'node:os';
import {mkdtemp, rm} from 'node:fs/promises';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {expect, test} from 'vitest';
import {Journal, type Pending} from '../src/storage/journal.js';
import type {Config} from '../src/config.js';

test.skipIf(process.platform !== 'win32')('NTFS lock during history pruning: restart reclaims garbage, retains reused/protected snapshots', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'localmd-retention-lock-'));
  const config = {storage: {stateDir: root}, history: {maxVersions: 1, maxDays: 30, maxTotalMiB: 1}} as Config;
  let journal: Journal | undefined = new Journal(config, true);
  const ps = path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const bytes = [Buffer.alloc(1 << 20, 65), ...['ordinary','quarantine','pending','discarded','latest'].map(s => Buffer.from(s))];
    const keys = await Promise.all(bytes.map(b => journal!.snapshot(b)));
    const now = Date.now();
    for (let n = 0; n < 4; n++) {
      journal.record('doc'+n, keys[n], bytes[n].length, now - 1);
      journal.record('doc'+n, keys[5], bytes[5].length, now);
    }
    // Only synthetic private objects get handles with FILE_SHARE_READ|WRITE but not DELETE.
    const locks = keys.slice(0,5).map(k => path.join(root, 'objects', k.slice(0,2), k));
    const child = spawn(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop';$handles=@();try{foreach($f in (ConvertFrom-Json $env:LOCALMD_QA_OBJ_LOCKS)){" +
      "$handles+=,[IO.File]::Open($f,'Open','Read','ReadWrite')};[Console]::WriteLine('ready');[void][Console]::ReadLine()}" +
      "finally{foreach($h in $handles){$h.Dispose()}}"], {
        windowsHide:true, stdio:'pipe', env:{...process.env, LOCALMD_QA_OBJ_LOCKS:JSON.stringify(locks)}
      });
    const exit = once(child, 'close');
    try {
      const ready = once(child.stdout, 'data').then(([buf]) => String(buf).trim());
      expect(await Promise.race([ready, exit.then(() => 'closed')])).toBe('ready');
      await journal.prune(); await journal.discardUnused(keys[4]);
      for (let n=0; n<4; n++) expect(journal.history('doc'+n)).toHaveLength(1);
      expect((await journal.object(keys[0])).equals(bytes[0])).toBe(true);
      journal.close(); journal = undefined;
    } finally { child.stdin.end('\n'); await exit; }
    journal = new Journal(config, true);
    // Other documents can reuse the content hash before maintenance next runs.
    journal.record('ordinary', keys[1], bytes[1].length);
    journal.record('ambiguous', keys[2], bytes[2].length);
    journal.recordPathConflict({pathKey:'legacy',docId:'ambiguous',rootId:'fixture',paths:['K.md','K.md']});
    const operation: Pending = {requestId:'test', doc:'pending', baseRev:'base', editSeq:1, branch:'branch', fingerprint:'fp', token:'temp',
      previous:keys[3], candidate:keys[5], time:now, size:bytes[3].length};
    journal.prepare(operation);
    await journal.retryObjectCleanup();
    for (const n of [0,4]) await expect(journal.object(keys[n])).rejects.toMatchObject({code:'ENOENT'});
    for (const n of [1,2,3,5]) expect((await journal.object(keys[n])).equals(bytes[n])).toBe(true);
    for (let n=0;n<4;n++) expect((await journal.version('doc'+n,journal.history('doc'+n)[0].version)).bytes.equals(bytes[5])).toBe(true);
    journal.cancel(operation); await journal.prune();
    await expect(journal.object(keys[3])).rejects.toMatchObject({code:'ENOENT'});
    for (const n of [1,2,5]) expect((await journal.object(keys[n])).equals(bytes[n])).toBe(true);
  } finally {journal?.close(); await rm(root,{recursive:true,force:true,maxRetries:3});}
}, 20000);
