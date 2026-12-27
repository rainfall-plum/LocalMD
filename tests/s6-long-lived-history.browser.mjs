// S6 isolated retained-memory / long-lived history fixture (Windows Chrome).
// QA_EVIDENCE=new JSON, S6_TRACK=common|functional, S6_CASES=comma-separated ids,
// S6_REPS=1..5. Run only in a disposable built QA checkout.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
assert.equal(process.platform,'win32')
const track=process.env.S6_TRACK||'common',reps=Number(process.env.S6_REPS||1)
assert(['common','functional'].includes(track));assert(Number.isInteger(reps)&&reps>=1&&reps<=5)
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'},modes=Object.keys(labels)
const token='TARGET\u{1f600}',tip='\u90e8\u5206\u7f16\u8f91\u65e0\u6cd5\u786e\u8ba4\u8de8\u6a21\u5f0f\u9009\u533a\uff0c\u672c\u6b21\u64a4\u9500\u672a\u6267\u884c\uff0c\u539f\u6587\u672a\u4fee\u6539\u3002',keepDraft='\u4fdd\u7559\u8349\u7a3f\u5e76\u5173\u95ed'
const matrix=[
 {id:'8-wys-50',kib:8,start:'wysiwyg',dest:'ir',batches:50},
 {id:'128-ir-80',kib:128,start:'ir',dest:'sv',batches:80},
 {id:'240-sv-80',kib:240,start:'sv',dest:'wysiwyg',batches:80},
 {id:'1024-sv-80',kib:1024,start:'sv',dest:'ir',batches:80,over:true},
 {id:'doc-cycle-50',cycles:50},
 {id:'boundary-wys-ir',kib:8,start:'wysiwyg',dest:'ir',batches:1,boundaryOnly:true},
 {id:'boundary-ir-wys',kib:8,start:'ir',dest:'wysiwyg',batches:1,boundaryOnly:true}
]
const selected=process.env.S6_CASES?.split(',')??matrix.filter(c=>!c.boundaryOnly).map(c=>c.id)
assert(new Set(selected).size===selected.length&&selected.length&&selected.every(id=>matrix.some(c=>c.id===id)))
const out=process.env.QA_EVIDENCE;assert(out&&out.toLowerCase().endsWith('.json'));await(await fs.open(out,'wx')).close()
const sha=b=>createHash('sha256').update(b).digest('hex'),bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const report={version:1,track,reps,selected,cases:[],errors:[],external:[],commit:process.env.QA_COMMIT||'unlabelled',tree:process.env.QA_TREE||'unlabelled',harness:sha(await fs.readFile(new URL(import.meta.url))),editor:sha(await fs.readFile('dist/web/editor.html')),csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),environment:{node:process.version,platform:process.platform,release:os.release(),ram:os.totalmem(),cpu:os.cpus()[0]?.model,cores:os.cpus().length,loadNote:process.env.QA_LOAD_NOTE||'not otherwise isolated',viewport:[1350,850]},
 definitions:{
 common:'Same settled trusted keyboard edits and actual mode / document UI buttons in both old/new products. No old cross-mode undo expectation. Constant-size trusted event counters only, no history hooks, source traces or DOM retention. No timing claim from the GC-bearing track.',
 functional:'New S5+ history only: unique projectionChanged native receipt per exact source edit; exact request before/next and accepted host receipt per replay, logical caret and durable draft. 1Mi cross rejection is not supported replay.',
 heap:'Fresh browser/service per case+rep, GC only after workload checkpoints. Two collects with settle gaps, per separate host and editor CDP target; same-parent iframe recorded as alias. Runtime.getHeapUsage backingStorageSize includes ArrayBuffers AND external strings, not pure ArrayBuffer. No guessed heap sum across uncertain renderer-PID mappings. Memory.getDOMCounters documents/nodes/listeners. No heap snapshot, trace or retained DOM handles.',
 rss:'Windows Get-Process WorkingSet64/PrivateMemorySize64 for numeric PIDs returned by this dedicated Chrome SystemInfo.getProcessInfo. RSS sum may double-count shared pages, not unique RAM. Missing processes explicit.',
 exactness:'BOM/CRLF physical bytes and original nsmtime, exact projection/draft, no unintended original content PUT. Functional explicit save requires same doc HTTP200 and agreed source bytes/reopen. APIResponse.dispose prevents accumulation. Plain deterministic UTF-16-size corpus with one emoji and under 432 root blocks; no arbitrary mixed-root support claim.',
 isolation:'Random loopback-only port, synthetic temp notes/state, external URL abort (HTTP cache effect identical both), no formal service/browser; close own page/context/browser/service and check tracked PID identity/port before removing fixture.'
 }}
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2)),pause=ms=>new Promise(r=>setTimeout(r,ms))
const poll=async(fn,label,ms=30000)=>{const end=Date.now()+ms;do{const r=await fn();if(r)return r;await pause(70)}while(Date.now()<end);throw Error('timeout '+label)}
function source(kib,name){
 const prefix='# '+name+'\n\n'+token+'\n\n',end='\n\nEND '+name+'\n',remain=kib*1024-prefix.length-end.length
 const words='filler alpha beta gamma delta epsilon ',size=Math.max(600,Math.ceil(remain/400))
 const block=words.repeat(Math.ceil(size/words.length)).slice(0,size-4)+'word\n\n',n=Math.floor((remain-2)/block.length),tail=remain-n*block.length
 const s=prefix+block.repeat(n)+'z'.repeat(tail)+end;assert.equal(s.length,kib*1024);assert(s.trimEnd().split('\n\n').length<432);return s
}
const withSuffix=(s,x)=>{const at=s.indexOf(token)+token.length;assert(at>=token.length);return s.slice(0,at)+x+s.slice(at)}
const suffixAt=n=>Array.from({length:n},(_,i)=>String.fromCharCode(97+i%26)).join('')
const rev=s=>({units:s.length,utf8Bytes:Buffer.byteLength(s),sha:sha(s)})
const paras=s=>s.trimEnd().split('\n\n').slice(1)
const lobby={name:'Lobby',source:'# Lobby\n\n'+token+'\n\nEND Lobby\n'}
const doc=(kib,name)=>({name,source:source(kib,name)})
function processes(ids){
 const safe=[...new Set(ids)].filter(id=>Number.isSafeInteger(id)&&id>0);if(!safe.length)return []
 const cmd='$ErrorActionPreference="Stop";$ids=@('+safe.join(',')+');$out=@(Get-Process -Id $ids -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{id=$_.Id;workingSet=$_.WorkingSet64;privateBytes=$_.PrivateMemorySize64;startTicks=$_.StartTime.ToUniversalTime().Ticks.ToString();name=$_.ProcessName} });ConvertTo-Json -InputObject $out -Compress'
 return JSON.parse(execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',cmd],{encoding:'utf8',windowsHide:true,timeout:15000}).trim()||'[]')
}
function instrument(isFunctional){
 const q=window.qaS6={keys:0,inputs:0}
 if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false')
 addEventListener('keydown',e=>{if(e.isTrusted&&e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey)q.keys++},true)
 addEventListener('input',e=>{if(e.isTrusted)q.inputs++},true)
 if(!isFunctional)return
 Object.assign(q,{nativeCount:0,lastNative:null,requests:0,receipts:0})
 if(window!==parent){
  let native
  Object.defineProperty(window,'localNativeHistory',{configurable:true,get:()=>native,set:v=>{if(!v){native=v;return}native={...v,receipt(owner,r){
   if(r.kind==='snapshot'&&r.classification==='projectionChanged'){q.nativeCount++;q.lastNative={step:r.step,origin:r.origin,undoDepth:r.after.undoDepth,redoDepth:r.after.redoDepth}}
   return v.receipt?.(owner,r)
  }}}})
 }
 const post=MessagePort.prototype.postMessage
 MessagePort.prototype.postMessage=function(d,...rest){
  if(d?.type==='change')q.source=d.value
  if(d?.type==='historyChange'){q.requests++;q.request={requestId:d.requestId,before:d.before,next:d.next,domain:d.domain}}
  if(d?.type==='historyReceipt'){q.receipts++;q.receipt={requestId:d.requestId,accepted:d.accepted,text:d.text,reason:d.reason,domain:d.domain}}
  return Reflect.apply(post,this,[d,...rest])
 }
}
async function portFree(port){return new Promise((resolve,reject)=>{const s=net.connect({host:'127.0.0.1',port});s.once('connect',()=>{s.destroy();resolve(false)});s.once('error',e=>e.code==='ECONNREFUSED'?resolve(true):reject(e))})}
async function run(c,rep){
 const row={...c,rep,stage:'setup',pass:false,samples:[],groups:[],replays:[],cyclesProof:[],writes:[],checks:[],cleanup:{},errors:[],contentPuts:0,draftPuts:0,draftDeletes:0};report.cases.push(row)
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s6-long-')),root=path.join(tmp,'notes')
 const docs=c.cycles?[lobby,doc(8,'Alpha'),doc(128,'Beta')]:[lobby,doc(c.kib,'LongDoc')]
 const originals=new Map(docs.map(d=>[d.name,d.source])),persisted=new Map(originals),mtimes=new Map(),ids=new Map(),tracked=new Map()
 let browser,ctx,p,svc,bcdp,port,active,m,approved=0
 const disk=async name=>{
  const file=path.join(root,name+'.md');assert.deepEqual(await fs.readFile(file),bytes(persisted.get(name)),name+' physical source')
  assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtimes.get(name),name+' unintended file write')
 }
 const frame=()=>p.frames().find(f=>f.url().includes('/editor.html')),fl=()=>p.frameLocator('iframe.lmd-editor')
 const field=()=>fl().locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible')
 const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor({timeout:40000})
 const editable=()=>poll(()=>field().evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly&&!e.disabled:e.isContentEditable),'actual editability')
 const activate=async name=>{
  await p.waitForFunction(t=>document.title===t,name);await ready();await poll(()=>!!frame(),'editor frame');active=name
  m=await frame().evaluate(()=>document.documentElement.dataset.mode);assert(modes.includes(m));await field().waitFor();await editable()
 }
 const mode=async dest=>{
  if(await frame().evaluate(()=>document.documentElement.dataset.mode)!==dest)await p.getByRole('button',{name:labels[dest],exact:true}).click()
  m=dest;await fl().locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();await field().waitFor();await editable()
  assert.equal(await fl().locator('#guard').isVisible(),false,'plain source unexpected conversion protection')
 }
 const open=async name=>{
  if(active===name)return
  await p.locator('.breadcrumb .path-copy-button').focus();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(name+'.md')
  await p.getByRole('option').filter({hasText:name+'.md'}).first().click();await activate(name);await p.locator('.tab.current[data-menu-doc="'+ids.get(name)+'"]').waitFor()
 }
 const close=async(name,dirty=false)=>{
  assert.equal(active,name);await p.locator('.breadcrumb .path-copy-button').focus();await p.keyboard.press('Alt+w')
  if(dirty){const b=p.getByRole('dialog').getByRole('button',{name:keepDraft,exact:true});const outcome=await poll(async()=>await b.isVisible()?'dialog':await p.title()!==name?'auto-close':null,'draft-safe close outcome');if(outcome==='dialog')await b.click();row.dirtyClose=outcome}
  await p.getByRole('dialog').waitFor({state:'hidden'});await p.waitForFunction(n=>document.title!==n,name);await activate('Lobby');await p.locator('.tab[data-menu-doc="'+ids.get(name)+'"]').waitFor({state:'detached'});assert.equal(await p.locator('.tab-bar').count(),0,'only Lobby remains open')
 }
 const json=async pathname=>{const r=await p.request.get(svc.origin+pathname);try{assert(r.ok(),pathname);return await r.json()}finally{await r.dispose()}}
 const draft=async(name,s)=>poll(async()=>{const d=await json('/api/docs/'+encodeURIComponent(ids.get(name)));assert.equal(d.text,persisted.get(name));assert.equal(d.access,'edit');return s===persisted.get(name)?d.drafts.length===0:d.drafts.length===1&&d.drafts[0].text===s},'exact durable draft '+name)
 const noWrites=()=>assert.equal(row.contentPuts,approved,'unintentional original PUT')
 const projection=async s=>{
  const got=await field().evaluate(e=>{
   if(e instanceof HTMLTextAreaElement)return {source:e.value}
   const h=e.querySelector(':scope > h1'),first=h?.firstChild
   // IR exposes exactly the syntax-marker span. Remove only this witnessed
   // prefix, not arbitrary heading text or authored source whitespace.
   const marker=first instanceof HTMLSpanElement&&first.getAttribute('data-type')==='heading-marker'&&first.classList.contains('vditor-ir__marker--heading')&&first.textContent==='# '
   return {heading:marker?h.textContent.slice(2):h?.textContent,paras:[...e.querySelectorAll(':scope > p')].map(x=>x.textContent.replaceAll('\u200b',''))}
  })
  assert.deepEqual(got,m==='sv'?{source:s}:{heading:s.split('\n')[0].slice(2),paras:paras(s)},'exact projection '+m)
 }
 const place=async s=>{
  const t=paras(s)[0]
  if(m==='sv'){await field().click();await field().evaluate((e,t)=>{const i=e.value.indexOf(t);if(i<0)throw Error('source target missing');e.setSelectionRange(i+t.length,i+t.length)},t)}
  else{const target=field().locator(':scope > p').first();await target.click();await target.evaluate((e,t)=>{const n=[...e.childNodes].find(n=>n instanceof Text&&n.data.includes(t));if(!n)throw Error('rich target missing');getSelection().collapse(n,n.data.indexOf(t)+t.length)},t)}
 }
 const caret=async s=>{
  const t=paras(s)[0],at=s.indexOf(t)+t.length
  const got=await field().evaluate((e,t)=>{
   if(e instanceof HTMLTextAreaElement)return {ok:e.value.includes(t),focused:document.activeElement===e,at:e.selectionStart,collapsed:e.selectionStart===e.selectionEnd}
   const sel=getSelection(),par=e.querySelector(':scope > p'),inside=par?.contains(sel.anchorNode)&&par?.contains(sel.focusNode)
   let at=-1;if(inside){const r=document.createRange();r.selectNodeContents(par);r.setEnd(sel.anchorNode,sel.anchorOffset);at=r.toString().replaceAll('\u200b','').length}
   return {ok:!!inside&&par?.textContent.replaceAll('\u200b','')===t,focused:document.activeElement===e,at,collapsed:sel.isCollapsed}
  },t);if(!got.ok||!got.focused||!got.collapsed){row.caretDiagnostic={mode:m,expected:m==='sv'?at:t.length,got,selection:await field().evaluate(e=>{const s=getSelection(),n=s?.anchorNode;return {active:document.activeElement?.className,anchor:n?.nodeName,parent:n?.parentElement?.nodeName,kind:n?.parentElement?.getAttribute('data-type'),offset:s?.anchorOffset,focus:s?.focusOffset,anchorPreview:n?.textContent?.slice(0,48),pane:e.className}})}}assert(got.ok&&got.focused&&got.collapsed,'precise active caret');assert.equal(got.at,m==='sv'?at:t.length);return got.at
 }
 const targetExact=async s=>poll(()=>field().evaluate((e,t)=>e instanceof HTMLTextAreaElement?e.value.includes('\n\n'+t+'\n\n'):e.querySelector(':scope > p')?.textContent.replaceAll('\u200b','')===t,paras(s)[0]),'exact edited target')

 const sample=async stage=>{
  if(track!=='common')return
  const start=Date.now(),sessions=[],targets=[],aliases=[],seen=new Set()
  const attach=async(target,label)=>{
   let s
   try{s=await ctx.newCDPSession(target)}catch(e){if(label!=='host'&&/does not have a separate CDP session|part of the parent frame/i.test(String(e.message))){aliases.push({label,reason:'shared parent session'});return}throw e}
   sessions.push(s)
   const {targetInfo}=await s.send('Target.getTargetInfo')
   if(seen.has(targetInfo.targetId)){aliases.push({label,reason:'same target',targetId:targetInfo.targetId});return}
   seen.add(targetInfo.targetId);targets.push({s,label,targetId:targetInfo.targetId,targetType:targetInfo.type})
  }
  try{
   await attach(p,'host')
   for(const [i,f] of p.frames().filter(f=>f!==p.mainFrame()).entries())await attach(f,f.url().includes('/editor.html')?'editor':'frame-'+i)
   for(const {s} of targets)await s.send('HeapProfiler.collectGarbage')
   await pause(150);for(const {s} of targets)await s.send('HeapProfiler.collectGarbage');await pause(150)
   const heaps=[]
   for(const {s,label,targetId,targetType} of targets){
    const heap=await s.send('Runtime.getHeapUsage'),dom=await s.send('Memory.getDOMCounters')
    assert(Number.isFinite(heap.usedSize)&&Number.isFinite(heap.backingStorageSize)&&Number.isInteger(dom.nodes),'missing memory metrics')
    heaps.push({label,targetId,targetType,heap,dom})
   }
   const info=(await bcdp.send('SystemInfo.getProcessInfo')).processInfo,osProcs=processes(info.map(e=>e.id)),byPID=new Map(osProcs.map(e=>[e.id,e]))
   const procs=info.map(e=>({id:e.id,type:e.type,cpuTime:e.cpuTime,os:byPID.get(e.id)??null}))
   for(const x of osProcs)tracked.set(x.id,x.startTicks)
   assert(procs.some(x=>x.type==='browser'&&x.os)&&procs.some(x=>x.type==='renderer'&&x.os),'dedicated browser/renderer RSS unavailable')
   row.samples.push({stage,utc:new Date().toISOString(),active,mode:m,heaps,aliases,processes:procs,
    rssWorkingSetSum:osProcs.reduce((n,x)=>n+x.workingSet,0),privateBytesSum:osProcs.reduce((n,x)=>n+x.privateBytes,0),
    rssMissing:procs.filter(x=>!x.os).map(({id,type})=>({id,type})),sampleMs:Date.now()-start,osFreeBytes:os.freemem(),pageCount:ctx.pages().length})
  }finally{for(const s of sessions)await s.detach().catch(()=>{})}
  await publish()
 }
 const checkpoint=async(stage,name,s,measure=true)=>{
  row.stage=stage;assert.equal(active,name);await projection(s);await draft(name,s)
  for(const d of docs)await disk(d.name);noWrites()
  row.checks.push({stage,name,...rev(s),physicalSha:sha(await fs.readFile(path.join(root,name+'.md'))),contentPuts:row.contentPuts,draftPuts:row.draftPuts,mode:m})
  if(measure)await sample(stage)
 }
 const changed=async s=>{await poll(()=>frame().evaluate(t=>window.qaS6.source===t,s),'exact native source message');await frame().evaluate(()=>{delete window.qaS6.source})}
 const batch=async before=>{
  const got=await poll(async()=>{const q=await frame().evaluate(()=>({n:window.qaS6.nativeCount,last:window.qaS6.lastNative}));return q.n>before?q:null},'real native projectionChanged receipt')
  assert.equal(got.n,before+1,'one accepted native source group');return got.last
 }
 const cross=async(dir,prev,next,accept=true)=>{
  if(!await field().evaluate(e=>document.activeElement===e))await place(prev)
  const baseline=await p.evaluate(()=>window.qaS6.receipts),child=await frame().evaluate(()=>window.qaS6.requests)
  if(!accept)await frame().evaluate(()=>{const log=window.qaS6.boundaryMarks=[];const orig=Range.prototype.insertNode
   Range.prototype.insertNode=function(n){if(n instanceof HTMLElement&&n.classList.contains('vditor-wbr'))log.push({collapsed:getSelection().isCollapsed,stack:new Error().stack?.split('\n').slice(1,6)});return orig.call(this,n)}
   window.qaS6.restoreMarks=()=>{Range.prototype.insertNode=orig}})
  await p.keyboard.press(dir==='undo'?'Control+z':'Control+y')
  if(!accept){
   row.boundaryDiagnostics??=[];row.boundaryDiagnostics.push({dir,marks:await frame().evaluate(()=>{window.qaS6.restoreMarks();return window.qaS6.boundaryMarks})})
   await pause(450);assert.equal(await p.evaluate(()=>window.qaS6.receipts),baseline);assert.equal(await frame().evaluate(()=>window.qaS6.requests),child)
   assert.equal(await fl().getByText(tip,{exact:true}).isVisible(),false,'normal stack bottom is not unproved-source failure')
   await projection(prev);await caret(prev);await draft(active,prev);noWrites();await disk(active)
   row.replays.push({dir,status:'ordinary stack boundary no replay',mode:m,...rev(prev)});return
  }
  const r=await poll(()=>p.evaluate(n=>window.qaS6.receipts>n?window.qaS6.receipt:null,baseline),'accepted cross history receipt')
  assert(r.accepted&&r.text===next,'exact host replay accepted');assert.equal(await p.evaluate(()=>window.qaS6.receipts),baseline+1)
  const request=await frame().evaluate(()=>({n:window.qaS6.requests,r:window.qaS6.request}))
  assert.equal(request.n,child+1);assert.equal(request.r.requestId,r.requestId);assert.equal(request.r.domain,r.domain);assert.equal(request.r.before,prev);assert.equal(request.r.next,next)
  await p.evaluate(()=>{delete window.qaS6.receipt});await frame().evaluate(()=>{delete window.qaS6.request})
  await poll(()=>field().evaluate(e=>document.activeElement===e),'cross replay focus')
  await targetExact(next);const pos=await caret(next);await draft(active,next);noWrites();await disk(active)
  row.replays.push({dir,status:'replayed',mode:m,caret:pos,requestId:r.requestId,...rev(next)})
 }
 const nativeReplay=async(dir,s)=>{
  await p.keyboard.press(dir==='undo'?'Control+z':'Control+y');await changed(s);await targetExact(s);await caret(s);await draft(active,s);noWrites();await disk(active)
  row.replays.push({dir,status:'native same mount',mode:m,...rev(s)})
 }
 const save=async s=>{
  assert.equal(active,'LongDoc');assert.notEqual(s,persisted.get(active));const id=ids.get(active),n=row.contentPuts
  const [r]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/docs/'+id+'/content',{timeout:45000}),p.keyboard.press('Control+s')])
  assert.equal(r.status(),200);assert.equal(await r.finished(),null);assert.equal(r.request().postDataJSON().text,s)
  approved++;persisted.set(active,s);await poll(async()=>{const b=await fs.readFile(path.join(root,active+'.md'));return b.equals(bytes(s))},'exact physical save')
  assert.equal(row.contentPuts,n+1);noWrites();mtimes.set(active,(await fs.stat(path.join(root,active+'.md'),{bigint:true})).mtimeNs);await draft(active,s)
  row.writes.push({name:active,status:r.status(),source:rev(s),fileSha:sha(await fs.readFile(path.join(root,active+'.md')))})
 }
 try{
  await fs.mkdir(root);for(const d of [...docs.filter(x=>x.name!=='Lobby'),lobby]){if(d.name==='Lobby')await pause(50);const file=path.join(root,d.name+'.md');await fs.writeFile(file,bytes(d.source));mtimes.set(d.name,(await fs.stat(file,{bigint:true})).mtimeNs)}
  row.originals=docs.map(d=>({name:d.name,...rev(d.source),physicalSha:sha(bytes(d.source)),physicalBytes:bytes(d.source).length,mtimeNs:String(mtimes.get(d.name))}))
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:root,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='sv'
  const tcp=net.createServer();await new Promise((r,j)=>tcp.once('error',j).listen(0,'127.0.0.1',r));port=tcp.address().port;await new Promise(r=>tcp.close(r));assert.notEqual(port,17680);cfg.server.port=port;row.port=port
  svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});row.chrome=browser.version()
  bcdp=await browser.newBrowserCDPSession();ctx=await browser.newContext({viewport:{width:1350,height:850}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
  await ctx.addInitScript(instrument,track==='functional')
  p=await ctx.newPage();p.setDefaultTimeout(40000);p.on('pageerror',e=>{row.errors.push(e.message);report.errors.push(c.id+': '+e.message)})
  p.on('request',req=>{
   const u=new URL(req.url());if(u.origin!==svc.origin)return
   if(req.method()==='PUT'&&u.pathname.endsWith('/content'))row.contentPuts++
   if(req.method()==='PUT'&&u.pathname.includes('/drafts/'))row.draftPuts++
   if(req.method()==='DELETE'&&u.pathname.includes('/drafts/'))row.draftDeletes++
  })
  await p.goto(svc.ticket());await ready()
  for(const d of (await json('/api/catalog')).docs){const name=path.basename(d.path,'.md');if(originals.has(name))ids.set(name,d.docId)}
  assert.equal(ids.size,docs.length)
  await activate('Lobby');await mode('sv')
  await checkpoint('lobby-initial','Lobby',originals.get('Lobby'))
  if(c.cycles){
   const count=row.draftPuts
   for(let i=0;i<c.cycles;i++){
    row.stage='doc-cycle-'+(i+1);const name=i%2===0?'Alpha':'Beta',s=originals.get(name),start=modes[i%3],dest=modes[(i+1)%3]
    await open(name);await mode(start);await projection(s);await draft(name,s)
    await mode(dest);await projection(s);await draft(name,s);noWrites()
    assert.equal(new URL(p.url()).searchParams.get('doc'),ids.get(name),'actual distinct document')
    await close(name);await projection(originals.get('Lobby'));await draft('Lobby',originals.get('Lobby'));noWrites()
    row.cyclesProof.push({i:i+1,name,id:ids.get(name),start,dest,closedTo:active,sha:sha(s)})
    assert.equal(row.draftPuts,count,'clean document generated new draft')
    if([10,25,40,50].includes(i+1))await checkpoint('cycle-'+(i+1),'Lobby',originals.get('Lobby'))
    await publish()
   }
  }else{
   await open('LongDoc');await mode(c.start)
   const base=originals.get('LongDoc'),at=n=>withSuffix(base,suffixAt(n))
   await checkpoint('initial-editable','LongDoc',base);await place(base);await caret(base)
   let oldKeys=(await frame().evaluate(()=>window.qaS6.keys)),oldInputs=(await frame().evaluate(()=>window.qaS6.inputs));const unique=new Set()
   for(let n=1;n<=c.batches;n++){
    row.stage='native-batch-'+n
    const s=at(n),key=suffixAt(n).at(-1),nativeBefore=track==='functional'?await frame().evaluate(()=>window.qaS6.nativeCount):0
    await p.keyboard.press(key);await targetExact(s);const pos=await caret(s)
    // Same old/new settled-input workload; common does not instrument old
    // history. Idle >90ms native group timer; trusted keys counted exactly.
    await pause(250)
    const trusted=await frame().evaluate(()=>({keys:window.qaS6.keys,inputs:window.qaS6.inputs}))
    assert.equal(trusted.keys,oldKeys+1);assert(trusted.inputs>oldInputs,'trusted native input event');oldKeys=trusted.keys;oldInputs=trusted.inputs
    let native=null
    if(track==='functional'){await changed(s);native=await batch(nativeBefore);const id=JSON.stringify(native.step);assert(!unique.has(id),'native identity reused');unique.add(id)}
    await draft('LongDoc',s);await disk('LongDoc');noWrites()
    row.groups.push({n,key,caret:pos,trusted,source:rev(s),native})
    if([10,25,50,65,80].includes(n)||n===c.batches)await checkpoint('native-'+n,'LongDoc',s)
    await publish()
   }
   const edited=at(c.batches)

   if(track==='common'){
    // Same old/new operation sequence. 1Mi remains SV for this comparison.
    if(!c.over){for(const dest of [c.dest,modes.find(x=>x!==c.start&&x!==c.dest),c.start]){await mode(dest);await checkpoint('switched-'+dest,'LongDoc',edited)}}
    await close('LongDoc',true);await draft('LongDoc',edited);await checkpoint('edited-tab-closed','Lobby',originals.get('Lobby'))
    await pause(700);await checkpoint('closed-settled','Lobby',originals.get('Lobby'))
   }else if(c.boundaryOnly){
    await mode(c.dest);await checkpoint('boundary-before','LongDoc',edited,false);await place(edited)
    row.stage='undo-real';await cross('undo',edited,base);await caret(base)
    row.stage='undo-at-bottom';await cross('undo',base,base,false)
    row.stage='redo-real';await cross('redo',base,edited);await caret(edited)
    row.stage='redo-at-top';await cross('redo',edited,edited,false)
    row.stage='new-input-after-boundary'
    const branched=withSuffix(base,suffixAt(c.batches)+'Z'),before=await frame().evaluate(()=>window.qaS6.nativeCount)
    await p.keyboard.press('Shift+KeyZ');await changed(branched);await batch(before);await targetExact(branched);await caret(branched)
    await checkpoint('boundary-followup-edit','LongDoc',branched,false);await save(branched)
    await p.reload();await activate('LongDoc');await mode('sv');await checkpoint('reopened','LongDoc',branched,false)
   }else if(c.over){
    // Native same-mount history remains useful above 256Ki proof budget.
    await nativeReplay('undo',at(c.batches-1));await nativeReplay('redo',edited)
    await mode(c.dest);await checkpoint('over-budget-dest','LongDoc',edited,false)
    await place(edited);const receiptN=await p.evaluate(()=>window.qaS6.receipts),reqN=await frame().evaluate(()=>window.qaS6.requests)
    await p.keyboard.press('Control+z');await fl().getByText(tip,{exact:true}).waitFor({timeout:20000})
    await projection(edited);await caret(edited);await draft('LongDoc',edited);noWrites();await disk('LongDoc')
    assert.equal(await p.evaluate(()=>window.qaS6.receipts),receiptN);assert.equal(await frame().evaluate(()=>window.qaS6.requests),reqN)
    row.replays.push({dir:'undo',status:'explicit over-budget safe rejection; not replay',mode:m,...rev(edited)})
    await mode('sv');await place(edited);await save(edited)
    await p.reload();await activate('LongDoc');await mode('sv');await checkpoint('reopened','LongDoc',edited,false)
   }else{
    await mode(c.dest);await checkpoint('cross-start','LongDoc',edited,false)
    let n=c.batches;await place(at(n))
    // Latest fifty exact groups; old 30 cannot be traversed after eviction.
    for(let i=0;i<50;i++){
     row.stage='cross-undo-'+(i+1);await cross('undo',at(n),at(n-1));n--
     // 240Ki proves both rich destinations, then executes full cap back in SV.
     if(c.start==='sv'&&i===0){await mode('ir');await place(at(n));await cross('redo',at(n),at(n+1));n++;await cross('undo',at(n),at(n-1));n--;await mode('sv');await place(at(n))}
    }
    assert.equal(n,c.batches-50);await cross('undo',at(n),at(n),false);await checkpoint('oldest-retained','LongDoc',at(n),false)
    for(let i=0;i<50;i++){row.stage='cross-redo-'+(i+1);await cross('redo',at(n),at(n+1));n++}
    assert.equal(n,c.batches);await cross('redo',at(n),at(n),false)
    for(let i=0;i<5;i++){await cross('undo',at(n),at(n-1));n--}
    const branched=withSuffix(base,suffixAt(n)+'Z'),prevNative=await frame().evaluate(()=>window.qaS6.nativeCount)
    await p.keyboard.press('Shift+KeyZ');await changed(branched);await batch(prevNative);await targetExact(branched);await caret(branched)
    await checkpoint('new-branch','LongDoc',branched,false)
    const redoStart=await p.evaluate(()=>window.qaS6.receipts),reqStart=await frame().evaluate(()=>window.qaS6.requests)
    await p.keyboard.press('Control+y');await pause(450)
    assert.equal(await p.evaluate(()=>window.qaS6.receipts),redoStart);assert.equal(await frame().evaluate(()=>window.qaS6.requests),reqStart)
    await checkpoint('branch-redo-truncated','LongDoc',branched,false);await caret(branched)
    await mode(modes.find(x=>x!==m));await place(branched)
    await cross('undo',branched,at(n));await cross('redo',at(n),branched)
    await save(branched);await p.reload();await activate('LongDoc');await mode('sv');await checkpoint('reopened','LongDoc',branched,false)
   }
  }
  assert.deepEqual(row.errors,[]);noWrites();row.pass=true;row.stage='done'
 }catch(e){row.error=String(e.stack||e);console.error(c.id+' stage '+row.stage+': '+row.error)}
 finally{
  // Capture all active dedicated PIDs at exit too, regardless of pass.
  if(bcdp){try{const info=(await bcdp.send('SystemInfo.getProcessInfo')).processInfo;for(const x of processes(info.map(e=>e.id)))tracked.set(x.id,x.startTicks)}catch(e){row.cleanup.processCaptureError=String(e.message)}}
  try{if(p&&!p.isClosed())await p.close();row.cleanup.pagesBeforeContextClose=ctx?.pages().length??0;await ctx?.close();row.cleanup.contextClosed=true}catch(e){row.cleanup.contextError=String(e.message)}
  try{await bcdp?.detach();await browser?.close();row.cleanup.browserClosed=true}catch(e){row.cleanup.browserError=String(e.message)}
  try{await svc?.close();row.cleanup.serviceClosed=true;if(port)row.cleanup.portReleased=await poll(()=>portFree(port),'fixture port released',10000)}catch(e){row.cleanup.serviceError=String(e.message)}
  try{await pause(250);row.cleanup.trackedProcesses=tracked.size;row.cleanup.residual=processes([...tracked.keys()]).filter(x=>tracked.get(x.id)===x.startTicks)}catch(e){row.cleanup.residualError=String(e.message)}
  try{const actual=await fs.realpath(tmp),parent=await fs.realpath(os.tmpdir());assert.equal(path.dirname(actual),parent);assert(path.basename(actual).startsWith('localmd-s6-long-'));await fs.rm(actual,{recursive:true,force:true,maxRetries:5});row.cleanup.tempRemoved=true}catch(e){row.cleanup.tempError=String(e.message)}
  const clean=row.cleanup.pagesBeforeContextClose===0&&row.cleanup.contextClosed&&row.cleanup.browserClosed&&row.cleanup.serviceClosed&&row.cleanup.portReleased&&row.cleanup.trackedProcesses>0&&Array.isArray(row.cleanup.residual)&&row.cleanup.residual.length===0&&row.cleanup.tempRemoved&&!Object.keys(row.cleanup).some(k=>k.endsWith('Error'))
  if(!clean){row.pass=false;row.cleanup.fail='incomplete isolated resource release'}
  await publish();console.log(JSON.stringify({id:c.id,rep,stage:row.stage,pass:row.pass,batches:row.groups.length,cycles:row.cyclesProof.length,replayed:row.replays.filter(e=>e.status==='replayed').length,samples:row.samples.length,error:row.error,cleanup:row.cleanup}))
 }
}
for(const c of matrix.filter(c=>selected.includes(c.id)))for(let r=1;r<=reps;r++)await run(c,r)
assert.deepEqual(report.external,[],'unexpected external resources')
assert.deepEqual(report.errors,[],'browser errors')
assert(report.cases.every(c=>c.pass),'S6 selected cases')
