import {s6Entries,s6Environment,verifyS6Report,s6OutlineHelperRows} from './s6-release-gate.mjs'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'vitest'
import {historyReleaseEntries,historyReleaseEnvironment} from './s5-history-release-gate.mjs'

const {scripts} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
// Protect the existing public standalone command as well as the two nested release gates.
const required = [
  'nested-list-settings.browser', 'list-paste.browser', 'smart-lists-matrix',
  'smart-lists.browser', 'heading-split.browser', 'image-title-isolation.browser',
  'fold-smart-keys.browser', 'fold-fresh-title.browser', 'smart-code-table.browser', 'smart-edit-cross-contract.browser',
  'immediate-code-paste.browser', 'rapid-rich-selection.browser',
  'edit-context-rich.browser', 'edit-context-contract.browser',
  'rich-list-command.browser', 'rich-list-plan.browser', 'rich-tab-decisions.browser', 'rich-tab-owners.browser',
  's3-source-list-structure.browser', 'rich-enter-command.browser', 'rich-enter-plan.browser', 'clipboard-command-contract.browser',
  'ime-paste-owner.browser', 's3-cross-owner-sequence.browser', 's3-nested-table-source.browser',
  'ast-cache-contract.browser', 's4-source-list-proof.browser', 'heading-source-proof.browser', 's4-source-fidelity-contract.browser',
  'empty-task-preservation.browser', 'empty-task-tab-contract.browser', 'empty-task-workflows.browser',
  'block-controls.browser', 'block-slash.browser', 'block-gap-proof-check', 'block-gap-normalization.browser',
  'block-portable-host.browser', 'portable-copy.browser',
].map(name => `node tests/${name}.mjs`).concat('node tests/list-tab-contract.browser.mjs','node tests/s5-history-release-gate.mjs')

// These scripts are deliberately plain fail-fast npm chains, not general shell programs.
function expand(name, graph = scripts, path = []) {
  assert.ok(!path.includes(name), `recursive npm script: ${[...path, name].join(' -> ')}`)
  assert.equal(typeof graph[name], 'string', `missing npm script: ${name}`)
  return graph[name].split(/\s*&&\s*/).flatMap(command => {
    assert.ok(command && !/[;&|\r\n]/.test(command), `expected a fail-fast command in ${name}: ${command}`)
    const alias = /^npm run ([\w:-]+)$/.exec(command)
    if (alias || command === 'npm test') return expand(alias?.[1] ?? 'test', graph, [...path, name])
    assert.ok(!/^npm\s/.test(command), `unrecognized nested npm invocation: ${command}`)
    return [command]
  })
}

test('the smart-editor suite retains its existing independent entry points', () => {
  const full = expand('test:smart-editor')
  for (const entry of required) assert.equal(full.filter(c => c === entry).length, 1, entry)
  assert.equal(new Set(full).size, full.length, 'duplicate standalone smart-editor entry')
})

test.each(['verify', 'verify:release'])('%s runs every smart-editor entry exactly once', gate => {
  const all = expand(gate)
  for (const entry of expand('test:smart-editor')) {
    assert.equal(all.filter(c => c === entry).length, 1, `${gate}: ${entry}`)
  }
})

test('the old browser entry point still includes the shared immediate-paste test', () => {
  assert.equal(expand('test:browser').filter(c => c === 'node tests/immediate-code-paste.browser.mjs').length, 1)
})

test('S5 release wrapper keeps every product-history and mapping entry and removes diagnostic filters', () => {
  const expected = [
    ['s5-cross-mode-history.browser.mjs', '.'], ['s5-history-boundaries.browser.mjs'],
    ['s5-host-history-domain.browser.mjs'], ['s5-host-verified-checks.browser.mjs'],
    ['s5-empty-document-history.browser.mjs'], ['s5-paragraph-history.browser.mjs'],
    ['s5-list-history-batches.browser.mjs'], ['s5-history-budget.browser.mjs'],
    ['s5-block-selection.browser.mjs'], ['s5-structured-history.browser.mjs'],
    ['history-selection-structured.browser.mjs'], ['history-selection-fence.browser.mjs'],
  ]
  assert.deepEqual(historyReleaseEntries,expected)
  const filters=['QA_MODES','QA_CASES','QA_FIXTURE_ONLY','QA_PARAGRAPH_DIRECT','STRUCTURED_CASES','STRUCTURED_STARTS','STRUCTURED_DESTS','STRUCTURED_TIER']
  const env=historyReleaseEnvironment(Object.fromEntries(filters.map(key=>[key,'disabled'])),'new-report.json')
  for(const filter of filters) assert.ok(!(filter in env),filter)
  assert.equal(env.QA_EVIDENCE,'new-report.json')
  for(const strict of ['QA_INCLUDE_OUTDENT','QA_POINTER','QA_STRICT_NATIVE_CARET']) assert.equal(env[strict],'1')
})


