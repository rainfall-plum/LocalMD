// Run from a built LocalMD checkout with Chrome installed. All data is synthetic.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import { chromium } from 'playwright'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'

const n = Number(process.env.QA_SAMPLES || 20), out = process.env.QA_EVIDENCE
assert.ok(out && Number.isInteger(n) && n > 0 && n <= 100, 'set QA_EVIDENCE to a new JSON path; QA_SAMPLES defaults to 20')
// Example (PowerShell): $env:QA_EVIDENCE="$env:TEMP\\ast-s1-run.json"; node tests/ast-perf-baseline.browser.mjs
// QA_CASES optionally selects e.g. '128:wysiwyg'; QA_SAMPLES=1 is smoke only.
const cases = (process.env.QA_CASES || '1024:sv').split(',').map(s => {
  const [k, mode] = s.split(':'); assert.ok(['128','384','1024'].includes(k) && ['wysiwyg','ir','sv'].includes(mode))
  return {kib:Number(k),mode}
})
assert.ok(out.toLowerCase().endsWith('.json'),'QA_EVIDENCE must be a new .json file')
assert.equal(cases.length,1,'diagnostic only one SV size');assert.equal(cases[0].mode,'sv');assert.ok(n>=3&&n<=5,'diagnostic 3-5 pairs; not P95')
await (await fs.open(out,'wx')).close()
const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-ast-perf-'))
const cpu = () => os.cpus().reduce(([idle,total],c) => [idle+c.times.idle,total+Object.values(c.times).reduce((a,b)=>a+b,0)], [0,0])
const rnd = x => Math.round(x*10)/10
const report = {version:1, date:new Date().toISOString(), requested:n, cases, env:{
  editorDigest:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),
  platform:os.platform(),release:os.release(),cpu:os.cpus()[0].model,cores:os.cpus().length,ram:os.totalmem(),node:process.version,
  loadNote:process.env.QA_LOAD_NOTE || 'system not otherwise isolated',viewport:[1280,850]
}, definitions:{
  cohort:'Cold: first page/new Chrome process + context + isolated service state (OS disk cache not flushed). Warm: second page load in same process/context/service after controlled open; not a cold disk comparison. No routing interception so Chrome HTTP cache policy applies.',
  openMs:'Wall time from navigation through mode/field readiness, document end marker and two visible-frame rAFs. Includes navigation/renderer/server/automation, not pure parse time.',
  keyMs:'Trusted iframe keydown handler timestamp through two rAF callbacks (paint opportunity, not compositor presentation). Assertions and 500ms write observation are excluded.',
  conversion:'Lute rich DOM→Markdown calls containing both synthetic edge markers, separately from all instrumented rich DOM→Markdown calls. Does not instrument source textarea reads or vendor-internal unexposed APIs.',
  observedMethods:'Same exposed Lute object as S1, added count-only wrappers for RenderJSON, Md2HTML, Md2VditorDOM/IRDOM, SpinVditorDOM/IRDOM and HTML2VditorDOM/IRDOM. Does not instrument vendor-internal or pre-bound calls.',
  longtasks:'PerformanceObserver longtask entries only in active editor iframe (>=50ms); separate macro observation window through 500ms after key. Count/duration not CPU time. Writes count HTTP draft/content PUT requests, not syscall counts. Original bytes and mtime verified.',
  corpus:'ASCII prose with repeated paragraphs, heading, two-item list; three representative size/mode pairs, not a full Cartesian matrix. Open uses 20 paired cold/warm samples; key metrics both cold and warm if passes.'
}, samples:[], errors:[], diagnostic:'Deliberate timing/trace; not P95. Warm trace before reload to restored source. Additional preview checks after original window.'}
function fixture(k) {
  const start='# Perf\n\nPERF_BEGIN cursor\n\n- TAB_PARENT\n- TAB_TARGET\n\n', end='\n\nPERF_END\n'
  const part='Ordinary Markdown text with stable structure. '.repeat(11).trimEnd()+'\n\n'
  const length=k*1024-start.length-end.length
  return start+part.repeat(Math.floor(length/part.length))+'w'.repeat(length%part.length)+end
}
function instrument() {
  if (window === parent) {localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
  const s=window.astPerf={all:0,full:0,trusted:0,keyMs:null,long:[],hooked:0,methodCalls:{},methodHooks:[]}
  const dg=window.astDiag={phase:'open',events:[],coverage:[],dropped:0,serial:0,timeOrigin:performance.timeOrigin}
  const note=(kind,meta={},start=performance.now(),end=start,mark=false)=>{
    if(dg.events.length>=12000){dg.dropped++;return}
    const item={seq:++dg.serial,phase:dg.phase,kind,start,end,...meta};dg.events.push(item)
    if(mark)performance.mark('LMD_S6:'+kind+':'+item.seq)
  }
  window.astDiagPhase=phase=>{dg.phase=phase;note('phase',{label:phase},performance.now(),performance.now(),true)}
  const target=el=>el instanceof Element&&(el.classList.contains('vditor-sv')?'sv':
    el.classList.contains('vditor-preview')?'preview':
    el.classList.contains('vditor-reset')&&el.parentElement?.classList.contains('vditor-preview')?'previewContent':'')
  const timed=(kind,func,owner,args,meta={})=>{
    const a=performance.now()
    note(kind+':start',meta,a,a,true)
    try{return Reflect.apply(func,owner,args)}
    finally{note(kind+':end',meta,a,performance.now(),true)}
  }
  // Delegate exactly once. No value/layout reads merely for instrumentation.
  for(const name of ['setRangeText','setSelectionRange']){
    const proto=HTMLTextAreaElement.prototype,desc=Object.getOwnPropertyDescriptor(proto,name)
    if(!desc?.configurable||typeof desc.value!=='function')continue
    Object.defineProperty(proto,name,{...desc,value:function(...args){
      if(target(this)!=='sv')return Reflect.apply(desc.value,this,args)
      const meta=name==='setRangeText'?{insertLength:typeof args[0]==='string'?args[0].length:null,from:args[1],to:args[2],selectionMode:args[3]}:{from:args[0],to:args[1],direction:args[2]}
      return timed('native:'+name,desc.value,this,args,meta)
    }});dg.coverage.push('native:'+name)
  }
  const focus=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'focus')
  if(focus?.configurable&&typeof focus.value==='function'){
    Object.defineProperty(HTMLElement.prototype,'focus',{...focus,value:function(...args){return target(this)==='sv'?timed('native:focus',focus.value,this,args):Reflect.apply(focus.value,this,args)}})
    dg.coverage.push('native:focus')
  }
  for(const name of ['scrollHeight','clientHeight','scrollTop']){
    const proto=Element.prototype,desc=Object.getOwnPropertyDescriptor(proto,name)
    if(!desc?.configurable||!desc.get)continue
    const next={...desc,get:function(){
      const owner=target(this);if(!owner)return Reflect.apply(desc.get,this,[])
      const a=performance.now(),v=Reflect.apply(desc.get,this,[])
      note('geometry:'+name+':get',{owner,value:v},a,performance.now())
      return v
    }}
    if(desc.set)next.set=function(v){const owner=target(this);return owner?timed('geometry:'+name+':set',desc.set,this,[v],{owner,value:v}):Reflect.apply(desc.set,this,[v])}
    Object.defineProperty(proto,name,next);dg.coverage.push('geometry:'+name)
  }
  const inner=Object.getOwnPropertyDescriptor(Element.prototype,'innerHTML')
  if(inner?.configurable&&inner.set){
    Object.defineProperty(Element.prototype,'innerHTML',{...inner,set:function(v){
      if(target(this)!=='previewContent')return Reflect.apply(inner.set,this,[v])
      return timed('preview:innerHTML',inner.set,this,[v],{htmlLength:typeof v==='string'?v.length:null})
    }});dg.coverage.push('preview:innerHTML')
  }
  // Trace the existing 90/120/130/140ms callback identity; delay alone
  // does not prove which product owner scheduled it.
  const tick=window.setTimeout,clear=window.clearTimeout,pending=new Map()
  window.setTimeout=function(callback,delay,...args){
    if(typeof callback!=='function'||![90,120,130,140].includes(delay))return Reflect.apply(tick,this,[callback,delay,...args])
    const caller=(new Error().stack||'').split('\n').slice(2,5).join('\n')
    let id
    const wrapped=function(...a){
      pending.delete(id)
      return timed('timer:'+delay,callback,this,a,{delay,id,caller})
    }
    id=Reflect.apply(tick,this,[wrapped,delay,...args]);pending.set(id,delay)
    note('timer:schedule',{delay,id,caller});return id
  }
  window.clearTimeout=function(id){
    if(pending.has(id)){note('timer:cancel',{id,delay:pending.get(id)});pending.delete(id)}
    return Reflect.apply(clear,this,[id])
  }
  dg.coverage.push('tracked timers 90/120/130/140')
  for(const type of ['keyup','beforeinput','input','scroll','selectionchange']){
    window.addEventListener(type,e=>{
      if(target(e.target)||type==='selectionchange'&&target(document.activeElement)==='sv')
        note('event:'+type,{key:e.key,inputType:e.inputType,trusted:e.isTrusted,owner:target(e.target),shift:e.shiftKey},performance.now(),performance.now(),true)
    },{capture:true,passive:true})
  }
  const observe=new PerformanceObserver(list=>s.long.push(...list.getEntries().map(v=>({start:v.startTime,ms:v.duration}))))
  observe.observe({type:'longtask',buffered:true})
  window.addEventListener('keydown',e=>{
    if(!e.isTrusted)return
    const t=performance.now();s.trusted++;s.keyMs=null
    note('event:keydown',{key:e.key,trusted:e.isTrusted,shift:e.shiftKey,owner:target(e.target)},t,t,true)
    requestAnimationFrame(()=>{note('raf:first',{key:e.key},t,performance.now(),true);requestAnimationFrame(()=>{s.keyMs=performance.now()-t;note('raf:second',{key:e.key},t,performance.now(),true)})})
  },true)
  const seen=new WeakSet();let adapter
  Object.defineProperty(window,'localLute',{configurable:true,get(){return adapter},set(decorate){
    adapter=(...args)=>{
      const lute=decorate(...args)
      if(seen.has(lute))return lute
      seen.add(lute)
      for(const name of ['VditorDOM2Md','VditorIRDOM2Md']){
        if(typeof lute[name]!=='function')continue
        const orig=lute[name];s.hooked++;if(!s.methodHooks.includes(name))s.methodHooks.push(name);s.methodCalls[name]??=0
        lute[name]=function(v,...rest){
          s.all++
          s.methodCalls[name]=(s.methodCalls[name]||0)+1
          if(typeof v==='string' && v.slice(0,2500).includes('PERF_BEGIN') && v.slice(-2500).includes('PERF_END'))s.full++
          return timed('lute:'+name,orig,this,[v,...rest],{argumentLength:typeof v==='string'?v.length:null})
        }
      }
      // Observation only: count exposed Lute method entry calls, not vendor-internal work.
      for(const name of ["RenderJSON","Md2HTML","Md2VditorDOM","Md2VditorIRDOM","SpinVditorDOM","SpinVditorIRDOM","HTML2VditorDOM","HTML2VditorIRDOM"]){
        if(typeof lute[name]!=="function")continue
        const orig=lute[name];if(!s.methodHooks.includes(name))s.methodHooks.push(name);s.methodCalls[name]??=0
        lute[name]=function(...args){s.methodCalls[name]++;return timed('lute:'+name,orig,this,args,{argumentLength:typeof args[0]==='string'?args[0].length:null})}
      }
      return lute
    }
  }})
}
const fieldSel=m=>m==='sv'?'textarea.vditor-sv':'.vditor-'+m+' > .vditor-reset'
async function cursor(field,marker) {
  return await field.evaluate((e,m)=>{
    e.focus()
    if(e instanceof HTMLTextAreaElement){const i=e.value.indexOf(m);if(i<0)throw Error('source cursor marker missing');e.setSelectionRange(i+m.length,i+m.length);return}
    const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
    for(let t=walker.nextNode();t;t=walker.nextNode()){
      const i=t.data.indexOf(m)
      if(i<0)continue
      const sel=getSelection(),r=new Range();r.setStart(t,i+m.length);r.collapse(true);sel.removeAllRanges();sel.addRange(r);return
    }
    throw Error('rich cursor marker missing: '+m)
  },marker)
}
async function state(field) {
  return await field.evaluate(e=>{
    if(e instanceof HTMLTextAreaElement){
      const lines=e.value.slice(0,700).split('\n'),row=lines.find(s=>s.includes('TAB_TARGET'))||''
      return {nested:/^[ \t]+[-*+]/.test(row),inserted:e.value.slice(0,100).includes('PERF_BEGINx'),offset:e.selectionStart}
    }
    const list=Array.from(e.querySelectorAll('li')).slice(0,5).findLast(x=>x.textContent.includes('TAB_TARGET'))
    return {nested:!!list?.parentElement?.closest('li'),inserted:e.querySelector('p')?.textContent.includes('PERF_BEGINx'),offset:getSelection()?.anchorOffset}
  })
}
const stats=fr=>fr.evaluate(()=>{
 const s=window.astPerf
 return {all:s.all,full:s.full,hooked:s.hooked,methodCalls:{...s.methodCalls},methodHooks:s.methodHooks.slice(),trusted:s.trusted,keyMs:s.keyMs,long:s.long.slice(),at:performance.now()}
})
function summary(){
 const groups=new Map()
 for(const r of report.samples.filter(s=>s.pass))for(const [op,x] of Object.entries(r.ops)){
   const key=[r.kib,r.mode,r.cohort,op].join('/')
   if(!groups.has(key))groups.set(key,[])
   groups.get(key).push(x)
 }
 const pct=(v,p)=>v.slice().sort((a,b)=>a-b)[Math.ceil(v.length*p)-1]
 return Object.fromEntries([...groups].map(([key,xs])=>{
   const ms=xs.map(x=>x.ms),lt=xs.flatMap(x=>x.long.map(l=>l.ms)),sum=k=>xs.reduce((a,x)=>a+x[k],0)
   return [key,{n:xs.length,p50:rnd(pct(ms,.5)),p95:xs.length>=20?rnd(pct(ms,.95)):null,longCount:lt.length,longMaxMs:lt.length?Math.max(...lt):0,fullRichCalls:sum('full'),richCalls:sum('all'),contentPUT:sum('content'),draftPUT:sum('draft')}]
 }))
}
async function save(){report.summary=summary();await fs.writeFile(out,JSON.stringify(report,null,2))}
async function startTrace(browser,name){
  const session=await browser.newBrowserCDPSession()
  let resolveTrace
  const complete=new Promise(r=>{resolveTrace=r})
  session.once('Tracing.tracingComplete',resolveTrace)
  await session.send('Tracing.start',{
    transferMode:'ReturnAsStream',
    traceConfig:{recordMode:'recordUntilFull',includedCategories:[
      'devtools.timeline','disabled-by-default-devtools.timeline',
      'disabled-by-default-devtools.timeline.stack','blink.user_timing',
      'v8','disabled-by-default-v8.cpu_profiler'
    ]}
  })
  return {session,name,complete}
}
async function stopTrace(trace){
  if(!trace)return undefined
  const {session,complete,name}=trace
  await session.send('Tracing.end')
  let completionTimer
  const {stream,dataLossOccurred}=await Promise.race([complete,new Promise((_,reject)=>{completionTimer=setTimeout(()=>reject(Error('trace diagnostic completion unavailable')),60000)})]).finally(()=>clearTimeout(completionTimer))
  assert.ok(stream,'trace stream unavailable')
  let bytes=0
  const fd=await fs.open(name,'wx')
  try{
    while(true){
      const part=await session.send('IO.read',{handle:stream,size:1024*1024})
      const data=Buffer.from(part.data,part.base64Encoded?'base64':'utf8')
      bytes+=data.length;await fd.write(data)
      if(part.eof)break
    }
  }finally{await fd.close();await session.send('IO.close',{handle:stream});await session.detach()}
  return {file:path.basename(name),bytes,dataLossOccurred:!!dataLossOccurred}
}
let browser,svc
try {
 for(const {kib,mode} of cases)for(let rep=1;rep<=n;rep++){
   const dir=path.join(tmp,mode+'-'+kib+'-'+rep),root=path.join(dir,'notes'),file=path.join(root,'bench.md'),md=fixture(kib)
   await fs.mkdir(root,{recursive:true});await fs.writeFile(file,md)
   const initial=(await fs.stat(file,{bigint:true})).mtimeNs
   const cfg=loadConfig('localmd.example.yaml')
   cfg.roots=[{id:'bench',access:'edit',path:root}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'image')})
   cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode=mode;cfg.save.mode='manual';cfg.save.draftDelayMs=200;cfg.save.draftMaxWaitMs=450
   const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
   try{
    svc=await createServer(cfg);await svc.app.listen({port:cfg.server.port,host:'127.0.0.1'})
    browser=await chromium.launch({channel:'chrome',headless:true});report.env.chrome=browser.version()
    const ctx=await browser.newContext({viewport:{width:1280,height:850}})
    await ctx.addInitScript(instrument)
    const p=await ctx.newPage();p.setDefaultTimeout(30000)
    const puts={content:0,draft:0}
    p.on('pageerror',e=>report.errors.push(String(e.message)))
    p.on('request',q=>{const u=new URL(q.url()); if(/^https?:$/.test(u.protocol)&&u.origin!==svc.origin)report.errors.push('unexpected external origin '+u.origin)
      if(q.method()==='PUT'){if(u.pathname.endsWith('/content'))puts.content++;if(u.pathname.includes('/drafts/'))puts.draft++}})
    for(const cohort of ['cold','warm']){
      const row={kib,mode,rep,cohort,utc:new Date().toISOString(),freeMiB:Math.round(os.freemem()/1048576),ops:{}};report.samples.push(row)
      let trace,frameForDiag
      if(cohort==='warm')trace=await startTrace(browser,out.replace(/\.json$/i, '-warm-'+rep+'.trace.json'))
      const c0=cpu(),t=performance.now(),base={...puts}
      try{
        if(cohort==='cold')await p.goto(svc.ticket(),{waitUntil:'domcontentloaded'})
        else await p.reload({waitUntil:'domcontentloaded'})
        const frameLoc=p.frameLocator('iframe.lmd-editor'),sel=fieldSel(mode),field=frameLoc.locator(sel+':visible')
        await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await frameLoc.locator('html[data-mode="'+mode+'"]').waitFor({state:'attached'});await field.waitFor()
        const fr=p.frames().find(f=>f.url().includes('/editor.html'));assert.ok(fr,'editor iframe');frameForDiag=fr
        await fr.waitForFunction(s=>{const e=document.querySelector(s);return e && (e.isContentEditable||e instanceof HTMLTextAreaElement&&!e.readOnly) && (e.value??e.lastElementChild?.textContent??'').includes('PERF_END')},sel)
        await fr.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        const openMs=performance.now()-t;await p.waitForTimeout(100)
        const s=await stats(fr)
        if(mode!=='sv')assert.ok(s.hooked,'Lute rich instrumentation missing')
        row.ops.open={ms:rnd(openMs),full:s.full,all:s.all,methodCalls:s.methodCalls,methodHooks:s.methodHooks,long:s.long,content:puts.content-base.content,draft:puts.draft-base.draft}
        async function measure(op,key,check){
          await fr.evaluate(phase=>window.astDiagPhase(phase),op)
          const before=await stats(fr),wb={...puts}
          await p.keyboard.press(key)
          await fr.waitForFunction(prev=>window.astPerf.trusted>prev&&window.astPerf.keyMs!==null,before.trusted)
          const elapsed=(await stats(fr)).keyMs
          await check()
          await p.waitForTimeout(500)
          const after=await stats(fr)
          row.ops[op]={ms:rnd(elapsed),frameTimeBefore:before.at,frameTimeAfter:after.at,all:after.all-before.all,full:after.full-before.full,methodCalls:Object.fromEntries(Object.entries(after.methodCalls).map(([name,count])=>[name,count-(before.methodCalls[name]||0)])),methodHooks:after.methodHooks,long:after.long.filter(l=>l.start>=before.at&&l.start<after.at),content:puts.content-wb.content,draft:puts.draft-wb.draft}
        }
        await cursor(field,'PERF_BEGIN')
        const start=(await state(field)).offset
        await measure('navigate','ArrowRight',async()=>assert.equal((await state(field)).offset,start+1))
        assert.equal(row.ops.navigate.full,0,'navigation converted entire rich document');assert.equal(row.ops.navigate.draft,0,'draft write on navigation')
        await cursor(field,'PERF_BEGIN')
        await measure('localEdit','x',async()=>assert.equal((await state(field)).inserted,true))
        await fr.evaluate(()=>window.astDiagPhase('restoreTyping'))
        await p.keyboard.press('Backspace');await p.waitForTimeout(550);assert.equal((await state(field)).inserted,false)
        await cursor(field,'TAB_TARGET')
        assert.equal((await state(field)).nested,false)
        await measure('indent','Tab',async()=>assert.equal((await state(field)).nested,true))
        const previewState=()=>fr.evaluate(()=>{
          const root=document.querySelector('.vditor-preview>.vditor-reset')
          const li=[...root.querySelectorAll('li')].findLast(i=>i.textContent.includes('TAB_TARGET'))
          return {nested:!!li?.parentElement?.closest('li'),tail:root.lastElementChild?.textContent?.includes('PERF_END')}
        })
        // Cold keeps the original action sequence/waits. In warm diagnosis,
        // first retain its original 500ms sample, then a distinct late window
        // before Shift+Tab so delayed rendering has an unambiguous owner.
        if(cohort==='warm'){
          await fr.evaluate(()=>window.astDiagPhase('indentLateObservation'))
          await p.waitForTimeout(3000)
          assert.equal(await field.inputValue(),md.replace('- TAB_TARGET','  - TAB_TARGET'))
          row.indentPreview=await previewState();assert.deepEqual(row.indentPreview,{nested:true,tail:true})
          row.indentCaret=await fr.evaluate(()=>{
            const e=document.querySelector('textarea.vditor-sv'),expected=e.value.indexOf('TAB_TARGET')+'TAB_TARGET'.length
            return {expected,start:e.selectionStart,end:e.selectionEnd,active:document.activeElement===e}
          })
          assert.equal(row.indentCaret.start,row.indentCaret.expected)
          assert.equal(row.indentCaret.end,row.indentCaret.expected)
          assert.equal(row.indentCaret.active,true)
        }
        await fr.evaluate(()=>window.astDiagPhase('outdent'))
        await p.keyboard.press('Shift+Tab');await p.waitForTimeout(550);assert.equal((await state(field)).nested,false)
        if(cohort==='warm'){
          await p.waitForTimeout(3000)
          assert.equal(await field.inputValue(),md)
          row.outdentPreview=await previewState();assert.deepEqual(row.outdentPreview,{nested:false,tail:true})
          const caretState=()=>fr.evaluate(()=>{
            const e=document.querySelector('textarea.vditor-sv'),expected=e.value.indexOf('TAB_TARGET')+'TAB_TARGET'.length
            return {expected,start:e.selectionStart,end:e.selectionEnd,active:document.activeElement===e}
          })
          function checkCaret(c){assert.equal(c.start,c.expected);assert.equal(c.end,c.expected);assert.equal(c.active,true)}
          row.outdentCaret=await caretState();checkCaret(row.outdentCaret)
          const assertPreview=async nested=>{
            await fr.waitForFunction(nested=>{
              const e=document.querySelector('textarea.vditor-sv'),root=document.querySelector('.vditor-preview>.vditor-reset')
              const target=e.value.slice(0,500).split('\n').find(x=>x.includes('TAB_TARGET'))
              const li=[...root.querySelectorAll('li')].findLast(i=>i.textContent.includes('TAB_TARGET'))
              return /^[ \t]+[-*+]/.test(target)===nested &&
                (!!li?.parentElement?.closest('li'))===nested &&
                !!root.lastElementChild?.textContent?.includes('PERF_END')
            },nested)
          }
          // Independent post-measurement check. No additional action occurs
          // before the original key/late-preview diagnostic is complete.
          await fr.evaluate(()=>window.astDiagPhase('nativeUndo'))
          await p.keyboard.press('Control+z');await assertPreview(true)
          assert.equal(await field.inputValue(),md.replace('- TAB_TARGET','  - TAB_TARGET'))
          row.undoCaret=await caretState();checkCaret(row.undoCaret)
          row.undoPreview=await previewState();assert.deepEqual(row.undoPreview,{nested:true,tail:true})
          await fr.evaluate(()=>window.astDiagPhase('nativeRedo'))
          await p.keyboard.press('Control+y');await assertPreview(false)
          assert.equal(await field.inputValue(),md)
          row.redoCaret=await caretState();checkCaret(row.redoCaret)
          row.redoPreview=await previewState();assert.deepEqual(row.redoPreview,{nested:false,tail:true})
        }
        assert.equal(await fs.readFile(file,'utf8'),md);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,initial)
        assert.equal(puts.content-base.content,0,'unexpected content PUT during manual editing')
        row.pass=true
      }catch(e){row.error=String(e.stack||e);throw e}
      finally{
        const c1=cpu();row.systemCpuBusyPct=rnd(100*(1-(c1[0]-c0[0])/(c1[1]-c0[1])))
        try{if(frameForDiag)row.diagnostic=await frameForDiag.evaluate(()=>({events:window.astDiag.events,coverage:window.astDiag.coverage,dropped:window.astDiag.dropped,timeOrigin:window.astDiag.timeOrigin,long:window.astPerf.long}))}
        finally{
          try{if(trace)row.trace=await stopTrace(trace)}
          finally{await save()}
        }
      }
    }
    await ctx.close()
   }finally{await browser?.close();browser=null;await svc?.close();svc=null}
   console.log(JSON.stringify({kib,mode,rep,requested:n}))
 }
 assert.deepEqual(report.errors,[])
}finally{
 await browser?.close();await svc?.close()
 assert.equal(path.dirname(tmp),os.tmpdir());assert.ok(path.basename(tmp).startsWith('LocalMD-ast-perf-'))
 await fs.rm(tmp,{recursive:true,force:true});await save()
}
