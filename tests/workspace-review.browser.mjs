// Full-workspace review. Temporary files and loopback only; production state is never used.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp, mkdir, rm, writeFile, readFile, utimes} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const project=process.cwd(),stage=process.env.LOCALMD_STAGED_ROOT,out=process.env.LOCALMD_AUDIT
const fixture=await mkdtemp(path.join(tmpdir(),'LocalMD-allui-'))
const folder=path.join(fixture,'notes')
await mkdir(folder)
const home=path.join(folder,'alpha.md'),alt=path.join(folder,'beta.md')
const lines='# Alpha\n\nHello.\n\n## Steps\n\nSecond paragraph.\n'
await writeFile(home,lines);await writeFile(alt,'# Beta\n\nSecond file\n');await utimes(home,new Date(),new Date(Date.now()+1500))
const port=await new Promise(r=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})})
const cfg=loadConfig('localmd.example.yaml')
cfg.server.port=port;cfg.roots=[{id:'notes',path:folder,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(fixture,'state'),imageDir:path.join(fixture,'images')})
if(stage)process.chdir(stage)
const service=await createServer(cfg)
let browser
try{
 await service.app.listen({port,host:'127.0.0.1'});browser=await chromium.launch({channel:'chrome',headless:true})
 const ctx=await browser.newContext({viewport:{width:1280,height:800},colorScheme:'light'}), errors=[],external=[]
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
 const page=await ctx.newPage();page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(String(e)))
 const shot=async(name)=>{if(out){await mkdir(out,{recursive:true});await page.screenshot({path:path.join(out,name+'.png'),animations:'disabled'})}}
 const wait=async()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
 await page.goto(service.ticket())
 await page.locator('iframe').contentFrame().locator('h1').filter({hasText:'Alpha'}).waitFor()
 const frame=page.locator('iframe').contentFrame(), more=page.getByRole('button',{name:'更多',exact:true}), search=page.getByRole('combobox',{name:'搜索文件'}),bar=page.locator('.document-bar')
 const modeButtons=bar.locator('.selector button'),exitReader=page.getByRole('button',{name:'退出阅读模式',exact:true})
 const checked=async(name)=>{await more.click();await page.getByRole('menuitemcheckbox',{name,exact:true}).click();await wait()}
 const menu=async(name)=>{await more.click();await page.getByRole('menuitem',{name,exact:true}).click();await page.getByRole('dialog').waitFor()}
 const focused=el=>el.evaluate(e=>document.activeElement===e)
 const bounded=async(el)=>{const r=await el.boundingBox(),{width,height}=page.viewportSize();assert.ok(r&&r.width>0&&r.height>0&&r.x>=-1&&r.y>=-1&&r.x+r.width<=width+1&&r.y+r.height<=height+1,JSON.stringify(r))}
 const alpha=page.locator('.breadcrumb [aria-current=page]').filter({hasText:'alpha.md'}),beta=page.locator('.breadcrumb [aria-current=page]').filter({hasText:'beta.md'})
 for(let i=0;i<3;i++){
   await modeButtons.nth(i).click()
   await frame.locator('html[data-mode='+['wysiwyg','ir','sv'][i]+']').waitFor({state:'attached'})
   await checked('阅读模式')
   await frame.locator('.vditor-preview:visible h1').filter({hasText:'Alpha'}).waitFor()
   assert.equal(await frame.locator('.vditor-content :is(textarea,[contenteditable=true]):visible').count(),0)
   assert.equal(await modeButtons.count(),0)
   await bounded(exitReader)
   await exitReader.click()
   await frame.locator('#editor .'+['vditor-wysiwyg','vditor-ir','vditor-sv'][i]+':visible').first().waitFor()
   assert.equal(await modeButtons.nth(i).getAttribute('aria-pressed'),'true')
   await page.waitForFunction(()=>document.activeElement?.matches('.document-bar .selector [aria-pressed=true]'))
 }
 const area=frame.locator('textarea:visible').first()
 await area.focus();await area.press('Control+End');await page.keyboard.insertText('unsaved-audit')
 await page.waitForFunction(()=>document.querySelector('.save-state:not(:disabled)'))
 const pending=await area.inputValue()
 await page.setViewportSize({width:320,height:550});await checked('阅读模式')
 await frame.locator('.vditor-preview').getByText('unsaved-audit',{exact:false}).first().waitFor()
 // One-column reading, no hidden source leaking; the same editor and undo survive round-trip.
 const pane=await frame.locator('.vditor-preview').boundingBox(),host=await page.locator('iframe').boundingBox()
 assert.ok(Math.abs(host.width-pane.width)<3,JSON.stringify({pane,host}))
 await bounded(exitReader);await shot('reading-320px')
 await exitReader.click();await area.waitFor();assert.equal(await area.inputValue(),pending)
 await area.focus();await area.press('Control+z')
 await page.waitForFunction(()=>!document.querySelector('.save-state:not(:disabled)'))
 assert.equal(await area.inputValue(),lines,'undo still restores exact original source')
 assert.equal(await readFile(home,'utf8'),lines)
 await frame.locator('textarea:visible').first().press('Control+k')
 await search.fill('no-such-file');const empty=page.getByRole('listbox',{name:'搜索结果'})
 assert.equal(await search.getAttribute('aria-controls'),await empty.getAttribute('id'))
 assert.equal(await search.getAttribute('aria-activedescendant'),null)
 const desc=await search.getAttribute('aria-describedby');assert.match(await page.locator('#'+desc).innerText(),/没有匹配/)
 await search.fill('beta');await search.press('Enter');await beta.waitFor();await wait()
 assert.equal(await focused(page.locator('.expand')),true)
 await page.locator('.expand').click();await page.locator('.recent-items').getByRole('button',{name:/alpha\.md/}).click();await alpha.waitFor();await wait()
 assert.equal(await focused(page.locator('.expand')),true)
 await page.emulateMedia({colorScheme:'dark'})
 await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
 await page.setViewportSize({width:390,height:720})
 for(const label of ['设置','文档信息','文档图片','快捷键说明']){
   await menu(label);await bounded(page.getByRole('dialog'));if(label==='设置')await shot('settings-dark-390px')
   await page.keyboard.press('Escape');assert.equal(await focused(more),true)
 }
 await page.getByRole('button',{name:'版本历史',exact:true}).click();await bounded(page.getByRole('dialog'));await page.keyboard.press('Escape')
 await checked('文档大纲');await frame.locator('#lmd-outline').waitFor()
 await frame.locator('#lmd-outline nav button').filter({hasText:'Steps'}).click();await page.keyboard.press('Escape');await frame.locator('#lmd-outline').waitFor({state:'hidden'})
 await page.setViewportSize({width:1280,height:800});await menu('设置');await bounded(page.getByRole('dialog'));await page.keyboard.press('Escape')
 await page.emulateMedia({colorScheme:'light'});await wait()
 assert.equal(await readFile(home,'utf8'),lines);assert.equal(await readFile(alt,'utf8'),'# Beta\n\nSecond file\n')
 // A real Chromium EventSource observes a short, cleanly ended stream, then reconnects to the fixture.
 await page.setViewportSize({width:320,height:550});let calls=0, resume
 const gate=new Promise(r=>{resume=r})
 const route=async r=>{if(calls++===0)return r.fulfill({status:200,contentType:'text/event-stream',body:'retry: 350\n: fixture\n\n'});await gate;return r.continue()}
 await page.route('**/api/events',route);await page.reload()
 const warning=page.getByRole('status').filter({hasText:'文件变更监听暂时中断'});await warning.waitFor()
 assert.equal(await page.locator('aside:visible').count(),0);await bounded(warning);await frame.locator('h1:visible').filter({hasText:'Alpha'}).first().waitFor();await shot('listener-offline-320px')
 resume();await warning.waitFor({state:'hidden'});await page.unroute('**/api/events',route)
 // Isolate empty, loading and fatal states at host API boundary; no real notes or failed service needed.
 let release
 const held=new Promise(r=>{release=r});const emptyResponse=async r=>{await held;return r.fulfill({status:200,json:{docs:[],roots:[{id:'notes',path:folder,online:true,access:'edit'}]}})}
 await page.route('**/api/catalog',emptyResponse);await page.emulateMedia({colorScheme:'dark'});await page.reload({waitUntil:'domcontentloaded'})
 await page.getByRole('status').filter({hasText:'正在读取文档目录'}).waitFor();release()
 await page.getByRole('heading',{name:'等待 Markdown 文档'}).waitFor();await bounded(page.getByRole('button',{name:'重新检查'}));await shot('empty-dark-320px')
 await page.unroute('**/api/catalog',emptyResponse)
 await page.route('**/api/catalog',r=>r.fulfill({status:503,json:{message:'本地目录服务暂时不可用'}}))
 await page.reload({waitUntil:'domcontentloaded'});await page.getByRole('alert').filter({hasText:'本地目录服务暂时不可用'}).waitFor()
 await bounded(page.getByRole('button',{name:'重新连接'}));await shot('error-dark-320px')
 assert.deepEqual(errors,[]);assert.deepEqual(external,[])
 console.log('Full UI Chromium checks passed: 3 reader modes, preserved unsaved bytes/undo, visible 320px exit, keyboard/pointer mobile focus, empty search semantics, light/dark workspace, 5 dialogs, outline, event-stream drop/reconnect, loading, empty and failure states. No external requests or page errors.')
}finally{process.chdir(project);await browser?.close();await service.close();await rm(fixture,{recursive:true,force:true,maxRetries:3})}
