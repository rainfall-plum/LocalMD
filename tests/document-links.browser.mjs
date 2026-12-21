// Run after npm run build: node tests/document-links.browser.mjs
// Optional LOCALMD_LINKS_STAGED_ROOT: build root with dist/web (server files may be supplied there).
// All Markdown, state, leases and configuration are private disposable fixtures.
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'
import {pathToFileURL} from 'node:url'
import {chromium} from 'playwright'

const repo=process.cwd(), staged=path.resolve(process.env.LOCALMD_LINKS_STAGED_ROOT || repo)
const serverBase=await fs.access(path.join(staged,'dist/server/server.js')).then(()=>staged,()=>repo)
const {createServer}=await import(pathToFileURL(path.join(serverBase,'dist/server/server.js')))
const {loadConfig}=await import(pathToFileURL(path.join(serverBase,'dist/server/config.js')))
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-docLinks-'))
const bodies={older:'一号馆原文：核对七项。',other:'二号馆原文：核对九项。',newest:'默认打开的最新文档。',removed:'临时文档。'}
const same='春季 #1 & 目录.md', latest='工作台.md', removed='临时文件.md'
let browser, service, passed=0
const ok=label=>{passed++;console.log('PASS '+label)}
const loc=page=>new URL(page.url())
const title=(page,name)=>page.waitForFunction(t=>document.title===t,name)
const visible=async(page,body)=>{await page.frameLocator('iframe.lmd-editor').getByText(body,{exact:true}).first().waitFor()}
const stableURL=(page,id)=>page.waitForFunction(id=>new URL(location.href).searchParams.get('doc')===id,id)
try {
  const roots=await Promise.all(['A','B'].map(async id=>{const dir=path.join(temp,id);await fs.mkdir(path.join(dir,'子目录'),{recursive:true});return {id,path:dir,access:'edit'}}))
  const m=path.join(roots[0].path,'子目录',same), n=path.join(roots[1].path,'子目录',same), l=path.join(roots[0].path,latest), d=path.join(roots[0].path,removed)
  for(const [f,body,ts] of [[m,bodies.older,100],[n,bodies.other,101],[l,bodies.newest,103],[d,bodies.removed,102]]) {await fs.writeFile(f,'# 渲染样例\n\n'+body+'\n');await fs.utimes(f,1700000000+ts,1700000000+ts)}
  const cfg=loadConfig(path.join(repo,'localmd.example.yaml'));cfg.roots=roots;cfg.ui.documentLinks=true;cfg.storage.stateDir=path.join(temp,'state');cfg.storage.imageDir=path.join(temp,'images');cfg.plantuml.enabled=false
  const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));cfg.server.port=probe.address().port;await new Promise(r=>probe.close(r))
  process.chdir(staged);service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{headless:true,executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  console.log('Chromium '+browser.version())
  const ctx=await browser.newContext(), page=await ctx.newPage(), errors=[]
  function observe(p){p.setDefaultTimeout(9000);p.on('pageerror',e=>errors.push(e.message));return p} observe(page)
  await page.goto(service.ticket());await visible(page,bodies.newest)
  const docs=await page.evaluate(async()=> (await (await fetch('/api/catalog')).json()).docs)
  const target=docs.find(e=>e.rootId==='A'&&e.path==='子目录/'+same).docId, second=docs.find(e=>e.rootId==='B'&&e.path==='子目录/'+same).docId
  const latestId=docs.find(e=>e.path===latest).docId, deleted=docs.find(e=>e.path===removed).docId
  await stableURL(page,latestId);assert.match(latestId,/^[0-9a-f]{32}$/);assert.equal(loc(page).hash,'');ok('default opens latest; launch secret removed and only opaque ID retained')
  const child=observe(await ctx.newPage());const ticket=new URL(service.ticket());ticket.searchParams.set('doc',target);ticket.searchParams.set('display','compact')
  await child.goto(ticket.href);await visible(child,bodies.older);await stableURL(child,target);assert.equal(loc(child).hash,'');assert.equal(loc(child).searchParams.get('display'),'compact');ok('explicit target wins over latest, survives launch exchange; unrelated query preserved')
  const copied=child.url();assert.match(loc(child).searchParams.get('doc'),/^[0-9a-f]{32}$/);assert.ok(!copied.includes(encodeURIComponent(same)));assert.equal(loc(child).searchParams.size,2)
  const copy=observe(await ctx.newPage());await copy.goto(copied);await visible(copy,bodies.older);await copy.reload();await visible(copy,bodies.older);await stableURL(copy,target);ok('copy to another tab and refresh show the exact nested duplicate-name document')
  const historyLen=await child.evaluate(()=>history.length)
  await child.locator('.file-row').filter({hasText:latest}).first().click();await visible(child,bodies.newest);await stableURL(child,latestId)
  await child.getByRole('button',{name:same,exact:true}).last().click();await visible(child,bodies.older);await stableURL(child,target)
  await child.getByRole('button',{name:'关闭 '+same,exact:true}).click();await visible(child,bodies.newest);await stableURL(child,latestId)
  assert.equal(await child.evaluate(()=>history.length),historyLen);assert.equal(loc(child).searchParams.get('display'),'compact')
  await child.keyboard.press('Alt+w');await stableURL(child,null);await title(child,'LocalMD');ok('switch, close active tab and close last tab keep URL accurate without adding history entries')
  const isolated=await browser.newContext(),other=observe(await isolated.newPage());let unauthedReads=0
  other.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/docs/')) unauthedReads++})
  await other.goto(copied);await other.getByRole('alert').filter({hasText:'授权此浏览器'}).waitFor()
  const logo=other.locator('.empty img')
  await logo.waitFor()
  assert.equal(await logo.getAttribute('src'),await other.locator('link[rel=icon]').getAttribute('href'))
  const logoResponse=await other.request.get(new URL((await logo.getAttribute('src')),other.url()).href)
  assert.ok(logoResponse.ok())
  assert.match(await logoResponse.text(),/#171717/)
  await other.getByRole('button',{name:'重新连接'}).click()
  await other.getByRole('alert').filter({hasText:'start.bat'}).waitFor()
  assert.equal(unauthedReads,0);assert.equal(loc(other).searchParams.get('doc'),target)
  const launch=await other.context().newPage();await launch.goto(service.ticket());await visible(launch,bodies.newest);await other.getByRole('button',{name:'重新连接'}).click();await visible(other,bodies.older)
  assert.equal(loc(other).searchParams.get('doc'),target);assert.equal(loc(other).hash,'');ok('independent browser profile denied before launch; retry with its own authorized session opens target')
  await launch.close();await child.close();await fs.unlink(d)
  for(let attempt=0;;attempt++){const list=await page.evaluate(async()=>(await(await fetch('/api/catalog',{cache:'no-store'})).json()).docs);if(!list.some(item=>item.docId===deleted))break;assert.ok(attempt<80,'catalog watcher did not remove deleted fixture');await new Promise(r=>setTimeout(r,100))}
  const missing=observe(await ctx.newPage());let missingReads=0;missing.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/docs/'))missingReads++})
  const missingAlert=async()=>{try{await missing.getByText(/此链接对应的文档已移除/).waitFor()}catch(e){console.error('Missing-link diagnostic:',await missing.title(),await missing.locator('body').innerText(),errors,missingReads);throw e}};
  const url=new URL(copied);url.searchParams.set('doc',deleted);await missing.goto(url.href);await missingAlert();assert.equal(missingReads,0);assert.equal(await missing.locator('iframe.lmd-editor').count(),0)
  url.searchParams.set('doc','not-a-doc-id');await missing.goto(url.href);await missingAlert();assert.equal(loc(missing).searchParams.get('doc'),null)
  url.searchParams.set('doc',target);url.searchParams.append('doc',second);await missing.goto(url.href);await missingAlert();assert.equal(loc(missing).searchParams.get('doc'),null);assert.equal(missingReads,0);ok('deleted, malformed and duplicate targets show clear absence; no fallback or arbitrary file read')
  await page.getByRole('button',{name:'设置',exact:true}).click()
  const dlg=page.getByRole('dialog');await dlg.getByRole('heading',{name:'设置',exact:true}).waitFor()
  const clean=dlg.getByRole('radio',{name:'工作区首页',exact:true}), linked=dlg.getByRole('radio',{name:'文档链接',exact:true})
  await clean.click();await stableURL(page,null);await stableURL(copy,null);assert.equal(await dlg.locator('select').count(),0)
  const plain=observe(await ctx.newPage());await plain.goto(copied);await visible(plain,bodies.older);await stableURL(plain,null);await plain.reload();await visible(plain,bodies.newest);await stableURL(plain,null)
  const untouched=observe(await other.context().newPage());await untouched.goto(copied);await visible(untouched,bodies.older);await stableURL(untouched,target)
  ok('workspace address removes ID immediately, syncs open tabs, persists on reload, still opens incoming explicit links once, does not affect other profiles')
  await dlg.getByRole('button',{name:'使用配置默认值',exact:true}).click();await stableURL(page,latestId);await stableURL(copy,target);assert.ok(await linked.isChecked());ok('restoring YAML default restores each tab’s own active ID')
  await service.close()
  service=undefined
  service=await createServer(cfg)
  await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  await copy.reload()
  await copy.getByRole('alert').filter({hasText:'start.bat'}).waitFor()
  assert.equal(loc(copy).searchParams.get('doc'),target)
  const afterRestart=observe(await ctx.newPage())
  await afterRestart.goto(service.ticket())
  await visible(afterRestart,bodies.newest)
  await copy.getByRole('button',{name:'重新连接'}).click()
  await visible(copy,bodies.older)
  await stableURL(copy,target)
  ok('restart expires owner session; ordinary launcher reauthorizes and old document link reconnects')
  assert.deepEqual(errors,[]);console.log(passed+' scenario groups passed.')
}finally{await browser?.close();await service?.close();process.chdir(repo);if(path.dirname(temp)===os.tmpdir() && path.basename(temp).startsWith('LocalMD-docLinks-')) await fs.rm(temp,{recursive:true,force:true,maxRetries:4})}
