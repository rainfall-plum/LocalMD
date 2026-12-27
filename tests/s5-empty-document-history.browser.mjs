// Real Chrome: empty physical Markdown, first native text, mode switch,
// exact host acknowledgement, UTF-16 caret restoration and persisted bytes.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const modes=Object.keys(labels),cases=modes.flatMap((start,i)=>modes.filter(m=>m!==start).flatMap((dest,j)=>['fast','settled'].map(pace=>({id:[start,dest,pace].join('-'),start,dest,pace,bom:(i+j)%2===0})))).filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(cases.length)
const encoded=(c,text)=>Buffer.from((c.bom?'\ufeff':'')+text)
const sha=b=>createHash('sha256').update(b).digest('hex')
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s5-empty-history-')),notes=path.join(tmp,'notes')
const out=process.env.QA_EVIDENCE;assert(out);await(await fs.open(out,'wx')).close()
const report={commit:process.env.QA_COMMIT??'isolated',csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),editor:sha(await fs.readFile('dist/web/editor.html')),cases:[],cleanup:{},external:[],errors:[]}
let service,browser,ctx
const write=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const poll=async(fn,stage,ms=5000)=>{const stop=Date.now()+ms;do{if(await fn())return;await new Promise(r=>setTimeout(r,40))}while(Date.now()<stop);throw Error('timeout '+stage)}
try{
 await fs.mkdir(notes);for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),encoded(c,''));await fs.writeFile(path.join(notes,'Lobby.md'),'# Lobby\n')
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
 const tcp=net.createServer();await new Promise((r,j)=>tcp.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=tcp.address().port;await new Promise(r=>tcp.close(r));assert.notEqual(cfg.server.port,17680)
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1400,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{const qa=window.qaEmptyHistory={events:[],wire:[],native:[]};if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false');const native=MessagePort.prototype.postMessage;MessagePort.prototype.postMessage=function(data,...rest){if(['state','change','historyChange','historyReceipt','historySync'].includes(data?.type))qa.wire.push(structuredClone(data));return Reflect.apply(native,this,[data,...rest])};for(const type of ['keydown','input','beforeinput','pointerdown'])addEventListener(type,e=>qa.events.push({type,key:e.key,data:e.data,input:e.inputType,trusted:e.isTrusted,t:performance.timeOrigin+performance.now(),text:e.target?.textContent?.slice(0,100)}),true)})
 const lobby=await ctx.newPage();await lobby.goto(service.ticket());await lobby.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await lobby.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return(await r.json()).docs});await lobby.close()
 for(const c of cases){const p=await ctx.newPage();p.setDefaultTimeout(8000);const row={...c,stage:'open',receipts:[],snapshots:[],puts:[],saves:[]};report.cases.push(row);const doc=docs.find(x=>x.path===c.id+'.md');assert(doc);const file=path.join(notes,doc.path),apiPath='/api/docs/'+encodeURIComponent(doc.docId)
  p.on('request',r=>{const u=new URL(r.url());if(r.method()==='PUT'&&u.pathname.startsWith(apiPath+'/')&&/\/(content$|drafts\/)/.test(u.pathname))row.puts.push({kind:u.pathname.endsWith('/content')?'content':'draft',source:r.postDataJSON()?.text})});p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html'));let m=c.start
  const pane=mode=>f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
  const modeButton=mode=>p.getByRole('button',{name:labels[mode],exact:true})
  const ready=async mode=>{await f.locator('html[data-mode='+mode+']').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await pane(mode).waitFor();await poll(()=>pane(mode).evaluate(el=>el instanceof HTMLTextAreaElement?!el.readOnly&&!el.disabled:el.isContentEditable),'editable '+mode);m=mode}
  const change=async mode=>{if(await fr().evaluate(()=>document.documentElement.dataset.mode)!==mode)await modeButton(mode).click();await ready(mode)}
  const visible=()=>pane(m).evaluate(el=>el instanceof HTMLTextAreaElement?el.value:el.textContent.replaceAll('\u200b','').replace(/^\n$/,''))
  const snapshot=async label=>{row.snapshots.push({label,mode:m,...await pane(m).evaluate(el=>{const s=getSelection(),a=s?.anchorNode,b=s?.focusNode;return {html:el.outerHTML,value:el instanceof HTMLTextAreaElement?el.value:null,focused:document.activeElement===el,selection:el instanceof HTMLTextAreaElement?{start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection}:{anchor:a?.nodeName,anchorText:a?.nodeValue,anchorOffset:s?.anchorOffset,focus:b?.nodeName,focusText:b?.nodeValue,focusOffset:s?.focusOffset,inside:el.contains(a)&&el.contains(b)}}})})}
  const exactSave=async expected=>{const n=row.puts.filter(x=>x.kind==='content').length;const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===apiPath+'/content'),p.keyboard.press('Control+s')]);assert(res.ok());assert.equal(await res.finished(),null);assert.equal(res.request().postDataJSON().text,expected);const disk=await fs.readFile(file);assert.deepEqual(disk,encoded(c,expected));assert.equal(row.puts.filter(x=>x.kind==='content').length,n+1);row.saves.push({expected,sha:sha(disk),status:res.status()});await poll(()=>p.evaluate(()=>window.qaEmptyHistory.wire.findLast(x=>x.type==='state')?.history?.editable===true),'host editability restored after save')}
  const receipt=async(expected,count)=>{await poll(async()=>{const a=await p.evaluate(()=>window.qaEmptyHistory.wire.filter(x=>x.type==='historyReceipt'&&x.accepted));return a.length===count&&a.at(-1)?.text===expected},'accepted history receipt '+JSON.stringify(expected))}
  try{
   await p.goto(service.origin+'/?doc='+encodeURIComponent(doc.docId));await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await change(m)
   assert.equal(await visible(),'');await snapshot('initial-empty');await pane(m).click({position:{x:100,y:14}});await snapshot('initial-focused')
   const box=await modeButton(c.dest).boundingBox();assert(box)
   row.stage='first-real-edit and mode switch';await p.keyboard.press('q');if(c.pace==='settled')await p.waitForTimeout(250);await p.mouse.click(box.x+box.width/2,box.y+box.height/2);await ready(c.dest);await poll(async()=>await visible()==='q','first q')
   await snapshot('changed-target')
   const events=await fr().evaluate(()=>window.qaEmptyHistory.events);const host=await p.evaluate(()=>window.qaEmptyHistory.events);const i=events.findLast(e=>e.type==='input'&&e.data==='q');const click=host.findLast(e=>e.type==='pointerdown'&&e.text?.includes(labels[c.dest]));row.inputToModeMs=click&&i?click.t-i.t:null;assert(i?.trusted)
   await pane(m).click();row.stage='save q';await exactSave('q')
   row.stage='cross undo to empty';await p.keyboard.press('Control+z');await p.waitForTimeout(240);await snapshot('undo-observed');await receipt('',1);await poll(async()=>await visible()==='','visible empty');await snapshot('undo-empty');assert(row.snapshots.at(-1).focused);if(m==='sv'){const s=row.snapshots.at(-1).selection;assert.equal(s.start,0);assert.equal(s.end,0);assert(['none','forward','backward'].includes(s.direction))}else {const s=row.snapshots.at(-1).selection;assert(s.inside);assert.equal(s.anchor,'PRE');assert.equal(s.focus,'PRE');assert.equal(s.anchorOffset,0);assert.equal(s.focusOffset,0)}
   row.stage='save empty';await exactSave('');row.stage='cross redo q';await p.keyboard.press('Control+y');await receipt('q',2);await poll(async()=>await visible()==='q','visible redo q');await snapshot('redo-q');assert(row.snapshots.at(-1).focused)
   row.stage='redo save reopen';await exactSave('q');await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await change('sv');assert.equal(await pane('sv').inputValue(),'q');assert.deepEqual(await fs.readFile(file),encoded(c,'q'));row.pass=true
  }catch(e){row.error=String(e.message).slice(0,700)}finally{try{row.receipts=await p.evaluate(()=>window.qaEmptyHistory.wire.filter(x=>x.type==='historyReceipt'||x.type==='state'));row.childWire=await fr()?.evaluate(()=>window.qaEmptyHistory.wire)}catch{}await p.close();await write();console.log(JSON.stringify({id:c.id,pass:!!row.pass,stage:row.stage,error:row.error,fast:row.inputToModeMs,saves:row.saves.length}))}
 }
}finally{await ctx?.close();report.cleanup.pages=ctx?.pages().length??0;await browser?.close();await service?.close();report.cleanup.portReleased=true;const rp=await fs.realpath(tmp);if(path.dirname(rp)===await fs.realpath(os.tmpdir())&&path.basename(rp).startsWith('localmd-s5-empty-history-')){await fs.rm(rp,{recursive:true,force:true,maxRetries:5});report.cleanup.fixtureRemoved=true}await write()}
assert.deepEqual(report.external,[]);assert.deepEqual(report.errors,[]);assert(report.cases.every(c=>c.pass),'empty-document history contract')
