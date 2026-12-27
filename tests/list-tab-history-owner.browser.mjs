// Chrome-only optional native list Tab owner contract. The fixture callback
// seals actual native pending steps, retaining the product sandbox history
// observer; it never replaces its allow/boundary/receipt decisions. No source
// serialization, fake native mutations, or synthetic keyboard events.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const modes=['wysiwyg','ir'],labels={ir:'\u5373\u65f6\u6e32\u67d3'}
const wrap=body=>'# Anchor\n\nPrefix\n\n'+body+'\n\nTail.\n',bytes=body=>Buffer.from('\ufeff'+wrap(body).replaceAll('\n','\r\n'))
const root='- First\n- TARGET',nested='- First\n  - TARGET'
const cases=modes.flatMap(mode=>[
 {kind:'pending-indent',base:root,key:'Tab'},
 {kind:'pending-outdent',base:nested,key:'Shift+Tab'},
 {kind:'no-op',base:root,key:'Tab'},
 {kind:'reverse',base:root,key:'Tab'},
 {kind:'decline',base:root,key:'Tab'},
 {kind:'stale',base:root,key:'Tab'},
 {kind:'empty-task',base:'- [ ] First\n- [ ] ',key:'Tab'},
 {kind:'non-tab',base:'- [ ] First\n  - [ ] ',key:'Enter'},
].map(c=>({...c,mode,id:mode+'-'+c.kind}))).filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id))
assert(cases.length)
const out=process.env.QA_EVIDENCE;assert(out);await (await fs.open(out,'wx')).close()
const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-list-tab-history-owner-')),notes=path.join(temp,'notes')
const report={digest:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),cases:[],errors:[],external:[]};let svc,browser,ctx
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2))
function observe(){
 if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
 const qa=window.qaTabOwner={events:[],receipts:[],keys:[],issues:[],option:'normal',productionHookAssignments:0};let owner,bridge,token,sequence=0
 const state=v=>v.undo.localHistoryState(v.currentMode),time=()=>performance.now()
 const point=()=>{const s=getSelection(),n=s.focusNode,li=(n instanceof Element?n:n?.parentElement)?.closest('li');return {text:s.toString(),node:n?.nodeName,offset:s.focusOffset,item:li?.textContent??null}}
 Object.defineProperty(window,'localNativeHistory',{configurable:true,get:()=>bridge,set(value){bridge={...value,receipt(v,r){owner=v;qa.receipts.push({...r,t:time()});return value.receipt?.(v,r)}}}})
 window.qaTabOwnerState=()=>owner?state(owner):null
 addEventListener('keydown',e=>{if(e.isTrusted)qa.keys.push({key:e.key,shift:e.shiftKey,t:time()})},true)
 const fixtureHook={
  before(v,outdent){
   owner=v;const s=state(v),row={phase:'before',outdent,state:s,point:point(),t:time()};qa.events.push(row)
   if(qa.option==='decline')return undefined
   token={id:++sequence};row.token=token.id
   if(qa.option==='stale'){
    const li=v[v.currentMode].element.querySelector('li');getSelection().collapse(li.firstChild,0);return token
   }
   if(v.undo.takePending(v.currentMode))v.undo.addToUndoStack(v,'pending')
   row.settled=state(v);row.afterPoint=point();return token
  },
  after(v,t,outdent,changed){
   if(t!==token)qa.issues.push('unpaired token')
   const row={phase:'after',outdent,changed,token:t.id,state:state(v),point:point(),t:time()};qa.events.push(row);token=null
   if(changed&&v.undo.takePending(v.currentMode))v.undo.addToUndoStack(v,'explicit')
   row.settled=state(v)
  },
 }
 // This is the isolated optional-owner protocol test, not the production
 // cross-mode ledger contract. Keep the test callback even on a later build
 // which registers its real optional callback; the native receipt observer
 // above still delegates to the real product observer.
 Object.defineProperty(window,'localListHistoryTab',{configurable:true,get:()=>fixtureHook,set(value){if(value&&value!==fixtureHook)qa.productionHookAssignments++}})
}
try{
 await fs.mkdir(notes);for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.base));await fs.writeFile(path.join(notes,'Lobby.md'),'Lobby.')
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});cfg.lan.sharesFile=path.join(temp,'shares.yaml');cfg.save.mode='manual';cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
 const tcp=net.createServer();cfg.server.port=await new Promise((ok,no)=>tcp.once('error',no).listen(0,'127.0.0.1',()=>ok(tcp.address().port)));await new Promise(ok=>tcp.close(ok));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port});report.port=cfg.server.port
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1366,height:900}});await ctx.addInitScript(observe);await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await boot.evaluate(async()=>(await(await fetch('/api/catalog')).json()).docs);await boot.close()
 for(const c of cases){
  const r={id:c.id,stage:'open',saves:[],puts:0,drafts:0},doc=docs.find(d=>d.path===c.id+'.md');report.cases.push(r);assert(doc)
  const p=await ctx.newPage(),file=path.join(notes,c.id+'.md'),original=await fs.readFile(file);p.setDefaultTimeout(15000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message));p.on('console',m=>{if(m.type()==='error'&&m.text().includes('history hook failed'))report.errors.push(c.id+': '+m.text())})
  const target=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content',draftPrefix=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/drafts/'
  p.on('request',q=>{if(q.method()==='PUT'&&q.url()===target)r.puts++;if(q.method()==='PUT'&&q.url().startsWith(draftPrefix))r.drafts++})
  const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html')),pane=f.locator('.vditor-'+c.mode+' > .vditor-reset:visible')
  const stats=()=>fr().evaluate(()=>({qa:window.qaTabOwner,state:window.qaTabOwnerState()}))
  const save=async(body)=>{const before=r.puts;const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===target,{timeout:15000}),p.keyboard.press('Control+s')]);assert.equal(res.status(),200);assert.equal(res.request().postDataJSON().text,wrap(body));assert.equal(await res.finished(),null);assert.deepEqual(await fs.readFile(file),bytes(body));assert.equal(r.puts,before+1);r.saves.push({body,status:res.status()})}
  const place=async(i,reverse=false)=>{
   // Use a real pointer in the target row to activate IR and the exact pane,
   // then fixture-only deterministic UTF16 caret/selection placement.
   await pane.locator('li').nth(i).click({position:{x:30,y:8}})
   await pane.evaluate((e,{i,reverse})=>{const li=e.querySelectorAll('li')[i],w=document.createTreeWalker(li,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode()){const at=n.data.indexOf(i===0?'First':'TARGET');if(at>=0){if(reverse)getSelection().setBaseAndExtent(n,at+5,n,at+2);else getSelection().collapse(n,at+2);return}}const p=li.querySelector(':scope > p')||li;getSelection().collapse(p,p.childNodes.length)}, {i,reverse})
  }
  const snap=()=>pane.evaluate(e=>{
   const s=getSelection(),items=[...e.querySelectorAll('li')],selected=s.toString(),rawDirection=s.isCollapsed?'none':s.direction
   const point=(n,offset)=>{const li=(n instanceof Element?n:n?.parentElement)?.closest('li');if(!li||!e.contains(li))return{index:-1,offset:null};const before=document.createRange();before.selectNodeContents(li);before.setEnd(n,offset);return{index:items.indexOf(li),offset:before.toString().replaceAll('\u200b','').length}}
   const anchor=point(s.anchorNode,s.anchorOffset),focus=point(s.focusNode,s.focusOffset),logicalCaret=anchor.index>=0&&anchor.index===focus.index&&anchor.offset===focus.offset&&!selected
   // A native zero-width WBR bookmark may express one logical caret with
   // two distinct DOM endpoints. Record both, but require the exact same
   // logical item/offset and an empty selection to establish equivalence.
   return{focused:document.activeElement===e,selected,direction:logicalCaret?'none':rawDirection,anchor,focus,raw:{direction:rawDirection,anchorNode:s.anchorNode?.nodeName,anchorOffset:s.anchorOffset,focusNode:s.focusNode?.nodeName,focusOffset:s.focusOffset},rows:items.map(x=>({depth:(()=>{let d=1;for(let a=x.parentElement?.closest('li');a;a=a.parentElement?.closest('li'))d++;return d})(),label:[...x.childNodes].filter(n=>!(n instanceof Element&&n.matches('ul,ol'))).map(n=>n.textContent).join('').replaceAll('\u200b','').trim()})),caretIndex:focus.index}
  })
  const settle=()=>p.waitForTimeout(240)
  try{
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(id=>document.title===id,c.id);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();if(c.mode==='ir')await p.getByRole('button',{name:labels.ir,exact:true}).click();await f.locator('html[data-mode='+c.mode+']').waitFor();await pane.waitFor();await f.locator('#editor:not(.locked)').waitFor();await settle()
   const initial=await stats();assert.equal(initial.state.undoDepth,0);const instance=initial.state.instance
   const receipts=async()=>{const a=await stats();return a.qa.receipts.filter(x=>(x.kind==='snapshot'?x.after.instance:x.before.instance)===instance)}
   if(c.kind.startsWith('pending-')){
    r.stage='typing then immediate '+c.key;await place(1);await settle();await p.keyboard.press('Q');await p.keyboard.press(c.key);await settle()
    const a=await stats(),[before,after]=a.qa.events;r.first=a;assert.equal(a.qa.events.length,2);assert(before.state.pending,'rapid typing was not actually pending');assert.equal(before.settled.undoDepth,1);assert.equal(after.changed,true);assert.equal(after.token,before.token);assert.equal(after.state.pending,true);assert.equal(after.settled.undoDepth,2);assert.notEqual(after.settled.current.id,before.settled.current.id)
    const movedQ=(c.key==='Tab'?nested:root).replace('TARGET','TAQRGET'),priorQ=c.base.replace('TARGET','TAQRGET')
    assert.equal((await snap()).rows[1].depth,c.key==='Tab'?2:1)
    // Do not move caret between Tab and next typing; a real command must
    // preserve the original logical point, including a native bookmark split.
    r.stage='next typing';await p.keyboard.press('R');await settle();const expected=movedQ.replace('TAQRGET','TAQRRGET');assert.equal((await stats()).state.undoDepth,3);assert.equal(r.puts,0);await save(expected)
    for(const [stage,body] of [['undo-next',movedQ],['undo-tab',priorQ],['undo-typing',c.base],['redo-typing',priorQ],['redo-tab',movedQ],['redo-next',expected]]){r.stage=stage;await p.keyboard.press(stage.startsWith('undo')?'Control+z':'Control+y');await settle();await save(body)}
    const pushes=(await receipts()).filter(x=>x.kind==='snapshot'&&x.classification!=='seed');assert.equal(pushes.length,3);assert.deepEqual(pushes.map(x=>x.origin),['pending','explicit','scheduled']);assert.equal(new Set(pushes.map(x=>x.step.id)).size,3);assert.equal((await receipts()).filter(x=>x.kind==='apply'&&x.phase==='after').length,6)
   }else if(c.kind==='no-op'){
    r.stage='no-op';await place(0);const before=await snap();await p.keyboard.press('Tab');await p.keyboard.press('Shift+Tab');await p.waitForTimeout(cfg.save.draftDelayMs+100);const after=await snap();r.noOpCaret={before,after};const{raw:rawBefore,...logicalBefore}=before,{raw:rawAfter,...logicalAfter}=after;assert.equal(logicalBefore.anchor.index,0);assert.equal(logicalBefore.anchor.offset,2);assert.deepEqual(logicalAfter,logicalBefore);assert.equal((await stats()).qa.events.length,0);assert.equal((await stats()).state.undoDepth,0);assert.equal(r.puts,0);assert.equal(r.drafts,0);assert.deepEqual(await fs.readFile(file),original)
   }else if(c.kind==='stale'){
    r.stage='stale';await place(1);await fr().evaluate(()=>window.qaTabOwner.option='stale');await p.keyboard.press('Tab');await p.waitForTimeout(cfg.save.draftDelayMs+100);const a=await stats();assert.deepEqual(a.qa.events.map(x=>[x.phase,x.changed??null]),[['before',null],['after',false]]);assert.equal((await snap()).rows[1].depth,1);assert.equal(a.state.undoDepth,0);assert.equal(r.puts,0);assert.equal(r.drafts,0);assert.deepEqual(await fs.readFile(file),original)
   }else if(c.kind==='non-tab'){
    r.stage='non-Tab Enter';await place(1);await p.keyboard.press('Enter');await settle();assert.equal((await stats()).qa.events.length,0);assert.equal(r.puts,0);assert.deepEqual(await fs.readFile(file),original)
   }else{
    r.stage=c.kind;await place(1,c.kind==='reverse');if(c.kind==='decline')await fr().evaluate(()=>window.qaTabOwner.option='decline');const before=await snap();await p.keyboard.press('Tab');await settle();const a=await stats(),after=await snap();assert.equal(after.rows[1].depth,2);assert(after.focused);assert.equal(after.selected,before.selected);if(c.kind==='reverse'){assert.equal(before.direction,'backward');assert.equal(after.direction,before.direction);assert.deepEqual(after.anchor,before.anchor);assert.deepEqual(after.focus,before.focus)};assert.equal(a.qa.events.length,c.kind==='decline'?1:2);if(c.kind!=='decline')assert.equal(a.qa.events.at(-1).changed,true);assert.equal(a.state.undoDepth,1);await save(c.kind==='empty-task'?'- [ ] First\n  - [ ] ':nested)
   }
   const result=await stats();assert.deepEqual(result.qa.issues,[]);assert(result.qa.keys.some(x=>x.key===(c.kind==='non-tab'?'Enter':'Tab')));r.pass=true
  }catch(e){r.error=String(e.message).slice(0,1600)}finally{r.observed=await stats().catch(()=>null);r.projection=await snap().catch(()=>null);await p.close();await publish();console.log(c.id,r.pass?'PASS':r.stage+' FAIL '+r.error)}
 }
}finally{await ctx?.close();await browser?.close();await svc?.close();const dir=await fs.realpath(temp);if(path.dirname(dir)===await fs.realpath(os.tmpdir())&&path.basename(dir).startsWith('LocalMD-list-tab-history-owner-'))await fs.rm(dir,{recursive:true,force:true,maxRetries:4});await publish()}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert(report.cases.every(c=>c.pass),'list Tab native owner failure')
