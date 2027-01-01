import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
const [baseline,candidate,out]=process.argv.slice(2)
const old=JSON.parse(await readFile(baseline,'utf8')),next=JSON.parse(await readFile(candidate,'utf8'))
assert.equal(old.chrome,next.chrome,'browser mismatch')
const key=x=>[x.mode,x.k,x.size].join('/')
const groups=r=>Map.groupBy(r.rows,key)
const stat=(rows,field)=>{const v=rows.map(x=>x[field]).sort((a,b)=>a-b);return {n:v.length,p50:v[Math.ceil(v.length*.5)-1],p95:v[Math.ceil(v.length*.95)-1],max:v.at(-1)}}
const comparison=[],fails=[]
for(const [k,b] of groups(old)){
 const a=groups(next).get(k);assert.ok(a&&a.length===b.length&&a.length>=30,k+' sample count')
 const value={group:k,beforeFirst:stat(b,'first'),afterFirst:stat(a,'first'),beforeReady:stat(b,'ready'),afterReady:stat(a,'ready'),candidateEarlyAST:a.reduce((n,r)=>n+r.atConfirm,0),wrongPanelFrames:a.reduce((n,r)=>n+r.visiblePanelFrames,0),beforeHotFull:b.slice(1).map(r=>r.full),afterHotFull:a.slice(1).map(r=>r.full)}
 comparison.push(value)
 if(a.some((r,i)=>r.actual!==b[i].actual))fails.push(k+' selection mismatch')
 if(value.afterFirst.p95>80&&k.endsWith('/0'))fails.push(k+' first P95 >80ms')
 if(value.candidateEarlyAST!==0)fails.push(k+' AST before first paint confirmation')
 if(value.wrongPanelFrames!==0)fails.push(k+' ambiguous panel visible at least one frame')
 // Paragraph marks were already supported across all three modes. Newly
 // enabled heading and table combinations are measured, not compared against
 // old disabled/unsafe commands as if they were successful equivalents.
 if(k.includes('/para/')&&value.afterReady.p95>Math.max(value.beforeReady.p95*1.1,value.beforeReady.p95+1000/60))fails.push(k+' old capability P95 regression')
 if(k.startsWith('sv/para/')&&value.afterHotFull.some(n=>n!==0))fails.push(k+' repeated selection reparsed whole document')
}
assert.equal(next.rows.length,old.rows.length);assert.equal(next.errors.length,0)
const report={chrome:next.chrome,oldSha:old.sha256,newSha:next.sha256,comparison,fails};console.log(JSON.stringify(report,null,2));if(out)await writeFile(out,JSON.stringify(report,null,2));assert.deepEqual(fails,[])