// Focused S5 quote/table selection proof contract. Actual Lute, Chrome,
// authenticated host/drafts and native input/history; only fixture caret
// setup and passive transport observation are programmatic.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {build} from 'esbuild'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const modes=['wysiwyg','ir','sv'],labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const doc=s=>'# Fixture\n\nKEEP_BEFORE\n\n'+s+'\n\nKEEP_AFTER\n'
const bytes=text=>Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const cases=[
 {kind:'quote-line',source:doc('> Repeat 😀 TARGET\n> Repeat 😀 TARGET'),selector:'blockquote p',token:'TARGET',reverse:true,replacement:'q'},
 {kind:'quote-paragraph',source:doc('> Repeat 😀 TARGET\n>\n> Repeat 😀 TARGET'),selector:'blockquote p:last-child',token:'😀',reverse:true,replacement:'q'},
 {kind:'table-body',source:doc('| Name | Name |\n| :--- | ---: |\n| ECHO | ECHO |\n| ECHO | ECHO |'),selector:'table tbody tr:last-child td:last-child',token:'O',reverse:true,replacement:'q'},
 {kind:'table-head',source:doc('| Name | Name |\n| ---- | ---- |\n| ECHO | ECHO |'),selector:'table th:last-child',token:'e',reverse:true,replacement:'q',sourceAt:s=>s.indexOf('\n| Name | Name |')+'\n| Name | Name'.length-1},
 {kind:'table-padding',source:doc('| Header | Header |\n| :--- | ---: |\n| Echo 😀 TARGET | Echo 😀 TARGET |\n| Echo 😀 TARGET | Echo 😀 TARGET |'),selector:'table tbody tr:last-child td:last-child',token:'TARGET',reverse:false,replacement:'q',
    richAfter:doc('| Header         |          Header |\n| :------------- | --------------: |\n| Echo 😀 TARGET |  Echo 😀 TARGET |\n| Echo 😀 TARGET | Echo 😀 TARGETq |')}
]
const rows=cases.flatMap(c=>modes.flatMap(start=>modes.filter(dest=>dest!==start).map(dest=>({...c,id:c.kind+'-'+start+'-'+dest,start,dest}))))
const selected=rows.filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id))
const out=process.env.QA_EVIDENCE;assert(out&&selected.length);await(await fs.open(out,'wx')).close()
const report={csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),groups:[],proofs:[],http:[],errors:[],external:[],cleanup:{}}
const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'lmd-s5-block-selection-')),notes=path.join(temp,'notes')
const bundle=(await build({entryPoints:['editor/history-selection-blocks.ts'],bundle:true,write:false,format:'iife',globalName:'qaBlockWitness'})).outputFiles[0].text
let svc,browser,ctx
const until=async(fn,label,timeout=12000)=>{const end=Date.now()+timeout;do{if(await fn())return;await new Promise(r=>setTimeout(r,55))}while(Date.now()<end);throw Error('Timed out '+label)}
try{
 await fs.mkdir(notes)
 for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.source))
 const cfg=loadConfig('localmd.example.yaml')
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});cfg.lan.sharesFile=path.join(temp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450})
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1440,height:950}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript({content:bundle+"\n;globalThis.qaBlockWitness=qaBlockWitness;"})
 await ctx.addInitScript(()=>{
  if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','false');return}
  window.qaEvents=[];window.qaReceipts=[];window.qaChanges=[]
  let installed
  Object.defineProperty(window,'localLute',{configurable:true,set(decorator){installed=(...args)=>{const real=decorator(...args);window.qaLute=real;return real}},get(){return installed}})
  addEventListener('message',e=>{if(e.source===parent&&e.data?.type==='connect'&&e.ports.length===1)e.ports[0].addEventListener('message',ev=>{if(ev.data?.type==='historyReceipt')window.qaReceipts.push(ev.data)})},true)
  const post=MessagePort.prototype.postMessage
  MessagePort.prototype.postMessage=function(message,...args){if(message?.type==='change')window.qaChanges.push(message.value);return post.call(this,message,...args)}
  for(const type of ['keydown','input'])addEventListener(type,e=>window.qaEvents.push({type,trusted:e.isTrusted,key:e.key??'',data:e.data??''}),true)
 })
 const boot=await ctx.newPage();boot.setDefaultTimeout(15000);boot.on('pageerror',e=>report.errors.push(e.message))
 await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');assertCatalog(r);return (await r.json()).docs;function assertCatalog(r){if(!r.ok)throw Error('catalog '+r.status)}})
 // Detached projection plus appended synthetic contentEditable witness, in
 // the real sandbox browser realm with the actual configured Lute instance.
 await boot.goto(svc.origin+'/?doc='+encodeURIComponent(docs.find(d=>d.path===selected[0].id+'.md').docId));await boot.waitForFunction(name=>document.title===name,selected[0].id);await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const frame=()=>boot.frames().find(x=>x.url().includes('/editor.html'))
 await frame().waitForFunction(()=>!!window.qaBlockWitness&&!!window.qaLute)
 report.proofs=await frame().evaluate(({docText})=>{
  const make=s=>docText.replace('BLOCK_FIXTURE',s)
  const positive=[
   {id:'quote-single',source:make('> Repeat 😀 TARGET'),token:'😀'},
   {id:'quote-lines',source:make('> Repeat 😀 TARGET\n> Repeat 😀 TARGET'),token:'TARGET'},
   {id:'quote-paragraphs',source:make('> Repeat 😀 TARGET\n>\n> Repeat 😀 TARGET'),token:'TARGET'},
   {id:'quote-table-mixed',source:make('> TARGET\n\n| Name | Name |\n| :--- | ---: |\n| TARGET | TARGET |'),token:'TARGET'},
   {id:'table-padded',source:make('| Name     |     Name |\n| :------- | -------: |\n| TARGET   |   TARGET |'),token:'TARGET'},
   {id:'table-bare',source:make('|Name|Name|\n|---|---|\n|TARGET|TARGET|'),token:'TARGET'},
   {id:'table-center',source:make('| Name | Name |\n| :---: | --- |\n| TARGET | TARGET |'),token:'TARGET'}
  ]
  const negative=[
   {id:'quote-lazy',source:make('> First\nTARGET'),token:'TARGET'},
   {id:'quote-space',source:make('>  TARGET'),token:'TARGET'},
   {id:'quote-hard',source:make('> First  \n> TARGET'),token:'TARGET'},
   {id:'quote-nested',source:make('> > TARGET'),token:'TARGET'},
   {id:'quote-inline',source:make('> *TARGET*'),token:'TARGET'},
   {id:'quote-list',source:make('> - TARGET'),token:'TARGET'},
   {id:'quote-cross-line',source:make('> TARGET\n> TARGET'),token:'TARGET',cross:true},
   {id:'table-cross-cell',source:make('| Name | Name |\n| --- | --- |\n| TARGET | TARGET |'),token:'TARGET',cross:true},
   {id:'table-empty',source:make('| Name | Name |\n| --- | --- |\n|  | TARGET |'),token:'TARGET'},
   {id:'table-inline',source:make('| Name | Name |\n| --- | --- |\n| A | *TARGET* |'),token:'TARGET'},
   {id:'table-escaped-pipe',source:make('| Name | Name |\n| --- | --- |\n| A | X \\| TARGET |'),token:'TARGET'},
   {id:'table-html',source:make('| Name | Name |\n| --- | --- |\n| A | <b>TARGET</b> |'),token:'TARGET'},
   {id:'table-marker',source:make('| Name | Name |\n| --- | --- |\n| A | TARGET |'),token:'---'},
   {id:'extra-root',source:make('> TARGET\n\n- Outside'),token:'TARGET'},
   {id:'hidden',source:make('> TARGET'),token:'TARGET',tamper:'hidden'},
   {id:'span',source:make('| Name | Name |\n| --- | --- |\n| A | TARGET |'),token:'TARGET',tamper:'colspan'},
   {id:'align',source:make('| Name | Name |\n| :--- | ---: |\n| A | TARGET |'),token:'TARGET',tamper:'align'},
   {id:'wrong-order',source:make('| Name | Name |\n| --- | --- |\n| A | TARGET |\n| B | TARGET |'),token:'TARGET',tamper:'order'},
   {id:'surrogate',source:make('> 😀 TARGET'),token:'😀',split:true},
   {id:'over-nodes',source:make('> TARGET\n>\n'+('> A\n>\n').repeat(2050)+'> Last'),token:'TARGET'},
   {id:'over-length',source:make('> TARGET\n\n'+'A'.repeat(256*1024)),token:'TARGET',bound:true}
  ]
  const results=[],api=window.qaBlockWitness,lute=window.qaLute
  for(const mode of ['wysiwyg','ir'])for(const [expect,samples] of [[true,positive],[false,negative]])for(const s of samples){
   const last=s.source.lastIndexOf(s.token),anchor=s.split?last+1:last+s.token.length,focus=s.cross?s.source.indexOf(s.token):last
   const witness={kind:'source',mode:'sv',anchor,focus}
   let calls=0,markup=''
   const project=()=>{
    calls++
    if(s.bound)throw Error('overbudget source parsed')
    const raw=mode==='ir'?lute.Md2VditorIRDOM(s.source):lute.Md2VditorDOM(s.source)
    const t=document.createElement('template');t.innerHTML=raw
    if(s.tamper==='hidden')t.content.querySelector('blockquote p').hidden=true
    if(s.tamper==='colspan')t.content.querySelector('td').setAttribute('colspan','2')
    if(s.tamper==='align')t.content.querySelector('td').setAttribute('align','center')
    if(s.tamper==='order'){const body=t.content.querySelector('tbody');body.prepend(body.lastElementChild)}
    // Keep exact Lute markup unless the case explicitly corrupts it.
    markup=s.tamper?t.innerHTML:raw
    // template.innerHTML in Chromium does serialize its content.
    return markup
   }
   let projected=false,restored=false,captured=null,captureRejected=null,selected='',error
   const pane=document.createElement('div');pane.contentEditable='true';document.body.append(pane)
   try{
    projected=api.proveBlockSelectionProjection(mode,s.source,witness,project)
    // The cheap rejection gate may correctly avoid parsing a cross-line
    // destination. Create its separate fixture projection only for the
    // negative live-capture test, never count it as a proof parse.
    if(!expect&&!markup&&!s.bound)markup=mode==='ir'?lute.Md2VditorIRDOM(s.source):lute.Md2VditorDOM(s.source)
    if(markup){
     pane.innerHTML=markup;pane.focus();const initial=()=>{const se=getSelection();return [se.anchorNode,se.anchorOffset,se.focusNode,se.focusOffset]}
     if(!expect){
      const points=[],walk=document.createTreeWalker(pane,NodeFilter.SHOW_TEXT)
      for(let n=walk.nextNode();n;n=walk.nextNode())if(n.parentElement?.closest('blockquote,table')){
       let from=0,i;while((i=n.data.indexOf(s.token,from))>=0){points.push({n,i});from=i+s.token.length}
      }
      if(points.length){
       const a=points.at(-1),b=s.cross?points[0]:a
       getSelection().setBaseAndExtent(a.n,a.i+(s.split?1:s.token.length),b.n,b.i+(s.split?1:0))
       captureRejected=api.captureBlockSelectionWitness(mode,pane,s.source).kind==='unknown'
      }
     }
     const before=initial(),html=pane.innerHTML
     restored=api.restoreBlockSelectionWitness(mode,pane,s.source,witness)
     captured=api.captureBlockSelectionWitness(mode,pane,s.source)
     selected=getSelection().toString()
     if(!expect&&(!initial().every((v,i)=>v===before[i])||pane.innerHTML!==html))throw Error('rejection changed DOM or caret')
    }
   }catch(e){error=String(e)}finally{pane.remove()}
   const pass=!error&&projected===expect&&restored===expect&&(!expect||captured?.kind==='source'&&captured.anchor===anchor&&captured.focus===focus&&selected===s.token)&&captureRejected!==false&&(!s.bound||calls===0)
   results.push({id:s.id,mode,expect,projected,restored,captured,captureRejected,selected,calls,pass,error})
  }
  return results
 },{docText:doc('BLOCK_FIXTURE')})
 await boot.close()
 for(const c of selected){
  const p=await ctx.newPage(),file=path.join(notes,c.id+'.md'),original=await fs.readFile(file),mtime=(await fs.stat(file,{bigint:true})).mtimeNs
  const d=docs.find(x=>x.path===c.id+'.md');assert(d)
  const apiPath='/api/docs/'+encodeURIComponent(d.docId)
  const row={id:c.id,stage:'opening',puts:[],actions:[]};report.groups.push(row)
  let mode=c.start
  const originalAt=c.sourceAt?c.sourceAt(c.source):c.source.lastIndexOf(c.token)
  assert.equal(c.source.slice(originalAt,originalAt+c.token.length),c.token)
  const insertedAt=c.reverse?originalAt:originalAt+c.token.length,removed=c.reverse?c.token.length:0
  const edited=c.start!=='sv'&&c.richAfter?c.richAfter:c.source.slice(0,insertedAt)+c.replacement+c.source.slice(insertedAt+removed)
  const afterAt=c.start!=='sv'&&c.richAfter?edited.lastIndexOf(c.token)+c.token.length+1:insertedAt+1
  const selectionBefore={anchor:originalAt+c.token.length,focus:c.reverse?originalAt:originalAt+c.token.length}
  const selectionAfter={anchor:afterAt,focus:afterAt}
  row.source=c.source;row.edited=edited;row.expectedBefore=selectionBefore;row.expectedAfter=selectionAfter
  p.setDefaultTimeout(15000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  p.on('response',r=>{const u=new URL(r.url()),q=r.request();if(q.method()==='PUT'&&u.pathname.startsWith(apiPath+'/')&&/\/(content$|drafts\/)/.test(u.pathname)){const rec={path:u.pathname,status:r.status(),source:q.postDataJSON()?.text};row.puts.push(rec);report.http.push({id:c.id,...rec})}})
  const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html'))
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const pane=()=>f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
  const selectMode=async m=>{
   if(await fr().evaluate(()=>document.documentElement.dataset.mode)!==m)await p.getByRole('button',{name:labels[m],exact:true}).click()
   mode=m;await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();await pane().waitFor()
   assert.equal(await f.locator('#guard').isVisible(),false,'conversion protection')
   assert.equal(await pane().evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly:e.isContentEditable),true)
  }
  const snapshot=async expected=>pane().evaluate((e,{mode,source,selector,token,replacement})=>{
   if(mode==='sv'){const dir=e.selectionDirection;return {anchor:dir==='backward'?e.selectionEnd:e.selectionStart,focus:dir==='backward'?e.selectionStart:e.selectionEnd,focused:e===document.activeElement,selected:e.value.slice(e.selectionStart,e.selectionEnd),source:e.value}}
   const w=window.qaBlockWitness.captureBlockSelectionWitness(mode,e,source),s=getSelection()
   const target=e.querySelector(selector),offset=(node,n)=>{if(!target||!node||!target.contains(node))return null;const r=document.createRange();r.selectNodeContents(target);r.setEnd(node,n);return r.toString().length}
   const a=offset(s.anchorNode,s.anchorOffset),b=offset(s.focusNode,s.focusOffset),text=target?.textContent??''
   return {...w,focused:e===document.activeElement,selected:s.toString(),leaf:text,localAnchor:a,localFocus:b,oldLocal:text.lastIndexOf(token),newLocal:text.lastIndexOf(replacement)}
  },{mode,source:expected,selector:c.selector,token:c.token,replacement:c.replacement})
  const draft=async expected=>until(async()=>{
   const r=await p.request.get(svc.origin+apiPath);assert(r.ok());const snap=await r.json()
   return expected===c.source?!snap.drafts.length:snap.drafts.some(x=>x.text===expected)
  },'durable draft')
  // Real UI placement first, then test fixture anchors exact duplicated leaf.
  const place=async()=>{
   if(mode==='sv'){await pane().click();await pane().evaluate((e,{a,f})=>e.setSelectionRange(Math.min(a,f),Math.max(a,f),a>f?'backward':'none'),{a:selectionBefore.anchor,f:selectionBefore.focus});return}
   const target=pane().locator(c.selector)
   await target.click()
   await target.evaluate((e,{token,reverse})=>{
    const n=e.firstChild;if(!(n instanceof Text))throw Error('unexpected fixture leaf')
    const i=n.data.lastIndexOf(token);if(i<0)throw Error('missing fixture substring')
    getSelection().setBaseAndExtent(n,i+token.length,n,reverse?i:i+token.length)
   },{token:c.token,reverse:c.reverse})
  }
  const checkSelection=async(expected,positions,label)=>{
   const value=await snapshot(expected);row.actions.push({label,mode,value,positions})
   assert.equal(value.focused,true,label+' focus')
   assert.equal(value.anchor,positions.anchor,label+' anchor')
   assert.equal(value.focus,positions.focus,label+' focus offset')
   if(mode==='sv')assert.equal(value.source,expected)
   else {
    assert.equal(value.kind,'source');const at=expected===c.source?value.oldLocal+c.token.length:value.newLocal+1
    assert.equal(value.localAnchor,at,label+' actual duplicate leaf anchor');assert.equal(value.localFocus,expected===c.source&&c.reverse?value.oldLocal:at,label+' actual duplicate leaf focus')
   }
   return value
  }
  const receiptCount=()=>fr().evaluate(()=>window.qaReceipts.length)
  const step=async(command,expected,positions)=>{
   // On first destination key, focus the actual editor via mouse. Undo
   ///Redo must restore their own exact selection, not the fixture caret.
   if(!await pane().evaluate(e=>e===document.activeElement)){
    if(mode==='sv')await pane().click();else await pane().locator(c.selector).click()
   }
   const before=await receiptCount()
   await p.keyboard.press(command==='undo'?'Control+z':'Control+y')
   await until(async()=>await receiptCount()>before,command+' host receipt')
   const rec=await fr().evaluate(()=>window.qaReceipts.at(-1));row.actions.push({label:command+' receipt',rec});assert.equal(rec.accepted,true);assert.equal(rec.text,expected)
   await ready();await checkSelection(expected,positions,command)
   await draft(expected)
   assert.deepEqual(await fs.readFile(file),original)
  }
  try{
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(d.docId));await p.waitForFunction(n=>document.title===n,c.id);await ready();await selectMode(c.start)
   row.stage='input';await place();await checkSelection(c.source,selectionBefore,'before')
   await p.keyboard.press('q')
   await until(async()=>await fr().evaluate(expected=>window.qaChanges.includes(expected),edited),'exact native input source')
   await draft(edited);await checkSelection(edited,selectionAfter,'edited')
   await p.waitForTimeout(140)
   row.stage='switch';await selectMode(c.dest)
   row.stage='undo';await step('undo',c.source,selectionBefore)
   row.stage='redo';await step('redo',edited,selectionAfter)
   if(c.reverse)assert.equal(row.actions.find(x=>x.label==='undo').value.selected,c.token,'reverse substring')
   assert.equal(row.puts.filter(x=>x.path.endsWith('/content')).length,0);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime)
   row.stage='save'
   const [response]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===apiPath+'/content'),p.keyboard.press('Control+s')])
   assert(response.ok());assert.equal(await response.finished(),null);assert.equal(response.request().postDataJSON().text,edited)
   await until(async()=>(await fs.readFile(file)).equals(bytes(edited)),'exact BOM CRLF disk save')
   assert.equal(row.puts.filter(x=>x.path.endsWith('/content')).length,1)
   row.events=await fr().evaluate(()=>window.qaEvents);assert(row.events.some(x=>x.type==='keydown'&&x.key==='q'&&x.trusted));assert(row.events.some(x=>x.type==='input'&&x.trusted));assert(row.events.some(x=>x.type==='keydown'&&x.key==='z'&&x.trusted));assert(row.events.some(x=>x.type==='keydown'&&x.key==='y'&&x.trusted));row.stage='reopen';await p.reload();await ready();await selectMode('sv');assert.equal(await pane().inputValue(),edited);assert.deepEqual(await fs.readFile(file),bytes(edited))
   row.pass=true;row.stage='done'
  }catch(e){row.pass=false;row.failure=String(e.stack||e);row.observed=await fr().evaluate(()=>({events:window.qaEvents,receipts:window.qaReceipts,changes:window.qaChanges,body:document.body.innerText.slice(-180)})).catch(()=>null)}
  finally{await p.close();console.log(JSON.stringify({id:c.id,pass:row.pass,stage:row.stage,failure:row.failure}));await fs.writeFile(out,JSON.stringify(report,null,2))}
 }
}finally{
 report.cleanup.pages=ctx?.pages().length??null;await ctx?.close();await browser?.close();await svc?.close()
 if(svc){const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(Number(new URL(svc.origin).port),'127.0.0.1',r));await new Promise(r=>probe.close(r));report.cleanup.portReleased=true}
 assert.equal(path.dirname(temp),await fs.realpath(os.tmpdir()));assert(path.basename(temp).startsWith('lmd-s5-block-selection-'))
 await fs.rm(temp,{recursive:true,force:true,maxRetries:3});report.cleanup.fixtureRemoved=!(await fs.stat(temp).catch(()=>null));await fs.writeFile(out,JSON.stringify(report,null,2))
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.equal(report.groups.length,selected.length)
assert.ok(report.proofs.every(x=>x.pass),JSON.stringify(report.proofs.filter(x=>!x.pass)))
assert.ok(report.groups.every(x=>x.pass),JSON.stringify(report.groups.filter(x=>!x.pass).map(x=>[x.id,x.stage,x.failure])))
