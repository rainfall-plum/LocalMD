// Real Chrome UI: explicitly restoring an identical copy still requires exact
// confirmation of that copy. Never clear unrelated, equally-valued branches.
// All fixtures are synthetic and isolated; no production browser or server.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {randomUUID,createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig} from './frontend-release-evidence.mjs'

const base=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(base,'lmd-equal-restore-ui-')),notes=path.join(tmp,'notes')
const plans=[
 {name:'draft-ordinary',mode:'draft',kind:'draft'},
 {name:'draft-recovery',mode:'draft',kind:'recovery',hold:true},
 {name:'direct-ordinary',mode:'direct',kind:'draft',deny:true},
 {name:'direct-recovery',mode:'direct',kind:'recovery'}
]
const files=['clean',...plans.map(p=>p.name)],text=name=>'# '+name+'\n\nIdentical source content. 中文。\n',bytes=name=>Buffer.from('\ufeff'+text(name).replaceAll('\n','\r\n'))
const report={groups:[],errors:[],external:[],requests:[],cleanup:{}}
let svc,browser,port
const sha=b=>createHash('sha256').update(b).digest('hex'),file=n=>path.join(notes,n+'.md')
const sample=async n=>{const b=await fs.readFile(file(n)),s=await fs.stat(file(n),{bigint:true});return {sha:sha(b),mtimeNs:String(s.mtimeNs),ino:String(s.ino),birthtimeNs:String(s.birthtimeNs)}}
async function bind(port=0){return new Promise((ok,reject)=>{const s=net.createServer().once('error',reject);s.listen(port,'127.0.0.1',()=>{const n=s.address().port;s.close(e=>e?reject(e):ok(n))})})}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function wait(fn,label,ms=12000){const deadline=Date.now()+ms;do{if(await fn())return;await sleep(50)}while(Date.now()<deadline);assert.fail(label)}
const button=(p,n)=>p.getByRole('button',{name:n,exact:true}),dialog=(p,n)=>p.getByRole('dialog',{name:n,exact:true})
const area=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible'),state=p=>p.locator('button.save-state')
const contentUrl=id=>'/api/docs/'+id+'/content'
const rowId=r=>r.branch
const ordered=rows=>rows.slice().sort((a,b)=>rowId(a).localeCompare(rowId(b)))
const checkRows=(actual,expected,msg)=>assert.deepEqual(ordered(actual),ordered(expected),msg)
async function get(p,u){const r=await p.request.get(svc.origin+u);try{assert.equal(r.status(),200);return await r.json()}finally{await r.dispose()}}
const snapshot=(p,id)=>get(p,'/api/docs/'+id),history=(p,id)=>get(p,'/api/docs/'+id+'/history')
async function open(p,id,name){
  if((await p.locator('.breadcrumb').getAttribute('title').catch(()=>null))!=='qa/'+name+'.md'){
    await p.keyboard.press('Control+k')
    const search=p.getByRole('combobox',{name:'搜索文件'});await search.fill(name+'.md')
    await p.getByRole('option').filter({hasText:name+'.md'}).first().click()
  }
  await wait(async()=>await p.locator('.breadcrumb').getAttribute('title').catch(()=>null)==='qa/'+name+'.md','target not active '+name)
  await area(p).waitFor();await wait(()=>area(p).isEditable(),'missing writable editor '+name)
  assert.equal(await area(p).inputValue(),text(name),'original content rendered incorrectly')
  await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  assert.equal((await snapshot(p,id)).text,text(name))
}
async function direct(p){
  await button(p,'设置').click();const settings=dialog(p,'设置')
  await settings.getByRole('tab',{name:'编辑与保存',exact:true}).click()
  await settings.getByRole('radio',{name:'直写模式',exact:true}).click()
  await wait(async()=>await settings.isVisible()&&await settings.getByRole('radio',{name:'直写模式',exact:true}).isChecked().catch(()=>false),'clean direct switch not acknowledged')
  await settings.getByRole('button',{name:'关闭对话框',exact:true}).click();await settings.waitFor({state:'hidden'})
}
try{
 await fs.mkdir(notes);for(const n of files)await fs.writeFile(file(n),bytes(n))
 await fs.utimes(file('clean'),new Date(),new Date(Date.now()+5000))
 const initial=new Map(await Promise.all(files.map(async n=>[n,await sample(n)])))
 port=await bind();assert(![17680,18680].includes(port))
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual',idleMs:1100,draftDelayMs:180,draftMaxWaitMs:500},ui:{mode:'sv'}})
 cfg.scan.settleMs=150;cfg.scan.openCheckSeconds=1;cfg.lease={heartbeatSeconds:2,ttlSeconds:12}
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port});report.port=port
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 for(const plan of plans){
  const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',serviceWorkers:'block'}),p=await ctx.newPage()
  let releaseHold,routeError
  const held=new Promise(ok=>releaseHold=ok)
  try{
   p.setDefaultTimeout(10000);p.on('pageerror',e=>report.errors.push({name:plan.name,error:e.message}))
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(new URL(r.request().url()).origin);return r.abort()})
   const pairs=new Map(),requests=[]
   p.on('request',q=>{const u=new URL(q.url());if(u.origin!==svc.origin||!u.pathname.startsWith('/api/'))return
    if(!['PUT','DELETE','POST'].includes(q.method())||!u.pathname.includes('/docs/'))return
    let b;try{b=q.postDataJSON()}catch{}
    const r={plan:plan.name,method:q.method(),url:u.pathname,status:null,body:b&&Object.fromEntries(Object.entries(b).filter(([k])=>['branch','editSeq','text','baseRev','requestId','unchangedOnly','exact','kind'].includes(k)))}
    requests.push(r);report.requests.push(r);pairs.set(q,r)
   })
   p.on('response',r=>{const row=pairs.get(r.request());if(row)row.status=r.status()})
   await p.goto(svc.ticket());await p.getByRole('combobox',{name:'搜索文件'}).waitFor()
   const docs=(await get(p,'/api/catalog')).docs,cleanId=docs.find(d=>d.path==='clean.md').docId,id=docs.find(d=>d.path===plan.name+'.md').docId
   await open(p,cleanId,'clean');if(plan.mode==='direct')await direct(p)
   const cleanStart=requests.length;assert.equal(await state(p).isEnabled(),false,'genuinely clean document must not enable save')
   await area(p).focus();await p.keyboard.press('Control+s');await sleep(220)
   assert.equal(requests.slice(cleanStart).filter(r=>r.url===contentUrl(cleanId)&&r.method==='PUT').length,0,'clean save must not submit')
   const session=await (await p.request.post(svc.origin+'/api/session',{headers:{origin:svc.origin},data:{ticket:''}})).json()
   const original=await snapshot(p,id),beforeHistory=await history(p,id),source=randomUUID()
   // Two ordinary and one recovery copy have the SAME body. In each case
   // select one exact row using its actual API-reported ordering, not text.
   const seeds=[{branch:randomUUID(),kind:'draft',editSeq:4},{branch:source,kind:plan.kind,editSeq:7},
                {branch:randomUUID(),kind:plan.kind==='draft'?'recovery':'draft',editSeq:11}]
   for(const seed of seeds){
    const r=await p.request.put(svc.origin+'/api/docs/'+id+'/drafts/'+seed.branch,{headers:{origin:svc.origin,'x-csrf-token':session.csrf},data:{text:original.text,baseText:original.text,baseRev:original.baseRev,editSeq:seed.editSeq,kind:seed.kind}})
    assert.equal(r.status(),200);await r.dispose();await sleep(12)
   }
   const seeded=await snapshot(p,id);assert.equal(seeded.drafts.length,3)
   const chosen=seeded.drafts.find(d=>d.branch===source),other=seeded.drafts.filter(d=>d.branch!==source)
   assert.equal(chosen.kind,plan.kind);assert.equal(chosen.text,seeded.text);assert.equal(chosen.editSeq,7)
   await open(p,id,plan.name);assert.equal(await state(p).isEnabled(),false,'mere existence of unrelated copies must not enable save')
   const restoreStart=requests.length
   await button(p,'查看草稿与恢复副本').click();const copies=dialog(p,'恢复草稿与副本');await copies.waitFor()
   const list=copies.getByRole('group',{name:'草稿与恢复副本列表'}).getByRole('button')
   assert.equal(await list.count(),3)
   const idx=seeded.drafts.findIndex(d=>d.branch===source);await list.nth(idx).click()
   assert.equal(await list.nth(idx).getAttribute('aria-pressed'),'true')
   assert((await list.nth(idx).innerText()).includes(plan.kind==='recovery'?'恢复副本':'草稿'))
   await copies.getByRole('button',{name:'恢复到编辑区',exact:true}).click();await copies.waitFor({state:'hidden'})
   await area(p).waitFor();assert.equal(await area(p).inputValue(),original.text)
   await wait(()=>state(p).isEnabled(),'restored equal-content copy does not permit explicit save')
   const pendingStatus=await state(p).innerText();assert(/待.*恢复|恢复.*待/.test(pendingStatus),'pending selected restoration needs distinct status: '+pendingStatus)
   checkRows((await snapshot(p,id)).drafts,seeded.drafts,'restore must not perform implicit destructive cleanup')
   assert.equal(requests.slice(restoreStart).filter(r=>r.url===contentUrl(id)).length,0,'restore must not perform implicit save')
   assert.deepEqual(await sample(plan.name),initial.get(plan.name))
   const start=requests.length,matching=()=>requests.slice(start).filter(r=>r.url===contentUrl(id)&&r.method==='PUT')
   const assertSubmission=r=>{assert.equal(r.body?.branch,source,'only the chosen branch may be cleared');assert.equal(r.body?.editSeq,chosen.editSeq);assert.equal(r.body?.baseRev,original.baseRev);assert.equal(r.body?.text,original.text);assert.equal(r.body?.unchangedOnly,true);assert.ok(r.body?.requestId)}
   let intercepted=0,realAck,offeredFault=false
   if(plan.hold||plan.deny){
    await p.route(u=>u.pathname===contentUrl(id),async route=>{
     if(route.request().method()!=='PUT')return route.continue()
     intercepted++
     if(plan.deny&&!offeredFault){offeredFault=true;return route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({code:'READ_ONLY',message:'合成测试：确认原件被拒绝'})})}
     if(!plan.hold)return route.continue()
     let response
     try{response=await route.fetch();assert.equal(response.status(),200);realAck=await response.json();assert.equal(realAck.unchanged,true);await held;await route.fulfill({response})}
     catch(e){routeError=e;await route.abort().catch(()=>{})}finally{await response?.dispose()}
    })
   }
   await state(p).click()
   if(plan.hold){
    await wait(()=>{if(routeError)throw routeError;return realAck},'real unchanged receipt not captured')
    assert.equal(await state(p).isEnabled(),false,'saving must reject reentry while real ACK held')
    assert.match(await state(p).innerText(),/正在保存/)
    const b=await state(p).boundingBox();assert(b)
    for(let i=0;i<6;i++)await p.mouse.click(b.x+b.width/2,b.y+b.height/2)
    await area(p).focus();await p.keyboard.press('Control+s')
    await sleep(180);assert.equal(matching().length,1,'repeated clicks/shortcut submitted duplicate request while pending')
    releaseHold()
   }
   if(plan.deny){
    await wait(()=>matching().some(r=>r.status===403),'injected explicit refusal not observed')
    await wait(()=>state(p).isEnabled(),'fault outcome must preserve explicit retry')
    assert.ok(!/^(已同步|已写入原文件)/.test(await state(p).innerText()),'refused cleanup reported as successful')
    checkRows((await snapshot(p,id)).drafts,seeded.drafts,'refused confirmation lost draft')
    assert.deepEqual(await sample(plan.name),initial.get(plan.name));assert.deepEqual(await history(p,id),beforeHistory)
    assert.equal(await area(p).inputValue(),original.text)
    await area(p).focus();await p.keyboard.press('Control+s')
   }
   await wait(async()=>matching().some(r=>r.status===200)&&!(await state(p).isEnabled()),'confirmed cleanup did not return to non-actionable clean state')
   const expectedAttempts=plan.deny?2:1
   assert.equal(matching().length,expectedAttempts);for(const r of matching())assertSubmission(r)
   const final=await snapshot(p,id)
   checkRows(final.drafts,other,'confirming the selected copy changed another equally-valued branch')
   assert.equal(final.text,original.text);assert.equal(final.baseRev,original.baseRev)
   assert.deepEqual(await sample(plan.name),initial.get(plan.name),'unchanged save physically modified original')
   assert.deepEqual(await history(p,id),beforeHistory,'unchanged confirmation created history')
   assert.equal(await area(p).inputValue(),original.text)
   assert.ok(!/待.*恢复|恢复.*待|正在保存|等待处理/.test(await state(p).innerText()),'actionable status persisted after acknowledged cleanup')
   // The other two rows should remain selectable in the same visible dialog.
   const otherMixed=other.some(d=>d.kind==='recovery')
   await button(p,otherMixed?'查看草稿与恢复副本':'查看草稿').click()
   const remaining=dialog(p,otherMixed?'恢复草稿与副本':'恢复草稿');await remaining.waitFor()
   assert.equal(await remaining.getByRole('group',{name:otherMixed?'草稿与恢复副本列表':'草稿列表'}).getByRole('button').count(),2)
   await button(remaining,'取消').click();await remaining.waitFor({state:'hidden'})
   await area(p).focus();await p.keyboard.press('Control+s');await sleep(220)
   assert.equal(matching().length,expectedAttempts,'subsequent clean save should be a no-op')
   report.groups.push({name:plan.name,pendingStatus,finalStatus:await state(p).innerText(),attempts:matching().map(r=>r.status),intercepted,preserved:other.map(rowId),original:initial.get(plan.name)})
   console.log('PASS',plan.name,JSON.stringify(report.groups.at(-1)))
  }finally{releaseHold();await p.unrouteAll({behavior:'wait'});await ctx.close()}
 }
 for(const n of files)assert.deepEqual(await sample(n),initial.get(n),'fixture '+n+' changed')
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}catch(e){report.failure=String(e.stack);throw e}finally{
 if(browser){report.cleanup.contexts=browser.contexts().length;await browser.close();report.cleanup.browserClosed=!browser.isConnected()}
 await svc?.close();if(port)report.cleanup.portFree=await bind(port)===port
 assert.equal(path.dirname(tmp),base);assert.ok(path.basename(tmp).startsWith('lmd-equal-restore-ui-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});report.cleanup.removed=true
 if(process.env.LOCALMD_EQUAL_UI_EVIDENCE)await fs.writeFile(process.env.LOCALMD_EQUAL_UI_EVIDENCE,JSON.stringify(report,null,2))
 console.log(JSON.stringify({groups:report.groups.length,errors:report.errors,external:report.external,cleanup:report.cleanup,failure:report.failure}))
}
