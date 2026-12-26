// Real editor and real Chromium key events; synthetic note roots only.
// CDP Input.imeSetComposition drives Blink composition, not a Windows IME candidate window.
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-key-contract-'))
const byte=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const modes=['wysiwyg','ir','sv'],labels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const small='# Heading\n\nLEFT_MIDDLE_RIGHT\n\n- item one\n- item two\n\nEND.\n'
const large=small+'\n'+Array.from({length:175},(_,i)=>'## Section '+i+'\n\n'+('Ordinary words for a local editor sample. '.repeat(18)).trimEnd()).join('\n\n')+'\n'
const variants=process.argv.slice(2).length?process.argv.slice(2):['navigation','readonly','composition']
const out=process.env.QA_EVIDENCE,report={results:[],pageErrors:[],external:[]}
let svc,browser,ctx
try{
 const read=path.join(tmp,'readonly'),edit=path.join(tmp,'edit');await fs.mkdir(read);await fs.mkdir(edit)
 for(const v of variants)for(const m of modes)await fs.writeFile(path.join(v==='readonly'?read:edit,v+'-'+m+'.md'),byte(v==='navigation'?large:small))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'edit',access:'edit',path:edit},{id:'read',access:'read',path:read}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'imgs')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.save.draftDelayMs=200;cfg.save.draftMaxWaitMs=450;cfg.ui.mode='wysiwyg'
 const port=net.createServer();await new Promise((r,j)=>port.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=port.address().port;await new Promise(r=>port.close(r))
 svc=await createServer(cfg);await svc.app.listen({port:cfg.server.port,host:'127.0.0.1'})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chromium=browser.version()
 ctx=await browser.newContext({viewport:{width:1280,height:850}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
   window.qaKeyStats={trusted:0,input:0,compose:[],large:0};const s=window.qaKeyStats
   window.addEventListener('keydown',e=>{if(e.isTrusted)s.trusted++},true);window.addEventListener('input',()=>s.input++,true)
   for(const name of ['compositionstart','compositionupdate','compositionend'])window.addEventListener(name,e=>s.compose.push({name,content:e.data,trusted:e.isTrusted}),true)
   let adapter
   Object.defineProperty(window,'localLute',{configurable:true,get(){return adapter},set(prepare){adapter=(...args)=>{const l=prepare(...args);for(const name of ['VditorDOM2Md','VditorIRDOM2Md']){if(typeof l[name]!=='function')continue;const old=l[name].bind(l);l[name]=(...a)=>{if(typeof a[0]==='string'&&a[0].length>=100000)s.large++;return old(...a)}}return l}}})
 })
 for(const kind of variants)for(const m of modes){
   const id=kind+'-'+m,file=path.join(kind==='readonly'?read:edit,id+'.md'),original=await fs.readFile(file),p=await ctx.newPage()
   const r={id,puts:[],stage:'open'};report.results.push(r);p.setDefaultTimeout(22000);p.on('pageerror',e=>report.pageErrors.push({id,message:e.message}))
   p.on('request',q=>{if(q.method()==='PUT'&&/\/(content$|drafts\/)/.test(new URL(q.url()).pathname))r.puts.push(new URL(q.url()).pathname.split('/').pop())})
   try{
    const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(fr=>fr.url().includes('/editor.html'))
    await p.goto(svc.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(id+'.md');await p.getByRole('option').filter({hasText:id+'.md'}).first().click();await p.waitForFunction(n=>document.title===n,id);await ready()
    const sample=f.locator('textarea.vditor-sv:visible'),pane=f.locator('.vditor-'+m+' > .vditor-reset:visible')
    const modeButton=p.getByRole('button',{name:labels[m],exact:true})
    if (!await modeButton.isVisible() || !await modeButton.isEnabled()) {if(kind!=='readonly')throw Error('editor modes unavailable');r.derivedMode=await fr().evaluate(()=>document.documentElement.dataset.mode)} else {await modeButton.click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
    const actualMode=r.derivedMode||m
    const field=f.locator(actualMode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+actualMode+' > .vditor-reset:visible')
    r.stage='focus'
    if(actualMode==='sv'){await field.click();await p.keyboard.press('Control+Home');await p.keyboard.press('ArrowDown');await p.keyboard.press('ArrowDown');await p.keyboard.press('Home')}
    else{await field.locator('p').filter({hasText:'LEFT_MIDDLE_RIGHT'}).first().click();await p.keyboard.press('Home')}
    await p.waitForTimeout(400);r.puts=[];await fr().evaluate(()=>{Object.assign(window.qaKeyStats,{trusted:0,input:0,large:0,compose:[]})})
    r.stage=kind
    if(kind==='navigation'){
      const t=performance.now();for(let i=0;i<3;i++)for(const key of ['ArrowRight','Shift+ArrowRight','ArrowLeft','End','ArrowDown','ArrowUp','Home'])await p.keyboard.press(key)
      r.dispatchMs=Math.round(performance.now()-t);await p.waitForTimeout(650)
      r.stats=await fr().evaluate(()=>window.qaKeyStats);assert.equal(r.stats.input,0);assert.equal(r.stats.large,0,'navigation performed full-document conversion');assert.equal(r.puts.length,0);assert.deepEqual(await fs.readFile(file),original);assert.ok(r.stats.trusted>=21)
    }else if(kind==='readonly'){
      r.editable=await field.evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly:e.isContentEditable);assert.equal(r.editable,false)
      for(const key of ['ArrowRight','Shift+ArrowRight','ArrowDown','ArrowUp','Backspace','Delete','Enter','Shift+Enter','x','Control+s'])await p.keyboard.press(key)
      await p.waitForTimeout(650);r.stats=await fr().evaluate(()=>window.qaKeyStats);assert.deepEqual(await fs.readFile(file),original);assert.equal(r.puts.length,0);assert.equal(r.stats.input,0)
    }else{
      const session=await ctx.newCDPSession(p)
      await session.send('Input.imeSetComposition',{text:'拼',selectionStart:1,selectionEnd:1});await session.send('Input.imeSetComposition',{text:'拼音',selectionStart:2,selectionEnd:2})
      await p.keyboard.press('Control+s');await p.waitForTimeout(350);r.uncommittedPuts=r.puts.slice();assert.deepEqual(await fs.readFile(file),original,'committed tentative IME text')
      await session.send('Input.insertText',{text:'拼音'});await session.detach();await p.waitForTimeout(380)
      r.stats=await fr().evaluate(()=>window.qaKeyStats);assert.ok(r.stats.compose.some(e=>e.name==='compositionstart'&&e.trusted),'no Blink composition start');assert.ok(r.stats.compose.some(e=>e.name==='compositionupdate'&&e.trusted&&e.content==='拼音'),'no Blink candidate update');assert.ok(r.stats.compose.some(e=>e.name==='compositionend'&&e.content==='拼音'),'candidate was not committed')
      const saved=p.waitForResponse(resp=>resp.request().method()==='PUT'&&resp.url().endsWith('/content')&&resp.ok());await p.keyboard.press('Control+s');await saved
      r.result=await fs.readFile(file,'utf8');assert.deepEqual(await fs.readFile(file),byte(small.replace('LEFT_','拼音LEFT_')),'committed text/position or adjacent block changed');assert.equal(r.uncommittedPuts.length,0,'tentative IME sent')
    }
    r.pass=true
   }catch(e){r.error=e.message.slice(0,450);r.iframeState=await frSafe(p);r.body=await p.locator('body').innerText().then(v=>v.slice(0,500)).catch(()=>null)}
   finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));console.log(JSON.stringify({id,pass:r.pass,stage:r.stage,error:r.error,stats:r.stats?{...r.stats,compose:r.stats.compose.length}:null,dispatchMs:r.dispatchMs}))}
 }
}finally{
 await ctx?.close();await browser?.close();await svc?.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));if(path.dirname(tmp)===os.tmpdir()&&path.basename(tmp).startsWith('LocalMD-key-contract-'))await fs.rm(tmp,{recursive:true,force:true})
}
assert.ok(report.results.every(r=>r.pass));assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.external,[])

async function frSafe(p){let f=p.frames().find(fr=>fr.url().includes('/editor.html'));return f?.evaluate(()=>({body:document.body.innerText.slice(0,600),mode:document.documentElement.dataset.mode})).catch(()=>null)}
