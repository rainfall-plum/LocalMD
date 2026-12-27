// Static contract only: no npm vendor, build, browser or user data.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {patchManifest} from '../editor/vditor-patch-manifest.mjs'
import {LUTE_AUTOLINK_VENDOR_SHA256} from '../editor/lute-autolink-patch.mjs'
import {LUTE_RICH_BASE_SHA256} from '../editor/lute-rich-fidelity-patch.mjs'

export const readPatchDocumentation = () => readFileSync(new URL('../docs/vditor-patch-manifest.md', import.meta.url), 'utf8')


// Read the single pinned guard (the upstream patch keeps these as literals).
// Requiring exactly one matching version/hash pair prevents a detached
// documentation constant from giving a false pass; package-lock is independent.
function pinnedDmp() {
  const guardSource = readFileSync(new URL('../editor/dmp-halfmatch-patch.mjs', import.meta.url), 'utf8')
  const matches = [...guardSource.matchAll(/if\(version\s*!==\s*'([^']+)'\s*\|\|\s*hash\(lf\)\s*!==\s*'([a-f0-9]{64})'\)/g)]
  assert.equal(matches.length, 1, 'expected one exact version/hash DMP guard')
  const [, version, sha] = matches[0]
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  assert.equal(lock.packages?.['node_modules/diff-match-patch']?.version, version, 'DMP guard and lockfile version drift')
  return {version, sha}
}

export function assertPatchDocumentation(text = readPatchDocumentation()) {
  const source = text.replace(/\r\n/g, '\n')
  const totals = [...source.matchAll(/^\s*- 机器统计：\*\*(\d+) 个实际改写模块、(\d+) 次文本\/范围断言、(\d+) 个整模块替换\*\*。/gm)]
  assert.equal(totals.length, 1, 'document must declare exactly one machine summary')
  const entries = Object.entries(patchManifest)
  const expectedTotals = [entries.length, entries.reduce((sum, [, [, n]]) => sum + n, 0), entries.filter(([, [, n]]) => n === 0).length]
  assert.deepEqual(totals[0].slice(1).map(Number), expectedTotals, 'document machine summary drift')

  // Only rows in the explicit TypeScript table count, not prose or headings.
  const table = source.split('## Vditor TypeScript 源码接缝\n')[1]?.split('\n## ')[0]
  assert.ok(table, 'missing Vditor module table')
  const seen = new Map()
  for (const row of table.split('\n').filter(line => line.startsWith('| `'))) {
    const match = /^\| `([^`]+)` \| (\d+) \| ([^|]+) \| ([^|]+) \| ([^|]+) \|$/.exec(row)
    assert.ok(match, 'malformed module row: ' + row)
    const [, path, count, role, decision, regressions] = match
    assert.ok(!seen.has(path), 'duplicate documented module: ' + path)
    assert.ok(Object.hasOwn(patchManifest, path), 'unexpected documented module: ' + path)
    assert.equal(Number(count), patchManifest[path][1], 'documented anchor count drift: ' + path)
    assert.ok([role, decision, regressions].every(value => value.trim()), 'missing module audit evidence fields: ' + path)
    seen.set(path, Number(count))
  }
  assert.deepEqual([...seen.keys()].sort(), entries.map(([path]) => path).sort(), 'missing documented module(s)')
  const vendor = [...source.matchAll(/^- Lute vendor SHA256：`([a-f0-9]{64})`。$/gm)]
  assert.equal(vendor.length, 1, 'separate Lute vendor hash is missing or duplicated')
  assert.equal(vendor[0][1], LUTE_AUTOLINK_VENDOR_SHA256, 'documented Lute vendor hash drift')
  const rich = [...source.matchAll(/^- Lute rich fidelity input SHA256（S6 autolink 后）：\x60([a-f0-9]{64})\x60。$/gm)]
  assert.equal(rich.length, 1, 'Lute rich input hash is missing or duplicated')
  assert.equal(rich[0][1], LUTE_RICH_BASE_SHA256, 'documented Lute rich input hash drift')
  const dmp = pinnedDmp()
  const dmpVersion = [...source.matchAll(/^- DMP version：`([^\x60]+)`。$/gm)]
  const dmpVendor = [...source.matchAll(/^- DMP vendor SHA256（LF）：`([a-f0-9]{64})`。$/gm)]
  assert.equal(dmpVersion.length, 1, 'DMP version is missing or duplicated')
  assert.equal(dmpVendor.length, 1, 'DMP vendor hash is missing or duplicated')
  assert.equal(dmpVersion[0][1], dmp.version, 'documented DMP version drift')
  assert.equal(dmpVendor[0][1], dmp.sha, 'documented DMP vendor hash drift')
  return {modules: expectedTotals[0], assertions: expectedTotals[1], replacements: expectedTotals[2], luteVendor: vendor[0][1], luteRichBase:rich[0][1], dmpVersion: dmp.version, dmpVendor: dmp.sha}
}

// Shared negative controls ensure equal totals alone cannot conceal module drift.
export function assertPatchDocumentationRejectsDrift(text = readPatchDocumentation()) {
  const normalized = text.replace(/\r\n/g, '\n')
  const row = normalized.split('\n').find(line => line.startsWith('| `'))
  assert.ok(row)
  assert.throws(() => assertPatchDocumentation(normalized.replace(/机器统计：\*\*(\d+)/, (_, n) => '机器统计：**' + (+n + 1))), /summary drift/)
  assert.throws(() => assertPatchDocumentation(normalized.replace(row, row + '\n' + row)), /duplicate documented module/)
  assert.throws(() => assertPatchDocumentation(normalized.replace(row + '\n', '')), /missing documented module/)
  assert.throws(() => assertPatchDocumentation(normalized.replace(row, row.replace(/^(\| `[^`]+` \| )(\d+)/, (_, prefix, n) => prefix + (+n + 1)))), /anchor count drift/)
  assert.throws(() => assertPatchDocumentation(normalized.replace(LUTE_AUTOLINK_VENDOR_SHA256, '0'.repeat(64))), /vendor hash drift/)
  const richRow = '- Lute rich fidelity input SHA256（S6 autolink 后）：' + String.fromCharCode(96) + LUTE_RICH_BASE_SHA256 + String.fromCharCode(96) + '。'
  assert.throws(() => assertPatchDocumentation(normalized.replace(richRow, richRow.replace(LUTE_RICH_BASE_SHA256, '0'.repeat(64)))), /Lute rich input hash drift/)
  assert.throws(() => assertPatchDocumentation(normalized.replace(richRow, richRow + '\n' + richRow)), /Lute rich input hash is missing or duplicated/)
  assert.throws(() => assertPatchDocumentation(normalized.replace(richRow + '\n', '')), /Lute rich input hash is missing or duplicated/)
  const dmp = pinnedDmp()
  const versionRow = '- DMP version：`' + dmp.version + '`。'
  const vendorRow = '- DMP vendor SHA256（LF）：`' + dmp.sha + '`。'
  assert.throws(() => assertPatchDocumentation(normalized.replace(versionRow, versionRow.replace(dmp.version, '0.0.0'))), /DMP version drift/)
  assert.throws(() => assertPatchDocumentation(normalized.replace(vendorRow, vendorRow.replace(dmp.sha, '0'.repeat(64)))), /DMP vendor hash drift/)
  assert.throws(() => assertPatchDocumentation(normalized.replace(versionRow, versionRow + '\n' + versionRow)), /DMP version is missing or duplicated/)
  assert.throws(() => assertPatchDocumentation(normalized.replace(vendorRow + '\n', '')), /DMP vendor hash is missing or duplicated/)
  return {negativeControls: 12}
}
