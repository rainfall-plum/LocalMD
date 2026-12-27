// Confirm the save indicator describes this disk revision, not an older write.
// All filesystem operations, including the simulated external editor, use the fixture.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,rm,stat,writeFile} from 'node:fs/promises'
import net from 'node:net'
import {once} from 'node:events'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-save-status-')),notes=path.join(tmp,'notes'),file=path.join(notes,'receipt.md'),cwd=process.cwd()
const A='# Receipt\n\n原始文字\n',B=A+'first',C=B+' next',D='# 外部替换\n\nfrom disk\n',E=D+'signed',F=E+' again'
const bom=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n')),lf=t=>Buffer.from(t),stamp=async()=>(await stat(file,{bigint:true})).mtimeNs
const portAt=async n=>{const srv=net.createServer().listen(n,'127.0.0.1');try{await once(srv,'listening');return srv.address().port}finally{await new Promise(r=>srv.close(r))}}
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {promise,resolve}}
let service,ctx,browser,port,release,page,aborting=false,primary
const hash=b=>createHash('sha256').update(b).digest('hex')
const proof={phase:'setup',normal:[],held:[],routeIssues:[],external:[],cleanup:{},clipboardActions:0,serviceWorkers:'block',pass:false}
const activeRoutes=new Set(),routeFault=deferred()
const safe=(e,label)=>({label,name:e?.name??'Error',code:e?.code??null,
  classification:e?.code==='ENOENT'?'fixture-name-absent':/context disposed|Target page, context or browser has been closed/i.test(String(e?.message))?'route-context-disposed':e?.name==='AssertionError'?'assertion':e?.name==='TimeoutError'?'timeout':'other',
  location:String(e?.stack??'').split('\n').map(s=>s.match(/save-status(?:-diagnostic)?\.browser\.mjs:\d+:\d+/)?.[0]).find(Boolean)??null})
