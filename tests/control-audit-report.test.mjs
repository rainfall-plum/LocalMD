import assert from 'node:assert/strict'
import {test} from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import {fileURLToPath} from 'node:url'
import {gzipSync} from 'node:zlib'
import {execFileSync} from 'node:child_process'
import {drawerNA,sidebarNA} from './control-audit-runner.mjs'
import {buildSignature,inspectReportCell,reportProvenance,reportVerdict} from './control-audit-report-evidence.mjs'

const wide={w:1440,h:900,z:100},narrow={w:390,h:844,z:150}
const signature = asset=>({assets:[asset],editorSHA:'sha256-editor'})
const makeIndex=(cell,rows,missing={})=>({
  ...signature('/main-A.js'),key:cell.w+'x'+cell.h+'-z'+cell.z,physical:[cell.w,cell.h],
  zoom:cell.z,states:rows.map(r=>r.state),missing,errors:[],blocked:[],
})
const row=(state='settings',other={})=>({state,shot:state+'.png',frames:[{depth:0,controls:[{}],issues:[]}],interactions:[],...other})
const verdict=(evidence,state='settings',group='after',cell=wide,issue='')=>reportVerdict(evidence,cell,group,state,issue)
const inspect=(rows=[row()],index=makeIndex(wide,rows),hasScreenshot=()=>true)=>inspectReportCell(wide,'after',index,rows,hasScreenshot)

test('valid measurement and screenshot are marked passed',()=>{
  assert.equal(verdict(inspect()).value,'通过')
})
test('failed interaction measurement is displayed rather than classified as clean',()=>{
  const rows=[row('settings',{interactions:[{error:'timed out'}]})]
  assert.deepEqual(verdict(inspect(rows)),{value:'有问题',reason:'交互量测失败'})
})
test('missing frames, empty controls and a missing screenshot cannot pass',()=>{
  assert.match(verdict(inspect([row('settings',{frames:[]})])).reason,/DOM/)
  assert.equal(verdict(inspect([row('settings',{frames:[{controls:[],issues:[]}]})])).value,'有问题')
  assert.deepEqual(verdict(inspect(undefined,undefined,()=>false)),{value:'有问题',reason:'缺少对应截图'})
})
test('initial loading can be measured without controls only if its status is actually visible',()=>{
  const status={value:'正在读取文档目录…',range:[663.23,494.3,113.53,17],overflow:false}
  const frame={depth:0,win:[1440,900],controls:[],text:[status],issues:[]}
  const r=row('loading',{frames:[frame]})
  assert.equal(verdict(inspect([r]),'loading').value,'通过')
  for(const bad of [
    {...frame,text:[]},
    {...frame,depth:1},
    {...frame,text:[{...status,value:'加载完成'}]},
    {...frame,text:[{...status,overflow:true}]},
    {...frame,text:[{...status,range:[0,0,0,17]}]},
    {...frame,text:[{...status,range:[1440,0,113.53,17]}]},
  ])assert.equal(verdict(inspect([row('loading',{frames:[bad]})]),'loading').value,'有问题')
  assert.equal(verdict(inspect([row('settings',{frames:[frame]})])).value,'有问题')
  assert.equal(verdict(inspect([r],undefined,()=>false),'loading').reason,'缺少对应截图')
  const error={...r,interactions:[{error:'probe failed'}]}
  assert.equal(verdict(inspect([error]),'loading').reason,'交互量测失败')
  assert.equal(verdict(inspect([r],{...makeIndex(wide,[r]),zoom:125}),'loading').value,'未测')
})


