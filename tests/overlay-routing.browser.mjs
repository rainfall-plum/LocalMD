// Real input routing between the host overlays and the sandboxed (out-of-process)
// editor. Keep this test free of screenshots or sleeps before the tested click:
// they can flush Chromium's hit-test data and conceal a misrouted first click.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { chromium } from 'playwright'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'

const root=process.cwd(), stage=process.env.LOCALMD_STAGED_ROOT
const temp=await mkdtemp(path.join(tmpdir(),'LocalMD-overlay-route-')), dir=path.join(temp,'notes')
await mkdir(dir)
const source='# Alpha\n\nFirst paragraph.\n', alpha=path.join(dir,'alpha.md')
await writeFile(alpha,source)
await writeFile(path.join(dir,'beta.md'),'# Beta\n\nSecond paragraph.\n')
await utimes(alpha,new Date(),new Date(Date.now()+2000))
const cfg=loadConfig('localmd.example.yaml')
const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port))})})
cfg.server.port=port
cfg.roots=[{id:'notes',path:dir,access:'edit'}]
Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')})
if(stage)process.chdir(stage)
const service=await createServer(cfg)
let browser, phase='startup', cycles=0, page, context
const touch=process.env.LOCALMD_TOUCH==='1'
const activate=loc=>touch?loc.tap():loc.click()
const pointer=[]
try{
 await service.app.listen({port,host:'127.0.0.1'})
 browser=await chromium.launch({channel:'chrome',headless:true})
 context=await browser.newContext({viewport:{width:320,height:640},hasTouch:touch})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,route=>route.abort())
 await context.addInitScript(()=>{document.addEventListener('pointerdown',event=>{
   if(event.isTrusted)console.debug('LMD-input '+(window===top?'host':'frame')+' '+event.target.tagName+' '+event.clientX+','+event.clientY)
 },true)})
 page=await context.newPage();page.setDefaultTimeout(6000)
 const errors=[];page.on('pageerror',err=>errors.push(String(err)))
 page.on('console',msg=>{if(msg.type()==='debug'&&msg.text().startsWith('LMD-input ')){pointer.push(msg.text());if(pointer.length>8)pointer.shift()}})
 await page.goto(service.ticket())
 const iframe=page.locator('iframe'),frame=iframe.contentFrame(),more=page.locator('.more-wrap >button')
 const drawer=page.locator('.document-bar .expand'),crumb=page.locator('.breadcrumb [aria-current=page]')
 await frame.locator('h1').filter({hasText:'Alpha'}).waitFor()
 await page.locator('.document-bar .selector button').last().click()
 const area=frame.locator('textarea:visible').first()
 await area.focus();await area.press('Control+End');await page.keyboard.insertText('draft-preservation')
 await page.locator('.save-state:not(:disabled)').waitFor()
 const draft=await area.inputValue()
 // Two real document switches populate the tabs. After this we never replace the
 // current document during a drawer/menu cancellation, and verify iframe identity.
 const switchTo=async name=>{
   await activate(drawer)
   await activate(page.locator('.recent-items button').filter({hasText:name}))
   await crumb.filter({hasText:name}).waitFor()
   await drawer.waitFor()
 }
 for(let round=0;round<8;round++){
   phase='320px drawer '+round;await page.setViewportSize({width:320,height:640})
   await switchTo('beta.md');await switchTo('alpha.md')
   await area.waitFor();assert.equal(await area.inputValue(),draft)
   const identity=await iframe.elementHandle()
   phase='390px menu '+round;await page.setViewportSize({width:390,height:720})
   for(const item of ['文档图片','文档信息']){
     await activate(more)
     await activate(page.locator('.layout-menu').getByRole('menuitem',{name:item,exact:true}))
     await page.getByRole('dialog').waitFor()
     await page.keyboard.press('Escape')
     assert.equal(await more.evaluate(el=>document.activeElement===el),true)
   }
   // A drawer dismissal must not replace the editor or lose draft/undo.
   await activate(drawer);await page.keyboard.press('Escape');await drawer.waitFor()
   assert.equal(await identity.evaluate(el=>el===document.querySelector('iframe')),true)
   await identity.dispose();assert.equal(await area.inputValue(),draft)
   cycles++
 }
 // A focused item that already fits before resizing must stay visible after
 // available height changes, not only when the user presses another arrow.
 phase='focused menu item after viewport shrink'
 await page.setViewportSize({width:390,height:720})
 await activate(more)
 const menu=page.getByRole('menu',{name:'文档操作'})
 const last=menu.getByRole('menuitem',{name:'快捷键说明',exact:true})
 await page.keyboard.press('End')
 const geometry=()=>last.evaluate(e=>{
   const menu=e.closest('[role=menu]'), r=e.getBoundingClientRect(), b=menu.getBoundingClientRect()
   return {focused:document.activeElement===e,visible:r.y>=b.y&&r.bottom<=b.bottom&&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),menuHeight:menu.clientHeight,scroll:menu.scrollTop}
 })
 const initial=await geometry()
 assert.ok(initial.focused&&initial.visible,JSON.stringify(initial))
 await page.setViewportSize({width:320,height:276})
 await page.waitForFunction(height=>document.querySelector('[role=menu]')?.clientHeight<height,initial.menuHeight)
 const resized=await geometry()
 assert.ok(resized.focused&&resized.visible&&resized.scroll>0,JSON.stringify(resized))
 await page.keyboard.press('Enter')
 const shortcuts=page.getByRole('dialog',{name:'快捷键说明'})
 await shortcuts.waitFor();await page.keyboard.press('Escape');await shortcuts.waitFor({state:'hidden'})
 assert.equal(await more.evaluate(el=>document.activeElement===el),true)
 await page.setViewportSize({width:390,height:720})
 phase='outside dismissal and undo'
 await area.focus();await area.press('Control+End');await page.keyboard.insertText('undo-this-edit')
 const changed=await area.inputValue();assert.notEqual(changed,draft)
 await activate(drawer)
 // Use the exposed right edge of the full-page shade (center lies under the sidebar).
 const shade=page.locator('.shade'),box=await shade.boundingBox()
 assert.ok(box)
 await shade[touch?'tap':'click']({position:{x:box.width-3,y:box.height/2}})
 await drawer.waitFor()
 assert.equal(await drawer.evaluate(el=>el===document.activeElement),true)
 await activate(more)
 // A real click outside the menu in the iframe must still dismiss it.
 await area[touch?'tap':'click']({position:{x:3,y:8}})
 await page.locator('.layout-menu').waitFor({state:'detached'})
 assert.equal(await area.inputValue(),changed)
 await area.press('Control+z');assert.equal(await area.inputValue(),draft)
 assert.equal(await readFile(alpha,'utf8'),source)
 assert.deepEqual(errors,[]);console.log('PASS',JSON.stringify({touch,cycles,drawerChoices:cycles*2,menuChoices:cycles*2,chrome:browser.version()}))
}catch(error){console.error('FAIL',JSON.stringify({phase,cycles,pointer}));throw error}
finally{process.chdir(root);await browser?.close();await service.close();await rm(temp,{recursive:true,force:true,maxRetries:3})}
