// S5 actual Chrome history contract, same-mode smoke and cross-mode matrix.
// No Vditor internals or synthetic editor input are invoked by this fixture.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const names={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const modes=Object.keys(names),rows=[]
for(const [i,start] of modes.entries()){
  rows.push({id:'smoke-same-'+start,start,dest:start,op:'mixed',pace:'settled',saveBefore:true})
  rows.push({id:'smoke-cross-'+start,start,dest:modes[(i+1)%3],op:'mixed',pace:'settled',saveBefore:true})
}
for(const start of modes)for(const dest of modes.filter(x=>x!==start))for(const pace of ['fast','settled'])for(const op of ['keyboard','toolbar']){
  rows.push({id:['matrix',start,dest,pace,op].join('-'),start,dest,pace,op,saveBefore:false})
}
for(const [i,start] of modes.entries())for(const scenario of ['ring','branch','native-before-switch','reverse-selection'])rows.push({id:scenario+'-'+start,start,dest:modes[(i+1)%3],third:modes[(i+2)%3],op:i===1?'toolbar':'keyboard',pace:'settled',saveBefore:false,scenario})
const filter=new RegExp(process.argv[2]||'^smoke-'),selected=rows.filter(c=>filter.test(c.id));assert(selected.length)
const baseText=id=>'# '+id+'\n\nKEEP_BEFORE\n\nRepeat \u{1f469}\u200d\u{1f4bb} e\u0301 \u{1f600} TARGET\n\nRepeat \u{1f469}\u200d\u{1f4bb} e\u0301 \u{1f600} TARGET\n\nKEEP_AFTER\n'
const hitIndex=text=>text.lastIndexOf('TARGET')+'TARGET'.length
const insert=(source,s='q')=>source.slice(0,hitIndex(source))+s+source.slice(hitIndex(source))
const bytes=(c,s)=>Buffer.from((c.start==='ir'?'':'\ufeff')+s.replaceAll('\n',c.start==='ir'?'\n':'\r\n'),'utf8')
const hash=b=>createHash('sha256').update(b).digest('hex')
const plainParagraphs=s=>s.trimEnd().split('\n\n').slice(1)
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s5-history-contract-')),notes=path.join(tmp,'notes')
const report={commit:process.env.QA_COMMIT||'unlabelled',editor:hash(await fs.readFile('dist/web/editor.html')),csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),cases:[],errors:[],external:[],cleanup:{},definition:'Real user keyboard / toolbar mouse, explicit local selection fixture after real pointer, physical bytes, actual content receipts, source mode reopen. No product virtual history method invoked. Fast measures trusted input→mode-button pointerdown; no sleep between native input and real mode click.'}
let svc,browser,ctx
const out=process.env.QA_EVIDENCE
assert(out,'set QA_EVIDENCE to a new evidence file')
await (await fs.open(out,'wx')).close()
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const until=async(fn,name,ms=7000)=>{const stop=Date.now()+ms;do{const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,70))}while(Date.now()<stop);throw Error('timed out waiting for '+name)}
try{
 await fs.mkdir(notes)
 for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c,baseText(c.id)))
 await fs.writeFile(path.join(notes,'Lobby.md'),'# Lobby\n')
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450})
 cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r))
 cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1440,height:950}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{
   const s=window.qaHistoryTest={identity:crypto.randomUUID(),events:[]},now=()=>performance.timeOrigin+performance.now()
   if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false')
   for(const type of ['keydown','beforeinput','input','pointerdown','pointerup','compositionstart','compositionend','paste'])
     addEventListener(type,e=>{
       let target=e.target instanceof Element?e.target.closest('[data-type],button,textarea,[contenteditable]'):null
       const text=target?.tagName==='BUTTON'?target.textContent?.trim().slice(0,70):''
       s.events.push({type,key:e.key??'',input:e.inputType??'',data:e.data??'',trusted:e.isTrusted,t:now(),target:target?.tagName,command:target?.getAttribute('data-type')??'',text})
     },true)
 })
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const docs=await boot.evaluate(async()=>{const res=await fetch('/api/catalog');assertResponse(res);return (await res.json()).docs;function assertResponse(r){if(!r.ok)throw Error('catalog '+r.status)}})
 await boot.close()
 for(const c of selected){
   const p=await ctx.newPage(),file=path.join(notes,c.id+'.md'),source=baseText(c.id),edited=insert(source),original=await fs.readFile(file),stamp=(await fs.stat(file,{bigint:true})).mtimeNs
   const doc=docs.find(d=>d.path===c.id+'.md');assert(doc)
   const row={...c,stage:'open',source,edited,originalHash:hash(original),puts:[],saves:[],actions:[],errors:[],mismatches:[]};report.cases.push(row)
   let mode=c.start,persisted=source,fileStates=[source,edited]
   p.setDefaultTimeout(12000)
   p.on('pageerror',e=>{row.errors.push(e.message);report.errors.push(c.id+': '+e.message)})
   const apiPath='/api/docs/'+encodeURIComponent(doc.docId)
   p.on('request',req=>{const u=new URL(req.url());if(req.method()==='PUT'&&u.origin===svc.origin&&u.pathname.startsWith(apiPath+'/')&&/\/(content$|drafts\/)/.test(u.pathname))row.puts.push({kind:u.pathname.endsWith('/content')?'content':'draft',source:req.postDataJSON()?.text??null})})
   const f=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(x=>x.url().includes('/editor.html'))
   const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const pane=()=>f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
   const settle=()=>p.waitForTimeout(cfg.save.draftDelayMs+320)
   const editSource=(text,token,value,n=1)=>{let at=-1;for(let x=0;x<n;x++){at=text.indexOf(token,at+1);assert(at>=0)}const end=at+token.length;const next=text.slice(0,end)+value+text.slice(end);fileStates.push(next);return next}
   const replaceSource=(text,token,value)=>{const at=text.lastIndexOf(token);assert(at>=0);const next=text.slice(0,at)+value+text.slice(at+token.length);fileStates.push(next);return next}
   const modeButton=m=>p.getByRole('button',{name:names[m],exact:true})
   const assertReady=async m=>{
     await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();mode=m;await pane().waitFor()
     assert.equal(await f.locator('#guard').isVisible(),false,'unexpected conversion guard')
     assert.equal(await pane().evaluate(el=>el instanceof HTMLTextAreaElement?!el.readOnly&&!el.disabled:el.isContentEditable),true)
   }
   const change=async m=>{const actual=await frame().evaluate(()=>document.documentElement.dataset.mode);if(actual!==m)await modeButton(m).click();await assertReady(m)}
   const userEditBox=()=>pane().locator(':scope > p').nth(2)
   const focusTarget=async()=>{
     if(mode==='sv'){
       await pane().click()
       await pane().evaluate((el,at)=>el.setSelectionRange(at,at),hitIndex(persisted))
     }else await userEditBox().click()
   }
   const place=async(text,token='TARGET',blockIndex=2,reverse=false)=>{
     const all=text.lastIndexOf(token);assert(all>=0,'fixture source token absent')
     if(mode==='sv'){
       await pane().click();await pane().evaluate((el,[start,end,reverse])=>el.setSelectionRange(reverse?start:end,end,reverse?'backward':'none'),[all,all+token.length,reverse])
     }else{
       const target=pane().locator(':scope > p').nth(blockIndex);await target.click()
       await target.evaluate((el,[token,reverse])=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){const i=n.data.indexOf(token);if(i>=0){const end=i+token.length;if(reverse)getSelection().setBaseAndExtent(n,end,n,i);else getSelection().collapse(n,end);return}}throw Error('no exact local fixture endpoint '+token)},[token,reverse])
     }
   }
   const projected=()=>pane().evaluate(el=>el instanceof HTMLTextAreaElement?{source:el.value}:{paragraphs:[...el.querySelectorAll(':scope > p')].map(x=>x.textContent.replaceAll('\u200b',''))})
   const expectedProjection=(s)=>mode==='sv'?{source:s}:{paragraphs:plainParagraphs(s)}
   const snapshot=()=>pane().evaluate(el=>{
     if(el instanceof HTMLTextAreaElement)return{focus:document.activeElement===el,start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,selected:el.value.slice(el.selectionStart,el.selectionEnd)}
     const s=getSelection(),parents=n=>{const e=n instanceof Element?n:n?.parentElement;return e?.closest('p')}
     const blocks=[...el.querySelectorAll(':scope > p')],a=parents(s.anchorNode),b=parents(s.focusNode)
     const off=(node,offset,block)=>{if(!block||!node||!block.contains(node))return null;const r=document.createRange();r.selectNodeContents(block);r.setEnd(node,offset);return r.toString().replaceAll('\u200b','').length}
     return {focus:document.activeElement===el,collapsed:s.isCollapsed,inside:el.contains(s.anchorNode)&&el.contains(s.focusNode),anchorBlock:blocks.indexOf(a),focusBlock:blocks.indexOf(b),anchorOffset:off(s.anchorNode,s.anchorOffset,a),focusOffset:off(s.focusNode,s.focusOffset,b),selected:s.toString().replaceAll('\u200b','')}
   })
   const api=async()=>{const response=await p.request.get(svc.origin+apiPath);assert(response.ok());return response.json()}
   const selectActual=async(expected,label)=>{
     assert.equal(await frame().evaluate(()=>document.documentElement.dataset.mode),mode,'history command switched active editor mode')
     const observed=await projected(),want=expectedProjection(expected),ok=JSON.stringify(observed)===JSON.stringify(want)
     row.actions.push({label,mode,expected:want,observed,ok,selection:await snapshot()})
     if(!ok)row.mismatches.push(label+': visible history state incorrect')
     return ok
   }
   const knownSource=async()=>{const observed=await projected();for(const text of fileStates)if(JSON.stringify(observed)===JSON.stringify(expectedProjection(text)))return text;return null}
   const writeCount=()=>row.puts.filter(x=>x.kind==='content').length
   const draftExact=async(expected,label)=>{if(expected===persisted)return;const d=await until(async()=>{const snap=await api();return snap.drafts.find(x=>x.text===expected)},label);row.actions.push({label,actualDraft:d.text})}
   const diskSame=async(text)=>assert.deepEqual(await fs.readFile(file),bytes(c,text),'unexpected original file mutation')
   const save=async(label)=>{
     const text=await knownSource();assert.notEqual(text,null,'cannot verify source value of observed simple projection')
     const prior=writeCount()
     if(text===persisted){
       await p.keyboard.press('Control+s');await settle();assert.equal(writeCount(),prior,'unexpected no-change save request')
       await diskSame(text);row.saves.push({label,source:text,sha:hash(await fs.readFile(file)),status:'no-change'})
       return
     }
     const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===apiPath+'/content'),p.keyboard.press('Control+s')])
     assert(res.ok(),label+' '+res.status());assert.equal(await res.finished(),null)
     assert.equal(res.request().postDataJSON().text,text,'target content request not exact')
     await until(async()=>Buffer.from(await fs.readFile(file)).equals(bytes(c,text)),'actual exact committed bytes')
     assert.equal(writeCount(),prior+1,'one intentional save must write exactly once');persisted=text
     row.saves.push({label,source:text,sha:hash(await fs.readFile(file)),status:res.status(),payloadExact:true})
   }
   const toolbar=cmd=>f.locator('.vditor-toolbar [data-type='+cmd+']').first()
   const command=async(cmd,driver)=>{
     if(driver==='toolbar'){
       const button=toolbar(cmd),box=await button.boundingBox();assert(box,'visible real toolbar position')
       const state=await button.evaluate(e=>({classes:e.className,ariaDisabled:e.getAttribute('aria-disabled'),disabled:e.hasAttribute('disabled')}))
       await p.mouse.click(box.x+box.width/2,box.y+box.height/2);row.actions.push({label:'actual toolbar '+cmd,state})
     } else{
       // A real click only when mode UI has left focus outside the editor.
       if(!await pane().evaluate(e=>document.activeElement===e))await focusTarget()
       await p.keyboard.press(cmd==='undo'?'Control+z':'Control+y')
       row.actions.push({label:'actual keyboard '+cmd})
     }
   }
   const step=async(cmd,expected,label)=>{
     row.stage=label;const prior=writeCount();await command(cmd,c.op);await settle()
     assert(await selectActual(expected,label),label);assert.equal(writeCount(),prior,'history must not save original implicitly');await diskSame(persisted)
     await draftExact(expected,label+' durable draft')
   }
   const nativeEdit=async(text,token,blockIndex,key,next)=>{
     row.stage='native edit '+key;await place(text,token,blockIndex);await p.keyboard.press(key);await settle()
     assert(await selectActual(next,'native edit '+key));await diskSame(persisted);assert.equal(writeCount(),0)
   }
   const finishScenario=async(expected)=>{
     row.stage='scenario explicit save';await save('scenario final');assert.equal(persisted,expected)
     row.actualEvents=await frame().evaluate(()=>window.qaHistoryTest.events);row.hostEvents=await p.evaluate(()=>window.qaHistoryTest.events)
     assert(row.actualEvents.some(x=>x.type==='input'&&x.trusted),'missing real native input')
     row.finalSavedHash=hash(await fs.readFile(file));row.stage='scenario reopen';await p.reload();await ready();await change('sv')
     assert.equal(await pane().inputValue(),expected);await diskSame(expected);assert.equal((await api()).drafts.length,0)
     row.reopened=expected;row.pass=true;row.stage='done'
   }
   const scenario=async()=>{
     if(c.scenario==='ring'){
       await nativeEdit(source,'TARGET',2,'q',edited);await change(c.dest);assert(await selectActual(edited,'first mode switch'))
       const second=editSource(edited,'KEEP_BEFORE','w');await nativeEdit(edited,'KEEP_BEFORE',0,'w',second)
       await change(c.third);assert(await selectActual(second,'second mode switch'))
       const third=editSource(second,'KEEP_AFTER','e');await nativeEdit(second,'KEEP_AFTER',3,'e',third)
       for(const [i,target] of [second,edited,source].entries())await step('undo',target,'ring undo '+(i+1))
       for(const [i,target] of [edited,second,third].entries())await step('redo',target,'ring redo '+(i+1))
       await finishScenario(third);return
     }
     if(c.scenario==='branch'){
       await nativeEdit(source,'TARGET',2,'q',edited);await change(c.dest);assert(await selectActual(edited,'branch mode switch'))
       await step('undo',source,'cross undo before new branch')
       // A second keyboard Undo at the ordinary bottom must not re-bookmark
       // the rich DOM: splitting its active Text can create a noncollapsed
       // zero-width Range even though the selection's logical text is empty.
       if(mode!=='sv'){
         if(!await pane().evaluate(e=>document.activeElement===e))await focusTarget()
         const priorSelection=await snapshot(),priorWrites=writeCount()
         assert(priorSelection.focus&&priorSelection.collapsed,'expected a real insertion caret')
         await command('undo','keyboard');await settle()
         assert.deepEqual(await snapshot(),priorSelection,'no-op undo must preserve the native caret')
         assert(await selectActual(source,'bottom undo unchanged'));await diskSame(persisted)
         assert.equal(writeCount(),priorWrites,'boundary must not save')
       }
       const replacement=replaceSource(source,'TARGET','TARGETr');await nativeEdit(source,'TARGET',2,'r',replacement)
       await step('redo',replacement,'redo old branch must remain truncated')
       await step('undo',source,'new branch itself is undoable');await step('redo',replacement,'redo new branch')
       await finishScenario(replacement);return
     }
     if(c.scenario==='native-before-switch'){
       await nativeEdit(source,'TARGET',2,'q',edited);await step('undo',source,'native undo before mode switch')
       await change(c.dest);assert(await selectActual(source,'native-undone mode switch'))
       await step('redo',edited,'cross-mode redo after native undo');await step('undo',source,'cross undo of replayed edit');await step('redo',edited,'cross redo of replayed edit')
       await finishScenario(edited);return
     }
     if(c.scenario==='reverse-selection'){
       const token='\u{1f600} TARGET';await place(source,token,2,true);row.beforeReverse=await snapshot();assert.equal(row.beforeReverse.selected,token)
       if(mode==='sv')assert.equal(row.beforeReverse.direction,'backward');else assert(row.beforeReverse.anchorOffset>row.beforeReverse.focusOffset&&row.beforeReverse.anchorBlock===2&&row.beforeReverse.focusBlock===2)
       const replacement=replaceSource(source,token,'q');await p.keyboard.press('q');await settle();assert(await selectActual(replacement,'actual reverse replacement'))
       await change(c.dest);assert(await selectActual(replacement,'reverse replacement mode switch'))
       await step('undo',source,'cross undo reversed emoji selection');row.restoredReverse=await snapshot();assert.equal(row.restoredReverse.selected,token,'undo lost exact selected substring')
       if(mode==='sv'){assert.equal(row.restoredReverse.direction,'backward');assert.equal(row.restoredReverse.start,source.lastIndexOf(token));assert.equal(row.restoredReverse.end,source.lastIndexOf(token)+token.length)}
       else{assert.equal(row.restoredReverse.anchorBlock,2);assert.equal(row.restoredReverse.focusBlock,2);const start=plainParagraphs(source)[2].lastIndexOf(token);assert.equal(row.restoredReverse.anchorOffset,start+token.length);assert.equal(row.restoredReverse.focusOffset,start)}
       await step('redo',replacement,'cross redo reversed emoji selection');await finishScenario(replacement);return
     }
     throw Error('unknown history scenario '+c.scenario)
   }
   try{
     await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(n=>document.title===n,c.id);await ready();await change(c.start)
     assert(await selectActual(source,'initial exact projection'));await diskSame(source)
     if(c.scenario){await scenario();continue}
     const initialFrame=await frame().evaluate(()=>window.qaHistoryTest.identity)
     const destBox=c.start!==c.dest?await modeButton(c.dest).boundingBox():null
     row.stage='actual input';await place(source);row.beforeInput=await snapshot()
     await p.keyboard.press('q')
     if(c.pace==='fast'&&destBox&&!c.saveBefore){
       // Do not insert a read-back, save, sleep, mode-locator retry or synthetic event between keyboard and real mode click.
       await p.mouse.click(destBox.x+destBox.width/2,destBox.y+destBox.height/2)
       await assertReady(c.dest)
     }else{
       await settle();assert(await selectActual(edited,'native edit'))
       if(c.saveBefore){row.stage='initial save';await save('edited before history')}
       if(c.start!==c.dest){row.stage='mode switch';await change(c.dest)}
     }
     await settle();row.stage='equivalent after mode switch'
     assert(await selectActual(edited,'edit survives mode switch'));await diskSame(persisted)
     row.frameSame=initialFrame===await frame().evaluate(()=>window.qaHistoryTest.identity)
     const stateEvents=await frame().evaluate(()=>window.qaHistoryTest.events),hostEvents=await p.evaluate(()=>window.qaHistoryTest.events)
     const inputEvent=stateEvents.filter(x=>x.type==='input'&&x.trusted&&x.data==='q').at(-1)
     const pointerEvent=hostEvents.filter(x=>x.type==='pointerdown'&&x.trusted&&x.text===names[c.dest]).at(-1)
     if(c.start!==c.dest&&inputEvent&&pointerEvent)row.inputToModeMs=pointerEvent.t-inputEvent.t
     assert(stateEvents.some(x=>x.type==='keydown'&&x.key==='q'&&x.trusted)&&stateEvents.some(x=>x.type==='input'&&x.trusted),'missing real trusted native edit')
     if(c.start!==c.dest){assert.equal(typeof row.inputToModeMs,'number','missing actual mode-switch witnesses');if(c.pace==='fast'){row.fastWithinUndoDelay=row.inputToModeMs>=0&&row.inputToModeMs<90;if(!row.fastWithinUndoDelay)row.mismatches.push('fixture did not reach fast native pending window <90 ms')}else assert(row.inputToModeMs>=90,'settled native batch must cross 90 ms')}
     row.stage='undo';await command('undo',c.op==='toolbar'||c.op==='mixed'&&c.start==='ir'?'toolbar':'keyboard');await settle()
     row.undone=await selectActual(source,'undo expected original');await diskSame(persisted)
     if(row.undone)await draftExact(source,'undo durable draft before explicit save')
     if(c.saveBefore){row.stage='persist undo';await save('after undo')}
     row.stage='redo';await command('redo',c.op==='keyboard'||c.op==='mixed'&&c.start==='ir'?'keyboard':'toolbar');await settle()
     row.redone=await selectActual(edited,'redo expected changed');row.redoEffective=row.undone&&row.redone;await diskSame(persisted)
     if(row.redoEffective)await draftExact(edited,'redo durable draft before explicit save')
     if(!c.saveBefore){assert.equal(writeCount(),0,'history must never implicitly save original');assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stamp)}
     row.stage='persist redo';await save('after redo')
     row.actualFinalSource=await knownSource();assert(row.actualFinalSource)
     row.finalSavedHash=hash(await fs.readFile(file))
     row.actualEvents=await frame().evaluate(()=>window.qaHistoryTest.events)
     row.hostEvents=await p.evaluate(()=>window.qaHistoryTest.events)
     row.stage='reopen';await p.reload();await ready();await change('sv')
     assert.equal(await pane().inputValue(),row.actualFinalSource)
     await diskSame(row.actualFinalSource);row.reopened=await pane().inputValue()
     row.apiDrafts=(await api()).drafts.map(x=>x.text);assert.equal(row.apiDrafts.length,0)
     row.pass=row.undone&&row.redone&&row.reopened===edited&&row.mismatches.length===0&&row.errors.length===0
     row.stage='done'
   }catch(e){row.pass=false;row.failure=String(e.stack||e).slice(0,2200);try{row.observed=await projected();row.selection=await snapshot();row.drafts=(await api()).drafts.map(x=>x.text);row.diskHash=hash(await fs.readFile(file));row.actualEvents=await frame().evaluate(()=>window.qaHistoryTest.events)}catch{}}
   finally{await p.close();await publish();console.log(JSON.stringify({id:c.id,pass:row.pass,stage:row.stage,undone:row.undone,redone:row.redone,inputToModeMs:row.inputToModeMs,mismatches:row.mismatches,failure:row.failure}))}
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}finally{
 report.cleanup.pages=ctx?.pages().length??null;await ctx?.close();await browser?.close();await svc?.close()
 if(svc){const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(Number(new URL(svc.origin).port),'127.0.0.1',r));await new Promise(r=>probe.close(r));report.cleanup.portReleased=true}
 if(path.dirname(path.resolve(tmp))===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('localmd-s5-history-contract-'))await fs.rm(tmp,{recursive:true,force:true,maxRetries:3})
 report.cleanup.fixtureRemoved=!(await fs.stat(tmp).catch(()=>null));await publish()
}
assert.equal(report.cases.length,selected.length)
assert.ok(report.cases.every(c=>c.pass),JSON.stringify(report.cases.filter(c=>!c.pass).map(c=>[c.id,c.stage,c.mismatches,c.failure])))
