// Round 2: native Windows files, two genuinely authorized Chrome contexts,
// real Settings entry point, bounded large directory tree and a real isolated
// service restart between commit and browser receipt. Run only on a fresh QA
// checkout of the approved release; no real notebook is ever opened.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,writeFile,stat,rename,rm} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const tmp=await mkdtemp(path.join(tmpdir(),'localmd-round2-index-ui-')),root=path.join(tmp,'notes'),managed=path.join(root,'Managed'),unmanaged=path.join(root,'Independent')
const endpoint='/api/library/directory-indexes/update',conflictN=64,validN=24
let service,browser,heldRelease
const reports=[],probes=[],errors=[],ordinary=[]
const evidence=process.env.LOCALMD_INDEX_ROUND2_EVIDENCE
const check=(name,record)=>reports.push({name,record})
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,ms=45000)=>{const until=Date.now()+ms;let error;do{try{if(await fn())return}catch(e){error=e}await sleep(80)}while(Date.now()<until);throw error??Error('condition did not converge')}
const digest=b=>createHash('sha256').update(b).digest('hex')
async function make(file,text){await writeFile(file,text);ordinary.push({file,hash:digest(await readFile(file)),mtime:(await stat(file,{bigint:true})).mtimeNs})}
const marker=async(file)=>(await readFile(file,'utf8')).startsWith('<!-- localmd:directory-index-v1 ')
const absent=async(file)=>!(await stat(file).catch(e=>{if(e.code==='ENOENT')return null;throw e}))
const bodyOf=async r=>({status:r.status(),body:await r.json().catch(()=>null)})
async function nativeMove(from,to){
 const before=await stat(from,{bigint:true})
 for(const delay of [0,40,80,160,320,400]){
   if(delay)await sleep(delay)
   const current=await stat(from,{bigint:true})
   assert.deepEqual([current.dev,current.ino,current.birthtimeNs],[before.dev,before.ino,before.birthtimeNs])
   assert.ok(await absent(to),'external fixture move must not overwrite')
   try{await rename(from,to);return}catch(e){if(!['EPERM','EBUSY'].includes(e.code)||delay===400)throw e}
 }
}
try{
 if(evidence)await mkdir(evidence,{recursive:true})
 await mkdir(managed,{recursive:true});await mkdir(unmanaged)
 await make(path.join(managed,'Source.md'),'# Source\r\n')
 await make(path.join(unmanaged,'Private.md'),'# Unmanaged\n')
 const cfg=parse(await readFile('localmd.example.yaml','utf8'))
 cfg.server.port=await new Promise((ok,err)=>{const s=net.createServer().once('error',err);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
 assert.notEqual(cfg.server.port,17680);cfg.roots=[{id:'Fixture',path:root,access:'edit'}];cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false;cfg.save.mode='manual'
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 const start=async()=>{service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})}
 await start()
 browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
 const contexts=await Promise.all([browser.newContext({viewport:{width:1440,height:900}}),browser.newContext({viewport:{width:1024,height:768},colorScheme:'dark'})])
 const pages=await Promise.all(contexts.map(c=>c.newPage()))
 for(const p of pages){p.setDefaultTimeout(15000);p.on('pageerror',e=>errors.push(e.message));await p.addInitScript(()=>{window.__uiLong=[];if(PerformanceObserver.supportedEntryTypes?.includes('longtask'))new PerformanceObserver(list=>window.__uiLong.push(...list.getEntries().map(e=>e.duration))).observe({entryTypes:['longtask']})})}
 const [A,B]=pages
 const own=p=>{const panel=p.getByRole('dialog',{name:'设置',exact:true}),tab=n=>panel.getByRole('tab',{name:n,exact:true}),section=panel.getByRole('region',{name:'目录索引',exact:true}),button=()=>section.getByRole('button',{name:/更新目录索引|正在更新|正在刷新|重试更新|正在生成/})
  const open=async()=>{const s=p.getByRole('button',{name:'设置',exact:true});if(await s.isVisible())await s.click();else{await p.getByRole('button',{name:'更多',exact:true}).click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}await tab('文档目录').click();await section.waitFor()}
  return {panel,tab,section,button,open,summary:()=>section.locator('.settings-index-summary'),close:async()=>{await p.keyboard.press('Escape');await panel.waitFor({state:'hidden'})}}}
 const a=own(A),b=own(B)
 const counts=[0,0],responses=[[],[]],times=[[],[]]
 for(const [i,p] of pages.entries()){p.on('request',r=>{if(new URL(r.url()).pathname===endpoint&&r.method()==='POST'){counts[i]++;times[i].push({request:performance.now()})}});p.on('response',r=>{if(new URL(r.url()).pathname===endpoint&&r.request().method()==='POST'){times[i].at(-1).response=performance.now();void bodyOf(r).then(x=>responses[i].push(x)).catch(()=>{})}})}
 const launch=async p=>{await p.goto(service.ticket());await p.getByRole('button',{name:'设置',exact:true}).waitFor()}
 await launch(A);await launch(B)
 const tree=A.locator('aside.sidebar>.tree-body'),rr=tree.locator('[data-menu-folder="Fixture"]'),row=tree.locator('[data-menu-folder="Fixture/Managed"]')
 await rr.waitFor();if(await rr.getAttribute('aria-expanded')==='false')await rr.click();await row.waitFor()
 const seed=A.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/library/directory-page')
 await row.click({button:'right'});await A.getByRole('menu').getByRole('menuitem',{name:'生成目录索引',exact:true}).click();assert.equal((await seed).status(),200)
 await wait(()=>marker(path.join(managed,'Managed.md')))
 // More than the server's 50-detail bound, plus successful nested branches.
 const collisionNames=[],validNames=[]
 for(let i=0;i<conflictN;i++){const name='Collision-'+String(i).padStart(2,'0')+'-long-name-abcdefghij';collisionNames.push(name);const dir=path.join(managed,name);await mkdir(dir);await make(path.join(dir,name+'.md'),'# Keep collision '+i+'\r\n')}
 for(let i=0;i<validN;i++){const name='New-'+String(i).padStart(2,'0');validNames.push(name);const sub=path.join(managed,name,'Leaf');await mkdir(sub,{recursive:true});await make(path.join(sub,'Entry.md'),'# Native source '+i+'\n')}
 await wait(async()=>{const c=await A.request.get(service.origin+'/api/catalog');if(!c.ok())return false;const v=await c.json();return v.folders.filter(f=>f.path.startsWith('Managed/')).length===conflictN+2*validN})
 assert.ok(await absent(path.join(managed,validNames[0],validNames[0]+'.md')))
 await a.open();await b.open()
 const tabTime=async(ui,label)=>{const t=performance.now();await ui.tab(label).click();await ui.panel.getByRole('heading',{name:label,exact:true}).waitFor();return performance.now()-t}
 const idleCategory=[await tabTime(a,'外观'),await tabTime(a,'文档目录')]
 const cpu=process.cpuUsage(),mem=process.memoryUsage(),t0=performance.now()
 const startA=A.waitForRequest(r=>new URL(r.url()).pathname===endpoint&&r.method()==='POST')
 const pendingA=a.button().click();await startA;const observedBusy=wait(()=>a.button().isDisabled(),3000)
 // Two independent owner sessions, real interaction, same server.
 const pendingB=b.button().click()
 await Promise.all([pendingA,pendingB]);const clickDispatch=performance.now()-t0
 await observedBusy
 const busyVisible=performance.now()-t0
 const duringCategory=[await tabTime(a,'外观'),await tabTime(a,'文档目录')]
 await a.close();await a.open()
 assert.equal(counts[0],1);assert.equal(counts[1],1)
 await wait(()=>responses[0].length===1&&responses[1].length===1)
 const replies=[responses[0][0],responses[1][0]],win=replies.find(x=>x.status===200),lose=replies.find(x=>x.status===429&&x.body?.code==='INDEX_BUSY')
 assert.ok(win&&lose,JSON.stringify(replies));const winIx=replies.findIndex(x=>x===win),winning=winIx===0?a:b,losing=winIx===0?b:a
 await winning.summary().waitFor();await losing.section.getByRole('alert').filter({hasText:'更新结果未确认'}).waitFor()
 const x=win.body;assert.equal(x.createdCount,2*validN);assert.equal(x.conflictCount,conflictN);assert.equal(x.failedCount,conflictN);assert.equal(x.failures.length,50);assert.equal(x.failuresTruncated,true)
 assert.match(await winning.summary().innerText(),new RegExp('冲突 '+conflictN))
 await winning.section.locator('details summary').click();assert.equal(await winning.section.locator('.settings-index-failures li').count(),50)
 assert.match(await winning.section.innerText(),/仅显示前 50 项问题/)
 const winP=pages[winIx]
 for(const w of [320,390,1024,1440]){await winP.setViewportSize({width:w,height:844});assert.ok(await winning.panel.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.querySelector('.settings-content:not([hidden])').scrollWidth<=d.querySelector('.settings-content:not([hidden])').clientWidth+1))}
 for(const name of validNames){assert.ok(await marker(path.join(managed,name,'Leaf','Leaf.md')));assert.ok(await marker(path.join(managed,name,name+'.md')))}
 for(const name of collisionNames){assert.ok(!(await marker(path.join(managed,name,name+'.md'))))}
 assert.ok(await absent(path.join(unmanaged,'Independent.md'))&&await absent(path.join(root,'notes.md')))
 const elapsed=performance.now()-t0,delta=process.cpuUsage(cpu),afterMem=process.memoryUsage()
 check('two actual authorized sessions contend on a single explicit update; complete exact partial stats and bounded details',{clickDispatch,busyVisible,idleCategory,duringCategory,elapsed,range:times.map(a=>a.map(t=>t.response-t.request)),cpuUserMs:delta.user/1000,cpuSystemMs:delta.system/1000,rssDelta:afterMem.rss-mem.rss,created:x.createdCount,conflicts:x.conflictCount,details:x.failures.length})
 if(evidence)await winP.screenshot({path:path.join(evidence,'round2-bounded-failures-1440.png'),animations:'disabled'})
 for(const [i,p] of pages.entries())probes.push({phase:'first-update',page:i,...await p.evaluate(()=>({longtasks:window.__uiLong??[],duration:performance.now()}))})
 // Explicit retry from the rejected tab after the first transaction settles.
 await wait(async()=>!(await losing.button().isDisabled()));await losing.button().click()
 await wait(()=>responses[1-winIx].length===2)
 const retry=responses[1-winIx][1];assert.equal(retry.status,200);assert.equal(retry.body.createdCount,0);assert.equal(retry.body.conflictCount,conflictN)
 await losing.summary().waitFor();assert.equal(counts[0]+counts[1],3)
 check('rejected tab explicitly retries a warm managed tree, no new files',{counts:[...counts],responseMs:times[1-winIx][1].response-times[1-winIx][1].request,stats:retry.body})
 // Resolve all collisions natively without modifying their bytes. The next
 // Settings operation really commits files; deliberately hold its response
 // outside the server, restart the isolated service, and lose that reply.
 for(const name of collisionNames){const from=path.join(managed,name,name+'.md'),to=path.join(managed,name,'Original.md');await nativeMove(from,to);ordinary.find(v=>v.file===from).file=to}
 await wait(async()=>{const r=await A.request.get(service.origin+'/api/catalog');return r.ok()&&(await r.json()).docs.filter(d=>d.path.endsWith('/Original.md')).length===conflictN})
 const chosen=A,ui=a
 if(!await ui.panel.isVisible())await ui.open()
 let heldResult
 await chosen.route('**'+endpoint,async route=>{const response=await route.fetch();heldResult=await bodyOf(response);await new Promise(resolve=>heldRelease=resolve);await route.abort('connectionfailed').catch(()=>{})})
 await wait(async()=>!(await ui.button().isDisabled()));await ui.button().click()
 await wait(()=>heldResult&&typeof heldRelease==='function',60000)
 assert.equal(heldResult.status,200);assert.equal(heldResult.body.createdCount,conflictN);assert.equal(heldResult.body.failedCount,0)
 await service.close();service=undefined;await start();heldRelease();heldRelease=undefined
 const old=await chosen.request.get(service.origin+'/api/catalog');assert.equal(old.status(),401)
 await chosen.unroute('**'+endpoint)
 await launch(chosen);await ui.open()
 const before=counts[0],beforeResponses=responses[0].length;await ui.button().click()
 await wait(()=>responses[0].length>=beforeResponses+1,45000);assert.equal(counts[0],before+1)
 const final=responses[0].at(-1);assert.equal(final.status,200);assert.equal(final.body.createdCount,0);assert.equal(final.body.failedCount,0)
 assert.ok(await absent(path.join(unmanaged,'Independent.md'))&&await absent(path.join(root,'notes.md')))
 for(const original of ordinary){assert.equal(digest(await readFile(original.file)),original.hash);assert.equal((await stat(original.file,{bigint:true})).mtimeNs,original.mtime)}
 check('actual isolated restart after commit / before receipt, old auth rejected, newly authorized explicit retry idempotent',{createdBeforeRestart:heldResult.body.createdCount,retry:final.body,originals:ordinary.length})
 for(const [i,p] of pages.entries())probes.push({phase:'post-restart',page:i,...await p.evaluate(()=>({longtasks:window.__uiLong??[],duration:performance.now()})).catch(()=>({}))})
 assert.deepEqual(errors,[])
 if(process.env.LOCALMD_INDEX_ROUND2_RESULT)await writeFile(process.env.LOCALMD_INDEX_ROUND2_RESULT,JSON.stringify({reports,probes,counts,errors},null,2))
 console.log(JSON.stringify({reports,probes,counts,errors},null,2))
 await Promise.all(contexts.map(c=>c.close()))
}finally{heldRelease?.();await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:100})}
