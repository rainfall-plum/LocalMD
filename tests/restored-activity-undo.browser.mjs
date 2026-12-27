// Native Ctrl+Z after a separately checkpointed activity branch, immediately
// followed by explicit cleanup of the restored origin. Real DB races inject a
// different row on the active branch while its DELETE is held. No user data.

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig,confirmClosed} from './frontend-release-evidence.mjs'
assert.equal(process.platform,'win32','real Windows Chrome/NTFS required')
const root=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(root,'localmd-restored-activity-undo-')),notes=path.join(tmp,'notes')
await fs.mkdir(notes)
const initial='# Original\n\nAlpha\n',changed='# Original\n\nConverged text\n'
const encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),hash=b=>createHash('sha256').update(b).digest('hex')
const cases=[
 {id:'activity-undo',policy:'draft',kind:'draft',equal:true,other:true},
 {id:'activity-refused-delete',policy:'draft',kind:'draft',equal:true,other:true,refuse:true},
 {id:'activity-race-undo-seq',policy:'draft',kind:'draft',equal:true,other:true,raceSeq:2},
 {id:'activity-race-higher-seq',policy:'draft',kind:'draft',equal:true,other:true,raceSeq:4},
 {id:'activity-recovery-undo',policy:'direct',kind:'recovery',equal:true,other:true},
 {id:'activity-recovery-ack-lost-undo',policy:'direct',kind:'recovery',equal:true,other:true,dropAck:true},
 {id:'activity-two-dropped-acks',policy:'draft',kind:'draft',equal:true,other:true,doubleDrop:true},
 {id:'activity-missing-at-readback',policy:'direct',kind:'recovery',equal:true,other:true,missing:true}
]
const selected=process.argv.slice(2)
assert(selected.every(id=>cases.some(c=>c.id===id)),'unknown test case')
const run=cases.filter(c=>!selected.length||selected.includes(c.id))
assert(run.length)
const file=id=>path.join(notes,id+'.md')
for(const c of run)await fs.writeFile(file(c.id),encode(initial))
const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r));assert(![17680,18680].includes(port))
let svc,browser
const report={cases:[],errors:[],external:[],port}
const wait=async(fn,msg,ms=10000)=>{const end=Date.now()+ms;do{if(await fn())return;await new Promise(r=>setTimeout(r,50))}while(Date.now()<end);throw Error(msg)}
const stamp=async id=>{const b=await fs.readFile(file(id)),st=await fs.stat(file(id),{bigint:true});return {hash:hash(b),bytes:b.length,mtimeNs:String(st.mtimeNs),ino:String(st.ino),birthtimeNs:String(st.birthtimeNs)}}
try{
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual'},ui:{mode:'sv'}})
 cfg.save.draftDelayMs=2000;cfg.save.draftMaxWaitMs=6000
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 const headers={host:new URL(svc.origin).host,origin:svc.origin}
 const inject=(p,method='GET',payload)=>svc.app.inject({method,url:'/api'+p,headers,payload})
 const auth=await inject('/session','POST',{ticket:svc.ticket().split('#')[1]});assert.equal(auth.statusCode,200)
 headers.cookie=String(auth.headers['set-cookie']).split(';')[0];headers['x-csrf-token']=auth.json().csrf
 const catalog=(await inject('/catalog')).json()
 for(const c of run){
  c.docId=catalog.docs.find(d=>d.path===c.id+'.md').docId
  const snap=(await inject('/docs/'+c.docId)).json()
  const seed=async(branch,text)=>{const r=await inject('/docs/'+c.docId+'/drafts/'+branch,'PUT',{text,baseText:snap.text,baseRev:snap.baseRev,editSeq:3,kind:c.kind});assert.equal(r.statusCode,200);assert(r.json().saved)}
  // Use the real draft API with the earlier disk revision, then simulate a
  // separate editor making the disk converge. Multiple branches are distinct.
  if(c.other){await seed('other-branch',changed);await new Promise(r=>setTimeout(r,10))}
  await seed('chosen-branch',changed)
  if(c.equal)await fs.writeFile(file(c.id),encode(changed))
 }
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 for(const c of run){
  const rec={id:c.id,policy:c.policy,kind:c.kind,equal:c.equal,requests:[]};report.cases.push(rec)
  const ctx=await browser.newContext({viewport:{width:1440,height:960}}),p=await ctx.newPage()
  try{
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
   await ctx.addInitScript(()=>{if(self===parent)localStorage.setItem('localmd.ui.startup','"blank"')})
   p.setDefaultTimeout(8500);p.on('pageerror',e=>report.errors.push(e.message))
   p.on('request',q=>{const u=new URL(q.url());if(u.pathname.startsWith('/api/docs/'+c.docId)&&(q.method()==='PUT'||q.method()==='DELETE')){const b=q.postDataJSON();rec.requests.push({at:Date.now(),path:u.pathname,method:q.method(),seq:b?.editSeq,branch:b?.branch,kind:b?.kind,text:b?.text,unchangedOnly:b?.unchangedOnly,baseRev:b?.baseRev,requestId:b?.requestId})}})
   const btn=n=>p.getByRole('button',{name:n,exact:true}),sv=p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const snap=async()=>{const r=await p.request.get(svc.origin+'/api/docs/'+c.docId);try{assert.equal(r.status(),200);return await r.json()}finally{await r.dispose()}}
   const history=async()=>{const r=await p.request.get(svc.origin+'/api/docs/'+c.docId+'/history');try{assert.equal(r.status(),200);return await r.json()}finally{await r.dispose()}}
   const state=()=>p.locator('button.save-state')
   const rows=async()=>{const s=await snap();return {diskText:s.text,baseRev:s.baseRev,drafts:s.drafts.map(d=>({branch:d.branch,editSeq:d.editSeq,kind:d.kind??'draft',text:d.text,baseText:d.baseText,baseRev:d.baseRev}))}}
   await p.goto(svc.ticket());await p.getByRole('combobox',{name:'搜索文件'}).waitFor()
   await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件'}).fill(c.id+'.md');await p.getByRole('option',{name:c.id+'.md qa/'+c.id+'.md',exact:true}).click()
   await p.waitForFunction(id=>document.title===id,c.id);await ready();await sv.waitFor()
   if(c.policy==='direct'){
    await btn('设置').click();const dlg=p.getByRole('dialog',{name:'设置',exact:true})
    await dlg.getByRole('tab',{name:'编辑与保存',exact:true}).click()
    const direct=dlg.getByRole('radio',{name:'直写模式',exact:true})
    await direct.click();const review=p.getByRole('dialog',{name:'切换保存模式',exact:true})
    await wait(async()=>!await review.isVisible()&&await dlg.isVisible()&&await direct.isChecked(),'mode activation retains settings')
    await dlg.getByRole('button',{name:'关闭对话框',exact:true}).click()
    await ready();await sv.waitFor()
   }
   await wait(()=>sv.isEditable(),'ready to restore')
   rec.before=await rows();assert.equal(rec.before.diskText,c.equal?changed:initial)
   assert(rec.before.drafts.some(d=>d.branch==='chosen-branch'&&d.text===changed))
   rec.diskBefore=await stamp(c.id);rec.historyBefore=await history()
   const banner=btn(c.kind==='recovery'?'查看恢复副本':'查看草稿');await banner.click()
   const restore=btn('恢复到编辑区');await restore.waitFor();assert(await restore.isEnabled());await restore.click()
   await p.locator('dialog[open]').waitFor({state:'hidden'})
   await wait(async()=>await sv.inputValue()===changed,'restored editor content')
   rec.afterRestore={button:await state().innerText(),disabled:await state().isDisabled(),rows:await rows()}
   assert(!rec.afterRestore.disabled);assert.deepEqual(rec.afterRestore.rows,rec.before)
   // Additional transport boundaries: track the actual browser GET (not the
   // fixture's independent snapshot observations) when undo needs evidence.
   const droppedVersions=new Map(),snapshotReads=[]
   let readbackMark=0
   let routeError
   if(c.doubleDrop||c.missing){
    p.on('response',async r=>{
     if(r.request().method()!=='GET'||new URL(r.url()).pathname!=='/api/docs/'+c.docId)return
     const read={status:r.status(),at:Date.now()}
     snapshotReads.push(read)
     if(read.status===200)try{read.rows=(await r.json()).drafts.map(d=>({branch:d.branch,editSeq:d.editSeq,text:d.text}))}catch{}
    })
    await p.route(u=>u.pathname.startsWith('/api/docs/'+c.docId+'/drafts/'),async route=>{
     if(route.request().method()!=='PUT')return route.continue()
     const b=route.request().postDataJSON()
     let actual
     try{
      if(!droppedVersions.has(b.editSeq)){
       if(!c.missing){
        actual=await route.fetch()
        assert.equal(actual.status(),200);const result=await actual.json()
        assert(result.saved&&result.editSeq===b.editSeq)
       }
       droppedVersions.set(b.editSeq,{seq:b.editSeq,text:b.text,kind:b.kind??'draft',committed:!c.missing,path:route.request().url().split('/').at(-1)})
      }
      await route.abort('failed')
     }catch(e){routeError=e;await route.abort().catch(()=>{})}finally{await actual?.dispose()}
    })
   }
   // Lost acknowledgement is a genuine server commit, fetched through the
   // browser route and dropped before delivering the real response.
   let dropped=false
   if(c.dropAck)await p.route(u=>u.pathname.startsWith('/api/docs/'+c.docId+'/drafts/'),async route=>{
    if(!dropped&&route.request().method()==='PUT'&&route.request().postDataJSON().kind==='recovery'){
     const actual=await route.fetch();assert.equal(actual.status(),200);assert.equal((await actual.json()).saved,true)
     dropped=true;rec.ackInjection='server committed recovery PUT, reply lost';return route.abort('failed')
    }
    return route.continue()
   })
   await sv.click();await p.keyboard.press('Control+End');await p.keyboard.type('X')
   let edited=await sv.inputValue();assert.notEqual(edited,changed)
   if(c.missing){
    await wait(()=>{if(routeError)throw routeError;return droppedVersions.size>0},'recovery request blocked before dispatch',24000)
    await p.getByText(/恢复副本未保存/).first().waitFor()
    rec.ackInjection=[...droppedVersions.values()]
    assert.deepEqual(await rows(),rec.before,'the private recovery request truly never committed')
    const reads=snapshotReads.length
    await p.keyboard.press('Control+z')
    await wait(async()=>await sv.inputValue()===changed,'native undo after unsubmitted checkpoint')
    await p.keyboard.press('Control+s')
    await wait(async()=>await state().innerText()==='等待处理'&&snapshotReads.length>reads,'missing real readback must not report synchronized')
    const retryReads=snapshotReads.length
    await p.keyboard.press('Control+s')
    await wait(async()=>await state().innerText()==='等待处理'&&snapshotReads.length>retryReads,'repeat explicit attempt must independently read and not claim saved')
    await wait(()=>snapshotReads.slice(reads).some(r=>r.status===200&&r.rows?.every(d=>d.branch==='chosen-branch'||d.branch==='other-branch')),'real authenticated browser GET did not show the missing branch')
    rec.final=await rows();rec.snapshotReads=snapshotReads;rec.buttonAfter=await state().innerText()
    assert.deepEqual(rec.final,rec.before,'unknown missing checkpoint leaves selected and sibling records')
    assert.equal(rec.requests.filter(w=>w.path.endsWith('/content')||w.method==='DELETE').length,0,'missing recovery readback cannot delete or submit strict source')
    assert.deepEqual(await stamp(c.id),rec.diskBefore);assert.deepEqual(await history(),rec.historyBefore)
    assert(!await state().isDisabled(),'operator must still be able to retry')
    if(routeError)throw routeError
    rec.ok=true;continue
   }
   await wait(async()=> (await rows()).drafts.some(r=>r.branch!=='chosen-branch'&&r.branch!=='other-branch'&&r.text===edited),'new active checkpoint persisted',25000)
   if(c.doubleDrop){
    await wait(()=>{if(routeError)throw routeError;return droppedVersions.size===1},'first actual drop acknowledged by fixture')
    await wait(async()=>await state().innerText()==='等待处理','first dropped receipt visible')
    await sv.focus();await p.keyboard.press('Control+End');await p.keyboard.type('Y')
    const firstEdited=edited;edited=await sv.inputValue();assert.equal(edited,firstEdited+'Y')
    await wait(async()=>{if(routeError)throw routeError;return droppedVersions.size>=2&&(await rows()).drafts.some(r=>r.branch!=='chosen-branch'&&r.branch!=='other-branch'&&r.text===edited)},'second distinct committed draft acknowledgement lost',12000)
    await wait(async()=>await state().innerText()==='等待处理','second dropped receipt visible')
    const failures=[...droppedVersions.values()]
    assert.equal(failures.length,2);assert(failures.every(v=>v.committed&&v.kind==='draft'))
    assert.equal(failures[0].path,failures[1].path);assert(failures[1].seq>failures[0].seq)
    rec.ackInjection=failures
   }
   rec.dirtyRecord=(await rows()).drafts.find(r=>r.branch!=='chosen-branch'&&r.branch!=='other-branch')
   assert.equal(rec.dirtyRecord.editSeq,c.doubleDrop?2:1)
   assert.equal(rec.dirtyRecord.kind,c.policy==='direct'?'recovery':'draft')
   if(c.dropAck){
    await wait(()=>dropped,'actual recovery commit acknowledgement dropped')
    await p.getByText(/恢复副本未保存/).first().waitFor()
   }
   // Only isolated real HTTP failure/race injection, not a product API bypass.
   let blocked=!!c.refuse,raced=false
   const activePath='/api/docs/'+c.docId+'/drafts/'+rec.dirtyRecord.branch
   if(c.refuse||c.raceSeq)await p.route(u=>u.pathname===activePath,async route=>{
    if(route.request().method()!=='DELETE')return route.continue()
    if(blocked)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({code:'TEST_BUSY',message:'fixture temporary failure'})})
    if(c.raceSeq&&!raced){
     raced=true
     const result=await inject('/docs/'+c.docId+'/drafts/'+rec.dirtyRecord.branch,'PUT',{
      text:'NEW EDIT FROM OTHER SESSION',baseText:changed,baseRev:rec.before.baseRev,editSeq:c.raceSeq,kind:'draft'
     })
     assert.equal(result.statusCode,200);assert.equal(result.json().saved,true)
     rec.race={seq:c.raceSeq,status:result.statusCode,oldDeleteSeq:route.request().postDataJSON().editSeq}
    }
    return route.continue()
   })
   if(c.doubleDrop){
    readbackMark=snapshotReads.length
    const old=await sv.inputValue();await p.keyboard.press('Control+z')
    await wait(async()=>await sv.inputValue()!==old,'first actual undo')
    if(await sv.inputValue()!==changed)await p.keyboard.press('Control+z')
   }else await p.keyboard.press('Control+z')
   await wait(async()=>await sv.inputValue()===changed,'native undo original')
   rec.stateAfterUndo=await state().innerText()
   if(c.refuse||c.raceSeq){
    await p.keyboard.press('Control+s')
    await wait(async()=>await state().innerText()==='等待处理','failed active cleanup surfaced')
    rec.refusalRows=await rows()
    assert(rec.refusalRows.drafts.some(d=>d.branch==='chosen-branch'),'source survives failure')
    assert(rec.refusalRows.drafts.some(d=>d.branch==='other-branch'),'other branch survives failure')
    assert.equal(rec.requests.filter(w=>w.path.endsWith('/content')).length,0,'failed activity must block strict origin submission')
    if(c.raceSeq){
     // A scheduled retry must keep the acknowledged old limit, not the new
     // undo seq. In particular the competing seq=2 is exactly that undo seq.
     await p.waitForTimeout(2800)
     rec.final=await rows();rec.raceRow=rec.final.drafts.find(d=>d.branch===rec.dirtyRecord.branch)
     assert.equal(rec.raceRow.editSeq,c.raceSeq);assert.equal(rec.raceRow.text,'NEW EDIT FROM OTHER SESSION')
     const deletes=rec.requests.filter(w=>w.path===activePath&&w.method==='DELETE')
     assert(deletes.length>=2,'automatic scheduling sampled')
     assert(deletes.every(w=>w.seq===1),'all retry limits must be the known seq1, including after 409')
     assert(rec.final.drafts.some(d=>d.branch==='chosen-branch'))
     assert.equal(rec.requests.filter(w=>w.path.endsWith('/content')).length,0)
     assert.deepEqual(await stamp(c.id),rec.diskBefore);assert.deepEqual(await history(),rec.historyBefore)
     rec.ok=true;continue
    }
    assert(rec.refusalRows.drafts.some(d=>d.branch===rec.dirtyRecord.branch&&d.text===edited))
    blocked=false
   }
   const ack=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content'))
   const started=performance.now()
   await sv.focus();await p.keyboard.press('Control+s');const r=await ack;assert.equal(r.status(),200);rec.receipt=await r.json();rec.saveElapsedMs=performance.now()-started
   assert.equal(rec.receipt.unchanged,true)
   await wait(async()=>await state().isDisabled()&&!(await rows()).drafts.some(d=>d.branch==='chosen-branch'||d.branch===rec.dirtyRecord.branch),'source and active checkpoint removed')
   rec.final=await rows();rec.diskAfter=await stamp(c.id);rec.historyAfter=await history()
   rec.buttonAfter=await state().innerText()
   assert.deepEqual(rec.final.drafts,rec.before.drafts.filter(d=>d.branch==='other-branch'))
   assert.deepEqual(rec.diskAfter,rec.diskBefore);assert.deepEqual(rec.historyAfter,rec.historyBefore)
   const strict=rec.requests.filter(w=>w.path.endsWith('/content'));assert.equal(strict.length,1)
   assert.equal(strict[0].branch,'chosen-branch');assert.equal(strict[0].seq,3);assert.equal(strict[0].unchangedOnly,true)
   const deletes=rec.requests.filter(w=>w.path===activePath&&w.method==='DELETE')
   assert(deletes.length>=1);assert(deletes.every(w=>w.seq===rec.dirtyRecord.editSeq),'only confirmed checkpoint seq is deletable')
   if(c.doubleDrop){
    rec.snapshotReads=snapshotReads
    if(routeError)throw routeError
    await wait(()=>snapshotReads.slice(readbackMark).some(r=>r.status===200&&r.at<=deletes[0].at&&r.rows?.some(d=>d.branch===rec.dirtyRecord.branch&&d.editSeq===rec.dirtyRecord.editSeq&&d.text===rec.dirtyRecord.text)),'actual browser GET must observe the latest committed body before deleting it')
   }
   await p.reload();await ready();await p.waitForFunction(id=>document.title===id,c.id)
   rec.afterReload=await rows();assert.deepEqual(rec.afterReload.drafts,rec.final.drafts)
   rec.ok=true
  }catch(e){rec.error=e.stack;try{rec.last=await p.locator('body').innerText()}catch{}}
  finally{await ctx.close()}
  console.log(JSON.stringify(rec))
 }
}finally{report.cleanup=await confirmClosed(undefined,browser,svc,port);report.fixture=tmp;await fs.writeFile(path.join(tmp,'report.json'),JSON.stringify(report,null,2));console.log('Fixture',tmp,'Cleanup',report.cleanup)}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert(report.cases.every(x=>x.ok))
