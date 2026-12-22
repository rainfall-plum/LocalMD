// Confirm the save indicator describes this disk revision, not an older write.
// All filesystem operations, including the simulated external editor, use the fixture.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,rm,stat,writeFile} from 'node:fs/promises'
import net from 'node:net'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-save-status-')),notes=path.join(tmp,'notes'),file=path.join(notes,'receipt.md'),cwd=process.cwd()
const A='# Receipt\n\n原始文字\n',B=A+'first',C=B+' next',D='# 外部替换\n\nfrom disk\n',E=D+'signed',F=E+' again'
const bom=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n')),lf=t=>Buffer.from(t),stamp=async()=>(await stat(file,{bigint:true})).mtimeNs
const portAt=async n=>{const srv=net.createServer().listen(n,'127.0.0.1');try{await once(srv,'listening');return srv.address().port}finally{await new Promise(r=>srv.close(r))}}
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
let service,ctx,browser,port,release
try{
  await mkdir(notes);await writeFile(file,bom(A));const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false;cfg.logging.enabled=false
  cfg.save.mode='manual';cfg.save.draftDelayMs=120;cfg.scan.openCheckSeconds=1;cfg.scan.settleMs=100;cfg.ui.mode='sv'
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  port=cfg.server.port=await portAt(0);service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  ctx=await browser.newContext({viewport:{width:1280,height:800}});const p=await ctx.newPage();p.setDefaultTimeout(8500)
  const b=text=>p.getByRole('button',{name:text,exact:true}),state=p.locator('button.save-state'),area=p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
  const errors=[],puts=[],reads=[],restores=[]
  p.on('pageerror',e=>errors.push(e.message))
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{errors.push('unexpected external request');return r.abort()})
  const url=r=>new URL(r.url()).pathname
  const wait=async(q,reason)=>{const end=performance.now()+12000;while(performance.now()<end){if(await q())return;await p.waitForTimeout(30)}assert.fail(reason)}
  const response=(method,suffix)=>{const w=p.waitForResponse(r=>r.request().method()===method&&url(r).endsWith(suffix)&&r.ok());w.catch(()=>{});return w}
  p.on('response',r=>{const method=r.request().method(),u=url(r);if(method==='GET'&&/^\/api\/docs\/[^/]+$/.test(u))reads.push(r.status())
    if(method==='PUT'&&u.endsWith('/content'))puts.push(r.status());if(method==='POST'&&u.endsWith('/restore'))restores.push(r.status())})
  await p.goto(service.ticket());await area.waitFor();const id=new URL(p.url()).searchParams.get('doc'),doc='/api/docs/'+id
  const snap=()=>p.evaluate(async d=>{const r=await fetch(d,{cache:'no-store'});return r.json()},doc)
  const history=()=>p.evaluate(async d=>(await fetch(d+'/history')).json(),doc)
  const append=async s=>{await area.click();await p.keyboard.press('Control+End');await p.keyboard.type(s)}
  const save=async()=>{const done=response('PUT','/content');await p.keyboard.press('Control+KeyS');await done}
  const saved=async()=>{await wait(async()=>/^已写入原文件/.test(await state.innerText()),'current save receipt');return (await state.innerText()).trim()}
  const synced=()=>wait(async()=>(await state.innerText()).trim()==='已同步','accepted external bytes must say 已同步')
  await append('first');await save();const receipt=await saved();assert.deepEqual(await readFile(file),bom(B))
  // Trigger the public focus reconciliation path instead of sleeping through a 12s poll.
  const recheck=()=>p.evaluate(()=>window.dispatchEvent(new Event('focus')))
  const i=reads.length;await recheck();await wait(()=>reads.slice(i).includes(304),'genuine conditional 304 after save')
  assert.equal((await state.innerText()).trim(),receipt)
  let nextRead,held
  await p.route(u=>u.pathname===doc,async route=>{
    const behavior=nextRead;nextRead=undefined
    if(behavior==='failed')return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture snapshot unavailable'})})
    if(behavior==='held'){
      const r=await route.fetch();held.got.resolve(r.status());await held.gate.promise
      try{await route.fulfill({response:r})}finally{await r.dispose()}
    }else await route.continue()
  })
  nextRead='failed';await recheck();await wait(async()=>(await state.innerText()).trim()==='等待处理','isolated 503 read error shown')
  await recheck();await wait(async()=>(await state.innerText()).trim()===receipt,'read failure and recovery do not erase the receipt')
  // A 304 from before a subsequent successful save must not reinstate the old disk.
  held={got:deferred(),gate:deferred()};release=held.gate.resolve;nextRead='held';await recheck()
  assert.equal(await Promise.race([held.got.promise,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('no held GET')),12000);t.unref()})]),304)
  await append(' next');await save();assert.deepEqual(await readFile(file),bom(C));release();release=undefined
  await saved();const seen=reads.length;await recheck();await wait(()=>reads.slice(seen).includes(304),'reconciled after delayed old GET');await saved();assert.equal(await area.inputValue(),C)
  // New external text (clean), then the same text with different on-disk encoding.
  await writeFile(file,lf(D));const tm=await stamp()
  await wait(async()=>await area.inputValue()===D,'clean auto-refresh');await synced();assert.equal(await stamp(),tm)
  await append('signed');await save();await saved();assert.deepEqual(await readFile(file),lf(E))
  await writeFile(file,bom(E));await recheck();await synced();assert.equal(await area.inputValue(),E);assert.deepEqual(await readFile(file),bom(E))
  await append(' again');await save();await saved();assert.deepEqual(await readFile(file),bom(F))
  await append(' draft');await writeFile(file,bom(A));const ts=await stamp(),before=puts.length
  await b('查看差异').click();await b('采用磁盘版').press('Enter');await synced();assert.deepEqual(await readFile(file),bom(A));assert.equal(await stamp(),ts);assert.equal(puts.length,before)
  // A history entry identical to disk is a genuine server no-op. No new receipt.
  const versions=await history(),pos=versions.findIndex(x=>x.size===bom(A).length);assert.ok(pos>=0);await b('版本历史').click()
  const dlg=p.getByRole('dialog');await dlg.getByRole('group',{name:'版本列表'}).getByRole('button').nth(pos).click()
  await b('恢复此版本').click();let done=response('POST','/restore');await b('确认写入原文件').press('Enter')
  const noop=await (await done).json();assert.equal(noop.unchanged,true);await synced()
  assert.deepEqual(await history(),versions);assert.equal(await stamp(),ts);assert.deepEqual(await readFile(file),bom(A))
  console.log('PASS self-save snapshot/304, failed read and delayed 304, clean external text/format-only changes, adoption, no-op restore')
  // Keep the real successful save response in flight. The second case models the
  // documented displaced-candidate operation result: its rev belongs to real
  // external bytes, but the client has only its own submitted text until recheck.
  for(const displaced of [false,true]){
    const prev=await area.inputValue(),suffix=displaced?' second':' first',external=displaced?'# Final outside\n':'# Outside again\n'
    const count=puts.length,gate=deferred(),got=deferred();let replacement
    const urlMatch=u=>u.pathname===doc+'/content'
    await p.route(urlMatch,async route=>{
      const res=await route.fetch();try{assert.equal(res.status(),200);const ack=await res.json();got.resolve();await gate.promise
        if(displaced)await route.fulfill({response:res,json:{...ack,baseRev:replacement}})
        else await route.fulfill({response:res})
      }finally{await res.dispose()}
    },{times:1});release=gate.resolve
    await append(suffix);done=response('PUT','/content');await p.keyboard.press('Control+KeyS')
    await wait(async()=>{const actual=await readFile(file);return actual.equals((displaced?lf:bom)(prev+suffix))},'server really wrote while response withheld')
    await got.promise;assert.equal((await state.innerText()).trim(),'正在保存…')
    await writeFile(file,lf(external));const m=await stamp();replacement=(await snap()).baseRev
    release();release=undefined;await done;await wait(async()=>await area.inputValue()===external,'accepted real external bytes after delayed save');await synced()
    assert.equal(puts.length,count+1);assert.equal(await stamp(),m);assert.deepEqual(await readFile(file),lf(external))
  }
  // An unchanged restore neither creates a receipt nor replaces an earlier valid one.
  // Advance only this disposable page's date; the server, file timestamps and timers are real.
  const chooseOriginal=async()=>{
    const rows=await history(),index=rows.findIndex(row=>row.version===versions[pos].version)
    assert.ok(index>=0);await b('版本历史').click();await dlg.getByRole('group',{name:'版本列表'}).getByRole('button').nth(index).click()
    await b('恢复此版本').click();const done=response('POST','/restore');await b('确认写入原文件').press('Enter')
    return (await done).json()
  }
  assert.notEqual((await chooseOriginal()).unchanged,true);const originalReceipt=await saved(),preserved=await stamp()
  assert.deepEqual(await readFile(file),bom(A));await p.clock.setFixedTime(new Date(Date.now()+180000))
  assert.equal((await chooseOriginal()).unchanged,true);assert.equal(await saved(),originalReceipt)
  assert.equal(await stamp(),preserved);assert.deepEqual(await readFile(file),bom(A))
  assert.deepEqual(puts,Array(6).fill(200));assert.deepEqual(restores,[200,200,200]);assert.deepEqual(errors,[])
  console.log('PASS late real 200 save acknowledgement plus external disk write; modeled displaced-candidate revision reconciles actual text, exactly one PUT each')
}finally{release?.();await ctx?.close();await browser?.close();await service?.close();process.chdir(cwd)
  if(port)assert.equal(await portAt(port),port);assert.equal(path.dirname(tmp),path.resolve(tmpdir()));assert.ok(path.basename(tmp).startsWith('LocalMD-save-status-'))
  await rm(tmp,{recursive:true,force:true,maxRetries:3})
}