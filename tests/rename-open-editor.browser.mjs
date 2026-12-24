// Actual owner UI on isolated Chrome+NTFS. Baseline mode records the
// reproducible double-transport-failure bug; candidate mode demands exact retry.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {pathToFileURL} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
if(process.platform!=='win32'){console.log('SKIP: requires Windows NTFS');process.exit(0)}
const repo=path.resolve(process.env.LOCALMD_RENAME_CLOSE_REPO||process.cwd())
const baseline=process.env.LOCALMD_RENAME_CLOSE_EXPECT==='baseline'
process.chdir(repo)
const url=p=>pathToFileURL(path.join(repo,p)).href
const {chromium}=await import(url('node_modules/playwright/index.mjs'))
const {loadConfig}=await import(url('dist/server/config.js'))
const {createServer}=await import(url('dist/server/server.js'))
const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-close-rename-ui-')),notes=path.join(tmp,'notes')
const out=process.env.LOCALMD_RENAME_CLOSE_UI
if(out)await fs.mkdir(out,{recursive:true})
const names=['ActiveClean.md','ActiveDirty.md','Immediate.md','DraftFail.md','Saving.md','ActiveForeign.md','LostAck.md','Inactive.md','CloseAck.md','PendingFailure.md','Sentinel.md']
const text=Object.fromEntries(names.map(n=>[n,'# '+n.split('/').at(-1).slice(0,-3)+'\n\nORIGINAL '+n+'\n']))
const enc=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n'))
const report={baseline,repo,groups:[],http:[],errors:[],cleanup:{}}
let service,browser,A,B,C1,C2,port,ids;const gates=[]
const gate=()=>{let release;const promise=new Promise(r=>release=r);gates.push(release);return {promise,release}}
const bind=async(p=0)=>{const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(p,'127.0.0.1',r));const q=s.address().port;await new Promise((r,j)=>s.close(e=>e?j(e):r()));return q}
const until=async(fn,label,timeout=10000)=>{const end=Date.now()+timeout;do{if(await fn())return;await sleep(60)}while(Date.now()<end);throw Error('Timed out '+label)}
const box=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
const editable=async p=>(await box(p).count())===1&&await box(p).isEditable()
const crumb=p=>p.locator('.breadcrumb')
const dialog=p=>p.getByRole('dialog')
const menu=p=>p.locator('.workspace-context')
const btn=(p,n)=>p.getByRole('button',{name:n,exact:true})
const canTakeover=p=>p.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true})
const file=n=>path.join(notes,n)
const rowPath=n=>'/api/docs/'+ids[n]
const leaseEvents=(n,action,mark=0,label='A')=>report.http.slice(mark).filter(x=>x.label===label&&x.path===rowPath(n)+'/lease'&&x.body?.action===action)
const mutations=(source,mark=0,label='A')=>report.http.slice(mark).filter(x=>x.label===label&&x.path==='/api/library/files'&&x.method==='POST'&&x.body?.source===source)
const docWrites=(n,mark=0)=>report.http.slice(mark).filter(x=>x.path===rowPath(n)+'/content'&&x.method==='PUT')
const pass=(name,data)=>{report.groups.push({name,...data});console.log('PASS',name,JSON.stringify(data))}
async function snapshot(p,id){
  const r=await p.request.get(service.origin+'/api/docs/'+id);assert.equal(r.status(),200);return r.json()
}
const cat=async p=>{const r=await p.request.get(service.origin+'/api/catalog');assert.equal(r.status(),200);return (await r.json()).docs}
const byPath=async(p,n)=>(await cat(p)).find(x=>x.path===n)
const history=async(p,id)=>{const r=await p.request.get(service.origin+'/api/docs/'+id+'/history');assert.equal(r.status(),200);return r.json()}
async function verify(p,source,n,draftText,original=text[source]){
  const found=await byPath(p,n);assert.equal(found.docId,ids[source]);const d=await snapshot(p,found.docId)
  assert.equal(d.text,original);assert.deepEqual(await fs.readFile(file(n)),enc(original))
  if(draftText!==undefined){assert.ok(d.drafts.some(x=>x.text===draftText),'exact retained draft for '+n)}
  else assert.equal(d.drafts.length,0,'clean source has no draft')
  return d
}
async function snap(n,p=A){if(out)await p.screenshot({path:path.join(out,n+'.png'),animations:'disabled'})}
function record(p,label){
  p.setDefaultTimeout(8000);p.on('pageerror',e=>report.errors.push(e.message))
  p.on('request',req=>{const u=new URL(req.url());if(!u.pathname.startsWith('/api/'))return;let body;try{body=req.postDataJSON()}catch{};report.http.push({label,path:u.pathname,method:req.method(),body,request:req})})
  p.on('response',res=>{const x=report.http.find(e=>e.request===res.request());if(x)x.status=res.status()})
  p.on('requestfailed',req=>{const x=report.http.find(e=>e.request===req);if(x)x.transportFailed=true})
}
async function current(p,n){await p.waitForFunction(n=>document.querySelector('.breadcrumb')?.getAttribute('title')==='qa/'+n,n)}
async function open(p,n,own=true){
  await p.bringToFront()
  if((await crumb(p).getAttribute('title').catch(()=>null))!=='qa/'+n){
    const search=p.getByRole('combobox',{name:'搜索文件'});await p.keyboard.press('Control+k');await search.fill('qa/'+n)
    const option=p.getByRole('option').filter({hasText:n.split('/').at(-1)}).first();await option.waitFor();await option.click()
  }
  await current(p,n);if(own)await until(()=>editable(p),'editable '+n)
}
async function close(p,choice){
  const old=await crumb(p).getAttribute('title');await p.bringToFront();await crumb(p).locator('.path-copy-button').focus();await p.keyboard.press('Alt+w')
  if(choice){await dialog(p).getByRole('button',{name:choice,exact:true}).click();await dialog(p).waitFor({state:'hidden'})}
  await p.waitForFunction(old=>document.querySelector('.breadcrumb')?.getAttribute('title')!==old,old,{timeout:10000})
}
async function typeDraft(p,n){
  const t=text[n]+'UNSAVED '+n+'\n',mark=report.http.length
  await box(p).fill(t);await until(()=>report.http.slice(mark).some(x=>x.path.startsWith(rowPath(n)+'/drafts/')&&x.method==='PUT'&&x.status===200),'draft saved')
  await p.getByText(/草稿已保存/).first().waitFor();assert.deepEqual(await fs.readFile(file(n)),enc(text[n]));return t
}
async function treeTarget(p,n,isFolder=false){
  const tree=p.locator('aside > .tree-body'),parts=n.split('/');const folders=['qa',...parts.slice(0,-1).map((_,i)=>'qa/'+parts.slice(0,i+1).join('/'))]
  for(const f of folders){const row=tree.locator('[data-menu-folder="'+f+'"]');if(await row.getAttribute('aria-expanded')==='false')await row.click()}
  const el=tree.locator(isFolder?'[data-menu-folder="qa/'+n+'"]':'button[data-menu-doc="'+ids[n]+'"]');await el.waitFor();return el
}
async function rename(p,n,target,folder=false){
  const row=await treeTarget(p,n,folder);await row.press('Shift+F10');await menu(p).getByRole('menuitem',{name:'重命名',exact:true}).press('Enter')
  const panel=dialog(p);await panel.waitFor();await panel.getByRole('textbox').fill(target);await panel.getByRole('textbox').press('Enter');return panel
}
async function finishRename(p,panel,n,target,mark,expected=200){
  if(expected===200)await panel.waitFor({state:'hidden'})
  else await panel.locator('.file-error').waitFor()
  const calls=mutations(n,mark);assert.equal(calls.length,1);assert.equal(calls[0].status,expected)
  if(expected===200)await until(async()=>!!(await byPath(p,target)),target)
  return calls[0]
}
function holdReleases(p,n){
  const control={drop:false,hold:null,count:0},key='**'+rowPath(n)+'/lease'
  const handler=async route=>{
    if(route.request().postDataJSON()?.action==='release'){
      control.count++
      if(control.drop)return route.abort('connectionreset')
      if(control.hold)await control.hold.promise
    }
    return route.continue().catch(()=>{})
  }
  return {control,async arm(){await p.route(key,handler)},async clear(){await p.unroute(key,handler)}}
}
try {
  await fs.mkdir(path.join(notes,'Batch','Inner'),{recursive:true});for(const n of names)await fs.writeFile(file(n),enc(text[n]))
  const cfg=loadConfig(path.join(repo,'localmd.example.yaml'));cfg.roots=[{id:'qa',path:notes,access:'edit'}];cfg.server.port=port=await bind();assert.notEqual(port,17680)
  cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.ui.mode='sv';cfg.save.mode='manual';cfg.save.draftDelayMs=180;cfg.lease={heartbeatSeconds:2,ttlSeconds:12};cfg.scan.settleMs=120
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});await fs.writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
  service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'});report.port=port
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome',args:['--disable-background-networking','--disable-gpu']});report.chrome=browser.version()
  C1=await browser.newContext({viewport:{width:1440,height:900}});C2=await browser.newContext({viewport:{width:1280,height:800}})
  for(const c of [C1,C2]){await c.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"')});await c.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.errors.push('external request');return r.abort()})}
  A=await C1.newPage();B=await C2.newPage();record(A,'A');record(B,'B')
  await A.goto(service.ticket());await A.getByRole('combobox',{name:'搜索文件'}).waitFor();await B.goto(service.ticket());await B.getByRole('combobox',{name:'搜索文件'}).waitFor();ids=Object.fromEntries((await cat(A)).map(x=>[x.path,x.docId]))
  // Clean active rename keeps the exact editor and updates both browser views,
  // favorites and recent rows without granting the other window edit rights.
  await open(A,'ActiveClean.md');const cleanId=ids['ActiveClean.md']
  const favoriteRow=await treeTarget(A,'ActiveClean.md');await favoriteRow.press('Shift+F10');await menu(A).getByRole('menuitem',{name:'添加收藏',exact:true}).click()
  await A.locator('.sidebar-favorites button[data-menu-doc="'+cleanId+'"]').waitFor()
  await open(B,'ActiveClean.md',false);await canTakeover(B).waitFor();await A.bringToFront()
  await A.locator('iframe.lmd-editor').evaluate(e=>{window.__qaRenameIframe=e});await box(A).evaluate(e=>window.__qaRenameBox=e)
  let mark=report.http.length,d=await rename(A,'ActiveClean.md','ActiveCleanRenamed.md')
  await finishRename(A,d,'ActiveClean.md','ActiveCleanRenamed.md',mark)
  await current(A,'ActiveCleanRenamed.md');await current(B,'ActiveCleanRenamed.md')
  assert.equal(await A.title(),'ActiveCleanRenamed');assert.equal(await B.title(),'ActiveCleanRenamed');assert.equal(await editable(A),true);assert.equal(await canTakeover(B).isVisible(),true)
  assert.equal(await A.locator('iframe.lmd-editor').evaluate(e=>e===window.__qaRenameIframe),true);assert.equal(await box(A).evaluate(e=>e===window.__qaRenameBox),true)
  assert.ok((await A.locator('.sidebar-favorites button[data-menu-doc="'+cleanId+'"]').textContent()).includes('ActiveCleanRenamed.md'))
  assert.equal(leaseEvents('ActiveClean.md','acquire',mark).length,0);assert.equal(leaseEvents('ActiveClean.md','release',mark).length,0);assert.equal(leaseEvents('ActiveClean.md','takeover',mark).length,0)
  await verify(A,'ActiveClean.md','ActiveCleanRenamed.md')
  await fs.writeFile(file('ActiveClean.md'),enc('# Other physical file\n'))
  await until(async()=>{const f=await byPath(A,'ActiveClean.md');return !!f&&f.docId!==cleanId},'new old-path occupant')
  const newId=(await byPath(A,'ActiveClean.md')).docId;assert.equal((await snapshot(A,newId)).drafts.length,0);assert.equal((await history(A,newId)).length,0)
  const post=text['ActiveClean.md']+'AFTER RENAME\n';await A.bringToFront();await box(A).fill(post);await box(A).press('Control+s')
  await until(async()=>Buffer.compare(await fs.readFile(file('ActiveCleanRenamed.md')),enc(post))===0,'save new path')
  await A.getByText(/已写入原文件/).first().waitFor();assert.deepEqual(await fs.readFile(file('ActiveClean.md')),enc('# Other physical file\n'))
  await A.locator('.recent-items [data-menu-doc="'+cleanId+'"]').filter({hasText:'ActiveCleanRenamed.md'}).waitFor();await snap('01-active-clean-rename')
  await close(B);await close(A)
  pass('open clean rename same editor/lease, both windows, favorite/recent and save new path',{sameIframe:true,sameTextarea:true,bothTitles:true,noNewLease:true,newOldPathIdentity:true})
  await open(A,'ActiveDirty.md');const dirty=await typeDraft(A,'ActiveDirty.md');mark=report.http.length
  const beforeDoc=await snapshot(A,ids['ActiveDirty.md']);assert.ok(beforeDoc.drafts.some(x=>x.text===dirty))
  await A.locator('iframe.lmd-editor').evaluate(e=>window.__qaRenameIframe=e)
  d=await rename(A,'ActiveDirty.md','ActiveDirtyRenamed.md');await finishRename(A,d,'ActiveDirty.md','ActiveDirtyRenamed.md',mark);await current(A,'ActiveDirtyRenamed.md')
  assert.equal(await box(A).inputValue(),dirty);assert.equal(await A.locator('iframe.lmd-editor').evaluate(e=>e===window.__qaRenameIframe),true);await verify(A,'ActiveDirty.md','ActiveDirtyRenamed.md',dirty)
  assert.equal(docWrites('ActiveDirty.md',mark).length,0);assert.equal(leaseEvents('ActiveDirty.md','release',mark).length,0)
  await box(A).press('Control+s');await until(async()=>Buffer.compare(await fs.readFile(file('ActiveDirtyRenamed.md')),enc(dirty))===0,'exact save after rename');await A.getByText(/已写入原文件/).first().waitFor();await close(A)
  pass('open already durable dirty draft rename without implicit save, later Ctrl+S',{sameDraft:true,originalUntouchedUntilSave:true,sameIframe:true})
  // Immediate input: the first real draft response is deliberately delayed
  // after the DB acknowledges it. The rename cannot send until that receipt.
  await open(A,'Immediate.md');const entered=gate(),held=gate()
  let once=false
  const draftRoute='**'+rowPath('Immediate.md')+'/drafts/*'
  const delayDraft=async r=>{if(!once&&r.request().method()==='PUT'){once=true;const actual=await r.fetch();assert.equal(actual.status(),200);entered.release();await held.promise;await r.fulfill({response:actual}).catch(()=>{})}else await r.continue()}
  await A.route(draftRoute,delayDraft);mark=report.http.length;const instant=text['Immediate.md']+'LATEST IMMEDIATE KEYSTROKES\n'
  await box(A).click();await A.keyboard.press('Control+End');await A.keyboard.insertText('LATEST IMMEDIATE KEYSTROKES\n')
  d=await rename(A,'Immediate.md','ImmediateRenamed.md')
  await Promise.race([entered.promise,sleep(6000).then(()=>{throw Error('actual draft not reached')})]);await sleep(250)
  assert.equal(mutations('Immediate.md',mark).length,0,'cannot rename before reliable draft acknowledgement')
  assert.deepEqual(await fs.readFile(file('Immediate.md')),enc(text['Immediate.md']))
  held.release();await finishRename(A,d,'Immediate.md','ImmediateRenamed.md',mark);await A.unroute(draftRoute,delayDraft)
  await current(A,'ImmediateRenamed.md');assert.equal(await box(A).inputValue(),instant);await verify(A,'Immediate.md','ImmediateRenamed.md',instant)
  assert.equal(docWrites('Immediate.md',mark).length,0);await close(A,'保留草稿并关闭');pass('immediate keyboard input and delayed actual draft acknowledgment',{noEarlyRename:true,latestExactDraft:true})
  // Failed private draft: user stays on current edit buffer, not forced save.
  await open(A,'DraftFail.md');const failedText=text['DraftFail.md']+'UNSAVED AFTER DRAFT FAILURE\n'
  const failureRoute='**'+rowPath('DraftFail.md')+'/drafts/*'
  const failDraft=r=>r.request().method()==='PUT'?r.fulfill({status:503,json:{message:'fixture temporary failure',code:'TEMP'}}):r.continue()
  await A.route(failureRoute,failDraft);mark=report.http.length;await box(A).fill(failedText);d=await rename(A,'DraftFail.md','DraftFailRenamed.md')
  await d.locator('.file-error').waitFor();assert.match(await d.locator('.file-error').textContent(),/草稿尚未可靠保存/)
  assert.equal(mutations('DraftFail.md',mark).length,0);assert.equal(await box(A).inputValue(),failedText);assert.deepEqual(await fs.readFile(file('DraftFail.md')),enc(text['DraftFail.md']));await snap('02-draft-failure-keeps-editor')
  await A.unroute(failureRoute,failDraft);await d.getByRole('textbox').press('Enter');await finishRename(A,d,'DraftFail.md','DraftFailRenamed.md',mark);await verify(A,'DraftFail.md','DraftFailRenamed.md',failedText);await close(A,'保留草稿并关闭')
  pass('real UI draft write failure refuses rename, retries exact latest branch',{noMutationDuringFailure:true,retry200:true,noContentPut:true})
  // Actual save reaches backend but its receipt is delayed. An active rename
  // must reject while the frontend knows a save is still pending.
  await open(A,'Saving.md');const saveText=await typeDraft(A,'Saving.md')
  const saveGate=gate(),saveEntered=gate(),saveRoute='**'+rowPath('Saving.md')+'/content'
  let saveCaught=false
  const delaySave=async r=>{if(!saveCaught&&r.request().method()==='PUT'){saveCaught=true;const response=await r.fetch();assert.equal(response.status(),200);saveEntered.release();await saveGate.promise;await r.fulfill({response}).catch(()=>{})}else await r.continue()}
  await A.route(saveRoute,delaySave);await box(A).press('Control+s');await Promise.race([saveEntered.promise,sleep(6000).then(()=>{throw Error('server save not reached')})])
  mark=report.http.length;d=await rename(A,'Saving.md','SavingRenamed.md')
  await d.locator('.file-error').waitFor();assert.match(await d.locator('.file-error').textContent(),/正在输入、保存|当前文档/)
  assert.equal(mutations('Saving.md',mark).length,0);saveGate.release();await A.getByText(/已写入原文件/).first().waitFor()
  await d.getByRole('textbox').press('Enter');await finishRename(A,d,'Saving.md','SavingRenamed.md',mark);await A.unroute(saveRoute,delaySave);await verify(A,'Saving.md','SavingRenamed.md',undefined,saveText);await close(A)
  pass('delayed actual original-save receipt blocks rename until confirmation',{noConcurrentMutation:true,exactDisk:true})
  // Another current owner remains authoritative even if A's read-only tab
  // points to the same physical file.
  await open(B,'ActiveForeign.md');await open(A,'ActiveForeign.md',false);await canTakeover(A).waitFor()
  mark=report.http.length;d=await rename(A,'ActiveForeign.md','ForeignBlocked.md');await finishRename(A,d,'ActiveForeign.md','ForeignBlocked.md',mark,409)
  assert.equal(await editable(B),true);assert.equal(leaseEvents('ActiveForeign.md','takeover',mark,'A').length,0);await verify(A,'ActiveForeign.md','ActiveForeign.md');await A.keyboard.press('Escape');await close(A);await close(B)
  pass('actual other browser owns, active readonly rename blocked',{trueBusy409:true,noTakeover:true})
  // The rename itself succeeds but its response is lost. Read the catalog
  // once and treat exact docId/path as authoritative; no second POST.
  await open(A,'LostAck.md');const lost=await typeDraft(A,'LostAck.md')
  const actionRoute='**/api/library/files'
  let actualReceipt=false
  const lostAck=async r=>{
    if(r.request().postDataJSON()?.source==='LostAck.md'&&!actualReceipt){const response=await r.fetch();assert.equal(response.status(),200);assert.equal((await response.json()).file.docId,ids['LostAck.md']);actualReceipt=true;await r.abort('connectionreset')}
    else await r.continue()
  }
  await A.route(actionRoute,lostAck);mark=report.http.length;d=await rename(A,'LostAck.md','LostAckRenamed.md');await d.waitFor({state:'hidden'});await A.unroute(actionRoute,lostAck)
  assert.equal(actualReceipt,true);assert.equal(mutations('LostAck.md',mark).length,1);await current(A,'LostAckRenamed.md');await verify(A,'LostAck.md','LostAckRenamed.md',lost);assert.equal(await editable(A),true);await close(A,'保留草稿并关闭')
  pass('actual committed rename response dropped, exact id GET recovery no replay',{onePost:true,sameDraft:true,liveEditor:true})
  // An open but inactive internal tab can be renamed without changing active view.
  await open(A,'Inactive.md');const inactiveDraft=await typeDraft(A,'Inactive.md');await open(A,'Sentinel.md')
  mark=report.http.length;d=await rename(A,'Inactive.md','InactiveRenamed.md');await finishRename(A,d,'Inactive.md','InactiveRenamed.md',mark);await current(A,'Sentinel.md');assert.equal(await A.title(),'Sentinel')
  await verify(A,'Inactive.md','InactiveRenamed.md',inactiveDraft)
  await open(A,'InactiveRenamed.md',false);assert.equal(await box(A).inputValue(),inactiveDraft);await close(A,'保留草稿并关闭');await open(A,'Sentinel.md');await close(A)
  pass('inactive tab rename keeps active view and buffered draft',{focusDocumentUnchanged:true,exactDraftInReopenedTab:true})
  // Loss of the release *response* differs from transport before delivery.
  await open(A,'CloseAck.md');const closeAckDraft=await typeDraft(A,'CloseAck.md'),releaseKey='**'+rowPath('CloseAck.md')+'/lease';let ack=false
  const ackLoss=async r=>{if(r.request().postDataJSON()?.action==='release'&&!ack){const response=await r.fetch();assert.equal(response.status(),200);ack=true;await r.abort('connectionreset')}else await r.continue()}
  await A.route(releaseKey,ackLoss);mark=report.http.length;await close(A,'保留草稿并关闭')
  d=await rename(A,'CloseAck.md','CloseAckRenamed.md');await finishRename(A,d,'CloseAck.md','CloseAckRenamed.md',mark);await A.unroute(releaseKey,ackLoss)
  assert.equal(ack,true);assert.ok(leaseEvents('CloseAck.md','release',mark).some(x=>x.status===423));await verify(A,'CloseAck.md','CloseAckRenamed.md',closeAckDraft)
  pass('release committed but response lost: exact retry idempotent',{ackLost:true,retry423:true,rename200:true})
  // Sustained loss while user attempts rename: no wrong busy result, no
  // mutation. Reconnect and retry exactly the old closed token.
  await open(A,'PendingFailure.md');const pendingText=await typeDraft(A,'PendingFailure.md');const fault=holdReleases(A,'PendingFailure.md');await fault.arm();fault.control.drop=true;mark=report.http.length
  await close(A,'保留草稿并关闭');await until(()=>fault.control.count>=2,'initial release failed twice');await A.getByText(/编辑权释放尚未确认/).first().waitFor()
  d=await rename(A,'PendingFailure.md','PendingFailureRenamed.md');await d.locator('.file-error').waitFor();assert.match(await d.locator('.file-error').textContent(),/编辑权释放尚未确认/)
  assert.equal(mutations('PendingFailure.md',mark).length,0);await verify(A,'PendingFailure.md','PendingFailure.md',pendingText);fault.control.drop=false
  await d.getByRole('textbox').press('Enter');await finishRename(A,d,'PendingFailure.md','PendingFailureRenamed.md',mark);await fault.clear();await verify(A,'PendingFailure.md','PendingFailureRenamed.md',pendingText)
  pass('sustained release failure stays explicit and safe, later user retry succeeds',{noPrematureRename:true,exactDraftPreserved:true})
  assert.deepEqual(await fs.readFile(file('Sentinel.md')),enc(text['Sentinel.md']));assert.deepEqual(report.errors,[]);report.status=baseline?'baseline-reproduced':'pass'
}catch(e){report.status='fail';report.failure=String(e.stack||e);if(A)await snap('failure-A',A).catch(()=>{});if(B)await snap('failure-B',B).catch(()=>{});throw e}
finally{
  for(const g of gates)g()
  if(browser){report.cleanup.pagesBefore=(C1?.pages().length||0)+(C2?.pages().length||0);await C1?.close();await C2?.close();report.cleanup.pagesAfter=(C1?.pages().length||0)+(C2?.pages().length||0);await browser.close()}
  if(service)await service.close();if(port)report.cleanup.portReleased=await bind(port)===port
  assert.equal(path.dirname(tmp),await fs.realpath(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('LocalMD-close-rename-ui-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:250});report.cleanup.fixtureRemoved=true
  report.http=report.http.map(({request,body,...r})=>({...r,action:body?.action,source:body?.source}))
  if(out)await fs.writeFile(path.join(out,'active-candidate.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify({status:report.status,groups:report.groups,requests:report.http.length,cleanup:report.cleanup,errors:report.errors,failure:report.failure}))
}