const raiseRoute=issue=>new Error('owned fixture route failed: '+JSON.stringify(issue))
const checked=promise=>Promise.race([promise,routeFault.promise.then(issue=>{throw raiseRoute(issue)})])
function tracked(label,fn){
  return route=>{
    const task=(async()=>{try{await fn(route)}catch(e){const issue=safe(e,label);proof.routeIssues.push(issue);routeFault.resolve(issue)}})()
    activeRoutes.add(task);task.then(()=>activeRoutes.delete(task))
    return task
  }
}
const publish=()=>process.env.QA_SAVE_STATUS_EVIDENCE?writeFile(process.env.QA_SAVE_STATUS_EVIDENCE,JSON.stringify(proof,null,2)):Promise.resolve()
try{
  await mkdir(notes);await writeFile(file,bom(A));const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false;cfg.logging.enabled=false
  cfg.save.mode='manual';cfg.save.draftDelayMs=120;cfg.scan.openCheckSeconds=1;cfg.scan.settleMs=100;cfg.ui.mode='sv'
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  port=cfg.server.port=await portAt(0);assert.notEqual(port,17680);service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
  assert.equal(new URL(service.origin).hostname,'127.0.0.1');proof.port=port
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true,args:['--disable-background-networking','--disable-component-update','--disable-sync','--disable-domain-reliability']})
  ctx=await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block'});const p=page=await ctx.newPage();p.setDefaultTimeout(8500)
  const b=text=>p.getByRole('button',{name:text,exact:true}),state=p.locator('button.save-state'),area=p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
  const errors=[],puts=[],reads=[],restores=[]
  p.on('pageerror',e=>errors.push(e.message))
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{proof.external.push(new URL(r.request().url()).origin);errors.push('unexpected external request');return r.abort()})
  const url=r=>new URL(r.url()).pathname
  const wait=async(q,reason)=>{const end=performance.now()+12000;while(performance.now()<end){if(proof.routeIssues.length)throw raiseRoute(proof.routeIssues[0]);if(await q())return;await p.waitForTimeout(30)}assert.fail(reason)}
  const response=(method,suffix)=>{const w=p.waitForResponse(r=>r.request().method()===method&&url(r)===doc+suffix);w.catch(()=>{});return w}
  p.on('response',r=>{const method=r.request().method(),u=url(r);if(method==='GET'&&/^\/api\/docs\/[^/]+$/.test(u))reads.push(r.status())
    if(method==='PUT'&&u.endsWith('/content'))puts.push(r.status());if(method==='POST'&&u.endsWith('/restore'))restores.push(r.status())})
  await p.goto(service.ticket());await area.waitFor();const id=new URL(p.url()).searchParams.get('doc'),doc='/api/docs/'+id
  const catalog=await p.request.get(service.origin+'/api/catalog')
  try{assert.equal(catalog.status(),200);const rows=(await catalog.json()).docs;assert(rows.length===1&&rows[0].docId===id&&rows[0].path==='receipt.md'&&rows[0].rootId==='notes')}
  finally{await catalog.dispose()}
  const snap=()=>p.evaluate(async d=>{const r=await fetch(d,{cache:'no-store'});return r.json()},doc)
  const history=()=>p.evaluate(async d=>(await fetch(d+'/history')).json(),doc)
  const append=async s=>{await area.click();await p.keyboard.press('Control+End');await p.keyboard.type(s)}
  const save=async expected=>{
    const done=response('PUT','/content');await p.keyboard.press('Control+KeyS');const r=await checked(done)
    assert.equal(r.status(),200);const req=r.request().postDataJSON();assert.equal(req.text,expected);assert(req.requestId)
    assert.equal(await r.finished(),null);const ack=await r.json();assert(ack.baseRev&&!ack.pending)
    proof.normal.push({sourceHash:hash(expected),status:r.status(),baseRev:ack.baseRev})
  }
  const saved=async()=>{await wait(async()=>/^已写入原文件/.test(await state.innerText()),'current save receipt');return (await state.innerText()).trim()}
  const synced=()=>wait(async()=>(await state.innerText()).trim()==='已同步','accepted external bytes must say 已同步')
  proof.phase='first save';await append('first');await save(B);const receipt=await saved();assert.deepEqual(await readFile(file),bom(B))
  // Trigger the public focus reconciliation path instead of sleeping through a 12s poll.
  const recheck=()=>p.evaluate(()=>window.dispatchEvent(new Event('focus')))
  const i=reads.length;await recheck();await wait(()=>reads.slice(i).includes(304),'genuine conditional 304 after save')
  assert.equal((await state.innerText()).trim(),receipt)
  let nextRead,held
  await p.route(u=>u.pathname===doc,tracked('snapshot GET',async route=>{
    const behavior=nextRead;nextRead=undefined
    if(behavior==='failed')return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture snapshot unavailable'})})
    if(behavior==='held'){
      const r=await route.fetch();held.got.resolve(r.status());await held.gate.promise
      try{if(aborting)await route.abort();else await route.fulfill({response:r})}finally{await r.dispose()}
    }else await route.continue()
  }))
  nextRead='failed';await recheck();await wait(async()=>(await state.innerText()).trim()==='等待处理','isolated 503 read error shown')
  await recheck();await wait(async()=>(await state.innerText()).trim()===receipt,'read failure and recovery do not erase the receipt')
  // A 304 from before a subsequent successful save must not reinstate the old disk.
  held={got:deferred(),gate:deferred()};release=held.gate.resolve;nextRead='held';await recheck()
  assert.equal(await checked(Promise.race([held.got.promise,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('no held GET')),12000);t.unref()})])),304)
  proof.phase='save with held old GET';await append(' next');await save(C);assert.deepEqual(await readFile(file),bom(C));release();release=undefined
  await saved();const seen=reads.length;await recheck();await wait(()=>reads.slice(seen).includes(304),'reconciled after delayed old GET');await saved();assert.equal(await area.inputValue(),C)
  // New external text (clean), then the same text with different on-disk encoding.
  await writeFile(file,lf(D));const tm=await stamp()
  await wait(async()=>await area.inputValue()===D,'clean auto-refresh');await synced();assert.equal(await stamp(),tm)
  proof.phase='save external LF';await append('signed');await save(E);await saved();assert.deepEqual(await readFile(file),lf(E))
  await writeFile(file,bom(E));await recheck();await synced();assert.equal(await area.inputValue(),E);assert.deepEqual(await readFile(file),bom(E))
  proof.phase='save external BOM';await append(' again');await save(F);await saved();assert.deepEqual(await readFile(file),bom(F))
  await append(' draft');await writeFile(file,bom(A));const ts=await stamp(),before=puts.length
  await b('查看差异').click();await b('采用磁盘版').press('Enter');await synced();assert.deepEqual(await readFile(file),bom(A));assert.equal(await stamp(),ts);assert.equal(puts.length,before)
  // A history entry identical to disk is a genuine server no-op. No new receipt.
  const versions=await history(),pos=versions.findIndex(x=>x.size===bom(A).length);assert.ok(pos>=0);await b('版本历史').click()
  const dlg=p.getByRole('dialog');await dlg.getByRole('group',{name:'版本列表'}).getByRole('button').nth(pos).click()
  await b('恢复此版本').click();let done=response('POST','/restore');await b('确认写入原文件').press('Enter')
  const noopResponse=await checked(done);assert.equal(noopResponse.status(),200);assert.equal(await noopResponse.finished(),null)
  const noop=await noopResponse.json();assert.equal(noop.unchanged,true);await synced()
  assert.deepEqual(await history(),versions);assert.equal(await stamp(),ts);assert.deepEqual(await readFile(file),bom(A))
  console.log('PASS self-save snapshot/304, failed read and delayed 304, clean external text/format-only changes, adoption, no-op restore')
  // Keep the real successful save response in flight. The second case models the
  // documented displaced-candidate operation result: its rev belongs to real
  // external bytes, but the client has only its own submitted text until recheck.
  for(const displaced of [false,true]){
    const prev=await area.inputValue(),suffix=displaced?' second':' first',external=displaced?'# Final outside\n':'# Outside again\n'
    const count=puts.length,gate=deferred(),got=deferred(),expected=prev+suffix,expectedBytes=(displaced?lf:bom)(expected);let replacement
    const row={displaced,phase:'route installed',samples:[],pass:false}
    proof.held.push(row);proof.phase=displaced?'held displaced PUT':'held ordinary PUT'
    const urlMatch=u=>u.pathname===doc+'/content'
    await p.route(urlMatch,tracked(proof.phase,async route=>{
      const req=route.request().postDataJSON();assert.equal(req.text,expected);assert(req.requestId)
      row.requestAt=performance.now();row.requestHash=hash(expected)
      const res=await route.fetch()
      try{
        assert.equal(res.status(),200);const ack=await res.json();assert(ack.baseRev&&!ack.pending)
        row.upstreamStatus=res.status();row.upstreamRev=ack.baseRev;row.upstreamBodyAt=performance.now()
        got.resolve(ack);await gate.promise
        if(aborting){row.cleanupAbort=true;await route.abort();return}
        if(displaced){assert(replacement);await route.fulfill({response:res,json:{...ack,baseRev:replacement}})}
        else await route.fulfill({response:res})
        row.fulfilled=true
      }finally{await res.dispose()}
    }),{times:1});release=gate.resolve
    await append(suffix);done=response('PUT','/content')
    let sampling=true
    const sampler=process.env.QA_SAVE_STATUS_EVIDENCE?(async()=>{
      while(sampling){
        const at=performance.now()
        try{const bytes=await readFile(file);row.samples.push({at,end:performance.now(),hash:hash(bytes)})}
        catch(e){if(e.code!=='ENOENT')throw e;row.samples.push({at,end:performance.now(),exception:'ENOENT'})}
        if(sampling)await new Promise(r=>setTimeout(r,30))
      }
    })():Promise.resolve()
    sampler.catch(()=>{})
    try{
      await p.keyboard.press('Control+KeyS')
      // Wait for REAL server completion while the browser still receives no
      // response. Windows replacement in flight is not a committed witness.
      await checked(Promise.race([got.promise,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error('no upstream held PUT response')),12000);t.unref()})]))
      const actual=await readFile(file)
      assert.deepEqual(actual,expectedBytes,'actual committed bytes before external replacement and while browser response withheld')
      row.firstPhysical={sha:hash(actual),bytes:actual.length}
      assert.equal((await state.innerText()).trim(),'正在保存…')
    }finally{sampling=false;await sampler}
    for(const x of row.samples)if(x.exception)assert(x.at<row.upstreamBodyAt,'name missing after upstream response')
    await writeFile(file,lf(external));const m=await stamp();replacement=(await snap()).baseRev;assert(replacement&&replacement!==row.upstreamRev)
    row.externalRev=replacement;row.externalSha=hash(lf(external))
    release();release=undefined
    const browserResponse=await checked(done);assert.equal(browserResponse.status(),200);assert.equal(await browserResponse.finished(),null)
    const browserAck=await browserResponse.json()
    assert.equal(browserAck.baseRev,displaced?replacement:row.upstreamRev,'real/modeled browser acknowledgement revision')
    row.browserRev=browserAck.baseRev
    await wait(async()=>await area.inputValue()===external,'accepted real external bytes after delayed save');await synced()
    assert.equal(puts.length,count+1);assert.equal(await stamp(),m);assert.deepEqual(await readFile(file),lf(external))
    row.reconciledSha=hash(await readFile(file));row.pass=true
  }
  // An unchanged restore neither creates a receipt nor replaces an earlier valid one.
  // Advance only this disposable page's date; the server, file timestamps and timers are real.
  const chooseOriginal=async()=>{
    const rows=await history(),index=rows.findIndex(row=>row.version===versions[pos].version)
    assert.ok(index>=0);await b('版本历史').click();await dlg.getByRole('group',{name:'版本列表'}).getByRole('button').nth(index).click()
    await b('恢复此版本').click();const done=response('POST','/restore');await b('确认写入原文件').press('Enter')
    const r=await checked(done);assert.equal(r.status(),200);assert.equal(await r.finished(),null);return r.json()
  }
  assert.notEqual((await chooseOriginal()).unchanged,true);const originalReceipt=await saved(),preserved=await stamp()
  assert.deepEqual(await readFile(file),bom(A));await p.clock.setFixedTime(new Date(Date.now()+180000))
  assert.equal((await chooseOriginal()).unchanged,true);assert.equal(await saved(),originalReceipt)
  assert.equal(await stamp(),preserved);assert.deepEqual(await readFile(file),bom(A))
  assert.deepEqual(puts,Array(6).fill(200));assert.deepEqual(restores,[200,200,200]);assert.deepEqual(errors,[])
  assert.deepEqual(proof.routeIssues,[]);assert.deepEqual(proof.external,[])
  proof.putStatuses=puts;proof.restoreStatuses=restores;proof.pass=true
  console.log('PASS late real 200 save acknowledgement plus external disk write; modeled displaced-candidate revision reconciles actual text, exactly one PUT each')
}catch(e){
  aborting=true;primary=safe(e,proof.phase);proof.primary=primary
  throw new Error('save-status primary fixture failure: '+JSON.stringify(primary))
}finally{
  const cleanupIssues=[]
  const cleanupStep=async(label,fn)=>{try{await fn()}catch(e){cleanupIssues.push(safe(e,label))}}
  // Always open any held gate and JOIN the owned interceptors before
  // closing their request context. No Playwright ignoreErrors; explicitly
  // reported route failures fail the test and never hide a primary error.
  release?.()
  await cleanupStep('unregister and wait for page routes',()=>page?.unrouteAll({behavior:'wait'}))
  await cleanupStep('join owned interceptors',async()=>{await Promise.all([...activeRoutes]);assert.equal(activeRoutes.size,0);proof.cleanup.routesJoined=true})
  // An earlier failed cleanup must not prevent the remaining cleanup.
  await cleanupStep('context close',async()=>{await ctx?.close();proof.cleanup.contextClosed=true})
  await cleanupStep('browser close',async()=>{await browser?.close();assert(!browser||!browser.isConnected());proof.cleanup.browserClosed=true})
  await cleanupStep('service close',async()=>{await service?.close();proof.cleanup.serviceClosed=true})
  await cleanupStep('restore fixture cwd',()=>process.chdir(cwd))
  await cleanupStep('release fixture port',async()=>{if(port){assert.equal(await portAt(port),port);proof.cleanup.portReleased=true}})
  await cleanupStep('remove owned fixture',async()=>{
    assert.equal(path.dirname(tmp),path.resolve(tmpdir()));assert.ok(path.basename(tmp).startsWith('LocalMD-save-status-'))
    await rm(tmp,{recursive:true,force:true,maxRetries:3});proof.cleanup.fixtureRemoved=true
  })
  proof.cleanup.issues=cleanupIssues
  if(cleanupIssues.length||proof.routeIssues.length)proof.pass=false
  try{await publish()}catch(e){const issue=safe(e,'write evidence');if(!primary)throw new Error('save-status evidence failure: '+JSON.stringify(issue));console.error('additional evidence failure: '+JSON.stringify(issue))}
  if(!primary&&(cleanupIssues.length||proof.routeIssues.length))throw new Error('save-status route/cleanup failure: '+JSON.stringify(cleanupIssues[0]??proof.routeIssues[0]))
}