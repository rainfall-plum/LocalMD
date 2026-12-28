import assert from 'node:assert/strict'
import http from 'node:http';import net from 'node:net';import {once} from 'node:events'
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os'
import {chromium} from 'playwright';import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js';import {createServer} from '../dist/server/server.js'
const base=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-web-clipboard-')),notes=path.join(base,'notes'),images=path.join(base,'images')
let browser,donor,app;const args=process.argv.slice(2)
const modes={wys:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const kinds=['url','embedded','immediate-edit','links','text-first','independent-formats','suffix-unordered','svg','start','end','mid','span','cell','list']
try{
 await fs.mkdir(notes)
 const colors=['#2389d1','#c34836'],shapes=[[13,7],[7,11]],pics=await Promise.all(colors.map((background,i)=>sharp({create:{width:shapes[i][0],height:shapes[i][1],channels:3,background}}).png().toBuffer()))
 // All donors below are generated; never read a pre-existing system clipboard.
 donor=http.createServer((req,res)=>{
   const ix=/^\/([01]).png$/.exec(req.url)
   if(ix){res.writeHead(200,{'Content-Type':'image/png'});res.end(pics[Number(ix[1])]);return}
   const img=i=>'<img alt="PHOTO'+i+'" src="'+(req.url==='/svg'&&i===1?'data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="7" height="11"></svg>').toString('base64'):['/embedded','/svg'].includes(req.url)?'data:image/png;base64,'+pics[i].toString('base64'):'/'+i+'.png')+'">'
   res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
   res.end('<main><h2>项目说明</h2><p>开始 <strong>重要</strong> <a href="https://example.test/project">参考资料</a></p><ul><li>首项 '+img(0)+'</li><li>次项</li></ul><table><thead><tr><th>列甲</th><th>列乙</th></tr></thead><tbody><tr><td>示意</td><td>'+img(1)+'</td></tr></tbody></table><pre><code>let value = 42;</code></pre><p>结束</p></main>')
 });donor.listen(0,'127.0.0.1');await once(donor,'listening');const origin='http://127.0.0.1:'+donor.address().port
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(base,'state'),imageDir:images});cfg.logging.enabled=false;cfg.lan.sharesFile=path.join(base,'shares.yaml');cfg.plantuml.enabled=false;cfg.save.mode='manual'
 const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');cfg.server.port=socket.address().port;await new Promise(r=>socket.close(r))
 for(const mode of Object.keys(modes))for(const shape of kinds)await fs.writeFile(path.join(notes,mode+'-'+shape+'.md'),['start','end','mid','span','cell','list'].includes(shape)?'DESTBEGIN\n\nLEFT-MID-RIGHT\n\n- LISTA\n\n| COL |\n| --- |\n| CELL |\n\nTAIL\n':shape==='suffix-unordered'?'BEFORE\n\nREPLACE-ME\n\nAFTER\n':'REPLACE-ME\n')
 app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port});browser=await chromium.launch({channel:'chrome',headless:process.env.LOCALMD_HEADED!=='1',args:['--window-size=1280,900']})
 console.log('Chrome',browser.version())
 for(const mode of Object.keys(modes))for(const shape of kinds){
   if(args.includes('baseline')&&(mode!=='wys'||shape!=='url'))continue
   if(!args.includes('baseline')&&args.length&&!args.includes(mode)&&!args.includes(shape)&&!args.includes(mode+'-'+shape))continue
   const ctx=await browser.newContext({viewport:process.env.LOCALMD_HEADED==='1'?null:undefined,permissions:['clipboard-read','clipboard-write']})
   try{
     const p=await ctx.newPage(),d=await ctx.newPage(),errors=[],external=[],posts=[];p.setDefaultTimeout(7000)
     // Start blank so the independent case never holds another fixture's lease.
     await p.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"')})
     await p.route(u=>/^https?:/.test(u.href)&&u.origin!==app.origin,r=>r.abort())
     p.on('pageerror',e=>{errors.push(e.message);console.error('pageerror',e.name)});p.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==app.origin)external.push(r.url())})
     p.on('response',r=>{if(r.ok()&&r.request().method()==='POST'&&r.url().endsWith('/images'))posts.push(r.status())})
     await p.addInitScript(()=>window.addEventListener('paste',e=>{if(!window.incoming)window.incoming={trusted:e.isTrusted,types:[...e.clipboardData.types],files:e.clipboardData.files.length,items:Array.from(e.clipboardData.items,x=>[x.kind,x.type]),bytes:Array.from(e.clipboardData.files,x=>x.size),images:(e.clipboardData.getData('text/html').match(/<img[\s/>]/gi)||[]).length}},true))
     await p.goto(app.ticket());const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
     await p.getByRole('button',{name:/搜索/}).first().waitFor();const file=mode+'-'+shape,position=['start','end','mid','span','cell','list'].includes(shape);await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(file+'.md')
     await p.getByRole('option').filter({has:p.getByText(file+'.md',{exact:true})}).first().click();await p.waitForFunction(n=>document.title===n,file);await ready()
     if(mode!=='wys'){await p.getByRole('button',{name:modes[mode],exact:true}).click();await ready()}
     const frame=p.frameLocator('iframe.lmd-editor'),pane=frame.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+(mode==='wys'?'wysiwyg':'ir')+' > .vditor-reset:visible')
     await d.goto(origin+'/'+(position?'embedded':shape==='embedded'||shape==='svg'?shape:'web'));await d.bringToFront()
     await d.locator('img').evaluateAll(els=>Promise.all(els.map(el=>el.decode())))
     const unordered=['text-first','independent-formats','suffix-unordered'].includes(shape),independentText=shape==='independent-formats'?'第二种独立文本和第二行\n不是图片说明':'独立文字内容'
     if(unordered){
       // Two real clipboard MIME types written explicitly to exercise a combination
       // with no HTML or implied order; this is not a claim about a native Office app.
       await d.evaluate(async({bytes,text})=>navigator.clipboard.write([new ClipboardItem({'text/plain':new Blob([text],{type:'text/plain'}),'image/png':new Blob([new Uint8Array(bytes)],{type:'image/png'})})]),{bytes:[...pics[0]],text:independentText})
     }else{await d.getByText('项目说明').click();await d.keyboard.press('Control+a');await d.keyboard.press('Control+c')}
     await p.bringToFront()
     // Rendering can finish before the edit lease arrives.
     await frame.locator(mode==='sv'?'#editor:not(.locked) textarea.vditor-sv:not([readonly]):not([disabled]):visible':'#editor:not(.locked) .vditor-'+(mode==='wys'?'wysiwyg':'ir')+' > .vditor-reset[contenteditable=true]:visible').waitFor()
     assert.equal(await pane.isEditable(),true,'paste requires an editable target');await pane.click({position:{x:28,y:16}});await pane.focus()
     if(position){await pane.evaluate((el,shape)=>{
       const str=shape==='cell'?'CELL':shape==='list'?'LISTA':'LEFT-MID-RIGHT'
       const start=shape==='start'?0:shape==='end'?str.length:shape==='mid'||shape==='span'?4:1
       if(el instanceof HTMLTextAreaElement){const off=el.value.indexOf(str);el.setSelectionRange(off+start,off+(shape==='span'?9:start))}
       else{const t=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n;while(n=t.nextNode()){const off=n.data.indexOf(str);if(off!==-1){const r=new Range();r.setStart(n,off+start);r.setEnd(n,off+(shape==='span'?9:start));getSelection().removeAllRanges();getSelection().addRange(r);return}}throw Error('missing caret anchor '+str)}
     },shape)}else if(shape==='suffix-unordered'){await pane.evaluate(el=>{el.focus();if(el instanceof HTMLTextAreaElement){const i=el.value.indexOf('REPLACE-ME');if(i<0)throw Error('missing target');el.setSelectionRange(i,i+10);return}const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode()){if(n.data==='REPLACE-ME'){const r=new Range();r.selectNodeContents(n);getSelection().removeAllRanges();getSelection().addRange(r);return}}throw Error('missing target')})}else await p.keyboard.press('Control+a')
     await pane.press('Control+v')
     const sandbox=p.frames().find(f=>f.url().includes('/editor.html'))
     await sandbox.waitForFunction(()=>!!window.incoming,null,{timeout:4000})
     const trace=await sandbox.evaluate(()=>window.incoming)
     assert.equal(trace.trusted,true);assert.equal(trace.files,unordered?1:0);assert.equal(trace.types.includes('text/html'),!unordered);console.log(file,trace)
     if(args.includes('baseline')){await p.getByText('剪贴板没有提供可用的图片数据',{exact:false}).first().waitFor();console.log('REPRO: native cross-origin selected web text + HTTP IMG was rejected, zero files');continue}
     if(unordered){
       assert.equal(await frame.getByRole('dialog').count(),0,'ordinary Ctrl+V must not open a picker')
       for(let i=0;i<100&&!(await pane.evaluate(el=>el instanceof HTMLTextAreaElement?el.value:el.textContent)).includes(independentText.split('\n')[0]);i++)await p.waitForTimeout(45)
       if(shape!=='text-first')await p.keyboard.type('TAIL-AFTER-IMAGE')
       const saved=p.waitForResponse(r=>r.ok()&&r.request().method()==='PUT'&&r.url().endsWith('/content'))
       await p.keyboard.press('Control+s');await saved
       const md=await fs.readFile(path.join(notes,file+'.md'),'utf8'),at=md.indexOf(independentText.split('\n')[0]),photo=md.indexOf('![')
       assert.ok(at>=0&&photo>=0);assert.ok(at<photo,'independent pixels follow the text');assert.ok(md.includes(independentText.split('\n').at(-1)));assert.equal(posts.length,1)
       if(shape==='suffix-unordered')assert.match(md,/#localmd-scale=85\)\r?\n\r?\nTAIL-AFTER-IMAGEAFTER(?:\r?\n)?$/,'reuse the already following paragraph without an extra blank line')
       if(shape==='independent-formats')assert.match(md,/#localmd-scale=85\)\r?\n\r?\nTAIL-AFTER-IMAGE/,'standalone trailing image must leave the caret on its own following line')
       await p.reload();await ready();if(mode!=='wys'){await p.getByRole('button',{name:modes.wys,exact:true}).click();await ready()}
       const img=frame.locator('.vditor-wysiwyg>.vditor-reset:visible img[data-lmd-src]');await img.waitFor()
       assert.deepEqual(await img.evaluate(async el=>{await el.decode();return [el.naturalWidth,el.naturalHeight]}),shapes[0])
       assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log('PASS',file);continue
     }
     if((shape==='cell'||shape==='list')&&mode!=='sv'){
       await frame.locator('.lmd-paste-notice[role=status]').filter({hasText:'此处无法完整保留多段图文的结构'}).waitFor();assert.equal(posts.length,0)
       assert.doesNotMatch(await fs.readFile(path.join(notes,file+'.md'),'utf8'),/项目说明/);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log('PASS protected',file);continue
     }
     const missing=!position&&shape!=='embedded'
     const notice=frame.locator('.lmd-paste-notice[role=status]')
     if(missing){await notice.waitFor();assert.equal(await frame.getByRole('dialog').count(),0)
       const n=await notice.evaluate(el=>({focus:el.contains(document.activeElement),pass:getComputedStyle(el).pointerEvents,visible:el.getBoundingClientRect().width>0}))
       assert.deepEqual(n,{focus:false,pass:'none',visible:true});assert.ok(await pane.evaluate(el=>el===document.activeElement||el.contains(document.activeElement)))
     }else assert.equal(await notice.count(),0,'no warning for a fully recoverable paste')
     const read=()=>pane.evaluate(el=>el instanceof HTMLTextAreaElement?el.value:el.textContent)
     for(let i=0;i<100&&!(await read()).includes('结束');i++)await p.waitForTimeout(45)
     assert.match(await read(),/结束/)
     if(shape==='immediate-edit'){await p.keyboard.type('TYPING-DURING-TOAST');assert.match(await read(),/TYPING-DURING-TOAST/);await p.keyboard.press('Control+z');for(let i=0;i<80&&(await read()).includes('TYPING-DURING-TOAST');i++)await p.waitForTimeout(30);assert.match(await read(),/结束/);assert.doesNotMatch(await read(),/TYPING-DURING-TOAST/)}
     await p.keyboard.press('Control+z');for(let i=0;i<75&&(await read()).includes('结束');i++)await p.waitForTimeout(30)
     assert.match(await read(),position?/LEFT-MID-RIGHT/:/REPLACE-ME/);await p.keyboard.press('Control+y')
     for(let i=0;i<75&&!(await read()).includes('结束');i++)await p.waitForTimeout(30)
     assert.match(await read(),/结束/)
     const put=p.waitForResponse(r=>r.ok()&&r.request().method()==='PUT'&&r.url().endsWith('/content'));await p.keyboard.press('Control+s');await put
     const md=await fs.readFile(path.join(notes,file+'.md'),'utf8')
     if(position){
       const boundaries=shape==='start'?['DESTBEGIN','LEFT-MID-RIGHT']:shape==='end'?['LEFT-MID-RIGHT','LISTA']:
         shape==='mid'?['LEFT','-MID-RIGHT']:shape==='span'?['LEFT','RIGHT']:shape==='cell'?['| C','ELL |']:['- L','ISTA']
       const a=md.indexOf(boundaries[0]),b=md.indexOf(boundaries[1]);assert.ok(a>=0&&a<md.indexOf('项目说明')&&md.indexOf('结束')<b,shape+': '+md)
     }
     assert.match(md,/## 项目说明/);assert.match(md,/\*\*重要\*\*/);assert.match(md,/\[参考资料\]\(https:\/\/example.test\/project\)/);assert.match(md,/[-*+] 首项/);assert.match(md,/[-*+] 次项/);assert.match(md,/\|\s*列甲\s*\|\s*列乙/);assert.match(md,/```[\s\S]*let value = 42;[\s\S]*```/)
     const urls=!position&&!['embedded','svg'].includes(shape)
     const expectedPixels=urls?0:shape==='svg'?1:2
     assert.equal(posts.length,expectedPixels);const refs=[...md.matchAll(/!\[PHOTO[01]\]\(([^)]+?)#localmd-scale=85\)/g)].map(m=>m[1]);assert.equal(refs.length,expectedPixels,md)
     assert.ok(!md.includes('data:image/'),'never leave invalid inline pixels')
     if(urls){for(let i=0;i<2;i++)assert.ok(md.includes('[PHOTO'+i+']('+origin+'/'+i+'.png)'),md);assert.doesNotMatch(md,/!\[PHOTO/)}
     else{
       const at=refs.map(x=>md.indexOf(x));assert.ok(md.indexOf('首项')<at[0]&&at[0]<md.indexOf('列甲'))
       if(refs.length>1)assert.ok(at[1]>at[0]&&at[1]<md.indexOf('let value'))
       for(const [i,k] of refs.entries()){const f=path.resolve(notes,k);assert.equal(path.dirname(f).startsWith(images),true);const raw=await sharp(f).removeAlpha().raw().toBuffer({resolveWithObject:true});assert.deepEqual([raw.info.width,raw.info.height],shapes[i]);assert.equal(raw.data.subarray(0,3).toString('hex'),colors[i].slice(1))}
     }
     await p.reload();await ready();if(mode!=='wys'){await p.getByRole('button',{name:modes.wys,exact:true}).click();await ready()}
     const rich=frame.locator('.vditor-wysiwyg>.vditor-reset:visible')
     if(expectedPixels)await rich.locator('li img').first().waitFor();if(expectedPixels===2)await rich.locator('td img').first().waitFor()
     const dims=await rich.locator('img[data-lmd-src]').evaluateAll(xs=>Promise.all(xs.map(async x=>{await x.decode();return [x.naturalWidth,x.naturalHeight]})));assert.deepEqual(dims,shapes.slice(0,expectedPixels))
     if(urls)for(let i=0;i<2;i++)assert.equal(await rich.locator('a[href="'+origin+'/'+i+'.png"]').count(),1)
     assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log('PASS',file)
   }catch(error){console.error('FAILED',mode,shape,error);throw error}finally{await ctx.close()}
 }
}finally{await browser?.close();await app?.close();if(donor)await new Promise(resolve=>donor.close(resolve));assert.equal(path.dirname(base),path.resolve(os.tmpdir()));assert.match(path.basename(base),/^localmd-web-clipboard-/);await fs.rm(base,{recursive:true,force:true,maxRetries:3})}

// Keep all format-arbitration coverage in this mandatory browser release leaf.
if(!args.length)await import('./clipboard-format-fallback.browser.mjs')
