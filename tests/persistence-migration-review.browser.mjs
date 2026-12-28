// Native Chrome partial migration review. A real first save commits; the second request
// encounters a controlled 403. Retry explicitly retains the second draft, never replays the first.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'lmd-mode-review-partial-')),notes=path.join(tmp,'notes')
const originals={'A.md':'# Alpha\n\nOriginal A\n','B.md':'# Beta\n\nOriginal B\n'}
let svc,browser,port
async function freePort(port=0){return new Promise((ok,reject)=>{const s=net.createServer().once('error',reject);s.listen(port,'127.0.0.1',()=>{const v=s.address().port;s.close(e=>e?reject(e):ok(v))})})}
async function wait(fn,n){const end=Date.now()+10000;do{if(await fn())return;await new Promise(r=>setTimeout(r,50))}while(Date.now()<end);assert.fail(n)}
try{
 await fs.mkdir(notes);for(const [name,text] of Object.entries(originals))await fs.writeFile(path.join(notes,name),text)
 await fs.utimes(path.join(notes,'A.md'),new Date(),new Date(Date.now()+5000))
 const cfg=loadConfig(path.resolve('localmd.example.yaml'));cfg.server.port=port=await freePort();cfg.roots=[{id:'notes',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lan.enabled=cfg.plantuml.enabled=cfg.logging.enabled=false;cfg.ui.mode='sv';cfg.save.mode='manual'
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port});browser=await chromium.launch({channel:'chrome',headless:true})
 const ctx=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN'}),p=await ctx.newPage(),errors=[],puts=[]
 p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));p.on('request',req=>{if(req.method()==='PUT'&&/\/content$/.test(req.url()))puts.push(req.url())})
 const crumb=p.locator('.breadcrumb [aria-current=page]'),sv=()=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
 const button=(name,scope=p)=>scope.getByRole('button',{name,exact:true})
 await p.goto(svc.ticket());await crumb.filter({hasText:'A.md'}).waitFor();await wait(()=>sv().isEditable(),'first editable')
 const docs=(await (await p.request.get(svc.origin+'/api/catalog')).json()).docs,aid=docs.find(x=>x.path==='A.md').docId,bid=docs.find(x=>x.path==='B.md').docId
 async function edit(text){await sv().click();await sv().press('Control+End');await p.keyboard.insertText(text);await wait(async()=>await p.locator('.save-state').getAttribute('aria-label').then(x=>/未保存|草稿已保存/.test(x)),'dirty '+text)}
 await edit('FIRST-COMMIT')
 await p.locator('button.file-row[data-menu-doc="'+bid+'"]').first().click();await crumb.filter({hasText:'B.md'}).waitFor();await wait(()=>sv().isEditable(),'second editable');await edit('SECOND-RETAIN')
 const sourceFile='**/api/docs/'+bid+'/content'
 await p.route(sourceFile,async r=>{if(r.request().method()==='PUT')await r.fulfill({status:403,contentType:'application/json',body:JSON.stringify({code:'READ_ONLY',message:'合成测试：第二篇拒绝写入'})});else await r.continue()})
 await button('设置').click();const settings=p.getByRole('dialog',{name:'设置',exact:true});await settings.getByRole('tab',{name:'编辑与保存',exact:true}).click();const settingsPanel=settings.getByRole('tabpanel',{name:'编辑与保存',exact:true});const panelId=await settingsPanel.getAttribute('id');await settings.getByRole('radio',{name:'直写模式',exact:true}).click()
 const review=p.getByRole('dialog',{name:'切换保存模式',exact:true});await review.waitFor()
 const ra=review.locator('.mode-review-item').filter({hasText:'notes/A.md'}),rb=review.locator('.mode-review-item').filter({hasText:'notes/B.md'})
 await wait(()=>ra.getByRole('radio',{name:'写入原文件',exact:true}).isEnabled(),'review ready')
 await ra.getByRole('radio',{name:'写入原文件',exact:true}).check();await rb.getByRole('radio',{name:'写入原文件',exact:true}).check()
 await button('确认切换',review).click()
 await ra.locator('.mode-review-done').waitFor();await rb.locator('.panel-error-text').waitFor()
 assert.ok(await ra.getByRole('radio',{name:'写入原文件',exact:true}).isChecked())
 assert.equal(await ra.getByRole('radio',{name:'保留草稿',exact:true}).isEnabled(),false)
 assert.ok((await fs.readFile(path.join(notes,'A.md'),'utf8')).includes('FIRST-COMMIT'))
 assert.equal(await fs.readFile(path.join(notes,'B.md'),'utf8'),originals['B.md'])
 assert.ok(await p.locator('#localmd-open-tabs').isVisible())
 assert.equal(puts.filter(x=>x.includes('/'+aid+'/')).length,1);assert.equal(puts.filter(x=>x.includes('/'+bid+'/')).length,1)
 if(process.env.LOCALMD_MODE_UI_EVIDENCE){await fs.mkdir(process.env.LOCALMD_MODE_UI_EVIDENCE,{recursive:true});await p.screenshot({path:path.join(process.env.LOCALMD_MODE_UI_EVIDENCE,'partial-migration.png')})}
 await p.unroute(sourceFile)
 await rb.getByRole('radio',{name:'保留草稿',exact:true}).check()
 await button('确认切换',review).click();await review.waitFor({state:'hidden'})
 await wait(async()=>await p.locator('.document-bar').getAttribute('data-save-mode').then(x=>x==='direct'),'direct migration complete')
 await settingsPanel.waitFor();assert.equal(await settingsPanel.getAttribute('id'),panelId);assert.ok(await settings.getByRole('radio',{name:'直写模式',exact:true}).isChecked());assert.ok(await settings.getByRole('radio',{name:'直写模式',exact:true}).evaluate(el=>el===document.activeElement));await p.keyboard.press('Escape')
 assert.equal(puts.filter(x=>x.includes('/'+aid+'/')).length,1);assert.equal(puts.filter(x=>x.includes('/'+bid+'/')).length,1)
 assert.equal(await fs.readFile(path.join(notes,'B.md'),'utf8'),originals['B.md'])
 const snap=await (await p.request.get(svc.origin+'/api/docs/'+bid)).json();assert.ok(snap.drafts.some(d=>d.kind!=='recovery'&&d.text.includes('SECOND-RETAIN')))
 assert.equal(await p.locator('#localmd-open-tabs').count(),0);assert.deepEqual(errors,[])
 console.log('PASS partial real first write / injected second refusal / completed choice disabled / changed second choice / no repeated original write / exact retained draft')
 await ctx.close();assert.equal(browser.contexts().length,0)
}finally{await browser?.close();await svc?.close();assert.equal(path.dirname(tmp),path.resolve(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('lmd-mode-review-partial-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});if(port)assert.equal(await freePort(port),port)}
