// Save policy acceptance, real Windows Chrome and NTFS synthetic files only.
// Usage after the integrated build:
//   node tests/direct-save-policy.browser.mjs [baseline|receipt-success|receipt-defense|smoke|manual|auto|external|identity|lease|fault|migration|inflight|large-draft|large-direct]
// All cases use actual UI/HTTP; explicit route failures are labeled fault injection.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig} from './frontend-release-evidence.mjs'

assert.equal(process.platform,'win32','requires real Windows NTFS and Chrome')
const root=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(root,'LocalMD-direct-save-qa-')),notes=path.join(tmp,'notes')
const names=['base','receipt-success','receipt-defense','smoke','manual','auto','external','identity','lease','lease-next','fault','fault-next','migration-a','migration-b','inflight','large-draft','large-direct']
const originals=Object.fromEntries(names.map(n=>[n,'# '+n+'\n\nORIGINAL '+n+' A\n']))
const longText='# Large actual file\n\n'+('A representative Markdown line with ordinary words and 0123456789 '.repeat(2)+'\n').repeat(2050)+'\n'
originals['large-draft']=originals['large-direct']=longText
const file=n=>path.join(notes,n+'.md')
const bytes=text=>Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const digest=b=>createHash('sha256').update(b).digest('hex')
const sample=async n=>{const b=await fs.readFile(file(n)),s=await fs.stat(file(n),{bigint:true});return {hash:digest(b),mtimeNs:String(s.mtimeNs),bytes:b.length,ino:String(s.ino),birthtimeNs:String(s.birthtimeNs)}}
const report={chrome:'',groups:[],http:[],pageErrors:[],external:[],cleanup:{},injections:[]},gates=[]
const pairs=new WeakMap()
const plans=['baseline','receipt-success','receipt-defense','smoke','manual','auto','external','identity','lease','fault','migration','inflight','large-draft','large-direct']
const args=process.argv.slice(2),run=args.length?args:plans
assert(run.every(g=>plans.includes(g)),'unknown acceptance group')
let svc,browser,context,port
const bind=async p=>{const n=net.createServer();await new Promise((ok,bad)=>n.once('error',bad).listen(p||0,'127.0.0.1',ok));const found=n.address().port;await new Promise(ok=>n.close(ok));return found}
const sleep=ms=>new Promise(ok=>setTimeout(ok,ms))
async function until(fn,msg,timeout=14000){
 const t=Date.now()+timeout;while(Date.now()<t){if(await fn())return;await sleep(80)}throw Error(msg)
}
const waitFor=(p,method,pathname)=>p.waitForResponse(r=>r.request().method()===method&&new URL(r.url()).pathname===pathname,{timeout:12000})
const gate=()=>{let release;const promise=new Promise(ok=>release=ok);gates.push(release);return {promise,release}}
const group=(name,evidence)=>{report.groups.push({name,evidence,pass:true});console.log('PASS',name,JSON.stringify(evidence))}
const docs=async p=>{const r=await p.request.get(svc.origin+'/api/catalog');try{assert.equal(r.status(),200);return (await r.json()).docs}finally{await r.dispose()}}
const byName=async(p,n)=>(await docs(p)).find(x=>x.path===n+'.md')
const snapshot=async(p,id)=>{const r=await p.request.get(svc.origin+'/api/docs/'+id);try{assert.equal(r.status(),200);return await r.json()}finally{await r.dispose()}}
const history=async(p,id)=>{const r=await p.request.get(svc.origin+'/api/docs/'+id+'/history');try{assert.equal(r.status(),200);return await r.json()}finally{await r.dispose()}}
const historyText=async(p,id,v)=>{const r=await p.request.get(svc.origin+'/api/docs/'+id+'/history/'+v);try{assert.equal(r.status(),200);return (await r.json()).text}finally{await r.dispose()}}
const op=(id,tail='/content')=>'/api/docs/'+id+tail
const calls=(id,mark=0)=>report.http.slice(mark).filter(r=>r.path.startsWith(op(id,'')))
const writes=(id,mark=0)=>calls(id,mark).filter(r=>r.path===op(id)&&r.method==='PUT')
const drafts=(id,mark=0)=>calls(id,mark).filter(r=>r.path.includes('/drafts/')&&r.method==='PUT')
const kind=r=>r.body?.kind??'draft'
const state=p=>p.locator('button.save-state')
const area=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
const label=p=>p.locator('.breadcrumb').getAttribute('title').catch(()=>null)
const btn=(p,n)=>p.getByRole('button',{name:n,exact:true})
const radio=(p,n)=>p.getByRole('radio',{name:n,exact:typeof n==='string'})
const modal=(p,n)=>p.getByRole('dialog',{name:n,exact:true})
async function page(label){
 const p=await context.newPage();p.setDefaultTimeout(7500)
 p.on('pageerror',e=>report.pageErrors.push({label,message:e.message}))
 p.on('request',q=>{
  const u=new URL(q.url());if(u.origin!==svc.origin||!u.pathname.startsWith('/api/'))return
  const m=q.method(),row={label,path:u.pathname,method:m,time:Date.now(),status:null}
  // Only synthetic body, branch and request identity. Never log auth/lease tokens.
  if(m==='PUT'||u.pathname.endsWith('/lease')||u.pathname.endsWith('/restore')){
   try{const b=q.postDataJSON();if(b)row.body=Object.fromEntries(Object.entries(b).filter(([k])=>['text','baseText','baseRev','editSeq','branch','kind','requestId','action','tabId','epoch'].includes(k)))}catch{}
  }
  pairs.set(q,row);report.http.push(row)
 })
 p.on('response',r=>{const row=pairs.get(r.request());if(row){row.status=r.status();row.responseAt=Date.now()}})
 await p.goto(svc.ticket())
 await p.getByRole('combobox',{name:'搜索文件'}).waitFor()
 return p
}
async function selectTarget(p,n){
 await p.bringToFront()
 await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件'}).fill(n+'.md')
 await p.getByRole('option').filter({hasText:n+'.md'}).first().click()
}
async function open(p,n,writable=true){
 if(await label(p)!=='qa/'+n+'.md')await selectTarget(p,n)
 await until(async()=>await label(p)==='qa/'+n+'.md','target not active: '+n)
 await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 await area(p).waitFor()
 if(writable)await until(()=>area(p).isEditable(),'no editable lease: '+n)
 return (await byName(p,n)).docId
}
async function append(p,text){
 await area(p).click();await p.keyboard.press('Control+End');await p.keyboard.type(text)
 return area(p).inputValue()
}
async function readySettings(p){
 const settings=modal(p,'设置')
 if(!await settings.isVisible())await btn(p,'设置').click()
 await settings.getByRole('tab',{name:'编辑与保存',exact:true}).click()
 return settings
}
async function closeSettings(p){
 const settings=modal(p,'设置')
 // Every user of this helper has explicitly opened Settings. After a mode
 // switch it must still be open, not silently disappear and be reopened here.
 assert(await settings.isVisible(),'settings unexpectedly closed')
 await settings.getByRole('button',{name:'关闭对话框',exact:true}).click()
 await settings.waitFor({state:'hidden'})
}
const policyName=mode=>mode==='direct'?'直写模式':'草稿模式'
async function verifyModeSettings(p,mode){
 const settings=modal(p,'设置')
 const tab=settings.getByRole('tab',{name:'编辑与保存',exact:true})
 // Deliberately no click/reopen: verify the actual committed return to the
 // original category after either automatic clean switch or migration review.
 await until(async()=>await settings.isVisible()&&await tab.getAttribute('aria-selected')==='true'&&
   await radio(p,policyName(mode)).isChecked().catch(()=>false),'settings/category/selected mode not retained')
 const group=settings.getByRole('radiogroup',{name:'文档保存模式',exact:true})
 const widths=await group.locator('label.settings-option').evaluateAll(labels=>labels.map(label=>({name:label.textContent.trim(),width:label.getBoundingClientRect().width})))
 assert.deepEqual(widths.map(x=>x.name),['草稿模式','直写模式'])
 assert(widths.every(x=>x.width>0)&&Math.abs(widths[0].width-widths[1].width)<1.5,'mode buttons must have equal visible width')
 const explanation=await settings.locator('[data-setting=persistenceMode] .settings-support').innerText()
 assert(explanation.includes('草稿模式支持多标签')&&explanation.includes('直写模式只编辑当前一篇文档'),'mode description disagrees with workspace policy')
 report.settingTransitions??=[]
 report.settingTransitions.push({mode,category:'编辑与保存',widths,explanation})
 return settings
}
async function policy(p,mode,{keep,trigger}={}){
 // Activate the product settings controls; do not manufacture mode state.
 const settings=await readySettings(p)
 const choice=radio(p,policyName(mode))
 if(!await choice.isChecked()){
  const original=await settings.elementHandle()
  assert(original)
  await choice.click()
  const review=modal(p,'切换保存模式')
  if(keep){
   // Dirty transitions explicitly go through review and return to Settings.
   await review.waitFor()
   const options=review.getByRole('radio',{name:keep,exact:true})
   await options.first().waitFor()
   assert(await options.count()>0,'dirty migration must expose actual decisions')
   for(const option of await options.all())await option.check()
   await review.getByRole('button',{name:'确认切换',exact:true}).click()
   await review.waitFor({state:'hidden'})
  }
  await verifyModeSettings(p,mode)
  if(!keep)assert(await original.evaluate(e=>e.isConnected),'clean switch replaced/dismissed the original settings dialog')
  await original.dispose()
 }else await verifyModeSettings(p,mode)
 if(trigger){const action=radio(p,trigger==='auto'?/^自动(?:保存)?$/:/^手动(?:保存)?$/);if(!await action.isChecked())await action.click();assert.ok(await action.isChecked())}
 const explanation=await modal(p,'设置').locator('[data-setting=saveTrigger] .settings-support').innerText()
 if(mode==='draft'){
  assert(explanation.includes('独立草稿')&&explanation.includes('写入原文件')&&/Ctrl\s*\+\s*S/i.test(explanation),'draft/trigger description must distinguish private draft and original save')
 }else{
  assert(explanation.includes('切换或关闭文档前须确认原文件保存成功')&&explanation.includes('恢复副本')&&
    explanation.includes('不表示原文件已保存')&&explanation.includes('最后改动仍可能丢失'),'direct/trigger description must distinguish original durability, recovery, and navigation')
 }
 report.settingTransitions.at(-1).triggerExplanation=explanation
 await closeSettings(p)
}
async function exactSave(p,id,n,expected){
 const n0=report.http.length,ack=waitFor(p,'PUT',op(id));await area(p).focus();await p.keyboard.press('Control+s')
 const r=await ack;assert.equal(r.status(),200);const b=r.request().postDataJSON();assert.equal(b.text,expected);assert.ok(b.requestId)
 const a=await r.json();assert(a.baseRev&&!a.pending&&!a.conflict)
 await until(async()=>Buffer.compare(await fs.readFile(file(n)),bytes(expected))===0,'physical bytes not committed')
 await until(async()=>/已写入原文件/.test(await state(p).innerText()),'committed status absent')
 assert.equal(writes(id,n0).length,1)
 return {requestId:b.requestId,baseRev:a.baseRev,sha:digest(await fs.readFile(file(n)))}
}
async function assertPhysical(n,text){assert.deepEqual(await fs.readFile(file(n)),bytes(text))}
async function sameContext(fn){context=await browser.newContext({viewport:{width:1440,height:950},serviceWorkers:'block'});try{
 await context.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"')})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(new URL(r.request().url()).origin);return r.abort()})
 await fn()
 }finally{for(const release of gates.splice(0))release();for(const p of context.pages())await p.unrouteAll({behavior:'wait'});await context.close();context=undefined}}
