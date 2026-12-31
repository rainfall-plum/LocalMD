// Native Chrome, actual host, opaque editor, and a disposable draft vault.
// A routine snapshot check must pause write authority, then recover the
// hovered handle at the stationary pointer without requiring a new gesture.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-draft-grip-')),root=path.join(tmp,'notes')
const initial='Alpha\n\nBravo\n\nCharlie\n'
let svc,browser
try{
 await fs.mkdir(root);await fs.writeFile(path.join(root,'fixture.md'),initial)
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'notes',path:root,access:'edit'}];cfg.save.mode='manual'
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lan.enabled=cfg.logging.enabled=cfg.plantuml.enabled=false
 cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 const headers={host:new URL(svc.origin).host,origin:svc.origin},call=(url,method='GET',payload)=>svc.app.inject({method,url:'/api'+url,headers,payload})
 const ses=await call('/session','POST',{ticket:svc.ticket().split('#')[1]});assert.equal(ses.statusCode,200)
 headers.cookie=String(ses.headers['set-cookie']).split(';')[0];headers['x-csrf-token']=ses.json().csrf
 const doc=(await call('/catalog')).json().docs[0],url='/docs/'+doc.docId
 const snap=(await call(url)).json()
 const put=await call(url+'/drafts/previous','PUT',{editSeq:1,baseText:snap.text,baseRev:snap.baseRev,text:'Alpha\n\nBravo\n\nRecovered\n'});assert.equal(put.statusCode,200)
 browser=await chromium.launch({channel:'chrome',headless:true});const ctx=await browser.newContext({viewport:{width:1260,height:850}})
 await ctx.addInitScript(()=>{if(window.top===window){localStorage.setItem('localmd.ui.blockEditing','true');localStorage.setItem('localmd.ui.persistenceMode','"draft"');localStorage.setItem('localmd.ui.saveTrigger','"manual"')}})
 const page=await ctx.newPage(),errors=[];page.setDefaultTimeout(6000);page.on('pageerror',e=>errors.push(e.message))
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>r.abort())
 let hold=false,release,seen
 let entered,gate
 function armObservation(){entered=new Promise(ok=>seen=ok);gate=new Promise(ok=>release=ok);hold=true}
 async function waitForObservation(message){let timer;try{await Promise.race([entered,new Promise((_,fail)=>{timer=setTimeout(()=>fail(Error(message)),17000)})])}finally{clearTimeout(timer)}}
 await ctx.route('**/api'+url,async r=>{if(hold&&r.request().method()==='GET'){hold=false;seen();await gate}await r.continue()})
 await page.goto(svc.ticket());await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 await page.getByRole('button',{name:'查看草稿',exact:true}).waitFor()
 const f=page.frameLocator('iframe.lmd-editor'),pane=f.locator('.vditor-wysiwyg > .vditor-reset:visible'),paras=pane.locator(':scope > p'),grip=f.locator('.lmd-block-grip'),launch=f.locator('.lmd-block-launch')
 await paras.first().hover();await grip.waitFor();const box=await grip.boundingBox()
 const x=box.x+box.width/2,y=box.y+box.height/2
 await page.mouse.move(x,y,{steps:5});assert.equal(await grip.isVisible(),true)
 armObservation()
 try{
  await waitForObservation('No periodic snapshot observed')
  await grip.waitFor({state:'hidden'});assert.equal(await launch.isDisabled(),true)
  assert.equal((await paras.first().textContent()).trim(),'Alpha')
  console.log('PASS pending disk check pauses history actions and preserves source')
 }finally{release()}

 await f.locator('.lmd-block-launch:enabled').waitFor()
 assert.equal(await launch.isEnabled(),true)
 await grip.waitFor({state:'visible',timeout:1200}) // no pointer motion after authority returns
 const current=await grip.boundingBox()
 assert.ok(Math.abs(current.x-box.x)<=1&&Math.abs(current.y-box.y)<=1)
 assert.equal(await grip.evaluate(el=>{const r=el.getBoundingClientRect();return el===document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)}),true)
 const dest=await paras.nth(2).boundingBox();await page.mouse.down();await page.mouse.move(dest.x+35,dest.y+dest.height*.85,{steps:20});await page.mouse.move(dest.x+36,dest.y+dest.height*.85,{steps:3});await page.mouse.up()
 await page.waitForTimeout(500);assert.equal((await paras.last().textContent()).trim(),'Alpha')
 await page.keyboard.press('Control+z');await page.waitForTimeout(300);assert.equal((await paras.first().textContent()).trim(),'Alpha')
 assert.equal(await fs.readFile(path.join(root,'fixture.md'),'utf8'),initial);assert.deepEqual(errors,[])
 console.log('PASS prior draft, stationary grip resumes, exact real drag+undo')
 // Suspend an actual in-flight drag on this same host. The DOM gesture may
 // continue after the authority returns, but it must not commit an old move.
 // Exercise the real periodic check, not a fabricated DOM or history event.
 await paras.first().hover();await grip.waitFor();const nextGrip=await grip.boundingBox()
 const gx=nextGrip.x+nextGrip.width/2,gy=nextGrip.y+nextGrip.height/2
 await page.mouse.move(gx,gy);await page.mouse.down();await page.mouse.move(gx+14,gy+2,{steps:5});await page.mouse.move(dest.x+40,dest.y+dest.height*.8,{steps:12})
 const ghost=f.locator('.lmd-block-drag-ghost'),marker=f.locator('.lmd-block-drop')
 await marker.waitFor();await ghost.waitFor();armObservation()
 try{
  await waitForObservation('No in-drag observation')
  await ghost.waitFor({state:'hidden'});await marker.waitFor({state:'hidden'});assert.equal(await launch.isDisabled(),true)
 }finally{release()}
 await f.locator('.lmd-block-launch:enabled').waitFor()
 await page.mouse.move(dest.x+42,dest.y+dest.height*.85);await page.mouse.up()
 assert.deepEqual((await paras.allTextContents()).map(s=>s.trim()),['Alpha','Bravo','Charlie'])
 assert.equal(await fs.readFile(path.join(root,'fixture.md'),'utf8'),initial)
 console.log('PASS in-flight drag aborted on real authority pause, no ghost/marker or stale move on release')
 // A new deliberate gesture must work without a document reload.
 await paras.first().hover();await grip.waitFor();const fresh=await grip.boundingBox()
 await page.mouse.move(fresh.x+fresh.width/2,fresh.y+fresh.height/2);await page.mouse.down()
 await page.mouse.move(dest.x+32,dest.y+dest.height*.85,{steps:18});await page.mouse.move(dest.x+34,dest.y+dest.height*.85,{steps:3});await page.mouse.up()
 await paras.last().filter({hasText:'Alpha'}).waitFor()
 await page.keyboard.press('Control+z');await paras.first().filter({hasText:'Alpha'}).waitFor()
 assert.deepEqual((await paras.allTextContents()).map(s=>s.trim()),['Alpha','Bravo','Charlie']);assert.deepEqual(errors,[])
 console.log('PASS fresh drag after interrupted drag, same frame, single undo, exact original order')
}finally{await browser?.close();await svc?.close();const proof=await fs.realpath(tmp);assert.equal(path.dirname(proof).toLowerCase(),path.resolve(os.tmpdir()).toLowerCase());assert.ok(path.basename(proof).startsWith('LocalMD-draft-grip-'));await fs.rm(proof,{recursive:true,force:true,maxRetries:4})}
