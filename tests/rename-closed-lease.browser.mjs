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
const names=['Clean.md','KeepDraft.md','SaveClose.md','Failure.md','Foreign.md','Reload.md','Batch/One.md','Batch/Inner/Two.md','Sentinel.md']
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
  for(const c of [C1,C2]){await c.addInitScript(()=>{if(window===top)try{localStorage.setItem('localmd.ui.startup','"blank"')}catch{}});await c.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.errors.push('external request');return r.abort()})}
  A=await C1.newPage();B=await C2.newPage();record(A,'A');record(B,'B')
  await A.goto(service.ticket());await A.getByRole('combobox',{name:'搜索文件'}).waitFor();await B.goto(service.ticket());await B.getByRole('combobox',{name:'搜索文件'}).waitFor();ids=Object.fromEntries((await cat(A)).map(x=>[x.path,x.docId]))
  await open(A,'Clean.md');let mark=report.http.length;await close(A);let d=await rename(A,'Clean.md','CleanClosed.md');await finishRename(A,d,'Clean.md','CleanClosed.md',mark);await verify(A,'Clean.md','CleanClosed.md')
  assert.equal(docWrites('Clean.md',mark).length,0);pass('clean last tab close then rename',{release:leaseEvents('Clean.md','release',mark).map(x=>x.status),exactDisk:true})
  await open(A,'KeepDraft.md');const draft=await typeDraft(A,'KeepDraft.md');mark=report.http.length
  await close(A,'保留草稿并关闭');d=await rename(A,'KeepDraft.md','KeepDraftRenamed.md');await finishRename(A,d,'KeepDraft.md','KeepDraftRenamed.md',mark);await verify(A,'KeepDraft.md','KeepDraftRenamed.md',draft)
  assert.equal(docWrites('KeepDraft.md',mark).length,0);pass('dirty draft preserved, close immediately rename',{oneExactDraft:true,noContentPut:true})
  await open(A,'SaveClose.md');const saved=await typeDraft(A,'SaveClose.md');mark=report.http.length
  await close(A,'保存并关闭');d=await rename(A,'SaveClose.md','SaveClosed.md');await finishRename(A,d,'SaveClose.md','SaveClosed.md',mark);await verify(A,'SaveClose.md','SaveClosed.md',undefined,saved)
  assert.equal(docWrites('SaveClose.md',mark).filter(x=>x.status===200).length,1);assert.ok((await history(A,ids['SaveClose.md'])).length>0);pass('save-original and close dialog option then rename',{oneDurablePut:true,historyRetained:true})
  await open(A,'Batch/One.md');const b1=await typeDraft(A,'Batch/One.md');await open(A,'Batch/Inner/Two.md')
  mark=report.http.length;const batch=holdReleases(A,'Batch/One.md');await batch.arm();batch.control.hold=gate()
  await btn(A,'标签管理').click();await menu(A).getByRole('menuitem',{name:'关闭全部标签',exact:true}).click();await dialog(A).getByRole('button',{name:'保留草稿并关闭',exact:true}).click();await dialog(A).waitFor({state:'hidden'})
  await until(()=>batch.control.count===1,'one group release held');d=await rename(A,'Batch','BatchRenamed',true);await sleep(250);assert.equal(mutations('Batch',mark).length,0)
  batch.control.hold.release();await d.waitFor({state:'hidden'});await batch.clear();assert.equal(mutations('Batch',mark)[0].status,200)
  await verify(A,'Batch/One.md','BatchRenamed/One.md',b1);await verify(A,'Batch/Inner/Two.md','BatchRenamed/Inner/Two.md')
  pass('close multiple then folder rename waits exact child release',{noEarlyMutation:true,bothSourcesCorrect:true})
  // Reproduce the suspected new edge: the user closed with a durable draft;
  // twice the actual POST release failed before reaching the server. Only
  // this exact old token may be retried when transport returns.
  await open(A,'Failure.md');const failedDraft=await typeDraft(A,'Failure.md'),fault=holdReleases(A,'Failure.md');await fault.arm();fault.control.drop=true;mark=report.http.length;await close(A,'保留草稿并关闭')
  await until(()=>fault.control.count>=2&&leaseEvents('Failure.md','release',mark).every(x=>x.transportFailed),'two real request transport failures')
  await A.getByText(/编辑权释放尚未确认/).first().waitFor()
  assert.deepEqual(await fs.readFile(file('Failure.md')),enc(text['Failure.md']))
  // Once the connection recovers before TTL the immediate rename must not
  // falsely blame another live editor for the old closure.
  fault.control.drop=false;const recoveredAt=Date.now();d=await rename(A,'Failure.md','FailureRenamed.md')
  if(baseline){
    await d.locator('.file-error').waitFor();const message=await d.locator('.file-error').textContent()
    await finishRename(A,d,'Failure.md','FailureRenamed.md',mark,409)
    assert.match(message,/关闭相关编辑标签/);await verify(A,'Failure.md','Failure.md',failedDraft)
    pass('BASELINE defect reproduced: twice dropped release, network recovered, stale BUSY',{message,afterNetworkMs:Date.now()-recoveredAt,releaseRetries:leaseEvents('Failure.md','release',mark).length})
    await A.keyboard.press('Escape')
  }else{
    await finishRename(A,d,'Failure.md','FailureRenamed.md',mark)
    assert.ok(leaseEvents('Failure.md','release',mark).some(x=>x.status===200),'old token actually released')
    assert.equal(leaseEvents('Failure.md','takeover',mark).length,0);await verify(A,'Failure.md','FailureRenamed.md',failedDraft)
    pass('recovery and retry old release before rename, no takeover',{networkFailures:2,release200:true,elapsedMs:Date.now()-recoveredAt})
  }
  await fault.clear();assert.equal(docWrites('Failure.md',mark).length,0)
  await open(A,'Foreign.md');const foreignDraft=await typeDraft(A,'Foreign.md'),other=holdReleases(A,'Foreign.md');await other.arm();other.control.drop=true;mark=report.http.length;await close(A,'保留草稿并关闭')
  await until(()=>other.control.count>=2,'closed own token transport failed')
  await open(B,'Foreign.md',false);await canTakeover(B).waitFor();await canTakeover(B).click();await dialog(B).getByRole('button',{name:'确认接管',exact:true}).click();await until(()=>editable(B),'real B owner')
  other.control.drop=false;d=await rename(A,'Foreign.md','ForeignNotAllowed.md');await finishRename(A,d,'Foreign.md','ForeignNotAllowed.md',mark,409)
  assert.ok(await editable(B));assert.equal(leaseEvents('Foreign.md','takeover',mark,'A').length,0);await verify(A,'Foreign.md','Foreign.md',foreignDraft)
  if(!baseline)assert.ok(leaseEvents('Foreign.md','release',mark).some(x=>x.status===423),'obsolete exact token fails harmlessly')
  await A.keyboard.press('Escape');await close(B);await other.clear()
  mark=report.http.length;d=await rename(A,'Foreign.md','ForeignRenamed.md');await finishRename(A,d,'Foreign.md','ForeignRenamed.md',mark);await verify(A,'Foreign.md','ForeignRenamed.md',foreignDraft)
  pass('true foreign owner not displaced by own obsolete release',{foreignBusy409:true,oldDraftPreserved:true,actualOwnerReleaseThen200:true})
  // Full reload loses in-memory page state. If every release is unavailable,
  // another page cannot prove ownership and must honor the real TTL.
  await open(A,'Reload.md');const reloadDraft=await typeDraft(A,'Reload.md'),lost=holdReleases(A,'Reload.md');await lost.arm();lost.control.drop=true;mark=report.http.length
  await close(A,'保留草稿并关闭');await until(()=>lost.control.count>=2,'all closing release requests dropped')
  // A pagehide keepalive can escape Playwright's page route after navigation.
  // Make the actual browser context offline during reload, not just its routes.
  const beforeReload=Date.now();await C1.setOffline(true)
  await A.reload({waitUntil:'commit',timeout:2000}).catch(()=>{})
  await C1.setOffline(false);await A.goto(service.origin);await A.getByRole('combobox',{name:'搜索文件'}).waitFor();lost.control.drop=false
  d=await rename(A,'Reload.md','ReloadRenamed.md')
  await until(()=>mutations('Reload.md',mark).some(x=>x.status!==undefined),'actual reload rename response')
  const outcome=mutations('Reload.md',mark)[0].status
  if(outcome===409){
    await finishRename(A,d,'Reload.md','ReloadRenamed.md',mark,409);await A.keyboard.press('Escape')
    await sleep(12200);mark=report.http.length;d=await rename(A,'Reload.md','ReloadRenamed.md');await finishRename(A,d,'Reload.md','ReloadRenamed.md',mark)
  }else {
    assert.equal(baseline,false,'old browser must not pretend closure succeeded')
    assert.equal(outcome,200);await d.waitFor({state:'hidden'});
    // The actual server has either accepted the precisely retained pagehide
    // release, or the real TTL has elapsed; it never allowed a true live lease.
  }
  await verify(A,'Reload.md','ReloadRenamed.md',reloadDraft);await lost.clear()
  assert.equal(leaseEvents('Reload.md','takeover').length,0);pass('actual offline reload preserves draft and does not bypass lease',{firstServerStatus:outcome,elapsedMs:Date.now()-beforeReload,ordinaryRenameSucceeded:true})
  assert.deepEqual(await fs.readFile(file('Sentinel.md')),enc(text['Sentinel.md']));assert.deepEqual(report.errors,[]);report.status=baseline?'baseline-reproduced':'pass'
}catch(e){report.status='fail';report.failure=String(e.stack||e);if(A)await snap('failure-A',A).catch(()=>{});if(B)await snap('failure-B',B).catch(()=>{});throw e}
finally{
  for(const g of gates)g()
  if(browser){report.cleanup.pagesBefore=(C1?.pages().length||0)+(C2?.pages().length||0);await C1?.close();await C2?.close();report.cleanup.pagesAfter=(C1?.pages().length||0)+(C2?.pages().length||0);await browser.close()}
  if(service)await service.close();if(port)report.cleanup.portReleased=await bind(port)===port
  assert.equal(path.dirname(tmp),await fs.realpath(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('LocalMD-close-rename-ui-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:250});report.cleanup.fixtureRemoved=true
  report.http=report.http.map(({request,body,...r})=>({...r,action:body?.action,source:body?.source}))
  if(out)await fs.writeFile(path.join(out,baseline?'baseline.json':'candidate.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify({status:report.status,groups:report.groups,requests:report.http.length,cleanup:report.cleanup,errors:report.errors,failure:report.failure}))
}
