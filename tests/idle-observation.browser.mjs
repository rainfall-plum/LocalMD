// Real Chrome, isolated profile, synthetic 144 KiB note. Run from a built LocalMD source checkout.
import assert from 'node:assert/strict'
import { mkdtemp,mkdir,readFile,rm,writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'
const tmp=await mkdtemp(path.join(os.tmpdir(),'LocalMD-idle-browser-')), root=path.join(tmp,'notes')
let server,browser
try {
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:root,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'img')})
  Object.assign(cfg.save,{mode:'manual',draftDelayMs:200,draftMaxWaitMs:500})
  Object.assign(cfg.ui,{mode:'sv'})
  Object.assign(cfg.scan,{openCheckSeconds:1,settleMs:120})
  cfg.server.port=await new Promise((res,rej)=>{const n=net.createServer();n.once('error',rej);n.listen(0,'127.0.0.1',()=>{const port=n.address().port;n.close(()=>res(port))})})
  const text=('Synthetic ordinary text and characters.\n\n').repeat(3700), file=path.join(root,'sample.md')
  await mkdir(root); await writeFile(file,text)
  server=await createServer(cfg);await server.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const ctx=await browser.newContext(),page=await ctx.newPage(),errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const isDoc=r=>r.request().method()==='GET'&&/\/api\/docs\/[^/?]+$/.test(r.url())
  const waitDoc=(p,status)=>p.waitForResponse(r=>isDoc(r)&&r.status()===status,{timeout:22000})
  const area=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
  await page.goto(server.ticket());await area(page).waitFor();await area(page).evaluate(el=>el.focus())
  const drafted=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/drafts/')&&r.ok())
  await area(page).press('End');await area(page).press('x');await drafted
  const typed=await area(page).inputValue();assert.equal(typed.length,text.length+1)
  // The first check after draft mutation must transfer the full revised snapshot.
  const changed=waitDoc(page,200);await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await changed
  // Use the real periodic check rather than invoking Workspace internals manually.
  const first=await waitDoc(page,304), second=await waitDoc(page,304)
  for(const r of [first,second]) assert.match(r.request().headers()['if-none-match'],/^"[a-f0-9]{64}"$/)
  const before=await area(page).inputValue();assert.equal(before,typed)
  const saved=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok())
  await area(page).press('Control+s');await saved;assert.equal(await readFile(file,'utf8'),typed)
  const changedFile=typed+'EXTERNAL-REVISION\n'
  await writeFile(file,changedFile)
  const until=Date.now()+20000
  while(Date.now()<until&&await area(page).inputValue()!==changedFile) await new Promise(r=>setTimeout(r,100))
  assert.equal(await area(page).inputValue(),changedFile)
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({fixtureBytes:Buffer.byteLength(text),unchangedPollStatuses:[first.status(),second.status()],bodyBytes:[0,0],draftPreserved:true,saved:true,externalUpdated:true}))
} finally {
  try {await browser?.close()} finally {
    try {await server?.close()} finally {
      if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('LocalMD-idle-browser-'))await rm(tmp,{recursive:true,force:true,maxRetries:3})
    }
  }
}
