// Default to one browser; opt in to two only on a suitable test machine.
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import {gunzipSync} from 'node:zlib'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {auditAssets,auditCells,auditProblems,cellKey,readChildOutcome,runAuditJob} from './control-audit-runner.mjs'

const repo=fileURLToPath(new URL('../',import.meta.url)),stage=process.env.LOCALMD_STAGED_ROOT,phase=process.argv[2],only=process.argv[3]
if(!stage||!['before','after'].includes(phase)||(only!==undefined&&only!=='failed'))throw Error('Usage: LOCALMD_STAGED_ROOT=... node tests/control-audit-batch.mjs before|after [failed]')
if(fs.realpathSync(stage)===fs.realpathSync(repo))throw Error('Isolated build required; do not run tests against production.')
const hash=fs.readFileSync(path.join(stage,'dist','web','editor.sha256'),'utf8').trim()
const assets=auditAssets(fs.readFileSync(path.join(stage,'dist','web','index.html'),'utf8'))
const extra=process.env.LOCALMD_CONTROL_EXTRA==='1',group=(extra?'extra-':'')+phase
function complete(cell){
  try {
    const dir=path.join(repo,'docs','controls-audit',group,cellKey(cell))
    const index=JSON.parse(fs.readFileSync(path.join(dir,'index.json'),'utf8'))
    if(index.editorSHA!==hash||JSON.stringify(index.assets)!==JSON.stringify(assets))return false
    const rows=JSON.parse(gunzipSync(fs.readFileSync(path.join(dir,'geometry.json.gz'))))
    return auditProblems({cell,phase,extra,index,rows}).length===0
  }catch{return false}
}
const jobs=auditCells(),queue=jobs.filter(j=>only!=='failed'||!complete(j))
if(only==='failed')console.log('Reused '+(jobs.length-queue.length)+' existing cells; running '+queue.length+' new cells.')
async function run(){
  let passed=true
  while(queue.length){
    const cell=queue.shift()
    if(!await runAuditJob(cell,(j,trial)=>{
      console.log('start',phase,cellKey(j),trial)
      return readChildOutcome(spawn(process.execPath,[path.join(repo,'tests','control-audit.mjs'),phase,String(j.z),String(j.w)],{cwd:repo,env:process.env,stdio:'inherit',windowsHide:true}))
    },complete,(e,trial)=>console.error(cellKey(cell),'trial',trial,e.message)))passed=false
  }
  return passed
}
const count=process.env.LOCALMD_AUDIT_WORKERS==='2'?2:1
const outcomes=await Promise.all(Array.from({length:count},run))
if(outcomes.includes(false))process.exitCode=1
