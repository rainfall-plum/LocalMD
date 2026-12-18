import { Journal } from '../src/storage/journal.js';
import type { Config } from '../src/config.js';
import { expect, test } from 'vitest';

const MiB = 1048576;
const keys = ['a', 'b', 'c', 'd'].map(ch => ch.repeat(64));
const limits = { maxVersions: 2, maxDays: 2, maxTotalMiB: 1 };
const memoryJournal = () => new Journal({storage: {stateDir: 'unused'}, history: limits} as Config, false);

test('history count-only overflow is trimmed without affecting documents at the limit', async () => {
  const journal = memoryJournal();
  try {
    const now = Date.now();
    journal.record('within', keys[0], 1, now - 1000);
    journal.record('within', keys[1], 1, now);
    journal.record('count', keys[0], 1, now - 2000);
    journal.record('count', keys[1], 1, now - 1000);
    journal.record('count', keys[2], 1, now);
    const retained = new Map(['within', 'count'].map((doc, index) =>
      [doc, journal.history(doc).slice(0, [2, 2][index])]));
    await journal.prune();
    for (const [doc, expected] of retained) expect(journal.history(doc)).toEqual(expected);
    await journal.prune();
    for (const [doc, expected] of retained) expect(journal.history(doc)).toEqual(expected);
  } finally {
    journal.close();
  }
});

test('history age-only overflow is trimmed without deleting the newest copy', async () => {
  const journal = memoryJournal();
  try {
    const now = Date.now();
    journal.record('age', keys[0], 1, now - 3 * 86400000);
    journal.record('age', keys[1], 1, now);
    journal.record('only-old', keys[0], 1, now - 4 * 86400000);
    const fresh = journal.history('age').slice(0, 1);
    const onlyOld = journal.history('only-old');
    await journal.prune();
    expect(journal.history('age')).toEqual(fresh);
    expect(journal.history('only-old')).toEqual(onlyOld);
  } finally {
    journal.close();
  }
});

test('history quota counts shared objects once and retains in-progress recovery data', async () => {
  const journal = memoryJournal();
  try {
    const now = Date.now();
    journal.record('a', keys[0], MiB * 0.75, now - 3000);
    journal.record('a', keys[0], MiB * 0.75, now - 2000);
    const shared = journal.history('a');
    await journal.prune();
    expect(journal.history('a')).toEqual(shared);
    journal.record('b', keys[1], MiB * 0.75, now - 1000);
    journal.record('b', keys[2], 1, now);
    journal.prepare({requestId:'pending',doc:'b',baseRev:'base',editSeq:1,branch:'branch',fingerprint:'fp',token:'tmp',
      previous:keys[1],candidate:keys[3],time:now,size:MiB*0.75});
    await journal.prune();
    expect(journal.history('a')).toEqual(shared.slice(0, 1));
    expect(journal.history('b')).toHaveLength(2);
    expect(journal.pending()).toHaveLength(1);
  } finally {
    journal.close();
  }
});
