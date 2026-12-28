// Real Chrome settings lifecycle boundaries: native modal, delayed genuine GET,
// explicit read refusal, repeated policy and trigger choices, safe dismissal.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig} from './frontend-release-evidence.mjs'
const base=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(base,'lmd-settings-boundary-')),notes=path.join(tmp,'notes'),file=path.join(notes,'Original.md')
const original='# Original\n\n只测试合成文档。\n',bytes=Buffer.from('\ufeff'+original.replaceAll('\n','\r\n'))
const report={chrome:'',groups:[],errors:[],external:[],writes:[],cleanup:{}}
let svc,browser,port,release
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,label,budget=12000)=>{const t=Date.now()+budget;do{if(await fn())return;await pause(40)}while(Date.now()<t);assert.fail(label)}
const bind=async p=>new Promise((ok,bad)=>{const s=net.createServer().once('error',bad);s.listen(p||0,'127.0.0.1',()=>{const n=s.address().port;s.close(e=>e?bad(e):ok(n))})})
const pass=(name,evidence={})=>{report.groups.push({name,...evidence});console.log('PASS',name,JSON.stringify(evidence))}
const gate=()=>{let open;const promise=new Promise(ok=>open=ok);return{promise,open}}
const sample=async()=>{const s=await fs.stat(file,{bigint:true});return {mtime:String(s.mtimeNs),ino:String(s.ino),bytes:(await fs.readFile(file)).toString('hex')}}
try{
 await fs.mkdir(notes);await fs.writeFile(file,bytes);const initial=await sample();port=await bind();assert(![17680,18680].includes(port))
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual'},ui:{mode:'sv'}});cfg.scan.openCheckSeconds=60
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port});browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 for(const [width,height,theme] of [[360,640,'dark'],[1366,768,'light']]){
  const ctx=await browser.newContext({viewport:{width,height},locale:'zh-CN',colorScheme:theme,serviceWorkers:'block'}),p=await ctx.newPage(),tag=width+'-'+theme
  try{
   p.setDefaultTimeout(12000);p.on('pageerror',e=>report.errors.push(e.message));await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(new URL(r.request().url()).origin);return r.abort()})
   p.on('request',q=>{const u=new URL(q.url());if(u.origin===svc.origin&&['PUT','DELETE'].includes(q.method())&&/\/api\/docs\/[^/]+\/(?:content|drafts\/)/.test(u.pathname))report.writes.push({tag,method:q.method(),path:u.pathname})})
   const b=(scope,name)=>scope.getByRole('button',{name,exact:true}),settings=p.getByRole('dialog',{name:'设置',exact:true}),review=p.getByRole('dialog',{name:'切换保存模式',exact:true}),panel=settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}),bar=p.locator('.document-bar'),textArea=()=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible'),radio=name=>settings.getByRole('radio',{name,exact:true}),category=name=>settings.getByRole('tab',{name,exact:true})
   const open=async()=>{const control=b(p,'设置');if(await control.isVisible())await control.click();else{await b(p,'更多').click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}await settings.waitFor();await category('编辑与保存').click();await panel.waitFor()}
   await p.goto(svc.ticket());await p.locator('.breadcrumb [aria-current=page]').filter({hasText:'Original.md'}).waitFor();await wait(()=>textArea().isEditable(),'writable document')
   const snap=await (await p.request.get(svc.origin+'/api/catalog')).json(),id=snap.docs[0].docId,api='/api/docs/'+id
   await open();const id0=await panel.getAttribute('id');const atMode=async name=>{await wait(async()=>await settings.isVisible()&&await category('编辑与保存').getAttribute('aria-selected')==='true'&&await radio(name).isChecked().catch(()=>false)&&await radio(name).evaluate(e=>e===document.activeElement),'correct settings/focus after '+name);assert.equal(await panel.getAttribute('id'),id0);assert.equal(await bar.getAttribute('data-save-mode'),name==='直写模式'?'direct':'draft')}
   const geometry=async()=>settings.evaluate(dialog=>{const r=dialog.getBoundingClientRect(),pane=dialog.querySelector('[role=tabpanel]:not([hidden])'),labels=[...pane.querySelectorAll('[data-setting=persistenceMode] label')].map(e=>{const b=e.getBoundingClientRect();return {w:b.width,x:b.x,right:b.right}}),p=pane.getBoundingClientRect();return {labels,inside:r.x>=-1&&r.y>=-1&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1&&labels.every(v=>v.x>=p.x-1&&v.right<=p.right+1),overflow:pane.scrollWidth-pane.clientWidth}})
   const assertGeo=async()=>{const g=await geometry();assert(g.inside&&g.overflow<=1,JSON.stringify(g));assert.equal(g.labels.length,2);assert(Math.abs(g.labels[0].w-g.labels[1].w)<=1);return g}
   assert.ok(await radio('草稿模式').isChecked());await assertGeo();await settings.evaluate(e=>e.dataset.lifecycleProbe='kept')
   if(width===360){
    const started=gate(),hold=gate();release=hold.open;let reads=0,error
    const handler=async route=>{if(route.request().method()!=='GET'||await settings.locator('.settings-surface').getAttribute('aria-busy').catch(()=>null)!=='true')return route.continue();reads++;let response
     try{response=await route.fetch();assert.equal(response.status(),200);started.open();await hold.promise;await route.fulfill({response})}catch(e){error=e;await route.abort().catch(()=>{})}finally{await response?.dispose()}}
    await p.route(u=>u.pathname===api,handler)
    await radio('直写模式').click();await Promise.race([started.promise,pause(10000).then(()=>{throw Error('mode preflight real GET not received')})]);if(error)throw error
    assert.ok(await settings.isVisible());assert.equal(await radio('草稿模式').isChecked(),true);assert.equal(await radio('直写模式').isEnabled(),false)
    const a=await settings.locator('[data-setting=persistenceMode] label').first().boundingBox(),d=await settings.locator('[data-setting=persistenceMode] label').last().boundingBox();assert(a&&d)
    for(let i=0;i<4;i++){const box=i%2?a:d;await p.mouse.click(box.x+box.width/2,box.y+box.height/2)}
    await p.keyboard.press('Escape');await p.mouse.click(2,2);await b(settings,'关闭对话框').click()
    assert.ok(await settings.isVisible());assert.equal(await settings.getAttribute('data-lifecycle-probe'),'kept');assert.equal(await category('编辑与保存').getAttribute('aria-selected'),'true');assert.equal(reads,1,'busy repeat launched additional preflight')
    hold.open();release=undefined;await atMode('直写模式');assert.equal(await settings.getAttribute('data-lifecycle-probe'),'kept');await p.unroute(u=>u.pathname===api,handler);await p.unrouteAll({behavior:'wait'})
    await wait(()=>textArea().isEditable(),'direct editor ready');pass(tag+' delayed genuine preflight, repeated clicks/Esc/outside/close vetoed then same modal/focus',{reads})
    await radio('草稿模式').click();await atMode('草稿模式');await wait(()=>textArea().isEditable(),'draft editor ready')
   }else{
    let blocked=0
    const handler=async route=>{if(route.request().method()==='GET'&&await settings.locator('.settings-surface').getAttribute('aria-busy').catch(()=>null)==='true'){blocked++;return route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({code:'READ_ONLY',message:'合成测试：暂时无法读取原文档'})})}return route.continue()}
    await p.route(u=>u.pathname===api,handler);await radio('直写模式').click();await review.waitFor();await review.getByText(/合成测试/).waitFor();assert.equal(blocked,1);assert.equal(await bar.getAttribute('data-save-mode'),'draft')
    await p.keyboard.press('Escape');await review.waitFor({state:'hidden'});await atMode('草稿模式');await p.unrouteAll({behavior:'wait'});await wait(()=>textArea().isEditable(),'lease after cancellation');pass(tag+' clean preflight error may cancel without losing category/focus and retry',{blocked})
   }
   // Actual repeated controls at both sizes, no intermediate dismissal or
   // manufactured state. Only wait for real editor authority before switching.
   await settings.evaluate(e=>e.dataset.lifecycleProbe='rounds')
   const metrics=[]
   for(let i=0;i<6;i++){
    const name=i%2?'草稿模式':'直写模式',trigger=i%2?'手动':'自动',before=performance.now()
    await radio(trigger).click();assert.ok(await radio(trigger).isChecked());await radio(name).click();await atMode(name);assert.ok(await radio(trigger).isChecked());assert.equal(await settings.getAttribute('data-lifecycle-probe'),'rounds');metrics.push({mode:name,ms:Math.round(performance.now()-before),geometry:await assertGeo()});await wait(()=>textArea().isEditable(),'editor ready between switches')
   }
   assert.deepEqual(report.writes,[],'clean toggles created document or draft writes')
   // A user can navigate another category and return, then dismiss the idle
   // settings through a genuine backdrop click; a new dialog is normal.
   await category('外观').click();assert.ok(await settings.getByRole('tabpanel',{name:'外观',exact:true}).isVisible());await category('编辑与保存').click();assert.equal(await panel.getAttribute('id'),id0);await p.mouse.click(2,2);await settings.waitFor({state:'hidden'});await open();assert.ok(await radio('草稿模式').isChecked());assert.ok(await radio('手动').isChecked());await p.keyboard.press('Escape');await settings.waitFor({state:'hidden'})
   assert.equal(await textArea().inputValue(),original);assert.deepEqual(await sample(),initial);pass(tag+' six alternating actual policy/trigger choices; same dialog and focus, category navigation, backdrop and Esc close',{metrics})
  }finally{release?.();release=undefined;await p.unrouteAll({behavior:'wait'});await ctx.close()}
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.deepEqual(report.writes,[]);assert.deepEqual(await sample(),initial)
}catch(e){report.failure=String(e.stack);throw e}finally{
 if(browser){report.cleanup.contexts=browser.contexts().length;await browser.close();report.cleanup.browserClosed=!browser.isConnected()};await svc?.close();if(port)report.cleanup.portFree=await bind(port)===port;assert.equal(path.dirname(tmp),base);assert.ok(path.basename(tmp).startsWith('lmd-settings-boundary-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});report.cleanup.removed=true
 if(process.env.LOCALMD_SETTINGS_BOUNDARY_EVIDENCE)await fs.writeFile(process.env.LOCALMD_SETTINGS_BOUNDARY_EVIDENCE,JSON.stringify(report,null,2))
 console.log(JSON.stringify(report))
}
