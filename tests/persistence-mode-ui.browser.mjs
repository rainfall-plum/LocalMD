// Real Chrome UI for persistence-mode settings, explicit migration review and recovery-copy labeling.
// All content uses a disposable local note root. Failures are injected only in this browser's save request.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {randomUUID} from 'node:crypto'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'lmd-mode-ui-')),notes=path.join(tmp,'notes')
const A='# Alpha\n\nUNIQUE_ALPHA_RESULT\n',B='# Beta\n\nOriginal B\n'
let svc,browser,p,port
const errors=[],checks=[]
const pass=(name)=>{checks.push(name);console.log('PASS',name)}
async function freePort(port=0){return new Promise((ok,reject)=>{const s=net.createServer().once('error',reject);s.listen(port,'127.0.0.1',()=>{const n=s.address().port;s.close(e=>e?reject(e):ok(n))})})}
async function wait(fn,label){const deadline=Date.now()+10000;do{if(await fn())return;await new Promise(r=>setTimeout(r,50))}while(Date.now()<deadline);assert.fail(label)}
try{
 await fs.mkdir(notes);await fs.writeFile(path.join(notes,'Alpha.md'),A);await fs.writeFile(path.join(notes,'Beta.md'),B)
 await fs.utimes(path.join(notes,'Alpha.md'),new Date(),new Date(Date.now()+5000))
 const cfg=loadConfig(path.resolve('localmd.example.yaml'))
 cfg.server.port=port=await freePort();cfg.roots=[{id:'notes',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lan.enabled=cfg.plantuml.enabled=cfg.logging.enabled=false;cfg.save.mode='manual';cfg.ui.mode='sv'
 svc=await createServer(cfg);await svc.app.listen({port,host:'127.0.0.1'})
 browser=await chromium.launch({channel:'chrome',headless:true})
 const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'})
 p=await ctx.newPage();p.setDefaultTimeout(10000);p.on('pageerror',e=>errors.push(e.message))
 await p.goto(svc.ticket())
 const d=()=>p.locator('dialog[open]'),b=(name,scope=p)=>scope.getByRole('button',{name,exact:true})
 const radio=(name,scope=d())=>scope.getByRole('radio',{name,exact:true})
 const crumb=p.locator('.breadcrumb [aria-current=page]'),sv=()=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
 const opened=async name=>{await crumb.filter({hasText:name}).waitFor();await sv().waitFor();await wait(async()=>await sv().isEditable(),'editor lease')}
 const settings=async category=>{await b('设置').click();await d().getByRole('tab',{name:category,exact:true}).click();await d().getByRole('tabpanel',{name:category,exact:true}).waitFor()}
 await opened('Alpha.md')
 const catalog=(await (await p.request.get(svc.origin+'/api/catalog')).json()).docs
 const aid=catalog.find(x=>x.path==='Alpha.md').docId,bid=catalog.find(x=>x.path==='Beta.md').docId
 const row=id=>p.locator('button.file-row[data-menu-doc="'+id+'"]').first()
 await settings('编辑与保存');assert.ok(await radio('草稿模式').isChecked());assert.ok(await radio('继承本机配置').isChecked())
 await radio('手动').check();assert.ok(await radio('手动').isChecked());await p.keyboard.press('Escape');await d().waitFor({state:'hidden'})
 pass('default draft, save trigger inherits YAML, explicit manual choice')
 async function append(text){await sv().click();await sv().press('Control+End');await p.keyboard.insertText(text);await wait(async()=>await sv().inputValue().then(v=>v.includes(text)),'text input');await wait(async()=>await p.locator('.save-state').getAttribute('aria-label').then(v=>/未保存|草稿已保存/.test(v||'')),'dirty state')}
 await append('A-DRAFT-ONLY');await row(bid).click();await opened('Beta.md');await append('B-DRAFT-ONLY')
 assert.ok(await p.locator('#localmd-open-tabs').isVisible(),'two active draft tabs')
 await settings('编辑与保存');const editorPanel=()=>p.getByRole('dialog',{name:'设置',exact:true}).getByRole('tabpanel',{name:'编辑与保存',exact:true})
 const originalPanelId=await editorPanel().getAttribute('id');await radio('直写模式').click()
 const review=p.getByRole('dialog',{name:'切换保存模式',exact:true});await review.waitFor();await wait(async()=>await review.getByRole('radio',{name:'保留草稿',exact:true,checked:true}).count()===2,'both default retain choices')
 const item=review.locator('.mode-review-item').first();await radio('放弃当前修改',item).check()
 assert.equal(await b('确认切换',review).isEnabled(),false)
 await review.getByRole('checkbox',{name:/确认放弃所选当前修改/}).check();assert.ok(await b('确认切换',review).isEnabled())
 await b('取消',review).click();await review.waitFor({state:'hidden'});await editorPanel().waitFor();assert.equal(await editorPanel().getAttribute('id'),originalPanelId);assert.ok(await radio('草稿模式').isChecked());assert.ok(await radio('草稿模式').evaluate(el=>el===document.activeElement))
 await p.keyboard.press('Escape');await d().waitFor({state:'hidden'});assert.ok(await p.locator('#localmd-open-tabs').isVisible());assert.ok((await sv().inputValue()).includes('B-DRAFT-ONLY'))
 pass('migration rows default retain, explicit discard confirmation and cancel preserve current text and mode')
 await settings('编辑与保存');const panelId=await editorPanel().getAttribute('id');await radio('直写模式').click();await review.waitFor();await b('确认切换',review).click();await review.waitFor({state:'hidden'});await editorPanel().waitFor();assert.equal(await editorPanel().getAttribute('id'),panelId);assert.ok(await radio('直写模式').isChecked());assert.ok(await radio('直写模式').evaluate(el=>el===document.activeElement));await p.keyboard.press('Escape');await d().waitFor({state:'hidden'})
 await opened('Beta.md');assert.equal(await sv().inputValue(),B);assert.equal(await p.locator('#localmd-open-tabs').count(),0)
 assert.deepEqual(await fs.readFile(path.join(notes,'Alpha.md'),'utf8'),A);assert.deepEqual(await fs.readFile(path.join(notes,'Beta.md'),'utf8'),B)
 for(const [id,label] of [[aid,'A-DRAFT-ONLY'],[bid,'B-DRAFT-ONLY']]){
   const snap=await (await p.request.get(svc.origin+'/api/docs/'+id)).json()
   assert.ok(snap.drafts.some(x=>x.text.includes(label)&&x.kind!=='recovery'))
 }
 await settings('编辑与保存');assert.ok(await radio('直写模式').isChecked());assert.ok(await radio('手动').isChecked());await p.keyboard.press('Escape')
 pass('confirmed retain migration returns to the same settings category and focus, preserves ordinary drafts and hides tab bar')
 await append('B-DIRECT-EDIT')
 await p.keyboard.press('Control+Shift+F');const search=p.getByRole('dialog',{name:'全文搜索',exact:true});await search.waitFor()
 await b('分屏预览',search).click();await search.getByRole('textbox',{name:'搜索正文'}).fill('UNIQUE_ALPHA_RESULT')
 if(await search.getByRole('button',{name:'输入即搜'}).getAttribute('aria-pressed')==='false')await b('搜索',search).click()
 const hit=search.locator('.search-hit').first();await hit.waitFor();const before=await search.locator('.search-hit').count()
 let blocked=0
 const savePattern='**/api/docs/'+bid+'/content'
 const rejectSave=async route=>{if(route.request().method()==='PUT'){blocked++;await route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({code:'READ_ONLY',message:'合成测试：写入被拒绝'})})}else await route.continue()}
 await p.route(savePattern,rejectSave)
 await hit.click();await search.getByText(/搜索结果已保留/).waitFor();assert.equal(blocked,1);assert.equal(await search.getByRole('textbox',{name:'搜索正文'}).inputValue(),'UNIQUE_ALPHA_RESULT');assert.equal(await search.locator('.search-hit').count(),before)
 assert.ok((await crumb.textContent()).includes('Beta.md'));assert.ok((await sv().inputValue()).includes('B-DIRECT-EDIT'));assert.equal(await fs.readFile(path.join(notes,'Beta.md'),'utf8'),B)
 await p.unroute(savePattern,rejectSave);await hit.click();await search.waitFor({state:'hidden'});await opened('Alpha.md');assert.ok((await fs.readFile(path.join(notes,'Beta.md'),'utf8')).includes('B-DIRECT-EDIT'));assert.equal(await p.locator('#localmd-open-tabs').count(),0)
 pass('direct search retains query/results on injected save refusal, then retries and opens only after original file save')
 // Seed an independent synthetic recovery row through the real server API, only to check the distinct UI.
 const session=await (await p.request.post(svc.origin+'/api/session',{headers:{origin:svc.origin},data:{ticket:''}})).json()
 const snap=await (await p.request.get(svc.origin+'/api/docs/'+aid)).json()
 const branch=randomUUID()
 const receipt=await p.request.put(svc.origin+'/api/docs/'+aid+'/drafts/'+branch,{headers:{origin:svc.origin,'x-csrf-token':session.csrf},data:{text:A+'RECOVERY-ONLY',baseText:A,baseRev:snap.baseRev,editSeq:1,kind:'recovery'}})
 assert.equal(receipt.status(),200)
 await settings('存储与维护');await d().getByText('恢复副本',{exact:true}).waitFor()
 const summary=d().locator('summary').filter({hasText:'含恢复副本的文档'});await summary.click();const details=summary.locator('..')
 await details.getByRole('button',{name:/Alpha.md/}).click()
 const copies=p.getByRole('dialog',{name:'恢复草稿与副本',exact:true});await copies.waitFor()
 await copies.getByRole('group',{name:'草稿与恢复副本列表'}).getByRole('button').filter({hasText:'恢复副本'}).waitFor()
 assert.equal(await fs.readFile(path.join(notes,'Alpha.md'),'utf8'),A)
 pass('separate recovery statistics and kind labels; browsing recovery copies does not write original file')
 assert.deepEqual(errors,[])
 await ctx.close();assert.equal(browser.contexts().length,0)
 console.log(JSON.stringify({checks,errors,chrome:browser.version()}))
}finally{
 await browser?.close();await svc?.close()
 assert.equal(path.dirname(tmp),path.resolve(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('lmd-mode-ui-'))
 await fs.rm(tmp,{recursive:true,force:true,maxRetries:4})
 if(port)assert.equal(await freePort(port),port)
}
