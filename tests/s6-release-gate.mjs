// Release checks are serial. S6 timing/GC/trace campaigns are deliberately separate.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

export const s6Entries = ['lute-autolink-differential.mjs','sv-clipboard-caret.browser.mjs','task-action-strip.browser.mjs',
  'outline-descriptor-cache.browser.mjs','s6-outline-projection-cache.browser.mjs']
export function s6Environment(base,out){
  const env={...base,LOCALMD_QA_EVIDENCE:out,QA_EVIDENCE:out}
  delete env.QA_TASK_STRIP_BASELINE
  delete env.QA_TASK_STRIP_CASES
  // The old independently archived product trace is optional for a manual
  // experiment. The release always uses its own current, complete DOM oracle.
  delete env.QA_BASELINE_EVIDENCE
  return env
}
export const s6OutlineHelperRows=Object.freeze([
 ['cold direct H20+nested H1',21],
 ['warm same scope always recomputes nested',1],
 ['large ordinary paragraph, no heading changed',1],
 ['single large childList exceeds combined node budget: cold',21],
 ['warm after large insertion fallback',1],
 ['native DOM body mutation, next source revision',1],
 ['same-task top heading text mutation, root takeRecords',2],
 ['same-task marker class attribute, internal takeRecords',2],
 ['same-task explicit root attribute',2],
 ['remove explicit id, recover exact IR source marker',2],
 ['marker type attr changes explicit id',2],
 ['delivered attribute mutation',2],
 ['nested body mutation keeps nested on original path',1],
 ['move direct heading invalidates moved identity/order',2],
 ['replace direct H after its old class mutation: root retirement proves stale attrs harmless',2],
 ['delivered root retirement and later detached attribute record cannot clear unrelated H',2],
 ['remove direct heading',1],
 ['re-add prior identity after removal',2],
 ['synthetic unproven detached record: fail back completely',21],
 ['synthetic detached heading without observed retirement: fail back completely',21],
 ['noncontiguous source revision: cold',21],
 ['source revision rollback: cold',21],
 ['host authority changed: cold',21],
 ['mode/parser dialect changed: cold',21],
 ['projection epoch changed: cold',21],
 ['document identity changed: cold',21],
 ['composing/loading/blocked/reading fallback',21],
 ['authority re-enters eligible cache: cold',21],
 ['pane attr is unproven scope: cold',21],
 ['new pane fallback',21],
 ['reset before mount/page lifecycle',21],
 ['zero headings no extra observer',0],
 ['one heading no cache',1],
 ['one heading still full',1],
 ['fifteen direct below threshold',15],
 ['below threshold still full',15],
 ['sixteen direct first eligible cold',16],
 ['sixteen direct warm',0],
 ['cross below threshold clears and disconnects',15],
 ['cross above threshold rebuild cold',16],
 ['cross above warm',0],
 ['pure nested large outline never starts attrs observer',16],
 ['heading count above capacity fallback',1025],
 ['no retained entries over count capacity',1025],
 ['descriptor text above retention budget',16],
 ['no retained tuple over text capacity',16],
].map(row=>Object.freeze(row)))
const outlineOwner='outline-tuple-serialization'
const digest=sha=>typeof sha==='string'&&/^[\da-f]{64}$/i.test(sha)
const stack=s=>typeof s==='string'&&s.length>0
function verifyOutlineHelper(r){
  assert.equal(r.passed,s6OutlineHelperRows.length);assert(!r.failure)
  assert.deepEqual(r.errors,[]);assert.deepEqual(r.external,[])
  assert.equal(r.cleanup?.closed,true);assert.equal(r.cleanup?.pages,0)
  assert.deepEqual(r.rows.map(x=>[x.label,x.expected]),s6OutlineHelperRows)
  for(const row of r.rows){assert.equal(row.actual,row.expected);assert.equal(row.same,true);assert.equal(row.pass,true)}
}
function verifyOutlineBatch(b,count,full=false){
  assert.equal(b.owner,outlineOwner);assert.equal(b.nodes.length,count);assert.equal(new Set(b.nodes.map(n=>n.id)).size,count)
  assert.equal(b.tuples.length,count)
  assert(b.tuples.every((t,i)=>Array.isArray(t)&&t.length===3&&t[0]===b.nodes[i].level&&typeof t[1]==='string'&&typeof t[2]==='string'))
  assert.equal(b.markerCalls,b.markerNodes.length);assert.equal(new Set(b.markerNodes).size,b.markerCalls)
  assert(b.markerNodes.every(id=>b.nodes.some(n=>n.id===id)))
  assert(b.nodes.filter(n=>!n.top).every(n=>b.markerNodes.includes(n.id)))
  if(full)assert.deepEqual(b.markerNodes,b.nodes.map(n=>n.id))
  assert.deepEqual(b.topOracle,b.nodes.map(n=>n.top?true:null))
  assert.deepEqual(b.oracle,{count,sameNodes:true,sameTuples:true})
  assert(stack(b.scanStack)&&stack(b.tupleStack)&&(!b.markerCalls||stack(b.markerStack)))
}
function verifyOutlineState(s,count,full=false,initialNavigation=false){
  assert.deepEqual(s.errors,[]);assert.equal(s.overflow,false)
  const all=s.batches.filter(b=>b.owner===outlineOwner)
  const batches=all.filter(b=>b.pane===s.pane&&b.mode===s.mode&&b.reading===s.reading);assert(batches.length)
  if(!initialNavigation)assert.equal(batches.length,all.length)
  // The initial route may render an earlier mode before the requested mode
  // mounts. Still verify every observed full oracle; never count it as a
  // descriptor hit in the requested source projection.
  for(const b of all)verifyOutlineBatch(b,b.nodes.length,b.mode==='sv'||b.reading)
  for(const b of batches)verifyOutlineBatch(b,count,full)
  const last=batches.at(-1)
  assert.deepEqual(s.rows,last.tuples.map(([level,title])=>({title:title||'无标题',level})))
  return {last,batches}
}
function verifyOutlineOwner(r){
  assert.deepEqual(r.errors,[]);assert.deepEqual(r.external,[]);assert.deepEqual(r.contentWrites,[])
  assert.deepEqual(r.cleanup,{pages:0,portsReleased:true,fixtureRemoved:true})
  assert.deepEqual(r.cases.map(c=>c.file),['count-wysiwyg.md','count-ir.md','count-control.md'])
  assert(r.cases.every(c=>c.pass===true))
  for(const [i,mode,count,size] of [[0,'wysiwyg',128,128*1024],[1,'ir',384,384*1024]]){
    const c=r.cases[i];assert.equal(c.mode,mode);assert.equal(c.bytes,size);assert.equal(c.expectedHeadings,count)
    assert.deepEqual(c.phases.map(p=>p.label),['ordinary text mutation','one top-level heading mutation'])
    if(mode==='ir')assert.deepEqual(c.routineRead,{status:304,editable:false,outlineOnly:true,domain:c.phases[0].hostBefore.domain},'ordinary text must run inside an actual unchanged-file recheck with write authority denied')
    for(const [miss,p] of c.phases.entries()){
      assert(digest(p.beforeSHA)&&digest(p.afterSHA)&&p.beforeSHA!==p.afterSHA)
      if(miss)assert.equal(p.beforeSHA,c.phases[miss-1].afterSHA)
      assert.equal(p.samePane,true);assert.equal(p.before.frameToken,p.after.frameToken);assert.equal(p.before.pane,p.after.pane)
      assert.equal(p.before.nodes.length,count);assert.equal(p.before.tuples.length,count)
      assert.deepEqual(p.before.oracle,{count,sameNodes:true,sameTuples:true})
      assert(p.before.batches.length)
      for(const b of p.before.batches){assert.equal(b.pane,p.before.pane);assert.equal(b.mode,mode);verifyOutlineBatch(b,count)}
      if(!miss)assert(p.before.batches.some(b=>b.markerCalls===count),'cold projection must compute every heading')
      assert.deepEqual(p.before.batches.at(-1).nodes,p.before.nodes)
      assert.deepEqual(p.before.batches.at(-1).tuples,p.before.tuples)
      assert.equal(p.hostBefore.editable,true);assert.equal(p.hostAfter.editable,true)
      assert(stack(p.hostBefore.domain));assert.equal(p.hostAfter.domain,p.hostBefore.domain)
      assert.equal(p.hostAfter.seq,p.hostBefore.seq+1);assert.equal(p.hostAfter.mode,mode)
      assert.equal(p.after.mode,mode);assert.equal(p.after.reading,false)
      assert.equal(p.after.lastChange.domain,p.hostAfter.domain);assert(p.after.keys.some(k=>k.key==='x'))
      const {last,batches}=verifyOutlineState(p.after,count)
      assert(last.end>=p.after.lastChange.t)
      const prior=new Set(p.before.nodes.map(n=>n.id))
      const retained=last.nodes.filter(n=>n.top&&prior.has(n.id)).length
      assert.equal(retained,count-miss);assert.equal(p.survivingTopLevelHeadingNodes,retained)
      assert.deepEqual(p.scanMarkerCounts,batches.map(b=>b.markerCalls))
      assert.equal(batches.reduce((sum,b)=>sum+b.markerCalls,0),miss)
    }
  }
  const [initial,anchor,reference]=r.cases[2].phases
  assert.deepEqual(r.cases[2].phases.map(p=>p.label),[
    'preview full baseline: duplicate IDs, references, fold, quote, fence, comment, Setext',
    'separate actual anchor owner','reference-definition full baseline'])
  assert.equal(initial.state.mode,'sv');assert.equal(reference.state.mode,'sv')
  const start=verifyOutlineState(initial.state,8,true,true)
  verifyOutlineState(reference.state,8,true)
  assert(digest(reference.sourceSHA));assert(reference.state.keys.some(k=>k.key==='x'))
  assert.equal(anchor.state.mode,'sv');assert.deepEqual(anchor.state.errors,[]);assert.equal(anchor.state.overflow,false)
  const scans=anchor.state.batches.filter(b=>b.owner==='unclassified'&&b.markerCalls>0)
  assert(scans.length)
  for(const b of scans){
    assert.equal(b.nodes.length,8);assert.deepEqual(b.markerNodes,b.nodes.map(n=>n.id));assert.equal(b.markerCalls,8)
    assert(stack(b.scanStack)&&stack(b.markerStack)&&b.scanStack!==start.last.scanStack&&b.markerStack!==start.last.markerStack)
  }
  assert.equal(anchor.outlineOwnerStack,start.last.tupleStack)
  assert.deepEqual(anchor.anchorOwnerStacks,scans.map(b=>({scan:b.scanStack,marker:b.markerStack})))
  for(const b of anchor.state.batches.filter(b=>b.owner===outlineOwner))verifyOutlineBatch(b,8,true)
}
export function verifyS6Report(file,r){
  if(file===s6Entries[3]){verifyOutlineHelper(r);return}
  if(file===s6Entries[4]){verifyOutlineOwner(r);return}
  if(file===s6Entries[0]){
    assert(r.requested>5000 && r.passed===r.requested && r.compared>=r.requested)
    assert(!r.firstFailure && r.cleanup===true && /^[\da-f]{64}$/i.test(r.aggregateDigest))
    return
  }
  assert(s6Entries.includes(file))
  assert.deepEqual(r.errors,[]); assert.deepEqual(r.external,[]);assert.equal(r.cleanup?.closed,true)
  const minimum=file===s6Entries[1]?27:17
  assert(Array.isArray(r.cases) && r.cases.length>=minimum && new Set(r.cases.map(c=>c.id)).size===r.cases.length)
  assert(r.cases.every(c=>c.pass===true))
  if(file===s6Entries[2])assert.equal(r.baseline,false)
}
function run(){
  const dir=mkdtempSync(join(tmpdir(),'localmd-s6-release-')),files=[]
  console.log('S6 release evidence:',dir)
  for(const entry of s6Entries){
    const evidence=join(dir,entry+'.json')
    const child=spawnSync(process.execPath,[join('tests',entry)],{stdio:'inherit',env:s6Environment(process.env,evidence)})
    if(child.error||child.status!==0){console.error('S6 entry failed:',entry,child.error??child.signal??child.status,dir);return child.status||1}
    try{verifyS6Report(entry,JSON.parse(readFileSync(evidence,'utf8')))}
    catch(error){console.error('S6 evidence failed validation:',entry,dir,error);return 1}
    files.push(evidence)
  }
  if(process.env.LOCALMD_KEEP_S6_EVIDENCE!=='1'){for(const file of files)unlinkSync(file);rmdirSync(dir)}
  return 0
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))process.exitCode=run()
