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
const cases = (process.env.QA_CASES || '128:wysiwyg,384:ir,1024:sv').split(',').map(s => {
  const [k, mode] = s.split(':'); assert.ok(['128','384','1024'].includes(k) && ['wysiwyg','ir','sv'].includes(mode))
  return {kib:Number(k),mode}
})
assert.ok(out.toLowerCase().endsWith('.json'),'QA_EVIDENCE must be a new .json file')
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
}, samples:[], errors:[]}
function fixture(k) {
  const start='# Perf\n\nPERF_BEGIN cursor\n\n- TAB_PARENT\n- TAB_TARGET\n\n', end='\n\nPERF_END\n'
  const part='Ordinary Markdown text with stable structure. '.repeat(11).trimEnd()+'\n\n'
  const length=k*1024-start.length-end.length
  return start+part.repeat(Math.floor(length/part.length))+'w'.repeat(length%part.length)+end
}
function instrument() {
  if (window === parent) {localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
  const s=window.astPerf={all:0,full:0,trusted:0,keyMs:null,long:[],hooked:0,methodCalls:{},methodHooks:[]}
  const observe=new PerformanceObserver(list=>s.long.push(...list.getEntries().map(v=>({start:v.startTime,ms:v.duration}))))
  observe.observe({type:'longtask',buffered:true})
  window.addEventListener('keydown',e=>{
    if(!e.isTrusted)return
    const t=performance.now();s.trusted++;s.keyMs=null
    requestAnimationFrame(()=>requestAnimationFrame(()=>{s.keyMs=performance.now()-t}))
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
          return orig.call(this,v,...rest)
        }
      }
      // Observation only: count exposed Lute method entry calls, not vendor-internal work.
      for(const name of ["RenderJSON","Md2HTML","Md2VditorDOM","Md2VditorIRDOM","SpinVditorDOM","SpinVditorIRDOM","HTML2VditorDOM","HTML2VditorIRDOM"]){
        if(typeof lute[name]!=="function")continue
        const orig=lute[name];if(!s.methodHooks.includes(name))s.methodHooks.push(name);s.methodCalls[name]??=0
        lute[name]=function(...args){s.methodCalls[name]++;return orig.apply(this,args)}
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
      const c0=cpu(),t=performance.now(),base={...puts}
      try{
        if(cohort==='cold')await p.goto(svc.ticket(),{waitUntil:'domcontentloaded'})
        else await p.reload({waitUntil:'domcontentloaded'})
        const frameLoc=p.frameLocator('iframe.lmd-editor'),sel=fieldSel(mode),field=frameLoc.locator(sel+':visible')
        await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await frameLoc.locator('html[data-mode="'+mode+'"]').waitFor({state:'attached'});await field.waitFor()
        const fr=p.frames().find(f=>f.url().includes('/editor.html'));assert.ok(fr,'editor iframe')
        await fr.waitForFunction(s=>{const e=document.querySelector(s);return e && (e.isContentEditable||e instanceof HTMLTextAreaElement&&!e.readOnly) && (e.value??e.lastElementChild?.textContent??'').includes('PERF_END')},sel)
        await fr.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        const openMs=performance.now()-t;await p.waitForTimeout(100)
        const s=await stats(fr)
        if(mode!=='sv')assert.ok(s.hooked,'Lute rich instrumentation missing')
        row.ops.open={ms:rnd(openMs),full:s.full,all:s.all,methodCalls:s.methodCalls,methodHooks:s.methodHooks,long:s.long,content:puts.content-base.content,draft:puts.draft-base.draft}
        async function measure(op,key,check){
          const before=await stats(fr),wb={...puts}
          await p.keyboard.press(key)
          await fr.waitForFunction(prev=>window.astPerf.trusted>prev&&window.astPerf.keyMs!==null,before.trusted)
          const elapsed=(await stats(fr)).keyMs
          await check()
          await p.waitForTimeout(500)
          const after=await stats(fr)
          row.ops[op]={ms:rnd(elapsed),all:after.all-before.all,full:after.full-before.full,methodCalls:Object.fromEntries(Object.entries(after.methodCalls).map(([name,count])=>[name,count-(before.methodCalls[name]||0)])),methodHooks:after.methodHooks,long:after.long.filter(l=>l.start>=before.at&&l.start<after.at),content:puts.content-wb.content,draft:puts.draft-wb.draft}
        }
        await cursor(field,'PERF_BEGIN')
        const start=(await state(field)).offset
        await measure('navigate','ArrowRight',async()=>assert.equal((await state(field)).offset,start+1))
        assert.equal(row.ops.navigate.full,0,'navigation converted entire rich document');assert.equal(row.ops.navigate.draft,0,'draft write on navigation')
        await cursor(field,'PERF_BEGIN')
        await measure('localEdit','x',async()=>assert.equal((await state(field)).inserted,true))
        await p.keyboard.press('Backspace');await p.waitForTimeout(550);assert.equal((await state(field)).inserted,false)
        await cursor(field,'TAB_TARGET')
        assert.equal((await state(field)).nested,false)
        await measure('indent','Tab',async()=>assert.equal((await state(field)).nested,true))
        await p.keyboard.press('Shift+Tab');await p.waitForTimeout(550);assert.equal((await state(field)).nested,false)
        assert.equal(await fs.readFile(file,'utf8'),md);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,initial)
        assert.equal(puts.content-base.content,0,'unexpected content PUT during manual editing')
        row.pass=true
      }catch(e){row.error=String(e.stack||e);throw e}
      finally{const c1=cpu();row.systemCpuBusyPct=rnd(100*(1-(c1[0]-c0[0])/(c1[1]-c0[1])));await save()}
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
