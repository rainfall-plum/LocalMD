// S5 host transport/BufferDoc integration, not an end-to-end history
// projection fixture. Observe the real authenticated MessagePort and issue
// synthetic protocol requests over it against real isolated server/NTFS.
// The separate integrated sandbox campaign exercises actual Ctrl+Z/Y.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const base=await fs.realpath(os.tmpdir()),dir=await fs.mkdtemp(path.join(base,'LocalMD-s5-host-domain-')),notes=path.join(dir,'notes')
const enc=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n'))
const initial='# Owner\n\nOriginal.\n',draftInitial='# Draft\n\nOriginal.\n',otherInitial='# Other\n\nUnchanged.\n'
const report={groups:[],errors:[],external:[],http:[],cleanup:{}}
let svc,browser,ca,cb,A,B,ids,serial=0,stage='setup'
const out=process.env.QA_EVIDENCE
const until=async(test,label,timeout=16000)=>{const end=Date.now()+timeout;do{if(await test())return;await new Promise(r=>setTimeout(r,55))}while(Date.now()<end);throw Error('Timed out '+label)}
const pass=(id,detail)=>{report.groups.push({id,pass:true,...detail});console.log('PASS',id,JSON.stringify(detail))}
const route=(id,suffix='')=>svc.origin+'/api/docs/'+encodeURIComponent(id)+suffix
const frameOf=p=>p.frames().find(f=>f.url().includes('/editor.html'))
const box=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
const dialog=p=>p.getByRole('dialog')
async function context(){
 const c=await browser.newContext({viewport:{width:1366,height:900}})
 await c.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await c.addInitScript(()=>{
   if(window===top){localStorage.setItem('localmd.ui.startup','"blank"');return}
   window.hostHistoryMessages=[]
   // Listen on the exact transferred port the real sandbox already owns.
   // Do not replace its onmessage handler or synthesize the host challenge.
   addEventListener('message',e=>{
      if(e.source!==parent||e.data?.type!=='connect'||e.ports.length!==1)return
      const port=e.ports[0];window.hostHistoryPort=port
      port.addEventListener('message',ev=>{
        if(ev.data?.type==='state'||ev.data?.type==='historyReceipt')window.hostHistoryMessages.push(ev.data)
      })
   },true)
 })
 return c
}
function capture(p,label){
 p.setDefaultTimeout(18000);p.on('pageerror',e=>report.errors.push({label,error:e.message}))
 p.on('response',r=>{const u=new URL(r.url()),q=r.request();if(u.pathname.startsWith('/api/'))report.http.push({label,path:u.pathname,method:q.method(),status:r.status(),action:u.pathname.endsWith('/lease')?q.postDataJSON()?.action:undefined})})
}
const latest=async p=>{const f=frameOf(p);return f?f.evaluate(()=>window.hostHistoryMessages.filter(x=>x.type==='state'&&x.history).at(-1)||null):null}
async function ready(p,expectedEditable=true,epochNot){
 await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 await until(async()=>{const x=await latest(p).catch(()=>null);return !!x&&x.history.editable===expectedEditable&&(!epochNot||x.history.domain!==epochNot)},'owner authority ready')
 const state=await latest(p)
 assert.deepEqual(Object.keys(state.history).sort(),['domain','editable','requestFloor','seq'])
 return state.history
}
async function talk(p,msg,kind='historyReceipt'){
 const f=frameOf(p),before=await f.evaluate(()=>window.hostHistoryMessages.length)
 await f.evaluate(m=>window.hostHistoryPort.postMessage(m),msg)
 await f.waitForFunction(({before,kind,id})=>window.hostHistoryMessages.slice(before).some(m=>m.type===kind&&(id===undefined||m.requestId===id)&&
   (kind!=='state'||typeof m.value==='string')),{before,kind,id:msg.requestId})
 return f.evaluate(({before,kind,id})=>window.hostHistoryMessages.slice(before).find(m=>m.type===kind&&(id===undefined||m.requestId===id)&&
   (kind!=='state'||typeof m.value==='string')),{before,kind,id:msg.requestId})
}
const command=(p,domain,before,next,requestId=++serial)=>talk(p,{type:'historyChange',domain,before,next,requestId})
const sync=(p,domain,requestId=++serial)=>talk(p,{type:'historySync',domain,requestId})
async function snapshot(p,id){const r=await p.request.get(route(id));assert.equal(r.status(),200);return r.json()}
async function catalog(p){const r=await p.request.get(svc.origin+'/api/catalog');assert.equal(r.status(),200);return (await r.json()).docs}
async function open(p,name){
 await p.bringToFront()
 const search=p.getByRole('combobox',{name:'搜索文件'})
 await p.keyboard.press('Control+k');await search.fill('qa/'+name)
 const option=p.getByRole('option').filter({hasText:name}).first();await option.waitFor();await option.click()
 await p.waitForFunction(n=>document.querySelector('.breadcrumb')?.getAttribute('title')==='qa/'+n,name)
}
async function draft(p,id,text,act){
 const wait=p.waitForResponse(r=>r.url().startsWith(route(id,'/drafts/'))&&r.request().method()==='PUT'&&r.request().postDataJSON()?.text===text&&r.ok())
 const reply=await act();const saved=await wait;assert.equal(await saved.finished(),null)
 assert.ok((await snapshot(p,id)).drafts.some(d=>d.text===text))
 return reply
}
async function save(p,id,file,text,raw=enc(text)){
 const wait=p.waitForResponse(r=>r.url()===route(id,'/content')&&r.request().method()==='PUT')
 await p.locator('.save-state').click()
 const saved=await wait;assert.ok(saved.ok());assert.equal(await saved.finished(),null);assert.equal(saved.request().postDataJSON().text,text)
 assert.deepEqual(await fs.readFile(file),raw)
 return ready(p)
}
const writes=id=>report.http.filter(x=>x.path===new URL(route(id,'/content')).pathname&&x.method==='PUT').length
try{
 await fs.mkdir(notes);await fs.writeFile(path.join(notes,'Owner.md'),enc(initial));await fs.writeFile(path.join(notes,'Draft.md'),enc(draftInitial));await fs.writeFile(path.join(notes,'Other.md'),enc(otherInitial))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}]
 cfg.ui.mode='sv';cfg.save.mode='manual';cfg.save.draftDelayMs=150;cfg.lease.heartbeatSeconds=2;cfg.lease.ttlSeconds=12;cfg.scan.settleMs=120
 cfg.logging.enabled=cfg.plantuml.enabled=cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(dir,'shares.yaml')
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
 const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=s.address().port;await new Promise(r=>s.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 ca=await context();cb=await context();A=await ca.newPage();B=await cb.newPage();capture(A,'A');capture(B,'B')
 await A.goto(svc.ticket());await A.getByRole('combobox',{name:'搜索文件'}).waitFor();ids=Object.fromEntries((await catalog(A)).map(x=>[x.path,x.docId]))
 await B.goto(svc.ticket());await B.getByRole('combobox',{name:'搜索文件'}).waitFor()
 const owner=ids['Owner.md'],draftId=ids['Draft.md'],file=path.join(notes,'Owner.md')
 stage='owner exact receipt'
 await open(A,'Owner.md');const ownerState=await ready(A),domain=ownerState.domain
 let next=initial+'\nS5 history result.\n',id=++serial
 const receipt=await draft(A,owner,next,()=>command(A,domain,initial,next,id))
 assert.deepEqual(receipt,{type:'historyReceipt',domain,seq:ownerState.seq+1,editable:true,requestFloor:id,requestId:id,accepted:true,text:next,toc:undefined,imageReference:undefined})
 assert.deepEqual(await fs.readFile(file),enc(initial));assert.equal(writes(owner),0)
 const replay=await command(A,domain,next,next+'duplicate',id)
 assert.equal(replay.accepted,false);assert.equal(replay.reason,'duplicate-request');assert.equal(replay.seq,receipt.seq)
 const bad=await command(A,domain,'wrong before','bad')
 assert.equal(bad.reason,'stale-source');assert.equal(bad.text,next)
 const canceled=++serial,syncReply=await sync(A,domain,canceled)
 assert.equal(syncReply.reason,'sync');assert.equal(syncReply.text,next);assert.equal(syncReply.seq,receipt.seq)
 assert.equal((await command(A,domain,next,'canceled',canceled)).reason,'duplicate-request')
 const ordinary=next+'Ordinary domain-tagged input.\n'
 await draft(A,owner,ordinary,async()=>frameOf(A).evaluate(m=>window.hostHistoryPort.postMessage(m),{type:'change',domain,value:ordinary}))
 const ordinaryReceipt=await sync(A,domain)
 assert.equal(ordinaryReceipt.text,ordinary);assert.equal(ordinaryReceipt.seq,receipt.seq+1);assert.equal(ordinaryReceipt.domain,domain)
 assert.equal(writes(owner),0);next=ordinary
 pass(stage,{domain,seq:receipt.seq,exactDraft:true,ordinaryDraft:true,originalWrites:0,duplicateAndSyncRejected:true})
 stage='own save preserves authority'
 const saved=await save(A,owner,file,next)
 assert.equal(saved.domain,domain)
 const afterSave=await sync(A,domain)
 assert.equal(afterSave.text,next);assert.equal(afterSave.domain,domain)
 // Reconcile the old baseline standalone sandbox projection with the host.
 // A rejected ordinary stale-domain change returns the current complete state.
 const correction=await talk(A,{type:'change',domain:'old-test-domain',value:'must not write'},'state')
 assert.equal(correction.value,next);assert.equal(correction.history.domain,domain)
 await until(async()=>await box(A).inputValue()===next,'authoritative projection')
 pass(stage,{sameDomain:true,exactBytes:true,contentWrites:writes(owner)})
 stage='active rename preserves authority'
 const tree=A.locator('aside > .tree-body'),root=tree.locator('[data-menu-folder="qa"]')
 if(await root.getAttribute('aria-expanded')==='false')await root.click()
 const row=tree.locator('button[data-menu-doc="'+owner+'"]');await row.waitFor();await row.press('Shift+F10')
 await A.locator('.workspace-context').getByRole('menuitem',{name:'重命名',exact:true}).press('Enter')
 await dialog(A).getByRole('textbox').fill('Renamed.md');await dialog(A).getByRole('textbox').press('Enter')
 await dialog(A).waitFor({state:'hidden'})
 const renamed=path.join(notes,'Renamed.md')
 await until(async()=>!!(await catalog(A)).find(d=>d.docId===owner&&d.path==='Renamed.md'),'renamed catalog')
 assert.equal((await ready(A)).domain,domain);assert.deepEqual(await fs.readFile(renamed),enc(next))
 pass(stage,{sameDocId:true,sameDomain:true,exactBytes:true})
 stage='external same display new raw version'
 const rev=(await snapshot(A,owner)).baseRev
 await fs.writeFile(renamed,Buffer.from(next)) // new raw format: same text, no BOM, LF instead of CRLF
 await until(async()=>(await snapshot(A,owner)).baseRev!==rev,'external raw revision')
 const external=await ready(A,true,domain)
 const old=await command(A,domain,next,'stale history')
 assert.equal(old.accepted,false);assert.equal(old.reason,'stale-domain');assert.equal(old.domain,external.domain);assert.equal(old.text,next)
 const stale=await talk(A,{type:'change',domain,value:'stale ordinary'},'state')
 assert.equal(stale.value,next);assert.equal(stale.history.domain,external.domain)
 assert.deepEqual(await fs.readFile(renamed),Buffer.from(next));assert.equal(writes(owner),1)
 pass(stage,{sameDisplayedText:true,newDomain:true,staleHistoryAndOrdinaryRejected:true,externalRawBytesExact:true})
 stage='real lease takeover'
 await open(B,'Renamed.md');const waiter=await ready(B,false)
 const beforeTakeover=writes(owner)
 const takeover=B.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true})
 await takeover.click();await dialog(B).getByRole('button',{name:'确认接管',exact:true}).click()
 const winner=await ready(B,true,waiter.domain),loser=await ready(A,false,external.domain)
 const lost=await command(A,external.domain,next,'late lost-owner')
 assert.equal(lost.accepted,false);assert.equal(lost.reason,'stale-domain');assert.equal(lost.domain,loser.domain)
 const winnerText=next+'Winner.\n'
 const accepted=await draft(B,owner,winnerText,()=>command(B,winner.domain,next,winnerText))
 assert.equal(accepted.accepted,true);assert.equal(writes(owner),beforeTakeover);assert.deepEqual(await fs.readFile(renamed),Buffer.from(next))
 pass(stage,{oldLeaseDomainRejected:true,newGrantDomain:true,winningDraftOnly:true})
 stage='draft close and restore'
 await open(A,'Draft.md');const ds=await ready(A),draftText=draftInitial+'\nRecovered draft.\n'
 const dReceipt=await draft(A,draftId,draftText,()=>command(A,ds.domain,draftInitial,draftText))
 assert.equal(dReceipt.accepted,true);assert.deepEqual(await fs.readFile(path.join(notes,'Draft.md')),enc(draftInitial))
 // Complete authoritative projection for this standalone host-only fixture.
 await talk(A,{type:'change',domain:'old-test-domain',value:'not accepted'},'state')
 await A.locator('.breadcrumb .path-copy-button').focus();await A.keyboard.press('Alt+w')
 await dialog(A).getByRole('button',{name:'保留草稿并关闭',exact:true}).click()
 await dialog(A).waitFor({state:'hidden'})
 await open(A,'Draft.md');const reopened=await ready(A,true,ds.domain)
 await A.getByRole('button',{name:'查看草稿',exact:true}).click()
 const restore=A.getByRole('dialog',{name:'恢复草稿'})
 await restore.getByRole('group',{name:'草稿列表'}).getByRole('button').first().click()
 await restore.getByRole('button',{name:'恢复到编辑区',exact:true}).click();await restore.waitFor({state:'hidden'})
 const recovered=await ready(A,true,reopened.domain)
 assert.equal((await sync(A,recovered.domain)).text,draftText)
 assert.equal((await command(A,ds.domain,draftText,'old branch')).reason,'stale-domain')
 assert.equal(writes(draftId),0);assert.deepEqual(await fs.readFile(path.join(notes,'Draft.md')),enc(draftInitial))
 assert.deepEqual(await fs.readFile(path.join(notes,'Other.md')),enc(otherInitial))
 pass(stage,{newBufferDomain:true,newDraftBranchDomain:true,draftPreserved:true,otherOriginalUntouched:true})
} catch(e){report.failure={stage,error:e.message};throw e}
finally{
 try{await A?.close();await B?.close();await ca?.close();await cb?.close();await browser?.close();await svc?.close()}finally{
   if(path.dirname(dir)!==base||!path.basename(dir).startsWith('LocalMD-s5-host-domain-'))throw Error('invalid cleanup scope')
   await fs.rm(dir,{recursive:true,force:true});report.cleanup.removed=true
   if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
 }
}
assert.equal(report.errors.length,0);assert.equal(report.external.length,0);assert.equal(report.groups.length,6)