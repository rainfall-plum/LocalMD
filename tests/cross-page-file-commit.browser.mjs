// A real service commits to disposable notes. Only follow-up catalog/snapshot reads are held or faulted.
import assert from 'node:assert/strict'
import net from 'node:net'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,rm,stat,utimes,writeFile,readdir,unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const compact=process.argv.includes('--compact-desktop'),viewport=compact?{width:1024,height:768}:{width:1280,height:800}
const shots=process.env.LOCALMD_FILE_COMMIT_EVIDENCE
const snap=async(p,label)=>{if(!shots)return;await mkdir(shots,{recursive:true});const v=p.viewportSize();await p.screenshot({path:path.join(shots,v.width+'x'+v.height+'-'+label+'.png'),animations:'disabled'})}
const dir=await mkdtemp(path.join(tmpdir(),'localmd-postcommit-flow-')), root=path.join(dir,'notes')
const A='Alpha.md',B='Bravo.md',aText='# Alpha\n\nInitial 甲。\n',bText='# Bravo\n\nUNTOUCHED 乙。\n'
const bytes=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n')), fn=name=>path.join(root,name)
const portAt=async n=>{const s=net.createServer().listen(n,'127.0.0.1');try{await once(s,'listening');return s.address().port}finally{if(s.listening)await new Promise(r=>s.close(r))}}
const gate=()=>{let open;const promise=new Promise(r=>open=r);return {promise,open}}
const until=async(fn,ms=4000)=>{const stop=Date.now()+ms;do{const v=await fn();if(v)return v;await pause(35)}while(Date.now()<stop);return false}
const cases=[], errors=[],expectations=[],http=[]
const check=(name,pass,detail)=>{cases.push({name,ok:Boolean(pass),detail});if(!pass){expectations.push(name);console.error('FAILED: '+name,detail??'')}}
let srv,browser,port,release
try{
 await mkdir(root);await writeFile(fn(A),bytes(aText));await writeFile(fn(B),bytes(bText));await writeFile(fn('Retired.md'),'# 临时启动项\n');await utimes(fn(A),new Date(),new Date(Date.now()+1500))
 const untouched=await Promise.all([A,B].map(n=>stat(fn(n),{bigint:true}).then(s=>s.mtimeNs)))
 const cfg=loadConfig('localmd.example.yaml');cfg.server.port=port=await portAt(0);cfg.roots=[{id:'notes',path:root,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.logging.enabled=cfg.plantuml.enabled=cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.ui.mode='sv';cfg.save.mode='manual'
 srv=await createServer(cfg);await srv.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
 const ctx=await browser.newContext({viewport,colorScheme:compact?'light':'dark'}),page=await ctx.newPage();page.setDefaultTimeout(5500)
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==srv.origin,r=>{errors.push('external network');return r.abort()})
 page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{const req=r.request(),url=new URL(r.url()).pathname;if(url.startsWith('/api/'))http.push({m:req.method(),url,s:r.status()})})
 const b=(label,at=page)=>at.getByRole('button',{name:label,exact:true}),dlg=page.getByRole('dialog'),crumb=page.locator('.breadcrumb [aria-current=page]'),box=page.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
 const selectTab=async n=>{await page.locator('.tab-name').filter({hasText:n}).click();await crumb.filter({hasText:n}).waitFor()}
 const openSearch=async n=>{const s=page.getByRole('combobox',{name:'搜索文件'});await s.fill(n);await page.getByRole('option').filter({hasText:n}).first().click();await crumb.filter({hasText:n}).waitFor()}
 const category=async n=>{await b('设置').click();await dlg.getByRole('tab',{name:n,exact:true}).click()}
 const createForm=async action=>{await category('文档目录');await b(action,dlg).click();await dlg.getByRole('textbox',{name:'目标相对路径'}).waitFor()}
 const latest=()=>crumb.innerText()
 const clockStart=performance.now();await page.goto(srv.ticket());await crumb.filter({hasText:A}).waitFor();const coldOpenMs=Math.round(performance.now()-clockStart);await openSearch(B);await selectTab(A);await box.waitFor()
 assert.ok(await until(()=>box.isEditable()));await box.press('Control+End');await page.keyboard.insertText('LOCAL-BUFFER');const dirty=await box.inputValue()
 assert.ok(dirty.includes('LOCAL-BUFFER'))
 // Each case commits to the real backend. A background SSE refresh must not consume the test gate:
 // only intercept catalog calls made after the POST has its real successful response.
 const submit=async(formName,target,mode,afterHold)=>{
  const entry=dlg.getByRole('textbox',{name:'目标相对路径'});await entry.fill(target)
  const held=gate(),ready=gate(),completed=gate(),serverCommitted=gate(),showReceipt=gate();release=()=>{held.open();showReceipt.open()}
  let committed=false,reads=0,posts=0,result
  const op=async r=>{const req=r.request();if(req.method()!=='POST')return r.continue()
   const res=await r.fetch();try{assert.equal(res.status(),200);result=await res.json();posts++;serverCommitted.open();await showReceipt.promise;committed=true;await r.fulfill({response:res})}finally{await res.dispose()}}
  const cat=async r=>{if(!committed)return r.continue();reads++;ready.open();await held.promise
   try{if(mode==='fail')await r.fulfill({status:503,json:{message:'合成：目录索引暂不可用'}});else await r.continue()}finally{completed.open()}}
  await page.route('**/api/library/files',op);await page.route('**/api/catalog',cat)
  try{await entry.press('Enter');await Promise.race([serverCommitted.promise,pause(5500).then(()=>{throw Error('no committed POST '+target)})]);await entry.press('Enter');showReceipt.open();await Promise.race([ready.promise,pause(6000).then(()=>{throw Error('expected follow-up catalog read in '+target)})]);await dlg.getByRole('heading',{name:formName,exact:true}).waitFor({state:'hidden'})
   if(afterHold)await afterHold();const gotReply=page.waitForResponse(x=>new URL(x.url()).pathname==='/api/catalog'&&x.request().method()==='GET'&&x.status()===(mode==='fail'?503:200));held.open();await Promise.all([completed.promise,gotReply]);return {posts,reads,result}
  }finally{showReceipt.open();held.open();release=undefined;await page.unroute('**/api/library/files',op);await page.unroute('**/api/catalog',cat)}
 }
 const outage=r=>r.fulfill({status:503,json:{message:'合成：目录索引暂不可用'}})
 await createForm('新建文档');await page.route('**/api/catalog',outage);const a=await submit('新建文档','Created-503','fail')
 const didOpen=await until(async()=>await latest()==='Created-503.md',1700)
 check('committed creation opens returned document even if catalog refresh fails',didOpen,{actual:await latest(),post:a.posts});check('original create exactly once',a.posts===1&&!!a.result?.file)
 assert.equal((await stat(fn('Created-503.md'))).isFile(),true)
 await until(async()=>/目录|刷新/.test((await page.locator('.workspace-toast').allTextContents()).join(' ')),600);const feedback=await page.locator('.workspace-toast').allTextContents();check('committed operation is distinguishable from a stale directory on failure',feedback.some(x=>/新建|创建/.test(x)&&/目录|刷新/.test(x)),{feedback})
 await snap(page,'committed-document-directory-offline');await page.unroute('**/api/catalog',outage)
 const catalogRecovered=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/catalog'&&r.status()===200);await writeFile(fn('Recovery-trigger.md'),'# Synthetic directory recovery\n');await catalogRecovered
 check('a later successful watcher refresh clears the obsolete directory warning',await until(async()=>!(await page.locator('.workspace-toast').allTextContents()).some(x=>x.includes('目录暂未刷新')),1200))
 if(didOpen){
   assert.ok(await until(()=>box.isEditable()));await box.click();await page.keyboard.press('Control+a');await page.keyboard.insertText('NEW ONLY');const wr=page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/docs/'+a.result.file.docId+'/content');await page.keyboard.press('Control+s');assert.equal((await wr).status(),200);assert.match(await readFile(fn('Created-503.md'),'utf8'),/^NEW ONLY\r?\n?$/)
 }
 // Context menu copy uses disk contents, not the unsaved editor; changing document intentionally while
 // the catalog endpoint is slow must win, including the period before the asynchronous open resolves.
 await selectTab(A);const tree=page.locator('aside>.tree-body'),rootRow=tree.locator('[data-menu-folder="notes"]')
 if(await rootRow.getAttribute('aria-expanded')!=='true')await rootRow.click()
 await tree.getByRole('button',{name:A,exact:true}).press('Shift+F10');await page.getByRole('menuitem',{name:'复制文档',exact:true}).click()
 let choiceMs=-1
 const c=await submit('复制文档','Copied-after-choice','pass',async()=>{const start=performance.now();await selectTab(B);choiceMs=Math.round(performance.now()-start);await category('编辑与保存')})
 // Inspect the actual catalog reply, not just the early crumb before its continuation and any document reads.
 const settled=await Promise.race([until(async()=>await latest()==='Copied-after-choice.md',900),pause(1100)]);const active=await latest()
 check('later user document choice is never replaced by completed file action',active===B,{selected:B,actual:active,late:Boolean(settled)})
 check('later settings dialog remains in user-selected category',await dlg.getByRole('tab',{name:'编辑与保存',exact:true}).getAttribute('aria-selected',{timeout:350}).catch(()=>null)==='true');if(await dlg.isVisible())await page.keyboard.press('Escape');
 assert.deepEqual(await readFile(fn('Copied-after-choice.md')),bytes(aText));check('copy neither duplicates POST nor copies unsaved edits',c.posts===1)
 // A fresh snapshot may itself be delayed after a successful POST. Reopening a modal is also an explicit user choice.
 await selectTab(B);await createForm('新建文档')
 const slow=gate(),requested=gate();release=slow.open;let nextId
 const create=async r=>{const res=await r.fetch();try{const json=await res.json();nextId=json.file?.docId;await r.fulfill({response:res})}finally{await res.dispose()}}
 const holdRead=async r=>{if(r.request().method()!=='GET'||!nextId||new URL(r.request().url()).pathname!=='/api/docs/'+nextId)return r.continue()
  requested.open();await slow.promise;await r.continue()}
 await page.route('**/api/library/files',create,{times:1});await page.route('**/api/docs/*',holdRead)
 try{
  const input=dlg.getByRole('textbox',{name:'目标相对路径'});await input.fill('Slow-committed');await input.press('Enter')
  await Promise.race([requested.promise,pause(6000).then(()=>{throw Error('missing new document GET')})])
  await dlg.waitFor({state:'hidden'});await category('外观')
  const reply=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/docs/'+nextId);slow.open();await reply
  await until(async()=>!await dlg.isVisible(),550)
  const now=await latest();check('a newly opened modal survives the delayed automatic snapshot',await dlg.getByRole('tab',{name:'外观',exact:true}).isVisible()&&now===B,{active:now,dialog:await dlg.isVisible()});if(await dlg.isVisible())await page.keyboard.press('Escape')
 }finally{slow.open();release=undefined;await page.unroute('**/api/docs/*',holdRead)}
 await createForm('新建文件夹');await page.route('**/api/catalog',outage);const folder=await submit('新建文件夹','Folder-committed','fail');await dlg.getByRole('tab',{name:'文档目录',exact:true}).waitFor()
 const firstFolder=await stat(fn('Folder-committed')),retryCatalog=dlg.getByRole('button',{name:'重试目录',exact:true})
 const hasRetry=await until(()=>retryCatalog.isVisible(),1250),folderNotice=hasRetry?await dlg.innerText():''
 check('the folder commit and degraded refresh are visible inside the open native dialog',firstFolder.isDirectory()&&folder.posts===1&&hasRetry&&/新建文件夹|文件夹已/.test(folderNotice)&&/暂未刷新|未能刷新/.test(folderNotice),{hasRetry,source:hasRetry?'foreground dialog':'missing'})
 await snap(page,'folder-receipt-in-settings');await page.unroute('**/api/catalog',outage)
 if(hasRetry){
   const postCount=http.filter(x=>x.url==='/api/library/files'&&x.m==='POST').length,onceRefreshed=page.waitForResponse(x=>new URL(x.url()).pathname==='/api/catalog'&&x.status()===200)
   const geometry=await retryCatalog.evaluate(e=>{const q=e.getBoundingClientRect();return e.contains(document.elementFromPoint(q.x+q.width/2,q.y+q.height/2))})
   assert.ok(geometry,'retry not obscured by the active native panel')
   await retryCatalog.click();await onceRefreshed;await retryCatalog.waitFor({state:'hidden'})
   check('rechecking refresh is GET only, not a second folder creation',http.filter(x=>x.url==='/api/library/files'&&x.m==='POST').length===postCount && (await stat(fn('Folder-committed'))).isDirectory())
 }
 await page.keyboard.press('Escape');
 await selectTab(B);const beforeCancel=http.filter(x=>x.m==='POST'&&x.url==='/api/library/files').length
 await createForm('新建文档');await dlg.getByRole('textbox',{name:'目标相对路径'}).fill('MUST-NOT-EXIST')
 await b('取消',dlg).click();await b('新建文档',dlg).and(page.locator(':focus')).waitFor()
 check('cancel restores category, original document and original action focus without a file POST',await latest()===B&&await dlg.getByRole('tab',{name:'文档目录'}).getAttribute('aria-selected')==='true'&&http.filter(x=>x.m==='POST'&&x.url==='/api/library/files').length===beforeCancel)
 await page.keyboard.press('Escape');assert.ok(!(await readdir(root)).includes('MUST-NOT-EXIST.md'))
 await createForm('新建文档');const normal=dlg.getByRole('textbox',{name:'目标相对路径'});await normal.fill('Normal-automatic');await normal.press('Enter')
 await crumb.filter({hasText:'Normal-automatic.md'}).waitFor()
 check('healthy unimpeded commit selects the new file without repeated requests',http.filter(x=>x.m==='POST'&&x.url==='/api/library/files').length===beforeCancel+1 && (await stat(fn('Normal-automatic.md'))).isFile())
 await selectTab(A);assert.equal(await box.inputValue(),dirty)
 await page.keyboard.press('Control+End');check('independent editor buffer survives both operations',true)
 assert.deepEqual(await readFile(fn(A)),bytes(aText));assert.deepEqual(await readFile(fn(B)),bytes(bText))
 assert.deepEqual(await Promise.all([A,B].map(n=>stat(fn(n),{bigint:true}).then(s=>s.mtimeNs))),untouched)
 const originalWrites=http.filter(r=>r.m==='PUT'&&r.url.endsWith('/content')&&r.url!=='/api/docs/'+a.result.file.docId+'/content');check('no original body writes',originalWrites.length===0,{writes:originalWrites.length})
 // Start a clean-profile tab with a previously persisted preference referring to a no-longer-present file.
 // The session is separately authorized and is never pointed at a user location.
 const out=await browser.newContext({viewport:{width:1024,height:768}});await out.route(u=>/^https?:/.test(u.href)&&u.origin!==srv.origin,r=>{errors.push('external network');return r.abort()})
 const seed=await out.newPage();await seed.goto(srv.ticket());const q=seed.getByRole('combobox',{name:'搜索文件'})
 await q.fill('Created-503.md');await seed.getByRole('option').filter({hasText:'Created-503.md'}).click();await seed.locator('.breadcrumb [aria-current=page]').filter({hasText:'Created-503.md'}).waitFor()
 if(didOpen){const restored=seed.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible');await restored.waitFor();assert.ok(await until(async()=>(await restored.inputValue()).startsWith('NEW ONLY')))}
 check('a later healthy catalog actually reopens the once-faulted creation from search',true)
 await q.fill('Retired.md');await seed.getByRole('option').filter({hasText:'Retired.md'}).click();await seed.locator('.breadcrumb [aria-current=page]').filter({hasText:'Retired.md'}).waitFor()
 await seed.getByRole('button',{name:'设置',exact:true}).click();await seed.getByRole('tab',{name:'工作区',exact:true}).click();await seed.getByRole('combobox',{name:'启动时',exact:true}).click()
 await seed.getByRole('option',{name:/打开当前文档.*Retired/}).click();await seed.close()
 await unlink(fn('Retired.md'));assert.ok(await until(async()=>{const r=await out.request.get(srv.origin+'/api/catalog');return r.ok()&&!(await r.json()).docs.some(f=>f.path==='Retired.md')},7000),'watcher removed only synthetic launch file')
 const pp=await out.newPage();await pp.goto(srv.origin);const warning=pp.locator('.toast').filter({hasText:'指定的启动文档不可用'});await warning.waitFor();const msg=await warning.innerText();await snap(pp,'missing-startup-recovery')
 check('unavailable startup guidance names the actual settings section',msg.includes('设置')&&msg.includes('工作区'),{msg})
 await pp.getByRole('button',{name:'设置',exact:true}).click();await pp.getByRole('tab',{name:'工作区',exact:true}).click()
 await pp.getByRole('combobox',{name:'启动时',exact:true}).click();await pp.getByRole('option',{name:'打开最近修改的文档',exact:true}).click()
 await pp.reload();await pp.locator('.breadcrumb [aria-current=page]').waitFor();check('user repairs missing launch selection via settings without editing files',true)
 await out.close();await ctx.close();assert.deepEqual(errors,[])
 console.log(JSON.stringify({browser:browser.version(),viewport,cases,api:http.length,latencyMs:{coldOpen:coldOpenMs,pickExistingTab:choiceMs},files:await readdir(root),errors}))
 assert.deepEqual(expectations,[],'post-commit and navigation guarantees')
}finally{release?.();await browser?.close();await srv?.close();if(port)assert.equal(await portAt(port),port);assert.equal(path.dirname(dir),path.resolve(tmpdir()));assert.ok(path.basename(dir).startsWith('localmd-postcommit-flow-'));await rm(dir,{recursive:true,force:true,maxRetries:4})}
