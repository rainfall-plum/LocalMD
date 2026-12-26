// Cross-function acceptance in actual local Chromium owner UI, with a disposable library.
// Tests source preservation through TOC, heading actions, draft rename and history restoration.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
import {parse} from 'yaml'
// The public launcher is Windows-only; non-Windows UI QA constructs the same
// Config with only test paths overridden, without changing server code.
const config=async()=>process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
const work=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-editor-toc-draft-')),notes=path.join(work,'notes')
const initialFile=path.join(notes,'Mixed.md'),renamedFile=path.join(notes,'Moved.md'),sentinel=path.join(notes,'Other.md')
const start='<!-- localmd:toc:start -->',end='<!-- localmd:toc:end -->',tick=String.fromCharCode(96),fence=tick.repeat(3)
const original=['# One {one-id}','LEFT body','## Two {two-id}','Keep '+tick+'inline'+tick+' right.','### Three {three-id}',fence+'md\n'+start+'\n## fake heading\n'+end+'\n'+fence,'<!-- ordinary comment -->','FINAL_SENTINEL'].join('\n\n')+'\n'
const enc=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),dec=b=>b.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n'),report={events:[],stages:[],errors:[],external:[]}
const out=process.env.QA_EVIDENCE,wait=ms=>new Promise(r=>setTimeout(r,ms));let svc,browser,ctx,p,stage='setup'
const name={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const check=(n,data={})=>{report.stages.push({name:n,...data});console.log('PASS',n)}
try{
 await fs.mkdir(notes);await fs.writeFile(initialFile,enc(original));await fs.writeFile(sentinel,enc('# Other\n\nDO NOT CHANGE\n'))
 const cfg=await config();cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(work,'state'),imageDir:path.join(work,'images')});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.lan.sharesFile=path.join(work,'shares.yaml');cfg.save.mode='manual';cfg.save.draftDelayMs=200;cfg.save.draftMaxWaitMs=500;cfg.scan.settleMs=100;cfg.lease={heartbeatSeconds:1,ttlSeconds:5};cfg.ui.mode='wysiwyg'
 const reserve=net.createServer();await new Promise((r,j)=>reserve.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=reserve.address().port;await new Promise(r=>reserve.close(r));svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-component-update','--disable-sync']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1360,height:850}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 p=await ctx.newPage();p.setDefaultTimeout(8500);p.on('pageerror',e=>report.errors.push(e.message));p.on('response',r=>{const req=r.request(),url=new URL(r.url());if(url.pathname.startsWith('/api/'))report.events.push({method:req.method(),path:url.pathname,status:r.status()})})
 const btn=n=>p.getByRole('button',{name:n,exact:true}),dialog=()=>p.getByRole('dialog'),fr=()=>p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),sv=()=>fr().locator('textarea.vditor-sv:visible'),pane=m=>fr().locator('.vditor-'+m+'>.vditor-reset:visible')
 const mode=async m=>{await btn(name[m]).click();await fr().locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();const permit=btn('允许转换');if(await permit.isVisible())await permit.click()}
 const open=async name=>{if(await p.title()===name)return;await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(name+'.md');await p.getByRole('option').filter({hasText:name+'.md'}).first().click();await p.waitForFunction(t=>document.title===t,name);await ready()}
 const get=async route=>{const r=await p.request.get(svc.origin+'/api'+route);assert.equal(r.status(),200);return r.json()}
 const id=()=>new URL(p.url()).searchParams.get('doc')
 const getDoc=async()=>get('/docs/'+id())
 const until=async(f,label)=>{for(let i=0;i<90;i++){if(await f())return;await wait(80)}throw Error('timeout '+label)}
 const gen=async()=>{await btn('设置').click();await dialog().getByRole('tab',{name:'工作区',exact:true}).click();await dialog().getByRole('button',{name:'生成或更新目录',exact:true}).click();await dialog().waitFor({state:'hidden'});await sv().waitFor();await ready()}
 const save=async file=>{const success=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok());await p.keyboard.press('Control+s');await success;return fs.readFile(file)}
 const heading=async action=>{await fr().getByRole('button',{name:'展开标题级别菜单',exact:true}).click();await fr().locator('#lmd-heading-levels').getByRole('menuitem',{name:action,exact:true}).click();await wait(350)}
 const level=async(num)=>{await fr().getByRole('button',{name:'展开标题级别菜单',exact:true}).click();await fr().locator('#lmd-heading-levels button[data-tag=h'+num+']').click();await wait(280)}
 const levels=async m=>m==='sv'?[...(await sv().inputValue()).matchAll(/^(#{1,6}) (?:One|Two|Three)\b/gm)].map(m=>m[1].length):pane(m).locator('h1,h2,h3,h4,h5,h6').evaluateAll(h=>h.map(n=>Number(n.tagName[1])))
 const count=(s,t)=>s.split(t).length-1
 const protectedSource=s=>{assert.equal(count(s,start),2);assert.equal(count(s,end),2);assert.ok(s.includes(fence+'md\n'+start+'\n## fake heading\n'+end+'\n'+fence));assert.ok(s.includes('<!-- ordinary comment -->')&&s.includes('FINAL_SENTINEL'));for(const t of ['one-id','two-id','three-id'])assert.ok(s.includes('{'+t+'}')&&s.includes('(#'+t+')'))}
 await p.goto(svc.ticket());await ready();await open('Mixed');const docId=id();assert.ok(docId)
 stage='generate';await mode('sv');await gen();const generated=await sv().inputValue();protectedSource(generated);assert.ok(generated.includes('[One](#one-id)')&&generated.includes('[Two](#two-id)'));await sv().focus();assert.deepEqual(await save(initialFile),enc(generated));check('TOC生成与原始控制注释/围栏字面注释保真')
 stage='mixed headings';await mode('wysiwyg');const marker=fr().locator('[data-lmd-toc-marker]');assert.equal(await marker.count(),2);assert.ok(await marker.evaluateAll(rows=>rows.every(el=>getComputedStyle(el).display==='none')))
 await pane('wysiwyg').locator('h1').first().click();await heading('标题降档');assert.deepEqual(await levels('wysiwyg'),[2,3,4])
 await pane('wysiwyg').locator('h3').filter({hasText:'Two'}).click();await p.keyboard.press('End');await p.keyboard.insertText(' revised');await level(5);assert.deepEqual(await levels('wysiwyg'),[2,5,4])
 await heading('重置标题级别');assert.deepEqual(await levels('wysiwyg'),[1,2,3]);assert.equal(await marker.count(),2)
 await pane('wysiwyg').getByText('FINAL_SENTINEL',{exact:true}).click();await p.keyboard.press('End');await p.keyboard.type(' DRAFT_KEEP');await wait(350)
 // Crossing modes must keep authored IDs, generated source markers and the
 // latest text, not commit either the draft or heading edits to disk.
 stage='draft cross mode';await mode('ir');assert.deepEqual(await levels('ir'),[1,2,3]);await mode('sv');let draft=await sv().inputValue();protectedSource(draft);assert.ok(draft.includes('Two revised')&&draft.includes('FINAL_SENTINEL DRAFT_KEEP'))
 await until(async()=> (await getDoc()).drafts.some(x=>x.text===draft),'durable exact draft');assert.deepEqual(await fs.readFile(initialFile),enc(generated));check('富文本手动/批量标题级别、跨模式、草稿精确落库')
 stage='rename';await fs.rename(initialFile,renamedFile);await p.waitForFunction(()=>document.title==='Moved');assert.equal(id(),docId);const rec=await getDoc();assert.equal(rec.text,generated);assert.ok(rec.drafts.some(x=>x.text===draft));assert.equal(await sv().inputValue(),draft);assert.deepEqual(await fs.readFile(renamedFile),enc(generated))
 await fs.writeFile(initialFile,enc('# NEW PHYSICAL\n'));await until(async()=> (await get('/catalog')).docs.some(x=>x.path==='Mixed.md'&&x.docId!==docId),'new path occupant');const newId=(await get('/catalog')).docs.find(x=>x.path==='Mixed.md').docId;assert.equal((await get('/docs/'+newId)).drafts.length,0);assert.equal((await get('/docs/'+newId+'/history')).length,0);check('外部改名+旧路径替身，同文档草稿历史不串号')
 stage='reopen draft';await p.locator('.breadcrumb .path-copy-button').focus();await p.keyboard.press('Alt+w');const keep=dialog().getByRole('button',{name:'保留草稿并关闭',exact:true});if(await keep.isVisible())await keep.click();await dialog().waitFor({state:'hidden'});await open('Moved');await mode('sv')
 assert.equal(await sv().inputValue(),generated);await btn('查看草稿').click();const dlg=p.getByRole('dialog',{name:'恢复草稿',exact:true});await dlg.getByRole('group',{name:'草稿列表'}).getByRole('button').first().click();await dlg.getByRole('button',{name:'恢复到编辑区',exact:true}).click();await dlg.waitFor({state:'hidden'});assert.equal(await sv().inputValue(),draft);assert.deepEqual(await fs.readFile(renamedFile),enc(generated))
 // A restored draft is still compared with the accepted disk revision for
 // heading reset; another batch adjustment and reset must preserve its text.
 await sv().focus();await heading('标题升档');assert.deepEqual(await levels('sv'),[1,1,2]);await heading('重置标题级别');assert.deepEqual(await levels('sv'),[1,2,3]);assert.equal(await sv().inputValue(),draft);check('关闭并重新打开、草稿恢复、恢复后标题重置基准')
 stage='regenerate and save';await gen();const final=await sv().inputValue();protectedSource(final);assert.ok(final.includes('[Two revised](#two-id)'));await sv().focus();assert.deepEqual(await save(renamedFile),enc(final))
 stage='history';const history=await get('/docs/'+docId+'/history');assert.ok(history.length>=2);await btn('版本历史').click();const hist=p.getByRole('dialog',{name:'版本历史',exact:true});const restore=hist.getByRole('button',{name:'恢复此版本',exact:true})
 await hist.getByRole('group',{name:'版本列表'}).getByRole('button').first().click();await restore.click();await hist.getByRole('button',{name:'返回',exact:true}).click();assert.deepEqual(await fs.readFile(renamedFile),enc(final));await restore.click();await hist.getByRole('button',{name:'确认写入原文件',exact:true}).click();await hist.waitFor({state:'hidden'});await until(async()=>dec(await fs.readFile(renamedFile))===generated,'history backup restore')
 assert.deepEqual(await fs.readFile(renamedFile),enc(generated));await mode('wysiwyg');assert.deepEqual(await levels('wysiwyg'),[1,2,3]);assert.equal(await marker.count(),2);assert.deepEqual(await fs.readFile(initialFile),enc('# NEW PHYSICAL\n'));assert.deepEqual(await fs.readFile(sentinel),enc('# Other\n\nDO NOT CHANGE\n'));check('历史取消/确认恢复，恢复后的TOC/标题/旧路径替身/其它文件不变')
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);report.pass=true
}catch(e){report.stage=stage;report.error=String(e.stack||e);report.body=await p?.locator('body').innerText().then(s=>s.slice(0,2200)).catch(()=>null);process.exitCode=1}
finally{await p?.close().catch(()=>{});await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{});if(out)await fs.writeFile(out,JSON.stringify(report,null,2));console.log(JSON.stringify({pass:report.pass,stage:report.stage,error:report.error,stages:report.stages}));const proof=await fs.realpath(work);if(path.dirname(proof)===await fs.realpath(os.tmpdir())&&path.basename(proof).startsWith('localmd-editor-toc-draft-'))await fs.rm(proof,{recursive:true,force:true})}
