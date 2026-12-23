// Windows Chrome. All data, config, IPC keys and profiles come from a new temporary root.
// Usage: $env:LOCALMD_STAGED_ROOT='<isolated npm run build>'; node tests/control-audit.mjs before|after [zoom] [width]
import {chromium} from 'playwright'
import {mkdtemp,mkdir,readFile,writeFile,rm,utimes,realpath,unlink} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {gzipSync} from 'node:zlib'
import {parse,stringify} from 'yaml'
import sharp from 'sharp'
import {measure} from './control-audit-measure.mjs'
import {checkStates} from './control-audit-states.mjs'
import {auditAssets,auditCells,auditProblems,auditStates,cellKey,cleanupAudit,drawerNA,sidebarNA,stopAuditChild} from './control-audit-runner.mjs'
const repo=fileURLToPath(new URL('../',import.meta.url)), stage=process.env.LOCALMD_STAGED_ROOT
if(!stage||path.resolve(stage)===path.resolve(repo))throw Error('Isolated build required; do not run tests against production.')
const phase=process.argv[2];if(!['before','after'].includes(phase))throw Error('use before/after')
const extra=process.env.LOCALMD_CONTROL_EXTRA==='1';const out=path.join(repo,'docs','controls-audit',(extra?'extra-':'')+phase),slug=(s)=>s.replace(/[^a-zA-Z0-9-]/g,'_')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const states=auditStates(extra),cells=auditCells(process.argv[3],process.argv[4])
const staged=await realpath(stage)
if(staged===await realpath(repo))throw Error('Isolated build required; do not run tests against production.')
const assets=auditAssets(await readFile(path.join(staged,'dist','web','index.html'),'utf8'))
const editorSHA=(await readFile(path.join(staged,'dist','web','editor.sha256'),'utf8')).trim()
async function cell(spec){
 const {w,h,z}=spec,key=cellKey(spec),dir=path.join(out,key),indexFile=path.join(dir,'index.json');await mkdir(dir,{recursive:true})
 await unlink(indexFile).catch(e=>{if(e.code!=='ENOENT')throw e})
 const tmp=await mkdtemp(path.join(os.tmpdir(),'lmd-geom-')),notes=path.join(tmp,'files'),nested=path.join(notes,'测试目录-组件'),shotFile=path.join(nested,'绘图-😀-A.png')
 const long='布局验收_超长中文标题_'.repeat(3)+'中英Mixed😀_'+ 'LongURLsegment'.repeat(3)+'.md'
 const md=path.join(nested,long), results=[],missed={},errors=[],blocked=[]
 let ctx,child,page,port;const sets=new Set();
 try {
  await mkdir(nested,{recursive:true});await writeFile(md,'# 布局验收 😀\n\n长标题 '+('https://example.invalid/ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789').repeat(4)+'\n\n## 子标题\n\n![多语示例](绘图-😀-A.png)\n\n')
  await sharp({create:{width:900,height:450,channels:3,background:'#b3cec0'}}).png().toFile(shotFile)
  for(let i=0;i<40;i++)await writeFile(path.join(notes,'Fixture-'+String(i).padStart(2,'0')+'.md'),'# Sample '+i+'\n')
  await utimes(md,new Date(), new Date(Date.now()+1600))
  const sock=net.createServer();sock.listen(0,'127.0.0.1');await once(sock,'listening');port=sock.address().port;await new Promise(r=>sock.close(r))
  const cfg=parse(await readFile(path.join(repo,'localmd.example.yaml'),'utf8'));cfg.roots=[{id:'docs',path:notes,access:'edit'}];cfg.server.port=port;cfg.storage.stateDir=path.join(tmp,'state');cfg.storage.imageDir=path.join(tmp,'images');cfg.plantuml.enabled=false;
  const cf=path.join(tmp,'fixture.yaml');await writeFile(cf,stringify(cfg))
  // Same main.js, one-use ticket, same session/exchange and CSP as the normal launcher. Only its final Explorer open is redirected to the isolated test browser.
  const capture=path.join(tmp,'capture.cjs');await writeFile(capture,"process.once('disconnect',()=>process.emit('SIGTERM'));const cp=require('node:child_process'),real=cp.spawn,events=require('node:events'),path=require('node:path');cp.spawn=function(file,args,opts){if(path.basename(file).toLowerCase()==='explorer.exe'&&Array.isArray(args)&&args.length===1&&new URL(args[0]).origin==='http://127.0.0.1:'+process.env.AUDIT_PORT){process.send({ticket:args[0]});const ev=new events.EventEmitter();ev.unref=()=>{};return ev}return real.apply(this,arguments)};require('node:module').syncBuiltinESMExports();")
  child=fork(path.join(staged,'dist','server','main.js'),[],{cwd:staged,execArgv:['--require',capture],env:{...process.env,LOCALAPPDATA:path.join(tmp,'appdata'),LOCALMD_CONFIG:cf,LOCALMD_NO_BROWSER:'0',AUDIT_PORT:String(port)},stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});let stderr='';child.stderr.on('data',x=>{stderr+=String(x).slice(-400)})
  const msg=await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('No launcher ticket '+stderr)),18000);child.once('message',m=>{clearTimeout(t);res(m)});child.once('error',e=>{clearTimeout(t);rej(e)});child.once('exit',()=>{clearTimeout(t);rej(Error('Fixture launcher exited '+stderr))})})
  ctx=await chromium.launchPersistentContext(path.join(tmp,'chrome'),{channel:'chrome',headless:true,viewport:{width:w,height:h},locale:'en-US',colorScheme:'light'})
  const pref=await ctx.newPage();await pref.goto('chrome://settings/appearance')
  const select=pref.locator('select').filter({has:pref.locator('option').filter({hasText:'125%'})}).first()
  await select.selectOption({label:z+'%'});const picked=await select.inputValue()
  page=await ctx.newPage();await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!=='http://127.0.0.1:'+port,r=>{blocked.push(r.request().url());return r.abort()})
  const pe=e=>errors.push(String(e).slice(0,250));page.on('pageerror',pe);await page.goto(msg.ticket,{waitUntil:'domcontentloaded',timeout:60000});await pref.close()
  await page.waitForFunction(z=>Math.abs(devicePixelRatio-z/100)<.015&&Math.abs(visualViewport.scale-1)<.01,z,{timeout:12000})
  let p=page;page.setDefaultTimeout(8500)
  const stable=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  const snap=async(state)=>{await stable();const active=await p.evaluate(()=>({modal:!!document.querySelector('dialog[open]'),drawer:!!document.querySelector('main[inert]'),menu:!!document.querySelector('.layout-menu')}));
   const frames=[],liveFrames=[];for(const f of p.frames()){
    if(f!==p.mainFrame()&&(active.modal||active.drawer||active.menu))continue
    if(f!==p.mainFrame()){const frameEl=await f.frameElement();if(!await frameEl.isVisible())continue}
    liveFrames.push(f);const data=await f.evaluate(measure);frames.push({depth:(()=>{let d=0,t=f;while(t.parentFrame()){d++;t=t.parentFrame()}return d})(),...data})}
   const png=slug(state)+'.png';await p.screenshot({path:path.join(dir,png),animations:'allow',timeout:5000});const interactions=await checkStates(p,liveFrames,state);results.push({state,shot:png,frames,interactions});sets.add(state)
  }
  const attempt=async(names,fn)=>{try{await fn()}catch(e){errors.push((names.join(',')||'document navigation')+': '+String(e.message).split('\n').slice(0,3).join(' ').slice(0,420));for(const n of names)if(!sets.has(n)&&!missed[n])missed[n]=String(e.message).split('\n').slice(0,3).join(' ').slice(0,420);console.log(key,'unmeasured:',names.filter(n=>!sets.has(n)).join(','),String(e.message).split('\n').slice(0,5).join(' '))}}
  const frame=()=>p.frameLocator('iframe'),more=()=>p.getByRole('button',{name:'更多',exact:true}),b=name=>p.getByRole('button',{name,exact:true}),dlg=()=>p.locator('dialog[open]'),escape=async()=>{await p.keyboard.press('Escape');await stable()},menu=async name=>{await more().click();await p.getByRole('menuitem',{name,exact:true}).click()},openSide=async()=>{if(!await p.locator('aside').isVisible())await p.locator('.expand').click()},closeSide=async()=>{if(await p.locator('.shade').isVisible())await p.locator('aside .brand button').click()},change=async(i)=>{await p.locator('.document-bar .selector button').nth(i).click();await frame().locator('html[data-mode='+['wysiwyg','ir','sv'][i]+']').waitFor({state:'attached'})}
  await frame().locator('#editor').waitFor({timeout:25000})
  if(extra){
   await attempt(['full-wysiwyg','full-ir','full-sv'],async()=>{await menu('设置');const editorTab=dlg().getByRole('tab',{name:'编辑与保存',exact:true});if(phase!=='before'||await editorTab.count())await editorTab.click();const toolbar=dlg().getByRole('radiogroup',{name:'编辑工具栏',exact:true});if(await toolbar.count())await toolbar.getByRole('radio',{name:'完整',exact:true}).click();else await dlg().getByText('完整',{exact:true}).click();await escape();for(const [i,m] of ['wysiwyg','ir','sv'].entries()){await change(i);await frame().locator('html[data-mode='+m+']').waitFor({state:'attached'});await snap('full-'+m)}})
   await attempt(['outline'],async()=>{await more().click();await p.getByRole('menuitemcheckbox',{name:'文档大纲'}).click();await frame().locator('#lmd-outline:visible nav button').first().waitFor();await snap('outline');await p.keyboard.press('Escape');await frame().locator('#lmd-outline').waitFor({state:'hidden'})})
   await attempt(['sidebar-max','sidebar-min'],async()=>{const sep=p.getByRole('separator',{name:'调整侧栏宽度'});if(!await sep.isVisible()){missed['sidebar-max']=missed['sidebar-min']=sidebarNA;return}await sep.focus();await sep.press('End');await sep.evaluate(e=>e.getAttribute('aria-valuenow'));await snap('sidebar-max');await sep.press('Home');await snap('sidebar-min')})
   await attempt(['search-empty'],async()=>{await p.keyboard.press('Control+k');const search=p.getByRole('combobox',{name:'搜索文件'});await search.fill('no-matching-note-name-123');await p.locator('#quick-empty-description').waitFor();await snap('search-empty');await search.press('Escape');await closeSide()})
   await attempt(['reader-exit'],async()=>{await more().click();await p.getByRole('menuitemcheckbox',{name:'阅读模式'}).click();await b('退出阅读模式').waitFor();await b('退出阅读模式').hover();await snap('reader-exit');await b('退出阅读模式').click()})
   await attempt(['watch-warning'],async()=>{let resume,calls=0;const held=new Promise(r=>resume=r);await p.route('**/api/events',async r=>{if(calls++===0)return r.fulfill({status:200,contentType:'text/event-stream',body:'retry: 350\n: fixture\n\n'});await held;return r.continue().catch(()=>{})});try{await p.reload({waitUntil:'domcontentloaded'});await p.locator('.watch-warning').waitFor();await snap('watch-warning')}finally{resume()}})
  }else{await snap('workspace')
  await attempt(['interaction-hover','interaction-focus','interaction-down','menu'],async()=>{await more().hover();await snap('interaction-hover');await more().focus();await snap('interaction-focus');await p.mouse.down();try{await snap('interaction-down')}finally{await p.mouse.up()}await p.getByRole('menu').waitFor();await p.keyboard.press('End');await snap('menu');await escape()})
  if(await p.getByRole('menu').isVisible())await escape()
  for(const [id,n] of [['settings','设置'],['info','文档信息'],['shortcuts','快捷键说明'],['images','文档图片']]){
   await attempt(id==='images'?[id,'preview']:[id],async()=>{await menu(n);await dlg().waitFor();if(id==='images')await dlg().locator('.image-thumb').first().waitFor();await snap(id);if(id==='images'){await dlg().locator('.image-thumb').first().click();await dlg().getByRole('heading',{name:'图片预览'}).waitFor();await snap('preview');await escape()}})
   if(await dlg().isVisible()||await p.getByRole('menu').isVisible())await escape()
  }
  await attempt(['history-empty'],async()=>{await b('版本历史').click();await dlg().getByText(/暂无历史版本/).waitFor();await snap('history-empty')});if(await dlg().isVisible())await escape()
  for(const [i,m] of ['wysiwyg','ir','sv'].entries())await attempt(['mode-'+m],async()=>{await change(i);await snap('mode-'+m);if(i===0)await attempt(['editor-headings'],async()=>{await frame().locator('button[data-type=headings]').click();await frame().locator('[data-tag=h1]:visible').waitFor();await snap('editor-headings');await frame().locator('button[data-type=headings]').click()})})
  await attempt(['read-mode'],async()=>{await more().click();await p.getByRole('menuitemcheckbox',{name:'阅读模式'}).click();await b('退出阅读模式').waitFor();await snap('read-mode');await b('退出阅读模式').click()})
  if(await b('退出阅读模式').isVisible())await b('退出阅读模式').click()
  await attempt(['drawer','search','many-tabs'],async()=>{await openSide();if(await p.locator('.shade').isVisible())await snap('drawer');else missed.drawer=drawerNA;const search=p.getByRole('combobox',{name:'搜索文件'});await search.fill('Fixture-');await p.getByRole('option').first().waitFor();await snap('search');await search.press('Escape')
   for(let i=0;i<11;i++){await openSide();await p.keyboard.press('Control+k');await search.click();await search.fill('Fixture-'+String(i).padStart(2,'0'));await p.getByRole('option').first().waitFor();await search.press('Enter');await p.waitForFunction(()=>!document.querySelector('.search-results'));await p.locator('.breadcrumb [aria-current=page]').filter({hasText:'Fixture-'+String(i).padStart(2,'0')}).waitFor()}
   await openSide();await p.keyboard.press('Control+k');await search.click();await search.fill('布局验收');await p.getByRole('option').first().waitFor();await search.press('Enter');await p.waitForFunction(()=>!document.querySelector('.search-results'));await p.locator('.breadcrumb [aria-current=page]').filter({hasText:'布局验收'}).waitFor();await closeSide();await p.waitForFunction(()=>document.querySelectorAll('.tab').length>=12);await snap('many-tabs')})
  await closeSide()
  const area=()=>frame().locator('textarea:visible').first()
  await attempt(['saving','history-full'],async()=>{await change(2);await area().fill('# 保存后第一版\n\n新的文字');let unlock,arrive;const completed=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content'),{timeout:15000}).then(r=>r.status(),()=>0);const arrived=new Promise(r=>arrive=r),held=new Promise(r=>unlock=r);
   const gate=async r=>{if(r.request().method()==='PUT'){arrive();await held}await r.continue().catch(()=>{})};await p.route('**/api/docs/*/content',gate)
   try{await area().press('Control+s');await Promise.race([arrived,sleep(3000).then(()=>{throw Error('save did not reach API')})]);await snap('saving')}finally{unlock();await completed;await p.unroute('**/api/docs/*/content',gate)}
   await b('版本历史').click();await dlg().getByRole('button',{name:'恢复此版本'}).waitFor({timeout:6500});await snap('history-full');await escape()})
  if(await dlg().isVisible())await escape()
  await attempt([],async()=>{const home=p.locator('.tab-name').filter({hasText:'布局验收'});if(await home.count())await home.click();await p.locator('.breadcrumb [aria-current=page]').filter({hasText:'布局验收'}).waitFor()})
  await attempt(['conflict-banner','conflict-dialog','merge','close-dirty'],async()=>{await change(2);await area().fill('# 仅在夹具中的草稿');await p.locator('.save-state[title*="草稿已保存"]').waitFor({timeout:15000});await writeFile(md,'# External fixture update\n');await b('查看差异').waitFor({timeout:9000});await snap('conflict-banner');await b('查看差异').click();await dlg().waitFor();await snap('conflict-dialog');await b('手动合并').click();await dlg().locator('textarea').waitFor();await snap('merge');await escape();if(await b('放弃这次合并').isVisible())await b('放弃这次合并').click();if(await dlg().isVisible())await escape();await menu('关闭当前文档');await dlg().getByRole('heading',{name:'关闭文档'}).waitFor();await snap('close-dirty');await escape()})
  if(await dlg().isVisible())await escape()
  await attempt(['readonly','takeover','drafts'],async()=>{const second=await ctx.newPage();p=second;second.setDefaultTimeout(8500);await p.goto(new URL(page.url()).origin);const claim=p.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true});await claim.waitFor();await snap('readonly');await claim.click();await b('确认接管').waitFor();await snap('takeover');await b('确认接管').click();await b('查看草稿').waitFor();await b('查看草稿').click();await dlg().getByRole('heading',{name:'恢复草稿'}).waitFor();await dlg().locator('.version-list button').first().waitFor();await snap('drafts');await escape()})
  p=page
  await attempt(['toast'],async()=>{await writeFile(path.join(notes,'新建通知.md'),'# 新增通知');await p.locator('.workspace-toast').waitFor({timeout:8000});await snap('toast')})
  await attempt(['loading','empty','error','one-doc'],async()=>{let release;const gate=new Promise(r=>release=r);const mock=async r=>{await gate;return r.fulfill({status:200,json:{docs:[],roots:[{id:'docs',path:notes,online:true,access:'edit'}]}})};
   await p.route('**/api/catalog',mock);try{await p.reload({waitUntil:'domcontentloaded'});await p.getByText('正在读取文档目录…').waitFor();await snap('loading');release();await p.getByRole('heading',{name:'等待 Markdown 文档'}).waitFor();await snap('empty')}finally{release();await p.unroute('**/api/catalog',mock)}
   const fail=async r=>r.fulfill({status:503,json:{message:'夹具错误：暂时不可用'}});await p.route('**/api/catalog',fail);await p.reload({waitUntil:'domcontentloaded'});await p.getByRole('alert').waitFor();await snap('error');await p.unroute('**/api/catalog',fail);
   await p.route('**/api/catalog',async r=>{const resp=await r.fetch(),d=await resp.json();d.docs=d.docs.filter(x=>x.path.includes('Fixture-01'));await r.fulfill({response:resp,json:d})});await p.goto(new URL('/',p.url()).href,{waitUntil:'domcontentloaded'});await p.locator('.breadcrumb [aria-current=page]').filter({hasText:'Fixture-01'}).waitFor();await snap('one-doc')})
  }
 }catch(e){errors.push(String(e.message).split('\n').slice(0,3).join(' '));console.log(key,'failed:',errors.at(-1))}
 finally{
  errors.push(...await cleanupAudit([
   ['browser',()=>ctx?.close()],
   ['fixture process',()=>stopAuditChild(child)],
   ['temp directory',async()=>{
    if(child?.pid&&child.exitCode===null&&child.signalCode===null)throw Error('fixture process still running')
    const target=await realpath(tmp),parent=await realpath(os.tmpdir())
    if(path.dirname(target).toLowerCase()!==parent.toLowerCase()||!path.basename(target).startsWith('lmd-geom-'))throw Error('unexpected temp path; not removed')
    await rm(target,{recursive:true,force:true,maxRetries:4,retryDelay:500})
   }],
  ]))
 }
 for(const s of states)if(!sets.has(s)&&!missed[s])missed[s]='未执行或上游状态未就绪'
 const clean=s=>String(s).replace(/(https?:\/\/127\.0\.0\.1:\d+\/)#[A-Za-z0-9_-]+/g,'$1#[fixture-ticket]').replace(/\x1b\[[0-9;]*m/g,'')
 for(const [k,v] of Object.entries(missed))missed[k]=clean(v)
 for(let i=0;i<errors.length;i++)errors[i]=clean(errors[i])
 const index={key,assets,editorSHA,physical:[w,h],zoom:z,states:[...sets],missing:missed,errors,blocked,counts:results.map(v=>[v.state,v.frames.reduce((n,f)=>n+f.controls.length,0),v.frames.flatMap(f=>f.issues).length])}
 // Publish the completion marker last, after closing the browser and fixture process.
 await writeFile(path.join(dir,'geometry.json.gz'),gzipSync(JSON.stringify(results)))
 await writeFile(indexFile,JSON.stringify(index,null,2))
 console.log(key,results.length+' states',JSON.stringify(missed))
 return auditProblems({cell:spec,phase,extra,index,rows:results})
}
for(const spec of cells){
 try{
  const problems=await cell(spec)
  if(problems.length){console.error(cellKey(spec),problems.join('; '));process.exitCode=1}
 }catch(e){console.error(cellKey(spec),e.message);process.exitCode=1}
}
