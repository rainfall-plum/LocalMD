// Real Chrome + actual HTTP app, in a disposable server/storage/note root.
// Run from a built QA checkout: node tests/selection-toolbar-state.browser.mjs
// Optional LOCALMD_TOOLBAR_STATE_MODE=wysiwyg|ir|sv, LOCALMD_TOOLBAR_STATE_REPORT=<file>.
// No synthetic selection, no patched timers/permissions, no user's browser profile.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const baseline=process.argv.includes('--baseline')
const report={baseline,cases:[],errors:[],external:[],chrome:''}
const modes=['wysiwyg','ir','sv'].filter(m=>!process.env.LOCALMD_TOOLBAR_STATE_MODE||process.env.LOCALMD_TOOLBAR_STATE_MODE===m)
assert.ok(modes.length,'unknown LOCALMD_TOOLBAR_STATE_MODE')
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-toolbar-state-'))
const md=['Alpha beta Gamma','Delta epsilon Omega',...Array.from({length:64},(_,i)=>'Filler '+i+' keeps this scrollport long enough for a real wheel gesture.')].join('\n\n')+'\n'
const changed=md.replace('beta','***beta***')
const expectedActions=['bold','italic','strike','link','inline','clear','fold','ordered','bullet','copy']
const timeout=async (promise,label,ms=22000)=>{
 let id
 try{return await Promise.race([promise,new Promise((_,reject)=>{id=setTimeout(()=>reject(Error(label+' timed out')),ms)})])}
 finally{clearTimeout(id)}
}
const gate=()=>{let open;const promise=new Promise(r=>open=r);return {promise,open}}
async function until(check,label,ms=8000){
 const end=Date.now()+ms
 do{if(await check())return;await sleep(60)}while(Date.now()<end)
 throw Error(label)
}
async function port(){
 return await new Promise((resolve,reject)=>{const n=net.createServer();n.once('error',reject);n.listen(0,'127.0.0.1',()=>{const p=n.address().port;n.close(()=>resolve(p))})})
}
// Sample actual rendering in rAF, never call production planner/scheduling code.
// No instrumentation hooks are left running between assertions.
function installProbe(){
 if(window===top)return
 let active=false,raf=0,frames=[]
 function read(){
  const t=document.querySelector('.lmd-selection-toolbar')
  if(!t)return {visible:false}
  const b=t.getBoundingClientRect(),cs=getComputedStyle(t)
  const visible=!t.hidden&&cs.display!=='none'&&cs.visibility==='visible'&&b.width>0&&b.height>0&&b.right>0&&b.bottom>0&&b.left<innerWidth&&b.top<innerHeight
  const active=document.activeElement, sel=getSelection()
  const chosen=active instanceof HTMLTextAreaElement?active.value.slice(active.selectionStart,active.selectionEnd):sel?.toString()?.replace(/[\u200b\r\n]/g,'')
  return {visible,chosen,state:t.getAttribute('data-lmd-selection-state'),busy:t.getAttribute('aria-busy')==='true',
   inert:t.inert,disabled:t.getAttribute('aria-disabled')==='true',x:b.x,y:b.y,
   actions:[...t.querySelectorAll('.lmd-selection-actions button')].map(e=>({id:e.dataset.format||e.dataset.quickConvert||e.dataset.convert||e.dataset.clipboard,disabled:e.disabled,pressed:e.getAttribute('aria-pressed')}))}
 }
 function frame(){if(!active)return;frames.push({t:performance.now(),...read()});raf=requestAnimationFrame(frame)}
 window.qaToolbarProbe={read,start(){cancelAnimationFrame(raf);frames=[];active=true;raf=requestAnimationFrame(frame)},stop(){active=false;cancelAnimationFrame(raf);return frames}}
}
let browser
try{
 browser=await chromium.launch({...(process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
 report.chrome=browser.version()
 for(const mode of modes){
  const row={mode,cases:[],polls:[],writes:[],frames:[]};report.cases.push(row)
  const root=path.join(dir,mode), notes=path.join(root,'notes'), file=path.join(notes,'sample.md')
  await mkdir(notes,{recursive:true});await writeFile(file,md)
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'qa',path:notes,access:'edit'}];cfg.server.port=await port();assert.notEqual(cfg.server.port,17680)
  Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
  cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=cfg.plantuml.enabled=false
  cfg.ui.mode=mode;cfg.save.mode='manual';Object.assign(cfg.scan,{openCheckSeconds:1,settleMs:120})
  let service,ctx,held,arm
  const stages=[]
  try{
   service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
   ctx=await browser.newContext({viewport:{width:1366,height:850}})
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.external.push(r.request().url());return r.abort()})
   await ctx.addInitScript(installProbe)
   const p=await ctx.newPage();p.setDefaultTimeout(10000)
   p.on('pageerror',e=>report.errors.push(mode+': '+e.message))
   p.on('request',r=>{if(r.method()==='PUT'&&/\/api\/docs\/[^/?]+\/content$/.test(r.url()))row.writes.push({t:Date.now(),method:r.method()})})
   const intercept=async r=>{
    const q=r.request()
    if(!arm||q.method()!=='GET'||!q.headers()['if-none-match'])return r.continue()
    const s=arm;arm=undefined;s.request=q;const resume=s.resume
    let result
    try{
     result=await r.fetch()
     row.polls.push({status:result.status(),conditional:q.headers()['if-none-match'],purpose:s.purpose})
     s.arrived.open(result.status())
     await resume.promise
     await r.fulfill({response:result})
    }catch(e){s.failure=e; s.arrived.open(-1);if(!p.isClosed())await r.abort().catch(()=>{})}
    finally{await result?.dispose();s.finished.open()}
   }
   await p.route('**/api/docs/*',intercept)
   function holdNext(purpose){
    assert.ok(!arm&&!held)
    const x={purpose,arrived:gate(),resume:gate(),finished:gate()};arm=x;held=x
    return x
   }
   async function release(x){x.resume.open();await timeout(x.finished.promise,'held HTTP release',10000);held=undefined;if(x.failure)throw x.failure}
   console.log('MODE',mode)
   await p.goto(service.ticket(),{waitUntil:'domcontentloaded'})
   await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const f=p.frameLocator('iframe.lmd-editor')
   const pane=f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible')
   const bar=f.locator('.lmd-selection-toolbar'), ready=f.locator(baseline?'.lmd-selection-toolbar:visible:not([aria-busy=true])':'.lmd-selection-toolbar[data-lmd-selection-state=ready]:not([aria-busy=true])')
   const bold=bar.locator('[data-format=bold]'), italic=bar.locator('[data-format=italic]')
   await pane.waitFor();await until(()=>pane.isEditable(),'editor did not become editable')
   const frame=p.frames().find(f=>f.url().endsWith('/editor.html'));assert.ok(frame)
   const read=()=>frame.evaluate(()=>qaToolbarProbe.read())
   const startProbe=()=>frame.evaluate(()=>qaToolbarProbe.start())
   const stopProbe=()=>frame.evaluate(()=>qaToolbarProbe.stop())
   const text=()=>pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.value:e.innerText)
   const raw=()=>pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.value:e.innerHTML)
   function selected(){
    return pane.evaluate(e=>{
     if(e instanceof HTMLTextAreaElement)return {text:e.value.slice(e.selectionStart,e.selectionEnd),back:e.selectionDirection==='backward'}
     const s=getSelection();if(!s?.rangeCount)return {text:'',back:false}
     const r=s.getRangeAt(0),copy=r.cloneContents()
     copy.querySelectorAll('.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type="html-inline"],[contenteditable="false"]').forEach(n=>n.remove())
     return {text:(copy.textContent||'').replace(/[\u200b\r\n]/g,''),back:s.anchorNode===r.endContainer&&s.anchorOffset===r.endOffset}
    })
   }
   let mouseEnd
   async function select(word,back=false,offset){
    if(mode==='sv'){
     await pane.focus();await p.keyboard.press('Control+Home')
     for(let i=0;i<offset+(back?word.length:0);i++)await p.keyboard.press('ArrowRight')
     // Key events are real; source mode uses actual caret and Shift selection.
     for(let i=0;i<word.length;i++)await p.keyboard.press(back?'Shift+ArrowLeft':'Shift+ArrowRight')
     const box=await pane.boundingBox();mouseEnd=[box.x+12,box.y+40]
    }else{
     const paragraph=pane.locator('p').filter({hasText:word}).first();await paragraph.scrollIntoViewIfNeeded()
     const points=()=>paragraph.evaluate((e,w)=>{
      const walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
      for(let t;t=walk.nextNode();){const i=t.data.indexOf(w);if(i<0||t.parentElement.closest('.vditor-ir__marker,[contenteditable=false]'))continue
       const point=n=>{const r=new Range();r.setStart(t,n);r.collapse(true);const b=r.getBoundingClientRect();return [b.x,b.y+b.height/2]}
       // Click well outside the target word before selecting it again.
       // Chrome can start a native drag of the previously selected text,
       // instead of a reverse text selection, at its existing endpoint.
       const away=i>=2?i-2:i+w.length+2<=t.length?i+w.length+2:-1
       if(away<0)throw Error('fixture needs a separate reset caret')
       return [point(i),point(i+w.length),point(away)]
      }throw Error('test target missing: '+w)
     },word)
     const absolute=async points=>{const pos=await p.locator('iframe.lmd-editor').boundingBox();return points.map(([x,y])=>[x+pos.x,y+pos.y])}
     const reset=(await absolute(await points()))[2]
     await p.mouse.click(...reset)
     assert.equal(await pane.evaluate(e=>getSelection()?.isCollapsed),true,mode+' reset pointer did not collapse old selection')
     // A caret click can change IR projection geometry. Re-read actual
     // endpoints after the reset, without changing selection programmatically.
     const pts=(await absolute(await points())).slice(0,2)
     await p.mouse.move(...pts[back?1:0]);await p.mouse.down();await p.mouse.move(...pts[back?0:1],{steps:8});await p.mouse.up()
     mouseEnd=pts[back?0:1]
    }
    assert.deepEqual(await selected(),{text:word,back},mode+' genuine selection failed')
   }
   function assertActions(first,last){
    assert.equal(first.state,'ready',mode+' visible menu was not ready')
    assert.ok(!first.busy&&!first.disabled&&!first.inert, mode+' first visible frame was pending')
    assert.deepEqual(first.actions.map(x=>x.id),expectedActions)
    assert.deepEqual(first.actions,last.actions,mode+' an action changed from placeholder to calculated state after first visible frame')
   }
   async function initial(word,back,offset){
    await startProbe();await select(word,back,offset);await ready.waitFor()
    await until(()=>bold.isEnabled(),mode+' expected ordinary bold to be enabled')
    await sleep(120)
    const samples=await stopProbe(), first=samples.find(x=>x.visible&&x.chosen===word), last=samples.findLast(x=>x.visible&&x.chosen===word)
    assert.ok(first&&last,mode+' missing painted frame')
    row.frames.push({word,back,first,last})
    if(!baseline)assertActions(first,last)
    else{
     assert.deepEqual(last.actions.map(x=>x.id),expectedActions)
     row.beforeFirstPending=first.busy||JSON.stringify(first.actions)!==JSON.stringify(last.actions)
     console.log('BASELINE first paint',mode,JSON.stringify({firstBusy:first.busy,finalBusy:last.busy,beforeFirstPending:row.beforeFirstPending}))
    }
    assert.equal(await italic.isEnabled(),true);assert.equal(await bar.locator('[data-format=strike]').isEnabled(),true)
   }
   function pass(name){stages.push(name);row.cases.push(name);console.log('PASS',mode,name)}
   await initial('beta',false,6);pass('first-visible-final-10-controls-forward')
   const initialSelection=await selected(), rendered=await raw(), before=await bar.boundingBox()
   // Deliberately linger in the air gap and traverse the toolbar slowly.
   const button=await bold.boundingBox()
   const bx=button.x+button.width/2,by=button.y+button.height/2
   const gap=[(mouseEnd[0]+bx)/2,(mouseEnd[1]+by)/2]
   await p.mouse.move(...mouseEnd);await p.mouse.move(...gap,{steps:6});await sleep(200);assert.ok(await bar.isVisible())
   await p.mouse.move(bx,by,{steps:6});await sleep(160);assert.ok(await bar.isVisible())
   assert.deepEqual(await selected(),initialSelection);pass('slow-hover-transit-and-gap-no-dismiss')
   // Native wheel, not assigned scrollTop. The same selection should be
   // clipped on scroll-away and reappear at its original position on return.
   const paneBox=await pane.boundingBox();await p.mouse.move(paneBox.x+15,paneBox.y+350)
   await p.mouse.wheel(0,1000);await bar.waitFor({state:'hidden'});assert.deepEqual(await selected(),initialSelection)
   await p.mouse.wheel(0,-1000);await ready.waitFor();assert.deepEqual(await selected(),initialSelection)
   assert.ok(Math.abs((await bar.boundingBox()).y-before.y)<3,mode+' scroll round-trip moved the original anchor')
   pass('wheel-away-and-return-same-selection')
   // Delay only the next real conditional document GET; this is the existing
   // workspace 12-second poll, not a synthetic state-message or faster timer.
   const poll=holdNext('unchanged-routine');const pollStatus=await timeout(poll.arrived.promise,'periodic reader')
   assert.equal(pollStatus,304,mode+' unchanged real reader must be a 304')
   if(baseline){
    await bar.waitFor({state:'hidden'})
    assert.deepEqual(await selected(),initialSelection)
    await release(poll);await sleep(500)
    assert.equal(await readFile(file,'utf8'),md);assert.equal(row.writes.length,0)
    row.beforeRoutineClosed=true;row.beforeRoutineDidNotReopen=!(await bar.isVisible())
    assert.ok(row.beforeRoutineDidNotReopen,mode+' old palette unexpectedly recovered on its own')
    console.log('BASELINE 304',mode,JSON.stringify({beforeRoutineClosed:row.beforeRoutineClosed,beforeRoutineDidNotReopen:row.beforeRoutineDidNotReopen}))
    continue
   }
   await f.locator('.lmd-selection-toolbar[data-lmd-selection-state=suspended]').waitFor()
   assert.ok(await bar.isVisible(),mode+' routine check hid the palette')
   const pause=await read();assert.ok(pause.disabled&&pause.busy&&pause.visible,mode+' transient palette must be visible and non-operational')
   // While blocked, test real keyboard command. No old editor command
   // permission can leak through toolbar or shortcut. No synthetic click().
   await startProbe();await p.keyboard.press('Control+b')
   const pauseButton=await bold.boundingBox(), pausedX=pauseButton.x+pauseButton.width/2,pausedY=pauseButton.y+pauseButton.height/2
   await p.mouse.click(pausedX,pausedY);await sleep(220)
   assert.equal(await raw(),rendered,mode+' mouse or shortcut executed during authority suspension')
   assert.deepEqual(await selected(),initialSelection)
   assert.equal(await readFile(file,'utf8'),md);assert.equal(row.writes.length,0)
   // The primary pointer starts while unavailable and completes after the
   // calculated state is ready; this stale press must remain inert.
   await p.mouse.move(pausedX,pausedY);await p.mouse.down()
   await release(poll);await ready.waitFor();await p.mouse.up();await sleep(80)
   assert.equal(await raw(),rendered,mode+' stale press executed on resumed button')
   const resumeFrames=await stopProbe();assert.ok(resumeFrames.length&&resumeFrames.every(x=>x.visible),mode+' harmless round-trip caused a visible flash or disappearance')
   assert.deepEqual(await selected(),initialSelection)
   assert.equal(await bold.isEnabled(),true)
   assert.ok(Math.abs((await bar.boundingBox()).y-before.y)<3)
   pass('real-12s-304-display-only-suspension-commands-refused-resume')
   // Two actual clicks produce two marks without dismissing the current range,
   // and the normal user save persists exactly the intended Markdown.
   await bold.click();await ready.waitFor();assert.ok(await bar.isVisible());assert.equal((await selected()).text,'beta')
   await until(async()=>await bold.getAttribute('aria-pressed')==='true',mode+' bold press not reflected')
   await italic.click();await ready.waitFor();assert.equal((await selected()).text,'beta')
   await until(async()=>await italic.getAttribute('aria-pressed')==='true',mode+' italic press not reflected')
   await p.keyboard.press('Control+s')
   await until(async()=>await readFile(file,'utf8')===changed,mode+' consecutive marks did not save exact expected Markdown')
   assert.ok(row.writes.length>0);pass('consecutive-edit-retention-and-exact-save')
   // New reverse selection. Select the second block rather than trusting the
   // earlier saved range, and observe a new exact set of ready buttons.
   await p.keyboard.press('Escape');await bar.waitFor({state:'hidden'})
   const epsilonOffset=changed.indexOf('epsilon')
   await initial('epsilon',true,epsilonOffset);pass('first-visible-final-10-controls-backward')
   // An actual disk generation occurs while the previously fetched response
   // is withheld. WYS/SV use same-normalized-body BOM mutation, IR also tests
   // changed text. The real watcher must remove the obsolete range authority
   // BEFORE the previously successful GET is delivered to the browser.
   const stale=holdNext('routine-escalates-to-external-generation');const status=await timeout(stale.arrived.promise,'second periodic reader')
   assert.ok(status===304||status===200,mode+' unexpected pre-change read status')
   await f.locator('.lmd-selection-toolbar[data-lmd-selection-state=suspended]').waitFor()
   const writesBefore=row.writes.length
   const external=mode==='ir'?changed+'External revision from fixture.\n':'\ufeff'+changed
   await writeFile(file,external)
   await bar.waitFor({state:'hidden',timeout:8000})
   // The old position must not dispatch stale selection work. Avoid click
   // there (may fall within the new text field); a genuine Escape dismisses
   // any queued gesture, while the GET gate deliberately remains closed.
   await p.keyboard.press('Escape');assert.equal(row.writes.length,writesBefore)
   const adoption=p.waitForResponse(r=>r.request()!==stale.request&&r.request().method()==='GET'&&/\/api\/docs\/[^/?]+$/.test(r.url())&&r.status()===200,{timeout:15000})
   await release(stale)
   const full=await (await adoption).json()
   assert.equal(full.text,mode==='ir'?external:changed,mode+' fresh reader adopted the wrong text')
   if(mode!=='ir')assert.equal(full.format?.bom,true,'same-display generation must have actually read its new BOM')
   await sleep(350)
   await until(async()=>mode!=='ir'||(await text()).includes('External revision from fixture.'),mode+' external revision not adopted')
   assert.ok(!(await bar.isVisible()),mode+' stale observation reopened the old palette')
   assert.equal(await readFile(file,'utf8'),external);assert.equal(row.writes.length,writesBefore)
   pass('routine-upgrades-to-real-external-generation-hard-dismiss-no-rebound')
   // New selection immediately followed by Escape, then another selection.
   // No deferred computation from the first gesture may resurrect or write.
   await until(()=>pane.isEditable(),'editor never resumed after real disk generation')
   await select('epsilon',false,epsilonOffset);await p.keyboard.press('Escape');await sleep(250)
   assert.ok(!(await bar.isVisible()),mode+' pending palette reopened after Escape')
   await initial('epsilon',true,epsilonOffset)
   const lastSelection=await selected();await sleep(220)
   assert.deepEqual(await selected(),lastSelection);assert.ok(await bar.isVisible())
   await p.keyboard.press('Escape');await bar.waitFor({state:'hidden'})
   assert.equal(await readFile(file,'utf8'),external);assert.equal(row.writes.length,writesBefore)
   pass('rapid-reselection-escape-cancel-stale-proof')
  }catch(e){row.failure=String(e);throw e}
  finally{
   arm=undefined
   if(held){held.resume.open();await timeout(held.finished.promise,'cleanup held response',2000).catch(()=>{})}
   await ctx?.close();await service?.close()
  }
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
 console.log(baseline?'BASELINE observation complete':'PASS toolbar-state',JSON.stringify(report.cases.map(({mode,cases,polls})=>({mode,cases,polls}))))
}finally{
 try{await browser?.close()}finally{
  try{if(process.env.LOCALMD_TOOLBAR_STATE_REPORT)await writeFile(process.env.LOCALMD_TOOLBAR_STATE_REPORT,JSON.stringify(report,null,2))}
  finally{assert.equal(path.dirname(dir),tmpdir());assert.ok(path.basename(dir).startsWith('LocalMD-toolbar-state-'));await rm(dir,{recursive:true,force:true,maxRetries:3})}
 }
}
