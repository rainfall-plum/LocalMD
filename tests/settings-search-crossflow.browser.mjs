// Independent real-Chromium cross-flow audit. Fixture alone is synthetic.
// LOCALMD_CROSSFLOW_ROUND=settings|search selects an isolated test process.
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {parse} from 'yaml'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'

const round=process.env.LOCALMD_CROSSFLOW_ROUND||(process.argv.includes('--search')?'search':'settings'),evidence=process.env.LOCALMD_CROSSFLOW_EVIDENCE
const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-crossflow-')),notes=path.join(tmp,'notes'),project=path.join(notes,'Project')
const records=[],errors=[],external=[],calls=[],originals=new Map()
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const until=async(fn,label,ms=12000)=>{const deadline=Date.now()+ms;let last;do{last=await fn();if(last)return last;await sleep(50)}while(Date.now()<deadline);throw Error(label+'; last='+JSON.stringify(last))}
const pass=(name,metrics={})=>{records.push({name,...metrics});console.log('PASS '+JSON.stringify(records.at(-1)))}
const wire=t=>Buffer.from('\uFEFF'+t.replaceAll('\n','\r\n'))
const A='# Alpha\n\n## Alpha Sub\n\nALPHA_UNIQUE retains source.\n\n### Third\n\nOther prose.\n',B='# Beta\n\n## Beta Sub\n\nBETA_UNIQUE next note.\n\n### Last\n'
const af=path.join(project,'Alpha.md'),bf=path.join(project,'Beta.md'),long='A-very-long-directory-name-'+('深层目录'.repeat(12))
let service,browser,ctx,page,port,release
async function seed(file,text){await fs.mkdir(path.dirname(file),{recursive:true});const data=wire(text);await fs.writeFile(file,data);originals.set(file,{data,mtime:(await fs.stat(file,{bigint:true})).mtimeNs})}
try{
 await seed(af,A);await seed(bf,B);await fs.utimes(af,new Date(),new Date(Date.now()+15000));originals.get(af).mtime=(await fs.stat(af,{bigint:true})).mtimeNs
 if(round==='search'){
   await seed(path.join(notes,long,'Deep','Scope.md'),'# Deep scope\n\nSCOPED_UNIQUE\n')
   for(let i=0;i<94;i++)await fs.mkdir(path.join(notes,'d-'+String(i).padStart(3,'0')),{recursive:true})
   await fs.mkdir(path.join(notes,'Z-last-empty'));await fs.mkdir(path.join(notes,'Y-neighbor-empty'));await fs.mkdir(path.join(notes,'ZZ-deep/Layer1/Layer2/Layer3'),{recursive:true})
 }
 const cfg=parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'notes',path:notes,access:'edit'}];cfg.ui.mode='wysiwyg';cfg.ui.documentLinks=true
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.save.mode='manual';cfg.save.draftDelayMs=500
 port=await new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})});assert.notEqual(port,17680);cfg.server.port=port
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})})
 ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(new URL(r.request().url()).origin);return r.abort()})
 await ctx.addInitScript(()=>{if(window===top&&localStorage.getItem('localmd.ui.allowMarkdownConversion')===null)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')})
 page=await ctx.newPage();page.setDefaultTimeout(8000)
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/'))calls.push({request:r,method:r.method(),url:u.pathname,body:r.postDataJSON?.(),t:performance.now()})})
 page.on('response',r=>{const c=calls.find(x=>x.request===r.request());if(c){c.status=r.status();c.elapsed=performance.now()-c.t}})
 const btn=name=>page.getByRole('button',{name,exact:true})
 const frame=page.frameLocator('iframe.lmd-editor'),root=frame.locator('html'),crumb=page.locator('.breadcrumb')
 const editor=mode=>frame.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible')
 const panel=page.getByRole('dialog',{name:'设置',exact:true}),tab=name=>panel.getByRole('tab',{name,exact:true})
 const search=page.getByRole('dialog',{name:'全文搜索',exact:true}),input=search.getByRole('textbox',{name:'搜索正文'}),scope=search.getByRole('combobox',{name:'搜索范围'}),options=search.getByRole('listbox',{name:'搜索范围'}),hits=search.locator('[data-hit]')
 const sw=panel.getByRole('slider',{name:'正文宽度',exact:true}),alpha=panel.getByRole('slider',{name:'设置背景透明度',exact:true}),toggle=frame.locator('.lmd-more-tools')
 const pref=key=>page.evaluate(key=>localStorage.getItem('localmd.ui.'+key),key)
 const title=name=>page.waitForFunction(name=>document.title===name,name)
 const ready=async(mode)=>{await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor();if(mode){await frame.locator('html[data-mode='+mode+']').waitFor({state:'attached'});await editor(mode).waitFor()}}
 const setMode=async(mode,label)=>{await btn(label).click();await ready(mode)}
 const settings=async category=>{if(await btn('设置').isVisible())await btn('设置').click();else{await btn('更多').click();await page.getByRole('menuitem',{name:'设置',exact:true}).click()}await panel.waitFor();await tab(category).click()}
 const close=async d=>{await page.keyboard.press('Escape');await d.waitFor({state:'hidden'})}
 const opacity=d=>d.evaluate(e=>getComputedStyle(e).opacity)
 const active=el=>el.evaluate(e=>e===document.activeElement)
 const modalCount=()=>page.locator('dialog[open]').count()
 const searchCalls=()=>calls.filter(c=>c.method==='POST'&&c.url==='/api/library/search')
 const docWrites=()=>calls.filter(c=>c.method==='PUT'&&c.url.endsWith('/content'))
 const noteWidths=async()=>panel.locator('.settings-width-effective').innerText()
 const measured=async()=>{const v=await noteWidths();assert.match(v,/当前正文 \d+ px · \d+%/);return v}
 const openSearch=async()=>{await page.keyboard.press('Control+Shift+f');await search.waitFor();assert.ok(await active(input))}
 const find=async(term,n)=>{await input.fill(term);await search.getByRole('status').filter({hasText:n?'找到 '+n+' 行匹配':'没有找到匹配内容'}).waitFor();assert.equal(await hits.count(),n)}
 const chooseMode=label=>search.getByRole('group',{name:'打开方式'}).getByRole('button',{name:label,exact:true}).click()
 const catalog=async()=>{const r=await page.request.get(service.origin+'/api/catalog');assert.equal(r.status(),200);return r.json()}
 const snap=async name=>{if(evidence)await page.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'})}
 if(evidence)await fs.mkdir(evidence,{recursive:true})
 await page.goto(service.ticket());await title('Alpha');await ready('wysiwyg')
 if(round==='settings'){
   // 95% preview persists, native sliders and separate child dialog do not inherit preview opacity.
   await settings('编辑区宽度');await alpha.focus();await alpha.press('End');assert.equal(await alpha.inputValue(),'95');assert.equal(await opacity(panel),'0.05')
   await sw.focus();await sw.press('Home');assert.equal(await sw.inputValue(),'40');const initial=await until(async()=>{const v=await measured();return /· (?:38|39|40|41)%/.test(v)?v:null},'width preview converged at 40%')
   await tab('文档目录').click();assert.equal(await opacity(panel),'1')
   await panel.getByRole('button',{name:'全文搜索',exact:true}).click();await search.waitFor();assert.equal(await opacity(search),'1');assert.equal(await modalCount(),1);assert.ok(await active(input))
   await find('BETA_UNIQUE',1);await close(search);await panel.waitFor();assert.equal(await opacity(panel),'1');assert.ok(await active(panel.getByRole('button',{name:'全文搜索',exact:true})))
   await tab('编辑区宽度').click();assert.equal(await opacity(panel),'0.05');assert.equal(await alpha.inputValue(),'95');assert.equal(await sw.inputValue(),'40')
   await alpha.scrollIntoViewIfNeeded();const ar=await alpha.boundingBox(),ax=n=>ar.x+8+(ar.width-16)*n/95,ay=ar.y+ar.height/2
   await page.mouse.click(ax(83),ay);await until(async()=>await alpha.inputValue()==='85'&&await opacity(panel)==='0.15','85% click detent after child navigation')
   await alpha.press('ArrowLeft');assert.equal(await alpha.inputValue(),'84')
   await alpha.press('Home');await page.mouse.move(ax(0),ay);await page.mouse.down();let drag
   try{await page.mouse.move(ax(91),ay,{steps:8});await page.mouse.move(ax(83),ay,{steps:4});drag=Number(await alpha.inputValue());assert.ok(drag>=82&&drag<=84)}finally{await page.mouse.up()}
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.equal(Number(await alpha.inputValue()),drag)
   await alpha.press('End');assert.equal(await opacity(panel),'0.05')
   await close(panel);assert.equal(await modalCount(),0);await ready('wysiwyg')
   pass('width/alpha → settings child full search → Esc focus/opacity restoration',{initial,drag})
   // Viewport change with the transparent settings and live directory width.
   await crumb.getByRole('button',{name:'Project',exact:true}).click();await page.getByRole('region',{name:'目录页'}).waitFor()
   await settings('编辑区宽度');const before=await measured();await page.setViewportSize({width:390,height:700});await until(async()=>await noteWidths()!==before,'directory width not updated at viewport resize')
   assert.equal(await opacity(panel),'0.05')
   const g=await panel.evaluate(e=>({w:e.clientWidth,scroll:e.scrollWidth,vis:e.querySelector('[role=tabpanel]:not([hidden])').clientWidth,content:e.querySelector('[role=tabpanel]:not([hidden])').scrollWidth}))
   assert.ok(g.scroll<=g.w+1&&g.content<=g.vis+1,JSON.stringify(g));await page.emulateMedia({forcedColors:'active'});assert.equal(await opacity(panel),'1');await page.emulateMedia({forcedColors:'none'});assert.equal(await opacity(panel),'0.05')
   await sw.focus();await sw.press('End');assert.equal(await sw.inputValue(),'100')
   const narrow=await measured();await close(panel);await page.setViewportSize({width:1440,height:900});await page.getByRole('region',{name:'目录页'}).getByRole('button',{name:'Beta.md',exact:true}).click();await title('Beta');await ready('wysiwyg')
   await setMode('sv','分屏预览');await settings('编辑区宽度');const split=await measured();await close(panel);assert.notEqual(split,narrow)
   pass('directory resize with transparent settings → forced colors → narrow → split editor width switch',{before,narrow,split,geometry:g})
   // Real browser history traversal while a live settings dialog is open.
   await settings('编辑区宽度');assert.equal(await opacity(panel),'0.05');await page.goBack();await page.getByRole('region',{name:'目录页'}).waitFor();assert.equal(await modalCount(),0)
   await settings('编辑区宽度');assert.equal(await opacity(panel),'0.05');const dirBack=await measured();await close(panel);await page.goBack();await title('Alpha');await ready('wysiwyg')
   await settings('编辑区宽度');const docBack=await measured();await close(panel)
   pass('browser history with active transparent dialog restores current pane measurement only',{dirBack,docBack})
   // New search mode, toolbar collapse, settings popover, title menu and explicit save.
   await settings('编辑与保存');await panel.getByRole('radiogroup',{name:'编辑工具栏',exact:true}).getByRole('radio',{name:'完整',exact:true}).click();await close(panel);await toggle.waitFor();assert.equal(await toggle.getAttribute('aria-expanded'),'true');await toggle.click();assert.equal(await toggle.getAttribute('aria-expanded'),'false')
   await openSearch();await chooseMode('分屏预览');await find('ALPHA_UNIQUE',1);await hits.first().click();await search.waitFor({state:'hidden'});await ready('sv')
   assert.equal(await toggle.getAttribute('aria-expanded'),'false')
   await editor('sv').focus();await editor('sv').press('Control+Home')
   const headingMenu=frame.getByRole('button',{name:'展开标题级别菜单',exact:true});await headingMenu.click();const promote=frame.locator('button[data-lmd-heading-action=promote]');await promote.waitFor();await promote.click();await until(async()=>await editor('sv').inputValue()===A.replace('## Alpha Sub','# Alpha Sub').replace('### Third','## Third'),'batch promotion exact source')
   await settings('编辑与保存');const setting=panel.locator('[data-setting=showHeadingActions] [role=switch]');assert.equal(await setting.getAttribute('aria-checked'),'true');await setting.click();await close(panel);assert.equal(await headingMenu.isVisible(),false)
   await settings('编辑与保存');await setting.click();await close(panel);await headingMenu.waitFor()
   await headingMenu.click();await frame.locator('button[data-lmd-heading-action=reset]').click();await until(async()=>await editor('sv').inputValue()===A,'batch reset exact source')
   assert.equal(docWrites().length,0);pass('search → SV → collapsed toolbar → batch heading → hide/show setting → reset exact unsaved source')
   await page.reload();await title('Alpha');await ready();await settings('编辑区宽度');assert.equal(await alpha.inputValue(),'95');assert.equal(await sw.inputValue(),'100');assert.equal(await opacity(panel),'0.05');assert.equal(await pref('widthPreviewTransparency'),'95');await close(panel);pass('reopen retains both browser preferences without original-file write')
 }else if(round==='search'){
   // New long path and >80 directory virtualized picker; narrow geometry with real keyboard.
   await openSearch();await page.setViewportSize({width:320,height:420});const automatic=search.getByRole('button',{name:'输入即搜',exact:true});await automatic.click();await input.fill('SCOPED_UNIQUE')
   const nBefore=searchCalls().length
   const activeOption=()=>scope.evaluate(e=>{const id=e.getAttribute('aria-activedescendant'),item=id&&document.getElementById(id);return {id,text:item?.textContent,selected:item?.getAttribute('aria-selected')}})
   const pickerOpen=async()=>{await scope.focus();await scope.press('ArrowDown');await options.waitFor()}
   const keyTo=async(folder)=>{
     const dirs=(await catalog()).folders,idx=dirs.findIndex(f=>f.path===folder);assert.ok(idx>=0)
     await until(async()=>Number(await options.getByRole('option').first().getAttribute('aria-setsize'))===dirs.length+2,'rendered catalogue options caught up')
     // Try the actual catalogue order first, then walk the rendered order
     // (the synthetic reversal below deliberately differs from the server).
     if(idx+2<dirs.length-1-idx){await scope.press('Home');for(let i=0;i<idx+2;i++)await scope.press('ArrowDown')}
     else{await scope.press('End');for(let i=0;i<dirs.length-1-idx;i++)await scope.press('ArrowUp')}
     let v=await activeOption();if(v.text==='notes/'+folder)return v
     await scope.press('Home')
     for(let i=0;i<dirs.length+2;i++){v=await activeOption();if(v.text==='notes/'+folder)return v;await scope.press('ArrowDown')}
     throw Error('keyboard target unavailable '+folder+' '+JSON.stringify(v))
   }

   const lastRecord=(await catalog()).folders.at(-1),lastFolder=lastRecord.path
   await pickerOpen();const end=await keyTo(lastFolder)
   assert.equal((await fs.readdir(path.join(notes,lastFolder))).length,0)
   await fs.rmdir(path.join(notes,lastFolder))
   await until(async()=>!(await catalog()).folders.some(f=>f.path===lastFolder),'server removed last empty folder')
   await until(async()=>{const v=await activeOption();return await scope.getAttribute('aria-expanded')==='false'||v.text!==end.text},'picker stale active identity after removal')
   const after=await activeOption(),expanded=await scope.getAttribute('aria-expanded')
   if(expanded==='true')assert.ok(after.text,'open picker has dangling active descendant after active folder deletion: '+JSON.stringify(after))
   assert.equal(expanded,'false','removed active identity must dismiss instead of retargeting')
   assert.ok(await active(scope));assert.equal(await input.inputValue(),'SCOPED_UNIQUE');assert.equal(await searchCalls().length,nBefore)
   await fs.mkdir(path.join(notes,lastFolder));const newLast=await until(async()=>{const f=(await catalog()).folders.find(f=>f.path===lastFolder);return f&&f.folderId!==lastRecord.folderId?f:null},'new physical directory at prior path')
   // Reopen and explicitly choose the recreated value, then remove an earlier
   // entry while the active item remains the original recreated folder.
   await pickerOpen();const reopened=await keyTo(lastFolder)
   const early=(await catalog()).folders.find(f=>f.path==='d-000');assert.ok(early)
   await fs.rmdir(path.join(notes,early.path))
   await until(async()=>!(await catalog()).folders.some(f=>f.path===early.path),'server removed earlier directory')
   const stable=await until(async()=>{const v=await activeOption();return v.text===reopened.text&&v.id!==reopened.id?v:null},'native earlier deletion preserves keyboard active identity')
   // Wheel the virtual window away from its independently focused option.
   await options.hover();await page.mouse.wheel(0,-10000);await until(async()=>await options.evaluate(e=>e.scrollTop<1),'real wheel reached top')
   assert.equal((await activeOption()).text,stable.text)
   const mounted=await options.getByRole('option').count();assert.ok(mounted<=16)
   // A real catalogue response is deliberately reordered by the test only
   // (not an assertion about NTFS enumeration order). Trigger normal watcher refresh.
   let catalogReordered=false;await page.route('**/api/catalog',async route=>{const response=await route.fetch();const j=await response.json();j.folders.reverse();catalogReordered=true;await route.fulfill({response,json:j})},{times:1})
   await fs.mkdir(path.join(notes,'Added-mid-picker'))
   await until(async()=>catalogReordered,'real catalog request intercepted for synthetic ordering change')
   const reordered=await until(async()=>{const v=await activeOption();return v.text===stable.text&&v.id!==stable.id?v:null},'reordered catalog retains active directory identity')
   await scope.press('Enter');assert.equal(await scope.getAttribute('title'),'notes/'+newLast.path);assert.equal(await searchCalls().length,nBefore)
   // Same pathname replaced by a different physical directory while active
   // cannot be silently selected under the old stored identity.
   await pickerOpen();await keyTo(lastFolder);await fs.rename(path.join(notes,lastFolder),path.join(tmp,'moved-physical-directory'));await fs.mkdir(path.join(notes,lastFolder))
   await until(async()=>{const f=(await catalog()).folders.find(f=>f.path===lastFolder);return f&&f.folderId!==newLast.folderId?f:null},'same-path replacement with different identity')
   await until(async()=>await scope.getAttribute('aria-expanded')==='false','same-path active replacement dismissed')
   assert.ok(await active(scope));assert.equal(await input.inputValue(),'SCOPED_UNIQUE')
   // Explicit mouse selection of any visible entry after virtual scrolling.
   await pickerOpen();await scope.press('Home');await options.getByRole('option',{name:'所有目录',exact:true}).click();assert.equal(await scope.getAttribute('title'),'所有目录')
   await pickerOpen();const activeLong=await keyTo(long+'/Deep');await scope.press('Enter');assert.equal(await scope.getAttribute('title'),'notes/'+long+'/Deep')
   const geom=await scope.evaluate(e=>{const r=e.getBoundingClientRect(),rule=e.closest('.full-search-filters').querySelector('.match-filters').getBoundingClientRect(),value=e.querySelector('span');return {width:r.width,scope:r.right,filter:rule.left,clip:value.scrollWidth>value.clientWidth}})
   assert.ok(geom.scope<geom.filter&&geom.width>=60&&geom.clip,JSON.stringify(geom));await automatic.click();await find('SCOPED_UNIQUE',1);await snap('search-scope-narrow');await close(search)
   pass('virtualized picker native delete/recreate, earlier deletion, wheel, simulated reorder, same-name replacement, explicit mouse/key selection',{end,after,stable,reordered,activeLong,geom,mounted})
   // Simulated composition and rapid preference/filter changes while actual search response is held.
   await page.setViewportSize({width:1440,height:900});await openSearch()
   const start=searchCalls().length;await input.dispatchEvent('compositionstart',{data:''});await input.fill('BETA_');await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',keyCode:229,isComposing:true});await sleep(420);assert.equal(searchCalls().length,start);await input.fill('BETA_UNIQUE');await input.dispatchEvent('compositionend',{data:'UNIQUE'})
   await search.getByRole('status').filter({hasText:'找到 1 行匹配'}).waitFor();assert.equal(searchCalls().length,start+1)
   let entered,done;const gate=new Promise(r=>release=r),seen=new Promise(r=>entered=r),closedRoute=new Promise(r=>done=r)
   await page.route('**/api/library/search',async route=>{try{const r=await route.fetch();assert.equal(r.status(),200);entered();await gate;await route.fulfill({response:r}).catch(()=>{})}finally{done()}},{times:1})
   await input.fill('ALPHA_UNIQUE');await Promise.race([seen,sleep(4500).then(()=>{throw Error('held actual result did not start')})])
   await search.getByRole('button',{name:'输入即搜',exact:true}).click();const manual=searchCalls().length;await input.fill('BETA_UNIQUE')
   await chooseMode('即时渲染');await search.getByRole('button',{name:'区分大小写'}).click();await sleep(380);assert.equal(searchCalls().length,manual)
   release();await closedRoute;await input.press('Enter');await search.getByRole('status').filter({hasText:'找到 1 行匹配'}).waitFor()
   assert.equal(await hits.first().locator('mark').textContent(),'BETA_UNIQUE');await hits.first().click();await search.waitFor({state:'hidden'});await title('Beta');await ready('ir')
   pass('simulated composition + held real response + manual mode, filter, chosen IR navigation',{requests:searchCalls().length-start})
   // Now a document context → settings child search → browser tab switch → close without an escaped query.
   await settings('文档目录');await panel.getByRole('button',{name:'全文搜索',exact:true}).click();await search.waitFor();assert.equal(await search.getByRole('button',{name:'输入即搜',exact:true}).getAttribute('aria-pressed'),'false')
   const other=await ctx.newPage();await other.goto(service.origin+'/favicon.svg');const visibility=await page.evaluate(()=>document.visibilityState);await other.close();await page.bringToFront()
   const n=searchCalls().length;await input.fill('ALPHA_UNIQUE');await input.press('Escape');await search.waitFor({state:'hidden'});await panel.waitFor();assert.ok(await active(panel.getByRole('button',{name:'全文搜索',exact:true})));await close(panel);await sleep(400);assert.equal(searchCalls().length,n)
   await openSearch();assert.equal(await search.getByRole('group',{name:'打开方式'}).getByRole('button',{name:'即时渲染',exact:true}).getAttribute('aria-pressed'),'true');await close(search)
   pass('settings search child close, real tab switching, manual preference and no orphan request',{visibility})
   // Headless Chromium keeps both actual tabs visible in this environment.
   // Independently simulate lifecycle freezing with CDP (not a Windows native
   // background tab). The request itself is real and completes while frozen.
   await openSearch();await search.getByRole('button',{name:'输入即搜',exact:true}).click()
   const count=searchCalls().length;let seenFrozen,doneFrozen
   const fetched=new Promise(r=>seenFrozen=r),delivered=new Promise(r=>doneFrozen=r),frozenGate=new Promise(r=>release=r)
   await page.route('**/api/library/search',async route=>{try{const r=await route.fetch();assert.equal(r.status(),200);seenFrozen();await frozenGate;await route.fulfill({response:r}).catch(()=>{})}finally{doneFrozen()}},{times:1})
   await input.fill('BETA_UNIQUE');await Promise.race([fetched,sleep(5000).then(()=>{throw Error('held lifecycle request did not start')})])
   const cdp=await ctx.newCDPSession(page);await cdp.send('Page.setWebLifecycleState',{state:'frozen'})
   try{release();await delivered;await sleep(500);assert.equal(searchCalls().length,count+1)}
   finally{await cdp.send('Page.setWebLifecycleState',{state:'active'});await cdp.detach()}
   await search.getByRole('status').filter({hasText:'找到 1 行匹配'}).waitFor();assert.equal(await hits.first().locator('mark').textContent(),'BETA_UNIQUE')
   await close(search);await sleep(450);assert.equal(searchCalls().length,count+1)
   pass('CDP lifecycle freeze/resume simulation with actual search response, one request and no orphan work')

 }
 assert.equal(docWrites().length,0)
 for(const [file,prior] of originals){assert.deepEqual(await fs.readFile(file),prior.data);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,prior.mtime)}
 assert.deepEqual(errors,[]);assert.deepEqual(external,[])
 console.log(JSON.stringify({round,records,originals:originals.size,searches:searchCalls().length,errors,external,browser:browser.version()}))
}catch(e){console.log(JSON.stringify({round,records,failure:String(e.stack??e)}));throw e}
finally{release?.();await ctx?.close();await browser?.close();await service?.close();assert.ok(path.basename(tmp).startsWith('LocalMD-crossflow-'));assert.equal(path.dirname(tmp),await fs.realpath(os.tmpdir()));await fs.rm(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:100})}
