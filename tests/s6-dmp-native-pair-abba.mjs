// Pure DMP kernel, not a browser or an end-to-end performance test.
// Rebuild only the declared synthetic fixture, and require equality to *actual*
// native input/diff/patch/replay witnesses before recording time. No real docs.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {performance} from 'node:perf_hooks'
import {patchDmpHalfMatch} from '../editor/dmp-halfmatch-patch.mjs'
const require=createRequire(import.meta.url),raw=fs.readFileSync(require.resolve('diff-match-patch'),'utf8')
const fixed=(s)=>{const m={exports:{}};Function('module','exports',s)(m,m.exports);return new m.exports()}
const orig=fixed(raw),cand=fixed(patchDmpHalfMatch(require('diff-match-patch/package.json').version,raw))
const benchDir=process.env.QA_BROWSER_EVIDENCE||'qa-evidence/control-corrected-89261e5-sv-1024.json'
const evidence=JSON.parse(fs.readFileSync(benchDir,'utf8')),row=evidence.samples[0],proofs=row.phases[0].nativeProof.proofs,ap=row.phases[1].nativeProof.proofs[0]
assert(row.pass&&row.kib===1024&&row.mode==='sv'&&row.shape==='wrapped'&&proofs.length===4)
const digest=s=>createHash('sha256').update(s).digest('hex')
const h=x=>digest(JSON.stringify(x))
const marker='CURSOR_MARKER'
const first='# Perf Alpha {perf-alpha}\n\n'+marker+' editorial anchor 😀.\n\n## Perf Beta {perf-beta}\n\nPERF_BODY_BEGIN\n\n'
const last='\n\nPERF_BODY_END\n\n##### Perf Gamma {perf-gamma}\n\n```md\n## fake title stays literal\n```\n\nPERF_TAIL_SENTINEL.\n'
const sentence='Ordinary Markdown prose about stable local documentation, exact structure and predictable editing.'
const paragraph=Array(4).fill(sentence).join('\n')+'\n\n'
const needed=1024*1024-Buffer.byteLength(first+last),count=Math.floor((needed-1)/paragraph.length),tail=needed-count*paragraph.length
let fill=paragraph.repeat(count)+(sentence+' ').repeat(Math.ceil(tail/(sentence.length+1))).slice(0,tail)
if(fill.endsWith(' '))fill=fill.slice(0,-1)+'w'
const base=first+fill+last
const edited=base.replace(/^# Perf Alpha /m,'## Perf Alpha ').replace(/^## Perf Beta /m,'### Perf Beta ').replace(/^##### Perf Gamma /m,'###### Perf Gamma ')
assert.equal(digest(Buffer.from('\ufeff'+base.replaceAll('\n','\r\n'))),row.corpus.sha.original)
assert.equal(digest(Buffer.from('\ufeff'+edited.replaceAll('\n','\r\n'))),row.saved.sha)
const caret=(s,p)=>s.slice(0,p)+'<wbr>'+s.slice(p)
const ready=caret(base,base.indexOf(marker)+marker.length),updated=caret(edited,edited.indexOf(marker)+marker.length)
assert.equal(h(updated),ap.inputSha256);assert.equal(h(ready),ap.resultSha256)
const decisions=(impl,[a,b])=>{const d=impl.diff_main(a,b,true),p=impl.patch_make(a,b,d);return {diff:h(d.map(x=>[x[0],x[1]])),patch:h(p.map(x=>[x.start1,x.start2,x.length1,x.length2,x.diffs.map(y=>[y[0],y[1]])]))}}
const signatures=[proofs[1],proofs[3]].map(v=>({diff:v.diffSha256,patch:v.patchSha256}))
let initial,picked
for(const offset of [0,base.length,base.length-1,base.indexOf(marker)]){
 const start=caret(base,offset)
 if(JSON.stringify(decisions(cand,[ready,start]))===JSON.stringify(signatures[0])){initial=start;picked=offset;break}
}
assert(initial,'could not reconstruct first native caret-position patch')
const pairs=[[ready,initial],[updated,ready]]
assert.deepEqual(decisions(cand,pairs[1]),signatures[1])
if(!process.argv.includes('--run')){console.log(JSON.stringify({preflight:true,initialOffset:picked,exactNativeWitnesses:2}));process.exit(0)}
const out=process.env.QA_EVIDENCE
assert(out&&out.endsWith('.json')&&!fs.existsSync(out))
for(const x of [orig,cand])for(const [i,pair] of pairs.entries())assert.deepEqual(decisions(x,pair),signatures[i])
const schedule=Array(10).fill(['control','candidate','candidate','control']).flat()
const result={method:'Pure native DMP diff_main+patch_make on 2 synthetic snapshot pairs, 10 interleaved ABBA blocks; both native output fingerprints checked after every timed sample. Warm, not browser. No end-to-end claims.',node:process.version,note:process.env.QA_LOAD_NOTE||'',input:[[h(ready),h(initial)],[h(updated),h(ready)]],signatures,samples:[]}
const save=()=>fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n')
fs.closeSync(fs.openSync(out,'wx'))
for(const [i,label] of schedule.entries()){
 const dmp=label==='control'?orig:cand,ops=[]
 for(const [a,b] of pairs){
  const t=performance.now(),d=dmp.diff_main(a,b,true),patch=dmp.patch_make(a,b,d),end=performance.now()
  const sig={diff:h(d.map(x=>[x[0],x[1]])),patch:h(patch.map(x=>[x.start1,x.start2,x.length1,x.length2,x.diffs.map(y=>[y[0],y[1]])]))}
  assert.deepEqual(sig,signatures[ops.length]);ops.push(end-t)
 }
 result.samples.push({block:1+Math.floor(i/4),label,opsMs:ops,totalMs:ops[0]+ops[1]});save()
}
const stats=xs=>{xs.sort((a,b)=>a-b);return {n:xs.length,p50:xs[Math.ceil(.5*xs.length)-1],p95:xs[Math.ceil(.95*xs.length)-1],min:xs[0],max:xs.at(-1)}}
result.groups=Object.fromEntries(['control','candidate'].map(t=>[t,stats(result.samples.filter(s=>s.label===t).map(s=>s.totalMs))]))
save();console.log(JSON.stringify(result.groups))
