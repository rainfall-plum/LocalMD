// Actual Chromium input in the shipped opaque iframe; all notes are synthetic.
// Read-only observer wraps Lute methods in this fixture only. Wall times are
// diagnostics, not pass thresholds (other workloads can share the host).
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const host='http://127.0.0.1:17680'
const b=await chromium.launch(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const log=[]
try{
 for(const mode of (process.env.QA_PERF_MODES||'wysiwyg,ir,sv').split(',')){
  const p=await b.newPage({viewport:{width:1250,height:850}});p.setDefaultTimeout(10000)
  const errors=[];p.on('pageerror',e=>errors.push(e.message))
  await p.addInitScript(()=>{
   if(window===parent)return
   const m=window.perfFixture={n:0,full:0,dom:0,fullDom:0,parserMs:0,hooks:0,box:0}
   const rect=Element.prototype.getBoundingClientRect;Element.prototype.getBoundingClientRect=function(){m.box++;return rect.call(this)}
   const signals=window.gripFixtureSignals=[];const add=EventTarget.prototype.addEventListener
   EventTarget.prototype.addEventListener=function(type,fn,opts){if(this===document&&type==='pointermove'&&opts?.signal)signals.push(opts.signal);return add.call(this,type,fn,opts)}
   const seen=new WeakSet();let adapter
   Object.defineProperty(window,'localLute',{configurable:true,get(){return adapter},set(decorate){adapter=(...args)=>{
    const lute=decorate(...args)
    if(seen.has(lute))return lute
    seen.add(lute)
    for(const name of ['RenderJSON','VditorDOM2Md','VditorIRDOM2Md']){
     const f=lute[name];if(typeof f!=='function')continue;m.hooks++
     lute[name]=function(v,...other){const start=performance.now(),full=typeof v==='string'&&v.includes('PERF_START')&&v.includes('PERF_END')
      if(name==='RenderJSON'){m.n++;if(full)m.full++}else{m.dom++;if(full)m.fullDom++}
      try{return f.call(this,v,...other)}finally{if(name==='RenderJSON')m.parserMs+=performance.now()-start}
     }
    }return lute
   }}})
  })
  await p.route('**/*',r=>r.request().url()===host+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'}):r.request().url()===host+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
  await p.goto(host)
  const n=Number(process.env.QA_PERF_BLOCKS||160)
  const source=Array.from({length:n},(_,i)=>(i===0?'PERF_START ':i===n-1?'PERF_END ':'')+'Paragraph '+i+' interesting words for a deliberately ordinary performance measurement, using normal full sentences.').join('\n\n')
  await p.evaluate(({mode,source})=>{
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel();const f=window.fixture={events:[],port:port1,latest:source}
   port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='change')f.latest=data.value;if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'});port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:source,history:{domain:'perf-'+mode,seq:1,editable:true,requestFloor:0}})
   }};el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'perf'},'*',[port2]);document.body.append(el)
  },{mode,source})
  await p.waitForFunction(()=>window.fixture.events.includes('ready'));await p.evaluate(()=>window.fixture.port.postMessage({type:'blockOptions',enabled:true}))
  const frame=p.frames()[1],pane=frame.locator(mode==='sv'?'textarea:visible':'.vditor-'+mode+' > .vditor-reset:visible')
  const bar=frame.locator('.lmd-selection-toolbar');await pane.waitFor()
  const reset=()=>frame.evaluate(()=>{for(const k of ['n','full','dom','fullDom','parserMs','box'])perfFixture[k]=0})
  const take=()=>frame.evaluate(()=>({...perfFixture}))
  const changed=()=>p.evaluate(()=>fixture.events.filter(x=>x==='change').length)
  const initial=await changed(),report={mode,blocks:n,chars:source.length,phases:{}}
  // Exercise the real host option channel. Abort-scoped grip handlers must
  // not accumulate across repeated setting changes (not a heap/GC claim).
  await frame.locator('.lmd-block-launch').waitFor()
  const beforeListeners=await frame.evaluate(()=>gripFixtureSignals.filter(s=>!s.aborted).length)
  const signals=await frame.evaluate(()=>gripFixtureSignals.length)
  await p.evaluate(()=>{for(let i=0;i<12;i++){fixture.port.postMessage({type:'blockOptions',enabled:false});fixture.port.postMessage({type:'blockOptions',enabled:true})}})
  await frame.waitForFunction(n=>gripFixtureSignals.length>=n+12,signals)
  report.activeScopedPointerListeners=await frame.evaluate(()=>gripFixtureSignals.filter(s=>!s.aborted).length)
  assert.equal(report.activeScopedPointerListeners,beforeListeners,'scoped document pointer handlers accumulated')
  await reset()
  for(let i=0;i<48;i++)await p.mouse.move(380+i%5*8,160+i%15*15)
  report.phases.hover=await take();assert.equal(report.phases.hover.n,0,'hover must not parse Markdown')
  const point=mode==='sv'?null:await pane.locator('p').nth(4).evaluate(el=>{const r=new Range();r.setStart(el.firstChild,0);r.setEnd(el.firstChild,9);const b=r.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})
  const select=async()=>{
   if(point){await p.mouse.click(...point);await p.mouse.dblclick(...point)}else{
    await pane.focus();await p.keyboard.press('Control+Home');await p.keyboard.press('Control+Shift+ArrowRight')
   }await bar.waitFor();await bar.locator("xpath=self::*[not(@aria-busy='true')]").waitFor({state:'visible'})
  }
  const phase=async(name,fn)=>{await reset();const t=performance.now();await fn();report.phases[name]={...await take(),wallMs:+(performance.now()-t).toFixed(1)}}
  await phase('coldSelection',select)
  await phase('warmSameSelection',select)
  await phase('warmTypeMenu',async()=>{await bar.locator('.lmd-selection-type-button').click();await frame.locator('.lmd-selection-types').waitFor()})
  await phase('reopenTypeMenu',async()=>{const button=bar.locator('.lmd-selection-type-button');await button.click();await button.click();await frame.locator('.lmd-selection-types').waitFor()})
  await phase('wheel',async()=>{await p.mouse.move(750,520);for(let i=0;i<12;i++)await p.mouse.wheel(0,i%2?-20:20);await frame.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))})
  assert.equal(report.phases.wheel.n,0,'scroll must not reprove selection');assert.ok(report.phases.coldSelection.hooks>=3,'Lute probes attached')
  assert.equal(await changed(),initial,'gesture-only operations must not mutate Markdown');assert.deepEqual(errors,[])
  // On the candidate an unchanged exact selection and a reopened submenu reuse
  // their proofs. Set QA_PERF_BASELINE only to compare an earlier artifact.
  if(!process.env.QA_PERF_BASELINE){
   assert.equal(report.phases.warmSameSelection.full,0,'repeated selection reparsed the entire source')
   assert.equal(report.phases.reopenTypeMenu.full,0,'reopening submenu reparsed the entire source')
  }
  if(!process.env.QA_PERF_BASELINE&&n===160){
   assert.ok(report.phases.coldSelection.full<=1,'basic toolbar parsed unchosen full-document candidates')
   assert.equal(report.phases.warmTypeMenu.full,0,'type menu replayed full-document hypothetical edits')
  }
  await select()
  await phase('applyBold',async()=>{
   await bar.locator('[data-format=bold]').click()
   await p.waitForFunction(prior=>fixture.latest!==prior,source)
   assert.ok(await bar.isVisible(),'user cannot continue formatting the selection')
  })
  await p.keyboard.press('Escape');await pane.focus();await p.keyboard.press('Control+z')
  await p.waitForFunction(initial=>fixture.latest===initial,source)
  await select()
  const selected=await pane.evaluate(el=>el instanceof HTMLTextAreaElement?el.value.slice(el.selectionStart,el.selectionEnd):getSelection().toString())
  const from=mode==='sv'?0:source.indexOf('Paragraph 4 interesting')
  const replacement=mode==='sv'?selected.replace('PERF_START','EDIT_START'):selected.replace('Paragraph','Different')
  assert.equal(selected.trim(),mode==='sv'?'PERF_START':'Paragraph')
  const after=source.slice(0,from)+replacement+source.slice(from+selected.length)
  await p.keyboard.insertText(replacement)
  await p.waitForFunction(md=>fixture.latest===md,after,{timeout:8000}).catch(async e=>{const actual=await p.evaluate(()=>fixture.latest);let i=0;while(i<after.length&&actual[i]===after[i])i++;throw Error(JSON.stringify({mode,foundAt:actual.indexOf(replacement),expectedAt:from,lengths:[actual.length,after.length],diff:[actual.slice(i-12,i+20),after.slice(i-12,i+20)],report,error:e.message}))})
  await phase('changedRevision',select)
  assert.ok(report.phases.changedRevision.n>0,'proof must invalidate after same-length replacement')
  await bar.locator('[data-quick-convert="ordered"]').click()
  const expected=after.slice(0,from)+'1. '+after.slice(from)
  await p.waitForFunction(md=>fixture.latest===md,expected)
  assert.deepEqual(errors,[])
  log.push(report);console.log(JSON.stringify(report));await p.close()
 }
}finally{await b.close()}
