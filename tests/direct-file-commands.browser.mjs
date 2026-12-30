// Direct, real Chromium + disposable filesystem data; never touches user notes.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile,stat} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const root=await realpath(os.tmpdir()),dir=await mkdtemp(path.join(root,'lmd-direct-file-')),notes=path.join(dir,'notes')
const nested='Nested/Inner/Alpha', nestedRenamed='Nested/Inner/Beta', nestedDraftRenamed='Nested/Inner/DraftBeta'
const originals={A:'# A\n\nAlpha\n',B:'# B\n\nBeta\n',C:'# C\n\nGamma\n',Guard:'# 图集\n\n![海湾](<海湾 图.png> "原图")\n\n![路线](航线(测试(2)).png)\n\n![缺图](无此文件.png)\n\n`![示例](示例.png)`\n\n操作记录。\n',[nested]:'# Nested\n\nContent\n'}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const until=async(fn,label,ms=10000)=>{const t=Date.now();while(Date.now()-t<ms){if(await fn())return;await sleep(50)}throw Error(label)}
const requests=[],errors=[],outside=[]
let browser,context,service,port
try{
 await mkdir(path.join(notes,'Nested','Inner'),{recursive:true});for(const [name,source]of Object.entries(originals))await writeFile(path.join(notes,name+'.md'),Buffer.from('\ufeff'+source.replaceAll('\n','\r\n')))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await readFile('localmd.example.yaml','utf8'));cfg.roots=[{id:'qa',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
 if(cfg.lan)cfg.lan.sharesFile=path.join(dir,'shares.yaml')
 cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='sv'
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject).listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>resolve(n))})})
 cfg.server.port=port;service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});context=await browser.newContext({viewport:{width:1440,height:900}})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{outside.push(r.request().url());return r.abort()})
 await context.addInitScript(()=>{if(window===top){localStorage.setItem('localmd.ui.persistenceMode','"direct"');localStorage.setItem('localmd.ui.startup','"blank"')}})
 const p=await context.newPage();p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{const url=new URL(r.url());if(url.pathname.startsWith('/api/')){let body;try{body=r.postDataJSON()}catch{};requests.push({request:r,path:url.pathname,method:r.method(),body,time:Date.now()})}})
 p.on('response',r=>{const row=requests.find(x=>x.request===r.request());if(row){row.status=r.status();row.ack=Date.now()}})
 await p.goto(service.ticket());await p.getByRole('button',{name:'设置',exact:true}).waitFor()
 const cat=await p.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog');return (await r.json()).docs})
 const id=name=>cat.find(f=>f.path===name+'.md').docId,docPath=name=>'/api/docs/'+id(name)
 const area=()=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible').first()
 const f=p.frameLocator('iframe.lmd-editor'),side=p.locator('aside.sidebar'),tree=side.locator('.tree-body')
 const file=name=>tree.locator('button[data-menu-doc='+JSON.stringify(id(name))+']').first()
 const label=()=>p.locator('.breadcrumb').getAttribute('title')
 const disk=name=>readFile(path.join(notes,name+'.md'))
 const expected=source=>Buffer.from('\ufeff'+source.replaceAll('\n','\r\n'))
 const open=async name=>{await file(name).click();await until(async()=>await label()==='qa/'+name+'.md','open '+name)}
 const setMode=async name=>{await p.getByRole('button',{name,exact:true}).click();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()}
 const append=async text=>{await area().click();await area().press('Control+End');await p.keyboard.insertText(text);return await area().inputValue()}
 const menu=async(name,action)=>{await file(name).press('Shift+F10');await p.locator('.workspace-context').getByRole('menuitem',{name:action,exact:true}).press('Enter');await p.getByRole('dialog').waitFor()}
 const dlg=p.getByRole('dialog'),write=(name,mark)=>requests.slice(mark).filter(r=>r.path===docPath(name)+'/content'&&r.method==='PUT')
 const mutation=(action,mark)=>requests.slice(mark).filter(r=>r.path==='/api/library/files'&&r.method==='POST'&&r.body?.action===action)
 await side.locator('.root-row').click();await open('Guard');await until(()=>area().isEditable(),'guard initially editable SV')
 await setMode('所见即所得');await f.getByText(/此模式会调整 Markdown 格式，已保护原文/).first().waitFor()
 let mark=requests.length
 await open('A');await until(()=>area().isEditable(),'A editable')
 assert.equal(write('Guard',mark).length,0);assert.deepEqual(await disk('Guard'),expected(originals.Guard))
 console.log('PASS clean, guarded rich document leaves without changing source or enabling conversion')
 const a=await append('RENAME-DIRTY');assert.equal(a,originals.A+'RENAME-DIRTY')
 const identity=await p.locator('iframe.lmd-editor').evaluate(el=>{el.dataset.qaIdentity='old-frame';return el.dataset.qaIdentity})
 mark=requests.length
 await p.route(u=>u.pathname===docPath('A')+'/content',async route=>{
   if(route.request().method()!=='PUT')return route.continue()
   await route.fulfill({status:507,contentType:'application/json',body:JSON.stringify({error:'磁盘空间不足（测试）',code:'WRITE_FAILED'})})
 },{times:1})
 await menu('A','重命名');await dlg.getByText('仅重命名当前文档；打开时会先确认原文件已保存，再重命名。',{exact:true}).waitFor();await dlg.getByRole('textbox').fill('A-renamed');await dlg.getByRole('textbox').press('Enter')
 await dlg.locator('.file-error').waitFor()
 assert.equal(mutation('rename',mark).length,0);assert.deepEqual(await disk('A'),expected(originals.A));assert.equal(await area().inputValue(),a)
 assert.equal(await p.locator('iframe.lmd-editor').evaluate(el=>el.dataset.qaIdentity),identity)
 const ambiguous=write('A',mark)[0];assert(ambiguous?.body?.requestId)
 mark=requests.length
 await dlg.getByRole('textbox').press('Enter')
 await until(()=>requests.slice(mark).some(r=>r.path==='/api/operations/'+ambiguous.body.requestId&&r.status===404),'same ticket lookup')
 await dlg.locator('.file-error').waitFor()
 assert.equal(write('A',mark).length,0,'implicit operation retry must not replay uncertain save')
 assert.equal(mutation('rename',mark).length,0)
 assert.deepEqual(await disk('A'),expected(originals.A))
 await dlg.getByRole('button',{name:'取消',exact:true}).click();await dlg.waitFor({state:'hidden'})
 await until(()=>area().isEditable(),'failed transition hold released')
 mark=requests.length
 await area().click();await p.keyboard.press('Control+s')
 await until(()=>write('A',mark).some(r=>r.status===200),'explicit same-id save')
 const saved=write('A',mark).find(r=>r.status===200)
 assert.equal(saved.body.requestId,ambiguous.body.requestId);assert.deepEqual(await disk('A'),expected(a))
 await menu('A','重命名');await dlg.getByText('仅重命名当前文档；打开时会先确认原文件已保存，再重命名。',{exact:true}).waitFor();await dlg.getByRole('textbox').fill('A-renamed');await dlg.getByRole('textbox').press('Enter');await dlg.waitFor({state:'hidden'})
 await until(async()=>await label()==='qa/A-renamed.md'&&await area().isEditable(),'renamed editor')
 assert.deepEqual(await disk('A-renamed'),expected(a));await assert.rejects(stat(path.join(notes,'A.md')),{code:'ENOENT'})
 const rename=mutation('rename',mark)[0]
 assert.ok(saved&&rename&&rename.time>=saved.ack);assert.equal(write('A',mark).length,1);assert.equal(await p.locator('iframe.lmd-editor').evaluate(el=>el.dataset.qaIdentity),identity)
 console.log('PASS direct rename refuses uncertain original, only explicit same-ticket retry writes, preserves iframe and bytes')
 const next=await append('DELETE-DIRTY');mark=requests.length
 await menu('A','移到回收站');await dlg.getByRole('button',{name:'移到回收站',exact:true}).click();await dlg.waitFor({state:'hidden'})
 await until(async()=>await p.locator('iframe.lmd-editor').count()===0,'delete must leave no current editor')
 const put=write('A',mark).find(r=>r.status===200),trash=mutation('trash',mark)[0]
 assert(put&&trash&&put.body.text===next&&trash.time>=put.ack)
 await assert.rejects(stat(path.join(notes,'A-renamed.md')),{code:'ENOENT'})
 console.log('PASS direct trash commits newest original before move and closes actual editor')
 await open('B');await until(()=>area().isEditable(),'B editable')
 // Work in native WYS and IR real contenteditable, then close or switch.
 await setMode('即时渲染')
 const ir=f.locator('.vditor-ir pre[contenteditable=true]:visible').first()
 const text=ir.getByText('Beta',{exact:true}).last();await text.click();await p.keyboard.press('End');await p.keyboard.type('-IR')
 await p.locator('.breadcrumb .path-copy-button').focus();await p.keyboard.press('Alt+w')
 await until(async()=>await p.locator('iframe.lmd-editor').count()===0,'dirty IR close')
 assert.deepEqual(await disk('B'),expected(originals.B.replace('Beta','Beta-IR')))
 console.log('PASS actual IR keystrokes and Alt+W save original before actual close')
 const expandNested=async page=>{
   for(const folder of ['qa/Nested','qa/Nested/Inner']){
     const row=page.locator('aside.sidebar [data-menu-folder='+JSON.stringify(folder)+']')
     if(await row.getAttribute('aria-expanded')!=='true')await row.click()
   }
 }
 await expandNested(p);await open(nested);await setMode('分屏预览');await until(()=>area().isEditable(),'nested direct editor')
 const nestedText=await append('NESTED-DIRECT');mark=requests.length
 await menu(nested,'重命名')
 const nestedInput=dlg.getByRole('textbox',{name:'文件名'})
 assert.equal(await nestedInput.inputValue(),'Alpha.md');assert.ok(!(await dlg.innerText()).includes('Nested/Inner'))
 await nestedInput.fill('Beta');await nestedInput.press('Enter');await dlg.waitFor({state:'hidden'})
 await until(async()=>await label()==='qa/'+nestedRenamed+'.md'&&await area().isEditable(),'nested direct rename')
 const nestedPut=write(nested,mark).find(r=>r.status===200),nestedMove=mutation('rename',mark)[0]
 assert(nestedPut&&nestedMove&&nestedMove.time>=nestedPut.ack)
 assert.equal(nestedMove.body.source,nested+'.md');assert.equal(nestedMove.body.target,nestedRenamed+'.md');assert.equal(nestedMove.body.expectedDocId,id(nested))
 assert.deepEqual(await disk(nestedRenamed),expected(nestedText));await assert.rejects(stat(path.join(notes,nested+'.md')),{code:'ENOENT'})
 assert.equal(await area().inputValue(),nestedText)
 await p.locator('.breadcrumb .path-copy-button').focus();await p.keyboard.press('Alt+w')
 await until(async()=>await p.locator('iframe.lmd-editor').count()===0,'close nested direct editor')
 console.log('PASS nested direct rename saves current dirty version; full transaction stays in original folder')
 const draftContext=await browser.newContext({viewport:{width:1440,height:900}})
 try{
   await draftContext.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{outside.push(r.request().url());return r.abort()})
   await draftContext.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"')})
   const other=await draftContext.newPage();other.setDefaultTimeout(8000);other.on('pageerror',e=>errors.push(e.message))
   await other.goto(service.ticket())
   await other.locator('aside.sidebar .root-row').click()
   const row=other.locator('aside.sidebar .tree-body button[data-menu-doc='+JSON.stringify(id('B'))+']').first()
   await row.press('Shift+F10');await other.locator('.workspace-context').getByRole('menuitem',{name:'重命名',exact:true}).press('Enter')
   const dialog=other.getByRole('dialog')
   await dialog.getByText('仅重命名当前文档；打开时会先核对并保留未保存草稿。',{exact:true}).waitFor()
   await dialog.getByRole('button',{name:'取消',exact:true}).click();await dialog.waitFor({state:'hidden'})
   await expandNested(other)
   const nestedRow=other.locator('aside.sidebar .tree-body button[data-menu-doc='+JSON.stringify(id(nested))+']').first()
   await nestedRow.click()
   await other.getByRole('button',{name:'分屏预览',exact:true}).click()
   const draftBox=other.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible').first()
   await until(()=>draftBox.isEditable(),'nested draft editor')
   const draftAck=other.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname.startsWith(docPath(nested)+'/drafts/')&&r.ok())
   draftAck.catch(()=>{})
   await draftBox.click();await draftBox.press('Control+End');await other.keyboard.insertText('NESTED-DRAFT')
   const draftText=await draftBox.inputValue();await draftAck
   await nestedRow.press('Shift+F10');await other.locator('.workspace-context').getByRole('menuitem',{name:'重命名',exact:true}).press('Enter')
   const draftInput=dialog.getByRole('textbox',{name:'文件名'})
   assert.equal(await draftInput.inputValue(),'Beta.md');assert.ok(!(await dialog.innerText()).includes('Nested/Inner'))
   await draftInput.fill('DraftBeta');await draftInput.press('Enter');await dialog.waitFor({state:'hidden'})
   await until(async()=>await other.locator('.breadcrumb').getAttribute('title')==='qa/'+nestedDraftRenamed+'.md'&&await draftBox.isEditable(),'nested draft rename')
   assert.equal(await draftBox.inputValue(),draftText)
   assert.deepEqual(await disk(nestedDraftRenamed),expected(nestedText),'rename does not save the retained draft to the original')
   await assert.rejects(stat(path.join(notes,nestedRenamed+'.md')),{code:'ENOENT'})
   assert.equal(await nestedRow.getAttribute('data-menu-doc'),id(nested))
   const draftSaved=other.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===docPath(nested)+'/content'&&r.ok())
   draftSaved.catch(()=>{})
   await draftBox.click();await other.keyboard.press('Control+s');await draftSaved
   assert.deepEqual(await disk(nestedDraftRenamed),expected(draftText))
   console.log('PASS nested draft rename retains edited buffer, source identity, original bytes and later saves to new leaf')
 }finally{await draftContext.close()}
 console.log('PASS rename hint matches direct original save and existing draft behavior, no mutation from inspection')
 assert.deepEqual(errors,[]);assert.deepEqual(outside,[])
}finally{
 await context?.close();await browser?.close();await service?.close()
 if(port){const s=net.createServer();await new Promise((resolve,reject)=>s.once('error',reject).listen(port,'127.0.0.1',resolve));await new Promise(resolve=>s.close(resolve))}
 const target=await realpath(dir);assert.equal(path.dirname(target),root);assert.ok(path.basename(target).startsWith('lmd-direct-file-'));await rm(target,{recursive:true,force:true,maxRetries:4,retryDelay:200})
}