test('S6 core release gates cannot be silently filtered or replaced by a partial report', () => {
  assert.deepEqual(s6Entries,['lute-autolink-differential.mjs','sv-clipboard-caret.browser.mjs','task-action-strip.browser.mjs',
    'outline-descriptor-cache.browser.mjs','s6-outline-projection-cache.browser.mjs'])
  for(const gate of ['test:smart-editor','verify','verify:release']){
    assert.equal(expand(gate).filter(x=>x==='node tests/s6-release-gate.mjs').length,1)
    assert.equal(expand(gate).filter(x=>x==='node tests/dmp-halfmatch-differential.mjs --large').length,1)
    assert.equal(expand(gate).filter(x=>x==='node tests/s6-ime-external-history.browser.mjs').length,1)
  }
  const env=s6Environment({QA_TASK_STRIP_BASELINE:'1',QA_TASK_STRIP_CASES:'default-wys',QA_BASELINE_EVIDENCE:'unowned-old.json'},'out.json')
  assert.equal(env.QA_EVIDENCE,'out.json');assert.equal(env.LOCALMD_QA_EVIDENCE,'out.json')
  assert(!('QA_TASK_STRIP_BASELINE' in env)&&!('QA_TASK_STRIP_CASES' in env)&&!('QA_BASELINE_EVIDENCE' in env))
  for(const f of s6Entries)assert.throws(()=>verifyS6Report(f,{cases:[],cleanup:{closed:true},errors:[],external:[]}))
})


test('all three pre-existing S6 report contracts remain required and valid',()=>{
  const lute={requested:6000,passed:6000,compared:6000,cleanup:true,aggregateDigest:'a'.repeat(64)}
  const browser=n=>({errors:[],external:[],cleanup:{closed:true},cases:Array.from({length:n},(_,i)=>({id:'old-'+i,pass:true}))})
  verifyS6Report(s6Entries[0],lute);verifyS6Report(s6Entries[1],browser(27))
  verifyS6Report(s6Entries[2],{...browser(17),baseline:false})
  assert.throws(()=>verifyS6Report(s6Entries[0],{...lute,passed:5999}))
  assert.throws(()=>verifyS6Report(s6Entries[1],browser(26)))
  assert.throws(()=>verifyS6Report(s6Entries[2],{...browser(17),baseline:true}))
})

const helperProof=()=>({passed:46,errors:[],external:[],cleanup:{closed:true,pages:0},
  rows:s6OutlineHelperRows.map(([label,expected])=>({label,expected,actual:expected,same:true,pass:true}))})
test('S6 outline helper requires every fixed positive and negative control, exact misses and cleanup',()=>{
  assert.equal(s6OutlineHelperRows.length,46);assert.equal(new Set(s6OutlineHelperRows.map(x=>x[0])).size,46)
  const file='outline-descriptor-cache.browser.mjs',good=helperProof();verifyS6Report(file,good)
  const bad=[
    x=>x.rows.pop(),x=>x.rows[0].actual++,x=>x.rows[0].expected++,x=>x.rows[0].same=false,
    x=>x.rows[0].pass=false,x=>x.rows[1].label=x.rows[0].label,x=>x.passed=45,
    x=>x.cleanup.closed=false,x=>x.cleanup.pages=1,x=>x.errors.push('error'),x=>x.external.push('external'),x=>x.failure='failure',
  ]
  for(const mutate of bad){const report=helperProof();mutate(report);assert.throws(()=>verifyS6Report(file,report))}
})
const outlineNodes=n=>Array.from({length:n},(_,i)=>({id:i+1,level:2,top:true}))
const outlineTuples=nodes=>nodes.map(n=>[n.level,'Heading '+n.id,''])
const outlineBatch=(mode,nodes,marks,pane=1000)=>({owner:'outline-tuple-serialization',mode,reading:false,pane,nodes,tuples:outlineTuples(nodes),
  markerCalls:marks.length,markerNodes:marks,topOracle:nodes.map(n=>n.top?true:null),oracle:{count:nodes.length,sameNodes:true,sameTuples:true},
  scanStack:'outline scan',markerStack:marks.length?'outline marker':null,tupleStack:'outline tuple',end:8})
const outlineState=(batch,host={domain:'authority'})=>({mode:batch.mode,reading:false,pane:batch.pane,frameToken:'frame-'+batch.mode,batches:[batch],
  errors:[],overflow:false,keys:[{key:'x'}],lastChange:{t:7,domain:host.domain},rows:batch.tuples.map(([level,title])=>({title,level}))})
