// End-to-end proof on an actual built LocalMD host plus random loopback port.
// UI-only mutation (actual settings, block commands, real keyboard and saves);
// read-only file/clipboard and request assertions; disposable fixture notes.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {createServer as http} from 'node:http'
import {once} from 'node:events'
import {chromium} from 'playwright'
import {parse as parseYaml} from 'yaml'
import {createHash} from 'node:crypto'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
import {fixtureWriteLease} from './browser-fixture-write-lease.mjs'

const labels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const raw='Alpha\n\n\nBravo\n\nTail\n',edited='Bravo\n\nAlpha\n\nTail\n',rawMove='Bravo\n\n\nAlpha\n\nTail\n'
const matrix=[
 {id:'wys-draft-crlf',mode:'wysiwyg',other:'sv',third:'ir',direct:false,conversion:true,encoded:true},
 {id:'ir-direct-crlf',mode:'ir',other:'wysiwyg',third:'sv',direct:true,conversion:true,encoded:true},
 {id:'sv-source-crlf',mode:'sv',other:'sv',third:'sv',direct:false,conversion:true,encoded:true},
 {id:'wys-disabled',mode:'wysiwyg',direct:false,conversion:false,encoded:true},
 {id:'ir-disabled',mode:'ir',direct:false,conversion:false,encoded:false},
]
const cases=matrix.filter(c=>new RegExp(process.argv[2]||'.').test(c.id));assert(cases.length)
const encode=(c,s)=>Buffer.from(c.encoded?'\ufeff'+s.replaceAll('\n','\r\n'):s)
const sha=x=>createHash('sha256').update(x).digest('hex')
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-block-portable-host-')),notes=path.join(tmp,'notes')
const report={editor:sha(await fs.readFile('dist/web/editor.html')),csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),cases:[],cleanup:{},pageErrors:[],external:[]}
const output=process.env.QA_EVIDENCE
if(output)await(await fs.open(output,'wx')).close()
const log=async()=>{if(output)await fs.writeFile(output,JSON.stringify(report,null,2))}
const poll=async(f,name,ms=10000)=>{const stop=Date.now()+ms;do{if(await f())return;await new Promise(r=>setTimeout(r,55))}while(Date.now()<stop);throw Error('wait '+name)}
const normalizeEol=s=>s.replaceAll('\r\n','\n')
let api,browser,receiver,port
try{
 await fs.mkdir(notes);for(const c of cases){const f=path.join(notes,c.id+'.md');await fs.writeFile(f,encode(c,raw));await fs.utimes(f,new Date(1700000000000),new Date(1700000000000))}
 await fs.writeFile(path.join(notes,'Lobby.md'),'Safe fixture lobby\n')
 receiver=http((_q,s)=>{s.setHeader('content-type','text/html');s.end('<textarea aria-label="Clipboard witness"></textarea>')}).listen(0,'127.0.0.1');await once(receiver,'listening')
 const reserve=http().listen(0,'127.0.0.1');await once(reserve,'listening');port=reserve.address().port;await new Promise(ok=>reserve.close(ok))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parseYaml(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
 await fs.writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
 cfg.server.port=port;cfg.ui.mode='sv';cfg.save.mode='manual'
 api=await createServer(cfg);await api.app.listen({host:'127.0.0.1',port})
 const origin='http://127.0.0.1:'+port,recv='http://127.0.0.1:'+receiver.address().port
 browser=await chromium.launch({...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),headless:true,args:['--disable-background-networking','--disable-sync']})
 report.browser=browser.version()
 for(const c of cases){
  const disk=path.join(notes,c.id+'.md'),r={...c,actions:[],writes:[],pass:false};report.cases.push(r)
  const context=await browser.newContext({viewport:{width:1366,height:910}});await context.grantPermissions(['clipboard-read','clipboard-write'],{origin})
  await context.route(u=>/^https?:/.test(u.href)&&![origin,recv].includes(u.origin),route=>{report.external.push(route.request().url());return route.abort()})
  // Instrument only actual host messages and real browser events for
  // evidence; never synthesize app messages or mutate editor state.
  await context.addInitScript(()=>{
   const events=window.qaPortableHost={events:[],wire:[]}
   const native=MessagePort.prototype.postMessage
   MessagePort.prototype.postMessage=function(data,...args){events.wire.push(data);return native.call(this,data,...args)}
   for(const t of ['keydown','beforeinput','input','pointerdown','copy','cut'])addEventListener(t,e=>events.events.push({t,key:e.key,input:e.inputType,trusted:e.isTrusted}),true)
  })
  const p=await context.newPage(),sinkPage=await context.newPage();p.setDefaultTimeout(10000);p.on('pageerror',e=>report.pageErrors.push(c.id+': '+e.message))
  p.on('request',q=>{if(q.method()==='PUT'&&q.url().endsWith('/content'))r.writes.push(q.postDataJSON()?.text)})
  await sinkPage.goto(recv);const sink=sinkPage.getByRole('textbox',{name:'Clipboard witness'})
  const b=name=>p.getByRole('button',{name,exact:true}),frame=p.frameLocator('iframe.lmd-editor'),actualFrame=()=>p.frames().find(x=>x.url().includes('/editor.html'))
  const ready=async()=>await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const pane=mode=>mode==='sv'?frame.locator('textarea.vditor-sv:visible'):frame.locator('.vditor-'+mode+' > .vditor-reset:visible')
  const editable=async mode=>{await ready();await fixtureWriteLease(p,frame,mode==='sv'?frame.locator('textarea.vditor-sv:visible:not([readonly])'):frame.locator('.vditor-'+mode+' > .vditor-reset[contenteditable=true]:visible'))}
  const file=async name=>{const root=p.locator('.root-row').first();if(await root.getAttribute('aria-expanded')!=='true')await root.click();await p.locator('button.file-row').filter({hasText:name}).first().click();await poll(async()=>await p.title()===name.slice(0,-3),'active document title: '+name);await ready()}
  const mode=async m=>{if(await actualFrame()?.evaluate(()=>document.documentElement.dataset.mode)!==m)await b(labels[m]).click();await ready();await poll(async()=>await actualFrame()?.evaluate(()=>document.documentElement.dataset.mode)===m,'mode '+m);await pane(m).waitFor()}
  const settings=async(fn)=>{await b('设置').click();const d=p.getByRole('dialog',{name:'设置',exact:true});await d.getByRole('tab',{name:'编辑与保存',exact:true}).click();await fn(d);await d.getByRole('button',{name:'关闭对话框'}).click()}
  const switchPref=async(d,name,value)=>{const sw=d.getByRole('switch',{name,exact:true});if(await sw.getAttribute('aria-checked')!==String(value))await sw.click();assert.equal(await sw.getAttribute('aria-checked'),String(value))}
  const launch=frame.getByRole('button',{name:'块操作',exact:true}),rows=frame.getByRole('listbox',{name:'文档块'}).getByRole('option')
  const diskSame=async text=>assert.deepEqual(await fs.readFile(disk),encode(c,text))
  let persisted=raw
  const save=async text=>{
   const before=r.writes.length
   if(text===persisted){await p.keyboard.press('Control+s');await new Promise(ok=>setTimeout(ok,250));assert.equal(r.writes.length,before);await diskSame(text);return}
   const response=p.waitForResponse(resp=>resp.request().method()==='PUT'&&resp.url().endsWith('/content'))
   await p.keyboard.press('Control+s');const res=await response;assert.ok(res.ok(),String(res.status()));await res.finished()
   assert.equal(res.request().postDataJSON().text,text);assert.equal(r.writes.length,before+1);await poll(async()=>(await fs.readFile(disk)).equals(encode(c,text)),'physical BOM/CRLF bytes')
   persisted=text;r.actions.push('Ctrl+S exact bytes '+sha(await fs.readFile(disk)))
  }
  const copy=async(label,expected)=>{
   const before=r.writes.length,stamp=(await fs.stat(disk)).mtimeNs??(await fs.stat(disk)).mtimeMs,toast=p.locator('.workspace-toast')
   if(await toast.isVisible())await toast.getByRole('button',{name:'关闭提示'}).click().catch(()=>{})
   await b('更多').click();await p.getByRole('menuitem',{name:label,exact:true}).click()
   await toast.filter({hasText:label==='复制原文'?'已复制原文':'已复制 Markdown 内容'}).waitFor()
   await sinkPage.bringToFront();await sink.fill('');await sink.click();await sinkPage.keyboard.press('Control+v');assert.equal(normalizeEol(await sink.inputValue()),expected,label);await p.bringToFront()
   assert.equal(r.writes.length,before);await diskSame(persisted);assert.equal((await fs.stat(disk)).mtimeNs??(await fs.stat(disk)).mtimeMs,stamp)
   r.actions.push(label+' verified real clipboard; zero mutation')
  }
  const focus=async m=>{if(m==='sv')await pane(m).click();else await pane(m).locator(':scope > p').first().click();assert.ok(await pane(m).evaluate(e=>e.ownerDocument.activeElement===e))}
  const visible=async(m,s)=>{if(m==='sv'){await poll(async()=>await pane(m).inputValue()===s,'exact SV source');return}const expected=s.trimEnd().split(/\n{2,}/);await poll(async()=>JSON.stringify(await pane(m).locator(':scope > p').allTextContents())===JSON.stringify(expected),'root text projection')}
  const receipt=async text=>poll(async()=> (await p.evaluate(()=>window.qaPortableHost.wire.filter(x=>x?.type==='historyReceipt'&&x.accepted))).some(x=>x.text===text),'host replay acceptance')
  try{
   r.stage='setup';await p.goto(api.ticket());await ready();await file('Lobby.md')
   await settings(async d=>{
    await switchPref(d,'块状编辑',true);await switchPref(d,'默认允许 Markdown 格式转换',c.conversion)
    if(c.direct){await d.getByRole('radio',{name:'直写模式',exact:true}).click();await poll(async()=>await d.getByRole('radio',{name:'直写模式',exact:true}).isChecked(),'direct mode selection')}
   })
   await file(c.id+'.md');await mode(c.mode)
   r.stage='open no mutation and guard';await diskSame(raw);assert.equal(r.writes.length,0)
   if(!c.conversion){
    await frame.locator('#guard').waitFor({state:'visible'});assert.equal(await launch.isVisible(),false);await copy('复制原文',raw);await mode('sv');await editable('sv');await visible('sv',raw);await diskSame(raw);assert.equal(r.writes.length,0);r.pass=true;r.stage='done';continue
   }
   await editable(c.mode)
   await visible(c.mode,raw)
   await copy('复制原文',raw)
   // Toggle the block feature while a normalized opening view is displayed.
   await settings(d=>switchPref(d,'块状编辑',false));await launch.waitFor({state:'hidden'})
   await settings(d=>switchPref(d,'块状编辑',true));await launch.waitFor()
   await copy('复制 Markdown 内容',raw)
   assert.equal(r.writes.length,0)
   r.stage='explicit move'
   const after=c.mode==='sv'?rawMove:edited
   await launch.click();await rows.nth(0).click();await frame.getByRole('button',{name:'下移选中的块'}).click()
   await visible(c.mode,after)
   await copy('复制原文',after)
   assert.equal(r.writes.length,0);await diskSame(raw)
   r.stage='Ctrl+S first';await focus(c.mode);await save(after)
   r.stage='cross undo';await mode(c.other);await editable(c.other);await focus(c.other);await p.keyboard.press('Control+z')
   if(c.mode!==c.other)await receipt(raw)
   await visible(c.other,raw);await copy('复制原文',raw);await diskSame(after);await focus(c.other);await save(raw)
   r.stage='cross redo';await mode(c.third);await editable(c.third);await focus(c.third);await p.keyboard.press('Control+y')
   if(c.other!==c.third)await receipt(after)
   await visible(c.third,after);await copy('复制原文',after);await diskSame(raw);await focus(c.third);await save(after)
   r.stage='ordinary edit after redo';await mode(c.mode);await editable(c.mode)
   if(c.mode==='sv'){await pane(c.mode).click();await p.keyboard.press('Control+End');await p.keyboard.press('ArrowLeft')}
   else{await pane(c.mode).locator(':scope > p').last().click();await p.keyboard.press('End')}
   await p.keyboard.insertText('q')
   const typed=after.replace('Tail\n','Tailq\n')
   await visible(c.mode,typed);await copy('复制 Markdown 内容',typed);await diskSame(after)
   await focus(c.mode);await save(typed)
   r.stage='reload and exact disk';await p.reload();await ready();await mode('sv');await visible('sv',typed);await diskSame(typed);assert.equal(r.writes.length,4)
   r.pass=true;r.stage='done'
  }catch(e){r.error=String(e.stack??e.message).slice(0,1500);try{r.diagnostic=await actualFrame()?.evaluate(()=>({tip:document.querySelector('.vditor-tip')?.textContent,guard:document.querySelector('#guard')?.textContent,mode:document.documentElement.dataset.mode,wire:window.qaPortableHost?.wire.slice(-15)}));r.hostWire=await p.evaluate(()=>window.qaPortableHost.wire.slice(-15));r.host=await p.locator('body').innerText()}catch{}}
  finally{console.log(JSON.stringify({id:r.id,pass:r.pass,stage:r.stage,error:r.error,actions:r.actions.length,writes:r.writes.length}));await context.close();await log()}
 }
}finally{
 await browser?.close();await api?.close();if(receiver)await new Promise(ok=>receiver.close(ok))
 if(port){const check=http();await new Promise((ok,no)=>check.once('error',no).listen(port,'127.0.0.1',ok));await new Promise(ok=>check.close(ok));report.cleanup.portReleased=true}
 const real=await fs.realpath(tmp);if(path.dirname(real)===await fs.realpath(os.tmpdir())&&path.basename(real).startsWith('localmd-block-portable-host-')){await fs.rm(real,{recursive:true,force:true,maxRetries:5});report.cleanup.fixtureRemoved=true}
 report.cleanup.browserClosed=true;await log()
}
assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.external,[]);assert(report.cases.every(c=>c.pass),'integrated host contract')
