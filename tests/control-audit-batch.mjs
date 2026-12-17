// At most two disposable Chrome profiles concurrently, to protect user's foreground machine.
import {spawn} from 'node:child_process'
import fs from 'node:fs'
import {gunzipSync} from 'node:zlib'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const repo=fileURLToPath(new URL('../',import.meta.url)),stage=process.env.LOCALMD_STAGED_ROOT,phase=process.argv[2],only=process.argv[3]
if(!stage||!['before','after'].includes(phase))throw Error('Usage: LOCALMD_STAGED_ROOT=... node tests/control-audit-batch.mjs before|after [failed]')
const hash=fs.readFileSync(path.join(stage,'dist/web/editor.sha256'),'utf8').trim(),widths=[[1440,900],[1280,800],[1024,768],[768,1024],[390,844]],jobs=widths.flatMap(([w,h])=>[100,125,150].map(z=>({w,h,z})))
function complete({w,h,z}){try{const j=JSON.parse(fs.readFileSync(path.join(repo,'docs/controls-audit',(process.env.LOCALMD_CONTROL_EXTRA==='1'?'extra-':'')+phase,w+'x'+h+'-z'+z,'index.json'),'utf8'));return j.editorSHA===hash&&!j.errors.length&&Object.values(j.missing).every(v=>v.includes('不适用'))}catch{return false}}
const queue=only==='failed'?jobs.filter(j=>!complete(j)) : jobs
async function run(){while(queue.length){const j=queue.shift();for(let trial=1;trial<=2;trial++){console.log('start',phase,j.w,j.z,trial);await new Promise(r=>spawn(process.execPath,[path.join(repo,'tests/control-audit.mjs'),phase,String(j.z),String(j.w)],{cwd:repo,env:process.env,stdio:'inherit',windowsHide:true}).on('exit',r));if(complete(j))break}}}
const count=process.env.LOCALMD_AUDIT_WORKERS==='1'?1:2
await Promise.all(Array.from({length:count},run))
if(jobs.some(j=>!complete(j)))process.exitCode=1
const group=(process.env.LOCALMD_CONTROL_EXTRA==='1'?'extra-':'')+phase;
if(phase==='after')for(const {w,h,z} of jobs){const d=path.join(repo,'docs','controls-audit',group,w+'x'+h+'-z'+z);try{
 const idx=JSON.parse(fs.readFileSync(path.join(d,'index.json'),'utf8'));
 if(idx.blocked.length||idx.errors.length)process.exitCode=1
 for(const r of JSON.parse(gunzipSync(fs.readFileSync(path.join(d,'geometry.json.gz'))))){
  if(r.frames.some(f=>f.issues.length))process.exitCode=1
  for(const i of r.interactions||[])for(const entries of Object.values(i.readings||{}))for(const [id,b] of entries){const a=i.base.find(q=>q.id===id);if(a&&a.rect.some((x,k)=>Math.abs(x-b[k])>1))process.exitCode=1}
 }
 }catch{process.exitCode=1}}
