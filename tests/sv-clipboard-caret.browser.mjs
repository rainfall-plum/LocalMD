// Real Windows Chrome trusted clipboard/keyboard contract. Windows may
// normalize OS clipboard line endings; keep the requested AND actual payload.
// The explicitly synthetic raw clipboard controls exercise all unmodified
// line-ending spellings, NOT trusted clipboard or cross-mode history claims.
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
const base='START_KEEP.\n\nALPHA\u{1f600} TARGET OMEGA.\n\nTAIL_KEEP.\n',mid=base.indexOf('TARGET'),right=mid+6
const fence='BEFORE_KEEP.\n\n```text\nALPHA\u{1f600} TARGET OMEGA.\n```\n\nAFTER_KEEP.\n',list='BEFORE_KEEP.\n\n- Parent\n  - TARGET OMEGA\n- Tail\n\nAFTER_KEEP.\n',table='BEFORE_KEEP.\n\n| A | B |\n| --- | --- |\n| TARGET | Tail |\n\nAFTER_KEEP.\n'
const sourceCases=[
 ['mid-crlf','P\r\nQ',mid,mid,{history:true}],
 ['empty-lines','P\r\n\r\nQ\r\nR',mid,right,{}],
 ['reverse-mixed','\u4e2d\r\nQ\nR\rT\u{1f30d}',right,mid,{history:true}],
 ['head-lf','P\nQ',0,0,{bom:false,eol:'\n'}],
 ['tail-crlf','P\r\nQ',base.length,base.length,{}],
 ['single-emoji','\u{1f680}Q',mid,mid,{}],
 ['select-head','P\r\nQ',0,5,{}],
 ['select-tail','P\r\nQ',base.indexOf('TAIL_KEEP.'),base.length-1,{}],
 ['full-select','P\r\nQ',base.length,0,{}],
 ['raw-cr','P\rQ',mid,mid,{synthetic:true}],
 ['terminal-crlf','P\r\nQ\r\n',mid,right,{}],
 ['lone-cr','A\rB',mid,mid,{}],
 ['lf-file','P\r\nQ',mid,right,{bom:false,eol:'\n'}],
 ['bom-no-final','P\r\nQ',mid,mid,{source:base.slice(0,-1)}],
 ['fence','P\r\nQ',fence.indexOf('TARGET'),fence.indexOf('TARGET')+6,{source:fence}],
 ['list','P\r\nQ',list.indexOf('TARGET'),list.indexOf('TARGET')+6,{source:list}],
 ['table','P\r\nQ',table.indexOf('TARGET'),table.indexOf('TARGET')+6,{source:table}],
 ['spreadsheet','A\tB\r\nC\tD',mid,right,{spreadsheet:true,expectedInsert:'| A | B |\n| --- | --- |\n| C | D |'}],
 ['raw-lf','P\nQ',mid,mid,{synthetic:true}],
 ['raw-crlf','P\r\nQ\r\nR',mid,mid,{synthetic:true}],
 ['raw-mixed','P\r\nQ\nR\rS\u{1f600}',right,mid,{synthetic:true}],
 ['ime','P\r\nQ',mid,mid,{ime:true}],
 ['readonly','P\r\nQ',mid,mid,{readOnly:true}],
]
const plain='START_KEEP.\n\nTARGET\n\nTAIL_KEEP.\n',a=plain.indexOf('TARGET'),b=a+6
const cases=[...sourceCases.map(([id,clip,anchor,focus,opt])=>({id,clip,anchor,focus,source:base,mode:'sv',bom:true,eol:'\r\n',...opt})),...['wysiwyg','ir'].map(dest=>({id:'cross-'+dest,clip:'X\r\n\r\nY',anchor:b,focus:a,source:plain,mode:'sv',dest,bom:true,eol:'\r\n'})),...['wysiwyg','ir'].map(mode=>({id:'rich-control-'+mode,clip:'X\r\n\r\nY',anchor:b,focus:a,source:plain,mode,rich:true,bom:true,eol:'\r\n'}))].filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(cases.length)
const norm=s=>s.replace(/\r\n?/g,'\n'),bytes=(c,s)=>Buffer.from((c.bom?'\ufeff':'')+s.replaceAll('\n',c.eol)),sha=b=>createHash('sha256').update(b).digest('hex')
const out=process.env.QA_EVIDENCE;assert(out);await(await fs.open(out,'wx')).close()
const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-s6-sv-clipboard-')),notes=path.join(temp,'notes'),readonly=path.join(temp,'readonly')
const report={digest:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),editor:sha(await fs.readFile('dist/web/editor.html')),cases:[],errors:[],external:[],cleanup:{}};let svc,browser,ctx
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const poll=async(fn,stage,ms=9000)=>{const until=Date.now()+ms;do{const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,50))}while(Date.now()<until);throw Error('timeout '+stage)}
function observe(){
 const qa=window.qaPaste={events:[],wire:[],active:false};if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false')
 const native=MessagePort.prototype.postMessage;MessagePort.prototype.postMessage=function(data,...rest){if(['state','change','historyChange','historyReceipt','historySync'].includes(data?.type))qa.wire.push(structuredClone(data));return Reflect.apply(native,this,[data,...rest])}
 for(const type of ['keydown','beforeinput','input','paste','compositionstart','compositionend'])addEventListener(type,e=>{if(type==='compositionstart')qa.active=true;const row={type,key:e.key,data:e.data,input:e.inputType,active:qa.active,trusted:e.isTrusted,composing:e.isComposing,target:e.target?.nodeName,t:performance.now(),clipboard:type==='paste'?{text:e.clipboardData?.getData('text/plain'),types:Array.from(e.clipboardData?.types??[])}:undefined};qa.events.push(row);if(type==='compositionend')qa.active=false;if(type==='paste')setTimeout(()=>row.prevented=e.defaultPrevented,0)},true)
}
try{
 await fs.mkdir(notes);await fs.mkdir(readonly);await fs.writeFile(path.join(notes,'Lobby.md'),'# Lobby\n');for(const c of cases)await fs.writeFile(path.join(c.readOnly?readonly:notes,c.id+'.md'),bytes(c,c.source))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'},{id:'read',path:readonly,access:'read'}];Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});cfg.lan.sharesFile=path.join(temp,'shares.yaml');Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
 const tcp=net.createServer();cfg.server.port=await new Promise((ok,no)=>tcp.once('error',no).listen(0,'127.0.0.1',()=>ok(tcp.address().port)));await new Promise(ok=>tcp.close(ok));assert.notEqual(cfg.server.port,17680);svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port});report.port=cfg.server.port
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1400,height:900}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin});await ctx.addInitScript(observe);await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await boot.evaluate(async()=>(await(await fetch('/api/catalog')).json()).docs);await boot.close();const lobby=docs.find(d=>d.path==='Lobby.md');assert(lobby)
 for(const c of cases){
  const doc=docs.find(x=>x.path===c.id+'.md'),p=await ctx.newPage(),r={id:c.id,kind:c.synthetic?'synthetic-raw':'trusted',requested:c.clip,stage:'open',puts:[],saves:[],projections:[]};assert(doc);report.cases.push(r)
  const file=path.join(c.readOnly?readonly:notes,c.id+'.md'),orig=await fs.readFile(file),originalStat=(await fs.stat(file,{bigint:true})).mtimeNs,api='/api/docs/'+encodeURIComponent(doc.docId)
  p.setDefaultTimeout(15000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message));p.on('request',q=>{const u=new URL(q.url());if(q.method()==='PUT'&&u.origin===svc.origin&&/\/(content$|drafts\/)/.test(u.pathname))r.puts.push({path:u.pathname,source:q.postDataJSON()?.text??null})})
  const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html'));let mode=c.mode
  const pane=()=>f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const choose=async m=>{if(await fr().evaluate(()=>document.documentElement.dataset.mode)!==m)await p.getByRole('button',{name:labels[m],exact:true}).click();mode=m;await f.locator('html[data-mode='+mode+']').waitFor();await ready();await pane().waitFor();await poll(()=>pane().evaluate((el,locked)=>el instanceof HTMLTextAreaElement?(locked?el.readOnly||el.disabled:!el.readOnly&&!el.disabled):el.isContentEditable===!locked,!!c.readOnly),'editable state');if(!c.readOnly)assert.equal(await f.locator('#guard').isVisible(),false)}
  const inspect=()=>pane().evaluate(el=>{
   if(el instanceof HTMLTextAreaElement)return{source:el.value,anchor:el.selectionDirection==='backward'?el.selectionEnd:el.selectionStart,focus:el.selectionDirection==='backward'?el.selectionStart:el.selectionEnd,start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,focused:document.activeElement===el}
   const ps=[...el.querySelectorAll(':scope > p')],txt=n=>n instanceof Text?n.data:n instanceof HTMLBRElement?'\n':n instanceof HTMLElement&&n.tagName==='WBR'?'':n.textContent
   const paragraphs=ps.map(x=>[...x.childNodes].map(txt).join('').replaceAll('\u200b','')),s=getSelection()
   const point=(node,off)=>{let prior=0;for(const [i,b] of ps.entries()){if(b===node||b.contains(node)){let local=0,j=0;for(const child of b.childNodes){if(node===b&&off===j)return prior+local;if(child===node&&child instanceof Text)return prior+local+child.data.slice(0,off).replaceAll('\u200b','').length;if(child.contains(node))return null;local+=txt(child).replaceAll('\u200b','').length;j++}return node===b&&off===j?prior+local:null}prior+=paragraphs[i].length+2}return null}
   return{paragraphs,anchor:point(s.anchorNode,s.anchorOffset),focus:point(s.focusNode,s.focusOffset),selected:s.toString(),focused:document.activeElement===el}
  })
  const projection=async(expected,stage)=>{const check=o=>mode==='sv'?o.source===expected:JSON.stringify(o.paragraphs)===JSON.stringify(expected.replace(/\n$/,'').split('\n\n'));await poll(async()=>check(await inspect()),stage+' projection');const it=await inspect();r.projections.push({stage,mode,...it});assert(check(it));return it}
  const place=async()=>{if(mode==='sv'){await pane().click();await pane().evaluate((el,[a,b])=>{el.focus();el.setSelectionRange(Math.min(a,b),Math.max(a,b),a>b?'backward':'forward')},[c.anchor,c.focus])}else{const target=pane().locator(':scope > p').nth(1);await target.click();await target.evaluate(el=>{const n=[...el.childNodes].find(n=>n instanceof Text&&n.data==='TARGET');if(!n)throw Error('missing literal target');getSelection().setBaseAndExtent(n,n.length,n,0)})}}
  const paste=async()=>{if(c.synthetic){await pane().evaluate((el,text)=>{const d=new DataTransfer();d.setData('text/plain',text);el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))},c.clip)}else await p.keyboard.press('Control+v')}
  const receive=async()=>{const all=await fr().evaluate(()=>window.qaPaste.events.filter(e=>e.type==='paste'));const event=all.at(-1);assert(event);assert.equal(event.trusted,!c.synthetic);assert.equal(norm(event.clipboard.text),norm(c.clip),'clipboard changed externally');if(c.synthetic)assert.equal(event.clipboard.text,c.clip);return event}
  const save=async (expected,stage)=>{r.stage=stage;const before=r.puts.filter(q=>q.path.endsWith('/content')).length;const [res]=await Promise.all([p.waitForResponse(x=>x.request().method()==='PUT'&&new URL(x.url()).pathname===api+'/content',{timeout:15000}),p.keyboard.press('Control+s')]);assert.equal(res.status(),200);assert.equal(res.request().postDataJSON().text,expected);assert.equal(await res.finished(),null);assert.deepEqual(await fs.readFile(file),bytes(c,expected));assert.equal(r.puts.filter(q=>q.path.endsWith('/content')).length,before+1);r.saves.push({stage,source:expected,status:res.status(),sha:sha(await fs.readFile(file))});await poll(async()=>p.evaluate(()=>window.qaPaste.wire.filter(x=>x.type==='state').at(-1)?.history?.editable===true),'host editable after save')}
  try{
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(id=>document.title===id,c.id);await ready();await choose(c.mode);await projection(c.source,'original');await place();const initial=await inspect();r.initial=initial;assert.equal(initial.anchor,c.anchor);assert.equal(initial.focus,c.focus);assert(initial.focused)
   if(!c.synthetic){if(c.spreadsheet)await p.evaluate(async t=>navigator.clipboard.write([new ClipboardItem({'text/plain':new Blob([t],{type:'text/plain'}),'text/html':new Blob(['<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>'],{type:'text/html'})})]),c.clip);else await p.evaluate(t=>navigator.clipboard.writeText(t),c.clip)}
   if(c.readOnly){r.stage='readonly paste';await paste();await p.waitForTimeout(cfg.save.draftDelayMs+150);r.paste=await receive();await projection(c.source,'protected');assert.deepEqual(r.puts,[]);assert.deepEqual(await fs.readFile(file),orig);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,originalStat);r.pass=true;continue}
   if(c.ime){r.stage='active IME paste';const cdp=await ctx.newCDPSession(p);try{await cdp.send('Input.imeSetComposition',{text:'\u5019\u9009',selectionStart:2,selectionEnd:2});assert(await fr().evaluate(()=>window.qaPaste.active));await paste();await p.waitForTimeout(30);r.composingPaste=await receive();assert(r.composingPaste.active);assert.deepEqual(r.puts,[]);await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0})}finally{await cdp.detach()}await poll(async()=>!await fr().evaluate(()=>window.qaPaste.active),'IME cancel');await projection(c.source,'cancel unchanged');await place()}
   r.stage='paste';const lo=Math.min(c.anchor,c.focus),hi=Math.max(c.anchor,c.focus),insert=c.expectedInsert??norm(c.clip),expected=c.source.slice(0,lo)+insert+c.source.slice(hi),caret=lo+insert.length
   r.expected={source:expected,caret};await paste();r.paste=await receive();if(c.spreadsheet)assert(r.paste.clipboard.types.includes('text/html'));const actual=await inspect();r.afterPaste=actual
   const immediate=!c.history&&!c.dest&&!c.rich
   if(immediate){await p.keyboard.insertText('Q');r.afterImmediate=await inspect();r.typedEvent=await fr().evaluate(()=>window.qaPaste.events.findLast(x=>x.type==='input'&&x.data==='Q'));assert(r.typedEvent?.trusted,'next input must be real');r.expectedTyped=expected.slice(0,caret)+'Q'+expected.slice(caret)}
   if(mode==='sv'){assert.equal(actual.source,expected,'pasted source bytes');assert.equal(actual.anchor,caret,'paste caret anchor');assert.equal(actual.focus,caret,'paste caret focus');assert(actual.focused);if(immediate){assert.equal(r.afterImmediate.source,r.expectedTyped,'typing immediately after paste');assert.equal(r.afterImmediate.anchor,caret+1);assert.equal(r.afterImmediate.focus,caret+1)}}else await projection(expected,'rich unchanged contract')
   assert.deepEqual(await fs.readFile(file),orig);assert.equal(r.puts.filter(x=>x.path.endsWith('/content')).length,0)
   if(c.dest){await p.waitForTimeout(240);await save(expected,'save paste');await choose(c.dest);await projection(expected,'switched projection');await pane().click();r.stage='cross Undo';await p.keyboard.press('Control+z');await poll(async()=>await p.evaluate(()=>window.qaPaste.wire.filter(x=>x.type==='historyReceipt'&&x.accepted).at(-1)?.text)===c.source,'accepted cross Undo');const undone=await projection(c.source,'cross Undo');assert.equal(undone.anchor,c.anchor);assert.equal(undone.focus,c.focus);await save(c.source,'save undo');r.stage='cross Redo';await p.keyboard.press('Control+y');await poll(async()=>await p.evaluate(()=>window.qaPaste.wire.filter(x=>x.type==='historyReceipt'&&x.accepted).at(-1)?.text)===expected,'accepted cross Redo');const redone=await projection(expected,'cross Redo');assert.equal(redone.anchor,caret);assert.equal(redone.focus,caret);await save(expected,'save redo');r.crossReceipts=await p.evaluate(()=>window.qaPaste.wire.filter(x=>x.type==='historyReceipt'&&x.accepted));assert.deepEqual(r.crossReceipts.map(x=>x.text),[c.source,expected])}
   else if(c.history){await p.waitForTimeout(240);await save(expected,'save paste');r.stage='native Undo';await p.keyboard.press('Control+z');await projection(c.source,'native Undo');await save(c.source,'save Undo');r.stage='native Redo';await p.keyboard.press('Control+y');const redone=await projection(expected,'native Redo');r.nativeRedoCaret={anchor:redone.anchor,focus:redone.focus};assert.equal(redone.anchor,caret);assert.equal(redone.focus,caret);await save(expected,'save Redo')}
   else{await p.waitForTimeout(240);await save(immediate?r.expectedTyped:expected,'save exact')}
   const persisted=immediate?r.expectedTyped:expected
   r.stage='reopen';if(c.dest){await p.goto(svc.origin+'/?doc='+encodeURIComponent(lobby.docId));await p.waitForFunction(()=>document.title==='Lobby');await ready();await choose('sv');await pane().click();await p.keyboard.press('Control+z');await p.waitForTimeout(cfg.save.draftDelayMs+100);r.crossDoc=await inspect();assert.equal(r.crossDoc.source,'# Lobby\n','history leaked across document');assert.deepEqual(await fs.readFile(path.join(notes,'Lobby.md')),Buffer.from('# Lobby\n'));await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(id=>document.title===id,c.id)}else await p.reload();await ready();await choose('sv');await projection(persisted,'reopened');assert.deepEqual(await fs.readFile(file),bytes(c,persisted));assert(r.puts.every(q=>q.path.startsWith(api+'/')),'other document write');assert.deepEqual(await fs.readFile(path.join(notes,'Lobby.md')),Buffer.from('# Lobby\n'));r.pass=true
  }catch(e){r.error=String(e.message).slice(0,1400)}finally{r.trace=await fr()?.evaluate(()=>window.qaPaste.events).catch(()=>null);r.wire=await p.evaluate(()=>window.qaPaste.wire.filter(x=>x.type==='historyReceipt')).catch(()=>null);await p.close();console.log(JSON.stringify({id:r.id,stage:r.stage,pass:!!r.pass,error:r.error,actual:r.afterPaste?.anchor,expected:r.expected?.caret,clipboard:r.paste?.clipboard?.text}));await publish()}
 }
}finally{await ctx?.close();report.cleanup.pages=ctx?.pages().length??0;await browser?.close();await svc?.close();report.cleanup.closed=true;const dir=await fs.realpath(temp);if(path.dirname(dir)===await fs.realpath(os.tmpdir())&&path.basename(dir).startsWith('LocalMD-s6-sv-clipboard-'))await fs.rm(dir,{recursive:true,force:true,maxRetries:4});await publish()}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert(report.cases.every(c=>c.pass),'SV clipboard caret contract')
