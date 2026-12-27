import {createHash} from 'node:crypto'

// Vendored Lute 1.7.6, built with GopherJS; vditor@4.0.1's exact locked
// dist/js/lute/lute.min.js. Upstream: https://github.com/88250/lute/tree/v1.7.6
// See third-party/lute-1.7.6/LICENSE (Mulan PSL v2). Never edit node_modules.
export const LUTE_AUTOLINK_VENDOR_SHA256 = '53b61b051a3dfd9ee5a5010c873233679e139d8e62c49da08b4c2f2c195587cb'
const FUNCTION_SHA256 = '43c4aeb409c35d217cb06f5624e8d1fed5e53c7374271d13f6f764fbd713e09c'
const startAnchor = ';$ptrType(AF).prototype.parseGFMAutoLink0=function MF(b){'
const endAnchor = '};$ptrType(AF).prototype.isValidDomain=function MG(b,c){'
const sha = value => createHash('sha256').update(value, 'utf8').digest('hex')
const exactlyOnce = (value, part) => {
  if (value.split(part).length !== 2) throw new Error('Lute GFM autolink patch anchor changed')
}
const replacements = [
  [
    'd=b.Tokens;e=d.$length;f=5;if(f>e){return;}g=0;',
    'd=b.Tokens;e=d.$length;f=5;if(f>e){return;}var lmdNoColonAt=-1;g=0;'
  ],
  [
    'else{aq=A.IndexByte($subslice(d,j),58);if(0<aq',
    'else{aq=lmdNoColonAt>=0&&j===lmdNoColonAt+1?-1:A.IndexByte($subslice(d,j),58);lmdNoColonAt=aq===-1?j:-1;if(0<aq'
  ],
  [
    'j=j+(1)>>0;continue;}}if(o<p){',
    'j=j+(1)>>0;continue;}}lmdNoColonAt=-1;if(o<p){'
  ]
]

// The original GFM fallback looks for ':' in d[j:] on every unknown byte.
// Only reuse a *negative* result for the immediately following coordinate.
// On that original miss branch aq=-1, the only continuing path advances j
// by one; the token is unchanged. The new suffix therefore has no ':'.
// Any nonnegative search result or recognized URL candidate resets the
// witness. In particular, URL punctuation handling can rewind j and append
// to slices; never carry a cached answer into that path or another token.
// All schemes, www/email markup, escaping, recognition and sanitizing
// remain the pinned Lute implementation. No whole-document cache.
export function patchLuteAutolink(source) {
  if (typeof source !== 'string' || sha(source) !== LUTE_AUTOLINK_VENDOR_SHA256)
    throw new Error('Pinned Lute vendor bytes changed; review the GFM autolink patch')
  exactlyOnce(source, '{k:"Version",v:new $String("1.7.6")}')
  exactlyOnce(source, startAnchor)
  exactlyOnce(source, endAnchor)
  if (source.includes('lmdNoColonAt')) throw new Error('Lute autolink patch identifier collision')
  const start = source.indexOf(startAnchor), end = source.indexOf(endAnchor, start) + 2
  const original = source.slice(start, end)
  if (end <= start || original.length !== 9014 || sha(original) !== FUNCTION_SHA256)
    throw new Error('Pinned Lute GFM autolink function changed; review the patch')
  let updated = original
  for (const [before, after] of replacements) {
    exactlyOnce(source, before)
    exactlyOnce(updated, before)
    updated = updated.replace(before, after)
  }
  return source.slice(0, start) + updated + source.slice(end)
}
