// Equal restored-copy cleanup, real Chrome, real service and NTFS. No real user notes.
// Run after build: node tests/equal-restored-copy-races.browser.mjs [newer-draft|newer-direct|lost-ack|external|lease|clean]
// Browser interception holds exact original requests; only lost-ack simulates transport failures.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {randomUUID,createHash} from 'node:crypto'
import {chromium,request as apiRequest} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig} from './frontend-release-evidence.mjs'

assert.equal(process.platform,'win32','native NTFS/Chrome acceptance')
const plans=['newer-draft','newer-direct','lost-ack','external','lease','clean']
const args=process.argv.slice(2),run=args.length?args:plans
assert(run.every(k=>plans.includes(k)))
const root=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(root,'LocalMD-equal-copy-races-')),notes=path.join(tmp,'notes')
const contents=Object.fromEntries(run.flatMap(k=>[[k,'# '+k+'\n\nSAME ORIGINAL A\n'],[k+'-other','# Other '+k+'\n\nUNRELATED ORIGINAL\n']]))
const initial=k=>contents[k]
const file=k=>path.join(notes,k+'.md')
const utf8=text=>Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const sample=async k=>{const f=file(k),s=await fs.stat(f,{bigint:true}),b=await fs.readFile(f);return {hash:sha(b),bytes:b.length,mtimeNs:String(s.mtimeNs),ino:String(s.ino),birthtimeNs:String(s.birthtimeNs)}}
const report={groups:[],http:[],api:[],errors:[],external:[],injections:[],cleanup:{}}
const snooze=ms=>new Promise(ok=>setTimeout(ok,ms))
async function until(check,message,ms=14000){
 const deadline=Date.now()+ms
 while(Date.now()<deadline){if(await check())return;await snooze(70)}
 throw Error(message)
}
const reserve=async p=>{const server=net.createServer();await new Promise((resolve,reject)=>server.once('error',reject).listen(p||0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port}
let svc,browser,admin,csrf,port
const apiPath=id=>'/api/docs/'+id
const btn=(p,name)=>p.getByRole('button',{name,exact:true})
const dlg=(p,name)=>p.getByRole('dialog',{name,exact:true})
const area=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
const state=p=>p.locator('button.save-state')
const rows=s=>[...s.drafts].sort((a,b)=>a.branch.localeCompare(b.branch))
const privateRecord=(s,branch)=>s.drafts.find(d=>d.branch===branch)
const requests=new WeakMap()
async function call(url,method='GET',data){
 const result=await admin.fetch(svc.origin+url,{method,...(data===undefined?{}:{data}),headers:csrf?{'x-csrf-token':csrf}:undefined})
 try{
  const body=await result.json()
  report.api.push({method,path:url,status:result.status(),...(method==='PUT'&&url.includes('/drafts/')?{kind:data.kind,editSeq:data.editSeq}:{})})
  return {status:result.status(),body}
 }finally{await result.dispose()}
}
const ok=async(url,method='GET',data)=>{const r=await call(url,method,data);assert.equal(r.status,200,JSON.stringify(r.body));return r.body}
const snap=id=>ok(apiPath(id))
const hist=id=>ok(apiPath(id)+'/history')
const seed=(id,branch,body)=>ok(apiPath(id)+'/drafts/'+encodeURIComponent(branch),'PUT',body)
async function writeHistory(id,body){
 const lease=await ok(apiPath(id)+'/lease','POST',{action:'acquire',tabId:'qa-history-seed'})
 const before=await snap(id)
 try{
  const saved=await ok(apiPath(id)+'/content','PUT',{...lease,branch:randomUUID(),editSeq:1,baseRev:before.baseRev,text:body,requestId:randomUUID()})
  assert(saved.baseRev&&!saved.unchanged&&!saved.conflict)
 }finally{await ok(apiPath(id)+'/lease','POST',{action:'release',tabId:'qa-history-seed',token:lease.token})}
}
async function newPage(ctx,label){
 const p=await ctx.newPage();p.setDefaultTimeout(8500)
 p.on('pageerror',e=>report.errors.push({label,message:e.message}))
 p.on('request',q=>{
  const u=new URL(q.url());if(u.origin!==svc.origin||!u.pathname.startsWith('/api/'))return
  const row={label,path:u.pathname,method:q.method(),time:Date.now(),status:null}
  if(['PUT','POST','DELETE'].includes(row.method)){
   try{const b=q.postDataJSON();row.body=Object.fromEntries(Object.entries(b).filter(([k])=>['branch','editSeq','kind','requestId','baseRev','text','unchangedOnly','action'].includes(k)))}catch{}
  }
  requests.set(q,row);report.http.push(row)
 })
 p.on('response',r=>{const row=requests.get(r.request());if(row){row.status=r.status();row.responseAt=Date.now()}})
 await p.goto(svc.ticket());await p.getByRole('combobox',{name:'搜索文件'}).waitFor()
 return p
}
async function context(){
 const ctx=await browser.newContext({viewport:{width:1440,height:950},serviceWorkers:'block'})
 await ctx.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"')})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(new URL(r.request().url()).origin);return r.abort()})
 return ctx
}
async function policy(p,mode){
 await btn(p,'设置').click();const d=dlg(p,'设置')
 await d.getByRole('tab',{name:'编辑与保存',exact:true}).click()
 const radio=d.getByRole('radio',{name:mode==='direct'?'直写模式':'草稿模式',exact:true})
 if(!await radio.isChecked())await radio.click()
 await until(async()=>await d.isVisible()&&await radio.isChecked(),'mode/settings lost')
 assert.equal(await d.getByRole('tab',{name:'编辑与保存',exact:true}).getAttribute('aria-selected'),'true')
 const manual=d.getByRole('radio',{name:/^手动(?:保存)?$/})
 if(!await manual.isChecked())await manual.click()
 await btn(d,'关闭对话框').click();await d.waitFor({state:'hidden'})
}
async function open(p,name,writable=true){
 await p.bringToFront();await p.keyboard.press('Control+k')
 await p.getByRole('combobox',{name:'搜索文件'}).fill(name+'.md')
 await p.getByRole('option').filter({hasText:name+'.md'}).first().click()
 await until(async()=>await p.locator('.breadcrumb').getAttribute('title')==='qa/'+name+'.md','wrong document')
 await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await area(p).waitFor()
 if(writable)await until(()=>area(p).isEditable(),'no lease')
}
async function restore(p,kind){
 await btn(p,'查看草稿与恢复副本').click()
 const dialog=dlg(p,'恢复草稿与副本')
 const entries=dialog.getByRole('group',{name:'草稿与恢复副本列表',exact:true})
 const target=entries.getByRole('button').filter({hasText:kind==='recovery'?'恢复副本 ·':'草稿 ·'})
 assert.equal(await target.count(),1,'must select correct source record, not just the first row')
 await target.click();await btn(dialog,'恢复到编辑区').click();await dialog.waitFor({state:'hidden'})
 await until(()=>area(p).isEditable(),'restored editor unavailable')
}
const keySave=async p=>{await p.bringToFront();await area(p).focus();await p.keyboard.press('Control+s')}
const writes=(id,mark)=>report.http.slice(mark).filter(r=>r.method==='PUT'&&r.path===apiPath(id)+'/content')
const privateWrites=(id,mark)=>report.http.slice(mark).filter(r=>/^(PUT|DELETE)$/.test(r.method)&&r.path.startsWith(apiPath(id)+'/drafts/'))

try{
 await fs.mkdir(notes)
 for(const [name,body] of Object.entries(contents))await fs.writeFile(file(name),utf8(body))
 const c=await fixtureConfig(tmp,notes,await reserve(),{save:{mode:'manual',idleMs:1100,draftDelayMs:180,draftMaxWaitMs:500},ui:{mode:'sv'}});port=c.server.port;c.scan.settleMs=150;c.scan.openCheckSeconds=1;c.lease={heartbeatSeconds:2,ttlSeconds:12}
 svc=await createServer(c);await svc.app.listen({host:'127.0.0.1',port})
 admin=await apiRequest.newContext({extraHTTPHeaders:{Origin:svc.origin}})
 csrf=(await ok('/api/session','POST',{ticket:svc.ticket().split('#')[1]})).csrf
 const catalog=(await ok('/api/catalog')).docs
 const idOf=name=>catalog.find(d=>d.path===name+'.md').docId
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 for(const scenario of run){
  const id=idOf(scenario),other=idOf(scenario+'-other')
  // Establish a real preexisting version (not an empty-history coincidence).
  const prev=initial(scenario).replace('ORIGINAL A','ORIGINAL B')
  await writeHistory(id,prev);await writeHistory(id,initial(scenario))
  assert.equal((await hist(id)).length,2)
  await fs.utimes(file(scenario),new Date('2021-01-01T00:00:00Z'),new Date('2021-01-01T00:00:00Z'))
  const snapshot=await snap(id),otherSnap=await snap(other)
  const historical=await hist(id),disk=await sample(scenario),otherDisk=await sample(scenario+'-other')
  const source=randomUUID(),sibling=randomUUID(),mode=['newer-direct','external','lease','lost-ack'].includes(scenario)?'direct':'draft'
  const kind=['newer-direct','lost-ack'].includes(scenario)?'recovery':'draft'
  const chosen={kind,text:snapshot.text,editSeq:17,baseRev:snapshot.baseRev,baseText:snapshot.text}
  const adjacent={kind:kind==='draft'?'recovery':'draft',text:snapshot.text+'Other private record\n',editSeq:22,baseRev:snapshot.baseRev,baseText:snapshot.text}
  // Same branch identifier in a *different document*, plus a different
  // branch in this document; both must survive even after a selected cleanup.
  if(scenario!=='clean'){
   assert((await seed(id,sibling,adjacent)).saved)
   assert((await seed(id,source,chosen)).saved)
   assert((await seed(other,source,{kind,text:otherSnap.text+'Another document private record\n',editSeq:17,baseRev:otherSnap.baseRev,baseText:otherSnap.text})).saved)
  }
  const prior=await snap(id),priorOther=await snap(other)
  const preserveOthers=async()=>{
   assert.deepEqual(rows(await snap(other)),rows(priorOther),'other doc same branch changed')
   assert.deepEqual(await sample(scenario+'-other'),otherDisk)
   assert.deepEqual(privateRecord(await snap(id),sibling),privateRecord(prior,sibling),'unselected sibling was consumed')
   assert.deepEqual(await hist(id),historical,'equal-copy cleanup added/removed history')
  }
  const ctx=await context();let peerCtx,peer,p,routeError
  try{
   p=await newPage(ctx,scenario);await policy(p,mode);await open(p,scenario)
   assert.equal(await area(p).inputValue(),snapshot.text)
   if(scenario!=='clean')await restore(p,kind)
   assert.equal(await area(p).inputValue(),snapshot.text)
   const mark=report.http.length
   if(scenario==='clean'){
    await keySave(p);await keySave(p);await snooze(1200)
    assert.equal(writes(id,mark).length,0);assert.equal(privateWrites(id,mark).length,0)
    assert.deepEqual(await sample(scenario),disk);assert.deepEqual(rows(await snap(id)),[])
    assert.deepEqual(await hist(id),historical)
    report.groups.push({scenario,pass:true,contentPuts:0,privateWrites:0});console.log('PASS',scenario);continue
   }
   if(scenario==='lease'){
    peerCtx=await context();peer=await newPage(peerCtx,scenario+' peer');await open(peer,scenario,false)
    await until(async()=>!await area(peer).isEditable(),'peer not read-only')
   }
   let receipt,saveId,attempts=0,blockLookup=scenario==='lost-ack',lookupCount=0,actualNewer,externalDisk
   if(scenario==='lost-ack')await p.route(u=>u.pathname.startsWith('/api/operations/'),async route=>{
    try{
     assert(saveId);assert.equal(new URL(route.request().url()).pathname,'/api/operations/'+saveId)
     lookupCount++
     if(blockLookup){
      report.injections.push({scenario,type:'operation query 503 while reply lost',requestId:saveId})
      await route.fulfill({status:503,contentType:'application/json',json:{code:'QA_RECEIPT_UNAVAILABLE',message:'synthetic operation receipt outage'}})
     }else await route.continue()
    }catch(e){routeError=e;await route.abort().catch(()=>{})}
   })
   await p.route(u=>u.pathname===apiPath(id)+'/content',async route=>{
    if(route.request().method()!=='PUT')return route.continue()
    let r
    try{
     attempts++;const b=route.request().postDataJSON()
     assert.equal(b.unchangedOnly,true);assert.equal(b.branch,source);assert.equal(b.editSeq,chosen.editSeq);assert.equal(b.text,snapshot.text);assert.equal(b.baseRev,snapshot.baseRev)
     assert(b.requestId);saveId=b.requestId
     if(scenario.startsWith('newer')){
      const next={...chosen,text:chosen.text+'OTHER WINDOW NEWER COPY\n',editSeq:chosen.editSeq+5}
      // Genuine concurrent private branch update before the same physical
      // commit/CAS. Do not forge a 409 or replace the service response.
      assert((await seed(id,source,next)).saved)
      actualNewer=privateRecord(await snap(id),source);assert.equal(actualNewer.editSeq,next.editSeq)
     }else if(scenario==='external'){
      const stat=await fs.stat(file(scenario));const text=snapshot.text.replace('ORIGINAL A','ORIGINAL C')
      await fs.writeFile(file(scenario),utf8(text));await fs.utimes(file(scenario),stat.atime,stat.mtime)
      externalDisk=await sample(scenario);assert.equal(externalDisk.mtimeNs,disk.mtimeNs);assert.equal(externalDisk.bytes,disk.bytes);assert.notEqual(externalDisk.hash,disk.hash)
     }else if(scenario==='lease'){
      // Exact old request was already emitted. Give a real second browser
      // exclusive editing authority before it reaches the backend.
      await peer.bringToFront()
      const take=peer.getByRole('button',{name:'接管编辑',exact:true})
      const frameTake=peer.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true})
      if(await take.isVisible())await take.click();else await frameTake.click()
      await btn(dlg(peer,'接管编辑权'),'确认接管').click()
      await until(()=>area(peer).isEditable(),'peer failed actual takeover')
     }
     r=await route.fetch();receipt={status:r.status(),body:await r.json()}
     if(scenario==='lost-ack'){
      assert.equal(receipt.status,200);assert.equal(receipt.body.unchanged,true)
      assert.equal(privateRecord(await snap(id),source),undefined,'actual cleanup must have committed before lost ACK')
      report.injections.push({scenario,type:'lost genuine committed unchanged receipt',requestId:saveId})
      await route.abort('failed')
     }else await route.fulfill({response:r})
    }catch(e){routeError=e;await route.abort().catch(()=>{})}finally{await r?.dispose()}
   },{times:1})
   await keySave(p)
   await until(()=>{if(routeError)throw routeError;return !!receipt},'exact equality cleanup request absent',20000)
   if(scenario==='lost-ack'){
    await until(async()=>{if(routeError)throw routeError;return lookupCount>0&&/待核对/.test(await state(p).innerText())},'lost acknowledgement not exposed as uncertain')
    await preserveOthers();assert.deepEqual(await sample(scenario),disk)
    assert.equal(writes(id,mark).length,1)
    blockLookup=false
    await keySave(p)
    await until(async()=>{if(routeError)throw routeError;return report.http.slice(mark).some(r=>r.path==='/api/operations/'+saveId&&r.status===200)&&!/待核对|正在保存/.test(await state(p).innerText())},'explicit retry did not resolve actual receipt')
    assert.equal(privateRecord(await snap(id),source),undefined)
    assert.equal((await seed(id,source,chosen)).status,'stale','consumed exact seq must not reappear after ACK retry')
    assert.equal(writes(id,mark).length,1,'lost ACK replayed a new PUT')
    assert.deepEqual(await sample(scenario),disk)
   }else if(scenario.startsWith('newer')){
    await until(async()=>!/正在保存/.test(await state(p).innerText()),'newer copy exception did not settle')
    // A successful no-op receipt is legal only if it preserved the exact
    // newer row and warns the user; a 409 is also a truthful guarded refusal.
    assert([200,409].includes(receipt.status))
    assert.deepEqual(privateRecord(await snap(id),source),actualNewer)
    await until(async()=>/已恢复记录出现更新|草稿已更新|请重新核对|已保留新版/.test(await p.locator('body').innerText()),'newer-copy protection not communicated')
    assert.deepEqual(await sample(scenario),disk)
   }else if(scenario==='external'){
    assert.equal(receipt.status,409,'stale on-disk revision must reject unchanged-only removal')
    await until(async()=>!/正在保存/.test(await state(p).innerText()),'external conflict did not settle')
    assert.deepEqual(await sample(scenario),externalDisk)
    assert.deepEqual(privateRecord(await snap(id),source),privateRecord(prior,source),'external race consumed the chosen backup')
   }else if(scenario==='lease'){
    assert.equal(receipt.status,423)
    await until(async()=>!await area(p).isEditable(),'former owner did not become read-only')
    assert(await area(peer).isEditable())
    assert.deepEqual(privateRecord(await snap(id),source),privateRecord(prior,source))
    assert.deepEqual(await sample(scenario),disk)
   }
   await preserveOthers()
   assert.equal(writes(id,mark).length,1,'unnecessary/eager original commit')
   assert.equal(privateWrites(id,mark).filter(r=>r.method==='DELETE').length,0,'unconditional draft delete bypassed exact save authority')
   report.groups.push({scenario,pass:true,sourceKind:kind,mode,sourceSeq:chosen.editSeq,attempts,requestId:saveId,receiptStatus:receipt.status,unchanged:receipt.body.unchanged,lookupCount,physical:await sample(scenario),history:historical.length,siblingPreserved:true,otherDocPreserved:true})
   console.log('PASS',scenario,JSON.stringify(report.groups.at(-1)))
  }finally{
   if(peerCtx)await peerCtx.close()
   if(p)await p.unrouteAll({behavior:'wait'}).catch(()=>{})
   await ctx.close()
  }
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}catch(e){report.failure=String(e.stack||e);throw e}
finally{
 const errors=[]
 try{await admin?.dispose()}catch(e){errors.push(String(e))}
 try{await browser?.close();assert(!browser?.isConnected());report.cleanup.browserClosed=true}catch(e){errors.push(String(e))}
 try{await svc?.close();report.cleanup.serviceClosed=true}catch(e){errors.push(String(e))}
 try{assert.equal(await reserve(port),port);report.cleanup.portReleased=true}catch(e){errors.push(String(e))}
 try{assert.equal(path.dirname(await fs.realpath(tmp)),root);assert(path.basename(tmp).startsWith('LocalMD-equal-copy-races-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});report.cleanup.fixtureRemoved=true}catch(e){errors.push(String(e))}
 report.cleanup.errors=errors
 if(process.env.QA_EQUAL_COPY_EVIDENCE)await fs.writeFile(process.env.QA_EQUAL_COPY_EVIDENCE,JSON.stringify(report,null,2))
 console.log(JSON.stringify({chrome:report.chrome,groups:report.groups,apiRequests:report.http.length+report.api.length,cleanup:report.cleanup,error:report.failure},null,2))
 assert.deepEqual(errors,[])
}
