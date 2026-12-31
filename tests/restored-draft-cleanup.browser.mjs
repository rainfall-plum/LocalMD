// Actual owner UI acceptance for restoring a record identical to the original.
// Four policy/kind combinations plus different-text ordinary save control;
// strict receipt/rows/raw BOM CRLF bytes, NTFS identity/mtime, history and reload.

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig,confirmClosed} from './frontend-release-evidence.mjs'
assert.equal(process.platform,'win32','real Windows Chrome/NTFS required')
const root=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(root,'localmd-restored-draft-cleanup-')),notes=path.join(tmp,'notes')
await fs.mkdir(notes)
const initial='# Original\n\nAlpha\n',changed='# Original\n\nConverged text\n'
const encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),hash=b=>createHash('sha256').update(b).digest('hex')
const race=process.argv.includes('--snapshot-race'),load=race||process.argv.includes('--snapshot-load')
const cases=[
 {id:'ordinary-equal',policy:'draft',kind:'draft',equal:true,other:true,button:true},
 {id:'ordinary-different-control',policy:'draft',kind:'draft',equal:false},
 {id:'direct-restore-ordinary-equal',policy:'direct',kind:'draft',equal:true},
 {id:'direct-restore-recovery-equal',policy:'direct',kind:'recovery',equal:true,button:true},
 {id:'draft-restore-recovery-equal',policy:'draft',kind:'recovery',equal:true},
 {id:'direct-restore-ordinary-different',policy:'direct',kind:'draft',equal:false},
 {id:'direct-restore-recovery-different',policy:'direct',kind:'recovery',equal:false,other:true},
 {id:'draft-restore-recovery-different',policy:'draft',kind:'recovery',equal:false}
].filter(c=>!load||c.id==='ordinary-equal').filter(c=>!process.argv.includes('--fresh-branch-only')||(!c.equal&&(c.policy==='direct'||c.kind==='recovery')))
const file=id=>path.join(notes,id+'.md')
for(const c of cases)await fs.writeFile(file(c.id),encode(initial))
if(load)for(let i=0;i<32;i++)await fs.writeFile(file('other-'+i),encode(initial))
const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r));assert(![17680,18680].includes(port))
let svc,browser
const report={cases:[],errors:[],external:[],port}
const wait=async(fn,msg,ms=10000)=>{const end=Date.now()+ms;do{if(await fn())return;await new Promise(r=>setTimeout(r,50))}while(Date.now()<end);throw Error(msg)}
const stamp=async id=>{const b=await fs.readFile(file(id)),st=await fs.stat(file(id),{bigint:true});return {hash:hash(b),bytes:b.length,mtimeNs:String(st.mtimeNs),ino:String(st.ino),birthtimeNs:String(st.birthtimeNs)}}
try{
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual'},ui:{mode:'sv'}})
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 const headers={host:new URL(svc.origin).host,origin:svc.origin}
 const inject=(p,method='GET',payload)=>svc.app.inject({method,url:'/api'+p,headers,payload})
 const auth=await inject('/session','POST',{ticket:svc.ticket().split('#')[1]});assert.equal(auth.statusCode,200)
 headers.cookie=String(auth.headers['set-cookie']).split(';')[0];headers['x-csrf-token']=auth.json().csrf
 const catalog=(await inject('/catalog')).json()
 for(const c of cases){
  c.docId=catalog.docs.find(d=>d.path===c.id+'.md').docId
  const snap=(await inject('/docs/'+c.docId)).json()
  const seed=async(branch,text)=>{const r=await inject('/docs/'+c.docId+'/drafts/'+branch,'PUT',{text,baseText:snap.text,baseRev:snap.baseRev,editSeq:3,kind:c.kind});assert.equal(r.statusCode,200);assert(r.json().saved)}
  // Use the real draft API with the earlier disk revision, then simulate a
  // separate editor making the disk converge. Multiple branches are distinct.
  if(load){
   for(let i=0;i<24;i++)await seed('load-'+i,'sibling-'+i+'x'.repeat(16*1024))
   for(const doc of catalog.docs.filter(d=>d.docId!==c.docId)){
    const own=(await inject('/docs/'+doc.docId)).json()
    const r=await inject('/docs/'+doc.docId+'/drafts/other','PUT',{text:'unrelated',baseText:own.text,baseRev:own.baseRev,editSeq:1,kind:'draft'});assert.equal(r.statusCode,200);assert(r.json().saved)
   }
  }
  if(c.other){await seed('other-branch',changed);await new Promise(r=>setTimeout(r,10))}
  await seed('chosen-branch',changed)
  if(c.equal)await fs.writeFile(file(c.id),encode(changed))
 }
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 for(const c of cases){
  const rec={id:c.id,policy:c.policy,kind:c.kind,equal:c.equal,requests:[]};report.cases.push(rec)
  const ctx=await browser.newContext({viewport:{width:1440,height:960}}),p=await ctx.newPage()
  try{
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
   await ctx.addInitScript(()=>{if(self===parent)localStorage.setItem('localmd.ui.startup','"blank"')})
   p.setDefaultTimeout(8500);p.on('pageerror',e=>report.errors.push(e.message))
   p.on('request',q=>{const u=new URL(q.url());if(u.pathname.startsWith('/api/docs/'+c.docId)&&(q.method()==='PUT'||q.method()==='DELETE')){const b=q.postDataJSON();rec.requests.push({path:u.pathname,method:q.method(),seq:b?.editSeq,branch:b?.branch,kind:b?.kind,text:b?.text,unchangedOnly:b?.unchangedOnly,baseRev:b?.baseRev,requestId:b?.requestId})}})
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
   const beforeSave=rec.requests.length
   const reads=[]
   if(load)p.on('response',r=>{if(r.request().method()==='GET'&&new URL(r.url()).pathname==='/api/docs/'+c.docId)
     reads.push({status:r.status(),bytes:Number(r.headers()['content-length']||0),etag:r.headers().etag,validator:r.request().headers()['if-none-match']})})
   let raceInjected=false
   if(race)await p.route(u=>u.pathname==='/api/docs/'+c.docId,async route=>{
    if(!raceInjected&&route.request().method()==='GET'&&reads[0]?.status===200){
     raceInjected=true
     assert.equal(route.request().headers()['if-none-match'],reads[0].etag)
     const r=await inject('/docs/'+c.docId+'/drafts/arrived-during-final-check','PUT',{text:'new sibling',baseText:rec.before.diskText,baseRev:rec.before.baseRev,editSeq:7,kind:'draft'})
     assert.equal(r.statusCode,200);assert(r.json().saved)
    }
    await route.continue()
   })
   const saveStart=performance.now()
   assert(!rec.afterRestore.disabled,'restore must enable explicit save')
   if(c.equal){
    assert.equal(rec.afterRestore.button,'待确认已恢复内容')
    assert.deepEqual(rec.afterRestore.rows,rec.before,'restore itself does not remove an equal row')
   }
   const ack=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content'))
   if(c.button)await state().click()
   else{await sv.focus();await p.keyboard.press('Control+s')}
   const r=await ack;assert.equal(r.status(),200);rec.receipt=await r.json()
   // In the load scenarios do not poll /docs from the test: such reads replace
   // the server's observation while its in-flight ETag check is comparing it.
   await wait(async()=>await state().isDisabled()&&(load?reads.length>0:!(await rows()).drafts.some(d=>d.branch==='chosen-branch')),'save ACK and source row removal')
   if(load){
    rec.saveMs=+(performance.now()-saveStart).toFixed(1)
    await wait(()=>reads.length>=2,'independent post-cleanup revalidation',8000)
    rec.snapshotReads=reads.map(i=>({...i}))
    // Every remaining sibling's full body belongs only in the first fresh response.
    // The independent recheck must still hit the server (304 or fresh 200).
    const [proof,check]=reads
    assert.equal(proof.status,200);assert(proof.bytes>390000)
    assert.equal(check.status,race?200:304)
    if(race){assert(raceInjected);assert.notEqual(proof.etag,check.etag);assert(check.bytes>proof.bytes)}
    else {assert.equal(check.etag,proof.etag);assert.equal(check.bytes,0)}
   }
   rec.afterSave={button:await state().innerText(),disabled:await state().isDisabled(),rows:await rows(),newRequests:rec.requests.slice(beforeSave),disk:await stamp(c.id),history:await history()}
   if(c.equal){
    const writes=rec.afterSave.newRequests.filter(w=>w.method==='PUT'&&w.path.endsWith('/content'))
    assert.equal(writes.length,1);assert.equal(writes[0].unchangedOnly,true);assert.equal(writes[0].branch,'chosen-branch');assert.equal(writes[0].seq,3);assert.equal(writes[0].baseRev,rec.before.baseRev)
    assert.equal(rec.receipt.unchanged,true);assert.equal(rec.receipt.baseRev,rec.before.baseRev)
    assert.equal(rec.requests.filter(w=>w.path.includes('/drafts/')).length,0,'equal source must never use ordinary draft PUT or bare DELETE')
    assert.deepEqual(rec.afterSave.disk,rec.diskBefore,'equal save must not rewrite bytes, identity or mtime')
    assert.deepEqual(rec.afterSave.history,rec.historyBefore,'equal save must not create disk history')
    if(race)assert.equal(rec.afterSave.rows.drafts.find(d=>d.branch==='arrived-during-final-check')?.text,'new sibling')
    assert.deepEqual(rec.afterSave.rows.drafts.filter(d=>d.branch!=='arrived-during-final-check'),rec.before.drafts.filter(d=>d.branch!=='chosen-branch'),'preserve unrelated same-text branch')
    const count=rec.requests.length
    await sv.focus();await p.keyboard.press('Control+s')
    await p.getByText('原文件已是最新版本',{exact:true}).waitFor()
    if(load){
     const db=new DatabaseSync(path.join(tmp,'state','state.sqlite'),{readOnly:true})
     try{
      const version=()=>db.prepare('PRAGMA data_version').get().data_version,before=version()
      for(let n=0;n<15;n++)await p.keyboard.press('Control+s')
      rec.repeatSaves=15;rec.sqliteChangedOnCleanSave=before!==version()
      assert.equal(rec.sqliteChangedOnCleanSave,false)
     }finally{db.close()}
    }
    assert.equal(rec.requests.length,count,'plain clean save makes no write')
   }else{
    assert.deepEqual(rec.afterSave.rows.drafts,rec.before.drafts.filter(d=>d.branch!=='chosen-branch'),'first explicit save consumes only the chosen source')
    assert.equal(Buffer.compare(await fs.readFile(file(c.id)),encode(changed)),0)
    assert(!rec.receipt.unchanged)
    const writes=rec.afterSave.newRequests.filter(w=>w.path.endsWith('/content'))
    if(c.policy==='direct'||c.kind==='recovery'){
      assert.equal(writes.length,2);assert.notEqual(writes[0].branch,'chosen-branch');assert.equal(writes[1].branch,'chosen-branch');assert.equal(writes[1].seq,3);assert.equal(writes[1].unchangedOnly,true);assert.equal(writes[1].baseRev,rec.receipt.baseRev);
    }else assert.equal(writes.length,1)
    assert.equal(rec.afterSave.history.length,rec.historyBefore.length+1,'only the original write creates history')
   }
   await p.reload();await ready();await p.waitForFunction(id=>document.title===id,c.id)
   rec.afterReload=await rows()
   assert.deepEqual(rec.afterReload.drafts,rec.afterSave.rows.drafts,'cleared source must not reappear on reload')
   assert.equal(rec.afterReload.diskText,changed)
   if(c.equal){assert.deepEqual(await stamp(c.id),rec.diskBefore);assert.deepEqual(await history(),rec.historyBefore)}
   assert.equal(await banner.isVisible(),!!c.other,'only an unrelated draft may keep the notice visible')
   rec.ok=true
  }catch(e){rec.error=e.stack;try{rec.last=await p.locator('body').innerText()}catch{}}
  finally{await ctx.close()}
  console.log(JSON.stringify(load?{ok:rec.ok,error:rec.error,saveMs:rec.saveMs,reads:rec.snapshotReads,repeatSaves:rec.repeatSaves,sqliteChangedOnCleanSave:rec.sqliteChangedOnCleanSave}:rec))
 }
}finally{report.cleanup=await confirmClosed(undefined,browser,svc,port);report.fixture=tmp;await fs.writeFile(path.join(tmp,'report.json'),JSON.stringify(report,null,2));console.log('Fixture',tmp,'Cleanup',report.cleanup)}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert(report.cases.every(x=>x.ok))