try{
 await fs.mkdir(notes)
 for(const n of names)await fs.writeFile(file(n),bytes(originals[n]))
 // NTFS stores sub-millisecond timestamps; seed the same-size/mtime case
 // to a fixed whole second to make exact restoration through fs.utimes possible.
 await fs.utimes(file('external'),new Date('2021-01-01T00:00:00Z'),new Date('2021-01-01T00:00:00Z'))
 port=await bind(0);assert(![17680,18680].includes(port))
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual',idleMs:1100,draftDelayMs:180,draftMaxWaitMs:500},ui:{mode:'sv'}})
 cfg.scan.settleMs=150;cfg.scan.openCheckSeconds=1;cfg.lease={heartbeatSeconds:2,ttlSeconds:12}
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port});report.port=port
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 for(const scenario of run){
  await sameContext(async()=>{
   const p=await page(scenario)
   if(scenario==='baseline'){
    const n='base',id=await open(p,n),before=await sample(n),mark=report.http.length
    const next=await append(p,'DRAFT BASELINE')
    await until(()=>drafts(id,mark).some(r=>r.status===200),'baseline draft ACK')
    assert.equal(writes(id,mark).length,0);assert.deepEqual(await sample(n),before)
    assert(drafts(id,mark).every(r=>kind(r)==='draft'))
    const saved=await exactSave(p,id,n,next),versions=await history(p,id);assert(versions.length>0);assert.equal(await historyText(p,id,versions[0].version),originals[n])
    group('old draft manual preserves original until save',saved)
    return
   }
   if(scenario==='receipt-success'||scenario==='receipt-defense'){
    const n=scenario,id=await open(p,n)
    const next=await append(p,'REQUEST RECEIPT'),mark=report.http.length
    const model=scenario==='receipt-defense'
    let requestId,realAck,remoteRev,routeError
    const external='# External replacement after physical commit\n\nSYNTHETIC EXTERNAL\n'
    // Genuine successful save followed by a lost HTTP response. For the
    // defensive case only, model a contradictory 200 receipt with an
    // explicit conflict bit while preserving its exact operation identity.
    // Production Journal.operation currently returns 409 for that stored bit;
    // this is a client fault-injection case, not a claim of a server-side 200.
    await p.route(u=>u.pathname===op(id),async route=>{
     if(route.request().method()!=='PUT')return route.continue()
     let response
     try{
      const body=route.request().postDataJSON();requestId=body.requestId
      assert.equal(body.text,next);response=await route.fetch()
      assert.equal(response.status(),200);realAck=await response.json()
      await assertPhysical(n,next)
      report.injections.push({kind:'drop committed HTTP response',requestId,physical:digest(bytes(next))})
      if(model){
       await fs.writeFile(file(n),bytes(external));remoteRev=(await snapshot(p,id)).baseRev
       assert.notEqual(remoteRev,realAck.baseRev)
      }
      await route.abort('failed')
     }catch(e){routeError=e;await route.abort().catch(()=>{})}finally{await response?.dispose()}
    },{times:1})
    if(model)await p.route(u=>u.pathname.startsWith('/api/operations/'),async route=>{
     let response
     try{
      assert(requestId)
      assert.equal(new URL(route.request().url()).pathname,'/api/operations/'+requestId)
      response=await route.fetch();assert.equal(response.status(),200)
      const body=await response.json();assert.equal(body.baseRev,realAck.baseRev)
      report.injections.push({kind:'modeled defensive HTTP 200 conflict bit',requestId,remoteRev})
      await route.fulfill({response,json:{...body,baseRev:remoteRev,conflict:true}})
     }catch(e){routeError=e;await route.abort().catch(()=>{})}finally{await response?.dispose()}
    },{times:1})
    await area(p).focus();await p.keyboard.press('Control+s')
    await until(()=>{if(routeError)throw routeError;return requestId&&report.http.slice(mark).some(r=>r.path==='/api/operations/'+requestId&&r.status===200)},'exact request operation lookup missing')
    if(model){
     await until(async()=>await btn(p,'查看差异').isVisible()||await area(p).inputValue()===external,'missing conflict handling')
     report.injections.push({kind:'modeled receipt observed UI',localDigest:digest(next),editorDigest:digest(await area(p).inputValue()),externalDigest:digest(external),status:await state(p).innerText(),conflict:await btn(p,'查看差异').isVisible()})
     assert.equal(await area(p).inputValue(),next,'malformed success receipt discarded local editor content')
     assert.ok(await btn(p,'查看差异').isVisible(),'explicit conflict must require review')
     await assertPhysical(n,external)
     assert(!/已写入原文件/.test(await state(p).innerText()),'explicit conflict misreported as successful save')
    }else{
     await until(async()=>/已写入原文件/.test(await state(p).innerText()),'exact lost-reply receipt not accepted')
     assert.equal(await area(p).inputValue(),next);await assertPhysical(n,next)
    }
    assert.equal(writes(id,mark).length,1,'a dropped reply must not cause new physical write')
    const lookup=report.http.slice(mark).filter(r=>r.path.startsWith('/api/operations/'))
    assert(lookup.every(r=>r.path==='/api/operations/'+requestId),'operation identity changed while reconciling')
    group(model?'modeled 200 conflict receipt stays local and blocked':'genuine commit + lost reply resolves by same request ID',{requestId,actualServerReceipt:realAck.baseRev,model})
    return
   }
   if(scenario==='migration'){
    const a=await open(p,'migration-a'),ta=await append(p,'OLD DRAFT A'),b=await open(p,'migration-b'),tb=await append(p,'OLD DRAFT B')
    await until(async()=>[a,b].every(id=>drafts(id).some(r=>r.status===200)),'initial multi-tab draft ACK')
    const oldA=(await snapshot(p,a)).drafts.find(d=>d.text===ta),oldB=(await snapshot(p,b)).drafts.find(d=>d.text===tb);assert(oldA&&oldB)
    assert(await p.locator('.tab-bar .tab').count()>=2)
    await policy(p,'direct',{keep:'保留草稿',trigger:'manual'})
    assert.equal(await p.locator('.tab-bar:visible').count(),0)
    await assertPhysical('migration-a',originals['migration-a']);await assertPhysical('migration-b',originals['migration-b'])
    assert((await snapshot(p,a)).drafts.some(d=>d.branch===oldA.branch&&d.text===ta));assert((await snapshot(p,b)).drafts.some(d=>d.branch===oldB.branch&&d.text===tb))
    // Direct starts on actual disk, not a silently restored old draft.
    const pathNow=await label(p)
    assert(['qa/migration-a.md','qa/migration-b.md'].includes(pathNow))
    const n=pathNow.slice(3,-3),id=n==='migration-a'?a:b
    await until(()=>area(p).isEditable(),'direct migration retained editable document')
    assert.equal(await area(p).inputValue(),originals[n])
    const local=await append(p,'DIRECT NEW')
    await policy(p,'draft',{keep:'转为草稿'})
    const fresh=(await snapshot(p,id)).drafts
    assert(fresh.some(d=>d.text===local&&(d.kind??'draft')==='draft'&&d.branch!==oldA.branch&&d.branch!==oldB.branch))
    assert((await snapshot(p,a)).drafts.some(d=>d.branch===oldA.branch&&d.text===ta));assert((await snapshot(p,b)).drafts.some(d=>d.branch===oldB.branch&&d.text===tb))
    await assertPhysical(n,originals[n])
    group('both migrations use explicit review, preserve old drafts and isolate new branch',{old:[oldA.branch,oldB.branch],fresh:fresh.map(d=>({branch:d.branch,kind:d.kind??'draft',editSeq:d.editSeq}))})
    return
   }
   if(scenario==='lease'){
    // Both windows begin with draft policy. Shared localStorage must not migrate the existing peer.
    const other=await page('peer-draft')
    await policy(p,'direct',{trigger:'manual'})
    await readySettings(other);assert.ok(await radio(other,policyName('draft')).isChecked());await closeSettings(other)
    const id=await open(p,'lease'),next=await append(p,'DIRECT OWNER')
    const mark=report.http.length
    await open(other,'lease',false)
    await until(async()=>!await area(other).isEditable()&&await other.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true}).isVisible(),'peer did not become read-only waiter')
    assert.equal(calls(id,mark).filter(r=>r.body?.action==='takeover').length,0)
    await assertPhysical('lease',originals.lease)
    const transfer=report.http.length,held=gate(),got=gate()
    let routeError,realAck
    await p.route(u=>u.pathname===op(id),async route=>{
     if(route.request().method()!=='PUT')return route.continue()
     let response
     try{
      response=await route.fetch();assert.equal(response.status(),200)
      realAck=await response.json();assert(realAck.baseRev&&!realAck.conflict&&!realAck.pending)
      await assertPhysical('lease',next)
      got.release();await held.promise;await route.fulfill({response})
     }catch(e){routeError=e;got.release();await route.abort().catch(()=>{})}finally{await response?.dispose()}
    },{times:1})
    await selectTarget(p,'lease-next')
    await Promise.race([got.promise,sleep(15000).then(()=>{throw Error('held actual save did not reach physical commit')})])
    if(routeError)throw routeError
    assert.equal(await label(p),'qa/lease.md','mounted a new editor before old HTTP ACK')
    assert.equal(await area(p).inputValue(),next)
    const targetId=(await byName(p,'lease-next')).docId
    assert.equal(calls(targetId,transfer).filter(r=>r.body?.action==='acquire').length,0)
    held.release()
    await until(async()=>await label(p)==='qa/lease-next.md','target not opened after real acknowledgement')
    await until(()=>area(p).isEditable(),'new document not editable')
    if(routeError)throw routeError
    await assertPhysical('lease',next)
    const commit=writes(id,transfer).filter(r=>r.status===200);assert.equal(commit.length,1)
    const nextId=(await byName(p,'lease-next')).docId,nextAcquire=calls(nextId,transfer).find(r=>r.body?.action==='acquire')
    assert(nextAcquire&&nextAcquire.time>=commit[0].responseAt,'new lease acquired before old durable ACK')
    await other.bringToFront()
    await until(()=>area(other).isEditable(),'waiting peer did not regain own free lease',18000)
    assert.equal(await area(other).inputValue(),next)
    assert.equal(calls(id,mark).filter(r=>r.body?.action==='takeover').length,0)
    group('independent window policy and true lease handoff',{commit:commit[0].body.requestId,peerOrdinaryReacquire:true})
    return
   }
   await policy(p,scenario==='large-draft'?'draft':'direct',{trigger:scenario==='auto'||scenario.startsWith('large-')?'auto':'manual'})
   const n=scenario,id=await open(p,n),before=await sample(n),mark=report.http.length
   if(scenario==='smoke'){
    const next=await append(p,'QUICK DIRECT SMOKE')
    await sleep(1200);assert.deepEqual(await sample(n),before)
    assert.equal(writes(id,mark).length,0);assert.equal(drafts(id,mark).length,0)
    const saved=await exactSave(p,id,n,next)
    assert.equal(writes(id,mark).length,1);assert.equal(drafts(id,mark).length,0)
    assert.equal((await snapshot(p,id)).drafts.length,0)
    group('quick direct manual explicit disk save without normal draft or recovery',saved)
   }else if(scenario==='inflight'){
    const first=await append(p,'FIRST SAVED BATCH')
    const held=gate(),got=gate()
    let routeError,firstId
    await p.route(u=>u.pathname===op(id),async route=>{
     if(route.request().method()!=='PUT')return route.continue()
     let response
     try{
      const body=route.request().postDataJSON();firstId=body.requestId;assert.equal(body.text,first)
      response=await route.fetch();assert.equal(response.status(),200)
      await assertPhysical(n,first)
      got.release();await held.promise;await route.fulfill({response})
     }catch(e){routeError=e;got.release();await route.abort().catch(()=>{})}finally{await response?.dispose()}
    },{times:1})
    await area(p).focus();await p.keyboard.press('Control+s')
    await Promise.race([got.promise,sleep(12000).then(()=>{throw Error('first physical write not committed')})])
    if(routeError)throw routeError
    const second=await append(p,' LATEST WHILE ACK HELD')
    assert.notEqual(first,second)
    await p.keyboard.press('Control+s');await p.keyboard.press('Control+s');await sleep(350)
    assert.equal(writes(id,mark).length,1,'second write dispatched concurrently with held acknowledgement')
    await assertPhysical(n,first)
    held.release()
    await until(async()=>Buffer.compare(await fs.readFile(file(n)),bytes(second))===0&&/已写入原文件/.test(await state(p).innerText()),'latest queued save did not settle')
    await sleep(700);if(routeError)throw routeError
    const saves=writes(id,mark);assert.equal(saves.length,2);assert.equal(saves[0].body.requestId,firstId)
    assert.notEqual(saves[1].body.requestId,firstId);assert.equal(saves[1].body.text,second)
    assert(saves[1].time>=saves[0].responseAt,'latest submission preceded first receipt')
    assert.equal(drafts(id,mark).length,0)
    const versions=await history(p,id),texts=await Promise.all(versions.map(v=>historyText(p,id,v.version)))
    assert(texts.includes(originals[n])&&texts.includes(first),'both overwritten versions should be preserved')
    group('real first physical write while reply held; two rapid Ctrl+S calls commit only latest once',{firstId,secondId:saves[1].body.requestId,saves:2,versions:versions.length})
   }else if(scenario==='large-draft'||scenario==='large-direct'){
    const firstInput=Date.now()
    await area(p).click();await p.keyboard.press('Control+End')
    await area(p).evaluate(e=>{
     window.localmdQaFrames=[]
     e.addEventListener('input',()=>{const started=performance.now();requestAnimationFrame(()=>window.localmdQaFrames.push(performance.now()-started))})
    })
    await p.keyboard.type('1234567890ABCDEFGHIJ',{delay:35})
    const lastInput=Date.now(),next=await area(p).inputValue()
    assert.equal(next,originals[n]+'1234567890ABCDEFGHIJ')
    await until(async()=>Buffer.compare(await fs.readFile(file(n)),bytes(next))===0&&/已写入原文件/.test(await state(p).innerText()),'large file exact auto commit absent',25000)
    const final=Date.now();await sleep(800)
    const submits=writes(id,mark),privateWrites=drafts(id,mark)
    assert(submits.length>=1&&submits.at(-1).body.text===next)
    if(scenario==='large-direct')assert.equal(privateWrites.length,0,'normal direct long auto edit should not use ordinary drafts')
    else assert(privateWrites.length>0&&privateWrites.every(r=>kind(r)==='draft'),'ordinary draft policy should checkpoint during idle')
    const frames=(await area(p).evaluate(()=>window.localmdQaFrames)).sort((a,b)=>a-b)
    assert(frames.length>=20,'all trusted native input events must reach an animation frame')
    const p95=frames[Math.ceil(frames.length*.95)-1]
    const hist=await history(p,id);assert(hist.length);assert.equal(await historyText(p,id,hist[0].version),originals[n])
    group('large source input-to-next-frame measurement and durable idle write '+scenario,{physicalBytes:bytes(next).length,keystrokes:20,frameSamples:frames.length,inputToNextFrameP95Ms:p95,typeWallMs:lastInput-firstInput,lastToAckMs:final-lastInput,originalPuts:submits.length,privatePuts:privateWrites.length,versions:hist.length})
   }else if(scenario==='manual'){
    const next=await append(p,'LONG UNSAVED'),inputDone=Date.now()
    await sleep(1400);assert.equal(drafts(id,mark).length,0,'direct manual ordinary hot path wrote private data');assert.equal(writes(id,mark).length,0);assert.deepEqual(await sample(n),before)
    await until(()=>drafts(id,mark).some(r=>r.status===200&&kind(r)==='recovery'),'15s recovery ACK absent',22000)
    const rec=drafts(id,mark).filter(r=>r.status===200);assert.equal(rec.length,1);assert.equal(rec[0].body.text,next);assert.equal(kind(rec[0]),'recovery');const recoveryDelayMs=rec[0].time-inputDone;assert(recoveryDelayMs>=12000&&recoveryDelayMs<=22000,'not a dirty-driven ~15s recovery')
    assert((await snapshot(p,id)).drafts.some(d=>d.kind==='recovery'&&d.branch===rec[0].path.split('/').at(-1)&&d.text===next))
    assert.deepEqual(await sample(n),before);assert.equal(writes(id,mark).length,0)
    await sleep(16000);assert.equal(drafts(id,mark).length,1,'duplicate recovery for same edit sequence across a second interval')
    const saved=await exactSave(p,id,n,next);assert(!(await snapshot(p,id)).drafts.some(d=>d.kind==='recovery'))
    const after=await sample(n),count=writes(id,mark).length
    await p.keyboard.press('Control+s');await sleep(1200)
    assert.deepEqual(await sample(n),after);assert.equal(writes(id,mark).length,count)
    group('direct manual 0 hot path writes then one independent recovery; explicit write clears it',{saved,recoverySeq:rec[0].body.editSeq,recoveryDelayMs})
   }else if(scenario==='auto'){
    await area(p).click();await p.keyboard.press('Control+End')
    await p.keyboard.type('1234567890ABCDEFGHIJ',{delay:35});const next=await area(p).inputValue()
    await until(async()=>writes(id,mark).some(r=>r.status===200)&&Buffer.compare(await fs.readFile(file(n)),bytes(next))===0,'idle direct auto save absent')
    await sleep(1800)
    assert.equal(writes(id,mark).length,1);assert.equal(drafts(id,mark).length,0);assert.equal(writes(id,mark)[0].body.text,next)
    const after=await sample(n);await sleep(3500);assert.deepEqual(await sample(n),after);assert.equal(writes(id,mark).length,1)
    group('20 real keystrokes coalesce auto save; short idle no recovery or write',{request:writes(id,mark)[0].body.requestId,after})
   }else if(scenario==='external'){
    const clean=originals[n].replace(' A\n',' B\n')
    const stat=await fs.stat(file(n));await fs.writeFile(file(n),bytes(clean));await fs.utimes(file(n),stat.atime,stat.mtime);const unchangedTime=await sample(n);assert.equal(unchangedTime.mtimeNs,before.mtimeNs);assert.equal(unchangedTime.bytes,before.bytes)
    await until(async()=>await area(p).inputValue()===clean,'same-size external edit did not refresh')
    assert.equal(writes(id,mark).length,0)
    const local=await append(p,'LOCAL UNSAVED')
    const remote=clean.replace(' B\n',' C\n');await fs.writeFile(file(n),bytes(remote))
    await btn(p,'查看差异').waitFor({timeout:12000})
    // No overwrite. Conflict view must preserve both local text and real disk.
    assert.equal(await area(p).inputValue(),local);await assertPhysical(n,remote)
    await area(p).focus();await p.keyboard.press('Control+s');await sleep(500)
    assert.equal(writes(id,mark).length,0);await assertPhysical(n,remote)
    await until(()=>drafts(id,mark).some(r=>r.status===200&&kind(r)==='recovery'),'conflict recovery ACK absent')
    group('same-size external clean reload, dirty conflict preserves both without overwrite',{disk:digest(bytes(remote)),local:digest(local)})
   }else if(scenario==='identity'){
    const local=await append(p,'PRIVATE RECOVERY')
    await until(()=>drafts(id,mark).some(r=>r.status===200&&kind(r)==='recovery'),'recovery baseline absent',22000)
    const prior=(await snapshot(p,id)).drafts.find(d=>d.text===local&&d.kind==='recovery');assert(prior)
    await fs.rename(file(n),file('identity-moved'))
    await until(async()=>(await byName(p,'identity-moved'))?.docId===id,'native same-volume moved identity not adopted')
    const replacement='# Fresh same name\n\nNo private state inherited.\n';await fs.writeFile(file(n),bytes(replacement))
    await until(async()=>Boolean(await byName(p,n)),'replacement not cataloged')
    const moved=(await byName(p,'identity-moved')).docId,fresh=(await byName(p,n)).docId
    assert.equal(moved,id);assert.notEqual(fresh,id)
    const old=await snapshot(p,moved),newFile=await snapshot(p,fresh)
    assert(old.drafts.some(d=>d.branch===prior.branch&&d.text===local));assert.equal(newFile.drafts.length,0);assert.equal((await history(p,fresh)).length,0)
    await assertPhysical(n,replacement);await assertPhysical('identity-moved',originals[n])
    group('external rename then same-name replacement isolates recovery and physical bytes',{moved,fresh})
   }else if(scenario==='fault'){
    const next=await append(p,'STAY ON FAILED SAVE')
    const target='fault-next',uri=op(id)
    await p.route(u=>u.pathname===uri,r=>{
     if(r.request().method()!=='PUT')return r.continue()
     report.injections.push({kind:'content 507 before dispatch',path:uri,at:Date.now()})
     return r.fulfill({status:507,contentType:'application/json',json:{error:'fixture disk full',code:'NO_SPACE',message:'fixture safe refusal'}})
    },{times:1})
    const markFail=report.http.length
    await selectTarget(p,target)
    await until(()=>writes(id,markFail).some(r=>r.status===507),'navigation did not attempt and fail the exact old save')
    assert.equal(await label(p),'qa/fault.md');assert.equal(await area(p).inputValue(),next)
    assert.deepEqual(await sample(n),before)
    await until(()=>drafts(id,mark).some(r=>r.status===200&&kind(r)==='recovery'),'failed save recovery missing')
    const dest=(await byName(p,target)).docId;assert.equal(calls(dest,markFail).filter(r=>r.body?.action==='acquire').length,0)
    // No physical write was dispatched. Retrying an explicit save after injected failure
    // must work on the real backend with the same legitimate baseRev.
    await p.keyboard.press('Escape');await exactSave(p,id,n,next)
    group('injected disk-full receipt blocks new navigation and preserves recovery',{originalPreserved:true,noNewLease:true})
   }
  })
 }
 assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.external,[])
}catch(e){report.failure=String(e.stack||e);throw e}
finally{
 for(const release of gates.splice(0))release()
 const cleanup=[]
 try{if(context)await context.close()}catch(e){cleanup.push(String(e))}
 try{if(browser)await browser.close();assert(!browser?.isConnected());report.cleanup.browserClosed=true}catch(e){cleanup.push(String(e))}
 try{if(svc)await svc.close();report.cleanup.serviceClosed=true}catch(e){cleanup.push(String(e))}
 try{if(port){assert.equal(await bind(port),port);report.cleanup.portReleased=true}}catch(e){cleanup.push(String(e))}
 try{assert.equal(path.dirname(await fs.realpath(tmp)),root);assert(path.basename(tmp).startsWith('LocalMD-direct-save-qa-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});report.cleanup.fixtureRemoved=true}catch(e){cleanup.push(String(e))}
 report.cleanup.errors=cleanup
 if(process.env.QA_DIRECT_POLICY_EVIDENCE)await fs.writeFile(process.env.QA_DIRECT_POLICY_EVIDENCE,JSON.stringify(report,null,2))
 console.log(JSON.stringify({chrome:report.chrome,groups:report.groups,requests:report.http.length,failures:report.failure,cleanup:report.cleanup,injections:report.injections},null,2))
 assert.deepEqual(cleanup,[])
}
