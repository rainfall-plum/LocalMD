// Real Windows Chrome: lease/iframe focus handoff in both persistence modes.
// Separate synthetic documents and browser contexts; actual lease responses.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig} from './frontend-release-evidence.mjs'
const base=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(base,'lmd-takeover-modes-')),notes=path.join(tmp,'notes')
const text=name=>'# '+name+'\n\nOriginal.\n',bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),file=n=>path.join(notes,n+'.md')
const report={chrome:'',groups:[],errors:[],outside:[],lease:[],writes:[],cleanup:{}}
let svc,browser,port,release
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),bind=p=>new Promise((ok,bad)=>{const s=net.createServer().once('error',bad);s.listen(p||0,'127.0.0.1',()=>{const n=s.address().port;s.close(e=>e?bad(e):ok(n))})})
async function wait(fn,label,ms=12000){const end=Date.now()+ms;do{const r=await fn();if(r)return r;await sleep(40)}while(Date.now()<end);assert.fail(label)}
const gate=()=>{let open;const promise=new Promise(r=>open=r);return{open,promise}}
const pass=(name,evidence)=>{report.groups.push({name,...evidence});console.log('PASS',name,JSON.stringify(evidence))}
try{
 await fs.mkdir(notes);for(const name of ['Draft-owner','Direct-owner'])await fs.writeFile(file(name),bytes(text(name)))
 port=await bind();assert(![17680,18680].includes(port));const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual',draftDelayMs:160,draftMaxWaitMs:500},ui:{mode:'sv'}});cfg.scan.settleMs=150;cfg.scan.openCheckSeconds=1
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port});browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 for(const [name,mode,viewport] of [['Draft-owner','草稿模式',{width:390,height:844}],['Direct-owner','直写模式',{width:1366,height:768}]]){
  const ctx=await browser.newContext({viewport,locale:'zh-CN',serviceWorkers:'block'}),owner=await ctx.newPage(),pairs=new Map(),localLease=[],localWrites=[]
  try{
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.outside.push(new URL(r.request().url()).origin);return r.abort()})
   await ctx.addInitScript(()=>{window.__takeoverClicks=[];for(const type of ['pointerdown','pointerup','click'])document.addEventListener(type,e=>{const n=e.target instanceof Element?e.target.closest('button'):null;if(!n)return;const label=(n.getAttribute('aria-label')||n.textContent||'').trim();if(/接管|取消|版本历史|查看草稿|查看恢复副本/.test(label))window.__takeoverClicks.push({type,label,trust:e.isTrusted,at:Date.now(),coords:[e.clientX,e.clientY],focused:document.hasFocus()})},true)})
   const watch=(p,tag)=>{p.setDefaultTimeout(12000);p.on('pageerror',e=>report.errors.push(e.message));p.on('request',q=>{const u=new URL(q.url());if(u.origin!==svc.origin)return;let d;try{d=q.postDataJSON()}catch{};if(u.pathname.endsWith('/lease')&&q.method()==='POST'){const row={name,tag,action:d?.action,status:null};localLease.push(row);report.lease.push(row);pairs.set(q,row)}else if(u.pathname.endsWith('/content')&&q.method()==='PUT'){const row={name,tag,status:null,text:d?.text};localWrites.push(row);report.writes.push(row);pairs.set(q,row)}});p.on('response',r=>{const row=pairs.get(r.request());if(row)row.status=r.status()})}
   const b=(p,n)=>p.getByRole('button',{name:n,exact:true}),area=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible'),dlg=(p,n)=>p.getByRole('dialog',{name:n,exact:true}),crumb=p=>p.locator('.breadcrumb [aria-current=page]')
   const get=async(p,u)=>{const r=await p.request.get(svc.origin+u);try{assert.equal(r.status(),200);return await r.json()}finally{await r.dispose()}}
   watch(owner,'owner');await owner.goto(svc.ticket());await crumb(owner).waitFor();const docs=(await get(owner,'/api/catalog')).docs,id=docs.find(d=>d.path===name+'.md').docId
   if(!(await crumb(owner).textContent().catch(()=>''))?.includes(name+'.md')){await owner.keyboard.press('Control+k');const search=owner.getByRole('combobox',{name:'搜索文件'});await search.fill(name+'.md');await owner.getByRole('option').filter({hasText:name+'.md'}).first().click()}
   await crumb(owner).filter({hasText:name+'.md'}).waitFor();await wait(()=>area(owner).isEditable(),'owner edit lease')
   if(mode==='直写模式'){if(await b(owner,'设置').isVisible())await b(owner,'设置').click();else{await b(owner,'更多').click();await owner.getByRole('menuitem',{name:'设置',exact:true}).click()}const settings=dlg(owner,'设置');await settings.getByRole('tab',{name:'编辑与保存',exact:true}).click();await settings.getByRole('radio',{name:mode,exact:true}).click();await wait(async()=>await settings.getByRole('radio',{name:mode,exact:true}).isChecked().catch(()=>false),'actual clean mode switch');await owner.keyboard.press('Escape');await settings.waitFor({state:'hidden'});await wait(()=>area(owner).isEditable(),'direct owner lease')}
   assert.equal(await owner.locator('.document-bar').getAttribute('data-save-mode'),mode==='直写模式'?'direct':'draft');assert.equal(await area(owner).inputValue(),text(name));await area(owner).click();await area(owner).press('Control+End');await owner.keyboard.insertText('OWNER RECOVERY CONTENT');const changed=await area(owner).inputValue();assert.equal(changed,text(name)+'OWNER RECOVERY CONTENT')
   const kind=mode==='直写模式'?'recovery':'draft',draft=await wait(async()=>(await get(owner,'/api/docs/'+id)).drafts.find(d=>(d.kind??'draft')===kind&&d.text===changed),'real persistence checkpoint before takeover',25000)
   assert.deepEqual(await fs.readFile(file(name)),bytes(text(name)));assert.equal(localWrites.length,0)
   const other=await ctx.newPage();watch(other,'peer');await other.goto(svc.origin+'/?doc='+id);await other.bringToFront();await crumb(other).filter({hasText:name+'.md'}).waitFor();assert.equal(await other.locator('.document-bar').getAttribute('data-save-mode'),mode==='直写模式'?'direct':'draft')
   const frame=other.frameLocator('iframe.lmd-editor'),claim=frame.getByRole('button',{name:'接管编辑',exact:true}),review=dlg(other,'接管编辑权')
   await claim.waitFor();assert.ok(await claim.isEnabled());assert.equal(await area(other).isEditable(),false);assert.ok(localLease.some(l=>l.tag==='peer'&&l.action==='acquire'&&l.status===423),'visible takeover must correspond to actual foreign lease 423')
   const observedFocus=[]
   const enter=async()=>{await claim.click();await review.waitFor();const state=await review.evaluate(async e=>{const inspect=()=>({open:e.open,modal:e.matches(':modal'),inside:e.contains(document.activeElement),target:document.activeElement?.tagName,focus:document.hasFocus()});const immediate=inspect();await new Promise(r=>requestAnimationFrame(r));return {immediate,firstFrame:inspect()}});observedFocus.push(state);console.log('TAKEOVER_FOCUS_SAMPLE',name,JSON.stringify(state));assert.ok(state.firstFrame.open&&state.firstFrame.modal&&state.firstFrame.inside,'native dialog lacked focus at first paint')}
   const returned=async()=>{await review.waitFor({state:'hidden'});await other.waitForFunction(()=>document.activeElement?.matches('iframe.lmd-editor'));await claim.and(frame.locator(':focus')).waitFor({timeout:2500})}
   await enter();await other.keyboard.press('Shift+Tab');assert.ok(await b(review,'确认接管').evaluate(e=>e===document.activeElement));await other.keyboard.press('Escape');await returned()
   await other.keyboard.press('Enter');await review.waitFor();for(let i=0;i<8;i++){await other.keyboard.press('Tab');assert.ok(await review.evaluate(e=>e.contains(document.activeElement)),'native focus escaped during keyboard traversal')}await other.mouse.click(2,2);assert.ok(await review.isVisible(),'unsafe modal backdrop must not imply takeover');await b(review,'取消').click();await returned()
   assert.equal(localLease.filter(l=>l.action==='takeover').length,0);assert.equal(await area(other).isEditable(),false);assert.ok(await area(owner).isEditable())
   await b(other,'版本历史').click();const history=dlg(other,'版本历史');await history.waitFor();await other.keyboard.press('Escape');await history.waitFor({state:'hidden'});assert.ok(await b(other,'版本历史').evaluate(e=>e===document.activeElement))
   // Different real response ordering on the direct-mode round: the server
   // may transfer authority before the peer receives the successful response.
   let heldResponse,routeError
   if(mode==='直写模式'){const h=gate();release=h.open;await other.route(u=>u.pathname==='/api/docs/'+id+'/lease',async route=>{if(route.request().method()!=='POST'||route.request().postDataJSON()?.action!=='takeover')return route.continue();let r;try{r=await route.fetch();assert.equal(r.status(),200);heldResponse=r.status();await h.promise;await route.fulfill({response:r})}catch(e){routeError=e;await route.abort().catch(()=>{})}finally{await r?.dispose()}})}
   await enter();await b(review,'确认接管').click();if(mode==='直写模式'){await wait(()=>{if(routeError)throw routeError;return heldResponse===200},'real server transfer response');assert.equal(await area(other).isEditable(),false,'peer must not edit before actual grant receipt');release();release=undefined}
   await review.waitFor({state:'hidden'});await wait(()=>area(other).isEditable(),'confirmed peer writable');await wait(async()=>!(await area(owner).isEditable()),'previous owner read-only');assert.equal(localLease.filter(l=>l.tag==='peer'&&l.action==='takeover'&&l.status===200).length,1)
   assert.deepEqual(await fs.readFile(file(name)),bytes(text(name)));assert.equal(localWrites.length,0)
   const traces=await Promise.all(other.frames().map(f=>f.evaluate(()=>({host:self===top,clicks:window.__takeoverClicks??[]}))))
   assert.ok(traces.some(f=>!f.host&&f.clicks.some(e=>e.type==='click'&&e.label==='接管编辑'&&e.trust)),'child trusted click not recorded');assert.ok(traces.some(f=>f.host&&f.clicks.some(e=>e.type==='click'&&e.label==='确认接管'&&e.trust)),'host trusted confirm click not recorded')
   const banner=kind==='draft'?'查看草稿':'查看恢复副本',title=kind==='draft'?'恢复草稿':'恢复副本';await b(other,banner).click();const copies=dlg(other,title);await copies.waitFor();assert.ok(await b(copies,'恢复到编辑区').isEnabled());await b(copies,'恢复到编辑区').click();await copies.waitFor({state:'hidden'});await wait(async()=>await area(other).inputValue()===changed,'recover exact persisted owner edit');assert.deepEqual(await fs.readFile(file(name)),bytes(text(name)))
   const saved=other.locator('button.save-state');await area(other).focus();await other.keyboard.press('Control+s');await wait(()=>localWrites.some(w=>w.tag==='peer'&&w.status===200),'confirmed original write HTTP');let finalState;try{await wait(async()=>{finalState={text:await saved.innerText(),aria:await saved.getAttribute('aria-label'),enabled:await saved.isEnabled(),editable:await area(other).isEditable()};return !finalState.enabled&&finalState.editable&&/^保存原文件：(已写入原文件|已同步)/.test(finalState.aria??'')},'acknowledged original final UI state')}catch(e){console.log('SAVE_STATE_DIAGNOSTIC',name,JSON.stringify({finalState,actualDisk:(await fs.readFile(file(name))).toString('utf8'),server:await get(other,'/api/docs/'+id),history:await get(other,'/api/docs/'+id+'/history'),banner:await other.locator('.banner').allTextContents(),lease:localLease}));throw e};console.log('SAVE_STATE_DIAGNOSTIC',name,JSON.stringify(finalState));assert.equal(localWrites.length,1);assert.equal(localWrites[0].text,changed);assert.deepEqual(await fs.readFile(file(name)),bytes(changed));assert.equal((await get(other,'/api/docs/'+id)).text,changed);assert.equal((await get(other,'/api/docs/'+id+'/history')).length,1)
   pass(mode+' real takeover with cancellation/focus, exact grant receipt and persisted old edit',{viewport,kind,sourceSeq:draft.editSeq,peerLease:localLease.filter(l=>l.tag==='peer'),observedFocus,traces,finalState,realOriginalWrites:localWrites.length,heldGrant:mode==='直写模式'})
   await other.close();await owner.close()
  }finally{release?.();release=undefined;for(const p of ctx.pages())await p.unrouteAll({behavior:'wait'});await ctx.close()}
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.outside,[])
}catch(e){report.failure=String(e.stack);throw e}finally{
 if(browser){report.cleanup.contexts=browser.contexts().length;await browser.close();report.cleanup.browserClosed=!browser.isConnected()};await svc?.close();if(port)report.cleanup.portFree=await bind(port)===port;assert.equal(path.dirname(tmp),base);assert.ok(path.basename(tmp).startsWith('lmd-takeover-modes-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});report.cleanup.removed=true
 if(process.env.LMD_TAKEOVER_EVIDENCE)await fs.writeFile(process.env.LMD_TAKEOVER_EVIDENCE,JSON.stringify(report,null,2));console.log(JSON.stringify({groups:report.groups.length,errors:report.errors,outside:report.outside,cleanup:report.cleanup,failure:report.failure}))
}
