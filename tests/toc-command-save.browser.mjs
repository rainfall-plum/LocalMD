// Real command, save shortcut and filesystem receipts. A deliberately held
// checkpoint acknowledgment creates a reproducible causal ordering; the
// app's document, lease, save, history and server operations remain real.
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import fs from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig,observeSourceRequests,readFixtureFiles,confirmClosed} from './frontend-release-evidence.mjs'
const out=process.env.QA_TOC_ORDER_EVIDENCE
assert(out&&path.isAbsolute(out),'new absolute QA_TOC_ORDER_EVIDENCE required')
await(await fs.open(out,'wx')).close()
const report={commit:process.env.QA_COMMIT||'unlabelled',editor:createHash('sha256').update(await fs.readFile('dist/web/editor.html')).digest('hex'),runs:[]}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const until=async(fn,msg,ms=8500)=>{const end=Date.now()+ms;do{if(await fn())return;await sleep(30)}while(Date.now()<end);throw Error(msg)}
const scenarios=['complete','immediate-clean','immediate-dirty','immediate-duplicate','reject','switch','external','readonly','auto-no-manual']
const selected=scenarios.filter(id=>!process.env.QA_TOC_CASES||process.env.QA_TOC_CASES.split(',').includes(id))
assert(selected.length,'empty filter')
for(const id of selected){
 const dirty=id==='immediate-dirty',negative=['reject','switch','external','readonly','auto-no-manual'].includes(id),delay=id==='complete'||id==='readonly'?0:id==='switch'||id==='external'?1800:650
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-toc-save-order-')),notes=path.join(tmp,'notes'),nested=path.join(notes,'nested','deep')
 const original='# Charlie\n\n## 章节\n\n中文收藏内容\n',external='# External replacement\n\nDO NOT OVERWRITE\n',before=dirty?original.replace('# Charlie','# CharlieX'):original,title=dirty?'CharlieX':'Charlie'
 const expected='# '+title+'\n\n<!-- localmd:toc:start -->\n\n- ['+title+'](#'+title.toLowerCase()+')\n  - [章节](#章节)\n\n<!-- localmd:toc:end -->\n\n\n## 章节\n\n中文收藏内容\n'
 const row={id,original,before,expected,events:[],writes:[],external:[],errors:[],syntheticDirectory:tmp};report.runs.push(row)
 let service,browser,ctx,p
 const fixture=path.join(nested,'Charlie.md')
 try{
  await fs.mkdir(nested,{recursive:true});await fs.writeFile(fixture,original);await fs.writeFile(path.join(notes,'Alpha.md'),'# Alpha\n\n[去章节](nested/deep/Charlie.md#章节)\n')
  await fs.utimes(path.join(notes,'Alpha.md'),new Date(),new Date(Date.now()+1500))
  const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r))
  row.port=port
  const cfg=await fixtureConfig(tmp,notes,port,{rootId:'notes',access:id==='readonly'?'read':'edit',save:{mode:id==='auto-no-manual'?'auto':'manual',idleMs:200,draftDelayMs:2500,draftMaxWaitMs:5000}})
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-extensions','--disable-background-networking','--disable-sync']})
  ctx=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});observeSourceRequests(ctx,row.writes);row.chrome=browser.version()
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{row.external.push(r.request().url());return r.abort()})
  await ctx.addInitScript(({delay,reject})=>{
   if(self===top){localStorage.setItem('localmd.ui.searchAsYouType','false');localStorage.setItem('localmd.ui.searchResultMode','"sv"')}
   const raw=MessagePort.prototype.postMessage
   const log=x=>console.info('QA82 '+JSON.stringify({at:Date.now(),side:self===top?'host':'frame',...x}))
   let held=false
   MessagePort.prototype.postMessage=function(data,...rest){
    if(data&&['checkpoint','state','change','historyReceipt','save','ready'].includes(data.type)){
     log({type:'post-'+data.type,id:data.id,ok:data.ok,mode:data.mode,seq:data.history?.seq??data.seq,editable:data.history?.editable,domain:data.history?.domain??data.domain,value:typeof data.value==='string'?data.value:undefined,toc:data.toc?{seq:data.toc.seq,before:data.toc.before,next:data.toc.next,domain:data.toc.domain}:undefined})
    }
    if(delay&&!held&&self!==top&&data?.type==='checkpoint'&&typeof data.ok==='boolean'){
     held=true;log({type:'checkpoint-held',id:data.id})
     const actual=data,reply=reject?{...actual,ok:false}:actual
     setTimeout(()=>{log({type:'checkpoint-release',id:data.id,ok:reply.ok,fixtureRejected:reject});raw.call(this,reply,...rest)},delay)
     return
    }
    return raw.call(this,data,...rest)
   }
   addEventListener('keydown',e=>{if(e.ctrlKey&&e.key.toLowerCase()==='s')log({type:'save-key',trusted:e.isTrusted,target:e.target?.tagName})},true)
  },{delay,reject:id==='reject'})
  p=await ctx.newPage();p.setDefaultTimeout(8500)
  p.on('console',m=>{const t=m.text();if(t.startsWith('QA82 '))row.events.push(JSON.parse(t.slice(5)))})
  p.on('pageerror',e=>row.errors.push(e.message))
  p.on('framedetached',frame=>{if(frame.url().includes('/editor.html'))row.events.push({type:'editor-frame-detached',at:Date.now()})})
  const b=name=>p.getByRole('button',{name,exact:true}),f=p.frameLocator('iframe.lmd-editor'),dialog=p.getByRole('dialog')
  const crumb=n=>p.locator('.breadcrumb [aria-current=page]').filter({hasText:n+'.md'}).waitFor()
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),input=f.locator('textarea.vditor-sv:visible')
  const open=async n=>{await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(n+'.md');await p.getByRole('option').filter({hasText:n+'.md'}).first().click();await crumb(n);await ready()}
  await p.goto(service.ticket());await ready();await open('Alpha')
  await f.getByText('去章节').click({modifiers:['Control']});await crumb('Charlie')
  await b('全文搜索').click();const q=dialog.getByRole('textbox',{name:'搜索正文'});await q.fill('收藏内容');await q.press('Enter');await dialog.locator('.library-hit').first().click()
  await input.waitFor();await ready();await until(async()=>await input.evaluate(t=>t.value.slice(t.selectionStart,t.selectionEnd))==='收藏内容','search selection')
  if(dirty){await input.evaluate(t=>{t.focus();t.setSelectionRange(9,9)});await p.keyboard.type('X');await until(async()=>await input.inputValue()===before,'dirty source exact')}
  await b('设置').click();await dialog.getByRole('tab',{name:'工作区',exact:true}).click()
  const generate=b('生成或更新目录')
  if(id==='readonly'){
   assert.ok(await generate.isDisabled(),'readonly command must not be available');row.blocked='readonly-disabled'
   await p.keyboard.press('Escape');await p.keyboard.press('Control+s');await sleep(500)
   assert.deepEqual(row.writes,[]);assert.equal(await fs.readFile(fixture,'utf8'),original)
  }else{
   row.events.push({type:'real-toc-click',at:Date.now()});await generate.click()
   const request=()=>row.events.find(e=>e.type==='post-checkpoint'&&e.side==='host'&&e.ok===undefined)
   await until(async()=>!!request(),'actual checkpoint initiated')
   if(id!=='complete'&&id!=='auto-no-manual'){
    await p.keyboard.press('Control+s')
    if(id==='immediate-duplicate')await p.keyboard.press('Control+s')
    assert.ok(row.events.some(e=>e.type==='save-key'&&e.trusted),'real manual shortcut during checkpoint')
   }
   if(id==='switch')await open('Alpha')
   if(id==='external')await fs.writeFile(fixture,external)
   if(['reject','switch','external'].includes(id)){
    await until(async()=>row.events.some(e=>e.type==='checkpoint-release'||id==='switch'&&e.type==='editor-frame-detached'&&e.at>=request().at),'checkpoint released or old editor detached')
    if(id==='switch'){const notice=p.getByText(/尚未确认编辑区最新内容|活动文档或编辑权限已变化/).first();await notice.waitFor();row.blocked=await notice.textContent()}
    // Wait beyond the accepted/rejected checkpoint notice and idle save
    // threshold. None of these explicit cancelled actions may write.
    await sleep(900)
    assert.deepEqual(row.writes,[],'cancelled transaction must not perform original or new save')
    assert.equal(await fs.readFile(fixture,'utf8'),id==='external'?external:original,'cancelled action changed physical file')
    assert.ok(!row.events.some(e=>e.type==='post-state'&&e.toc?.next===expected),'rejected action published TOC')
    if(id==='external'){
     const domains=new Set(row.events.filter(e=>e.type==='post-state'&&e.domain&&e.mode==='sv').map(e=>e.domain))
     assert.ok(domains.size>=2,'external negative control did not invalidate source authority');row.blocked='external-authority-changed'
    }
    if(id==='reject')row.blocked='checkpoint-rejected'
   }else{
    await p.getByText('目录已更新，请在分屏中核对后保存。',{exact:true}).waitFor()
    await until(async()=>{try{return await input.inputValue({timeout:300})===expected}catch{return false}},'same command projection exact')
    await ready()
    const req=request(),ack=row.events.find(e=>e.type==='post-checkpoint'&&e.side==='frame'&&e.id===req.id&&e.ok===true)
    assert.ok(ack,'matching successful real checkpoint')
    const state=row.events.find(e=>e.type==='post-state'&&e.side==='host'&&e.value===expected&&e.toc?.before===before&&e.toc?.next===expected&&e.toc?.domain===e.domain&&e.toc?.seq===e.seq)
    assert.ok(state,'same-command source/domain/sequence witness')
    if(id==='auto-no-manual'){
     await sleep(1200);assert.deepEqual(row.writes,[],'TOC must remain paused without explicit save')
     assert.equal(await fs.readFile(fixture,'utf8'),original);row.blocked='auto-awaits-manual-save'
    }else{
     if(id==='complete'){await input.focus();await p.keyboard.press('Control+s')}
     else{
      const release=row.events.find(e=>e.type==='checkpoint-release'),key=row.events.find(e=>e.type==='save-key')
      assert.ok(release&&key&&key.trusted&&key.at<release.at,'manual save actually preceded checkpoint acknowledgment')
     }
     // Do not retry. The first actual user save must write the accepted
     // complete TOC, not just preceding dirty text, and preserve original
     // encoding/newline bytes.
     await until(async()=>row.writes.some(w=>w.text===expected&&w.status===200),'actual save receipt for generated TOC')
     assert.equal(await fs.readFile(fixture,'utf8'),expected)
     await until(async()=>{
      const last=row.events.filter(e=>e.type==='post-state'&&e.domain===state.domain).at(-1)
      return last?.seq===state.seq&&last?.editable===true&&await p.locator('.tab.current [aria-label="未保存"]').count()===0
     },'legitimate save authority restored')
     await sleep(300)
     assert.equal(row.writes.length,1,'one explicit save transaction; duplicate manual request coalesced')
     assert.equal(row.writes[0].text,expected)
     await input.focus();await p.keyboard.press('Control+z');await until(async()=>await input.inputValue()===before,'TOC Undo retains preceding source');row.undo=await input.inputValue()
     if(dirty){await p.keyboard.press('Control+z');await until(async()=>await input.inputValue()===original,'previous native edit Undo');await p.keyboard.press('Control+y');await until(async()=>await input.inputValue()===before,'previous edit Redo')}
     await p.keyboard.press('Control+y');await until(async()=>await input.inputValue()===expected,'TOC Redo');row.redo=await input.inputValue()
     assert.equal(await fs.readFile(fixture,'utf8'),expected,'Undo/Redo do not implicitly write original')
     await p.reload();await ready();await open('Charlie')
     if(await f.locator('html[data-mode=sv]').count()===0)await b('分屏预览').click()
     await input.waitFor();assert.equal(await input.inputValue(),expected);row.reopened=await input.inputValue()
    }
   }
  }
  row.disk=await fs.readFile(fixture,'utf8');row.fixtureFiles=await readFixtureFiles(notes,[['Alpha.md','# Alpha\n\n[去章节](nested/deep/Charlie.md#章节)\n'],[path.join('nested','deep','Charlie.md'),negative?(id==='external'?external:original):expected]])
  assert.deepEqual(row.errors,[]);assert.deepEqual(row.external,[]);row.result='PASS'
 }catch(e){row.error=e.stack;row.result='FAIL'}
 finally{
  try{row.cleanup=await confirmClosed(ctx,browser,service,row.port)}catch(e){row.result='FAIL';row.error??=String(e.stack||e)}
  await fs.writeFile(out,JSON.stringify(report,null,2))
 }
 console.log(id+' '+row.result+(row.error?' '+row.error.split('\n')[0]:''))
}
if(report.runs.some(r=>r.result!=='PASS'))process.exitCode=1