const richOutlineProof=(mode,count,size)=>{
  const nodes=outlineNodes(count),changed=nodes.map((n,i)=>i===4?{...n,id:count+1}:n)
  const cold=outlineBatch(mode,nodes,nodes.map(n=>n.id)),body=outlineBatch(mode,nodes,[]),heading=outlineBatch(mode,changed,[count+1])
  const history=seq=>({domain:'authority',editable:true,mode,seq})
  const phases=[['ordinary text mutation',cold,body,0],['one top-level heading mutation',body,heading,1]].map(([label,before,after,miss])=>({
    label,samePane:true,beforeSHA:String(miss).repeat(64),afterSHA:String(miss+1).repeat(64),
    hostBefore:history(miss),hostAfter:history(miss+1),survivingTopLevelHeadingNodes:count-miss,scanMarkerCounts:[miss],
    before:{frameToken:'frame-'+mode,pane:before.pane,nodes:before.nodes,tuples:before.tuples,oracle:before.oracle,batches:[before]},
    after:outlineState(after,history(miss+1))
  }))
  return {file:'count-'+mode+'.md',mode,bytes:size,expectedHeadings:count,pass:true,phases,...(mode==='ir'?{routineRead:{status:304,editable:false,outlineOnly:true,domain:'authority'}}:{})}
}
const ownerProof=()=>{
  const nodes=outlineNodes(8).map((n,i)=>({...n,top:i<6})),full=outlineBatch('sv',nodes,nodes.map(n=>n.id))
  const anchor={owner:'unclassified',mode:'sv',nodes,markerCalls:8,markerNodes:nodes.map(n=>n.id),scanStack:'anchor scan',markerStack:'anchor marker'}
  return {errors:[],external:[],contentWrites:[],cleanup:{pages:0,portsReleased:true,fixtureRemoved:true},cases:[
    richOutlineProof('wysiwyg',128,128*1024),richOutlineProof('ir',384,384*1024),
    {file:'count-control.md',pass:true,phases:[
      {label:'preview full baseline: duplicate IDs, references, fold, quote, fence, comment, Setext',state:outlineState(full)},
      {label:'separate actual anchor owner',state:{...outlineState(full),batches:[anchor]},outlineOwnerStack:full.tupleStack,anchorOwnerStacks:[{scan:anchor.scanStack,marker:anchor.markerStack}]},
      {label:'reference-definition full baseline',sourceSHA:'f'.repeat(64),state:outlineState(full)}
    ]}
  ]}
}
test('S6 actual outline gate rejects missing source/owner/whole-oracle and fallback evidence',()=>{
  const file='s6-outline-projection-cache.browser.mjs';verifyS6Report(file,ownerProof())
  const first=x=>x.cases[0].phases[0],last=x=>x.cases[1].phases[1],control=x=>x.cases[2].phases
  const bad=[
    x=>x.cases.pop(),x=>x.cases[0].phases.pop(),x=>x.cases[0].pass=false,
    x=>first(x).hostAfter.domain='other',x=>first(x).hostAfter.seq=0,x=>first(x).afterSHA=first(x).beforeSHA,
    x=>first(x).samePane=false,x=>first(x).before.oracle.sameTuples=false,x=>first(x).before.batches=[],
    x=>{const b=first(x).before.batches[0];b.markerCalls=0;b.markerNodes=[]},
    x=>first(x).after.keys=[],x=>first(x).after.batches[0].oracle.sameNodes=false,
    x=>first(x).after.batches[0].oracle.sameTuples=false,x=>first(x).after.batches[0].topOracle[0]=false,
    x=>first(x).after.rows[0].title='wrong',x=>first(x).survivingTopLevelHeadingNodes=127,
    x=>{const b=last(x).after.batches[0];b.markerCalls=2;b.markerNodes.push(b.markerNodes[0])},
    x=>delete x.cases[1].routineRead,x=>x.cases[1].routineRead.status=200,x=>x.cases[1].routineRead.editable=true,x=>x.cases[1].routineRead.domain='other',
    x=>last(x).scanMarkerCounts=[0],x=>last(x).after.batches[0].oracle.count=383,
    x=>{const b=control(x)[0].state.batches[0];b.markerCalls=7;b.markerNodes.pop()},
    x=>control(x)[1].state.batches=[],x=>control(x)[1].anchorOwnerStacks=[],
    x=>control(x)[2].state.keys=[],x=>control(x)[2].state.batches[0].oracle.sameTuples=false,
    x=>x.cleanup.fixtureRemoved=false,x=>x.cleanup.portsReleased=false,x=>x.contentWrites.push({}),
    x=>x.errors.push('page error'),x=>x.external.push('external'),
  ]
  for(const mutate of bad){const report=ownerProof();mutate(report);assert.throws(()=>verifyS6Report(file,report))}
})
