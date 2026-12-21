import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'vitest'
import {auditCells,auditProblems,auditStates,cellKey,cleanupAudit,drawerNA,readChildOutcome,runAuditJob,sidebarNA,stopAuditChild} from './control-audit-runner.mjs'

test('matrix rejects an unsupported or empty selection instead of reporting success',()=>{
  assert.equal(auditCells().length,15)
  assert.deepEqual(auditCells('125','1440,390,390'),[{w:1440,h:900,z:125},{w:390,h:844,z:125}])
  for(const [zoom,width] of [['110','1440'],['','1440'],['100',''],['100','999'],['100','1440,999'],['100','1440,']])
    assert.throws(()=>auditCells(zoom,width),/Unsupported audit/)
  const runner=fileURLToPath(new URL('./control-audit.mjs',import.meta.url))
  const result=spawnSync(process.execPath,[runner,'after','100','999'],{
    env:{...process.env,LOCALMD_STAGED_ROOT:path.join(process.cwd(),'not-a-build')},encoding:'utf8',timeout:8000,windowsHide:true,
  })
  assert.equal(result.status,1)
  assert.match(result.stderr,/Unsupported audit width/)
})

function evidence(cell,extra,missing={}){
  const states=auditStates(extra).filter(s=>!(s in missing))
  return {cell,phase:'after',extra,index:{key:cellKey(cell),physical:[cell.w,cell.h],zoom:cell.z,states,missing,errors:[],blocked:[]},
    rows:states.map(state=>({state,frames:[{issues:[]}],interactions:[]}))}
}
test('only known drawer/splitter N/A cases count as covered',()=>{
  const [wide]=auditCells('100','1440'),[narrow]=auditCells('150','1024')
  assert.deepEqual(auditProblems(evidence(wide,false,{drawer:drawerNA})),[])
  assert.deepEqual(auditProblems(evidence(narrow,true,{'sidebar-max':sidebarNA,'sidebar-min':sidebarNA})),[])
  assert.ok(auditProblems(evidence(narrow,false,{drawer:drawerNA})).includes('unmeasured: drawer'))
  assert.ok(auditProblems(evidence(wide,false,{settings:drawerNA})).includes('unmeasured: settings'))
  assert.ok(auditProblems(evidence(wide,true,{'sidebar-min':sidebarNA})).includes('unmeasured: sidebar-min'))
  const empty=evidence(wide,false)
  empty.rows=[];empty.index.states=[]
  assert.ok(auditProblems(empty).includes('invalid state evidence'))
})
test('page and probe errors fail both phases; baseline layout findings remain collectible',()=>{
  const result=evidence(auditCells('100','1440')[0],false,{drawer:drawerNA})
  result.rows[0].frames[0].issues.push({reason:'baseline'})
  assert.match(auditProblems(result).join(),/layout issue: workspace/)
  result.phase='before'
  assert.deepEqual(auditProblems(result),[])
  result.rows[0].interactions.push({error:'CDP disconnected'})
  result.index.errors.push('page failed')
  assert.deepEqual(auditProblems(result),['execution errors: 1','measurement error: workspace'])
})

test('failed child cannot pass with old evidence; successful retry must produce passing evidence',async()=>{
  const cell=auditCells('100','1440')[0],messages=[]
  let checks=0
  const launch=()=>readChildOutcome(spawn(process.execPath,['-e','process.exit(7)'],{windowsHide:true}))
  const check=()=>{checks++;return true}
  assert.equal(await runAuditJob(cell,launch,check,e=>messages.push(e.message)),false)
  assert.equal(checks,0)
  assert.deepEqual(messages,['child exited: 7','child exited: 7'])
  assert.equal(await runAuditJob(cell,(_,trial)=>trial===1?launch():{code:0,signal:null},check,()=>{}),true)
  assert.equal(checks,1)
  assert.equal(await runAuditJob(cell,()=>({code:0,signal:null}),()=>false,()=>{}),false)
})
test('spawn error rejects cleanly and one failed cleanup does not strand the fixture process',async()=>{
  const absent=path.join(process.cwd(),'does-not-exist','audit-runner-executable')
  await assert.rejects(readChildOutcome(spawn(absent,[],{windowsHide:true})),{code:'ENOENT'})
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true})
  const done=readChildOutcome(child)
  const steps=await cleanupAudit([
    ['browser',()=>{throw Error('close failed')}],
    ['fixture process',()=>stopAuditChild(child)],
  ])
  await done
  assert.deepEqual(steps,['cleanup browser: close failed'])
})
