// Real Windows Chrome: settings-origin folder receipts are presented once, and no restore loses keyboard focus.
// Everything is synthetic; controlled routes fault/hold catalog GETs, never substitute successful mutation POSTs.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,stat,rm,utimes} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {once} from 'node:events'
import {setTimeout as pause} from 'node:timers/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-settings-receipt-')),root=path.join(dir,'notes')
const original=Buffer.from('\ufeff# Existing original\r\n\r\n保留内容。\r\n'),retired=Buffer.from('\ufeff# 待还原\r\n')
const shots=process.env.LOCALMD_RECEIPT_SHOTS
const gate=()=>{let open;const promise=new Promise(r=>open=r);return {open,promise}}
const until=async(fn,ms=3000)=>{const end=Date.now()+ms;do{if(await fn())return true;await pause(25)}while(Date.now()<end);return false}
const frame=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
const portAt=async n=>{const s=net.createServer().listen(n,'127.0.0.1');try{await once(s,'listening');return s.address().port}finally{if(s.listening)await new Promise(r=>s.close(r))}}
const cases=[],errs=[],http=[],pending=[]
const check=(name,ok,detail)=>{cases.push({name,ok:!!ok,detail});if(!ok)console.error('FAILED '+name,detail??'')}
let srv,browser,port
try{
 await mkdir(root);await writeFile(path.join(root,'Original.md'),original);await writeFile(path.join(root,'Retired.md'),retired);await writeFile(path.join(root,'Retired-second.md'),retired);await utimes(path.join(root,'Original.md'),new Date(),new Date(Date.now()+1000))
 const origStat=await stat(path.join(root,'Original.md'),{bigint:true})
 const cfg=loadConfig('localmd.example.yaml');cfg.server.port=port=await portAt(0);cfg.roots=[{id:'notes',path:root,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.logging.enabled=cfg.plantuml.enabled=cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.ui.mode='sv';cfg.save.mode='manual'
 srv=await createServer(cfg);await srv.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
 for(const [w,h,theme] of [[1280,800,'light'],[1024,768,'dark'],[640,720,'light']]){
  const tag=w+'×'+h+' '+theme,ctx=await browser.newContext({viewport:{width:w,height:h},colorScheme:theme,locale:'zh-CN'})
  try{
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==srv.origin,r=>{errs.push('external request '+u.origin);return r.abort()})
   const p=await ctx.newPage();p.setDefaultTimeout(5500)
   p.on('pageerror',e=>errs.push(e.message))
   const requests=[]
   p.on('request',r=>{let url=new URL(r.url()).pathname;if(url.startsWith('/api/'))requests.push({m:r.method(),url,action:r.method()==='POST'&&url.endsWith('/library/files')?r.postDataJSON()?.action:undefined})})
   p.on('response',r=>{let url=new URL(r.url()).pathname;if(url.startsWith('/api/'))http.push({tag,url,m:r.request().method(),s:r.status()})})
   const b=(label,scope=p)=>scope.getByRole('button',{name:label,exact:true}),dlg=p.getByRole('dialog',{name:'设置',exact:true}),form=p.getByRole('dialog',{name:'新建文件夹',exact:true})
   const tab=n=>dlg.getByRole('tab',{name:n,exact:true}),panel=n=>dlg.getByRole('tabpanel',{name:n,exact:true})
   const inline=dlg.locator('.settings-footnote').filter({hasText:'新建文件夹成功'}),toast=p.locator('.workspace-toast'),outer=toast.filter({hasText:'新建文件夹成功'})
   const count=action=>requests.filter(r=>r.action===action).length
   const active=el=>el.evaluate(e=>document.activeElement===e)
   const focusInfo=()=>p.evaluate(()=>({tag:document.activeElement?.tagName,text:document.activeElement?.textContent?.slice(0,50),inside:!!document.activeElement?.closest('dialog[open]')}))
   const visibleInside=el=>el.evaluate(e=>{const r=e.getBoundingClientRect(),sc=e.closest('[role=tabpanel]').getBoundingClientRect();return r.left>=sc.left-1&&r.right<=sc.right+1&&r.top>=sc.top-1&&r.bottom<=sc.bottom+1})
   const snap=async(name)=>{if(shots){await mkdir(shots,{recursive:true});await p.screenshot({path:path.join(shots,w+'-'+theme+'-'+name+'.png'),animations:'disabled'})}}
   const openSettings=async()=>{if(await b('设置').isVisible())await b('设置').click();else{await b('更多').click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}await dlg.waitFor()}
   const create=async(name)=>{
    await b('新建文件夹',dlg).click();const field=form.getByRole('textbox',{name:'目标相对路径'});await field.fill(name);await field.press('Enter');await dlg.waitFor();await inline.waitFor()
    check(tag+' '+name+' focus returns to the actual initiating button',await active(b('新建文件夹',dlg)),await focusInfo())
    assert.ok((await stat(path.join(root,name))).isDirectory())
   }
   await p.goto(srv.ticket());await p.locator('.breadcrumb [aria-current=page]').waitFor()
   await p.waitForFunction(t=>document.documentElement.dataset.theme===t,theme)
   await openSettings();await tab('文档目录').click()
   let before=count('folder');await create('normal-'+w);await frame(p)
   check(tag+' healthy folder result has only one visible receipt',!(await outer.isVisible())&&await inline.isVisible(),{outerVisible:await outer.isVisible(),inline:await inline.isVisible()})
   check(tag+' healthy folder has exactly one POST',count('folder')===before+1)
   if(w===1280)await snap('normal')
   // Wait for the real catalog follow-up rather than starting a new action mid-commit.
   await tab('文档目录').click();await b('新建文档',dlg).click()
   const createDoc=p.getByRole('dialog',{name:'新建文档',exact:true});await createDoc.getByRole('textbox',{name:'目标相对路径'}).fill('never-'+w)
   const posts=count('create');await p.keyboard.press('Escape');await dlg.waitFor()
   check(tag+' cancel child restores action and makes no create POST',await active(b('新建文档',dlg))&&posts===count('create'))
   let fail=true,hold=false,getDuringHold=0;const held=gate(),arrived=gate();pending.push(held)
   const catalog=async r=>{if(fail)return r.fulfill({status:503,json:{message:'验收：目录暂不可用'}});if(hold){getDuringHold++;arrived.open();await held.promise};return r.continue()}
   await p.route('**/api/catalog',catalog)
   try{
    before=count('folder');await create('degraded-'+w)
    const retry=b('重试目录',dlg),focusTarget=b('新建文件夹',dlg);await retry.waitFor()
    check(tag+' failed-refresh receipt has only one visible presentation',!(await outer.isVisible())&&await inline.isVisible(),{outerVisible:await outer.isVisible(),inline:await inline.isVisible()})
    check(tag+' failed-refresh follow-up is real 503, folder already committed exactly once',count('folder')===before+1&&http.some(r=>r.tag===tag&&r.url==='/api/catalog'&&r.s===503))
    // The warning is in the actual visible panel, not buried beneath an inert backdrop.
    check(tag+' inline failure and retry fit the panel',await visibleInside(inline)&&await retry.evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}))
    await snap('degraded')
    // Keyboard category changes retain the live receipt; no loss of actionable feedback.
    await tab('文档目录').click();await p.keyboard.press('Home')
    await panel('外观').waitFor();check(tag+' Home goes to appearance with focus and does not suppress unrelated view',await active(tab('外观'))&&await outer.isVisible()&&!(await inline.isVisible()))
    const tabs=dlg.getByRole('tablist',{name:'设置分类',exact:true})
    assert.equal(await tabs.getAttribute('aria-orientation'),w>640?'vertical':'horizontal')
    assert.deepEqual(await tabs.getByRole('tab').allTextContents(),['外观','编辑区宽度','编辑与保存','工作区','文档目录','存储与维护','局域网与服务'])
    await p.keyboard.press(w>640?'ArrowDown':'ArrowRight')
    await panel('编辑区宽度').waitFor();check(tag+' directional focus reaches editor width first with receipt still available',await active(tab('编辑区宽度'))&&await tab('编辑区宽度').getAttribute('aria-selected')==='true'&&await outer.isVisible()&&!(await inline.isVisible()))
    await p.keyboard.press(w>640?'ArrowDown':'ArrowRight')
    await panel('编辑与保存').waitFor();check(tag+' directional focus reaches next category',await active(tab('编辑与保存')))
    await tab('文档目录').click();await retry.waitFor()
    check(tag+' returning to docs reactivates only inline receipt',await inline.isVisible()&&!(await outer.isVisible()))
    await p.keyboard.press('Escape');await dlg.waitFor({state:'hidden'})
    check(tag+' closing settings exposes persistent outer retry',await toast.getByRole('button',{name:'重试目录',exact:true}).isVisible())
    // Reopen a new dialog: its unrelated initial view must not hide the old receipt.
    await openSettings();check(tag+' new settings session does not suppress old receipt',await outer.isVisible()&&!(await inline.isVisible()))
    await p.keyboard.press('Escape');await dlg.waitFor({state:'hidden'})
    // Start a fresh operation, retry from within the dialog, and verify user navigation is not stolen.
    await openSettings();await tab('文档目录').click();before=count('folder');await create('retry-'+w);await retry.waitFor()
    fail=false;hold=true;const rr=retry.boundingBox();await retry.click()
    await Promise.race([arrived.promise,pause(5500).then(()=>{throw Error('missing GET retry')})])
    await b('正在刷新…',dlg).waitFor()
    const coords=await rr;if(coords)await p.mouse.click(coords.x+coords.width/2,coords.y+coords.height/2)
    const pendingGet=getDuringHold
    check(tag+' pending retry moves focus to stable initiating action',await active(focusTarget),await focusInfo())
    await tab('外观').click();await frame(p)
    check(tag+' while retry pending, unrelated category remains usable',await active(tab('外观'))&&await outer.isVisible())
    const response=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/catalog'&&r.status()===200);hold=false;held.open();await response
    check(tag+' GET-only retry does not repeat mutation, selection unchanged and old failure clears',await until(async()=>!(await outer.isVisible()))&&count('folder')===before+1&&await active(tab('外观')),{pendingGet,getDuringHold})
   }finally{held.open();await p.unroute('**/api/catalog',catalog)}
   await p.keyboard.press('Escape');await dlg.waitFor({state:'hidden'})
   if(w===1280){
    // Actual file tree right click opens the normal trash confirmation, no direct seeding API.
    const rootRow=p.locator('.tree-body [data-menu-folder="notes"]')
    if(await rootRow.getAttribute('aria-expanded')!=='true')await rootRow.click()
    await p.locator('.tree-body [data-menu-doc]').filter({hasText:'Retired.md'}).press('Shift+F10')
    await p.getByRole('menuitem',{name:'移到回收站',exact:true}).click()
    const trashDlg=p.getByRole('dialog',{name:'移到回收站',exact:true});await b('移到回收站',trashDlg).click();await trashDlg.waitFor({state:'hidden'})
    await assert.rejects(readFile(path.join(root,'Retired.md')),{code:'ENOENT'})
    await openSettings();await tab('存储与维护').click();await b('回收站',dlg).click()
    const restore=dlg.getByRole('button',{name:'还原',exact:true})
    await restore.waitFor();const reveal=gate(),got=gate(),replied=gate();pending.push(reveal)
    let committed=false
    const files=async r=>{if(r.request().method()!=='POST'||r.request().postDataJSON().action!=='restore')return r.continue();const res=await r.fetch();try{assert.equal(res.status(),200);committed=true;await r.fulfill({response:res});}finally{await res.dispose()}}
    const cats=async r=>{if(committed){got.open();await reveal.promise;}await r.continue();if(committed)replied.open()}
    await p.route('**/api/library/files',files);await p.route('**/api/catalog',cats)
    try{
     const n=count('restore');await restore.click();await Promise.race([got.promise,pause(5500).then(()=>{throw Error('restore did not refresh directory')})])
     await dlg.getByText('回收站为空',{exact:true}).waitFor();await frame(p)
     const pendingFocus=await focusInfo();check('restore: successful row removal keeps keyboard focus inside current dialog before delayed refresh',pendingFocus.inside&&await active(b('返回存储与维护',dlg)),pendingFocus)
     await p.keyboard.press('Escape');check('restore: pending catalog cannot dismiss the busy dialog',await dlg.isVisible())
     const backBox=await b('返回存储与维护',dlg).boundingBox();await p.mouse.click(backBox.x+backBox.width/2,backBox.y+backBox.height/2);check('restore: a pending return control is non-activatable despite retaining focus',await b('返回存储与维护',dlg).isDisabled()&&await dlg.getByText('回收站为空',{exact:true}).isVisible())
     check('restore: already committed exactly once and retained original bytes while catalog is delayed',count('restore')===n+1&&(await readFile(path.join(root,'Retired.md'))).equals(retired))
     reveal.open();await replied.promise;await b('返回存储与维护',dlg).and(dlg.locator(':enabled')).waitFor();await frame(p)
     const focus=await focusInfo();check('restore: focus remains inside dialog after delayed refresh',focus.inside,focus)
     await snap('restored')
     await p.keyboard.press('Tab');check('restore: Tab reaches a visible control after row removal',(await focusInfo()).inside,await focusInfo())
     await p.keyboard.press('Escape');await dlg.waitFor({state:'hidden'});check('restore: Esc closes after committed catalog settled',true)
    }finally{reveal.open();await p.unroute('**/api/library/files',files);await p.unroute('**/api/catalog',cats)}
    // The focus fallback must not override a real user choice while the POST is still in flight.
    await p.locator('.tree-body [data-menu-doc]').filter({hasText:'Retired-second.md'}).press('Shift+F10')
    await p.getByRole('menuitem',{name:'移到回收站',exact:true}).click()
    await b('移到回收站',trashDlg).click();await trashDlg.waitFor({state:'hidden'})
    await openSettings();await tab('存储与维护').click();await b('回收站',dlg).click();await restore.waitFor()
    const postHeld=gate(),postReady=gate();pending.push(postHeld)
    const holdPost=async r=>{if(r.request().method()!=='POST'||r.request().postDataJSON().action!=='restore')return r.continue();const res=await r.fetch();try{assert.equal(res.status(),200);postReady.open();await postHeld.promise;await r.fulfill({response:res})}finally{await res.dispose()}}
    await p.route('**/api/library/files',holdPost)
    try{
     const n=count('restore');await restore.click();await Promise.race([postReady.promise,pause(5500).then(()=>{throw Error('restore POST not committed')})])
     await tab('存储与维护').click();assert.ok(await active(tab('存储与维护')))
     postHeld.open();await dlg.getByText('回收站为空',{exact:true}).waitFor();await b('返回存储与维护',dlg).and(dlg.locator(':enabled')).waitFor();await frame(p)
     check('restore: no focus theft when user deliberately navigated away during delayed POST',await active(tab('存储与维护')),await focusInfo())
     check('restore: second committed restore retains exact original bytes and exactly one POST',count('restore')===n+1&&(await readFile(path.join(root,'Retired-second.md'))).equals(retired))
     await p.keyboard.press('Escape');await dlg.waitFor({state:'hidden'})
    }finally{postHeld.open();await p.unroute('**/api/library/files',holdPost)}

   }
  }finally{await ctx.close()}
 }
 assert.deepEqual(await readFile(path.join(root,'Original.md')),original);assert.equal((await stat(path.join(root,'Original.md'),{bigint:true})).mtimeNs,origStat.mtimeNs)
 assert.deepEqual(errs,[]);assert.equal(http.filter(r=>r.m==='PUT'&&r.url.endsWith('/content')).length,0)
 console.log(JSON.stringify({browser:browser.version(),cases,http: http.length,pageErrors:errs,originalPreserved:true,port}))
 assert.deepEqual(cases.filter(c=>!c.ok).map(c=>c.name),[],'visible receipts and stable keyboard focus')
}finally{pending.forEach(x=>x.open());await browser?.close();await srv?.close();if(port)assert.equal(await portAt(port),port);assert.equal(path.dirname(dir),path.resolve(tmpdir()));assert.ok(path.basename(dir).startsWith('LocalMD-settings-receipt-'));await rm(dir,{recursive:true,force:true,maxRetries:4})}
