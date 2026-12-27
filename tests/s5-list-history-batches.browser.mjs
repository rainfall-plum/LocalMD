// Real rich list owner: fast typing followed by actual Tab/Shift+Tab must
// produce separate accepted native history groups, not an invented delta.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const modes=['wysiwyg','ir'],labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const wrap=s=>'# Anchor\n\nPrefix\n\n'+s+'\n\nTail.\n'
const cases=modes.flatMap(start=>[false,true].map(outdent=>({id:start+'-'+(outdent?'outdent':'indent'),start,dest:start==='ir'?'sv':'ir',key:outdent?'Shift+Tab':'Tab',target:outdent?'Child':'Same',typedTarget:outdent?'Chqild':'Saqme',before:wrap(outdent?'- Parent\n  - Child':'- Same\n- Same'),typed:wrap(outdent?'- Parent\n  - Chqild':'- Same\n- Saqme'),after:wrap(outdent?'- Parent\n- Chqild':'- Same\n  - Saqme')}))).filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(cases.length)
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),sha=b=>createHash('sha256').update(b).digest('hex')
const out=process.env.QA_EVIDENCE;assert(out);await(await fs.open(out,'wx')).close()
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s5-list-batches-')),notes=path.join(tmp,'notes')
let browser,ctx,svc;const report={csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),editor:sha(await fs.readFile('dist/web/editor.html')),cases:[],external:[],errors:[],cleanup:{}}
const write=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const poll=async(fn,label,ms=7500)=>{const end=Date.now()+ms;do{const x=await fn();if(x)return x;await new Promise(r=>setTimeout(r,45))}while(Date.now()<end);throw Error('timeout '+label)}
try{
 await fs.mkdir(notes);for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.before));await fs.writeFile(path.join(notes,'Lobby.md'),'# Lobby\n')
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
 const tcp=net.createServer();await new Promise((r,j)=>tcp.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=tcp.address().port;await new Promise(r=>tcp.close(r));assert.notEqual(cfg.server.port,17680);svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port});browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1350,height:850}});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{
  const q=window.qaBatches={wire:[],native:[],commands:[],events:[]},time=()=>performance.timeOrigin+performance.now()
  if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false')
  const actual=MessagePort.prototype.postMessage;MessagePort.prototype.postMessage=function(data,...rest){if(['state','change','historyChange','historyReceipt'].includes(data?.type))q.wire.push({...structuredClone(data),time:time()});return Reflect.apply(actual,this,[data,...rest])}
  if(window!==parent){
   let native,tab,tokens=new WeakMap(),serial=0
   Object.defineProperty(window,'localNativeHistory',{configurable:true,get:()=>native,set:value=>{native={...value,receipt(owner,receipt){q.native.push({time:time(),...structuredClone(receipt)});return value.receipt?.(owner,receipt)}}}})
   Object.defineProperty(window,'localListHistoryTab',{configurable:true,get:()=>tab,set:value=>{tab={before(owner,outdent){const token=value.before(owner,outdent);let id;if(token)tokens.set(token,id=++serial);q.commands.push({phase:'before',time:time(),outdent,token:id??null});return token},after(owner,token,outdent,changed){q.commands.push({phase:'after',time:time(),outdent,token:tokens.get(token),changed});return value.after(owner,token,outdent,changed)}}}})
   for(const type of ['keydown','input','beforeinput'])addEventListener(type,e=>q.events.push({type,key:e.key,data:e.data,input:e.inputType,trusted:e.isTrusted,time:time()}),true)
  }
 })
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog');return(await r.json()).docs});await boot.close()
 for(const c of cases){const p=await ctx.newPage(),row={...c,stage:'open',native:[],commands:[],host:[],child:[],saves:[],selections:[]};report.cases.push(row);p.setDefaultTimeout(10000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message));const doc=docs.find(x=>x.path===c.id+'.md');assert(doc);const file=path.join(notes,doc.path),apiPath='/api/docs/'+encodeURIComponent(doc.docId);let m=c.start,writes=0
  p.on('request',r=>{if(r.method()==='PUT'&&new URL(r.url()).pathname===apiPath+'/content')writes++})
  const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html')),pane=()=>f.locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible')
  const change=async mode=>{if(await fr().evaluate(()=>document.documentElement.dataset.mode)!==mode)await p.getByRole('button',{name:labels[mode],exact:true}).click();m=mode;await f.locator('html[data-mode='+mode+']').waitFor({state:'attached'});await pane().waitFor()}
  const stable=async()=>{let steady=0,last=-1;await poll(async()=>{const s=await p.evaluate(()=>{const states=window.qaBatches.wire.filter(x=>x.type==='state');return {n:states.length,editable:states.at(-1)?.history?.editable===true}});if(!s.editable){steady=0;last=s.n;return false}if(!steady||s.n!==last){steady=Date.now();last=s.n}return Date.now()-steady>=600},'host editable')}
  const changed=async text=>poll(async()=>{const w=await fr().evaluate(()=>window.qaBatches.wire.filter(e=>e.type==='change'));return w.at(-1)?.value===text},'native canonical source')
  const receipt=async(text,n)=>poll(async()=>{const a=await p.evaluate(()=>window.qaBatches.wire.filter(e=>e.type==='historyReceipt'&&e.accepted));return a.length===n&&a.at(-1)?.text===text},'cross receipt '+n)
  const targetOffset=(text,label,offset)=>text.lastIndexOf(label)+offset
  const selection=async(label,expectedText,expectedOffset)=>{
   const s=await pane().evaluate((e,label)=>{if(e instanceof HTMLTextAreaElement)return {a:e.selectionStart,b:e.selectionEnd,focused:document.activeElement===e,text:e.value}
    const sel=getSelection(),owner=n=>(n instanceof Element?n:n?.parentElement)?.closest('li'),a=owner(sel.anchorNode),b=owner(sel.focusNode),last=[...e.querySelectorAll('li')].at(-1)
    const pos=(li,n,o)=>{if(!li||li!==last)return null;const r=document.createRange();r.selectNodeContents(li);r.setEnd(n,o);return r.toString().replaceAll('\u200b','').length}
    return {a:pos(a,sel.anchorNode,sel.anchorOffset),b:pos(b,sel.focusNode,sel.focusOffset),focused:document.activeElement===e,label:last?.textContent,inside:a===last&&b===last,html:e.innerHTML}
   },label);row.selections.push({label,expectedOffset,mode:m,...s});assert(s.focused);if(m==='sv'){assert.equal(s.text,expectedText);assert.equal(s.a,targetOffset(expectedText,label,expectedOffset));assert.equal(s.b,s.a)}else{assert.equal(s.label,label);assert(s.inside);assert.equal(s.a,expectedOffset);assert.equal(s.b,expectedOffset)}
  }
  const actualSave=async text=>{const old=writes;const [r]=await Promise.all([p.waitForResponse(x=>x.request().method()==='PUT'&&new URL(x.url()).pathname===apiPath+'/content'),p.keyboard.press('Control+s')]);assert(r.ok());assert.equal(await r.finished(),null);assert.equal(r.request().postDataJSON().text,text);const data=await fs.readFile(file);assert.deepEqual(data,bytes(text));assert.equal(writes,old+1);row.saves.push({text,sha:sha(data)});await stable()}
  try{
    await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await change(c.start);await pane().locator('li').last().click();await pane().locator('li').last().evaluate(e=>{const n=[...e.childNodes].find(n=>n instanceof Text);if(!n)throw Error('no target text');getSelection().collapse(n,2)});await p.waitForTimeout(200);await selection(c.target,c.before,2)
    row.stage='fast typing then real list key';await p.keyboard.press('q');await p.keyboard.press(c.key);await changed(c.after);await selection(c.typedTarget,c.after,3)
    const native=await fr().evaluate(()=>window.qaBatches.native),events=await fr().evaluate(()=>window.qaBatches.events),commands=await fr().evaluate(()=>window.qaBatches.commands)
    const q=events.find(e=>e.type==='input'&&e.data==='q'),tab=events.find(e=>e.type==='keydown'&&e.key==='Tab');assert(q?.trusted&&tab?.trusted);row.inputToTabMs=tab.time-q.time;assert(row.inputToTabMs<90,'not a truly fast pending native group')
    const pushes=native.filter(r=>r.kind==='snapshot'&&r.classification==='projectionChanged'&&r.time>=q.time);assert.equal(pushes.length,2);assert.deepEqual(pushes.map(r=>r.origin),['pending','explicit']);assert.notEqual(pushes[0].step.id,pushes[1].step.id);row.pushes=pushes;row.commandPair=commands;row.inputTabEvents=[q,tab];assert.deepEqual(commands.map(x=>[x.phase,x.changed??null]),[['before',null],['after',true]]);assert(commands[0].token&&commands[0].token===commands[1].token)
    assert.deepEqual(await fs.readFile(file),bytes(c.before));assert.equal(writes,0)
    row.stage='native undo separates Tab';await p.keyboard.press('Control+z');await changed(c.typed);await selection(c.typedTarget,c.typed,3)
    row.stage='native undo prior typing';await p.keyboard.press('Control+z');await changed(c.before);assert.deepEqual(await fs.readFile(file),bytes(c.before))
    row.stage='native redo typing and Tab';await p.keyboard.press('Control+y');await changed(c.typed);await p.keyboard.press('Control+y');await changed(c.after);await selection(c.typedTarget,c.after,3)
    row.stage='persist after native sequence';await actualSave(c.after)
    row.stage='cross switch undo separate';await change(c.dest);await stable();await pane().click();await p.keyboard.press('Control+z');await receipt(c.typed,1);await poll(()=>pane().evaluate(e=>document.activeElement===e),'cross focus');await selection(c.typedTarget,c.typed,3)
    await p.keyboard.press('Control+z');await receipt(c.before,2);await poll(()=>pane().evaluate(e=>document.activeElement===e),'cross focus');await selection(c.target,c.before,2);await actualSave(c.before)
    row.stage='cross redo separate';await p.keyboard.press('Control+y');await receipt(c.typed,3);await poll(()=>pane().evaluate(e=>document.activeElement===e),'cross focus');await selection(c.typedTarget,c.typed,3)
    await p.keyboard.press('Control+y');await receipt(c.after,4);await poll(()=>pane().evaluate(e=>document.activeElement===e),'cross focus');await selection(c.typedTarget,c.after,3);await actualSave(c.after)
    row.stage='reopen';await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await change('sv');assert.equal(await pane().inputValue(),c.after);assert.deepEqual(await fs.readFile(file),bytes(c.after));assert.equal(writes,3);row.pass=true
  }catch(e){row.error=String(e.message).slice(0,1000)}finally{try{row.host=await p.evaluate(()=>window.qaBatches.wire);const evidence=await fr()?.evaluate(()=>window.qaBatches);if(evidence){row.native=evidence.native;row.commands=evidence.commands;row.child=evidence.wire;row.events=evidence.events}}catch{}await p.close();await write();console.log(JSON.stringify({id:c.id,pass:!!row.pass,stage:row.stage,error:row.error,ms:row.inputToTabMs,saves:row.saves.length}))}
 }
}finally{await ctx?.close();report.cleanup.pages=ctx?.pages().length??0;await browser?.close();await svc?.close();report.cleanup.portReleased=true;const r=await fs.realpath(tmp);if(path.dirname(r)===await fs.realpath(os.tmpdir())&&path.basename(r).startsWith('localmd-s5-list-batches-')){await fs.rm(r,{recursive:true,force:true,maxRetries:5});report.cleanup.fixtureRemoved=true}await write()}
assert.deepEqual(report.external,[]);assert.deepEqual(report.errors,[]);assert(report.cases.every(c=>c.pass),'native/cross structural history batches')
