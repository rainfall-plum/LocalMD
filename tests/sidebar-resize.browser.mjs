// The sidebar separator can disappear before Chromium delivers pointerup.
// Real mouse/keyboard at the breakpoint; the two controlled capture/focus cases are labeled.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdir,mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

async function freePort(n=0){
  const listener=net.createServer();try{listener.listen(n,'127.0.0.1');await once(listener,'listening');return listener.address().port}
  finally{if(listener.listening)await new Promise(resolve=>listener.close(resolve))}
}
const tmp=await mkdtemp(path.join(os.tmpdir(),'LocalMD-resize-')),notes=path.join(tmp,'notes'),file=path.join(notes,'resize.md')
let srv,browser,ctx,port
try{
  await mkdir(notes);const initial=Buffer.from('\ufeff# Resize\r\n\r\nFixture.\r\n')
  await writeFile(file,initial);const mtime=(await stat(file,{bigint:true})).mtimeNs
  const cfg=loadConfig('localmd.example.yaml');port=cfg.server.port=await freePort();cfg.roots=[{id:'fixture',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
  cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.ui.mode='sv';cfg.save.mode='manual';cfg.save.draftDelayMs=120
  srv=await createServer(cfg);await srv.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
  const wide={width:1024,height:768}
  ctx=await browser.newContext({viewport:wide});await ctx.route(u=>/^https?:$/.test(u.protocol)&&u.origin!==srv.origin,r=>r.abort())
  const page=await ctx.newPage(),errors=[];let puts=0
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'))puts++})
  page.setDefaultTimeout(9000);await page.goto(srv.ticket())
  const splitter=page.getByRole('separator',{name:'调整侧栏宽度'}),area=page.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
  await area.waitFor()
  const resizing=on=>page.waitForFunction(v=>document.querySelector('.workspace-shell').classList.contains('resizing')===v&&
    (getComputedStyle(document.querySelector('iframe.lmd-editor')).pointerEvents==='none')===v,on)
  const width=()=>splitter.getAttribute('aria-valuenow').then(Number)
  const savedWidth=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('localmd.ui.sidebarWidth')))
  async function begin(delta){
    const r=await splitter.boundingBox();assert.ok(r);const x=r.x+r.width/2,y=r.y+60
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+delta,y,{steps:3});await resizing(true)
    return {x:x+delta,y}
  }
  await splitter.press('Home');assert.equal(await width(),204)
  await begin(60);await page.mouse.up();await resizing(false);assert.equal(await width(),264);assert.equal(await savedWidth(),264)
  // Normal release before reflow must not drop the width or block the iframe.
  await page.setViewportSize({width:799,height:768});await splitter.waitFor({state:'detached'})
  await page.setViewportSize(wide);await splitter.waitFor();assert.equal(await width(),264)
  // Keep the physical button depressed through unmount, release in narrow mode and return.
  await begin(40);await page.setViewportSize({width:799,height:768});await splitter.waitFor({state:'detached'})
  await page.mouse.up();await page.setViewportSize(wide);await splitter.waitFor();await resizing(false)
  assert.equal(await width(),304);assert.equal(await savedWidth(),304)
  await area.click();await page.keyboard.press('Control+End');await page.keyboard.type('click-works')
  assert.ok((await area.inputValue()).includes('click-works'),'a real click must put the caret in the editor')
  // Also remove the separator via the same event dispatched by the focus-mode command.
  await begin(-20);await page.evaluate(()=>window.dispatchEvent(new Event('localmd:focus')))
  await splitter.waitFor({state:'detached'});await page.mouse.up();await resizing(false)
  await page.getByRole('button',{name:'退出专注',exact:true}).click();await splitter.waitFor();assert.equal(await width(),284)
  // Exercise real capture-loss delivery, without inventing a pointercancel via dispatchEvent.
  await splitter.evaluate(el=>el.addEventListener('pointerdown',e=>{el.dataset.testPointer=String(e.pointerId)},{once:true}))
  const pos=await begin(25),id=Number(await splitter.getAttribute('data-test-pointer'));assert.ok(id>0)
  await splitter.evaluate((el,id)=>{if(!el.hasPointerCapture(id))throw Error('no pointer capture');el.releasePointerCapture(id)},id)
  await page.mouse.move(pos.x+2,pos.y);await resizing(false);await page.mouse.up()
  assert.equal(await savedWidth(),309)
  // Immediately begin a new gesture; a foreign pointer cancellation may not finish this gesture.
  await begin(-15);await splitter.dispatchEvent('pointercancel',{pointerId:id+1000});await resizing(true);await page.mouse.up();await resizing(false)
  assert.equal(await width(),294);assert.equal(await savedWidth(),294)
  await splitter.press('ArrowRight');assert.equal(await width(),302);assert.equal(await savedWidth(),302)
  assert.deepEqual(await readFile(file),initial);assert.equal((await stat(file,{bigint:true})).mtimeNs,mtime)
  assert.equal(puts,0);assert.deepEqual(errors,[])
  console.log('PASS normal/early release, held 799px breakpoint and caret input, focus-mode detach, capture loss, immediate second drag, keyboard width, original bytes unchanged')
} finally{
  try{await ctx?.close()}finally{try{await browser?.close()}finally{try{await srv?.close()}finally{
    try{if(port)assert.equal(await freePort(port),port)}finally{await rm(tmp,{recursive:true,force:true,maxRetries:3})}
  }}}
}
