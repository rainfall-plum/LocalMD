// Native Chrome responsive direct-mode controls, review keyboard flow and rapid search clicks.
// Uses a disposable note root and only synthetic content. The held save really writes the fixture.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const root=await fs.mkdtemp(path.join(os.tmpdir(),'lmd-responsive-mode-'))
const reports=[],errors=[]
const evidence=process.env.LOCALMD_MODE_UI_EVIDENCE
let browser,svc,port
const A='# Alpha\n\nOriginal A\n',B='# Beta\n\nNATIVE_BETA_RESULT\n'
async function freePort(port=0){return new Promise((ok,reject)=>{const s=net.createServer().once('error',reject);s.listen(port,'127.0.0.1',()=>{const n=s.address().port;s.close(e=>e?reject(e):ok(n))})})}
async function until(fn,label,budget=10000){const end=Date.now()+budget;do{if(await fn())return;await new Promise(r=>setTimeout(r,50))}while(Date.now()<end);assert.fail(label)}
const gate=()=>{let open;const promise=new Promise(r=>{open=r});return {promise,open}}
const pass=(name,details={})=>{reports.push({name,...details});console.log('PASS',name,JSON.stringify(details))}
try{
 browser=await chromium.launch({channel:'chrome',headless:true})
 if(evidence)await fs.mkdir(evidence,{recursive:true})
 for(const [width,height,theme] of [[390,844,'dark'],[1024,700,'light']]){
  const tag=width+'-'+theme,dir=path.join(root,tag),notes=path.join(dir,'notes'),af=path.join(notes,'Alpha.md'),bf=path.join(notes,'Beta.md')
  await fs.mkdir(notes,{recursive:true});await fs.writeFile(af,A);await fs.writeFile(bf,B);await fs.utimes(af,new Date(),new Date(Date.now()+5000))
  const cfg=loadConfig(path.resolve('localmd.example.yaml'))
  cfg.server.port=port=await freePort();cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.lan.enabled=cfg.plantuml.enabled=cfg.logging.enabled=false;cfg.save.mode='manual';cfg.ui.mode='sv'
  svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
  const ctx=await browser.newContext({viewport:{width,height},colorScheme:theme,locale:'zh-CN'})
  let release
  try{
   const p=await ctx.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message))
   const btn=(name,scope=p)=>scope.getByRole('button',{name,exact:true}),dlg=()=>p.locator('dialog[open]'),radio=(name,scope=dlg())=>scope.getByRole('radio',{name,exact:true}),sv=()=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
   const crumb=p.locator('.breadcrumb [aria-current=page]'),bar=p.locator('.document-bar')
   const shot=async label=>{if(evidence)await p.screenshot({path:path.join(evidence,tag+'-'+label+'.png')})}
   async function openSettings(page=p){
    const directButton=page.getByRole('button',{name:'设置',exact:true})
    if(await directButton.isVisible())await directButton.click()
    else {await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitem',{name:'设置',exact:true}).click()}
    const settings=page.getByRole('dialog',{name:'设置',exact:true});await settings.waitFor()
    await settings.getByRole('tab',{name:'编辑与保存',exact:true}).click()
    return settings
   }
   async function geometry(dialog){
    return dialog.evaluate(el=>{
      const dr=el.getBoundingClientRect(),pane=el.querySelector('[role=tabpanel]:not([hidden])')??el.querySelector('.dialog-content')
      const r=pane.getBoundingClientRect(),nodes=[...pane.querySelectorAll('label.settings-option,.mode-review-option')].map(a=>a.getBoundingClientRect())
      return {viewport:[innerWidth,innerHeight],dialog:[dr.left,dr.top,dr.right,dr.bottom],inputBounds:nodes.map(x=>[x.left,x.right]),inside:dr.left>=-1&&dr.top>=-1&&dr.right<=innerWidth+1&&dr.bottom<=innerHeight+1&&nodes.every(x=>x.left>=r.left-1&&x.right<=r.right+1),scrollWidth:pane.scrollWidth,clientWidth:pane.clientWidth}
    })
   }
   await p.goto(svc.ticket());await crumb.filter({hasText:'Alpha.md'}).waitFor();await until(()=>sv().isEditable(),'alpha writable')
   const docs=(await (await p.request.get(svc.origin+'/api/catalog')).json()).docs
   const aid=docs.find(d=>d.path==='Alpha.md').docId,bid=docs.find(d=>d.path==='Beta.md').docId
   let second
   if(width===390){
     second=await ctx.newPage();await second.goto(svc.origin+'/?doc='+bid);await second.locator('.breadcrumb [aria-current=page]').filter({hasText:'Beta.md'}).waitFor()
     await p.bringToFront()
   }
   let settings=await openSettings()
   assert.equal(await p.locator('html').getAttribute('data-theme'),theme)
   assert.ok(await radio('草稿模式',settings).isChecked())
   assert.ok(await radio('继承本机配置',settings).isChecked())
   const before=await geometry(settings);assert.ok(before.inside&&before.scrollWidth<=before.clientWidth+2,JSON.stringify(before))
   const panelId=await settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}).getAttribute('id')
   const widths=await settings.locator('[data-setting="persistenceMode"] label.settings-option').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().width));assert.equal(widths.length,2);assert.ok(Math.abs(widths[0]-widths[1])<=1,'mode choices must be equal width')
   await settings.evaluate(el=>{el.dataset.sameSettingsProbe='original'})
   await shot('settings-draft')
   // Native keyboard radio traversal selects direct mode. The original document is clean.
   await radio('草稿模式',settings).focus();await p.keyboard.press('ArrowRight')
   await until(async()=>await bar.getAttribute('data-save-mode').then(v=>v==='direct'),'direct mode activated')
   await settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}).waitFor();assert.equal(await settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}).getAttribute('id'),panelId);assert.equal(await settings.getAttribute('data-same-settings-probe'),'original','clean migration keeps original settings dialog')
   assert.ok(await radio('直写模式',settings).isChecked());assert.ok(await radio('直写模式',settings).evaluate(el=>el===document.activeElement));assert.equal(await p.locator('#localmd-open-tabs').count(),0)
   await p.keyboard.press('Escape');await dlg().waitFor({state:'hidden'})
   if(second){
     await second.bringToFront();const peer=await openSettings(second)
     assert.ok(await peer.getByRole('radio',{name:'草稿模式',exact:true}).isChecked(),'already-open peer does not silently change')
     await second.keyboard.press('Escape');await second.close();await p.bringToFront()
     const fresh=await ctx.newPage();await fresh.goto(svc.origin+'/?doc='+bid);await until(async()=>await fresh.locator('.document-bar').getAttribute('data-save-mode').then(v=>v==='direct'),'new workspace preference');await fresh.close();await p.bringToFront()
   }
   settings=await openSettings();assert.ok(await radio('直写模式',settings).isChecked())
   const after=await geometry(settings);assert.ok(after.inside&&after.scrollWidth<=after.clientWidth+2,JSON.stringify(after))
   await radio('自动',settings).check();assert.ok(await radio('自动',settings).isChecked())
   await radio('手动',settings).check();assert.ok(await radio('手动',settings).isChecked());await p.keyboard.press('Escape');await dlg().waitFor({state:'hidden'})
   await btn('更多').click();const menu=p.getByRole('menu',{name:'文档操作',exact:true});await menu.waitFor()
   assert.equal(await menu.getByRole('menuitem',{name:'关闭当前文档',exact:true}).count(),1)
   assert.equal(await menu.getByRole('group',{name:'标签管理',exact:true}).count(),0)
   await p.keyboard.press('Escape');assert.ok(await btn('更多').evaluate(el=>document.activeElement===el))
   pass(tag+' mode controls fit, keyboard switch, explicit triggers, no tab management'+(width===390?', peer/new-window scope':''),{before,after})
   await until(()=>sv().isEditable(),'editable after migration')
   await sv().click();await sv().press('Control+End');const text='DIRTY-'+tag;await p.keyboard.insertText(text)
   await until(async()=>await p.locator('.save-state').getAttribute('aria-label').then(v=>v.includes('原文件未保存')),'raw dirty status')
   if(width===390){
     await p.locator('.recovery-notice[role=status]').filter({hasText:'恢复副本已保存，原文件未保存'}).waitFor({timeout:25000})
     assert.equal(await fs.readFile(af,'utf8'),A)
     const recovery=(await (await p.request.get(svc.origin+'/api/docs/'+aid)).json()).drafts
     assert.ok(recovery.some(d=>d.kind==='recovery'&&d.text.includes(text)))
     assert.ok(!recovery.some(d=>d.kind!=='recovery'&&d.text.includes(text)))
     await shot('recovery-status')
     const statusText=await p.locator('.save-state').getAttribute('aria-label')
     assert.match(statusText,/原文件未保存/);pass(tag+' real 15s checkpoint remains distinct from original save',{statusText})
     // Reverse migration on a dirty document: accessible review, escape and explicit retain.
     settings=await openSettings();const reversePanelId=await settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}).getAttribute('id');await radio('草稿模式',settings).click()
     const review=p.getByRole('dialog',{name:'切换保存模式',exact:true});await review.waitFor();await until(()=>radio('转为草稿',review).isEnabled(),'review ready')
     assert.ok(await radio('转为草稿',review).isChecked());assert.equal(await radio('放弃当前修改',review).count(),0)
     const g=await geometry(review);assert.ok(g.inside&&g.scrollWidth<=g.clientWidth+2,JSON.stringify(g))
     for(let i=0;i<12;i++){await p.keyboard.press('Tab');assert.ok(await review.evaluate(el=>el.contains(document.activeElement)),'modal focus escaped')}
     await shot('reverse-review');await p.keyboard.press('Escape');await review.waitFor({state:'hidden'});settings=p.getByRole('dialog',{name:'设置',exact:true});await settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}).waitFor();assert.equal(await settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}).getAttribute('id'),reversePanelId);assert.ok(await radio('直写模式',settings).isChecked());assert.ok(await radio('直写模式',settings).evaluate(el=>el===document.activeElement))
     await radio('草稿模式',settings).click();await review.waitFor();await until(()=>radio('转为草稿',review).isEnabled(),'review ready after escape');await btn('确认切换',review).click()
     await review.waitFor({state:'hidden'});await until(async()=>await bar.getAttribute('data-save-mode').then(v=>v==='draft'),'draft mode restored');await settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}).waitFor();assert.equal(await settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}).getAttribute('id'),reversePanelId);assert.ok(await radio('草稿模式',settings).isChecked());assert.ok(await radio('草稿模式',settings).evaluate(el=>el===document.activeElement));await p.keyboard.press('Escape');await dlg().waitFor({state:'hidden'})
     assert.ok((await sv().inputValue()).includes(text));assert.equal(await fs.readFile(af,'utf8'),A)
     const retained=(await (await p.request.get(svc.origin+'/api/docs/'+aid)).json()).drafts
     assert.ok(retained.some(d=>d.kind!=='recovery'&&d.text.includes(text)))
     pass(tag+' reverse migration review keyboard focus, Esc cancellation, exact ordinary draft retention',{geometry:g})
   }else{
     // Hold the actual successful content response, then send repeated physical clicks.
     await p.keyboard.press('Control+Shift+F');const search=p.getByRole('dialog',{name:'全文搜索',exact:true});await search.waitFor()
     await btn('分屏预览',search).click();await search.getByRole('textbox',{name:'搜索正文'}).fill('NATIVE_BETA_RESULT')
     if(await search.getByRole('button',{name:'输入即搜'}).getAttribute('aria-pressed')==='false')await btn('搜索',search).click()
     const hit=search.locator('.search-hit').first();await hit.waitFor()
     const pending=gate(),hold=gate();release=hold.open;let puts=0
     const handler=async route=>{if(route.request().method()!=='PUT')return route.continue();puts++;const res=await route.fetch();assert.equal(res.status(),200);pending.open();await hold.promise;await route.fulfill({response:res});await res.dispose()}
     await p.route('**/api/docs/'+aid+'/content',handler)
     await hit.click();await Promise.race([pending.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('save request not received')),10000))])
     assert.equal(await hit.getAttribute('aria-disabled'),'true');const h=await hit.boundingBox()
     for(let i=0;i<6;i++)await p.mouse.click(h.x+h.width/2,h.y+h.height/2)
     assert.equal(puts,1);assert.ok((await crumb.textContent()).includes('Alpha.md'))
     assert.ok((await fs.readFile(af,'utf8')).includes(text),'fixture is already written while acknowledgement is held')
     assert.equal(await search.getByRole('textbox',{name:'搜索正文'}).inputValue(),'NATIVE_BETA_RESULT')
     await shot('held-save-search')
     hold.open();release=undefined;await search.waitFor({state:'hidden'});await crumb.filter({hasText:'Beta.md'}).waitFor();await until(()=>sv().isEditable(),'beta lease')
     assert.equal(puts,1);assert.equal(await p.locator('#localmd-open-tabs').count(),0);assert.equal(await fs.readFile(bf,'utf8'),B)
     pass(tag+' rapid physical clicks during held real save ACK produce one PUT and one confirmed target',{puts})
   }
   assert.deepEqual(errors,[])
  }finally{release?.();await ctx.close();await svc.close();svc=undefined;assert.equal(await freePort(port),port)}
 }
 assert.equal(browser.contexts().length,0)
 console.log(JSON.stringify({passed:reports.length,reports,errors,chrome:browser.version()}))
}finally{await browser?.close();await svc?.close();assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('lmd-responsive-mode-'));await fs.rm(root,{recursive:true,force:true,maxRetries:4})}
