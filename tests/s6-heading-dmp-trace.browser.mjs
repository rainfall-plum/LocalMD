// S6 explicit heading action latency, evidence-only. Runs the actual Chrome
// toolbar and native Undo/Redo/Save against synthetic isolated documents.
// No extra parsing, DOM serialization or network operation inside the timed
// phases. All source integrity checks occur outside the action timings.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import crypto from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const out=process.env.QA_EVIDENCE
const samples=Number(process.env.QA_HEADING_SAMPLES||1)
const timeout=Number(process.env.QA_HEADING_TIMEOUT_MS||180000)
const observeMs=Number(process.env.QA_HEADING_OBSERVE_MS||500)
const driver=process.env.QA_HEADING_DRIVER||'pointer'
const action=process.env.QA_HEADING_ACTION||'demote'
const single=process.env.QA_HEADING_SINGLE||'token'
const shapes=(process.env.QA_HEADING_SHAPES||'single').split(',')
const modes=['wysiwyg','ir','sv']
const names={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const pairs=(process.env.QA_HEADING_CASES||'128:wysiwyg').split(',').map(raw=>{
 const [size,mode]=raw.split(':');assert([128,384,1024].includes(+size)&&modes.includes(mode),raw);return {kib:+size,mode}
})
assert(out&&out.endsWith('.json')&&Number.isInteger(samples)&&samples>=1&&samples<=40)
assert(Number.isInteger(observeMs)&&observeMs>=200&&observeMs<=5000)
assert(Number.isInteger(timeout)&&timeout>=15000&&['pointer','keyboard'].includes(driver)&&['promote','demote','reset'].includes(action))
assert(['token','prose'].includes(single)&&shapes.length&&new Set(shapes).size===shapes.length&&shapes.every(x=>['wrapped','single'].includes(x)))
assert(pairs.length&&new Set(pairs.map(x=>x.kib+':'+x.mode)).size===pairs.length)
// This is a targeted diagnostic, not an instrumented performance benchmark.
// Limit runs to one genuine path per invocation, unless an explicit distinct
// fixture has been reviewed. The original performance script remains intact.
assert.equal(pairs.length,1)
assert.equal(shapes.length,1)
assert.equal(samples,1)
assert.equal(action,'demote')
const cpuEvidence=out.slice(0,-5)+'.cpuprofile'
await(await fs.open(out,'wx')).close()
const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-heading-perf-s6-'))
const hash=b=>crypto.createHash('sha256').update(b).digest('hex')
const physical=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const marker='CURSOR_MARKER'
const titles=['Perf Alpha','Perf Beta','Perf Gamma']
const ids=['perf-alpha','perf-beta','perf-gamma']
const titleLevels=[1,2,5]
const first='# Perf Alpha {perf-alpha}\n\n'+marker+' editorial anchor 😀.\n\n## Perf Beta {perf-beta}\n\nPERF_BODY_BEGIN\n\n'
const last='\n\nPERF_BODY_END\n\n##### Perf Gamma {perf-gamma}\n\n'+String.fromCharCode(96).repeat(3)+'md\n## fake title stays literal\n'+String.fromCharCode(96).repeat(3)+'\n\nPERF_TAIL_SENTINEL.\n'
const sentence='Ordinary Markdown prose about stable local documentation, exact structure and predictable editing.'
const paragraph=Array(4).fill(sentence).join('\n')+'\n\n'
const round=x=>typeof x==='number'?Math.round(x*100)/100:x
function fixture(kib,shape){
 const needed=kib*1024-Buffer.byteLength(first+last)
 let fill
 if(shape==='wrapped'){
  const count=Math.floor((needed-1)/paragraph.length)
  const tail=needed-count*paragraph.length
  fill=paragraph.repeat(count)+(sentence+' ').repeat(Math.ceil(tail/(sentence.length+1))).slice(0,tail)
 }else if(single==='token')fill='w'.repeat(needed)
 else fill=(sentence+' ').repeat(Math.ceil(needed/(sentence.length+1))).slice(0,needed)
 if(fill.endsWith(' '))fill=fill.slice(0,-1)+'w'
 const original=first+fill+last
 assert.equal(Buffer.byteLength(original),kib*1024)
 const promote=original.replace(/^## Perf Beta /m,'# Perf Beta ').replace(/^##### Perf Gamma /m,'#### Perf Gamma ')
 const demote=original.replace(/^# Perf Alpha /m,'## Perf Alpha ').replace(/^## Perf Beta /m,'### Perf Beta ').replace(/^##### Perf Gamma /m,'###### Perf Gamma ')
 assert(promote!==original&&demote!==original)
 const refs={original,promote,demote}
 let longest=0,lines=0,from=0
 for(let i=0;i<=original.length;i++)if(i===original.length||original.charCodeAt(i)===10){longest=Math.max(longest,i-from);lines++;from=i+1}
 return {refs,longest,lines,normalizedBytes:Buffer.byteLength(original),utf16:original.length,physicalBytes:physical(original).length,
  hashes:Object.fromEntries(Object.entries(refs).map(([k,v])=>[k,hash(physical(v))]))}
}
const cpu=()=>os.cpus().reduce(([idle,total],x)=>[idle+x.times.idle,total+Object.values(x.times).reduce((a,b)=>a+b,0)],[0,0])
const report={
 version:1,commit:process.env.QA_COMMIT||'unlabelled',editorCsp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),
 editorSha:hash(await fs.readFile('dist/web/editor.html')),machine:{platform:os.platform(),release:os.release(),cpu:os.cpus()[0]?.model,cores:os.cpus().length,ram:os.totalmem(),node:process.version},
 requested:{samples,shapes,pairs,driver,action,single,timeout,observeMs,load:process.env.QA_LOAD_NOTE||'not otherwise guaranteed isolated'},
 definition:{
  cohort:'One actual Chrome process; fresh page/iframe per synthetic file, service/context per mode. No OS cache flush. Browser routing rejects any external request; opening figures are diagnostic and not compared with uninstrumented cache baselines.',
  corpus:'Same exact normalized UTF8 size at 128/384/1024 KiB; fixed three authored heading anchors and fenced fake title, a Unicode caret paragraph and tail sentinel. Wrapped = 4 physically wrapped prose lines per paragraph; single token = one enormous unbroken literal ASCII line, single prose (optional) = one long prose line with spaces. Physical BOM+CRLF has separately reported byte length.',
  timed:'Actual trusted pointer click or Enter on actual batch-title menu. Browser trusted-event through exact existing ordinary change then two requestAnimationFrame callbacks; key/pointerdown gesture interval separately. Driver wall separately measured. After-paint observation includes scheduled preview/native work, never folded into action-to-paint. Undo/Redo timed separately. Save/reopen/readback and draft observation excluded.',
  methods:'Passive wrappers around exposed real pinned Lute methods; timers surround the original method only. Inclusive/exclusive nested timings; method argument lengths, exact equality to original/demote/promote and marked probe classification, bounded per-phase exact RenderJSON duplicate grouping. Counts do not claim vendor-internal/prebound method visibility.',
  DOM:'Direct heading Element.replaceWith/append/prepend/remove operation timings when in an actual phase (exclusive operation only, not entire layout); Lute full DOM rendering and serialization measured separately. End-to-end residual includes JS planner, AST parse/stringify, history, DOM, scheduling, paint opportunities, not pure DOM CPU.',
  longtasks:'Editor iframe PerformanceObserver longtask >=50 ms overlapping phase; no compositor actual paint assertion. No P95 reported for <20 complete original samples, no P95 for partial/failing cohort.',
  integrity:'Exact observed existing domain-tagged change payload, persisted draft equality, source bytes/mtime unchanged until one explicit accepted save, actual Undo/Redo, preserved all three heading anchors and literal fenced title, final reopen exact source and unchanged mtime. No synthetic user edit, no explicit extra Lute parse to verify performance.'
 },
 nativeDefinition:{
  scope:'Trace only real owner objects supplied by the installed native history receipt or availability hooks. No synthetic history calls, stack writes, or parser changes. Timed methods delegate their original receiver and arguments. Nested inclusive/exclusive timing; no per-character prefix/suffix wrapper. Up to 512 records per phase; report dropped count.',
  proof:'Retain bounded synthetic fixture-only references to actual top-level diff and patch inputs/outputs, never serialize native strings into reports. After the measured phase independently reconstruct both diff sides, verify actual native patch_apply success flags and exact original/new native snapshot (including caret mark); the original source/draft/save/reload and actual keyboard gates remain unchanged.',
  cpu:'Chrome DevTools Profiler enabled only around measured real pointer/keyboard title action. Prefer the frame-specific CDP target; use page CDP only if the iframe shares parent renderer. Preserve raw profile + actual target info, sampled inclusive/exclusive ancestry. This diagnostic is not a P95 or uninstrumented measurement.'
 },
 errors:[],external:[],samples:[],summaries:[],cleanup:{}
}
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const until=async(fn,label,ms=timeout)=>{const end=Date.now()+ms;do{if(await fn())return;await new Promise(r=>setTimeout(r,50))}while(Date.now()<end);throw Error('Timeout: '+label)}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const percentile=(ms,p)=>ms.slice().sort((a,b)=>a-b)[Math.max(0,Math.ceil(ms.length*p)-1)]

function instrument(){
 if(window===parent){
  localStorage.setItem('localmd.ui.allowMarkdownConversion','false')
  localStorage.setItem('localmd.ui.startup','"blank"')
  return
 }
 const methods=['RenderJSON','Md2HTML','Md2VditorDOM','Md2VditorIRDOM','VditorDOM2Md','VditorIRDOM2Md','SpinVditorDOM','SpinVditorIRDOM','HTML2VditorDOM','HTML2VditorIRDOM']
 const now=()=>performance.now()
 const fresh=(name,prior='',next='')=>({name,prior,next,started:now(),calls:[],dom:[],events:[],changes:[],native:[],nativeDropped:0,pointer:null,keydown:null,commandAt:null,changeAt:null,paintAt:null})
 const s=window.qaHeadingPerf={frame:crypto.randomUUID(),instances:0,hooks:[],long:[],phase:fresh('open'),refs:null,history:undefined,groups:[],groupUnits:0}
 s.configure=refs=>{s.refs=refs}
 let nativeProofs=[],measuredPatch,proofUnits=0,proofDropped=0
 s.begin=(name,prior,next)=>{s.phase=fresh(name,prior,next);s.groups=[];s.groupUnits=0;nativeProofs=[];proofUnits=0;proofDropped=0}
 s.read=()=>{
  const phase=s.phase,end=now()
  return {...phase,ended:end,instances:s.instances,hooks:[...s.hooks],frame:s.frame,history:s.history,nativeHooks:[...s.nativeHooks],nativeHookErrors:[...s.nativeHookErrors],long:s.long.filter(l=>l.start+l.ms>=phase.started&&l.start<=end)}
 }
 // Native wrapper installation is driven solely by the genuine app hook.
// Owner identity is never learned by enumerating global objects or inventing
// another Vditor. Keep the application's original receipt/availability/etc.
// decisions, exceptions and receiver intact. Missing hooks fail the fixture.
 s.nativeHooks=[]
 s.nativeHookErrors=[]
 const installed=new WeakSet(),nativeStack=[]
 function proof(entry,args,value){
  if(entry.depth>0&&nativeStack.some(p=>p.name===entry.name))return
  if(!['diff_main','patch_make','patch_apply'].includes(entry.name))return
  if(s.phase.name==='open')return
  if(nativeProofs.length>=48){proofDropped++;return}
  let a,b
  if(entry.name==='patch_apply'){a=args[1];b=Array.isArray(value)?value[0]:undefined}
  else{a=args[0];b=args[1]}
  if(typeof a!=='string'||typeof b!=='string'){proofDropped++;return}
  // Two native commits, with both diff and patch witnesses. Four near-1 Mi
  // pairs plus caret/heading markers slightly exceed 8 Mi UTF-16 units.
  if(a.length+b.length+proofUnits>9*1024*1024){proofDropped++;return}
  proofUnits+=a.length+b.length
  if(entry.name==='patch_make'){
   if(!Array.isArray(value)||value.length===0)return
   const data={kind:entry.name,a,b,diffs:args[2],patches:value.length,rawPatch:value}
   nativeProofs.push(data)
   // Vditor generates inverse (current -> prior) patches. Retain the last
   // real nonempty measured patch's sides to compare the actual Undo and
   // native reversed Redo. No added call to patch_apply, no stack mutation.
   if(s.phase.name==='measured-heading')measuredPatch={current:a,prior:b,patch:value}
  }else if(entry.name==='patch_apply'){
   nativeProofs.push({kind:entry.name,a,b,flags:Array.isArray(value[1])?[...value[1]]:null,samePatch:args[0]===measuredPatch?.patch})
  }else if(Array.isArray(value))nativeProofs.push({kind:entry.name,a,b,diffs:value})
 }
 function wrapNative(self,name,receiver){
  const original=self?.[name]
  if(typeof original!=='function')return false
  self[name]=function qaNativeTrace(...args){
   const phase=s.phase,parent=nativeStack.at(-1),entry={name,receiver,depth:nativeStack.length,start:now(),ms:0,exclusiveMs:0,children:0,ok:false,inputUnits:args.map(v=>typeof v==='string'?v.length:null)}
   let value,completed=false
   nativeStack.push(entry)
   const recorded=phase.native.length<512
   if(recorded)phase.native.push(entry);else phase.nativeDropped++
   try{value=Reflect.apply(original,this,args);completed=true;entry.ok=true;return value}
   finally{
    const stop=now();entry.ms=stop-entry.start;entry.exclusiveMs=Math.max(0,entry.ms-entry.children)
    nativeStack.pop()
    if(parent)parent.children+=entry.ms
    entry.resultUnits=typeof value==='string'?value.length:null; if(name==='patch_make'&&Array.isArray(value))entry.patchCount=value.length
    if(completed){
     const outside=now()
     try{proof(entry,args,value)}catch(e){if(s.nativeHookErrors.length<20)s.nativeHookErrors.push('proof: '+String(e).slice(0,250))}
     entry.instrumentMs=now()-outside
    }
   }
  }
  if(!s.nativeHooks.includes(receiver+'.'+name))s.nativeHooks.push(receiver+'.'+name)
  return true
 }
 function attachOwner(owner){
  try{
   const undo=owner?.undo
   if(!undo||installed.has(undo))return
   installed.add(undo)
   for(const method of ['takePending','addToUndoStack','addCaret'])wrapNative(undo,method,'Undo')
   const dmp=undo.dmp
   if(!dmp)throw Error('real Undo instance did not expose its original DMP')
   for(const method of ['diff_main','diff_halfMatch_','patch_make','patch_apply'])if(!wrapNative(dmp,method,'DMP'))throw Error('missing real DMP method '+method)
  }catch(e){if(s.nativeHookErrors.length<20)s.nativeHookErrors.push('real owner: '+String(e).slice(0,250))}
 }
 let hooked
 Object.defineProperty(window,'localNativeHistory',{configurable:true,get(){return hooked},set(value){
  if(!value){hooked=value;return}
  const original=value
  hooked={...original}
  for(const key of ['receipt','availability','allow','boundary'])if(typeof original[key]==='function')hooked[key]=function(owner,...args){
   attachOwner(owner)
   return Reflect.apply(original[key],this,[owner,...args])
  }
 }})
 // Outside the action-to-paint timing, independently reconstruct the two
 // sides from the actual diff array and observe native patch_apply results.
 // Do not call DMP again. No raw snapshot strings leave the isolated frame.
 s.proveNative=async()=>{
  // Hash only synthetic evidence after the measured interval, never emit text.
  // JSON string encoding also distinguishes individual UTF-16 surrogate units.
  const digest=async v=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(v)))),b=>b.toString(16).padStart(2,'0')).join('')
  const parts=[]
  for(const p of nativeProofs){
   if(p.kind==='patch_apply'){
    const undo=s.phase.name==='undo',redo=s.phase.name==='redo'
    parts.push({kind:p.kind,inputUnits:p.a.length,resultUnits:p.b.length,
     inputSha256:await digest(p.a),resultSha256:await digest(p.b),
     flags:p.flags?.length,allFlagsTrue:!!p.flags?.length&&p.flags.every(Boolean),
     samePatch:p.samePatch,expectedInput:undo?p.a===measuredPatch?.current:redo?p.a===measuredPatch?.prior:null,
     expectedOutput:undo?p.b===measuredPatch?.prior:redo?p.b===measuredPatch?.current:null})
   }else{
    const diffs=Array.isArray(p.diffs)?p.diffs:[]
    let valid=Array.isArray(p.diffs)
    const a=[],b=[]
    for(const d of diffs){
     if(!Array.isArray(d)||![-1,0,1].includes(d[0])||typeof d[1]!=='string'){valid=false;break}
     if(d[0]!==1)a.push(d[1]);if(d[0]!==-1)b.push(d[1])
    }
    parts.push({kind:p.kind,inputUnits:p.a.length,otherUnits:p.b.length,diffParts:diffs.length,
     reconstructFirst:valid&&a.join('')===p.a,reconstructSecond:valid&&b.join('')===p.b,patches:p.patches,
     diffSha256:await digest(diffs.map(d=>[d[0],d[1]])),patchSha256:p.rawPatch?await digest(p.rawPatch.map(v=>[v.start1,v.start2,v.length1,v.length2,v.diffs.map(d=>[d[0],d[1]])])):undefined})
   }
  }
  return {phase:s.phase.name,proofs:parts,measuredPatchAvailable:!!measuredPatch,retainedUnits:proofUnits,proofDropped}
 }
 const classify=(text,phase)=>{
  if(typeof text!=='string')return []
  const labels=[]
  for(const k of ['original','promote','demote'])if(s.refs?.[k]===text)labels.push(k)
  if(phase.prior&&s.refs?.[phase.prior]===text)labels.push('exact-prior')
  if(phase.next&&s.refs?.[phase.next]===text)labels.push('exact-target')
  if(text.includes('LOCALMDHEADINGPROBE'))labels.push('marked-probe')
  return labels
 }
 const observer=new PerformanceObserver(list=>{
  for(const x of list.getEntries())if(s.long.length<2048)s.long.push({start:x.startTime,ms:x.duration})
 })
 observer.observe({type:'longtask',buffered:true})
 function trusted(e){
  if(!e.isTrusted)return
  const phase=s.phase
  if(e.type==='pointerdown'||e.type==='click'){
   const action=e.target instanceof Element?e.target.closest('button[data-lmd-heading-action]'):null
   if(!action)return
   phase.events.push({type:e.type,action:action.getAttribute('data-lmd-heading-action'),t:now(),trusted:true})
   if(e.type==='pointerdown')phase.pointer=now()
   if(e.type==='click')phase.commandAt??=now()
  }else{
   const target=e.target instanceof Element?e.target.closest('button[data-lmd-heading-action]'):null
   phase.events.push({type:e.type,key:e.key,ctrl:e.ctrlKey,action:target?.getAttribute('data-lmd-heading-action')??undefined,t:now(),trusted:true})
   if(e.key==='Enter'&&target||e.ctrlKey&&['z','y'].includes(e.key.toLowerCase())){phase.keydown=now();phase.commandAt??=phase.keydown}
  }
 }
 for(const name of ['pointerdown','click','keydown'])addEventListener(name,trusted,true)
 addEventListener('message',e=>{
  if(e.source!==parent||e.data?.type!=='connect'||e.ports.length!==1)return
  e.ports[0].addEventListener('message',ev=>{
   if(ev.data?.history)s.history={domain:ev.data.history.domain,seq:ev.data.history.seq,editable:ev.data.history.editable}
  })
 },true)
 const post=MessagePort.prototype.postMessage
 MessagePort.prototype.postMessage=function(data,...rest){
  const phase=s.phase
  const stamp=now()
  if(data?.type==='change'&&typeof data.value==='string'){
   const exact=classify(data.value,phase)
   phase.changes.push({t:stamp,exact,units:data.value.length,domain:data.domain})
   if(phase.next&&s.refs?.[phase.next]===data.value){
    phase.changeAt=stamp
    requestAnimationFrame(()=>requestAnimationFrame(()=>{if(s.phase===phase)phase.paintAt=now()}))
   }
  }
  return Reflect.apply(post,this,[data,...rest])
 }
 const seen=new WeakSet(),stack=[]
 let bridge
 Object.defineProperty(window,'localLute',{configurable:true,get(){return bridge},set(decorate){
  bridge=(...args)=>{
   const lute=decorate(...args)
   if(seen.has(lute))return lute
   seen.add(lute);const instance=++s.instances
   for(const name of methods){
    const original=lute[name];if(typeof original!=='function')continue
    if(!s.hooks.includes(name))s.hooks.push(name)
    lute[name]=function(input,...rest){
     const phase=s.phase,entry={name,instance,start:0,ms:0,exclusiveMs:0,children:0,depth:stack.length,ok:false,inputUnits:typeof input==='string'?input.length:null}
     const index=phase.calls.length;phase.calls.push(entry)
     const outer=stack.at(-1);stack.push(entry)
     let value
     entry.start=now()
     try{value=Reflect.apply(original,this,[input,...rest]);entry.ok=true;return value}
     catch(err){entry.error=String(err).slice(0,220);throw err}
     finally{
      const stop=now();entry.ms=stop-entry.start;entry.exclusiveMs=Math.max(0,entry.ms-entry.children)
      stack.pop();if(outer)outer.children+=entry.ms
      const overheadStart=now()
      entry.outputUnits=typeof value==='string'?value.length:null
      if(typeof input==='string'){
       entry.exact=classify(input,phase)
       entry.full=input.includes('CURSOR_MARKER')&&input.includes('PERF_TAIL_SENTINEL')
       if(name==='RenderJSON'){
        const same=s.groups.find(x=>x.input===input)
        if(same)entry.duplicateOf=same.index
        else if(s.groups.length<12&&s.groupUnits+input.length<=12*1024*1024){
         s.groups.push({input,index});s.groupUnits+=input.length
        }
       }
      }
      entry.instrumentMs=now()-overheadStart
     }
    }
   }
   return lute
  }
 }})
 // The heading command replaces only wrappers and reuses children. Do not
 // time a global DOM tree traversal; observe these actual native operations.
 for(const name of ['replaceWith','append','prepend','remove']){
  const raw=Element.prototype[name]
  if(typeof raw!=='function')continue
  Element.prototype[name]=function(...args){
   if(!s.phase.commandAt||!/^H[1-6]$/.test(this.tagName))return Reflect.apply(raw,this,args)
   const start=now(),phase=s.phase
   try{return Reflect.apply(raw,this,args)}
   finally{if(phase.dom.length<256)phase.dom.push({name,tag:this.tagName,start,ms:now()-start})}
  }
 }
}
function summarize(phase){
 const calls=phase.calls||[],byName={}
 for(const x of calls){
  const r=byName[x.name]??={count:0,inclusiveMs:0,exclusiveMs:0,longestMs:0,duplicate:0,beforePaintCount:0,beforePaintMs:0,afterPaintCount:0,afterPaintMs:0}
  r.count++;r.inclusiveMs+=x.ms;r.exclusiveMs+=x.exclusiveMs;r.longestMs=Math.max(r.longestMs,x.ms);if(x.duplicateOf!==undefined)r.duplicate++
  if(phase.paintAt!=null&&x.start>=phase.paintAt){r.afterPaintCount++;r.afterPaintMs+=x.ms}else{r.beforePaintCount++;r.beforePaintMs+=x.ms}
 }
 const start=phase.commandAt??phase.started,end=phase.paintAt??phase.ended
 const actual=phase.commandAt!==null&&phase.commandAt!==undefined&&phase.paintAt!=null
 const exposedTopLevel=calls.filter(x=>x.depth===0&&x.start>=start&&x.start<=end).reduce((a,x)=>a+x.ms,0)
 return {gestureToPaintOpportunityMs:actual?round(end-(phase.keydown??phase.pointer??start)):null,afterPaintExposedTopLevelMs:phase.paintAt==null?null:round(calls.filter(x=>x.depth===0&&x.start>=phase.paintAt).reduce((a,x)=>a+x.ms,0)),eventToExactChangeMs:phase.commandAt!==null&&phase.commandAt!==undefined&&phase.changeAt!=null?round(phase.changeAt-phase.commandAt):null,
  eventToPaintOpportunityMs:actual?round(end-start):null,exposedTopLevelMs:round(exposedTopLevel),
  unattributedWithinPaintMs:actual?round(Math.max(0,end-start-exposedTopLevel)):null,
  headingDomOperationCount:phase.dom.length,headingDomOperationMs:round(phase.dom.reduce((a,x)=>a+x.ms,0)),
  instrumentMs:round(calls.reduce((a,x)=>a+(x.instrumentMs||0),0)),
  methods:Object.fromEntries(Object.entries(byName).map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([key,value])=>[key,round(value)]))])),
  timedLongTasks:phase.long.filter(l=>l.start+l.ms>=start&&l.start<=end).map(l=>({start:round(l.start-start),ms:round(l.ms)}))
 }
}