test('layout measurement errors remain visible even when the build provenance is invalid',()=>{
  const rows=[row('settings',{interactions:[{base:[{id:1,rect:[0,0,10,20]}],readings:{hover:[[1,[0,0,12,20]]]}}]})]
  assert.deepEqual(verdict(inspect(rows),'settings','after',wide,'构建混用'),{value:'有问题',reason:'几何量测不通过'})
})
test('empty, malformed, duplicate and stale cell records cannot yield passing results',()=>{
  for(const e of [inspect([]),inspect(null,makeIndex(wide,[])),inspect([row(),row()]),
    inspect([row()],{...makeIndex(wide,[row()]),key:'390x844-z150'}),
    inspect([row()],{states:['settings']})]){
    assert.equal(verdict(e).value,'未测')
    assert.ok(verdict(e).reason)
  }
})
test('browser execution and blocked requests are explicit unverified evidence',()=>{
  const index=makeIndex(wide,[row()])
  assert.match(verdict(inspect([row()],{...index,errors:['closing failed']})).reason,/执行错误/)
  assert.match(verdict(inspect([row()],{...index,blocked:['synthetic']})).reason,/阻止外部请求/)
})
test('only exact documented N/A in the relevant viewport is excluded',()=>{
  assert.equal(verdict(inspect([row()],makeIndex(wide,[row()],{drawer:drawerNA})),'drawer').value,'—')
  assert.equal(verdict(inspect([row()],makeIndex(wide,[row()],{drawer:'上次不适用，本次失败'})),'drawer').value,'未测')
  const valid=[row('full-ir')]
  const e=inspectReportCell(narrow,'extra-before',makeIndex(narrow,valid,{'sidebar-max':sidebarNA,'watch-warning':sidebarNA}),valid,()=>true)
  assert.equal(verdict(e,'sidebar-max','extra-before',narrow).value,'—')
  assert.equal(verdict(e,'watch-warning','extra-before',narrow).value,'未测')
  assert.equal(verdict(undefined,'sidebar-max','extra-before',narrow).value,'未测')
})
test('mixed or stale build evidence is not a browser failure and cannot pass',()=>{
  const e=inspect(),one={after:{wide:e}}, mixed={...one,'extra-after':{narrow:{j:signature('/main-B.js')}}}
  const multiple=reportProvenance(mixed)
  assert.equal(multiple.after.length,2)
  assert.match(multiple.afterProblem,/不同构建/)
  assert.match(reportProvenance(one,buildSignature(signature('/main-B.js'))).afterProblem,/不属于/)
  assert.equal(reportProvenance(one,buildSignature(signature('/main-A.js'))).afterProblem,'')
  assert.deepEqual(verdict(e,'settings','after',wide,multiple.afterProblem),{value:'未测',reason:multiple.afterProblem})
})

test('report uses the same evidence rules for all four matrices and preserves reasons',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'LocalMD-report-fixture-'))
  const dir=path.join(root,'after','1440x900-z100')
  const files=['report.md','matrix.csv','issues.json','summary.json']
  try {
    fs.mkdirSync(dir,{recursive:true})
    const rows=[row(),row('interaction-focus',{interactions:[{error:'probe failed'}]})]
    fs.writeFileSync(path.join(dir,'index.json'),JSON.stringify(makeIndex(wide,rows,{drawer:drawerNA})))
    fs.writeFileSync(path.join(dir,'geometry.json.gz'),gzipSync(JSON.stringify(rows)))
    for(const r of rows)fs.writeFileSync(path.join(dir,r.shot),'synthetic evidence marker')
    execFileSync(process.execPath,[fileURLToPath(new URL('./control-audit-report.mjs',import.meta.url))],{
      env:{...process.env,LOCALMD_STAGED_ROOT:'',LOCALMD_CONTROL_REPORT_DIR:root},
    })
    const summary=JSON.parse(fs.readFileSync(path.join(root,'summary.json'),'utf8'))
    assert.equal(summary.after.matrix.通过,1)
    assert.equal(summary.after.matrix.有问题,1)
    assert.equal(summary.after.matrix['—'],1)
    assert.equal(summary.supplementBefore.未测,135)
    const csv=fs.readFileSync(path.join(root,'matrix.csv'),'utf8')
    assert.match(csv,/"interaction-focus","有问题","after\/1440x900-z100\/interaction-focus.png","交互量测失败"/)
    assert.match(csv,/"extra-before","390x844","150","sidebar-max","未测"/)
    const report=fs.readFileSync(path.join(root,'report.md'),'utf8')
    assert.match(report,/没有与当前代码/)
    assert.doesNotMatch(report,/8 次真实列表切换的即时与稳定焦点均正确/)
  } finally{
    for(const file of files)fs.rmSync(path.join(root,file),{force:true})
    for(const file of ['index.json','geometry.json.gz','settings.png','interaction-focus.png'])
      fs.rmSync(path.join(dir,file),{force:true})
    if(fs.existsSync(dir))fs.rmdirSync(dir)
    if(fs.existsSync(path.dirname(dir)))fs.rmdirSync(path.dirname(dir))
    fs.rmdirSync(root)
  }
})
