import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {expect,test} from 'vitest'
import {patchLuteAutolink,LUTE_AUTOLINK_VENDOR_SHA256} from '../editor/lute-autolink-patch.mjs'

const require=createRequire(import.meta.url)
const source=readFileSync(require.resolve('vditor/dist/js/lute/lute.min.js'),'utf8')
const sha=s=>createHash('sha256').update(s).digest('hex')

test('pinned vendor only; exactly the audited negative-coordinate cache bytes change',()=>{
  expect(sha(source)).toBe(LUTE_AUTOLINK_VENDOR_SHA256)
  const patched=patchLuteAutolink(source)
  expect(patchLuteAutolink(source)).toBe(patched)
  expect(sha(patched)).toBe('fa2abcb93d789be96c445e2d3b7ecc4017b259ba66b0e51777fccaad87f40c04')
  const reversed=patched
    .replace('var lmdNoColonAt=-1;g=0;','g=0;')
    .replace('aq=lmdNoColonAt>=0&&j===lmdNoColonAt+1?-1:A.IndexByte($subslice(d,j),58);lmdNoColonAt=aq===-1?j:-1;','aq=A.IndexByte($subslice(d,j),58);')
    .replace('}}lmdNoColonAt=-1;if(o<p){','}}if(o<p){')
  expect(reversed).toBe(source)
  expect(sha(readFileSync(require.resolve('vditor/dist/js/lute/lute.min.js'),'utf8'))).toBe(LUTE_AUTOLINK_VENDOR_SHA256)
})
test('unknown changed, duplicate or already modified vendor is rejected rather than guessed',()=>{
  const mutated=[
    '',source+' ',source.replace('lmdNoColonAt','other')+'lmdNoColonAt',
    source.replace('aq=A.IndexByte($subslice(d,j),58)','aq=0'),
    source.replace('prototype.parseGFMAutoLink0=function MF(b)','prototype.parseGFMAutoLink0=function ZZ(b)'),
    source+'aq=A.IndexByte($subslice(d,j),58)',
    patchLuteAutolink(source)
  ]
  for(const value of mutated)expect(()=>patchLuteAutolink(value)).toThrow(/Pinned Lute vendor/)
})