async function startCpuProfile(ctx,page,frame){
 let cdp,attachment='frame-target',fallback
 try{cdp=await ctx.newCDPSession(frame)}
 catch(e){
  // A non-OOP frame does not own a CDP target; its parent Page session
  // profiles that same renderer. Any unrelated/other error stays visible.
  fallback=String(e.message||e)
  if(!/not (?:a )?(?:an )?independent|does not have a separate|does not have its own|not a separate|no separate|not own|not a target|frame does not have|not associated with a CDP target|no target/i.test(fallback))throw e
  attachment='shared-page-target'
  cdp=await ctx.newCDPSession(page)
 }
 let started=false
 try{
  const {targetInfo}=await cdp.send('Target.getTargetInfo')
  await cdp.send('Profiler.enable')
  await cdp.send('Profiler.setSamplingInterval',{interval:1000})
  await cdp.send('Profiler.start');started=true
  return {cdp,attachment,target:{targetId:targetInfo.targetId,type:targetInfo.type,url:targetInfo.url},fallback}
 }finally{if(!started)await cdp.detach().catch(()=>{})}
}
async function finishCpuProfile(handle){
 if(!handle)return
 const {cdp,attachment,target,fallback}=handle
 try{
  const {profile}=await cdp.send('Profiler.stop')
  const encoded=JSON.stringify(profile),digest=hash(encoded)
  await fs.writeFile(cpuEvidence,encoded,{flag:'wx'})
  const parents=new Map(),nodes=new Map()
  for(const n of profile.nodes){nodes.set(n.id,n);for(const child of n.children||[])parents.set(child,n.id)}
  const totals={},exclusive={}
  const frames=new Map(),samples=profile.samples||[],deltas=profile.timeDeltas||[]
  for(let i=0;i<samples.length;i++){
   const weight=deltas[i]??0,leaf=nodes.get(samples[i])
   if(!leaf)continue
   const key=n=>n.callFrame.functionName+'@'+n.callFrame.url+':'+n.callFrame.lineNumber+':'+n.callFrame.columnNumber
   const rawKey=key(leaf)
   exclusive[rawKey]=(exclusive[rawKey]||0)+weight
   let current=leaf.id;const seen=new Set()
   while(current&&!seen.has(current)){
    seen.add(current);const node=nodes.get(current)
    if(!node)break
    const label=key(node)
    totals[label]=(totals[label]||0)+weight
    frames.set(label,node.callFrame)
    current=parents.get(current)
   }
  }
  const top=(table)=>Object.entries(table).sort((a,b)=>b[1]-a[1]).slice(0,30).map(([key,us])=>({key,ms:round(us/1000)}))
  return {rawFile:path.basename(cpuEvidence),rawSha256:digest,attachment,target,fallback,
   intervalUs:1000,samples:samples.length,sampledMs:round(deltas.reduce((a,b)=>a+b,0)/1000),
   inclusive:top(totals),exclusive:top(exclusive),
   nativeObserved:[...frames.keys()].filter(x=>/qaNativeTrace|diff_halfMatch|diff_main|patch_make|addToUndoStack/.test(x)),
   editorObserved:[...frames.keys()].some(x=>x.includes('/editor.html'))}
 }finally{
  await cdp.send('Profiler.disable').catch(()=>{})
  await cdp.detach().catch(()=>{})
 }
}
function nativeSummary(entries){
 const by={}
 for(const x of entries){
  const key=x.receiver+'.'+x.name
  const r=by[key]??={count:0,inclusiveMs:0,exclusiveMs:0,maxMs:0,instrumentMs:0}
  r.count++;r.inclusiveMs+=x.ms;r.exclusiveMs+=x.exclusiveMs;r.maxMs=Math.max(r.maxMs,x.ms);r.instrumentMs+=x.instrumentMs||0
 }
 return Object.fromEntries(Object.entries(by).map(([k,v])=>[k,Object.fromEntries(Object.entries(v).map(([n,x])=>[n,round(x)]))]))
}
let browser,svc,ctx,p
try{
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 for(const mode of modes){
  const current=pairs.filter(x=>x.mode===mode)
  if(!current.length)continue
  const temp=path.join(root,mode),notes=path.join(temp,'notes');await fs.mkdir(notes,{recursive:true})
  const fixtures=new Map(),rows=[]
  for(const item of current)for(const shape of shapes){
   const key=item.kib+':'+shape,fixtureData=fixture(item.kib,shape);fixtures.set(key,fixtureData)
   for(let rep=1;rep<=samples;rep++){
    const id=['title',mode,item.kib,shape,rep].join('-');rows.push({id,kib:item.kib,shape,rep,key})
    await fs.writeFile(path.join(notes,id+'.md'),physical(fixtureData.refs.original))
   }
  }
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});cfg.lan.sharesFile=path.join(temp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode=mode
  Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450})
  const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680)
  svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
  ctx=await browser.newContext({viewport:{width:1440,height:900}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
  await ctx.addInitScript(instrument)
  const boot=await ctx.newPage();boot.setDefaultTimeout(timeout);await boot.goto(svc.ticket(),{waitUntil:'domcontentloaded',timeout})
  await boot.getByRole('button',{name:/\u8bbe\u7f6e/}).first().waitFor({timeout})
  const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return (await r.json()).docs})
  await boot.close()
  for(const c of rows){
   const data=fixtures.get(c.key),refs=data.refs,doc=docs.find(x=>x.path===c.id+'.md');assert(doc)
   const file=path.join(notes,c.id+'.md'),apiPath='/api/docs/'+encodeURIComponent(doc.docId),original=physical(refs.original)
   const initialStamp=(await fs.stat(file,{bigint:true})).mtimeNs
   const row={id:c.id,mode,kib:c.kib,shape:c.shape,rep:c.rep,action,driver,stage:'open',
    corpus:{longestLineUtf16:data.longest,lines:data.lines,normalizedBytes:data.normalizedBytes,utf16:data.utf16,physicalBytes:data.physicalBytes,sha:data.hashes},
    phases:[],putRequests:[],writes:[],pass:false}
   report.samples.push(row)
   p=await ctx.newPage();p.setDefaultTimeout(timeout)
   p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
   p.on('request',q=>{
    const u=new URL(q.url());if(q.method()==='PUT'&&u.pathname.startsWith(apiPath+'/')&&/\/(content$|drafts\/)/.test(u.pathname)){
     const text=q.postDataJSON()?.text;row.putRequests.push({kind:u.pathname.endsWith('/content')?'content':'draft',exact:Object.keys(refs).filter(k=>refs[k]===text),bytes:typeof text==='string'?Buffer.byteLength(text):null})
    }
   })
   p.on('response',r=>{
    const u=new URL(r.url()),q=r.request()
    if(q.method()==='PUT'&&u.pathname.startsWith(apiPath+'/')&&/\/(content$|drafts\/)/.test(u.pathname)){
     const text=q.postDataJSON()?.text
     row.writes.push({kind:u.pathname.endsWith('/content')?'content':'draft',status:r.status(),exact:Object.keys(refs).filter(k=>refs[k]===text),bytes:typeof text==='string'?Buffer.byteLength(text):null})
    }
   })
   const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html'))
   let activeMode=mode
   const pane=()=>f.locator(activeMode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+activeMode+' > .vditor-reset:visible')
   const ready=async m=>{
    await f.locator('html[data-mode='+m+']').waitFor({state:'attached',timeout});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor({timeout});await pane().waitFor({timeout})
    assert.equal(await f.locator('#guard').isVisible(),false,'unexpected format guard')
    assert.equal(await pane().evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly&&!e.disabled:e.isContentEditable),true,'editor not editable')
   }
   const choose=async m=>{if(await fr().evaluate(()=>document.documentElement.dataset.mode)!==m)await p.getByRole('button',{name:names[m],exact:true}).click({timeout});activeMode=m;await ready(m)}
   const wire=()=>fr().evaluate(()=>window.qaHeadingPerf.read())
   const visible=async key=>{
    const text=refs[key]
    if(activeMode==='sv'){
     assert.equal(await pane().inputValue(),text)
     return {levels:[...text.matchAll(/^(#{1,6}) Perf (?:Alpha|Beta|Gamma) \{perf-(?:alpha|beta|gamma)\}$/gm)].map(x=>x[1].length),ids}
    }
    const levels=await pane().locator(':scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > h5,:scope > h6').evaluateAll(es=>es.map(e=>({level:+e.tagName[1],id:e.getAttribute('data-id'),markers:[...e.querySelectorAll('[data-type=heading-id]')].map(n=>n.textContent),text:[...e.childNodes].filter(n=>!(n instanceof Element&&['heading-marker','heading-id'].includes(n.getAttribute('data-type')))).map(n=>n.textContent).join('')})))
    const expected=key==='original'?titleLevels:key==='demote'?[2,3,6]:[1,1,4]
    assert.deepEqual(levels.map(x=>x.level),expected,'heading level')
    if(activeMode==='ir'){
     // IR exposes exact authored IDs in a separate literal marker span, not the WYS data-id attribute.
     assert.deepEqual(levels.map(x=>x.markers.map(t=>t.trim())),ids.map(id=>['{'+id+'}']),'exact IR authored heading markers')
    }else assert.deepEqual(levels.map(x=>x.id),ids,'authored heading ID')
    assert.deepEqual(levels.map(x=>activeMode==='ir'?x.text.trim():x.text),titles,'untouched title text')
    assert.equal(await pane().locator(':scope > p').last().textContent(),'PERF_TAIL_SENTINEL.','adjacent tail')
    return {levels:levels.map(x=>x.level),ids:levels.map(x=>activeMode==='ir'?x.markers[0]?.trim().slice(1,-1):x.id),markers:levels.map(x=>x.markers)}
   }
   const place=async key=>{
    if(activeMode==='sv'){
     await pane().click();await pane().evaluate((e,at)=>{e.focus();e.setSelectionRange(at,at)},refs[key].indexOf(marker)+marker.length)
    }else{
     const para=pane().locator(':scope > p').first();await para.click();await para.evaluate((e,word)=>{const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=walker.nextNode();n;n=walker.nextNode()){const i=n.data.indexOf(word);if(i>=0){getSelection().collapse(n,i+word.length);return}}throw Error('fixture caret absent')},marker)
    }
   }
   const caret=async key=>pane().evaluate((e,{mode,absolute,marker})=>{
    if(mode==='sv')return {focused:document.activeElement===e,anchor:e.selectionStart,focus:e.selectionEnd,expected:absolute,atMarker:e.selectionStart===absolute&&e.selectionEnd===absolute}
    const sel=getSelection(),para=e.querySelector(':scope > p')
    if(!para||!sel.anchorNode||!sel.focusNode||!para.contains(sel.anchorNode)||!para.contains(sel.focusNode))return {focused:document.activeElement===e,atMarker:false}
    const offset=(n,i)=>{const r=document.createRange();r.selectNodeContents(para);r.setEnd(n,i);return r.toString().length}
    return {focused:document.activeElement===e,anchor:offset(sel.anchorNode,sel.anchorOffset),focus:offset(sel.focusNode,sel.focusOffset),expected:marker.length,atMarker:offset(sel.anchorNode,sel.anchorOffset)===marker.length&&offset(sel.focusNode,sel.focusOffset)===marker.length}
   },{mode:activeMode,absolute:refs[key].indexOf(marker)+marker.length,marker})
   const contentCount=()=>row.putRequests.filter(x=>x.kind==='content').length
   const draftExact=async expected=>{
    const wanted=refs[expected]
    await until(async()=>{const r=await p.request.get(svc.origin+apiPath);assert(r.ok());const j=await r.json();return wanted===refs.original?!j.drafts.length:j.drafts.some(d=>d.text===wanted)},'durable exact '+expected+' draft')
   }
   const originalUntouched=async()=>{assert.equal(contentCount(),0);assert.deepEqual(await fs.readFile(file),original);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,initialStamp)}
   async function phase(label,prior,next,trigger){
    const before=await wire()
    await fr().evaluate(({label,prior,next})=>window.qaHeadingPerf.begin(label,prior,next),{label,prior,next})
    let handle,driverReturn,end
    if(label==='measured-heading')handle=await startCpuProfile(ctx,p,fr())
    const t=performance.now()
    try{
     await trigger()
     driverReturn=performance.now()-t
     await until(async()=>{const s=await wire();return s.changeAt!=null&&s.paintAt!=null&&s.changes.some(v=>v.exact.includes('exact-target'))},'exact action change and two paint opportunities '+label)
     end=performance.now()
    }finally{
     if(handle)row.cpuProfile=await finishCpuProfile(handle)
    }
    await p.waitForTimeout(observeMs);const rec=await wire()
    assert.equal(rec.frame,before.frame,'unexpected editor remount')
    assert(before.history?.domain&&rec.history?.domain===before.history.domain,'unexpected history authority change')
    assert(rec.changes.every(x=>x.domain===before.history.domain),'stale/untagged ordinary edit')
    assert(rec.events.some(e=>e.trusted&&(e.type==='click'||e.type==='keydown')),'real command input missing')
    assert(rec.calls.every(x=>x.ok),'real Lute method failed')
    assert(rec.changes.every(x=>x.exact.includes('exact-target')||x.exact.includes('exact-prior')),'unexpected normalized source event')
    const proof=await fr().evaluate(()=>window.qaHeadingPerf.proveNative())
    const result={label,prior,next,driverReturnMs:round(driverReturn),driverWallThroughPaintObservationMs:round(end-t),driverWallIncludingDeferredObservationMs:round(performance.now()-t),metrics:summarize(rec),trace:rec,nativeSummary:nativeSummary(rec.native),nativeProof:proof}
    row.phases.push(result);await publish()
    assert.deepEqual(rec.nativeHookErrors,[],'actual owner hook error')
    assert(rec.nativeHooks.includes('Undo.addToUndoStack')&&rec.nativeHooks.includes('DMP.diff_main')&&rec.nativeHooks.includes('DMP.diff_halfMatch_')&&rec.nativeHooks.includes('DMP.patch_make')&&rec.nativeHooks.includes('DMP.patch_apply'),'actual DMP did not attach')
    assert.equal(rec.nativeDropped,0,'trace dropped native calls')
    assert.equal(proof.proofDropped,0,'native snapshot witness was dropped')
    assert(rec.native.every(x=>x.ok),'actual native method failed')
    if(label==='measured-heading'){
     assert(rec.native.filter(x=>x.receiver==='Undo'&&x.name==='addToUndoStack').length>=2,'both actual native commits must be traced')
     assert(proof.measuredPatchAvailable,'actual measured patch not observed')
     assert.equal(proof.proofs.filter(x=>x.kind==='patch_make'&&x.patches>0).length,rec.native.filter(x=>x.name==='patch_make'&&x.depth===1&&x.patchCount>0).length,'unpaired measured native patch')
     const diffs=proof.proofs.filter(x=>x.kind==='diff_main'||x.kind==='patch_make')
     assert(diffs.some(x=>x.kind==='patch_make')&&diffs.some(x=>x.kind==='diff_main')&&diffs.every(x=>x.reconstructFirst&&x.reconstructSecond),'native diff sides differ')
     assert(row.cpuProfile?.samples>0&&row.cpuProfile.editorObserved,'CDP profile did not sample actual editor renderer')
     if(result.metrics.eventToPaintOpportunityMs>1000)assert(row.cpuProfile.nativeObserved.length>0,'long operation CPU trace not linked to actual native wrapper')
    }else if(label==='undo'||label==='redo'){
     const nativeApply=proof.proofs.filter(x=>x.kind==='patch_apply')
     assert(nativeApply.length===1&&nativeApply.every(x=>x.allFlagsTrue&&x.expectedInput&&x.expectedOutput),'actual native patch did not reconstruct exact snapshots')
    }
    return result
   }
   async function headingAction(command,prior,next,label){
    await place(prior)
    const expand=f.locator('.lmd-heading-expand');await expand.waitFor({timeout});assert(await expand.isEnabled())
    await expand.click({timeout});const item=f.locator('#lmd-heading-levels button[data-lmd-heading-action='+command+']');await item.waitFor({timeout});assert(await item.isEnabled())
    let trigger
    if(driver==='keyboard'){await item.focus();trigger=()=>p.keyboard.press('Enter')}
    else{const box=await item.boundingBox();assert(box);trigger=()=>p.mouse.click(box.x+box.width/2,box.y+box.height/2)}
    const res=await phase(label,prior,next,trigger)
    res.caret=await caret(next);assert(res.caret.focused&&res.caret.atMarker,'caret moved away from unchanged paragraph by bulk heading action')
    res.visible=await visible(next);await originalUntouched();await draftExact(next);return res
   }
   async function historyStep(key,prior,next,label){
    const res=await phase(label,prior,next,()=>p.keyboard.press(key));res.caret=await caret(next);res.visible=await visible(next)
    await originalUntouched();await draftExact(next);return res
   }
   const cpuBefore=cpu()
   try{
    const started=performance.now()
    await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId),{waitUntil:'domcontentloaded',timeout});await p.waitForFunction(n=>document.title===n,c.id,{timeout})
    await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor({timeout});await choose(mode)
    await until(async()=>await fr().evaluate(()=>!!window.qaHeadingPerf&&window.qaHeadingPerf.hooks.includes('RenderJSON')),'Lute instrumentation mounted')
    await fr().evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
    const openWall=performance.now()-started;await p.waitForTimeout(observeMs);const opened=await wire();row.open={driverWallMs:round(openWall),driverWallThroughDeferredObservationMs:round(performance.now()-started),trace:opened,metrics:summarize(opened)}
    await fr().evaluate(values=>window.qaHeadingPerf.configure(values),refs)
    await until(async()=>!!(await wire()).history?.editable,'settled owner authority before measurement')
    await visible('original');await originalUntouched();assert.equal(row.putRequests.length,0)
    let prior='original',next=action
    if(action==='reset'){
     row.stage='setup-demote';await headingAction('demote','original','demote','setup-demote')
     prior='demote';next='original'
    }
    row.stage='measured-heading';const measured=await headingAction(action,prior,next,'measured-heading')
    row.primary=measured.metrics
    row.stage='native undo';await historyStep('Control+z',next,prior,'undo')
    row.stage='native redo';await historyStep('Control+y',prior,next,'redo')
    let persisted=next
    if(next==='original'){
     // Reset itself returned the accepted saved source; the following actual
     // Undo restores the changed title state for one intentional durable save.
     row.stage='undo-reset-for-save';await historyStep('Control+z',next,prior,'undo-reset-for-save');persisted=prior
    }
    row.stage='strict explicit save'
    const [response]=await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname===apiPath+'/content'&&r.request().method()==='PUT',{timeout}),p.keyboard.press('Control+s')])
    assert(response.ok(),String(response.status()));assert.equal(await response.finished(),null);assert.equal(response.request().postDataJSON().text,refs[persisted])
    await until(async()=>(await fs.readFile(file)).equals(physical(refs[persisted])),'raw saved BOM/CRLF bytes')
    assert.equal(contentCount(),1);const savedStamp=(await fs.stat(file,{bigint:true})).mtimeNs
    row.saved={key:persisted,status:response.status(),sha:hash(await fs.readFile(file)),exactPayload:true}
    row.stage='reopen exact source';await p.reload({waitUntil:'domcontentloaded',timeout});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor({timeout});await choose('sv')
    assert.equal(await pane().inputValue(),refs[persisted]);assert.deepEqual(await fs.readFile(file),physical(refs[persisted]))
    assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,savedStamp);assert.equal(contentCount(),1)
    await until(async()=>{const r=await p.request.get(svc.origin+apiPath);assert(r.ok());return !(await r.json()).drafts.length},'save cleared durable draft')
    row.reopened=true;row.stage='done';row.pass=true
   }catch(err){
    row.failure=String(err.stack||err).slice(0,2300)
    try{row.partial=await wire()}catch{}
   }finally{
    const cpuAfter=cpu(),dTotal=cpuAfter[1]-cpuBefore[1]
    row.sampleHostCpu=dTotal>0?round(100*(1-(cpuAfter[0]-cpuBefore[0])/dTotal)):null
    await p.close().catch(()=>{});p=undefined;await publish()
    console.log(JSON.stringify({id:c.id,pass:row.pass,stage:row.stage,ms:row.primary?.eventToPaintOpportunityMs,renderJSON:row.primary?.methods?.RenderJSON,failure:row.failure}))
   }
  }
  await ctx.close();ctx=undefined;await svc.close()
  const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(cfg.server.port,'127.0.0.1',r));await new Promise(r=>probe.close(r))
  report.cleanup[mode]={portReleased:true};svc=undefined
 }
}finally{
 await p?.close().catch(()=>{});await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{})
 const expected=pairs.flatMap(p=>shapes.map(shape=>({mode:p.mode,kib:p.kib,shape})))
 report.summaries=expected.map(c=>{
  const xs=report.samples.filter(v=>v.mode===c.mode&&v.kib===c.kib&&v.shape===c.shape),ok=xs.filter(v=>v.pass&&v.primary?.eventToPaintOpportunityMs!=null),ms=ok.map(v=>v.primary.eventToPaintOpportunityMs)
  const parser=ok.map(v=>v.primary.methods.RenderJSON?.exclusiveMs??0)
  return {...c,action,driver,requested:samples,observed:xs.length,pass:ok.length,
   p50:ms.length?round(percentile(ms,.5)):null,p95:ms.length>=20&&ms.length===samples?round(percentile(ms,.95)):null,
   min:ms.length?round(Math.min(...ms)):null,max:ms.length?round(Math.max(...ms)):null,
   renderJSONCounts:ok.map(v=>v.primary.methods.RenderJSON?.count??0),renderJSONMs:parser.map(round),
   longTaskMax:Math.max(0,...ok.flatMap(v=>v.primary.timedLongTasks.map(l=>l.ms)))}
 })
 const resolved=await fs.realpath(root);assert.equal(path.dirname(resolved).toLowerCase(),(await fs.realpath(os.tmpdir())).toLowerCase());assert(path.basename(resolved).startsWith('LocalMD-heading-perf-s6-'))
 await fs.rm(resolved,{recursive:true,force:true,maxRetries:4});report.cleanup.fixtureRemoved=!(await fs.stat(resolved).catch(()=>null))
 await publish()
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
assert.equal(report.samples.length,pairs.length*shapes.length*samples)
assert.ok(report.samples.every(x=>x.pass),JSON.stringify(report.samples.filter(x=>!x.pass).map(x=>[x.id,x.stage,x.failure])))
