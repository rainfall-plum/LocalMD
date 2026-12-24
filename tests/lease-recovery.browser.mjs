// Real local HTTP, disk, isolated Chrome profile. Faults below target only named requests.
// LOCALMD_LEASE_EXPECT=baseline records the old symptoms; normal CI always asserts the fix.
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, readFile, writeFile, rm, stat, access } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-lease-check-')), notes=path.join(dir,'notes'),
  out=process.env.LOCALMD_LEASE_EVIDENCE, baseline=process.env.LOCALMD_LEASE_EXPECT==='baseline',
  cases=['transport','expired','two-tabs','startup','stale','moving','auth','reopen']
const bytes=key=>Buffer.from('\uFEFF# '+key+'\r\n\r\nSOURCE 🧭')
const sha=b=>createHash('sha256').update(b).digest('hex')
const report={baseline,cases:{},http:[],errors:[],cleanup:{},untouched:[]}
const routeLease='**/api/docs/*/lease', button=p=>p.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true}),
  box=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
const editable=async p=>(await box(p).count())===1&&await box(p).isEditable().catch(()=>false)
const code=r=>{try{return r.postDataJSON()?.action}catch{return undefined}}
const gate=()=>{let open;return {wait:new Promise(r=>open=r),open}}
let service,ctx,port,ids
const unblock=[]
const reportFile=async(name,v)=>{if(out)await writeFile(path.join(out,name),JSON.stringify(v,null,2))}
const heat=async()=>{if(process.env.LOCALMD_TEST_HEAT_STOP)await access(process.env.LOCALMD_TEST_HEAT_STOP).then(()=>{throw Error('thermal stop')},e=>assert.equal(e.code,'ENOENT'))}
async function until(check,time=8000){const end=Date.now()+time;do{await heat();if(await check())return true;await sleep(70)}while(Date.now()<end);return false}
const need=async(check,label,time)=>assert.ok(await until(check,time),label)
const seen=(id,act,status,from=0)=>report.http.slice(from).some(x=>x.doc===id&&x.action===act&&x.status===status)
const all=(id,act,from=0)=>report.http.slice(from).filter(x=>x.doc===id&&x.action===act).length
async function bind(p=0){const s=net.createServer();s.listen(p,'127.0.0.1');try{await once(s,'listening');return s.address().port}finally{if(s.listening)await new Promise(r=>s.close(r))}}
async function capture(p,label){
  p.setDefaultTimeout(6000);p.on('pageerror',e=>report.errors.push(e.message))
  p.on('response',r=>{const u=new URL(r.url());if(!u.pathname.startsWith('/api/docs/'))return
    const [, , ,doc,resource]=u.pathname.split('/'), req=r.request()
    report.http.push({tab:label,doc,resource:resource||'snapshot',action:resource==='lease'?code(req):undefined,status:r.status(),method:req.method()})})
  return p
}
const newPage=async label=>capture(await ctx.newPage(),label)
const go=(p,key)=>p.goto(service.origin+'/?doc='+ids[key],{waitUntil:'domcontentloaded'})
async function record(key,obj,ok){report.cases[key]=obj;console.log('CASE',key,JSON.stringify(obj));if(!baseline)assert.ok(ok,key)}
try {
  await mkdir(notes);const stamps={}
  for(const k of cases){const f=path.join(notes,k+'.md');await writeFile(f,bytes(k));stamps[k]=(await stat(f,{bigint:true})).mtimeNs}
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.logging.enabled=cfg.plantuml.enabled=false
  cfg.save.mode='manual';cfg.save.draftDelayMs=150;cfg.ui.mode='sv';cfg.lease={heartbeatSeconds:1,ttlSeconds:4}
  port=cfg.server.port=await bind();assert.notEqual(port,17680);await reportFile('resources.json',{port})
  service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
  ctx=await chromium.launchPersistentContext(path.join(dir,'chrome'),{
    channel:process.env.BROWSER_CHANNEL||'chrome',headless:process.env.LOCALMD_CHROME_HEADFUL!=='1',viewport:null,
    args:['--window-size=1100,780','--renderer-process-limit=2','--disable-background-networking','--disable-gpu','--no-first-run']})
  await ctx.addInitScript(()=>{if(window===top)try{localStorage.setItem('localmd.ui.startup','"blank"')}catch{}})
  await ctx.route(u=>/^https?:/.test(u.protocol)&&u.origin!==service.origin,r=>{report.errors.push('unexpected external request');return r.abort()})
  const p=await capture(ctx.pages()[0],'A'),catalog=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/catalog'&&r.ok())
  const js=p.waitForResponse(r=>/^\/assets\/main-[^/]+\.js$/.test(new URL(r.url()).pathname))
  await p.goto(service.ticket(),{waitUntil:'domcontentloaded'});ids=Object.fromEntries((await (await catalog).json()).docs.map(x=>[x.path.slice(0,-3),x.docId]))
  const asset=await js;report.mainSHA=sha(await asset.body());const fileJS=await readFile(path.join('dist','web',new URL(asset.url()).pathname.slice(1)));assert.equal(report.mainSHA,sha(fileJS))
  if(baseline)assert.equal(report.mainSHA,'5b478ea29b28a5f379b443e6f060478282734d2e8e1bc6f91ce9a0a3280f95dc')
  const cdp=await ctx.newCDPSession(p);report.chrome=(await cdp.send('Browser.getVersion')).product;report.bounds=(await cdp.send('Browser.getWindowForTarget')).bounds
  // A 503 or a temporary file move says nothing about another browser.
  for(const [k,status,reason,detail] of [['transport',503,'TEMP','暂时无法连接'],['moving',423,'FILE_MOVING','正在移动文档，请稍后重试。'],['auth',401,'AUTH','请通过启动脚本打开']]){
    let block=true
    const intercept=r=>block&&code(r.request())==='acquire'?r.fulfill({status,json:{code:reason,message:detail}}):r.continue()
    await p.route(routeLease,intercept);await go(p,k)
    await need(()=>seen(ids[k],'acquire',status),k+' refused');await box(p).waitFor()
    const falseClaim=await button(p).isVisible(),stillReadOnly=!await editable(p),alert=await p.locator('.banner').allTextContents()
    block=false
    let recovered=false
    if(k!=='auth')recovered=await until(()=>editable(p),baseline?1250:5000)
    else {await sleep(1200);assert.equal(all(ids[k],'acquire'),1)}
    await record(k,{falseClaim,stillReadOnly,alert,recovered},!falseClaim&&stillReadOnly&&alert.length>0&&(k==='auth'||recovered))
    await p.unroute(routeLease,intercept)
  }
  // Let the true server clock expire while no renewal reaches it. A local edit
  // is checkpointed but must never be written to the original by recovery.
  await go(p,'expired');await need(()=>editable(p),'initial grant');const text=await box(p).inputValue()+'\nDIRTY-LOCAL'
  await box(p).fill(text);await need(()=>report.http.some(x=>x.doc===ids.expired&&x.resource==='drafts'&&x.method==='PUT'&&x.status===200),'dirty draft')
  const cut=r=>code(r.request())==='renew'?r.fulfill({status:503,json:{code:'TEMP',message:'temporary'}}):r.continue()
  await p.route(routeLease,cut);await need(()=>seen(ids.expired,'renew',503),'offline heartbeat')
  await sleep(4500);await heat();await p.unroute(routeLease,cut)
  await need(()=>seen(ids.expired,'renew',423),'true server expired the lease')
  const recovered=await until(()=>editable(p),baseline?800:4500),draft=(await box(p).inputValue())===text
  await record('expired',{recovered,draft,falseClaim:await button(p).isVisible()},recovered&&draft&&!await button(p).isVisible())
  // B cannot write or displace A until the user explicitly confirms takeover.
  await go(p,'two-tabs');await need(()=>editable(p),'A owns')
  const b=await newPage('B');await go(b,'two-tabs');await button(b).waitFor()
  if(!baseline)await b.frameLocator('iframe.lmd-editor').getByText('当前标签只读：编辑权暂被占用，释放后会自动重新核对。',{exact:true}).waitFor()
  const before=all(ids['two-tabs'],'takeover');assert.equal(before,0);assert.ok(await editable(p));assert.equal(await editable(b),false)
  // Controlled persisted lifecycle (not a claim of browser-cache admission).
  await b.evaluate(()=>{window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))})
  const waiterRestored=await until(()=>button(b).isVisible(),1500)
  await record('persisted-waiter',{waiterRestored},waiterRestored)
  await button(b).click();await b.getByRole('dialog').getByRole('button',{name:'确认接管'}).click()
  await need(()=>editable(b),'explicit takeover');await button(p).waitFor()
  await p.bringToFront();await sleep(1250);await p.evaluate(()=>window.dispatchEvent(new Event('focus')))
  await need(async()=>!await editable(p)&&await editable(b),'only B owns');assert.equal(all(ids['two-tabs'],'takeover'),1)
  const newText='# 专属写入\n\nB 🧭';await b.bringToFront();await box(b).fill(newText);await box(b).press('Control+s')
  await need(()=>report.http.some(x=>x.doc===ids['two-tabs']&&x.resource==='content'&&x.status===200),'winner Ctrl+S')
  assert.deepEqual(await readFile(path.join(notes,'two-tabs.md')),Buffer.from('\uFEFF'+newText.replaceAll('\n','\r\n')))
  await record('two-tabs',{confirmedTakeovers:1,oldOwnerReadOnly:!await editable(p),winnerWroteExactBytes:true},true)
  await b.close();await p.bringToFront()
  // Hold a real post-grant snapshot while reloading the *same* page. Browser
  // lifecycle teardown must also work before initial workspace initialization ends.
  const g=gate(),entered=gate();unblock.push(g.open);let first=true
  const delayGet=async r=>{if(first&&r.request().method()==='GET'&&r.request().headers()['if-none-match']){
    first=false;const resp=await r.fetch();entered.open();await g.wait;await r.fulfill({response:resp}).catch(()=>{})
  }else await r.continue().catch(()=>{})}
  await p.route('**/api/docs/'+ids.startup,delayGet);await go(p,'startup')
  await Promise.race([entered.wait,sleep(7000).then(()=>{throw Error('post-grant snapshot not reached')})]);const mark=report.http.length
  await p.reload({waitUntil:'domcontentloaded'});g.open()
  await need(()=>report.http.slice(mark).some(x=>x.doc===ids.startup&&x.action==='acquire'),'replacement page acquired or got a real refusal')
  const nextEditable=await until(()=>editable(p),baseline?5500:7000),busy=seen(ids.startup,'acquire',423,mark),
    released=seen(ids.startup,'release',200,mark)
  await record('startup',{nextEditable,busy,releaseResponseObserved:released},nextEditable&&!all(ids.startup,'takeover'))
  await p.unroute('**/api/docs/'+ids.startup,delayGet)
  // Close and reopen a clean document inside the SAME browser page while its
  // release is delayed. A late old release must not destroy a newer grant.
  await go(p,'reopen');await need(()=>editable(p),'internal open')
  const rel=gate(),relSeen=gate();unblock.push(rel.open)
  const holdRelease=async route=>{
    if(code(route.request())==='release'){relSeen.open();await rel.wait}
    await route.continue().catch(()=>{})
  }
  await p.route('**/api/docs/'+ids.reopen+'/lease',holdRelease)
  await p.locator('.breadcrumb .path-copy-button').focus();await p.keyboard.press('Alt+w')
  await p.getByRole('button',{name:'重新打开已关闭标签'}).waitFor()
  await Promise.race([relSeen.wait,sleep(6000).then(()=>{throw Error('internal release was not sent')})])
  const reopenedAt=report.http.length
  await p.getByRole('button',{name:'重新打开已关闭标签'}).click()
  // A close now remembers its exact release acknowledgement. Reopening must
  // not acquire prematurely, because the old owner is still genuinely held.
  // Keep the historical baseline mode only for reproduction on old builds.
  if(baseline) await need(()=>report.http.slice(reopenedAt).some(x=>x.doc===ids.reopen&&x.action==='acquire'),'reopened ordinary request')
  else {
    await box(p).waitFor();await sleep(250)
    assert.equal(all(ids.reopen,'acquire',reopenedAt),0,'new generation must await exact release')
  }
  rel.open();await need(()=>seen(ids.reopen,'release',200,reopenedAt),'old release accepted')
  await need(()=>seen(ids.reopen,'acquire',200,reopenedAt),'reopened ordinary grant')
  if(!baseline)assert.equal(seen(ids.reopen,'acquire',423,reopenedAt),false,'no false occupied warning')
  // Wait until at least one new-generation heartbeat succeeds after the release.
  const across=await until(()=>seen(ids.reopen,'renew',200,reopenedAt)&&editable(p),baseline?5900:9500)
  await record('reopen',{editableAfterDelayedRelease:across,foreignWarningObserved:seen(ids.reopen,'acquire',423,reopenedAt)},across&&!all(ids.reopen,'takeover'))
  await p.unroute('**/api/docs/'+ids.reopen+'/lease',holdRelease)
  // A killed/frozen page may never send its release. Model only that dropped
  // release, then use a real new page and real 423/TTL, not mocked grants.
  await go(p,'stale');await need(()=>editable(p),'stale owner')
  const drop=r=>code(r.request())==='release'?r.abort():r.continue()
  await ctx.route(routeLease,drop)
  const standby=await newPage('replacement');await go(standby,'stale');await button(standby).waitFor()
  await p.close();await standby.bringToFront()
  const freed=await until(()=>editable(standby),baseline?5400:9600)
  await record('stale',{initialBusy:true,freedWithoutTakeover:freed,ordinaryCalls:all(ids.stale,'acquire')},freed&&!all(ids.stale,'takeover'))
  await ctx.unroute(routeLease,drop)
  for(const k of cases.filter(k=>k!=='two-tabs')){const f=path.join(notes,k+'.md');assert.deepEqual(await readFile(f),bytes(k));assert.equal((await stat(f,{bigint:true})).mtimeNs,stamps[k]);report.untouched.push({key:k,sha:sha(bytes(k))})}
  assert.equal(report.http.filter(x=>x.resource==='content'&&x.method==='PUT').length,1)
  assert.deepEqual(report.errors,[])
} finally {
  for(const u of unblock)u()
  if(ctx){report.cleanup.before=ctx.pages().length;for(const p of ctx.pages())await p.close({runBeforeUnload:false}).catch(()=>{});report.cleanup.after=ctx.pages().length;await ctx.close()}
  if(service)await service.close()
  if(port)report.cleanup.portReleased=await bind(port)===port
  assert.equal(path.dirname(dir),tmpdir());assert.ok(path.basename(dir).startsWith('LocalMD-lease-check-'))
  await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:250});report.cleanup.removedFixture=true
  await reportFile('result.json',report)
}
console.log('PASS verified real lease boundaries',report.cases)
