// Native Windows Chrome history correctness at and above the cross-mode
// proof source budget. The cap is UTF-16 units, not encoded file bytes.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const MAX=256*1024, target='Target\u{1f600}', changedTarget=target+'q'
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'},modes=Object.keys(labels)
const message='\u65e0\u6cd5\u786e\u8ba4\u5207\u6362\u6a21\u5f0f\u524d\u7684\u9009\u533a\uff0c\u4e0d\u80fd\u64a4\u9500\u8fd9\u4e00\u6b65\uff0c\u5373\u4f7f\u56de\u5230\u539f\u6a21\u5f0f\u4e5f\u662f\u5982\u6b64\u3002\u6587\u6863\u672a\u6539\u53d8\u3002'
function source(len){
 const prefix='Budget anchor\n\n'+target+'\n\n',parts=[prefix];let remaining=len-prefix.length-1
 const block='Filler '+('abcdefghij '.repeat(89))+'end\n\n'
 while(remaining>block.length+100){parts.push(block);remaining-=block.length}
 parts.push('z'.repeat(remaining),'\n');const text=parts.join('');assert.equal(text.length,len);return text
}
const cases=modes.flatMap((start,i)=>[false,true].map(over=>({id:start+'-'+(over?'over':'exact'),start,dest:modes[(i+1)%3],over,beforeLen:over?MAX+1:MAX-1}))).filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(cases.length)
const bom=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),sha=b=>createHash('sha256').update(b).digest('hex')
const out=process.env.QA_EVIDENCE;assert(out);await(await fs.open(out,'wx')).close();const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s5-history-budget-')),notes=path.join(tmp,'notes')
let browser,ctx,svc;const report={csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),editor:sha(await fs.readFile('dist/web/editor.html')),cases:[],external:[],errors:[],cleanup:{}}
const write=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const poll=async(fn,label,ms=20000)=>{const end=Date.now()+ms;do{const val=await fn();if(val)return val;await new Promise(r=>setTimeout(r,80))}while(Date.now()<end);throw Error('timeout '+label)}
try{
 await fs.mkdir(notes);for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bom(source(c.beforeLen)));await fs.writeFile(path.join(notes,'Lobby.md'),'# Lobby\n')
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
 const tcp=net.createServer();await new Promise((r,j)=>tcp.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=tcp.address().port;await new Promise(r=>tcp.close(r));assert.notEqual(cfg.server.port,17680);svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1350,height:850}});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{
  const q=window.qaBudget={wire:[],events:[],lastChange:'',lastAccepted:undefined}
  if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false')
  const real=MessagePort.prototype.postMessage
  MessagePort.prototype.postMessage=function(data,...rest){
   if(data?.type==='change')q.lastChange=data.value
   if(data?.type==='historyReceipt'&&data.accepted)q.lastAccepted=data.text
   if(['state','change','historyChange','historyReceipt'].includes(data?.type))q.wire.push({type:data.type,accepted:data.accepted,reason:data.reason,requestId:data.requestId,editable:data.history?.editable??data.editable,mode:data.mode,len:(data.value??data.next??data.text)?.length,time:performance.timeOrigin+performance.now()})
   return Reflect.apply(real,this,[data,...rest])
  }
  for(const type of ['keydown','input','beforeinput'])addEventListener(type,e=>q.events.push({type,key:e.key,data:e.data,trusted:e.isTrusted,time:performance.timeOrigin+performance.now()}),true)
 })
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor({timeout:20000});const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');assert(r.ok);return(await r.json()).docs;function assert(x){if(!x)throw Error('catalog')}});await boot.close()
 for(const c of cases){const p=await ctx.newPage(),row={...c,stage:'open',pass:false,writes:[],selections:[],tips:[],host:[],child:[]};report.cases.push(row);p.setDefaultTimeout(22000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message));const before=source(c.beforeLen),after=before.replace(target,changedTarget),doc=docs.find(x=>x.path===c.id+'.md');assert(doc);const file=path.join(notes,doc.path),apiPath='/api/docs/'+encodeURIComponent(doc.docId);let m=c.start,contentPuts=0
  p.on('request',r=>{if(r.method()==='PUT'&&new URL(r.url()).pathname===apiPath+'/content')contentPuts++})
  const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html')),pane=()=>f.locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible'),warning=()=>f.getByText(message,{exact:true})
  const stable=async()=>{let since=0,last=-1;await poll(async()=>{const x=await p.evaluate(()=>{const r=window.qaBudget.wire.filter(x=>x.type==='state');return {count:r.length,editable:r.at(-1)?.editable===true}});if(!x.editable){last=x.count;since=0;return false}if(!since||last!==x.count){last=x.count;since=Date.now()}return Date.now()-since>=600},'host editability stable')}
  const mode=async dest=>{if(await fr().evaluate(()=>document.documentElement.dataset.mode)!==dest)await p.getByRole('button',{name:labels[dest],exact:true}).click();m=dest;await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await pane().waitFor();await poll(()=>pane().evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly&&!e.disabled:e.isContentEditable),'editable pane');await stable()}
  const focus=async token=>{if(m==='sv'){await pane().click();await pane().evaluate((el,s)=>{const at=el.value.indexOf(s)+s.length;if(at<0)throw Error('token');el.focus();el.setSelectionRange(at,at)},token)}else{const par=pane().locator(':scope > p').filter({hasText:token}).first();await par.click();await par.evaluate((e,t)=>{const n=[...e.childNodes].find(n=>n instanceof Text&&n.data.includes(t));if(!n)throw Error('target text');getSelection().collapse(n,n.data.indexOf(t)+t.length)},token)}}
  const actual=async text=>{const expected=text===before?target:changedTarget;await poll(async()=>m==='sv'?await pane().inputValue()===text:await pane().locator(':scope > p').nth(1).textContent()===expected,'visible target')}
  const changed=async text=>{await poll(()=>fr().evaluate(s=>window.qaBudget.lastChange===s,text),'exact native canonical source');await actual(text)}
  const accepted=async(text,n)=>{await poll(async()=>p.evaluate(({text,n})=>window.qaBudget.lastAccepted===text&&window.qaBudget.wire.filter(x=>x.type==='historyReceipt'&&x.accepted).length===n,{text,n}),'exact cross host receipt');await actual(text)}
  const caret=async text=>{const expected=text===before?target:changedTarget;const s=await pane().evaluate((el,token)=>{
   if(el instanceof HTMLTextAreaElement)return {focused:document.activeElement===el,ok:el.selectionStart===el.value.indexOf(token)+token.length&&el.selectionEnd===el.selectionStart,at:el.selectionStart}
   const s=getSelection(),a=s.anchorNode instanceof Element?s.anchorNode:s.anchorNode?.parentElement,par=a?.closest('p');if(!par||par.textContent!==token||!s.isCollapsed)return {focused:document.activeElement===el,ok:false}
   const r=document.createRange();r.selectNodeContents(par);r.setEnd(s.anchorNode,s.anchorOffset);return {focused:document.activeElement===el,ok:r.toString().length===token.length,at:r.toString().length}
  },expected);row.selections.push({mode:m,expected:expected.length,...s});assert(s.focused&&s.ok,'restored exact target caret')}
  const save=async text=>{const n=contentPuts;const [r]=await Promise.all([p.waitForResponse(x=>x.request().method()==='PUT'&&new URL(x.url()).pathname===apiPath+'/content'),p.keyboard.press('Control+s')]);assert(r.ok());assert.equal(await r.finished(),null);assert.equal(r.request().postDataJSON().text,text);const b=await fs.readFile(file);assert.deepEqual(b,bom(text));assert.equal(contentPuts,n+1);row.writes.push({len:text.length,sha:sha(b),status:r.status()});await stable()}
  try{
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await mode(c.start);await actual(before);assert.deepEqual(await fs.readFile(file),bom(before))
   if(c.over){row.stage='fresh cross boundary must be silent';await mode(c.dest);await focus(target);await p.keyboard.press('Control+z');await p.waitForTimeout(250);assert(!await warning().isVisible());assert.equal(await fr().evaluate(()=>window.qaBudget.wire.filter(x=>x.type==='historyChange').length),0);row.tips.push('fresh-silent');await mode(c.start)}
   row.stage='native large first edit';await focus(target);await p.keyboard.press('q');await changed(after);assert.equal(contentPuts,0);assert.deepEqual(await fs.readFile(file),bom(before))
   if(c.over){
    row.stage='native same-mount undo redo';await p.keyboard.press('Control+z');await changed(before);await p.keyboard.press('Control+y');await changed(after);await save(after)
    row.stage='actual unsupported cross attempt';await mode(c.dest);await focus(changedTarget);await p.keyboard.press('Control+z');await warning().waitFor();row.tips.push('one-actual-missed-edit-warning');await actual(after)
    assert.equal(await fr().evaluate(()=>window.qaBudget.wire.filter(x=>x.type==='historyChange').length),0);assert.equal(contentPuts,1);assert.deepEqual(await fs.readFile(file),bom(after))
    await warning().waitFor({state:'hidden',timeout:9000});await p.keyboard.press('Control+z');await p.waitForTimeout(250);assert(!await warning().isVisible());row.tips.push('repeat-silent');await actual(after)
   }else{
    row.stage='exact cap cross undo redo';assert.equal(after.length,MAX);await save(after);await mode(c.dest);await focus(changedTarget);await p.keyboard.press('Control+z');await accepted(before,1);await poll(()=>pane().evaluate(el=>document.activeElement===el),'undo focus');await caret(before);await save(before)
    await p.keyboard.press('Control+y');await accepted(after,2);await poll(()=>pane().evaluate(el=>document.activeElement===el),'redo focus');await caret(after);await save(after);assert.equal(contentPuts,3)
   }
   row.stage='reopen';row.childBeforeReload=await fr().evaluate(()=>({wire:window.qaBudget.wire,events:window.qaBudget.events}));await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await mode('sv');assert.equal(await pane().inputValue(),after);assert.deepEqual(await fs.readFile(file),bom(after));row.pass=true
  }catch(e){row.error=String(e.message).slice(0,900)}finally{try{row.host=await p.evaluate(()=>window.qaBudget.wire);row.child=await fr()?.evaluate(()=>window.qaBudget.wire)}catch{}await p.close();await write();console.log(JSON.stringify({id:c.id,pass:row.pass,stage:row.stage,error:row.error,writes:row.writes.length,tips:row.tips}))}
 }
}finally{await ctx?.close();report.cleanup.pages=ctx?.pages().length??0;await browser?.close();await svc?.close();report.cleanup.portReleased=true;const r=await fs.realpath(tmp);if(path.dirname(r)===await fs.realpath(os.tmpdir())&&path.basename(r).startsWith('localmd-s5-history-budget-')){await fs.rm(r,{recursive:true,force:true,maxRetries:5});report.cleanup.fixtureRemoved=true}await write()}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert(report.cases.every(c=>c.pass),'history budget correctness')
