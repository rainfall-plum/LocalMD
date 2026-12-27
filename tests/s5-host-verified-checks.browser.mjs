// S5 actual host + native history race. Hold the application's existing
// GET (no synthetic response/no extra request) after successful own save.
// Verify real keyboard replay in same authority, then real NTFS external
// edit while that exact metadata observation is held.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const out=process.env.QA_EVIDENCE;assert(out);await(await fs.open(out,'wx')).close()
const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'lmd-s5-owned-check-')),notes=path.join(temp,'notes')
const initial='HEAD 😀 TARGET\n\nTAIL\n',edited=initial.replace('TARGET','TARGETq'),outside='External real disk revision.\n\nTAIL\n',enc=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const names={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const rep={chrome:'',cases:[],errors:[],external:[],cleanup:{}}
let svc,browser,ctx,p,heldRelease,streamOutage=false;const streamSockets=new Set()
const wait=async(fn,label,ms=15000)=>{const end=Date.now()+ms;do{if(await fn())return;await new Promise(r=>setTimeout(r,40))}while(Date.now()<end);throw Error('timed out '+label)}
try{
 await fs.mkdir(notes);for(const id of ['own','external','stream'])await fs.writeFile(path.join(notes,id+'.md'),enc(initial))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});cfg.lan.sharesFile=path.join(temp,'shares.yaml');Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.logging.enabled=false;cfg.plantuml.enabled=false
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg)
 // Track only this isolated service's real SSE sockets. A controlled network
 // interruption closes the actual stream, never injects an error event.
 svc.app.server.prependListener('request',(request)=>{if(request.url!=='/api/events'||request.method!=='GET')return;const socket=request.socket;streamSockets.add(socket);socket.once('close',()=>streamSockets.delete(socket));if(streamOutage)socket.destroy()})
 await svc.app.listen({host:'127.0.0.1',port:cfg.server.port});browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});rep.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1400,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{rep.external.push(r.request().url());return r.abort()})
 const arm={target:'',enabled:false,held:false,release:null}
 await ctx.route(u=>u.origin===svc.origin&&u.pathname.startsWith('/api/docs/'),async route=>{
  const request=route.request(),pathname=new URL(request.url()).pathname
  if(arm.enabled&&!arm.held&&request.method()==='GET'&&pathname===arm.target){
   arm.held=true
   await new Promise(r=>{arm.release=r;heldRelease=r})
  }
  try{await route.continue()}catch(e){if(!String(e).includes('closed'))throw e}
 })
 await ctx.addInitScript(()=>{
  const qa=window.qaVerifiedHost={wire:[],sse:[],keys:[],received:[],projections:[]},now=()=>performance.timeOrigin+performance.now()
  // Observe the real transferred port before the editor's own listener; never
  // delay or synthesize a receipt. The existing ready notification is emitted
  // after the accepted replay's new Vditor instance has finished mounting.
  let replay
  const snapshot=window.qaVerifiedProjection=()=>{
   const pane=document.querySelector('.vditor-ir > .vditor-reset'),s=getSelection()
   return {t:now(),mode:document.documentElement.dataset.mode,visible:!!pane?.getClientRects().length,editable:!!pane?.isContentEditable,focused:document.activeElement===pane,paragraphs:[...pane?.querySelectorAll(':scope > p')??[]].map(e=>e.textContent),selection:{anchor:s?.anchorNode?.textContent,anchorOffset:s?.anchorOffset,focusOffset:s?.focusOffset,collapsed:s?.isCollapsed}}
  }
  if(window!==parent)addEventListener('message',event=>{
   if(event.source!==parent||event.data?.type!=='connect'||!event.ports[0])return
   event.ports[0].addEventListener('message',({data})=>{
    if(data?.type!=='historyReceipt')return
    replay={t:now(),data:structuredClone(data),before:snapshot()}
    qa.received.push(replay)
   })
  },true)
  if(window===parent){
   localStorage.setItem('localmd.ui.allowMarkdownConversion','false')
   const es=window.EventSource;window.EventSource=class extends es{constructor(...args){super(...args);this.addEventListener('message',ev=>{try{const d=JSON.parse(ev.data);qa.sse.push({t:now(),type:d.type,docId:d.docId,revision:d.revision,seq:d.seq,instanceId:d.instanceId,mtimeNs:d.mtimeNs})}catch{}});this.addEventListener('error',()=>qa.sse.push({type:'error',t:now()}))}}
  }
  const raw=MessagePort.prototype.postMessage;MessagePort.prototype.postMessage=function(data,...rest){
   if(['state','change','historyChange','historyReceipt','ready'].includes(data?.type))qa.wire.push({t:now(),data:structuredClone(data)})
   if(window!==parent&&data?.type==='ready'&&replay?.data.accepted){
    const receipt=replay,projection={receipt:receipt.data,t:now(),ready:snapshot()}
    qa.projections.push(projection)
    requestAnimationFrame(()=>{projection.frame=snapshot()})
   }
   return raw.call(this,data,...rest)
  }
  addEventListener('keydown',e=>{if(e.isTrusted)qa.keys.push({t:now(),key:e.key,ctrl:e.ctrlKey,...(window!==parent&&['z','y'].includes(e.key.toLowerCase())?{projection:snapshot()}: {})})},true)
 })
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');return (await r.json()).docs});await boot.close()
 for(const kind of ['own','external','stream'].filter(x=>!process.argv[2]||new RegExp(process.argv[2]).test(x))){
  p=await ctx.newPage();p.setDefaultTimeout(12000);const row={kind,stage:'open',responses:[],requests:[],actions:[]};rep.cases.push(row)
  const id=docs.find(d=>d.path===kind+'.md').docId,file=path.join(notes,kind+'.md'),target='/api/docs/'+encodeURIComponent(id)
  arm.target=target;arm.enabled=false;arm.held=false;arm.release=null
  p.on('pageerror',e=>rep.errors.push(e.message))
  p.on('response',r=>{const q=r.request(),u=new URL(r.url());if(u.pathname===target||u.pathname.startsWith(target+'/'))row.responses.push({t:Date.now(),path:u.pathname,method:q.method(),status:r.status()});if(u.pathname===target+'/content'&&q.method()==='PUT'&&r.ok()){row.saveResponseAt=Date.now();arm.enabled=true}})
  p.on('request',q=>{const u=new URL(q.url());if(u.pathname===target||u.pathname.startsWith(target+'/'))row.requests.push({t:Date.now(),path:u.pathname,method:q.method(),source:q.method()==='PUT'?q.postDataJSON()?.text:undefined})})
  const fr=()=>p.frames().find(f=>f.url().includes('/editor.html')),f=p.frameLocator('iframe.lmd-editor')
  const state=()=>p.evaluate(()=>window.qaVerifiedHost.wire.filter(x=>x.data.type==='state'&&x.data.history).at(-1)?.data.history)
  const receipts=()=>p.evaluate(()=>window.qaVerifiedHost.wire.filter(x=>x.data.type==='historyReceipt').map(x=>x.data))
  const pane=()=>f.locator('.vditor-ir > .vditor-reset:visible')
  const originalCount=()=>row.requests.filter(x=>x.method==='PUT'&&x.path===target+'/content').length
  const save=async()=>{const [r]=await Promise.all([p.waitForResponse(r=>new URL(r.url()).pathname===target+'/content'&&r.request().method()==='PUT'),p.keyboard.press('Control+s')]);assert(r.ok());assert.equal(await r.finished(),null);assert.equal(r.request().postDataJSON().text,edited);await wait(async()=>Buffer.from(await fs.readFile(file)).equals(enc(edited)),'exact physical initial save')}
  try{
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(id));await p.waitForFunction(t=>document.title===t,kind);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   if(await fr().evaluate(()=>document.documentElement.dataset.mode)!=='wysiwyg')await p.getByRole('button',{name:names.wysiwyg,exact:true}).click()
   await f.locator('html[data-mode=wysiwyg]').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   await wait(async()=>(await state())?.editable===true,'initial authority')
   const domain=(await state()).domain;row.domain=domain
   const para=f.locator('.vditor-wysiwyg > .vditor-reset:visible > p').first()
   await para.click();await para.evaluate(e=>{const n=e.firstChild;getSelection().collapse(n,n.length)})
   await p.keyboard.press('q');await p.waitForTimeout(130)
   await p.getByRole('button',{name:names.ir,exact:true}).click();await f.locator('html[data-mode=ir]').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   await pane().locator(':scope > p').first().click()
   row.stage='own save held GET';await save();await wait(()=>arm.held,'existing post-save metadata GET held')
   row.heldAt=Date.now();assert.equal(originalCount(),1)
   await wait(async()=>{const h=await state();return h?.domain===domain&&h.editable},'first editable while known GET held')
   row.actions.push({label:'held exact own authority',history:await state(),time:Date.now()})
   if(kind==='own'){
    row.stage='cross undo/redo during held metadata'
    await p.waitForTimeout(350);assert.equal((await state()).editable,true,'known own metadata after catalog coalescing')
    const replay=async(key,before,next)=>{
     const prior=await state(),requestId=prior.requestFloor+1,seq=prior.seq+1,mark=(await receipts()).length
     assert.equal(prior.domain,domain);assert.equal(prior.editable,true)
     const frame=fr(),beforeKeys=await frame.evaluate(()=>window.qaVerifiedHost.keys.length)
     const expected=next.trimEnd().split('\n\n'),complete=s=>s?.mode==='ir'&&s.visible&&s.editable&&s.focused&&
       JSON.stringify(s.paragraphs)===JSON.stringify(expected)&&s.selection.collapsed&&s.selection.anchor===expected[0]&&
       s.selection.anchorOffset===expected[0].length&&s.selection.focusOffset===expected[0].length
     await p.keyboard.press(key)
     let receipt,proof
     // aria-busy=false describes the initial iframe connection, not each
     // asynchronous rich-text remount. Within the original receipt deadline
     // require this specific accepted command to reach its own ready + frame.
     await wait(async()=>{
      const fresh=(await receipts()).slice(mark)
      if(!fresh.length)return false
      assert.equal(fresh.length,1);receipt=fresh[0]
      assert.equal(receipt.accepted,true);assert.equal(receipt.domain,domain);assert.equal(receipt.requestId,requestId)
      assert.equal(receipt.seq,seq);assert.equal(receipt.requestFloor,requestId);assert.equal(receipt.text,next);assert.equal(receipt.editable,true)
      proof=await frame.evaluate(({domain,requestId,seq,beforeKeys})=>{
       const qa=window.qaVerifiedHost,same=r=>r?.domain===domain&&r.requestId===requestId&&r.seq===seq
       return {received:qa.received.find(r=>same(r.data)),projection:qa.projections.find(r=>same(r.receipt)&&r.frame),change:qa.wire.find(r=>r.data.type==='historyChange'&&r.data.domain===domain&&r.data.requestId===requestId),keys:qa.keys.slice(beforeKeys),current:window.qaVerifiedProjection()}
      },{domain,requestId,seq,beforeKeys})
      return !!proof.received&&!!proof.projection&&complete(proof.projection.ready)&&complete(proof.projection.frame)&&complete(proof.current)
     },'cross '+key+' accepted receipt and exact mounted projection')
     assert.deepEqual(proof.received.data,receipt)
     assert.equal(proof.change.data.before,before);assert.equal(proof.change.data.next,next)
     assert(proof.received.t>=proof.change.t&&proof.projection.t>=proof.received.t&&proof.projection.frame.t>=proof.projection.t)
     const trusted=proof.keys.filter(k=>k.ctrl&&k.key.toLowerCase()===key.at(-1))
     assert.equal(trusted.length,1);assert.equal(trusted[0].projection.focused,true);assert.equal(trusted[0].projection.editable,true)
     assert(arm.held&&arm.release,'the original metadata GET must remain held through the completed projection')
     assert.equal(originalCount(),1);assert.deepEqual(await fs.readFile(file),enc(edited))
     const after=await state();assert.equal(after.domain,domain);assert.equal(after.seq,seq);assert.equal(after.requestFloor,requestId);assert.equal(after.editable,true)
     row.actions.push({label:key+' exact accepted projection',history:after,receipt,proof,time:Date.now()})
    }
    await replay('Control+z',edited,initial)
    await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    assert.equal(await pane().locator(':scope > p').first().textContent(),'HEAD 😀 TARGET')
    await replay('Control+y',initial,edited)
    await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    assert.equal(await pane().locator(':scope > p').first().textContent(),'HEAD 😀 TARGETq')
    assert.equal(originalCount(),1);assert.deepEqual(await fs.readFile(file),enc(edited))
    assert.equal((await state()).domain,domain);assert(arm.held&&arm.release);const since=row.actions[0].time;const changes=await p.evaluate(since=>window.qaVerifiedHost.wire.filter(x=>x.t>=since&&x.data.type==='state'&&x.data.history).map(x=>x.data.history),since);assert(changes.every(h=>h.editable&&h.domain===domain),'own metadata emitted unnecessary freeze')
   }else if(kind==='external'){
    row.stage='external observed while known GET held'
    await fs.writeFile(file,enc(outside))
    await wait(async()=>{const h=await state();return h&&h.domain!==domain&&!h.editable},'real external generation frozen')
    row.actions.push({label:'external freeze',history:await state(),time:Date.now()})
    const count=(await receipts()).length;await p.keyboard.press('Control+z');await p.waitForTimeout(180)
    assert.equal((await receipts()).length,count);assert.equal(originalCount(),1);assert.deepEqual(await fs.readFile(file),enc(outside))
   }else{
    row.stage='transport interruption during known GET'
    assert(streamSockets.size>0,'actual SSE stream socket');streamOutage=true;for(const socket of [...streamSockets])socket.destroy()
    await wait(async()=>{const h=await state(),errors=await p.evaluate(()=>window.qaVerifiedHost.sse.filter(e=>e.type==='error').length);return h&&!h.editable&&errors>0},'real SSE disconnect freezes same authority')
    row.actions.push({label:'stream freeze',history:await state(),time:Date.now()})
    const count=(await receipts()).length;await p.keyboard.press('Control+z');await p.waitForTimeout(200)
    assert.equal((await receipts()).length,count);assert.deepEqual(await fs.readFile(file),enc(edited))
   }
   row.releaseAt=Date.now();arm.enabled=false;arm.release();heldRelease=undefined;arm.release=null
   if(kind==='stream'){streamOutage=false;await wait(async()=>{const h=await state();return h?.editable===true},'same grant and disk reconcile',20000);assert.equal((await state()).domain,domain)}
   if(kind==='external'){await wait(async()=>await pane().locator(':scope > p').first().textContent().catch(()=>null)==='External real disk revision.','authoritative external source');assert.notEqual((await state()).domain,domain)}
   if(kind==='own')assert.equal((await state()).domain,domain)
   assert.equal(originalCount(),1);assert.deepEqual(await fs.readFile(file),enc(kind==='external'?outside:edited));row.pass=true;row.stage='done'
  }catch(e){row.pass=false;row.error=String(e.stack||e)}finally{
   arm.enabled=false;streamOutage=false;heldRelease?.();heldRelease=undefined;arm.release=null;await ctx.setOffline(false).catch(()=>{})
   try{row.wire=await p.evaluate(()=>window.qaVerifiedHost.wire);row.events=await p.evaluate(()=>window.qaVerifiedHost.sse);row.child=await fr()?.evaluate(()=>window.qaVerifiedHost)}catch{}
   console.log(JSON.stringify({kind,pass:row.pass,stage:row.stage,error:row.error}));await p.close();p=undefined;await fs.writeFile(out,JSON.stringify(rep,null,2))
  }
 }
}finally{
 streamOutage=false;heldRelease?.();await ctx?.setOffline(false).catch(()=>{});await p?.close().catch(()=>{});rep.cleanup.pages=ctx?.pages().length??0;await ctx?.close();await browser?.close();await svc?.close()
 if(svc){const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(Number(new URL(svc.origin).port),'127.0.0.1',r));await new Promise(r=>probe.close(r));rep.cleanup.portReleased=true}
 assert.equal(path.dirname(temp),await fs.realpath(os.tmpdir()));assert(path.basename(temp).startsWith('lmd-s5-owned-check-'));await fs.rm(temp,{recursive:true,force:true,maxRetries:3});rep.cleanup.fixtureRemoved=!(await fs.stat(temp).catch(()=>null));await fs.writeFile(out,JSON.stringify(rep,null,2))
}
assert(rep.cases.length);assert.deepEqual(rep.errors,[]);assert.deepEqual(rep.external,[]);assert(rep.cases.every(c=>c.pass),JSON.stringify(rep.cases.filter(c=>!c.pass).map(c=>[c.kind,c.stage,c.error])))
