// Focused real Windows ACL + loopback Chrome regression, using only synthetic files.
// Run after build, as a single case; never launches the installed owner profile.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {createVisitorRoutes} from '../dist/server/lan-server.js'
import {loadConfig} from '../dist/server/config.js'
import {openWindowsBrowserGrants,windowsOwnerSid,BROWSER_GRANT_TTL,BROWSER_GRANT_LIMIT,openBrowserGrants} from '../dist/server/browser-grants.js'

assert.equal(process.platform,'win32')
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-owner-session-resume-'))
const result={passed:[],failureStage:'initial',cleanup:false}
let svc,browser,visitor,attackServer
const mark=name=>{result.passed.push(name);console.log('PASS '+name)}
const stage=name=>{result.failureStage=name}
const owner=windowsOwnerSid()
const icacls=path.join(process.env.SystemRoot,'System32','icacls.exe')
const privateFolder=async dir=>{
  await fs.mkdir(dir)
  execFileSync(icacls,[dir,'/inheritance:r','/grant:r','*'+owner+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],{windowsHide:true,stdio:'ignore'})
}
const randomSid=()=>randomBytes(32).toString('base64url')
const fileList=async dir=>(await fs.readdir(dir)).filter(n=>/^browser-grants-[0-9a-f]{64}\.json$/.test(n))
const primary='# Owner restart fixture\n\nOriginal body.\n',suffix='LOCAL_DIRTY_SENTINEL'
const unchanged=async file=>assert.equal(await fs.readFile(file,'utf8'),primary)
const newFile=async (dir,before)=>{
  const added=(await fileList(dir)).filter(n=>!before.includes(n))
  assert.equal(added.length,1)
  return path.join(dir,added[0])
}
try{
  stage('bounded memory store / expiry / malformed write')
  let clock=1700000000000,raw
  const disk={read:()=>raw,write:value=>{raw=value}}
  const scope='a'.repeat(64),sid=randomSid()
  let grants=openBrowserGrants(disk,scope,()=>clock)
  assert.ok(grants);assert.equal(grants.restore(sid),false);assert.ok(grants.remember(sid))
  assert.ok(!raw.includes(sid),'raw SID must not be persisted')
  const original=raw
  clock+=1000
  grants=openBrowserGrants(disk,scope,()=>clock)
  assert.ok(grants?.restore(sid));assert.equal(raw,original,'empty-ticket lookup must not extend deadline')
  clock=1700000000000+BROWSER_GRANT_TTL
  assert.equal(grants.restore(sid),false)
  assert.equal(JSON.parse(raw).grants.length,0)
  raw='{malformed'
  grants=openBrowserGrants(disk,scope,()=>clock)
  assert.ok(grants);assert.equal(grants.restore(sid),false)
  assert.ok(grants.remember(randomSid()),'explicit launcher can repair a readable damaged file')
  for(let i=0;i<BROWSER_GRANT_LIMIT+3;i++){clock++;assert.ok(grants.remember(randomSid()))}
  assert.equal(JSON.parse(raw).grants.length,BROWSER_GRANT_LIMIT)
  assert.ok(grants.revoke())
  assert.equal(JSON.parse(raw).grants.length,0)
  assert.equal(openBrowserGrants({read(){throw Error('unreadable')},write(){throw Error('forbidden')}},scope),undefined)
  mark('fixed TTL, no SID, no silent renewal, bounded records, malformed and unreadable fail closed, all revoke')
  stage('private ACL and actual stored grant failure boundaries')
  const appData=path.join(temp,'profile'),runtime=path.join(appData,'runtime')
  await privateFolder(appData);await privateFolder(runtime)
  let existing=await fileList(runtime)
  const compromised='fixture-unsafe-acl',badSid=randomSid()
  const unsafe=openWindowsBrowserGrants(runtime,compromised)
  assert.ok(unsafe,'private owner-only test directory must be supported');assert.ok(unsafe.remember(badSid))
  const badPath=await newFile(runtime,existing)
  // Deliberately grant read access to Everyone ONLY on this synthetic file.
  execFileSync(icacls,[badPath,'/grant:r','*S-1-1-0:(R)'],{windowsHide:true,stdio:'ignore'})
  assert.equal(openWindowsBrowserGrants(runtime,compromised),undefined,'insecure existing ACL must not restore')
  existing=await fileList(runtime)
  const corruptScope='fixture-corrupt-grant',corruptSid=randomSid()
  const cleanGrants=openWindowsBrowserGrants(runtime,corruptScope)
  assert.ok(cleanGrants);assert.ok(cleanGrants.remember(corruptSid))
  const corrupt=await newFile(runtime,existing)
  await fs.writeFile(corrupt,'{corrupt')
  const recovered=openWindowsBrowserGrants(runtime,corruptScope)
  assert.ok(recovered);assert.equal(recovered.restore(corruptSid),false)
  assert.ok(recovered.remember(randomSid()));assert.equal(recovered.restore(corruptSid),false)
  mark('actual owner-only Windows directory accepted; non-owner ACL denied; corrupt file cannot restore')
  stage('synthetic service + official ticket')
  const notes=path.join(temp,'notes');await fs.mkdir(notes)
  const file=path.join(notes,'QA.md'),aux=path.join(notes,'SecondFixture.md')
  await fs.writeFile(aux,'# Auxiliary fixture\n');await fs.utimes(aux,1700000000,1700000000)
  await fs.writeFile(file,primary)
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  cfg.storage.stateDir=path.join(temp,'state');cfg.storage.imageDir=path.join(temp,'images')
  cfg.plantuml.enabled=false;cfg.ui.mode='sv';cfg.save.mode='manual'
  cfg.save.draftDelayMs=300000;cfg.save.draftMaxWaitMs=300000
  const reserve=net.createServer()
  await new Promise((resolve,reject)=>reserve.once('error',reject).listen(0,'127.0.0.1',resolve))
  cfg.server.port=reserve.address().port;await new Promise(resolve=>reserve.close(resolve))
  const origin='http://127.0.0.1:'+cfg.server.port
  const profile='fixture-owner-'+origin
  existing=await fileList(runtime)
  async function boot(){
    const store=openWindowsBrowserGrants(runtime,profile)
    assert.ok(store,'same private fixture profile must load')
    svc=await createServer(cfg,undefined,undefined,store)
    await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
  }
  await boot()
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-component-update','--disable-sync']})
  const external=[],errors=[]
  const context=async()=>{
    const ctx=await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block'})
    await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==origin,r=>{external.push(new URL(r.request().url()).hostname);return r.abort()})
    return ctx
  }
  const ctx=await context()
  const pageIn=async ctx=>{const page=await ctx.newPage();page.setDefaultTimeout(18000);page.on('pageerror',e=>errors.push(e.name));return page}
  const page=await pageIn(ctx)
  const area=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv')
  const launch=svc.ticket()
  await page.goto(launch);await area(page).waitFor()
  assert.equal(await area(page).inputValue(),primary)
  const cookies=await ctx.cookies(origin),cookie=cookies.find(c=>c.name==='localmd_'+cfg.server.port)
  assert.ok(cookie&&cookie.httpOnly&&cookie.sameSite==='Strict'&&cookie.expires===-1,'must remain a browser session cookie')
  const headers={host:'127.0.0.1:'+cfg.server.port,origin,cookie:cookie.name+'='+cookie.value}
  const request=async(method,url,payload,extra={})=>svc.app.inject({method,url,headers:{...headers,...extra},...(payload===undefined?{}:{payload})})
  const first=await request('POST','/api/session',{ticket:''})
  assert.equal(first.statusCode,200)
  const auth1=first.json()
  assert.equal((await request('POST','/api/session',{ticket:launch.split('#')[1]})).statusCode,401,'ticket reusable')
  const stored=await newFile(runtime,existing),storedRaw=await fs.readFile(stored,'utf8')
  assert.ok(!storedRaw.includes(cookie.value)&&!storedRaw.includes(auth1.csrf)&&!storedRaw.includes(launch.split('#')[1]),'bearer, CSRF or ticket leaked to grant file')
  assert.equal(JSON.parse(storedRaw).grants.length,1)
  assert.equal(openWindowsBrowserGrants(runtime,profile+'-other')?.restore(cookie.value),false)
  const docs=(await request('GET','/api/catalog')).json().docs
  const aid=docs.find(d=>d.path==='SecondFixture.md').docId
  const auxLease=(await request('POST','/api/docs/'+aid+'/lease',{action:'acquire',tabId:'aux-fixture'},{'x-csrf-token':auth1.csrf})).json()
  assert.ok(auxLease.token)
  mark('real launcher once, session-only HttpOnly/Strict cookie, no persisted credential, same-profile grant only')
  stage('dirty and clean existing pages across actual server recreation')
  const writes=[]
  page.on('request',req=>{const url=new URL(req.url());if(url.origin===origin&&url.pathname.startsWith('/api/docs/')&&['PUT','DELETE'].includes(req.method()))writes.push(req.method())})
  // Establish and prove the real dirty owner before opening a competing
  // clean tab. Fill the actual editable SV textarea, never a mock host state.
  await area(page).fill(primary+suffix)
  assert.equal(await area(page).inputValue(),primary+suffix)
  await page.locator('.document-character-count').filter({hasText:(primary+suffix).length.toLocaleString('zh-CN')+' 字符'}).waitFor()
  const clean=await pageIn(ctx);await clean.goto(origin);await area(clean).waitFor()
  assert.equal(await area(clean).inputValue(),primary)
  assert.equal(await area(page).inputValue(),primary+suffix)
  const writeFloor=writes.length
  await svc.close();svc=undefined
  // Reopen the disk-backed store and create a fresh server object: no prior
  // Map of active sessions, CSRF, leases, SSE or tickets can survive it.
  const store2=openWindowsBrowserGrants(runtime,profile);assert.ok(store2?.restore(cookie.value))
  svc=await createServer(cfg,undefined,undefined,store2)
  assert.equal((await request('GET','/api/catalog')).statusCode,401)
  await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
  const reconnectMessage='服务已重新启动或浏览器会话已更新'
  await page.getByRole('status').filter({hasText:reconnectMessage}).waitFor({timeout:25000})
  await clean.getByRole('status').filter({hasText:reconnectMessage}).waitFor({timeout:25000})
  assert.equal(await area(page).inputValue(),primary+suffix)
  await page.getByRole('button',{name:'重新连接',exact:true}).click()
  await page.getByText('本页还有未保存或未完成的编辑。已保留当前文字，请先复制需要的内容；不要刷新或关闭本页。',{exact:true}).waitFor()
  assert.equal(await area(page).inputValue(),primary+suffix)
  assert.equal(writes.length,writeFloor,'dirty old page must not replay content/draft writes')
  await unchanged(file)
  // The clean page can resume via an explicit safe reload; no new ticket.
  await Promise.all([clean.waitForNavigation({waitUntil:'domcontentloaded'}),clean.getByRole('button',{name:'重新连接',exact:true}).click()])
  await area(clean).waitFor();assert.equal(await area(clean).inputValue(),primary)
  assert.equal(new URL(clean.url()).hash,'')
  const fresh=await pageIn(ctx);await fresh.goto(origin);await area(fresh).waitFor();assert.equal(await area(fresh).inputValue(),primary)
  assert.equal(writes.length,writeFloor)
  mark('same original browser resumes after restart without ticket, clean old page reconnects, dirty old page remains exact and does not replay writes')
  stage('fresh local context direct access, fresh CSRF/lease, LAN boundary and revoke')
  const other=await context(),otherPage=await pageIn(other)
  assert.equal((await other.request.get(origin+'/api/catalog')).status(),401)
  await otherPage.goto(origin);await area(otherPage).waitFor();assert.equal(await area(otherPage).inputValue(),primary)
  const otherCookie=(await other.cookies(origin)).find(c=>c.name===cookie.name)
  assert.ok(otherCookie?.httpOnly&&otherCookie.sameSite==='Strict'&&otherCookie.expires===-1)
  assert.notEqual(otherCookie.value,cookie.value)
  const otherAuth=await otherPage.evaluate(async()=>await (await fetch('/api/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({resumeOnly:true})})).json())
  const unauthProbe=await fetch(origin+'/api/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{"resumeOnly":true}'})
  assert.equal(unauthProbe.status,401);assert.equal(unauthProbe.headers.get('set-cookie'),null)
  const forgedSid=randomSid()
  const native=await fetch(origin+'/api/session',{method:'POST',headers:{origin,'content-type':'application/json',cookie:cookie.name+'='+forgedSid},body:'{}'})
  assert.equal(native.status,200);const nativeAuth=await native.json(),nativeCookie=native.headers.get('set-cookie').split(';')[0]
  assert.ok(nativeAuth.csrf&&nativeCookie);assert.notEqual(nativeAuth.csrf,otherAuth.csrf)
  assert.notEqual(nativeCookie,cookie.name+'='+forgedSid,'user-provided SID must never be installed')
  const remote=await svc.app.inject({method:'POST',url:'/api/session',headers:{host:headers.host,origin},remoteAddress:'192.0.2.10',payload:{}})
  assert.equal(remote.statusCode,403);assert.equal(remote.headers['set-cookie'],undefined)
  assert.equal((await fetch(origin+'/api/session',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,403)
  const freshCatalog=await fetch(origin+'/api/catalog',{headers:{cookie:nativeCookie}});assert.equal(freshCatalog.status,200)
  const newSession=await request('POST','/api/session',{ticket:''})
  assert.equal(newSession.statusCode,200);const auth2=newSession.json()
  assert.ok(auth2.csrf!==auth1.csrf&&auth2.instanceId!==auth1.instanceId,'per-process identity and CSRF must rotate')
  assert.notEqual(otherAuth.csrf,auth2.csrf);assert.equal(otherAuth.instanceId,auth2.instanceId)
  assert.equal(JSON.parse(await fs.readFile(stored,'utf8')).grants.length,1,'ordinary bootstrap must not create a durable grant')
  assert.equal((await request('POST','/api/session',{ticket:''})).json().csrf,auth2.csrf,'same-session concurrent reconnect must not rotate CSRF')
  assert.equal((await request('POST','/api/session/revoke',{all:false},{'x-csrf-token':auth1.csrf})).statusCode,403)
  assert.equal((await request('POST','/api/session',{ticket:''},{origin:'http://example.invalid'})).statusCode,403)
  for(const site of ['cross-site','same-site']){
    assert.equal((await request('POST','/api/session',{ticket:''},{'sec-fetch-site':site})).statusCode,403)
    assert.equal((await request('GET','/api/catalog',undefined,{'sec-fetch-site':site})).statusCode,403)
  }
  const rejected=await fetch(origin+'/api/session',{method:'POST',headers:{origin:'http://example.invalid','content-type':'application/json'},body:'{}'})
  assert.equal(rejected.status,403);assert.equal(rejected.headers.get('set-cookie'),null)
  // A real browser on a different local origin has no owner API access even
  // when using the same host's existing cookie. Native HTTP checks above also
  // verify that absence of Origin cannot bypass the Fetch Metadata guard.
  attackServer=http.createServer((_req,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><title>Different origin fixture</title>'))
  await new Promise((resolve,reject)=>attackServer.once('error',reject).listen(0,'127.0.0.1',resolve))
  const hostile=await browser.newContext({serviceWorkers:'block'}),hostilePage=await hostile.newPage()
  await hostile.addCookies([otherCookie]);await hostilePage.goto('http://127.0.0.1:'+attackServer.address().port+'/attacker')
  const observed=[];hostilePage.on('response',r=>{if(r.url()===origin+'/api/catalog')observed.push(r.status())})
  const readable=await hostilePage.evaluate(url=>fetch(url,{credentials:'include'}).then(r=>r.ok).catch(()=>false),origin+'/api/catalog')
  assert.equal(readable,false);assert.ok(observed.every(status=>status===403));await hostile.close()
  assert.equal((await request('GET','/api/catalog',undefined,{host:'example.invalid'})).statusCode,403)
  assert.equal((await request('POST','/api/docs/'+aid+'/lease',{action:'renew',tabId:'aux-fixture',token:auxLease.token},{'x-csrf-token':auth2.csrf})).statusCode,423)
  visitor=await createVisitorRoutes({files:{},policy:{read(){throw Error('owner route must not touch visitor policy')}}})
  const lanPost=await visitor.inject({method:'POST',url:'/api/session',headers:headers,payload:{ticket:''}})
  assert.equal(lanPost.statusCode,405);assert.equal(lanPost.headers['set-cookie'],undefined)
  assert.equal((await visitor.inject({method:'GET',url:'/api/catalog',headers:headers})).statusCode,404)
  assert.equal((await request('POST','/api/session/revoke',{all:false},{'x-csrf-token':auth2.csrf})).statusCode,200)
  assert.equal((await request('GET','/api/catalog')).statusCode,401)
  const passive=await request('POST','/api/session',{resumeOnly:true});assert.equal(passive.statusCode,401);assert.equal(passive.headers['set-cookie'],undefined)
  const replacement=await request('POST','/api/session',{ticket:''});assert.equal(replacement.statusCode,200)
  const replacementCookie=String(replacement.headers['set-cookie']).split(';')[0]
  assert.notEqual(replacementCookie,headers.cookie);assert.notEqual(replacement.json().csrf,auth2.csrf)
  assert.equal((await request('POST','/api/session',{resumeOnly:true})).statusCode,401,'old revoked SID is never restored')
  assert.equal(openWindowsBrowserGrants(runtime,profile)?.restore(cookie.value),false,'persistent grant revocation must survive reboot')
  await unchanged(file);assert.equal(writes.length,writeFloor)
  assert.deepEqual(external,[]);assert.deepEqual(errors,[])
  mark('independent direct local profile and native program, cross-origin/Host denial, new CSRF and instance, old CSRF/lease refused, LAN owner access blocked, revoke and original bytes exact')
  result.failureStage=null
}finally{
  await visitor?.close()
  await browser?.close()
  if(attackServer)await new Promise(resolve=>attackServer.close(resolve))
  await svc?.close()
  const resolved=path.resolve(temp)
  if(path.dirname(resolved)!==path.resolve(os.tmpdir())||!path.basename(resolved).startsWith('LocalMD-owner-session-resume-'))throw Error('Unsafe fixture cleanup')
  await fs.rm(resolved,{recursive:true,force:true,maxRetries:4})
  result.cleanup=true
  if(process.env.QA_AUTH_EVIDENCE)await fs.writeFile(process.env.QA_AUTH_EVIDENCE,JSON.stringify(result,null,2),{flag:'wx'})
  console.log(JSON.stringify(result))
}
