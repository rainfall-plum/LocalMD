// Real trusted keyboard regression for LP fold-render ownership: Vditor can
// replace LI in input before Fold's queued animation-frame decoration runs.
// Only this isolated test parks animation callbacks until the Enter event task;
// no product hook, untrusted key event, forced selection or document mutation.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const raw='BEFORE\n\n- Lead\n- `lmd:toggle` Parent\n  - AChild\n  - `lmd:toggle` Inner\n    - SECRET\n  - TailChild\n- Next\n\nAFTER\n'
const plain='BEFORE\n\n- `ordinary` Parent\n- Next\n\nAFTER\n'
const names={wysiwyg:'所见即所得',ir:'即时渲染'}
const bytes=text=>Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const fixtures=[]
for(const mode of Object.keys(names)){
 for(const selected of [false,true]){
  for(const closed of [false,true])fixtures.push({id:mode+'-'+(selected?'selected':'caret')+'-'+(closed?'closed':'open')+'-hold',mode,selected,closed,hold:true,ordinary:false})
  fixtures.push({id:mode+'-'+(selected?'selected':'caret')+'-open-control',mode,selected,closed:false,hold:false,ordinary:false})
 }
 fixtures.push({id:mode+'-ordinary-hold',mode,selected:false,closed:false,hold:true,ordinary:true})
}
const choose=new RegExp(process.argv[2]||'.'), cases=fixtures.filter(c=>choose.test(c.id));assert(cases.length)
const out=process.env.QA_EVIDENCE,tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-fold-fresh-')),notes=path.join(tmp,'notes')
const report={cases:[],errors:[],external:[]}
let svc,browser,ctx
try{
 await fs.mkdir(notes)
 for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.ordinary?plain:raw))
 const cfg=loadConfig('localmd.example.yaml')
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual'
 const server=net.createServer();await new Promise((r,j)=>server.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=server.address().port;await new Promise(r=>server.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})})
 report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1366,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{
  if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
  window.qaFreshEnableHold=false;window.qaFreshTrace=[]
  const originalRAF=window.requestAnimationFrame.bind(window),originalCancel=window.cancelAnimationFrame.bind(window)
  const frames=new Map();let holding=false
  window.requestAnimationFrame=cb=>{
   const entry={id:0,request:0,parked:false,invoke:null}
   entry.invoke=time=>{
    if(!frames.has(entry.id))return
    if(holding){entry.parked=true;return}
    frames.delete(entry.id);cb(time)
   }
   entry.id=entry.request=originalRAF(entry.invoke);frames.set(entry.id,entry);return entry.id
  }
  window.cancelAnimationFrame=id=>{const entry=frames.get(id);frames.delete(id);originalCancel(entry?.request??id)}
  function release(){
   if(!holding)return
   holding=false;window.qaFreshEnableHold=false
   const parked=[...frames.values()].filter(v=>v.parked)
   window.qaFreshTrace.push({phase:'release',parked:parked.length})
   for(const entry of parked){entry.parked=false;entry.request=originalRAF(entry.invoke)}
  }
  const ids=new WeakMap();let serial=0
  const id=node=>{if(!node)return null;if(!ids.has(node))ids.set(node,++serial);return ids.get(node)}
  const snapshot=(phase,event)=>{
   const s=getSelection(),a=s?.anchorNode,b=s?.focusNode,el=a instanceof Element?a:a?.parentElement
   const li=el?.closest('li'),first=li?.firstElementChild,head=first?.matches('p,h1,h2,h3,h4,h5,h6')?first:li
   const marker=head?.querySelector(':scope > code,:scope > span[data-type=code]')
   return {phase,type:event.type,key:event.key,inputType:event.inputType,trusted:event.isTrusted,
    prevented:event.defaultPrevented,holding,fold:li?.getAttribute('data-lmd-fold')??null,li:id(li),anchor:id(a),focus:id(b),
    a:s?.anchorOffset,b:s?.focusOffset,selected:s?.toString(),text:head?.textContent?.slice(0,110),
    marker:marker?.textContent,decorated:marker?.hasAttribute('data-lmd-fold-token')??false,
    bodies:li?Array.from(li.children).filter(e=>e!==head).map(e=>[e.tagName,e.hasAttribute('data-lmd-fold-body'),id(e)]):[]}
  }
  document.addEventListener('beforeinput',e=>{
   if(!(e.target instanceof Element)||!e.target.closest('.vditor-reset'))return
   if(window.qaFreshEnableHold&&e.data==='7'){
    holding=true;window.qaFreshTrace.push(snapshot('hold',e));setTimeout(release,2000)
   }
   if(e.inputType==='insertParagraph')window.qaFreshTrace.push(snapshot('native-enter',e))
  },true)
  document.addEventListener('keydown',e=>{
   if(e.key!=='Enter'||!(e.target instanceof Element)||!e.target.closest('.vditor-reset'))return
   window.qaFreshTrace.push(snapshot('enter-before-root',e))
   setTimeout(()=>{window.qaFreshTrace.push(snapshot('enter-after-task',e));release()},0)
  },true)
 })
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return (await r.json()).docs});await boot.close()
 for(const c of cases){
  const row={id:c.id,stage:'open',saves:[],contentPuts:0};report.cases.push(row)
  const p=await ctx.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  try{
   const doc=docs.find(d=>d.path===c.id+'.md');assert(doc)
   const file=path.join(notes,c.id+'.md'),url=svc.origin+'/?doc='+encodeURIComponent(doc.docId),target=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content'
   const put=req=>req.method()==='PUT'&&req.url()===target
   p.on('request',req=>{if(put(req))row.contentPuts++})
   await p.goto(url);await p.waitForFunction(id=>document.title===id,c.id);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   if(c.mode==='ir')await p.getByRole('button',{name:names.ir,exact:true}).click()
   const f=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(fr=>fr.url().includes('/editor.html'))
   const pane=f.locator('.vditor-'+c.mode+' > .vditor-reset:visible');await pane.waitFor();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   if(!c.ordinary){
    const button=f.getByRole('button',{name:'折叠：Parent',exact:true});await button.waitFor()
    if(c.closed){await button.click();await f.getByRole('button',{name:'展开：Parent',exact:true}).waitFor()}
   }
   const xy=await pane.evaluate(el=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){
    const i=n.data.indexOf('Parent');if(i<0)continue
    const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+6);const b=r.getBoundingClientRect();if(b.width&&b.height)return [b.x+b.width/2,b.y+b.height/2]
   }throw Error('missing Parent text')})
   const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+xy[0],box.y+xy[1]);await p.keyboard.press('End')
   await frame().evaluate(hold=>window.qaFreshEnableHold=hold,c.hold)
   row.stage='fast typing and Enter'
   await p.keyboard.type('987')
   if(c.selected){await p.keyboard.press('Shift+ArrowLeft');await p.keyboard.press('Shift+ArrowLeft')}
   // The normal control intentionally waits for a decorated title; the held
   // counterpart must instead prove Enter sees an undecorated LI.
   if(!c.hold&&!c.ordinary)await frame().waitForFunction(()=>{const n=getSelection()?.anchorNode,e=n instanceof Element?n:n?.parentElement;return e?.closest('li')?.dataset.lmdFold==='open'})
   const before=await frame().evaluate(()=>({selected:getSelection()?.toString()}));assert.equal(before.selected,c.selected?'87':'')
   await p.keyboard.press('Enter')
   await frame().waitForFunction(()=>window.qaFreshTrace.some(x=>x.phase==='enter-after-task'))
   row.trace=await frame().evaluate(()=>window.qaFreshTrace)
   const enter=row.trace.find(x=>x.phase==='enter-before-root'),after=row.trace.find(x=>x.phase==='enter-after-task')
   assert(enter.trusted&&after.trusted,'real Enter');assert.equal(enter.selected,c.selected?'87':'')
   if(c.hold){assert.equal(enter.holding,true,'Enter must occur within the controlled scheduling window');assert.equal(enter.fold,null,'new LI must be undecorated');assert.equal(enter.decorated,false,'token must not be decorated');assert(row.trace.some(x=>x.phase==='release'&&x.parked>0),'at least one actual frame was parked')}
   else assert.equal(enter.fold,'open','normal control Enter in decorated fold')
   if(!c.ordinary){
    assert.equal(after.prevented,true,'fold command or explicit guard owns Enter')
    assert(!row.trace.some(x=>x.phase==='native-enter'),'no native insertParagraph during fold handling')
   }
   const initial=c.ordinary?plain:raw,typed=initial.replace('Parent','Parent987'),title=c.selected?'Parent9':'Parent987'
   const final=c.ordinary?plain.replace('Parent','Parent987\n- NEWITEM'):c.closed?
     raw.replace('Parent',title).replace('- Next','- NEWITEM\n- Next'):raw.replace('Parent',title+'\n  - NEWITEM')
   async function save(expected,stage){
    row.stage=stage;const before=row.contentPuts,start=performance.now()
    const [response]=await Promise.all([p.waitForResponse(r=>put(r.request()),{timeout:15000}),p.keyboard.press('Control+s')])
    const sample={stage,status:response.status(),ms:Math.round(performance.now()-start)};row.saves.push(sample)
    assert.ok(response.ok(),stage+': content PUT '+response.status());assert.equal(await response.finished(),null)
    assert.equal(response.request().postDataJSON()?.text,expected,stage+': payload')
    assert.deepEqual(await fs.readFile(file),bytes(expected),stage+': original bytes')
    assert.equal(row.contentPuts,before+1,stage+': exactly one content PUT')
   }
   if(c.closed){
    // The pre-Enter title was closed, its current identity is undecorated and
    // unresolved. The guard must not alter that title or its current range.
    assert.equal(after.li,enter.li,'ambiguity guard keeps same LI')
    assert.equal(after.anchor,enter.anchor);assert.equal(after.focus,enter.focus)
    assert.equal(after.a,enter.a);assert.equal(after.b,enter.b)
    assert.equal(after.selected,enter.selected)
    assert.equal(row.contentPuts,0,'refused Enter did not save')
    assert.equal(await pane.locator('li').count(),7,'no added or transferred items on refused Enter')
    await f.getByRole('button',{name:'展开：Parent987',exact:true}).waitFor()
    await save(typed,'typed title after refused Enter')
    // After decoration settles, use the same real selection and retry; this
    // time closed-fold Enter starts a sibling, with original subtree intact.
    await p.keyboard.press('End')
    if(c.selected){await p.keyboard.press('Shift+ArrowLeft');await p.keyboard.press('Shift+ArrowLeft')}
    assert.equal(await frame().evaluate(()=>getSelection()?.toString()),c.selected?'87':'')
    await p.keyboard.press('Enter')
    await frame().waitForFunction(()=>window.qaFreshTrace.filter(x=>x.phase==='enter-after-task').length===2)
    row.retryTrace=await frame().evaluate(()=>window.qaFreshTrace)
    const retry=row.retryTrace.filter(x=>x.phase==='enter-before-root').at(-1),retryAfter=row.retryTrace.filter(x=>x.phase==='enter-after-task').at(-1)
    assert.equal(retry.fold,'closed','retry uses verified closed state');assert.equal(retryAfter.prevented,true)
    assert(!row.retryTrace.some(x=>x.phase==='native-enter'),'retried Enter remains fold-owned')
   }
   await p.keyboard.insertText('NEWITEM');await p.waitForTimeout(200)
   await save(final,'new title/child or sibling')
   await p.keyboard.press('Control+z');await p.keyboard.press('Control+z');await p.waitForTimeout(180)
   // Native ordinary-list history coalesces the rapid title edit in these
   // exact S1 baseline fixtures; a fold owns a separate structural transaction.
   await save(c.ordinary?initial:typed,c.ordinary?'ordinary native undo restores initial text':'undo typing and Enter restores original subtree')
   await p.keyboard.press('Control+y');await p.keyboard.press('Control+y');await p.waitForTimeout(180)
   await save(final,'redo')
   row.stage='reopen'
   const writes=row.contentPuts;await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   await p.getByRole('button',{name:'分屏预览',exact:true}).click();const source=f.locator('textarea.vditor-sv:visible');await source.waitFor()
   assert.equal(await source.inputValue(),final);assert.deepEqual(await fs.readFile(file),bytes(final))
   assert.equal(row.contentPuts,writes,'reopen did not write');row.pass=true
  }catch(err){row.error=String(err.message).slice(0,2000)}
  finally{await p.close();console.log(c.id,row.pass?'PASS':row.stage+' '+row.error);if(out)await fs.writeFile(out,JSON.stringify(report,null,2))}
 }
}finally{
 await ctx?.close();await browser?.close();await svc?.close()
 const resolved=await fs.realpath(tmp)
 if(path.dirname(resolved)===await fs.realpath(os.tmpdir())&&path.basename(resolved).startsWith('localmd-fold-fresh-'))await fs.rm(resolved,{recursive:true,force:true})
 if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.ok(report.cases.every(c=>c.pass),'fresh fold title regression')
