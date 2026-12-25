// Real desktop Chromium, real HTTP search, disposable document roots.
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,rm,readFile,stat,writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
import {parse} from 'yaml'

const tmp=await mkdtemp(path.join(os.tmpdir(),'LocalMD-live-search-')),notes=path.join(tmp,'notes')
const evidence=process.env.LOCALMD_SEARCH_LIVE_EVIDENCE
const summary={checks:[],timings:[],requests:[],serverResponses:[],cleanup:{}}
const largeOnly=process.env.LOCALMD_SEARCH_LIVE_LARGE==='1'
let service,browser,ctx,port,release,gateFinished
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const reserve=async(p=0)=>{const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(p,'127.0.0.1',r));const n=s.address().port;await new Promise(r=>s.close(r));return n}
const original=['# 搜索实测','',...Array.from({length:38},(_,i)=>'常规内容 '+i+'\n'), 'word','', 'wordlike word 收尾 🧩','', '带**混合格式**的精确内容','', '[链接说明](https://example.test/hiddenDiagnosticWord)','', '新的独立查找内容','', '延迟旧请求','', '模拟组合输入完成','','范围筛选证据','','带有行内代码 `INLINE_FIND_X`。','','```js','const searchTarget = "FENCE_FIND_X";','const following = "unaltered";','```','','| 标题 | 内容 |','| --- | --- |','| 示例 | CELL_FIND_X |',''].join('\n')
const doc=path.join(notes,'目标.md'),other=path.join(notes,'另一个.md'),ref=path.join(tmp,'reference')
const sha=b=>createHash('sha256').update(b).digest('hex')
const tracked=[]
function track(file,text){tracked.push({file,text})}
try{
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await readFile('localmd.example.yaml','utf8'))
 await mkdir(notes);await mkdir(ref);if(evidence)await mkdir(evidence,{recursive:true})
 track(doc,original);track(other,'# Other\n\n另外一个文档独立内容\n');track(path.join(ref,'范围对照.md'),'# Reference\n\n范围筛选证据\n')
 for(let i=0;i<(largeOnly?600:120);i++)track(path.join(notes,'样本-'+i+'.md'),('# 合成普通条目 '+i+'\n\n'+Array.from({length:50},(_,n)=>'普通说明 '+n+'：示例内容不参与匹配。').join('\n')))
 for(const x of tracked){await writeFile(x.file,x.text);x.sha=sha(await readFile(x.file));x.mtime=(await stat(x.file,{bigint:true})).mtimeNs}
 cfg.roots=[{id:'notes',path:notes,access:'edit'},{id:'reference',path:ref,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false;cfg.logging.enabled=false
 port=await reserve();cfg.server.port=port;assert.notEqual(port,17680)
 service=await createServer(cfg)
 service.app.server.on('request',(req,res)=>{if(req.method==='POST'&&req.url==='/api/library/search'){
   const started=performance.now()
   res.once('finish',()=>summary.serverResponses.push({status:res.statusCode,ms:Math.round(performance.now()-started)}))
 }})
 await service.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})})
 ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'})
 const errors=[],external=[],writes=[]
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
 const p=await ctx.newPage();p.setDefaultTimeout(9000)
 p.on('pageerror',e=>errors.push(e.message))
 const isSearch=r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/library/search'
 p.on('request',r=>{if(isSearch(r))summary.requests.push({q:r.postDataJSON().q,t:performance.now()});if(r.method()==='PUT'&&/\/api\/docs\/[^/]+\/(content|drafts\/)/.test(new URL(r.url()).pathname))writes.push(new URL(r.url()).pathname)})
 await p.goto(service.ticket());await p.locator('.breadcrumb [aria-current=page]').waitFor()
 const panel=p.getByRole('dialog',{name:'全文搜索'}),input=panel.getByRole('textbox',{name:'搜索正文'}),hits=panel.locator('[data-hit]'),
 auto=panel.getByRole('button',{name:'输入即搜',exact:true}),modes=panel.getByRole('group',{name:'打开方式'}),status=panel.getByRole('status')
 const frame=p.frameLocator('iframe.lmd-editor'),editor=mode=>frame.locator(mode==='sv'?'textarea.vditor-sv:visible':mode==='ir'?'.vditor-ir>.vditor-reset':'.vditor-wysiwyg>.vditor-reset')
 const open=async()=>{await p.keyboard.press('Control+Shift+f');await panel.waitFor();assert.equal(await input.evaluate(el=>el===document.activeElement),true)}
 const check=async(name,run)=>{await run();summary.checks.push(name)}
 const result=async n=>{await status.filter({hasText:n===0?'没有找到匹配内容':('找到 '+n+' 行匹配')}).waitFor();assert.equal(await hits.count(),n)}
 const fill=async(q,n)=>{const t=performance.now(),last=summary.requests.length;await input.fill(q);const lastInput=performance.now();await result(n);const end=performance.now();summary.timings.push({q,totalMs:Math.round(end-t),lastInputMs:Math.round(end-lastInput),requests:summary.requests.length-last})}
 const shot=async n=>{if(evidence)await p.screenshot({path:path.join(evidence,n),animations:'disabled'})}
 async function selected(mode,word,context){
   const el=editor(mode);await el.waitFor()
   const s=await el.evaluate((e,{word,context,mode})=>new Promise((ok,no)=>{
     const end=Date.now()+7000;function check(){
       const sel=e.ownerDocument.getSelection(),node=sel?.anchorNode?.parentElement,
         raw=mode==='sv'?e.value.slice(e.selectionStart,e.selectionEnd):sel?.toString(),
         row=mode==='sv'?e.value.slice(e.value.lastIndexOf('\n',e.selectionStart-1)+1,e.value.indexOf('\n',e.selectionEnd)):node?.closest('p,li,pre,h1,h2,td')?.textContent,
         offset=mode==='sv'?e.selectionStart-e.value.lastIndexOf('\n',e.selectionStart-1)-1:sel?.anchorOffset
       if(raw===word&&row?.includes(context))return ok({raw,row,offset})
       const highlight=mode!=='sv'&&CSS.highlights?.get('lmd-search-match')
       if(highlight)for(const r of highlight){
         const target=r.startContainer.parentElement?.closest('p,li,pre,h1,h2,td'),b=r.getBoundingClientRect(),pane=e.getBoundingClientRect()
         if(r.toString()===word&&target?.textContent.includes(context)&&b.height>0&&b.bottom>=pane.top&&b.top<=pane.bottom)
           return ok({raw:word,row:target.textContent,offset:r.startOffset,highlight:true})
       }
       if(Date.now()>end)return no(Error('incorrect search selection '+JSON.stringify({raw,row,offset,mode})))
       requestAnimationFrame(check)
     }check()
   }),{word,context,mode})
   return s
 }
 await check('Default auto-search and WYSIWYG; typing rapidly coalesces into one actual query',async()=>{
   await open();assert.equal(await auto.getAttribute('aria-pressed'),'true');assert.equal(await modes.getByRole('button',{name:'所见即所得',exact:true}).getAttribute('aria-pressed'),'true')
   await panel.getByRole('button',{name:'全词匹配',exact:true}).click()
   const n=summary.requests.length,t=performance.now();await input.pressSequentially('word',{delay:35});const typed=performance.now();await result(2);const end=performance.now()
   assert.equal(summary.requests.length-n,1);summary.timings.push({q:'word',totalMs:Math.round(end-t),lastInputMs:Math.round(end-typed),requests:1})
   // The first occurrence of "word" on the second result line is inside
   // wordlike; it may not be mistaken for the whole-word match.
   assert.equal(await hits.last().locator('mark').textContent(),'word')
   assert.match(await hits.last().textContent(),/wordlike word/)
   await shot('R14-搜索-实时.png')
   await input.press('ArrowDown');await hits.first().press('End');assert.ok(await hits.last().evaluate(e=>e===document.activeElement))
   await hits.last().press('Enter');await panel.waitFor({state:'hidden'})
   const s=await selected('wysiwyg','word','wordlike word');assert.equal(s.offset,9)
   assert.equal(await p.getByRole('group',{name:'编辑模式'}).getByRole('button',{name:'所见即所得',exact:true}).getAttribute('aria-pressed'),'true')
 })
 if(largeOnly){
   await check('603-document warm searches, no further requests after closing',async()=>{
     await open();await fill('新的独立查找内容',1);await fill('另外一个文档独立内容',1);await fill('没有的独立查找',0)
     const n=summary.requests.length;await input.press('Escape');await panel.waitFor({state:'hidden'});await pause(550);assert.equal(summary.requests.length,n)
   })
 }else{
 await check('Explicit IR and SV choice, selection in correct repeated source word, remembered',async()=>{
   for(const [mode,label] of [['ir','即时渲染'],['sv','分屏预览']]){
     await open();await modes.getByRole('button',{name:label,exact:true}).click();await panel.getByRole('button',{name:'全词匹配',exact:true}).click();await fill('word',2)
     await hits.last().click();await panel.waitFor({state:'hidden'});assert.equal(await p.getByRole('group',{name:'编辑模式'}).getByRole('button',{name:label,exact:true}).getAttribute('aria-pressed'),'true')
     const s=await selected(mode,'word','wordlike word');assert.equal(s.offset,9)
   }
   await open();assert.equal(await modes.getByRole('button',{name:'分屏预览',exact:true}).getAttribute('aria-pressed'),'true')
 })
 await check('Manual mode: no request when typing, explicit Enter searches once, clear and empty do not search',async()=>{
   await auto.click();assert.equal(await auto.getAttribute('aria-pressed'),'false');let n=summary.requests.length
   await input.fill('新的独立查找内容');await pause(450);assert.equal(summary.requests.length,n)
   await input.press('Enter');await result(1);assert.equal(summary.requests.length,n+1)
   await panel.getByRole('button',{name:'清空搜索内容'}).click();n=summary.requests.length;await pause(350);assert.equal(await hits.count(),0);assert.equal(summary.requests.length,n)
   await input.fill('   ');await input.press('Enter');await pause(300);assert.equal(summary.requests.length,n)
   await input.press('Escape');await panel.waitFor({state:'hidden'});await open();assert.equal(await auto.getAttribute('aria-pressed'),'false')
 })
 await check('Composition stays quiet until compositionend; cancelled old actual response cannot replace new results',async()=>{
   await auto.click();assert.equal(await auto.getAttribute('aria-pressed'),'true')
   const n=summary.requests.length
   // The composition events model a Chinese input method; not a physical OS IME.
   await input.dispatchEvent('compositionstart',{data:''});await input.fill('模拟组合输入');await input.dispatchEvent('keydown',{key:'Enter',code:'Enter',keyCode:229,isComposing:true})
   await pause(480);assert.equal(summary.requests.length,n)
   await input.fill('模拟组合输入完成');await input.dispatchEvent('compositionend',{data:'完成'});await result(1);assert.equal(summary.requests.length,n+1)
   let entered,done;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);gateFinished=new Promise(r=>done=r)
   await p.route('**/api/library/search',async route=>{
     try{
       const old=await route.fetch();assert.equal(old.status(),200);assert.equal((await old.json()).hits.length,1);entered();await gate
       await route.fulfill({response:old}).catch(()=>{})
     }finally{done()}
   },{times:1})
   await input.fill('延迟旧请求')
   await Promise.race([ready,pause(5000).then(()=>{throw Error('old response not fetched')})])
   assert.equal(await panel.locator('.full-search-results').getAttribute('aria-busy'),'true')
   await fill('新的独立查找内容',1);assert.equal(await hits.locator('mark').textContent(),'新的独立查找内容')
   release();await gateFinished;await pause(200);assert.equal(await hits.locator('mark').textContent(),'新的独立查找内容');assert.equal(await panel.locator('.search-result-origin').count(),0)
 })
 await check('No hits / no request after close; WYSIWYG invisible syntax gets feedback without wrong selection',async()=>{
   await fill('不会存在的查找文字',0)
   await modes.getByRole('button',{name:'所见即所得',exact:true}).click()
   await fill('hiddenDiagnosticWord',1);await hits.first().click();await panel.waitFor({state:'hidden'});await editor('wysiwyg').waitFor()
   await p.getByText('当前模式无法直接选中这段 Markdown 原文，已定位附近内容；可切换分屏预览查看。',{exact:true}).waitFor()
   assert.equal(await p.getByRole('group',{name:'编辑模式'}).getByRole('button',{name:'所见即所得',exact:true}).getAttribute('aria-pressed'),'true')
   await open();const n=summary.requests.length;await input.fill('尚未输入完成');await input.press('Escape');await panel.waitFor({state:'hidden'});await pause(450);assert.equal(summary.requests.length,n)
 })
 await check('Auto folder/root switching starts a fresh request; no old result attributed to new root',async()=>{
   await open();await fill('范围筛选证据',2)
   const scope=panel.getByRole('combobox',{name:'搜索范围'})
   for(const [root,name] of [['notes','目标.md'],['reference','范围对照.md']]){
     const n=summary.requests.length,t=performance.now()
     await scope.click();await panel.getByRole('listbox',{name:'搜索范围'}).getByRole('option',{name:root,exact:true}).click();await result(1)
     assert.equal(await panel.locator('.search-document strong').textContent(),name)
     assert.equal(summary.requests.length,n+1);summary.timings.push({root,totalMs:Math.round(performance.now()-t),requests:1})
   }
   await input.press('Escape');await panel.waitFor({state:'hidden'})
 })
 await check('Rich formatting, inline/fenced code and table matches select without source mutation',async()=>{
   for(const [mode,label] of [['wysiwyg','所见即所得'],['ir','即时渲染']]){
     for(const [word,context] of [['混合格式','混合格式'],['INLINE_FIND_X','INLINE_FIND_X'],['FENCE_FIND_X','FENCE_FIND_X'],['CELL_FIND_X','CELL_FIND_X']]){
       await open();await modes.getByRole('button',{name:label,exact:true}).click();await fill(word,1)
       await hits.first().click();await panel.waitFor({state:'hidden'});await selected(mode,word,context)
     }
   }
   // Opening search from a rich table must not invoke Vditor's Ctrl+Shift+F
   // insert-row shortcut. Verify the working source, not just saved disk bytes.
   await p.getByRole('group',{name:'编辑模式'}).getByRole('button',{name:'分屏预览',exact:true}).click();await editor('sv').waitFor();assert.equal(await editor('sv').inputValue(),original)
   assert.deepEqual(writes,[])
   // Preferences survive a reload, and a reset to the default rich mode is explicit.
   await p.reload();await p.locator('.breadcrumb [aria-current=page]').waitFor();await open();assert.equal(await auto.getAttribute('aria-pressed'),'true')
   assert.equal(await modes.getByRole('button',{name:'即时渲染',exact:true}).getAttribute('aria-pressed'),'true')
   await modes.getByRole('button',{name:'所见即所得',exact:true}).click();await input.press('Escape');await panel.waitFor({state:'hidden'})
 })
 }
 await check('Narrow/desktop geometry, original files unchanged, no browser errors or network escapes',async()=>{
   await open();for(const width of [1440,1024,390,320]){
     await p.setViewportSize({width,height:800});const box=await panel.boundingBox()
     assert.ok(box.x>=0&&box.x+box.width<=width)
     const geometry=await panel.locator('.full-search-filters').evaluate(e=>{
       const scope=e.querySelector('.choice-trigger').getBoundingClientRect(),rules=e.querySelector('.match-filters').getBoundingClientRect()
       const value=e.querySelector('.choice-trigger>span'),style=getComputedStyle(value)
       return {right:scope.right,rules:rules.left,edge:rules.right,gap:parseFloat(getComputedStyle(e).columnGap),width:scope.width,clip:style.textOverflow,scroll:value.scrollWidth,shown:value.clientWidth}
     })
     assert.ok(Math.abs(geometry.right+geometry.gap-geometry.rules)<=1.5&&geometry.edge<=box.x+box.width&&geometry.width>60,'scope uses remaining horizontal space at '+width+': '+JSON.stringify(geometry))
     assert.equal(geometry.clip,'ellipsis')
     for(const button of [auto,...await modes.getByRole('button').all()]){
       const b=await button.boundingBox();assert.ok(b.x>=box.x-1&&b.x+b.width<=box.x+box.width+1)
     }
     if(width===1440||width===390)await shot('R14-搜索-宽度-'+width+'.png')
   }
   await input.press('Escape');await panel.waitFor({state:'hidden'})
   for(const x of tracked){assert.equal(sha(await readFile(x.file)),x.sha);assert.equal((await stat(x.file,{bigint:true})).mtimeNs,x.mtime)}
   assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(writes,[])
 })
 summary.browser=browser.version();summary.documents=tracked.length
}catch(e){summary.failure=String(e.stack??e);throw e}
finally{
 release?.();if(gateFinished)await Promise.race([gateFinished,pause(600)]);await ctx?.close();await browser?.close();summary.cleanup.browserClosed=true
 await service?.close();if(port){assert.equal(await reserve(port),port);summary.cleanup.portReleased=true}
 assert.equal(path.dirname(tmp),os.tmpdir());assert.ok(path.basename(tmp).startsWith('LocalMD-live-search-'));await rm(tmp,{recursive:true,force:true,maxRetries:3});summary.cleanup.fixtureRemoved=true
 if(evidence)await writeFile(path.join(evidence,'R14-live-results.json'),JSON.stringify(summary,null,2))
 console.log(JSON.stringify(summary))
}
