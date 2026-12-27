import {createHash} from 'node:crypto'
import {expect, it} from 'vitest'
import {createPatchAudit} from '../editor/vditor-patch-guards.mjs'
import {patchManifest} from '../editor/vditor-patch-manifest.mjs'
import {readFileSync} from 'node:fs'
import {assertPatchDocumentation, assertPatchDocumentationRejectsDrift} from './vditor-patch-doc-contract.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
const fixture = (count, original = 'old') => createPatchAudit({'src.ts':[digest(original), count]})

it('checks every pinned module against the installed source; zero means a whole-module replacement', () => {
  for (const [file, [sha, checks]] of Object.entries(patchManifest)) {
    const source = readFileSync(new URL('../node_modules/vditor/src/'+file, import.meta.url), 'utf8')
    expect(digest(source.replace(/\r\n/g, '\n')), file).toBe(sha)
    expect(Number.isSafeInteger(checks) && checks >= 0).toBe(true)
  }
})
it('preserves JS replacement strings, capture groups and the result of each previous edit', () => {
  const audit=fixture(2), step=audit.module('src.ts','old')
  expect(step.edit('old').replace('old','xyxy').replace(/x(y)/g,'$1',2).value).toBe('yy')
  step.finish(); audit.finish()
})
it.each([['',0],['oldold',2]])('rejects missing or repeated anchors before editing %j', (text,n) => {
  const step=fixture(1).module('src.ts','old')
  expect(()=>step.edit(text).replace('old','new')).toThrow('found '+n)
})
it('checks domain region anchors using the same accounting as literal and regex edits', () => {
  const step=fixture(1).module('src.ts','old')
  step.expect('local token', 'token')
  expect(()=>step.expect('pair: yy', /y/)).toThrow('found 2')
  step.finish()
})
it('fails for missing required, unexpected and twice transformed paths', () => {
  const audit=fixture(0)
  expect(()=>audit.finish()).toThrow('Missing')
  expect(()=>audit.module('other.ts','old').finish()).toThrow('Unexpected')
  audit.module('src.ts','old').finish()
  expect(()=>audit.module('src.ts','old').finish()).toThrow('Duplicate')
})
it('rejects source drift even outside an old match; ignores CRLF-only hash differences', () => {
  expect(()=>fixture(0).module('src.ts','old!').finish()).toThrow('source changed')
  fixture(0,'one\ntwo').module('src.ts','one\r\ntwo').finish()
})
it('rejects silently removed or newly executed edit sites', () => {
  expect(()=>fixture(1).module('src.ts','old').finish()).toThrow('expected 1, got 0')
  const step=fixture(0).module('src.ts','old'); step.expect('old','old')
  expect(()=>step.finish()).toThrow('expected 0, got 1')
})

it('keeps the audited module inventory, per-module counts and separate Lute hash in sync with documentation', () => {
  assertPatchDocumentation()
  assertPatchDocumentationRejectsDrift()
})
