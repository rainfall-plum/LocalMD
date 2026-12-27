// Real Chrome integrated user workflow (not a seeded recovery fixture):
// draft -> retain -> direct save via search -> directory -> history -> confirm
// now-identical historical draft -> draft mode again. All data is disposable.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig} from './frontend-release-evidence.mjs'
const base=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(base,'lmd-persistence-crossflow-')),notes=path.join(tmp,'notes'),project=path.join(notes,'Project')
const A='# Alpha\n\nOriginal text.\n',B='# Beta\n\nUnique beta search marker.\n',insert='REVIEWED-DRAFT-SAME-CONTENT',bInsert='EDIT BEFORE DIRECTORY',C='# Added by external editor\n',bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const file=n=>path.join(project,n+'.md'),report={chrome:'',groups:[],errors:[],outside:[],requests:[],cleanup:{}}
let svc,browser,ctx,port
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),bind=p=>new Promise((ok,bad)=>{const s=net.createServer().once('error',bad);s.listen(p||0,'127.0.0.1',()=>{const n=s.address().port;s.close(e=>e?bad(e):ok(n))})})
async function wait(fn,label,ms=15000){const end=Date.now()+ms;do{const result=await fn();if(result)return result;await sleep(40)}while(Date.now()<end);assert.fail(label)}
const pass=(name,evidence={})=>{report.groups.push({name,...evidence});console.log('PASS',name,JSON.stringify(evidence))}
const sample=async n=>{const f=file(n),s=await fs.stat(f,{bigint:true});return {mtime:String(s.mtimeNs),ino:String(s.ino),bytes:(await fs.readFile(f)).toString('hex')}}
try{
 await fs.mkdir(project,{recursive:true});await fs.writeFile(file('Alpha'),bytes(A));await fs.writeFile(file('Beta'),bytes(B));await fs.utimes(file('Alpha'),new Date(),new Date(Date.now()+5000))
 const initialA=await sample('Alpha'),initialB=await sample('Beta')
 port=await bind(0);assert(![17680,18680].includes(port));const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual',draftDelayMs:160,draftMaxWaitMs:500},ui:{mode:'sv'}});cfg.scan.settleMs=150;cfg.scan.openCheckSeconds=1
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port});browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-sync','--disable-background-networking']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1366,height:768},locale:'zh-CN',serviceWorkers:'block'});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.outside.push(new URL(r.request().url()).origin);return r.abort()})
 const p=await ctx.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>report.errors.push(e.message))
 const pairs=new Map();p.on('request',q=>{const u=new URL(q.url());if(u.origin!==svc.origin||!u.pathname.startsWith('/api/'))return;let data;try{data=q.postDataJSON()}catch{};const row={method:q.method(),path:u.pathname,status:null,body:data&&Object.fromEntries(Object.entries(data).filter(([k])=>['text','branch','editSeq','baseRev','unchangedOnly','requestId','kind','action'].includes(k)))};report.requests.push(row);pairs.set(q,row)})
 p.on('response',r=>{const q=pairs.get(r.request());if(q)q.status=r.status()})
 const button=(n,scope=p)=>scope.getByRole('button',{name:n,exact:true}),dialog=n=>p.getByRole('dialog',{name:n,exact:true}),area=()=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible'),state=p.locator('button.save-state'),crumb=p.locator('.breadcrumb [aria-current=page]'),region=p.getByRole('region',{name:'目录页'}),settings=dialog('设置'),editorPanel=settings.getByRole('tabpanel',{name:'编辑与保存',exact:true}),radio=n=>settings.getByRole('radio',{name:n,exact:true})
 const get=async u=>{const r=await p.request.get(svc.origin+u);try{assert.equal(r.status(),200);return await r.json()}finally{await r.dispose()}}
 const url=id=>'/api/docs/'+id,snapshot=id=>get(url(id)),history=id=>get(url(id)+'/history'),puts=(id,mark=0)=>report.requests.slice(mark).filter(r=>r.path===url(id)+'/content'&&r.method==='PUT')
 const openSettings=async()=>{await button('设置').click();await settings.getByRole('tab',{name:'编辑与保存',exact:true}).click();await editorPanel.waitFor();return editorPanel.getAttribute('id')}
 const closeSettings=async()=>{await p.keyboard.press('Escape');await settings.waitFor({state:'hidden'})}
 const verifySettings=async(name,id)=>{await wait(async()=>await settings.isVisible()&&await radio(name).isChecked().catch(()=>false)&&await radio(name).evaluate(e=>e===document.activeElement),'settings returned to original category/selection');assert.equal(await editorPanel.getAttribute('id'),id);const widths=await settings.locator('[data-setting=persistenceMode] label').evaluateAll(ls=>ls.map(e=>e.getBoundingClientRect().width));assert.equal(widths.length,2);assert(Math.abs(widths[0]-widths[1])<=1);const help=await settings.locator('[data-setting=saveTrigger] .settings-support').innerText();assert.match(help,name==='直写模式'?/恢复副本/:/独立草稿/)}
 const ready=async n=>{await crumb.filter({hasText:n+'.md'}).waitFor();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await wait(()=>area().isEditable(),'edit lease '+n)}
 const append=async marker=>{await area().click();await area().press('Control+End');await p.keyboard.insertText(marker);await wait(async()=>(await area().inputValue()).includes(marker),'editor input');return area().inputValue()}
 await p.goto(svc.ticket());await ready('Alpha');const catalog=(await get('/api/catalog')).docs,aid=catalog.find(d=>d.path==='Project/Alpha.md').docId,bid=catalog.find(d=>d.path==='Project/Beta.md').docId
 assert.equal(await area().inputValue(),A)
 const updatedA=await append(insert);assert.equal(updatedA,A+insert)
 const liveDraft=await wait(async()=>(await snapshot(aid)).drafts.find(d=>d.text===updatedA&&d.kind!=='recovery'),'ordinary persisted draft')
 assert.deepEqual(await sample('Alpha'),initialA);assert.equal(puts(aid).length,0)
 const panelId=await openSettings();assert.ok(await radio('草稿模式').isChecked());await radio('手动').click();await radio('直写模式').click()
 const review=dialog('切换保存模式');await review.waitFor();await wait(()=>review.getByRole('radio',{name:'保留草稿',exact:true}).isChecked(),'retain real draft choice');await button('确认切换',review).click();await review.waitFor({state:'hidden'});await verifySettings('直写模式',panelId);await closeSettings();await ready('Alpha')
 assert.equal(await area().inputValue(),A);assert.deepEqual(await sample('Alpha'),initialA);assert.equal(puts(aid).length,0);const retained=(await snapshot(aid)).drafts.find(d=>d.branch===liveDraft.branch);assert(retained&&retained.text===updatedA);const mark=report.requests.length
 pass('actual draft retained on settings migration, original unchanged, same category and selected focus')
 assert.equal(await append(insert),updatedA)
 await p.keyboard.press('Control+Shift+F');const search=dialog('全文搜索');await search.waitFor();await button('分屏预览',search).click();const query='Unique beta search marker',input=search.getByRole('textbox',{name:'搜索正文'});await input.fill(query)
 if(await button('输入即搜',search).getAttribute('aria-pressed')==='false')await button('搜索',search).click()
 const hit=search.getByRole('button',{name:/Beta\.md，/});await hit.waitFor();let refused=0;const matcher='**/api/docs/'+aid+'/content';const reject=async r=>{if(r.request().method()==='PUT'){refused++;return r.fulfill({status:403,contentType:'application/json',body:JSON.stringify({code:'READ_ONLY',message:'合成测试：写入暂时被拒绝'})})}await r.continue()}
 await p.route(matcher,reject);await hit.click();await search.getByText(/搜索结果已保留/).waitFor();assert.equal(refused,1);assert.equal(await input.inputValue(),query);assert.ok(await hit.isVisible());assert.ok((await crumb.textContent()).includes('Alpha.md'));assert.equal(await area().inputValue(),updatedA);assert.deepEqual(await sample('Alpha'),initialA)
 await p.unroute(matcher,reject);await hit.click();await search.waitFor({state:'hidden'});await ready('Beta');assert.equal(await area().inputValue(),B);assert.deepEqual(await fs.readFile(file('Alpha')),bytes(updatedA));assert.deepEqual(puts(aid,mark).map(x=>x.status),[403,200]);assert.equal(await p.locator('#localmd-open-tabs').count(),0)
 const histA=await history(aid);assert(histA.length>0);assert.equal((await get(url(aid)+'/history/'+histA[0].version)).text,A)
 assert.equal((await snapshot(aid)).drafts.find(d=>d.branch===retained.branch)?.text,updatedA)
 pass('direct search denies unsafe navigation with query retained, real retry commits exact same previous draft then opens next doc',{saveStatuses:[403,200],history:histA.length})
 const updatedB=await append(bInsert);assert.equal(updatedB,B+bInsert);const bMark=report.requests.length;await p.locator('.breadcrumb').getByRole('button',{name:'Project',exact:true}).click();await region.getByRole('heading',{name:'Project',exact:true}).waitFor();assert.equal(await p.locator('iframe.lmd-editor').count(),0);assert.deepEqual(await fs.readFile(file('Beta')),bytes(updatedB));assert.deepEqual(puts(bid,bMark).map(x=>x.status),[200]);assert.notDeepEqual(await sample('Beta'),initialB)
 const c=file('External');await fs.writeFile(c,bytes(C));const cSample=await sample('External');await region.getByRole('button',{name:'External.md',exact:true}).waitFor({timeout:20000})
 const directoryPanel=await openSettings();assert.ok(await radio('直写模式').isChecked());assert.ok(await radio('手动').isChecked());assert.equal(await editorPanel.getAttribute('id'),directoryPanel);await closeSettings();assert.ok(await region.getByRole('heading',{name:'Project',exact:true}).isVisible());assert.equal(await p.locator('iframe.lmd-editor').count(),0)
 pass('breadcrumb navigation commits B before read-only directory; live external file update and settings return preserve directory',{saveStatuses:[200],directoryExternal:true})
 await region.getByRole('button',{name:'Alpha.md',exact:true}).click();await ready('Alpha');assert.equal(await area().inputValue(),updatedA);const aBeforeReview=await sample('Alpha'),reviewStart=report.requests.length
 await button('版本历史').click();const historyDialog=dialog('版本历史');await historyDialog.waitFor();const historyRows=historyDialog.getByRole('group',{name:'版本列表'}).getByRole('button');await historyRows.first().waitFor();assert.equal(await historyRows.count(),histA.length);await button('恢复此版本',historyDialog).click();await button('确认写入原文件',historyDialog).waitFor();await p.keyboard.press('Escape');assert.ok(await button('恢复此版本',historyDialog).isVisible());await p.keyboard.press('Escape');await historyDialog.waitFor({state:'hidden'});assert.deepEqual(await sample('Alpha'),aBeforeReview);assert.equal(puts(aid,reviewStart).length,0)
 await button('查看草稿').click();const copies=dialog('恢复草稿');await copies.waitFor();assert.equal(await copies.getByRole('group',{name:'草稿列表'}).getByRole('button').count(),1);await copies.getByText('两个版本的内容相同。',{exact:true}).waitFor();await button('恢复到编辑区',copies).click();await copies.waitFor({state:'hidden'});await wait(()=>state.isEnabled(),'equal copy needs explicit confirm');assert.match(await state.innerText(),/待确认已恢复内容/);assert.equal(await area().inputValue(),updatedA);assert.equal((await snapshot(aid)).drafts.length,1)
 await state.click();await wait(async()=>puts(aid,reviewStart).some(q=>q.status===200)&&!(await state.isEnabled())&&(await state.innerText())==='已同步'&&(await snapshot(aid)).drafts.length===0,'selected equal historical draft acknowledged and cleaned');assert.equal(puts(aid,reviewStart).length,1);const clean=puts(aid,reviewStart)[0];assert.equal(clean.status,200);assert.equal(clean.body.branch,retained.branch);assert.equal(clean.body.editSeq,retained.editSeq);assert.equal(clean.body.unchangedOnly,true);assert.deepEqual(await sample('Alpha'),aBeforeReview);assert.deepEqual(await history(aid),histA)
 pass('history preview/confirmation cancel is read-only, actual equal retained draft has explicit cleanup without file or history modification')
 const reverse=await openSettings();await radio('草稿模式').click();await verifySettings('草稿模式',reverse);await closeSettings();await ready('Alpha');assert.equal(await area().inputValue(),updatedA);assert.deepEqual(await sample('External'),cSample);assert.deepEqual(await fs.readFile(file('Beta')),bytes(updatedB));assert.equal(puts(aid).length,3);assert.equal(puts(bid).length,1)
 assert.equal(report.requests.slice(mark).filter(q=>q.method==='PUT'&&q.path.includes('/drafts/')&&q.body?.kind!=='recovery').length,0,'direct hot path created ordinary draft')
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.outside,[]);pass('reverse clean switch leaves settings active and original content exact, no extra ordinary draft writes')
}catch(e){report.failure=String(e.stack);throw e}finally{
 await ctx?.close();if(browser){report.cleanup.contexts=browser.contexts().length;await browser.close();report.cleanup.browserClosed=!browser.isConnected()};await svc?.close();if(port)report.cleanup.portFree=await bind(port)===port;assert.equal(path.dirname(tmp),base);assert.ok(path.basename(tmp).startsWith('lmd-persistence-crossflow-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});report.cleanup.removed=true
 if(process.env.LOCALMD_PERSISTENCE_CROSS_EVIDENCE)await fs.writeFile(process.env.LOCALMD_PERSISTENCE_CROSS_EVIDENCE,JSON.stringify(report,null,2));console.log(JSON.stringify({groups:report.groups.length,errors:report.errors,outside:report.outside,http:report.requests.length,cleanup:report.cleanup,failure:report.failure}))
}
