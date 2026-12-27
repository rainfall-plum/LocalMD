import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createRequire} from 'node:module'
import {halfMatchBounds,patchDmpHalfMatch} from '../editor/dmp-halfmatch-patch.mjs'
const require=createRequire(import.meta.url)
const raw=fs.readFileSync(require.resolve('diff-match-patch'),'utf8')
const version=require('diff-match-patch/package.json').version
const adapted=patchDmpHalfMatch(version,raw)
assert.throws(()=>patchDmpHalfMatch('1.0.6',raw))
assert.throws(()=>patchDmpHalfMatch(version,raw+' '))
assert.equal(adapted,patchDmpHalfMatch(version,raw.replace(/\r?\n/g,'\r\n')))
const fixedDate=class extends Date {constructor(...args){super(...(args.length?args:[1000]))}static now(){return 1000}}
const instantiate=(text,clock=fixedDate)=>{const mod={exports:{}};Function('module','exports','Date',text)(mod,mod.exports,clock);return new mod.exports()}
const ref=instantiate(raw), impl=instantiate(adapted)
const nCases={short:0,window:0,full:0}
let rng=0x2c918e4a
const rnd=n=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return rng%n}
const norm=diffs=>diffs.map(x=>[x[0],x[1]])
const swap=patches=>patches.map(p=>({...p, start1:p.start2,start2:p.start1,length1:p.length2,length2:p.length1,diffs:p.diffs.map(d=>[-d[0],d[1]])}))
function full(a,b,options={}){
 const {timeout=1,deadline=9000,checklines=true}=options
 ref.Diff_Timeout=impl.Diff_Timeout=timeout
 assert.deepEqual(impl.diff_halfMatch_(a,b),ref.diff_halfMatch_(a,b))
 const x=ref.diff_main(a,b,checklines,deadline),y=impl.diff_main(a,b,checklines,deadline)
 assert.deepEqual(norm(y),norm(x))
 assert.equal(y.filter(d=>d[0]!==1).map(d=>d[1]).join(''),a)
 assert.equal(y.filter(d=>d[0]!==-1).map(d=>d[1]).join(''),b)
 const px=ref.patch_make(a,b,x),py=impl.patch_make(a,b,y)
 // patch_toText URI-encodes UTF-16 and rejects standalone surrogate units.
 // Compare structural patch data, UTF-16 inputs, flags and both actual replays.
 assert.equal(JSON.stringify(py),JSON.stringify(px))
 const undo=impl.patch_apply(py,a),redo=impl.patch_apply(swap(py),b)
 assert.equal(undo[0],b);assert(undo[1].every(Boolean));assert.equal(redo[0],a);assert(redo[1].every(Boolean))
 nCases.full++
}
const words=[''];for(let i=1;i<=5;i++)for(let j=0;j<2**i;j++)words.push(j.toString(2).padStart(i,'0'))
for(const a of words)for(const b of words){
 assert.deepEqual(impl.diff_halfMatch_(a,b),ref.diff_halfMatch_(a,b));nCases.short++
}
for(const [a,b] of [['',''],['A',''],['A','AAAA'],['aaaaab','baaaaa'],['ababa','babab'],['中文😀A','A😀文中'],['abc\ud800x','ab\udc00cx'],['x\n'.repeat(30),'a\n'.repeat(30)]]){
 for(const timeout of [-1,0,0.00001,1])for(const deadline of [0,9000])full(a,b,{timeout,deadline})
}
// Same implementation with only thresholds scaled down, for substantive
// small exhaustive/seeded window testing unrestricted by the production gate.
const tiny=instantiate(adapted.replace('m<65536','m<4').replace('const chunk=512','const chunk=1').replace('if(L<m-2048)','if(false)'))
let active=0
for(let q=0;q<2000;q++){
 const n=8+rnd(55), motif=['a','ab','ba','aaaaab','bbaa','😀x','\udc00\ud800'][rnd(7)]
 const body=motif.repeat(n).slice(0,n)
 const a=['zz'+body,body+'z',body.slice(0,n>>1)+'x'+body.slice(n>>1),body][rnd(4)]
 const b=['q'+body,body+'Q',body.slice(0,n>>1)+'j'+body.slice(n>>1),body.slice(0,rnd(n)+1)][rnd(4)]
 for(const [l,r] of [[a,b],[b,a]]){
   assert.deepEqual(tiny.diff_halfMatch_(l,r),ref.diff_halfMatch_(l,r))
   nCases.window++
 }
}
assert.equal(halfMatchBounds('a'.repeat(65535),'a'.repeat(65535),20000,'a'.repeat(16383)),null)
assert.equal(halfMatchBounds('a'.repeat(70000),'a'.repeat(65536),17000,'a'.repeat(17500)),null)
if(process.argv.includes('--large')){
 const len=66000
 for(const [name,motif] of [['repeat','aaaaaaaaab'],['line','abc abc\n'],['chinese','中文🙂·'],['surrogate','\ud800X\udc00'],['alternating','abcababcaba']]){
  const body=motif.repeat(Math.ceil(len/motif.length)).slice(0,len)
  for(const [a,b] of [['A'+body+'X','B'+body+'Y'],['L'+body+'a','\u200b'+body+'bc'],['pre<wbr>'+body+'#','pre'+body+'<wbr>##']]){
   for(const [x,y] of [[a,b],[b,a]]){
    const long=x.length>y.length?x:y,short=x.length>y.length?y:x,i=Math.ceil(long.length/4)
    if(halfMatchBounds(long,short,i,long.slice(i,i+Math.floor(long.length/4))))active++
    full(x,y)
   }
  }
 }
 // Near miss with no seed, weak witness, and a deliberately shifted long run.
 const aa='a'.repeat(66000),bb='z'.repeat(66000)
 assert.equal(halfMatchBounds(aa,bb,16500,aa.slice(16500,33000)),null)
 const miss=bb.slice(0,16000)+aa.slice(16000,34000)+bb.slice(34000)
 assert.equal(halfMatchBounds(aa,miss,16500,aa.slice(16500,33000)),null)
 assert.deepEqual(impl.diff_halfMatch_(aa,miss),ref.diff_halfMatch_(aa,miss))
 assert(active>=20)
}
console.log(JSON.stringify({allPassed:true,...nCases,productionWindowsChecked:active}))
