// Real Chrome + NTFS; no user files, mocked grants or successful mutation responses.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-identity-close-ui-')),notes=path.join(tmp,'notes')
const names=['CloseClean.md','DraftOriginal.md','CollisionOriginal.md','Shared.md','Reopen.md','Anchor.md']
const texts=Object.fromEntries(names.map(n=>[n,'# '+n.slice(0,-3)+'\n\nSOURCE BODY '+n+'\n']))
const bytes=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n'))
const original=n=>fs.readFile(path.join(notes,n))
const report={groups:[],http:[],errors:[],cleanup:{}}
let service,browser,port,A,B,C1,C2;const gates=[]
const gate=()=>{let release;const promise=new Promise(r=>release=r);gates.push(release);return {promise,release}}
const bind=async(p=0)=>{const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(p,'127.0.0.1',r));const assigned=s.address().port;await new Promise((r,j)=>s.close(e=>e?j(e):r()));return assigned}
const until=async(fn,label,limit=10000)=>{const end=Date.now()+limit;do{if(await fn())return;await sleep(60)}while(Date.now()<end);throw Error(label)}
const box=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
const editable=async p=>(await box(p).count())===1&&await box(p).isEditable()
const toolbarTakeover=p=>p.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true})
const dialog=p=>p.getByRole('dialog')
const btn=(p,name)=>p.getByRole('button',{name,exact:true})
const crumb=p=>p.locator('.breadcrumb')
const menu=p=>p.locator('.workspace-context')
const mutations=(id,from=0)=>report.http.slice(from).filter(x=>x.path==='/api/library/files'&&x.method==='POST'&&x.body?.expectedDocId===id)
const leaseCalls=(id,action,from=0)=>report.http.slice(from).filter(x=>x.path==='/api/docs/'+id+'/lease'&&x.body?.action===action)
const catalog=async p=>{const r=await p.request.get(service.origin+'/api/catalog');assert.equal(r.status(),200);return (await r.json()).docs}
const byPath=async(p,n)=>(await catalog(p)).find(x=>x.path===n)
const snap=async(name,p=A)=>{if(process.env.LOCALMD_IDENTITY_UI_SHOTS)await p.screenshot({path:path.join(process.env.LOCALMD_IDENTITY_UI_SHOTS,name+'.png'),animations:'disabled'})}
const pass=(name,details)=>{report.groups.push({name,...details});console.log('PASS',name,JSON.stringify(details))}
const recordPage=(p,label)=>{
  p.setDefaultTimeout(6500)
  p.on('pageerror',e=>report.errors.push(e.message))
  p.on('request',req=>{const u=new URL(req.url());if(!u.pathname.startsWith('/api/'))return;let body;try{body=req.postDataJSON()}catch{};report.http.push({label,path:u.pathname,method:req.method(),body,request:req})})
  p.on('response',res=>{const item=report.http.find(x=>x.request===res.request());if(item)item.status=res.status()})
}
async function curr(p,n){await p.waitForFunction(n=>document.querySelector('.breadcrumb')?.getAttribute('title')==='qa/'+n,n,{timeout:10000})}
async function open(p,n,own=true){
  const selected=(await crumb(p).getAttribute('title').catch(()=>null))==='qa/'+n
  if(!selected){
    const search=p.getByRole('combobox',{name:'搜索文件'})
    await p.keyboard.press('Control+k');await search.fill(n)
    const option=p.getByRole('option').filter({hasText:n}).first();await option.waitFor();await option.click()
  }
  await curr(p,n)
  if(own)await until(()=>editable(p),'not editable '+n)
}
async function treeRow(p,id){
  const tree=p.locator('aside > .tree-body'),rt=tree.locator('[data-menu-folder="qa"]')
  if(await rt.getAttribute('aria-expanded')==='false')await rt.click()
  const row=tree.locator('button[data-menu-doc="'+id+'"]');await row.waitFor();return row
}
async function renameForm(p,id,target){const row=await treeRow(p,id);await row.press('Shift+F10');await menu(p).getByRole('menuitem',{name:'重命名',exact:true}).press('Enter');const d=dialog(p);await d.waitFor();const input=d.getByRole('textbox');await input.fill(target);await input.press('Enter');return d}
async function closeActive(p,dirty=false){
  const was=await crumb(p).getAttribute('title');await p.bringToFront();await crumb(p).locator('.path-copy-button').focus();await p.keyboard.press('Alt+w');if(dirty){await dialog(p).getByRole('button',{name:'保留草稿并关闭',exact:true}).click();await dialog(p).waitFor({state:'hidden'})}
  await p.waitForFunction(was=>document.querySelector('.breadcrumb')?.getAttribute('title')!==was,was,{timeout:8000})
}
async function closeWithGate(p,id,dirty=false){
  const held=gate(),entered=gate();let once=false
  const route=async r=>{if(!once&&r.request().postDataJSON()?.action==='release'){once=true;entered.release();await held.promise}await r.continue().catch(()=>{})}
  const key='**/api/docs/'+id+'/lease';await p.route(key,route);await closeActive(p,dirty)
  await Promise.race([entered.promise,sleep(4700).then(()=>{throw Error('release was not sent')})])
  return {release:held.release,clear:()=>p.unroute(key,route)}
}
async function maintenance(p){await btn(p,'设置').click();await dialog(p).getByRole('tab',{name:'存储与维护',exact:true}).click();await dialog(p).getByText('Markdown 文档',{exact:true}).waitFor()}
async function savedDraft(p,id,t){
  const mark=report.http.length
  await box(p).fill(t)
  await until(()=>report.http.slice(mark).some(x=>x.path.startsWith('/api/docs/'+id+'/drafts/')&&x.method==='PUT'&&x.status===200),'draft saved')
  assert.ok(await box(p).isEditable())
}
async function restoreFirst(p,t){const d=p.getByRole('dialog',{name:'恢复草稿'});await d.waitFor();await d.getByRole('group',{name:'草稿列表'}).getByRole('button').first().click();const restore=d.getByRole('button',{name:'恢复到编辑区',exact:true});await until(()=>restore.isEnabled(),'draft restore enabled');await restore.click();await d.waitFor({state:'hidden'});await until(async()=>await box(p).inputValue()===t,'restored textarea does not match')}
try{
  await fs.mkdir(notes);for(const n of names)await fs.writeFile(path.join(notes,n),bytes(texts[n]))
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];cfg.server.port=port=await bind();assert.notEqual(port,17680)
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lan.enabled=false;cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='sv';cfg.scan.settleMs=100;cfg.save.mode='manual';cfg.save.draftDelayMs=180;cfg.lease={heartbeatSeconds:2,ttlSeconds:10}
  await fs.writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
  service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome',args:['--disable-gpu','--disable-background-networking']});report.chrome=browser.version();report.port=port
  C1=await browser.newContext({viewport:{width:1440,height:900},permissions:['clipboard-read','clipboard-write']});C2=await browser.newContext({viewport:{width:1280,height:800}})
  for(const ctx of [C1,C2]){await ctx.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"')});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.errors.push('unexpected external '+new URL(r.request().url()).origin);return r.abort()})}
  A=await C1.newPage();B=await C2.newPage();recordPage(A,'A');recordPage(B,'B')
  await A.goto(service.ticket());await A.getByRole('combobox',{name:'搜索文件'}).waitFor();await B.goto(service.ticket());await B.getByRole('combobox',{name:'搜索文件'}).waitFor()
  const ids=Object.fromEntries((await catalog(A)).map(f=>[f.path,f.docId]))
  await open(A,'CloseClean.md');let mark=report.http.length
  let hold=await closeWithGate(A,ids['CloseClean.md'])
  const d=await renameForm(A,ids['CloseClean.md'],'CloseRenamed.md')
  await sleep(280);assert.equal(mutations(ids['CloseClean.md'],mark).length,0,'cannot dispatch before own exact lease release')
  assert.deepEqual(await original('CloseClean.md'),bytes(texts['CloseClean.md']))
  hold.release();await d.waitFor({state:'hidden'});await hold.clear()
  assert.equal(mutations(ids['CloseClean.md'],mark).length,1);assert.equal(mutations(ids['CloseClean.md'],mark)[0].status,200)
  assert.deepEqual(await original('CloseRenamed.md'),bytes(texts['CloseClean.md']))
  await until(async()=>(await byPath(A,'CloseRenamed.md'))?.docId===ids['CloseClean.md'],'rename ID retained')
  pass('close then immediate rename, held actual release',{noEarlyMutation:true,exactRelease:leaseCalls(ids['CloseClean.md'],'release',mark)[0]?.status,mutation:200})
  await open(A,'Reopen.md');mark=report.http.length;hold=await closeWithGate(A,ids['Reopen.md'])
  await btn(A,'重新打开已关闭标签').click();await curr(A,'Reopen.md')
  await sleep(280);assert.equal(leaseCalls(ids['Reopen.md'],'acquire',mark).length,0,'reopen must await old lease')
  hold.release();await until(()=>editable(A),'reopen editable');await hold.clear()
  assert.equal(leaseCalls(ids['Reopen.md'],'acquire',mark).filter(x=>x.status===200).length,1)
  assert.equal(leaseCalls(ids['Reopen.md'],'takeover',mark).length,0);assert.equal(await toolbarTakeover(A).isVisible(),false)
  pass('immediate reopen, same real Chrome page',{noPrematureAcquire:true,noFalseTakeover:true})
  await closeActive(A);await open(A,'Shared.md');await open(B,'Shared.md',false);await toolbarTakeover(B).waitFor()
  const dirty=texts['Shared.md']+'UNSAVED FROM A\n';await savedDraft(A,ids['Shared.md'],dirty)
  await toolbarTakeover(B).click();await dialog(B).getByRole('button',{name:'确认接管',exact:true}).click();await until(()=>editable(B),'B takeover editable')
  await toolbarTakeover(A).waitFor();assert.equal(await editable(A),false);assert.deepEqual(await original('Shared.md'),bytes(texts['Shared.md']))
  await btn(B,'查看草稿').click();await restoreFirst(B,dirty);await box(B).press('Control+s')
  await until(async()=>Buffer.compare(await original('Shared.md'),bytes(dirty))===0,'B wrote exact recovered draft bytes')
  await B.getByText(/已写入原文件/).first().waitFor();await closeActive(B);await A.bringToFront();await until(()=>editable(A),'A ordinary reacquire after B release',15000)
  assert.equal(leaseCalls(ids['Shared.md'],'takeover').length,1)
  // A still has its own edited buffer; close preserving it, then verify real
  // foreign occupancy on another clean document, independent of this branch.
  assert.equal(await box(A).inputValue(),dirty);await closeActive(A)
  await open(B,'Reopen.md');mark=report.http.length;const busy=await renameForm(A,ids['Reopen.md'],'MustNotRename.md');await busy.locator('.file-error').waitFor()
  assert.match(await busy.locator('.file-error').textContent(),/关闭相关编辑标签|占用/)
  assert.equal(mutations(ids['Reopen.md'],mark).length,1);assert.equal(mutations(ids['Reopen.md'],mark)[0].status,409)
  assert.equal(leaseCalls(ids['Reopen.md'],'takeover',mark).length,0);assert.ok(await editable(B))
  assert.deepEqual(await original('Reopen.md'),bytes(texts['Reopen.md']));await A.keyboard.press('Escape');await closeActive(B)
  pass('cross-window draft recovery and true foreign lease',{takeovers:1,recoveredExactBytes:true,foreignRename409:true})
  const draft=texts['DraftOriginal.md']+'MY DRAFT AFTER EXTERNAL RENAME\n'
  await open(A,'DraftOriginal.md');await savedDraft(A,ids['DraftOriginal.md'],draft);await closeActive(A,true);await maintenance(A)
  const old=A.getByRole('dialog').locator('details').filter({hasText:'含草稿的文档'});await old.locator('summary').click();await old.getByRole('button',{name:/DraftOriginal.md/}).waitFor()
  await fs.rename(path.join(notes,'DraftOriginal.md'),path.join(notes,'DraftMoved.md'))
  const renamed=old.getByRole('button',{name:/DraftMoved.md/});await renamed.waitFor({timeout:12000});assert.equal(await old.getByRole('button',{name:/DraftOriginal.md/}).count(),0)
  await snap('01-existing-maintenance-name-updates');await fs.writeFile(path.join(notes,'DraftOriginal.md'),'# NEW PHYSICAL FILE\n')
  await until(async()=>{const f=await byPath(A,'DraftOriginal.md');return f&&f.docId!==ids['DraftOriginal.md']},'old path new ID')
  assert.equal((await byPath(A,'DraftMoved.md')).docId,ids['DraftOriginal.md'])
  await renamed.click();await restoreFirst(A,draft);await box(A).press('Control+s');await until(async()=>Buffer.compare(await original('DraftMoved.md'),bytes(draft))===0,'exact draft persisted on renamed file')
  assert.equal((await original('DraftOriginal.md')).toString(),'# NEW PHYSICAL FILE\n');await A.getByText(/已写入原文件/).first().waitFor();await closeActive(A)
  pass('live maintenance title update, original path reused, recover draft',{idPreserved:true,newId:true,exactDiskBytes:true})
  const orphan=texts['CollisionOriginal.md']+'ORPHAN DRAFT CONTENT\n'
  await open(A,'CollisionOriginal.md');await savedDraft(A,ids['CollisionOriginal.md'],orphan);await closeActive(A,true);await maintenance(A)
  const located=dialog(A).locator('details').filter({hasText:'含草稿的文档'});if(!await located.evaluate(el=>el.open))await located.locator('summary').click();await located.getByRole('button',{name:/CollisionOriginal.md/}).waitFor()
  // Move and replace before watcher reconciliation; neither new path may
  // acquire the old private draft when native ownership is ambiguous.
  await fs.rename(path.join(notes,'CollisionOriginal.md'),path.join(notes,'CollisionMoved.md'))
  await fs.writeFile(path.join(notes,'CollisionOriginal.md'),'# UNRELATED COLLISION\n')
  const detached=dialog(A).locator('details').filter({hasText:'原文档尚未定位'});await detached.waitFor({timeout:12000});await detached.locator('summary').click()
  const orphanRow=detached.locator('.lh-orphan').filter({hasText:'CollisionOriginal.md'})
  await orphanRow.getByRole('button',{name:'查看保留草稿',exact:true}).click();const readCopy=A.waitForResponse(r=>r.ok()&&new URL(r.url()).pathname.startsWith('/api/library/unlocated-drafts/'+ids['CollisionOriginal.md']+'/'));await orphanRow.getByRole('button',{name:/复制草稿/}).click();assert.equal((await (await readCopy).json()).text,orphan)
  await orphanRow.getByRole('status').waitFor()
  const manual=orphanRow.getByRole('textbox',{name:'保留草稿原文'});const actual=await manual.isVisible()?await manual.inputValue():await A.evaluate(()=>navigator.clipboard.readText())
  // Windows clipboard normalizes native text to CRLF; the actual API body above is exact LF.
  assert.equal(actual.replaceAll('\r\n','\n'),orphan);assert.equal((await original('CollisionOriginal.md')).toString(),'# UNRELATED COLLISION\n')
  assert.deepEqual(await original('CollisionMoved.md'),bytes(texts['CollisionOriginal.md']));assert.notEqual((await byPath(A,'CollisionMoved.md')).docId,ids['CollisionOriginal.md']);assert.notEqual((await byPath(A,'CollisionOriginal.md')).docId,ids['CollisionOriginal.md'])
  await snap('02-isolated-draft-copy');pass('ambiguous simultaneous replacement, orphan copied without writes',{verbatimCopy:true,sourceBytesUnchanged:true,bothNewIds:true})
  assert.deepEqual(report.errors,[])
  report.status='pass'
}catch(e){report.status='fail';report.failure=String(e.stack||e);if(A)await snap('failure-A',A).catch(()=>{});if(B)await snap('failure-B',B).catch(()=>{});throw e}
finally{
  for(const release of gates)release()
  if(browser){report.cleanup.openedPages=(C1?.pages().length||0)+(C2?.pages().length||0);for(const c of [C1,C2])if(c)await c.close();report.cleanup.pagesRemaining=(C1?.pages().length||0)+(C2?.pages().length||0);await browser.close()}
  if(service)await service.close()
  if(port)report.cleanup.portReleased=(await bind(port))===port
  assert.ok(path.basename(tmp).startsWith('LocalMD-identity-close-ui-'));assert.equal(path.dirname(tmp),await fs.realpath(os.tmpdir()))
  await fs.rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:250});report.cleanup.fixtureRemoved=true
  report.http=report.http.map(({request,body,...x})=>({...x,action:body?.action,expectedDocId:body?.expectedDocId}))
  if(process.env.LOCALMD_IDENTITY_UI_EVIDENCE)await fs.writeFile(process.env.LOCALMD_IDENTITY_UI_EVIDENCE,JSON.stringify(report,null,2))
  console.log(JSON.stringify({status:report.status,groups:report.groups,requests:report.http.length,cleanup:report.cleanup,errors:report.errors,failure:report.failure}))
}
