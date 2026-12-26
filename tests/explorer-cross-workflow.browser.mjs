// Disposable Linux Chromium/real Fastify fixture. On Windows use the
// dedicated native Explorer suite for the actual shell presentation.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { parse } from 'yaml'
import { setTimeout as sleep } from 'node:timers/promises'

if(process.platform==='win32'){console.log('SKIP: use native Explorer suite on Windows');process.exit(0)}
const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-explorer-cross-'))
const notes=path.join(tmp,'notes'), read=path.join(tmp,'read')
const port=await new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port))})})
const report={checks:[],http:[],errors:[],cleanup:{}}
let service,browser
const check=(name,evidence)=>{report.checks.push({name,evidence});console.log('PASS '+name,JSON.stringify(evidence))}
const until=async(fn,ms=16000)=>{const end=Date.now()+ms;do{if(await fn())return;await sleep(60)}while(Date.now()<end);throw Error('did not converge')}
const enc=s=>Buffer.from(s)
try {
 await fs.mkdir(path.join(notes,'Group'),{recursive:true});await fs.mkdir(path.join(notes,'Other'));await fs.mkdir(read)
 const originals={'Group/同名 #1.md':'# Group\nUNIQUE GROUP\n','Other/同名 #1.md':'# Other\nUNIQUE OTHER\n','Keep.md':'# Keep\n','Active.md':'# Active\n','Unopened.md':'# Unopened\n','Moving.md':'# External rename\n'}
 for(const [name,body] of Object.entries(originals))await fs.writeFile(path.join(notes,name),body)
 await fs.writeFile(path.join(read,'Readonly.md'),'# readonly\n')
 const cfg=parse(await fs.readFile('localmd.example.yaml','utf8'));cfg.server.port=port;cfg.roots=[{id:'qa',path:notes,access:'edit'},{id:'read',path:read,access:'read'}];cfg.save.mode='manual';cfg.save.draftDelayMs=180;cfg.scan.settleMs=1200;cfg.ui.mode='sv';cfg.plantuml.enabled=false;cfg.lan.enabled=false;cfg.logging.enabled=false
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');await fs.writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
 const executablePath=process.env.LOCALMD_BROWSER_EXECUTABLE
 browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),args:['--disable-background-networking']})
 report.chrome=browser.version()
 const A=await browser.newContext({viewport:{width:1440,height:900}}),B=await browser.newContext({viewport:{width:1280,height:800}})
 for(const c of [A,B]){await c.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"')});await c.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.errors.push('unexpected external HTTP');return r.abort()})}
 const p=await A.newPage(),q=await B.newPage()
 for(const [label,page] of [['A',p],['B',q]]){
   page.setDefaultTimeout(10000);page.on('pageerror',e=>report.errors.push(String(e)))
   page.on('response',r=>{const req=r.request(),u=new URL(r.url());if(u.pathname.startsWith('/api/'))report.http.push({label,path:u.pathname,method:req.method(),status:r.status(),action:req.method()==='POST'?req.postDataJSON()?.action:undefined})})
   await page.goto(service.ticket());await page.getByRole('combobox',{name:'搜索文件'}).waitFor(); const all=page.getByRole('button',{name:'全部',exact:true});if(await all.isVisible())await all.click()
 }
 const round=process.env.LOCALMD_EXPLORER_CROSS_ROUND||'both'
 const catalog=async(page=p)=>{const r=await page.request.get(service.origin+'/api/catalog');assert.equal(r.status(),200);return r.json()}
 const file=async(n,page=p)=>(await catalog(page)).docs.find(x=>x.rootId==='qa'&&x.path===n)
 const folder=async(n)=> (await catalog()).folders.find(x=>x.rootId==='qa'&&x.path===n)
 const ids=Object.fromEntries((await catalog()).docs.map(x=>[x.rootId+'/'+x.path,x.docId]))
 const tree=page=>page.locator('aside.sidebar>.tree-body')
 const rootRow=(page=p,id='qa')=>tree(page).locator('[data-menu-folder="'+id+'"]')
 const foldRow=(page,n)=>tree(page).locator('[data-menu-folder="qa/'+n+'"]')
 const expand=async row=>{if(await row.getAttribute('aria-expanded')==='false')await row.click()}
 const row=async(page,n,root='qa')=>{await expand(rootRow(page,root));for(const part of n.split('/').slice(0,-1))await expand(foldRow(page,part));return tree(page).locator('[data-menu-doc="'+ids[root+'/'+n]+'"]')}
 const menu=page=>page.locator('.workspace-context')
 const item=(page,name)=>menu(page).getByRole('menuitem',{name,exact:true})
 const crumb=page=>page.locator('.breadcrumb')
 const curr=(page,n)=>page.waitForFunction(n=>document.querySelector('.breadcrumb')?.getAttribute('title')==='qa/'+n,n)
 const box=page=>page.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
 const waitEdit=async(page)=>until(async()=>await box(page).count()===1&&await box(page).isEditable())
 const open=async(page,n,editable=true)=>{await page.bringToFront();await (await row(page,n)).click();await curr(page,n);if(editable)await waitEdit(page)}
 const revealButton='在资源管理器中打开'
 const clickMenu=async(page,target,action,keyboard=false)=>{await page.bringToFront();if(keyboard)await target.press('Shift+F10');else await target.click({button:'right'});await item(page,action).click()}
 const reveal=async(page,target,expected,keyboard=false)=>{
   const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/library/files'&&r.request().method()==='POST'&&r.request().postDataJSON().action==='reveal')
   await clickMenu(page,target,revealButton,keyboard);const r=await reply, body=await r.json(), sent=r.request().postDataJSON()
   assert.equal(r.status(),expected.status);assert.equal(body.code,expected.code);assert.equal(sent.root,expected.root);assert.equal(sent.source,expected.source)
   if(expected.docId)assert.equal(sent.expectedDocId,expected.docId)
   assert.equal(body.opened,undefined,'Linux cannot report Windows presentation');await page.getByText(body.message,{exact:true}).first().waitFor()
   return sent
 }
 if(round==='A'||round==='both'){
  const system={status:400,code:'SYSTEM',root:'qa'}
  await open(p,'Keep.md')
  const opened=await reveal(p,await row(p,'Keep.md'),{...system,source:'Keep.md',docId:ids['qa/Keep.md']})
  assert.equal(opened.presentationCheck,true)
  await reveal(p,await row(p,'Unopened.md'),{...system,source:'Unopened.md',docId:ids['qa/Unopened.md']});await curr(p,'Keep.md')
  await reveal(p,rootRow(p),{...system,source:''})
  await reveal(p,foldRow(p,'Group'),{...system,source:'Group'},true)
  await reveal(p,await row(p,'Readonly.md','read'),{...system,root:'read',source:'Readonly.md',docId:ids['read/Readonly.md']})
  check('native UI requests opened/unopened files, root, child folder, read-only document with explicit platform refusal',{requests:5})
  await clickMenu(p,await row(p,'Group/同名 #1.md'),'添加收藏')
  const fav=p.locator('.sidebar-favorites [data-menu-doc="'+ids['qa/Group/同名 #1.md']+'"]');await fav.waitFor()
  await reveal(p,fav,{...system,source:'Group/同名 #1.md',docId:ids['qa/Group/同名 #1.md']})
  await open(p,'Other/同名 #1.md')
  const recent=p.locator('.recent-items [data-menu-doc="'+ids['qa/Other/同名 #1.md']+'"]');await recent.waitFor()
  await reveal(p,recent,{...system,source:'Other/同名 #1.md',docId:ids['qa/Other/同名 #1.md']},true)
  // Search result navigates before its tree/recent entry is used for reveal.
  await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件'}).fill('qa/Group/同名')
  await p.getByRole('option').filter({hasText:'同名 #1.md'}).first().click();await curr(p,'Group/同名 #1.md')
  await reveal(p,fav,{...system,source:'Group/同名 #1.md',docId:ids['qa/Group/同名 #1.md']})
  await crumb(p).getByRole('button',{name:'Group',exact:true}).click();await p.getByRole('region',{name:'目录页'}).getByRole('heading',{name:'Group',exact:true}).waitFor()
  await reveal(p,foldRow(p,'Group'),{...system,source:'Group'})
  check('duplicate names distinguished via favorite/recent/search and directory navigation',{requests:4})
  // Hold a real click while the native filesystem replaces its original
  // folder with another object at the same path. Send the original intent.
  let releaseHold,seen;const intercepted=new Promise(r=>seen=r),gate=new Promise(r=>releaseHold=r)
  const hold=async route=>{if(route.request().postDataJSON()?.action==='reveal'){seen(route.request().postDataJSON());await gate}await route.continue()}
  await p.route('**/api/library/files',hold)
  const oldFolder=await folder('Group')
  const response=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/library/files'&&r.request().method()==='POST')
  try{
   await clickMenu(p,foldRow(p,'Group'),revealButton);const sent=await intercepted
   await fs.rename(path.join(notes,'Group'),path.join(notes,'GroupOld'));await fs.mkdir(path.join(notes,'Group'));await fs.writeFile(path.join(notes,'Group','Replacement.md'),'# replacement\n')
   await until(async()=>{const x=await folder('Group');return x&&x.folderId!==oldFolder.folderId})
   assert.notEqual((await folder('Group')).folderId,oldFolder.folderId)
   releaseHold();const r=await response;const body=await r.json()
   console.log('STALE_FOLDER',JSON.stringify({oldIntent:sent.expectedFolderId===oldFolder.folderId,status:r.status(),code:body.code}))
   assert.equal(r.status(),409,'must reject stale physical folder rather than address replacement');assert.equal(body.code,'SOURCE_CHANGED');assert.equal(sent.expectedFolderId,oldFolder.folderId)
   check('stale folder selection rejected after actual external replacement',{status:r.status(),sameIdentity:false})
  } finally {releaseHold();await p.unroute('**/api/library/files',hold)}
  // File path reuse after watcher reconciled does not reach the OS.
  // Initially unopened reveal was tested above. Opening here records a durable
  // witness before exercising the external rename and preserved identity.
  await open(p,'Unopened.md');await crumb(p).locator('.path-copy-button').focus();await p.keyboard.press('Alt+w');await until(async()=>!(await crumb(p).getAttribute('title'))?.endsWith('Unopened.md'))
  const sourceId=ids['qa/Unopened.md'];await fs.rename(path.join(notes,'Unopened.md'),path.join(notes,'UnopenedNew.md'));await until(async()=>!await file('Unopened.md')&&(await file('UnopenedNew.md'))?.docId===sourceId)
  await fs.writeFile(path.join(notes,'Unopened.md'),'# unrelated object\n');await until(async()=>{const f=await file('Unopened.md');return f&&f.docId!==sourceId})
  const headers= await p.evaluate(async()=>{const r=await fetch('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket:''})});return {'x-csrf-token':(await r.json()).csrf}})
  const request=async(data,more={})=>{const r=await p.request.post(service.origin+'/api/library/files',{headers:{origin:service.origin,...headers,...more},data});return {status:r.status(),body:await r.json()}}
  const deny=await request({action:'reveal',root:'qa',source:'Unopened.md',expectedDocId:sourceId});assert.equal(deny.status,409);assert.equal(deny.body.code,'SOURCE_CHANGED')
  for(const [data,expect] of [
    [{action:'reveal',root:'qa',source:'../outside'},400],
    [{action:'reveal',root:'missing',source:'Keep.md'},404],
    [{action:'reveal',root:'qa',source:'Keep.md'},403],
  ]) {const r=await request(data,expect===403?{'x-csrf-token':'incorrect'}:{});assert.equal(r.status,expect)}
  const unauth=await browser.newContext();try{const r=await unauth.request.post(service.origin+'/api/library/files',{headers:{origin:service.origin},data:{action:'reveal',root:'qa',source:'Keep.md'}});assert.equal(r.status(),401)}finally{await unauth.close()}
  assert.equal(await fs.readFile(path.join(notes,'Unopened.md'),'utf8'),'# unrelated object\n');assert.equal(await fs.readFile(path.join(notes,'UnopenedNew.md'),'utf8'),originals['Unopened.md'])
  check('stale document, traversal, bad root, missing CSRF, unauthorised session rejected',{requests:5})
 }
 if(round==='B'||round==='both'){
  const activeId=ids['qa/Active.md'];await open(p,'Active.md');await open(q,'Active.md',false)
  await q.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true}).waitFor()
  await p.bringToFront();await clickMenu(p,await row(p,'Active.md'),'添加收藏')
  const dirty=originals['Active.md']+'DRAFT retained across rename\n'
  await box(p).fill(dirty);await p.getByText(/草稿已保存/).first().waitFor()
  const dlg=p.getByRole('dialog')
  await clickMenu(p,await row(p,'Active.md'),'重命名')
  await dlg.getByRole('textbox').fill('ActiveNew.md');await dlg.getByRole('textbox').press('Enter');await dlg.waitFor({state:'hidden'})
  await curr(p,'ActiveNew.md');await curr(q,'ActiveNew.md')
  assert.equal((await file('ActiveNew.md')).docId,activeId);assert.equal(await box(p).inputValue(),dirty);assert.equal(await box(p).isEditable(),true)
  assert.equal(await box(q).isEditable(),false);assert.equal(await fs.readFile(path.join(notes,'ActiveNew.md'),'utf8'),originals['Active.md'])
  const movedFav=p.locator('.sidebar-favorites [data-menu-doc="'+activeId+'"]');await movedFav.filter({hasText:'ActiveNew.md'}).waitFor()
  const movedRecent=p.locator('.recent-items [data-menu-doc="'+activeId+'"]');await movedRecent.filter({hasText:'ActiveNew.md'}).waitFor()
  await reveal(p,movedFav,{status:400,code:'SYSTEM',root:'qa',source:'ActiveNew.md',docId:activeId})
  await reveal(q,q.locator('.recent-items [data-menu-doc="'+activeId+'"]'),{status:400,code:'SYSTEM',root:'qa',source:'ActiveNew.md',docId:activeId})
  await q.bringToFront();const foreign=q.getByRole('dialog');await clickMenu(q,await row(q,'Active.md'),'重命名');await foreign.getByRole('textbox').fill('MustNotRename.md');await foreign.getByRole('textbox').press('Enter')
  await foreign.locator('.file-error').waitFor();await q.keyboard.press('Escape')
  assert.equal(await fs.readFile(path.join(notes,'ActiveNew.md'),'utf8'),originals['Active.md']);assert.equal(await box(p).inputValue(),dirty)
  await p.bringToFront();await box(p).press('Control+s');await until(async()=>await fs.readFile(path.join(notes,'ActiveNew.md'),'utf8')===dirty)
  assert.equal(await fs.readFile(path.join(notes,'ActiveNew.md'),'utf8'),dirty)
  await p.getByText(/已写入原文件/).first().waitFor()
  await reveal(p,movedFav,{status:400,code:'SYSTEM',root:'qa',source:'ActiveNew.md',docId:activeId})
  check('same active editor retains draft, new name appears both windows/favorite/recent, foreign rename protects lease, save targets renamed file',{sameId:true,originalUntouchedUntilSave:true})
  await open(p,'Moving.md');const movingId=ids['qa/Moving.md'],external=originals['Moving.md']+'external move draft\n'
  await box(p).fill(external);await p.getByText(/草稿已保存/).first().waitFor()
  // Preserve the draft on explicit tab close, then external rename before
  // later search/favorite/copy-path actions.
  await clickMenu(p,await row(p,'Moving.md'),'添加收藏')
  await crumb(p).locator('.path-copy-button').focus();await p.keyboard.press('Alt+w')
  const close=await dlg.isVisible();if(close){const choice=dlg.getByRole('button',{name:/保留草稿|保留并关闭/}).first();await choice.click()}
  await until(async()=>!(await crumb(p).getAttribute('title'))?.endsWith('Moving.md'))
  await fs.rename(path.join(notes,'Moving.md'),path.join(notes,'MovedExternal.md'));await until(async()=>!await file('Moving.md')&&(await file('MovedExternal.md'))?.docId===movingId)
  await fs.writeFile(path.join(notes,'Moving.md'),'# New object at old path\n');await until(async()=>{const entry=await file('Moving.md');return entry&&entry.docId!==movingId})
  const moved=p.locator('.sidebar-favorites [data-menu-doc="'+movingId+'"]').filter({hasText:'MovedExternal.md'});await moved.waitFor()
  await reveal(p,moved,{status:400,code:'SYSTEM',root:'qa',source:'MovedExternal.md',docId:movingId})
  const snapshot=async(id)=>{const r=await p.request.get(service.origin+'/api/docs/'+id);assert.equal(r.status(),200);return r.json()}
  assert.ok((await snapshot(movingId)).drafts.some(x=>x.text===external))
  const next=await file('Moving.md');assert.equal((await snapshot(next.docId)).drafts.length,0)
  assert.equal(await fs.readFile(path.join(notes,'MovedExternal.md'),'utf8'),originals['Moving.md'])
  assert.equal(await fs.readFile(path.join(notes,'Moving.md'),'utf8'),'# New object at old path\n')
  check('external rename and replacement preserve draft and favorite identity, reveal uses new location',{exactDraft:true,newObjectNoDraft:true})
 }
 assert.deepEqual(report.errors,[])
 report.status='pass'
} catch(error){report.status='fail';report.failure=String(error.stack||error);throw error} finally {
 await browser?.close();report.cleanup.browserClosed=true
 await service?.close();report.cleanup.serviceClosed=true
 assert.equal(path.dirname(tmp),await fs.realpath(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('LocalMD-explorer-cross-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});report.cleanup.fixtureRemoved=true
 console.log(JSON.stringify(report,null,1))
 if(process.env.LOCALMD_EXPLORER_CROSS_REPORT)await fs.writeFile(process.env.LOCALMD_EXPLORER_CROSS_REPORT,JSON.stringify(report,null,2))
}
