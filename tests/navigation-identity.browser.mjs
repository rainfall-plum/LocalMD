import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import crypto from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const candidate=process.cwd(), stage=path.resolve(process.env.LOCALMD_STAGED_ROOT||candidate)
const out=process.env.LOCALMD_NAV_IDENTITY_EVIDENCE
if(out)await fs.mkdir(out,{recursive:true})
const base=await fs.mkdtemp(path.join(tmpdir(),'lmd-nav-new-round-')), root=path.join(base,'notes'), ref=path.join(base,'ref')
let svc,browser,port, releaseRead
const report={cases:[],errors:[],external:[],http:{},cleanup:{}}
const assertPath=(f)=>assert.equal(path.dirname(base),path.resolve(tmpdir()))
const hash=x=>crypto.createHash('sha256').update(x).digest('hex')
const bytes=async f=>await fs.readFile(path.join(root,f))
const sha=async f=>hash(await bytes(f))
const now=Date.now()
async function seed(r,n,marker,offset){const f=path.join(r,n);await fs.mkdir(path.dirname(f),{recursive:true});await fs.writeFile(f,'\ufeff# '+marker+'\r\n\r\n正文 · '+marker+' · 👩‍💻\r\n');await fs.utimes(f,(now+offset)/1000,(now+offset)/1000)}
const longName='会议与技术交接周报📝'.repeat(7)+'同名.md'
const p1='团队与项目共同目录🙂'.repeat(3)+'甲/资料',p2='团队与项目共同目录🙂'.repeat(3)+'乙/资料'
const home='首页.md', one='待移动/候选.md', renameSource='关后旧名.md', renameTarget='关后新名.md', staleSource='原始副本源.md', staleNew='已移动的原始源.md', copyTarget='跨页副本.md'
const staleCases=[
 {label:'移动文档',action:'move',source:'待核对移动.md',moved:'甲原移动.md',target:'新位置/确认移动.md'},
 {label:'重命名',action:'rename',source:'待核对改名.md',moved:'甲原改名.md',target:'确认改名.md'},
 {label:'移到回收站',action:'trash',source:'待核对回收.md',moved:'甲原回收.md'},
]
const path1=p1+'/'+longName,path2=p2+'/'+longName,pathRef='归档/'+longName
const cfg=loadConfig(path.join(candidate,'localmd.example.yaml'))
function waitPort(n=0){return new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(n,'127.0.0.1',()=>{let assigned=s.address().port;s.close(err=>err?reject(err):resolve(assigned))})})}
async function check(name,f){let start=performance.now();try{const detail=await f();report.cases.push({name,ok:true,ms:Math.round(performance.now()-start),detail})}
catch(e){report.cases.push({name,ok:false,error:String(e.message).slice(0,1400),stack:e.stack?.split('\n').slice(0,4),ms:Math.round(performance.now()-start)});if(out)await A?.screenshot({path:path.join(out,'failure-'+report.cases.length+'.png'),animations:'disabled'}).catch(()=>{});console.log('FAIL',name,String(e.message).slice(0,200));}
if(out)await fs.writeFile(path.join(out,'navigation.json'),JSON.stringify(report,null,2));console.log('CHECK',name,report.cases.at(-1)?.ok)}
let A,B,C1,C2
const combo=p=>p.getByRole('combobox',{name:'搜索文件'}), menu=p=>p.locator('.workspace-context'), dialog=p=>p.getByRole('dialog')
const current=p=>p.locator('.breadcrumb').getAttribute('title')
const b=(p,l)=>p.getByRole('button',{name:l,exact:true})
const result=p=>p.getByRole('option',{selected:true})
const tree=p=>p.locator('aside > .tree-body')
const fileRow=(p,id)=>tree(p).locator('button[data-menu-doc="'+id+'"]')
const docPath=(n,r='工作区')=>r+'/'+n
const findDoc=async (p,n,r='工作区')=>(await catalog(p)).find(d=>d.rootId===r&&d.path===n)
async function catalog(p){let res=await p.request.get(svc.origin+'/api/catalog');assert.equal(res.status(),200);return (await res.json()).docs}
async function expectCurrent(p,target,ms=7000){await p.waitForFunction(v=>document.querySelector('.breadcrumb')?.getAttribute('title')===v,target,{timeout:ms});assert.equal(await current(p),target)}
async function search(p,t){await p.keyboard.press('Control+k');await combo(p).fill(t);await p.locator('.search-results').waitFor()}
async function open(p,t,r='工作区'){await search(p,docPath(t,r));await result(p).waitFor();assert.equal(await result(p).locator('small').textContent(),docPath(t,r));await combo(p).press('Enter');await expectCurrent(p,docPath(t,r));await p.waitForFunction(()=>document.querySelector('[role="combobox"][aria-label="搜索文件"]')?.getAttribute('aria-expanded')==='false')}
async function dismiss(p){if(await dialog(p).isVisible())await p.keyboard.press('Escape');if(await menu(p).count())await p.keyboard.press('Escape');if(await combo(p).getAttribute('aria-expanded')==='true')await combo(p).press('Escape')}
async function expandTrees(p){await dismiss(p);const expand=p.locator('button[title="展开目录"]');if(await expand.count())await expand.click();await tree(p).waitFor()}
async function locateRow(p,id){
 const row=fileRow(p,id);if(!(await row.count())){const viewport=tree(p);await viewport.evaluate(el=>{el.scrollTop=0});await p.waitForTimeout(120);for(let i=0;i<10&&!(await row.count());i++){await viewport.evaluate(el=>{el.scrollTop+=Math.max(33,el.clientHeight*.8)});await p.waitForTimeout(100)}}
 await row.waitFor();await row.scrollIntoViewIfNeeded();await p.waitForTimeout(160);return row
}
async function action(p,id,label,target){await expandTrees(p);const row=await locateRow(p,id);await row.press('Shift+F10');await menu(p).getByRole('menuitem',{name:label,exact:true}).press('Enter');const d=dialog(p);await d.waitFor();if(target!==undefined){const input=d.getByRole('textbox');await input.fill(target);await input.press('Enter')}else await d.getByRole('button',{name:label,exact:true}).click();await d.waitFor({state:'hidden'});await p.waitForTimeout(160)}
async function snap(p,n){if(out)await p.screenshot({path:path.join(out,n+'.png'),animations:'disabled'});}
const tick=ms=>new Promise(r=>setTimeout(r,ms))
async function exists(p){try{await fs.stat(path.join(root,p));return true}catch(e){if(e.code==='ENOENT')return false;throw e}}
try{
 await fs.mkdir(path.join(root,'新位置'),{recursive:true});await fs.mkdir(ref,{recursive:true})
 for(const [n,key,off] of [[home,'首页',50000],[path1,'同名甲',40000],[path2,'同名乙',39000],[one,'跨目录原稿',30000],[renameSource,'关闭后重命名原稿',29000],[staleSource,'复制原始对象',28000],['慢查询.md','读取慢',27000],['另一个文件.md','其他文件',26000]])await seed(root,n,key,off)
 await seed(ref,pathRef,'只读同名',38000)
 for(const c of staleCases)await seed(root,c.source,'受保护原对象 '+c.action,500)
 const originalFiles=[home,path1,path2,one,renameSource,staleSource,'慢查询.md','另一个文件.md',...staleCases.map(c=>c.source)]
 const initialHashes=Object.fromEntries(await Promise.all(originalFiles.map(async n=>[n,await sha(n)])))
 const refHash=hash(await fs.readFile(path.join(ref,pathRef)))
 port=await waitPort();report.port=port;cfg.server.port=port;cfg.roots=[{id:'工作区',path:root,access:'edit'},{id:'旧工作区',path:ref,access:'read'}]
 cfg.plantuml.enabled=false;Object.assign(cfg.storage,{stateDir:path.join(base,'state'),imageDir:path.join(base,'images')});Object.assign(cfg.scan,{settleMs:120,reconcileSeconds:30})
 cfg.lan={host:'192.0.2.1',port:17682,sharesFile:path.join(base,'shares.yaml')}
 await fs.writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
 process.chdir(stage);svc=await createServer(cfg); await svc.app.listen({host:'127.0.0.1',port});
 browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true}); report.browser=browser.version()
 C1=await browser.newContext({viewport:{width:1280,height:800},colorScheme:'dark',locale:'zh-CN'});C2=await browser.newContext({viewport:{width:1280,height:800},colorScheme:'light',locale:'zh-CN'})
 for(const ctx of [C1,C2])await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(new URL(r.request().url()).origin);return r.abort()})
 A=await C1.newPage(); B=await C2.newPage()
 // Delay actual SSE messages only for controlled stale-dialog checks. Keep the
 // native connection and all other browser behavior, replay in delivery order.
 await A.addInitScript(()=>{
   const NativeEventSource=window.EventSource
   let holding=false, queued=[]
   window.__qaCatalogDelay={
     hold(){holding=true;queued=[]},
     count(){return queued.length},
     release(){holding=false;for(const [source,event] of queued.splice(0))source.dispatchEvent(event)}
   }
   window.EventSource=class extends NativeEventSource{
     constructor(...args){
       super(...args)
       this.addEventListener('message',event=>{
         if(!holding)return
         event.stopImmediatePropagation()
         queued.push([this,new MessageEvent('message',{data:event.data,origin:event.origin,lastEventId:event.lastEventId})])
       },true)
     }
   }
 })
 let releaseCatalog
 await A.route(u=>u.origin===svc.origin&&u.pathname==='/api/catalog',async route=>{
   // A focus/visibility resync may race a delayed notification. Simulate
   // transient latency for this read too, not a mutation or forged response.
   const wait=releaseCatalog?.wait
   if(wait)await wait
   await route.continue()
 })
 async function holdCatalog(){
   let release;const wait=new Promise(r=>release=r);releaseCatalog={wait,release}
   await A.evaluate(()=>window.__qaCatalogDelay.hold())
 }
 async function resumeCatalog(){
   try{await A.evaluate(()=>window.__qaCatalogDelay.release())}
   finally{releaseCatalog?.release();releaseCatalog=undefined}
 }

 for(const p of [A,B]){p.setDefaultTimeout(6500);p.on('pageerror',err=>report.errors.push(String(err.message)));p.on('response',res=>{const u=new URL(res.url());if(u.pathname.startsWith('/api/')){const k=res.status()+' '+res.request().method();report.http[k]=(report.http[k]||0)+1}})}
 await A.goto(svc.ticket());await expectCurrent(A,docPath(home));await B.goto(svc.ticket());await expectCurrent(B,docPath(home))
 const ids=Object.fromEntries((await catalog(A)).map(d=>[d.path,d.docId]))
 await check('超长同名Unicode：快捷搜索三份可区分、精确原生路径/打开正文',async()=>{
   await search(A,longName);await A.locator('.search-heading [aria-live]').filter({hasText:'3 个'}).waitFor()
   const rows=await A.getByRole('listbox',{name:'搜索结果'}).getByRole('option').all();
   assert.equal(rows.length,3);const hints=await Promise.all(rows.map(r=>r.locator('small').textContent()));assert.equal(new Set(hints).size,3)
   await snap(A,'unicode-3-matches')
   await combo(A).fill('"'+path.join(root,path2)+'"');await A.locator('.search-heading [aria-live]').filter({hasText:'1 个'}).waitFor();assert.equal(await result(A).locator('small').textContent(),docPath(path2))
   await combo(A).press('Enter');await expectCurrent(A,docPath(path2));await A.frameLocator('iframe.lmd-editor').getByRole('heading',{name:'同名乙',exact:true}).waitFor()
   assert.equal(await A.title(),longName.slice(0,-3))
   return {hints,title:await A.title()}
 })
 await check('同名收藏：3个身份、取消收藏显色、键盘Esc回真实触发器、最近列表可区分',async()=>{
   for(const [f,r] of [[path1,'工作区'],[path2,'工作区'],[pathRef,'旧工作区']]){await dismiss(A);await open(A,f,r);const trigger=A.locator('.tab.current .tab-name');await trigger.press('Shift+F10');const btn=menu(A).getByRole('menuitem',{name:'添加收藏',exact:true});assert.equal(await btn.getAttribute('data-favorite'),'false');await btn.click();await A.locator('.sidebar-favorites button[data-menu-doc="'+ids[f]+'"]').waitFor()}
   assert.equal(await A.locator('.sidebar-favorites button.file-row').count(),3)
   const target=A.locator('.sidebar-favorites button[data-menu-doc="'+ids[pathRef]+'"]');await target.press('Shift+F10');const un=menu(A).getByRole('menuitem',{name:'取消收藏',exact:true})
   assert.equal(await un.getAttribute('data-favorite'),'true');const fill=await un.locator('svg').evaluate(e=>getComputedStyle(e).fill);assert.notEqual(fill,'none');await snap(A,'favorite-context-selected')
   await A.keyboard.press('Escape');assert.equal(await target.evaluate(e=>document.activeElement===e),true)
   const f=await A.locator('.sidebar-favorites .flat-file-context').allTextContents(),r=await A.locator('.recent-items .flat-file-context').allTextContents();assert.equal(new Set(f).size,3);assert.ok(r.length>=3 && new Set(r).size>=3)
   await target.press('Shift+F10');await un.click();assert.equal(await A.locator('.sidebar-favorites button.file-row').count(),2);return {fill,favorites:f,recent:r}
 })
 await check('Esc/关闭搜索/重新打开以及无匹配提示、不改变当前文档',async()=>{
   await dismiss(A);const before=await current(A);await search(A,'此文档绝不存在🤖');await A.getByText('没有匹配的文件',{exact:true}).waitFor()
   await combo(A).press('Escape');assert.equal(await combo(A).getAttribute('aria-expanded'),'false');assert.equal(await combo(A).inputValue(),'');assert.equal(await combo(A).evaluate(x=>document.activeElement===x),true);assert.equal(await current(A),before)
   await A.keyboard.press('Control+k');await combo(A).fill(longName);await result(A).waitFor();await b(A,'关闭搜索').click();assert.equal(await combo(A).getAttribute('aria-expanded'),'false');assert.equal(await combo(A).inputValue(),'');assert.equal(await current(A),before)
   return {viewport:await A.evaluate(()=>[innerWidth,document.documentElement.scrollWidth])}
 })
 await check('另一窗口真实移动文档后，当前筛选失效不会误开其他文档，重搜得到原ID',async()=>{
   await dismiss(A);await search(A,'工作区/待移动/');await result(A).waitFor();await combo(A).press('ArrowDown')
   const before=await current(A);await action(B,ids[one],'移动文档','新位置/候选')
   await A.getByText('没有匹配的文件',{exact:true}).waitFor();assert.equal(await combo(A).getAttribute('aria-activedescendant'),null);await combo(A).press('Enter');assert.equal(await current(A),before)
   await combo(A).fill('工作区/新位置/候选.md');await result(A).waitFor();await combo(A).press('Enter');await expectCurrent(A,docPath('新位置/候选.md'))
   assert.equal((await findDoc(A,'新位置/候选.md')).docId,ids[one]);assert.equal(await sha('新位置/候选.md'),initialHashes[one]);await snap(A,'moved-search-chosen');return {stableId:true,unchanged:true}
 })
 await check('关闭标签后另一窗口改名，重开应显示新路径/名称和原内容',async()=>{
   await dismiss(A);await open(A,renameSource);const tab=A.locator('.tab.current');await tab.getByRole('button',{name:'关闭 '+renameSource,exact:true}).click();await tab.locator('.tab-name[title="'+docPath(renameSource)+'"]').waitFor({state:'detached'})
   await action(B,ids[renameSource],'重命名',renameTarget)
   await search(A,docPath(renameTarget));await result(A).waitFor();assert.equal(await result(A).locator('small').textContent(),docPath(renameTarget));await combo(A).press('Escape')
   assert.equal((await findDoc(A,renameTarget)).docId,ids[renameSource])
   await b(A,'标签管理').click();await menu(A).getByRole('menuitem',{name:'重新打开已关闭标签',exact:true}).click()
   const marker=A.frameLocator('iframe.lmd-editor').getByRole('heading',{name:'关闭后重命名原稿',exact:true});await marker.waitFor()
   await A.waitForTimeout(900);const state={actual:await current(A),title:await A.title(),expected:docPath(renameTarget),body:await sha(renameTarget)===initialHashes[renameSource]}
   await snap(A,'reopen-renamed');report.reopen=state;assert.equal(state.actual,state.expected);assert.equal(state.title,renameTarget.slice(0,-3));assert.equal(state.body,true);return state
 })
 await check('复制文档表单打开后，另一窗口迁移原对象且旧路径重新占用时不得复制替代文件',async()=>{
   await expandTrees(A);let original=await locateRow(A,ids[staleSource]);await original.press('Shift+F10')
   await menu(A).getByRole('menuitem',{name:'复制文档',exact:true}).press('Enter');await dialog(A).waitFor()
   assert.match(await dialog(A).textContent(),/原始副本源/)
   await action(B,ids[staleSource],'重命名',staleNew)
   await seed(root,staleSource,'替换文件并非原对象',100)
   let fresh;for(let i=0;i<90;i++){fresh=await findDoc(A,staleSource);if(fresh&&fresh.docId!==ids[staleSource])break;await tick(80)}
   assert.ok(fresh&&fresh.docId!==ids[staleSource],'catalog did not detect replacement')
   const old=await findDoc(A,staleNew);assert.equal(old.docId,ids[staleSource]);const newHash=await sha(staleSource)
   const feed={oldId:old.docId,replacementId:fresh.docId,originalHash:initialHashes[staleSource],replacementHash:newHash}
   if(await dialog(A).isVisible()){
     await snap(A,'stale-copy-before-submit');const input=dialog(A).getByRole('textbox');await input.fill(copyTarget);await input.press('Enter')
     for(let i=0;i<90;i++){if(await exists(copyTarget)||await dialog(A).locator('.file-error').count()||!(await dialog(A).isVisible()))break;await tick(70)}
   }
   feed.copied=await exists(copyTarget);if(feed.copied)feed.copyHash=await sha(copyTarget)
   feed.dialog=await dialog(A).isVisible();feed.originalUnchanged=await sha(staleNew)===initialHashes[staleSource];feed.replacementUnchanged=await sha(staleSource)===newHash
   report.staleCopy=feed;await snap(A,'stale-copy-after-submit');assert.equal(feed.originalUnchanged&&feed.replacementUnchanged,true)
   assert.equal(feed.copied,false,'a stale form must not create any copy: '+JSON.stringify(feed))
   assert.equal(feed.dialog,true);assert.match(await dialog(A).locator('.file-error').textContent(),/文档位置已变化|原位置已被其他文件占用/)
   await dismiss(A)
   await action(A,fresh.docId,'复制文档','明确选择的副本.md')
   assert.equal(await sha('明确选择的副本.md'),newHash)
   await dismiss(A);return feed
 })
 for(const c of staleCases)await check(c.label+'：通知延迟和已同步时均拒绝旧对象；用户重新选择后正常执行',async()=>{
   await dismiss(A);await dismiss(B);await expandTrees(A);const initial=await locateRow(A,ids[c.source]);await initial.press('Shift+F10');await menu(A).getByRole('menuitem',{name:c.label,exact:true}).press('Enter');await dialog(A).waitFor()
   const interactions=[]
   const watch=req=>{if(req.method()==='POST'&&new URL(req.url()).pathname==='/api/library/files')interactions.push(req.postDataJSON())}
   const submit=async()=>{
     assert.equal(await dialog(A).isVisible(),true)
     if(c.target!==undefined){const input=dialog(A).getByRole('textbox');await input.fill(c.target);await input.press('Enter')}
     else await dialog(A).getByRole('button',{name:c.label,exact:true}).click()
     await dialog(A).locator('.file-error').waitFor();assert.match(await dialog(A).locator('.file-error').textContent(),/文档位置已变化|原位置已被其他文件占用/)
   }
   A.on('request',watch)
   try{
     await holdCatalog()
     await action(B,ids[c.source],'重命名',c.moved)
     await seed(root,c.source,'新对象 '+c.action,100)
     let fresh;for(let i=0;i<90;i++){fresh=await findDoc(A,c.source);if(fresh&&fresh.docId!==ids[c.source])break;await tick(80)}
     assert.ok(fresh&&fresh.docId!==ids[c.source]);assert.equal((await findDoc(A,c.moved)).docId,ids[c.source])
     // Independent GET of the server catalog does not mean this page is current.
     // First confirm the stale visible row and at least one held native event.
     await A.waitForFunction(()=>window.__qaCatalogDelay.count()>0)
     const heldEvents=await A.evaluate(()=>window.__qaCatalogDelay.count())
     assert.ok((await initial.getAttribute('title')).startsWith(docPath(c.source)+' '),'stale UI retains old path before notification')
     assert.equal(await fileRow(A,fresh.docId).count(),0,'replacement has not reached the client')
     const replacement=await sha(c.source)
     const reject=A.waitForResponse(res=>res.request().method()==='POST'&&new URL(res.url()).pathname==='/api/library/files')
     const [,denied]=await Promise.all([submit(),reject])
     assert.equal(denied.status(),409);assert.equal((await denied.json()).code,'SOURCE_CHANGED')
     assert.equal(interactions.length,1,'only one mutation attempted while catalog notification is delayed')
     assert.equal(interactions[0].expectedDocId,ids[c.source])
     assert.equal(await sha(c.source),replacement);assert.equal(await sha(c.moved),initialHashes[c.source])
     if(c.target)assert.equal(await exists(c.target),false)
     await resumeCatalog()
     // Retrying the same stale form AFTER the client renders the replacement
     // must not issue another POST. Wait for the actual tree row, not just GET.
     const replacementRow=await locateRow(A,fresh.docId)
     assert.ok((await replacementRow.getAttribute('title')).startsWith(docPath(c.source)+' '),'rendered replacement identity at original path')
     await submit();await A.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
     assert.equal(interactions.length,1,'stale form must not post after the client observes another identity')
     assert.equal(await sha(c.source),replacement);assert.equal(await sha(c.moved),initialHashes[c.source])
     if(c.target)assert.equal(await exists(c.target),false)
     await snap(A,'rejected-stale-'+c.action)
     await dismiss(A)
     await action(A,fresh.docId,c.label,c.target)
     assert.equal(await exists(c.source),false)
     assert.equal(await sha(c.moved),initialHashes[c.source])
     assert.equal(interactions.length,2,'the new intentional click submits exactly once')
     assert.equal(interactions[1].expectedDocId,fresh.docId)
     if(c.target){assert.equal(await sha(c.target),replacement);assert.equal((await findDoc(A,c.target)).docId,fresh.docId)}
     else {
       await b(A,'设置').click();await dialog(A).getByRole('tab',{name:'存储与维护',exact:true}).click();await dialog(A).getByRole('button',{name:'回收站',exact:true}).click()
       await dialog(A).getByRole('button',{name:'还原',exact:true}).click();await dialog(A).getByText('回收站为空',{exact:true}).waitFor()
       assert.equal(await sha(c.source),replacement);assert.equal((await findDoc(A,c.source)).docId,fresh.docId);await dismiss(A)
     }
     return {priorIdentity:ids[c.source],chosenIdentity:fresh.docId,heldEvents,delayedResponse:409,afterClientSyncPosts:0,previousOriginalUntouched:true,intentionalOperationVerified:true}
   }finally{await resumeCatalog();A.off('request',watch)}
 })

 await check('延迟的快搜读取不抢夺随后用户已经选择的标签',async()=>{
   await dismiss(A);await open(A,home)
   let started;const seen=new Promise(r=>started=r), hold=new Promise(r=>releaseRead=r);const slow=ids['慢查询.md'];const url=svc.origin+'/api/docs/'+slow
   const handler=async route=>{started();await hold;await route.continue()}
   await A.route(u=>u.href===url,handler)
   try{
     await search(A,docPath('慢查询.md'));await combo(A).press('Enter')
     await Promise.race([seen,tick(3500).then(()=>{throw Error('no slow request')})])
     await A.locator('.tab .tab-name[title="'+docPath(path2)+'"]').click();await expectCurrent(A,docPath(path2))
     const got=A.waitForResponse(x=>x.url()===url&&x.status()===200);releaseRead();await got;await A.waitForTimeout(350);assert.equal(await current(A),docPath(path2));assert.equal(await A.locator('.tab .tab-name[title="'+docPath('慢查询.md')+'"]').count(),0)
     return {chosen:await current(A)}
   }finally{releaseRead?.();releaseRead=undefined;await A.unroute(u=>u.href===url,handler)}
 })
 if(process.platform==='win32')await check('隔离路径即使显示为同一字形，展开后也能用码点区分',async()=>{
   await dismiss(A)
   for(const [file,body] of [['K.md','Latin K original'],['K.md','Kelvin original']])
     await fs.writeFile(path.join(root,file),body,{flag:'wx'})
   const notice=A.locator('.path-conflict-notice'),summary=notice.locator('summary')
   await summary.waitFor({timeout:12000});await summary.click()
   const rows=notice.locator('.conflict-path');await rows.first().waitFor()
   for(const [file,code] of [['K.md','U+004B'],['K.md','U+212A']]){
     const label=await rows.evaluateAll((els,p)=>els.find(e=>e.firstElementChild?.textContent===p)?.innerText,'工作区/'+file)
     assert.ok(label?.includes(code),file+' must expose its distinct visible code point')
   }
   await summary.press('Enter');assert.equal(await notice.locator('details').getAttribute('open'),null)
   return {paths:2,distinctVisible:true}
 })
 await check('源文件保持原字节，访客根未改，无页面异常/外网请求',async()=>{
   for(const n of [home,path1,path2,'慢查询.md','另一个文件.md'])assert.equal(await sha(n),initialHashes[n])
   assert.equal(await sha('新位置/候选.md'),initialHashes[one]);assert.equal(await sha(renameTarget),initialHashes[renameSource]);assert.equal(await sha(staleNew),initialHashes[staleSource]);for(const c of staleCases)assert.equal(await sha(c.moved),initialHashes[c.source]);assert.equal(hash(await fs.readFile(path.join(ref,pathRef))),refHash);assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);return {originals:12}
 })
}finally{
 releaseRead?.();for(const c of [C1,C2])if(c)await c.close().catch(()=>{})
 if(browser){report.cleanup.browserContexts=browser.contexts().length;await browser.close();report.cleanup.browserClosed=!browser.isConnected()}
 await svc?.close();report.cleanup.portFree=port===undefined||await waitPort(port)===port
 process.chdir(candidate);assertPath();assert.ok(path.basename(base).startsWith('lmd-nav-new-round-'));await fs.rm(base,{recursive:true,force:true,maxRetries:4});report.cleanup.fixtureRemoved=true
 if(out)await fs.writeFile(path.join(out,'navigation.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({cases:report.cases.map(x=>[x.name,x.ok,x.error]),cleanup:report.cleanup}))
}
assert.ok(report.cases.every(c=>c.ok),'failed assertion(s), classify evidence in navigation.json')
