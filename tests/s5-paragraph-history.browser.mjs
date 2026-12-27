// Real Chrome ordinary paragraph boundaries. The exact expected native
// Markdown is separately defined per original mode, not read back from UI.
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
const modes=Object.keys(labels),head='Alpha\u{1f600}',tail='Beta',side='Keep tail.',f='First\u{1f600}',f2='Alpha',s='Second\u{1f30d}',s2='Beta'
const scenarios={
 split:start=>({before:head+tail+'\n\n'+side+'\n',after:head+(start==='sv'?'\n':'\n\n')+tail+'\n\n'+side+'\n',range:{anchor:head.length,focus:head.length},key:'Enter',afterCaret:head.length+(start==='sv'?1:2)}),
 soft:start=>({before:head+'\n'+tail+'\n\n'+side+'\n',after:head+'\n'+tail+'q\n\n'+side+'\n',range:{anchor:head.length+1+tail.length,focus:head.length+1+tail.length},key:'q',afterCaret:head.length+1+tail.length+1}),
 selection:start=>({before:f+f2+'\n\n'+s+s2+'\n\n'+side+'\n',after:f+'q'+s2+'\n\n'+side+'\n',range:{anchor:f.length+f2.length+2+s.length,focus:f.length},key:'q',afterCaret:f.length+1})
}
const cases=Object.keys(scenarios).flatMap(scenario=>modes.flatMap((start,i)=>modes.filter(m=>m!==start).flatMap((dest,j)=>['fast','settled'].map(pace=>({id:[scenario,start,dest,pace].join('-'),scenario,start,dest,pace,bom:(i+j)%2===0,...scenarios[scenario](start)}))))).filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(cases.length)
const enc=(c,text)=>Buffer.from((c.bom?'\ufeff':'')+text.replaceAll('\n',c.bom?'\r\n':'\n'))
const sha=b=>createHash('sha256').update(b).digest('hex')
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s5-paragraph-history-')),notes=path.join(tmp,'notes')
const out=process.env.QA_EVIDENCE;assert(out);await(await fs.open(out,'wx')).close()
const report={directTarget:process.env.QA_PARAGRAPH_DIRECT==='1',commit:process.env.QA_COMMIT??'isolated',csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),editor:sha(await fs.readFile('dist/web/editor.html')),cases:[],cleanup:{},external:[],errors:[]}
let service,browser,ctx
const write=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const poll=async(fn,stage,ms=5500)=>{const stop=Date.now()+ms;do{if(await fn())return;await new Promise(r=>setTimeout(r,50))}while(Date.now()<stop);throw Error('timeout '+stage)}
try{
 await fs.mkdir(notes);for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),enc(c,c.before));await fs.writeFile(path.join(notes,'Lobby.md'),'# Lobby\n')
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
 const tcp=net.createServer();await new Promise((r,j)=>tcp.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=tcp.address().port;await new Promise(r=>tcp.close(r));assert.notEqual(cfg.server.port,17680)
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port});browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1400,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{const qa=window.qaParagraph={events:[],wire:[]};if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false');const native=MessagePort.prototype.postMessage;MessagePort.prototype.postMessage=function(data,...rest){if(['state','change','historyChange','historyReceipt','historySync'].includes(data?.type))qa.wire.push(structuredClone(data));return Reflect.apply(native,this,[data,...rest])};for(const type of ['keydown','input','beforeinput','pointerdown'])addEventListener(type,e=>qa.events.push({type,key:e.key,data:e.data,input:e.inputType,trusted:e.isTrusted,t:performance.timeOrigin+performance.now(),text:e.target?.textContent?.slice(0,100)}),true)})
 const lobby=await ctx.newPage();await lobby.goto(service.ticket());await lobby.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await lobby.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return(await r.json()).docs});await lobby.close()
 for(const c of cases){const p=await ctx.newPage(),row={...c,stage:'open',receipts:[],snapshots:[],puts:[],saves:[]};p.setDefaultTimeout(9000);report.cases.push(row);const doc=docs.find(x=>x.path===c.id+'.md');assert(doc);const file=path.join(notes,doc.path),apiPath='/api/docs/'+encodeURIComponent(doc.docId);p.on('request',r=>{const u=new URL(r.url());if(r.method()==='PUT'&&u.pathname.startsWith(apiPath+'/')&&/\/(content$|drafts\/)/.test(u.pathname))row.puts.push({kind:u.pathname.endsWith('/content')?'content':'draft',source:r.postDataJSON()?.text})});p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html'));let m=c.start
  const pane=mode=>f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible'), modeButton=mode=>p.getByRole('button',{name:labels[mode],exact:true})
  const ready=async mode=>{await f.locator('html[data-mode='+mode+']').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await pane(mode).waitFor();await poll(()=>pane(mode).evaluate(el=>el instanceof HTMLTextAreaElement?!el.readOnly&&!el.disabled:el.isContentEditable),'editable '+mode);m=mode}
  const change=async mode=>{if(await fr().evaluate(()=>document.documentElement.dataset.mode)!==mode)await modeButton(mode).click();await ready(mode)}
  // Read only actual simple visible projection, preserving explicit DOM soft
  // breaks. The expected source is independently defined, not serialized DOM.
  const inspect=()=>pane(m).evaluate(el=>{
    if(el instanceof HTMLTextAreaElement)return {text:el.value,source:true,focused:document.activeElement===el,anchor:el.selectionDirection==='backward'?el.selectionEnd:el.selectionStart,focus:el.selectionDirection==='backward'?el.selectionStart:el.selectionEnd,html:el.outerHTML}
    const ps=[...el.querySelectorAll(':scope > p')],txt=n=>n instanceof Text?n.data:n instanceof HTMLBRElement?'\n':n instanceof HTMLElement&&n.tagName==='WBR'?'':n.textContent
    const paragraphs=ps.map(x=>[...x.childNodes].map(txt).join('').replaceAll('\u200b','')),s=getSelection()
    const point=(node,off)=>{let prior=0;for(const [i,b] of ps.entries()){
      if(b===node||b.contains(node)){let local=0,j=0;for(const child of b.childNodes){if(node===b&&off===j)return prior+local;if(child===node&&child instanceof Text)return prior+local+child.data.slice(0,off).replaceAll('\u200b','').length;if(child.contains(node))return null;local+=txt(child).replaceAll('\u200b','').length;j++}return node===b&&off===j?prior+local:null}prior+=paragraphs[i].length+2
    }return null}
    return {paragraphs,source:false,focused:document.activeElement===el,anchor:point(s.anchorNode,s.anchorOffset),focus:point(s.focusNode,s.focusOffset),selected:s.toString(),html:el.outerHTML}
  })
  const snapshot=async label=>{const it=await inspect();row.snapshots.push({label,mode:m,...it});return it}
  const assertProjected=async expected=>{const match=it=>it.source?it.text===expected:JSON.stringify(it.paragraphs)===JSON.stringify(expected.replace(/\n$/,'').split('\n\n'));await poll(async()=>match(await inspect()),'exact visible target projection');const it=await inspect();if(it.source)assert.equal(it.text,expected);else assert.deepEqual(it.paragraphs,expected.replace(/\n$/,'').split('\n\n'))}
  // Select through exact known fixture block topology, then send a trusted
  // browser key. Offsets use UTF16 and are never obtained via substring guess.
  const place=async(range,original)=>{if(m==='sv')await pane(m).click();else {if(process.env.QA_PARAGRAPH_DIRECT!=='1')await pane(m).click();await pane(m).locator(':scope > p').first().click()}await pane(m).evaluate((el,{range,original})=>{
    if(el instanceof HTMLTextAreaElement){el.focus();el.setSelectionRange(Math.min(range.anchor,range.focus),Math.max(range.anchor,range.focus),range.anchor>range.focus?'backward':'forward');return}
    const ps=[...el.querySelectorAll(':scope > p')],texts=original.replace(/\n$/,'').split('\n\n')
    const point=off=>{let start=0;for(const [i,t] of texts.entries()){if(off>=start&&off<=start+t.length){
     let left=off-start; const w=document.createTreeWalker(ps[i],NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT,{acceptNode:n=>n instanceof Text||n instanceof HTMLBRElement?NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_SKIP})
     for(let n=w.nextNode();n;n=w.nextNode()){if(n instanceof Text){if(left<=n.length)return [n,left];left-=n.length}else if(n instanceof HTMLBRElement){if(left===0)return [n.parentNode,[...n.parentNode.childNodes].indexOf(n)];left--}}throw Error('no exact point '+off)}start+=t.length+2}throw Error('no source paragraph '+off)}
    const [a,ao]=point(range.anchor),[b,bo]=point(range.focus);getSelection().setBaseAndExtent(a,ao,b,bo)
  },{range,original})}
  // First actual editable indication, no stability wait/retry. Keep all
  // original exact accepted-receipt, selected text, and disk assertions.
  const editable=async()=>poll(async()=>p.evaluate(()=>window.qaParagraph.wire.filter(x=>x.type==='state').at(-1)?.history?.editable===true),'first host editable indication',8000)
  const save=async expected=>{const n=row.puts.filter(x=>x.kind==='content').length;const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===apiPath+'/content'),p.keyboard.press('Control+s')]);assert(res.ok());assert.equal(await res.finished(),null);assert.equal(res.request().postDataJSON().text,expected);const disk=await fs.readFile(file);assert.deepEqual(disk,enc(c,expected));assert.equal(row.puts.filter(x=>x.kind==='content').length,n+1);row.saves.push({expected,sha:sha(disk),status:res.status()});await editable()}
  const receipt=async(expected,count)=>poll(async()=>{const a=await p.evaluate(()=>window.qaParagraph.wire.filter(x=>x.type==='historyReceipt'&&x.accepted));return a.length===count&&a.at(-1)?.text===expected},'accepted history receipt')
  try{
   await p.goto(service.origin+'/?doc='+encodeURIComponent(doc.docId));await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await change(m);await snapshot('before')
   row.stage='place exact selection';await place(c.range,c.before);const initial=await snapshot('before-selection');assert.equal(initial.anchor,c.range.anchor);assert.equal(initial.focus,c.range.focus);assert(initial.focused);if(m!=='sv'){const ghost=initial.html.endsWith('<p data-block="0">\u200b</p></pre>');assert.equal(ghost,process.env.QA_PARAGRAPH_DIRECT!=='1','fixture must exercise actual trailing placeholder or clean target')}
   const box=await modeButton(c.dest).boundingBox();assert(box);row.stage='native edit and switch';await p.keyboard.press(c.key);if(c.pace==='settled')await p.waitForTimeout(250);await p.mouse.click(box.x+box.width/2,box.y+box.height/2);await ready(c.dest)
   await snapshot('after-native-target');await assertProjected(c.after);assert.deepEqual(await fs.readFile(file),enc(c,c.before));assert.equal(row.puts.filter(x=>x.kind==='content').length,0)
   const events=await fr().evaluate(()=>window.qaParagraph.events),host=await p.evaluate(()=>window.qaParagraph.events);const input=events.findLast(e=>e.type==='input'),click=host.findLast(e=>e.type==='pointerdown'&&e.text?.includes(labels[c.dest]));row.inputToModeMs=click&&input?click.t-input.t:null
   await pane(m).click();row.stage='save edited';await save(c.after);row.stage='cross undo';await p.keyboard.press('Control+z');await p.waitForTimeout(160);await snapshot('undo-observed');await receipt(c.before,1);await assertProjected(c.before);const undone=await snapshot('undo-exact');assert(undone.focused);assert.equal(undone.anchor,c.range.anchor);assert.equal(undone.focus,c.range.focus)
   row.stage='save undo';await save(c.before);row.stage='cross redo';await p.keyboard.press('Control+y');await receipt(c.after,2);await assertProjected(c.after);const redone=await snapshot('redo-exact');assert(redone.focused);assert.equal(redone.anchor,c.afterCaret);assert.equal(redone.focus,c.afterCaret)
   row.stage='redo save reopen';await save(c.after);row.historyBeforeReload=await p.evaluate(()=>window.qaParagraph.wire.filter(x=>x.type==='historyReceipt'||x.type==='state'));await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await change('sv');assert.equal(await pane('sv').inputValue(),c.after);assert.deepEqual(await fs.readFile(file),enc(c,c.after));row.pass=true
  }catch(e){row.error=String(e.message).slice(0,700)}finally{try{row.receipts=await p.evaluate(()=>window.qaParagraph.wire.filter(x=>x.type==='historyReceipt'||x.type==='state'));row.childWire=await fr()?.evaluate(()=>window.qaParagraph.wire)}catch{}await p.close();await write();console.log(JSON.stringify({id:c.id,pass:!!row.pass,stage:row.stage,error:row.error,fast:row.inputToModeMs,saves:row.saves.length}))}
 }
}finally{await ctx?.close();report.cleanup.pages=ctx?.pages().length??0;await browser?.close();await service?.close();report.cleanup.portReleased=true;const rp=await fs.realpath(tmp);if(path.dirname(rp)===await fs.realpath(os.tmpdir())&&path.basename(rp).startsWith('localmd-s5-paragraph-history-')){await fs.rm(rp,{recursive:true,force:true,maxRetries:5});report.cleanup.fixtureRemoved=true}await write()}
assert.deepEqual(report.external,[]);assert.deepEqual(report.errors,[]);assert(report.cases.every(c=>c.pass),'plain paragraph history contract')
