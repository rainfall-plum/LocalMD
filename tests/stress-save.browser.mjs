// Large-file lifecycle acceptance; use only freshly generated fixtures.
// npm run build && node tests/stress-save.browser.mjs
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, writeFile, rm, utimes } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const root=process.cwd(),tmp=await mkdtemp(path.join(os.tmpdir(),'LocalMD-save-scale-'))
const areas=[path.join(tmp,'edit'),path.join(tmp,'reference')]
const limit=1048576,sha=data=>createHash('sha256').update(data).digest('hex')
const cfg=loadConfig('localmd.example.yaml'),stage=process.env.LOCALMD_STAGED_ROOT
cfg.roots=areas.map((p,i)=>({id:i?'reference':'notes',path:p,access:i?'read':'edit'}))
Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
Object.assign(cfg.save,{mode:'manual',draftDelayMs:200,draftMaxWaitMs:600,idleMs:2200})
Object.assign(cfg.scan,{settleMs:120,openCheckSeconds:1})
Object.assign(cfg.ui,{mode:'sv',maxFileMiB:1})
cfg.history.maxVersions=6
let browser,ctx,service,errors=[],offline=[],bytes=0
const manifest=new Map(),results=[],now=performance.now()
function result(name){results.push(name);console.log('PASS '+name)}
function corpus(i) {
  const arr=['# Large note '+i,'','Synthetic data only: 中文，emoji 🧭 and CRLF.','']
  const fence=String.fromCharCode(96).repeat(3)
  for(let n=0;n<90;n++){
    arr.push('## Section '+n,'',('跨文档保存核对 / reference '+n+' — αβ🙂 ').repeat(23),'',
      '- first '+n,'- second '+i,'',fence+'javascript','const n = '+n+'; // offline',fence,'')
  }
  return arr.join('\n')+'\nEND-'+i+'\n'
}
async function fixture(dir,name,buf) {
  await mkdir(dir,{recursive:true});const file=path.join(dir,name)
  await writeFile(file,buf);const t=new Date('2024-01-01T12:00:00Z');await utimes(file,t,t)
  manifest.set(file,sha(buf));bytes+=Buffer.byteLength(buf);return file
}
async function boot(){
  cfg.server.port=await new Promise((ok,fail)=>{const n=net.createServer();n.on('error',fail);n.listen(0,'127.0.0.1',()=>{const p=n.address().port;n.close(()=>ok(p))})})
  service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  ctx=await browser.newContext({viewport:{width:1280,height:800}})
  ctx.on('page', p=>p.on('pageerror',e=>errors.push(e.message)))
  const origin=service.origin
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==origin,r=>{offline.push(r.request().url());return r.abort()})
}
async function stop(){if(ctx){await ctx.close();ctx=undefined}if(service){await service.close();service=undefined}}
const wait=ms=>new Promise(ok=>setTimeout(ok,ms))
async function until(fn,label){const end=Date.now()+30000;while(Date.now()<end){if(await fn())return;await wait(100)}throw Error('Timeout: '+label)}
const area=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
const btn=(p,name)=>p.getByRole('button',{name,exact:true})
const enc=(s,bom=true,eol='\r\n')=>Buffer.from((bom?'\uFEFF':'')+s.replaceAll('\n',eol),'utf8')
async function open(p,file){
  await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件'}).fill(file)
  await p.getByRole('option').filter({hasText:file}).first().click()
  await p.locator('.breadcrumb [aria-current=page]').filter({hasText:file}).waitFor()
}
async function loaded(p,txt){await until(async()=>await area(p).isVisible()&&sha(await area(p).inputValue())===sha(txt),'complete document bytes in editor')}
async function disk(file,want){await until(async()=>sha(await readFile(file))===sha(want),'exact disk bytes for '+path.basename(file))}
async function settledDraft(p,action){
  const done=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/drafts/')&&r.ok())
  await action();await done
}
async function ticketPage(){const p=await ctx.newPage();p.setDefaultTimeout(22000);await p.goto(service.ticket());return p}
async function exactSave(p,file,want){
  const done=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok())
  await area(p).press('Control+s');await done;await disk(file,want)
}
try{
  let primary,second,ro
  const a=corpus('A'),b=corpus('B'),updates=new Map()
  for(let i=0;i<64;i++){
    const base=areas[i>=56?1:0]
    const branch=path.join(base,...Array.from({length:8},(_,d)=>'d'+d+'-'+((i>>Math.min(d,5))%4)))
    const name=i===0?'alpha 主笔记.md':i===1?'bravo 次笔记.md':i===56?'readonly.md':'同名 '+(i%7)+'.md'
    const buff=i===0?enc(a):i===1?enc(b,false,'\n'):enc(corpus(i),i%2===0,i%3?'\n':'\r\n')
    const file=await fixture(branch,name,buff);if(!i)primary=file;else if(i===1)second=file;else if(i===56)ro=file
  }
  const longName='long-diff.md', commonStart=('Shared paragraph with a stable marker; '+'readability '.repeat(13)+'\n\n').repeat(1650)
  const commonEnd=('Unchanged ending section; '+'rendered '.repeat(18)+'\n\n').repeat(1650)
  const bigBefore=commonStart+'BEFORE-REVISION\n\n'+commonEnd,bigAfter=commonStart+'AFTER-REVISION\n\n'+commonEnd
  assert.ok(bigBefore.length>500000&&Buffer.byteLength(bigBefore)<limit)
  const big=await fixture(areas[0],longName,bigBefore)
  const boundary=await fixture(areas[0],'exact-limit.markdown',Buffer.alloc(limit,97))
  const overflow=await fixture(areas[0],'over-limit.md',Buffer.concat([Buffer.alloc(limit-1,97),Buffer.from('中')]))
  await utimes(primary,new Date(),new Date())
  if(stage)process.chdir(path.resolve(stage))
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  await boot()
  const p=await ticketPage();await loaded(p,a)
  await settledDraft(p,()=>area(p).fill(a+'PRIMARY-UNSAVED🙂\n'))
  await disk(primary,enc(a))
  // Independent open-file branches must not cross when the user switches tabs.
  await open(p,path.basename(second));await loaded(p,b)
  const b1=b+'BRAVO-SAVED\n'
  await settledDraft(p,()=>area(p).fill(b1));await exactSave(p,second,enc(b1,false,'\n'));updates.set(second,sha(enc(b1,false,'\n')))
  await open(p,path.basename(primary));await loaded(p,a+'PRIMARY-UNSAVED🙂\n')
  const primaryText=a+'PRIMARY-UNSAVED🙂\n'
  await exactSave(p,primary,enc(primaryText))
  result('two open large notes: separate drafts; manual save preserves exact BOM/CRLF and UTF-8/LF')
  const draft=primaryText+'NEXT-DRAFT-RESTORE\n'
  await settledDraft(p,()=>area(p).fill(draft))
  const other=await ctx.newPage();other.setDefaultTimeout(22000);await other.goto(service.origin)
  await btn(other,'接管编辑').click();await btn(other,'确认接管').click()
  await p.getByText(/当前标签只读/).waitFor()
  await btn(other,'查看草稿').click();await btn(other,'恢复到编辑区').click()
  await loaded(other,draft);await disk(primary,enc(primaryText))
  await exactSave(other,primary,enc(draft))
  result('two Chrome tabs: takeover, recovery into editor only, then explicit save')
  await other.getByRole('button',{name:'版本历史',exact:true}).click()
  await btn(other,'恢复此版本').click();const restored=other.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/restore')&&r.ok())
  await btn(other,'确认写入原文件').click();await restored;await disk(primary,enc(primaryText))
  await loaded(other,primaryText)
  result('restore historical large version byte-for-byte including BOM, CRLF and Unicode')
  const mine=primaryText+'LOCAL-RESTORE\n',external=primaryText+'EXTERNAL-MUST-SURVIVE\n'
  await settledDraft(other,()=>area(other).fill(mine));await writeFile(primary,enc(external))
  await btn(other,'查看差异').click();await btn(other,'手动合并').click()
  const merged=external+'KEPT-FROM-MINE\n';await other.getByRole('textbox',{name:'合并结果'}).fill(merged)
  const latest=external+'LATEST\n';await writeFile(primary,enc(latest))
  await btn(other,'已核对最新磁盘版').waitFor()
  assert.equal(await btn(other,'保存合并结果').isEnabled(),false);await disk(primary,enc(latest))
  const final=latest+'KEPT-FROM-MINE\n'
  await other.getByRole('textbox',{name:'合并结果'}).fill(final)
  await btn(other,'已核对最新磁盘版').click();await btn(other,'保存合并结果').click();await disk(primary,enc(final))
  await loaded(other,final);result('two successive external changes: stale manual merge blocked; chosen merge saves exactly')
  const carry=final+'RESTART-DRAFT\n';await settledDraft(other,()=>area(other).fill(carry))
  await stop();cfg.save.mode='auto';await boot()
  const after=await ticketPage();await loaded(after,final)
  await btn(after,'查看草稿').click();await btn(after,'恢复到编辑区').click();await loaded(after,carry)
  await wait(cfg.save.idleMs+300);await disk(primary,enc(final)) // restored draft remains paused
  const auto=carry+'AUTO-EXPLICIT-EDIT\n'
  await area(after).fill(auto);await disk(primary,enc(auto));updates.set(primary,sha(enc(auto)))
  result('restart isolated service on same state: recover draft, no implicit write, subsequent edit autosaves')
  // Normal app HTTP endpoints exercise the byte boundary without pushing megabyte strings through the DOM.
  const start=await ctx.request.post(service.origin+'/api/session',{headers:{origin:service.origin},data:{ticket:''}})
  assert.equal(start.status(),200);const {csrf}=await start.json()
  async function req(method,url,data){return ctx.request.fetch(service.origin+'/api'+url,{method,data,headers:{origin:service.origin,'x-csrf-token':csrf}})}
  const list=await (await req('GET','/catalog')).json()
  assert.equal(list.docs.length,manifest.size,'fixture catalog must be complete')
  const apiDoc=name=>'/docs/'+list.docs.find(d=>d.path.endsWith(name)).docId
  const exact=apiDoc(path.basename(boundary)),over=apiDoc(path.basename(overflow))
  const snap=await (await req('GET',exact)).json()
  assert.equal(snap.access,'edit');assert.equal(Buffer.byteLength(snap.text),limit)
  const overSnap=await (await req('GET',over)).json();assert.equal(overSnap.access,'read');assert.match(overSnap.warning,/超过大小限制/);assert.equal(overSnap.text.length,limit-1)
  const readLock=await req('POST',apiDoc(path.basename(ro))+'/lease',{action:'acquire',tabId:'readonly-test'})
  assert.equal(readLock.status(),403)
  const lease=await (await req('POST',exact+'/lease',{action:'acquire',tabId:'boundary-writer'})).json()
  const options={...lease,baseRev:snap.baseRev,editSeq:1,branch:'size-fixture',requestId:randomUUID()}
  assert.equal((await req('PUT',exact+'/content',{...options,text:snap.text+'b'})).status(),413)
  assert.equal((await req('PUT',exact+'/drafts/size-fixture',{text:snap.text+'b',baseText:snap.text,editSeq:1,baseRev:snap.baseRev})).status(),413)
  const exactBytes='b'+snap.text.slice(1)
  const saved=await req('PUT',exact+'/content',{...options,requestId:randomUUID(),text:exactBytes})
  assert.equal(saved.status(),200);updates.set(boundary,sha(exactBytes))
  result('1MiB byte limit: exact edit/commit, oversize save/draft rejected, partial UTF-8 preview read-only; reference root read-only')
  const bigDoc=apiDoc(longName),before=await (await req('GET',bigDoc)).json()
  const hdrs=await (await req('POST',bigDoc+'/lease',{action:'acquire',tabId:'history-fixture'})).json()
  const update=await req('PUT',bigDoc+'/content',{...hdrs,baseRev:before.baseRev,branch:'diff',editSeq:1,requestId:randomUUID(),text:bigAfter})
  assert.equal(update.status(),200);updates.set(big,sha(bigAfter))
  await req('POST',bigDoc+'/lease',{action:'release',tabId:'history-fixture',token:hdrs.token})
  await open(after,longName);await loaded(after,bigAfter)
  await btn(after,'版本历史').click();const diff=after.getByRole('region').filter({has:after.locator('pre[aria-label="差异内容"]')}).last()
  await diff.locator('pre .removed').waitFor()
  const delta=await diff.locator('pre').evaluate(pre=>[...pre.querySelectorAll('.removed,.added')].map(span=>({changed:span.textContent.trim(),len:span.textContent.length})))
  console.log('Large version diff changed run lengths:',delta.map(p=>p.len))
  assert.deepEqual(delta.map(p=>p.changed.length<100?p.changed:'whole document falsely marked'),['AFTER-REVISION','BEFORE-REVISION'],'only the changed lines should be marked in a large document')
  const wideNext=commonStart.split('\n')[0]+'\n\n'+('A genuinely different section with no line matches.\n').repeat(12400)+commonEnd.split('\n')[0]+'\n\n'
  await writeFile(big,wideNext);updates.set(big,sha(wideNext))
  await after.getByText('差异范围较大，已按区段标示；区段内可能包含未改动的行。',{exact:true}).waitFor()
  const approximate=await diff.locator('pre').evaluate(el=>[...el.querySelectorAll('span')].map(s=>({cls:s.className,chars:s.textContent.length})))
  assert.ok(approximate[0].cls===''&&approximate.at(-1).cls===''&&approximate.some(x=>x.cls==='added'&&x.chars>500000),'coarse diff must label changed middle only')
  result('large version diff: one-line changes exact; approximate changed region marked explicitly; common sections remain neutral')
  for(const [f,h] of manifest)assert.equal(sha(await readFile(f)),updates.get(f)??h,'unexpected final bytes '+path.basename(f))
  assert.deepEqual(errors,[]);assert.deepEqual(offline,[])
  console.log(JSON.stringify({docs:manifest.size,levels:8,fixtureBytes:bytes,activeFileBytes:enc(a).length,checks:results.length,elapsedMs:Math.round(performance.now()-now)}))
} finally {
  await stop();await browser?.close();process.chdir(root)
  assert.equal(path.dirname(path.resolve(tmp)),path.resolve(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('LocalMD-save-scale-'))
  await rm(tmp,{recursive:true,force:true,maxRetries:4})
}
