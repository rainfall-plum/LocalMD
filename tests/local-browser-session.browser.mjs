// Real installed browser and no-ticket restart smoke; one browser at a time, disposable data.
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
import {chromium,firefox} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const requested=process.argv[2]??'chrome',temp=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-loopback-smoke-'))
const original='# Browser fixture\n\nOriginal local content.\n',dirty=original+'DIRTY_ONLY_LOCAL'
let svc,browser
try{
  const notes=path.join(temp,'notes');await fs.mkdir(notes);const note=path.join(notes,'Example.md');await fs.writeFile(note,original)
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}];cfg.storage.stateDir=path.join(temp,'state');cfg.storage.imageDir=path.join(temp,'images')
  cfg.plantuml.enabled=false;cfg.ui.mode='sv';cfg.save.mode='manual';cfg.save.draftDelayMs=300000;cfg.save.draftMaxWaitMs=300000
  const reserve=net.createServer()
  await new Promise((r,j)=>reserve.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=reserve.address().port;await new Promise(r=>reserve.close(r))
  const origin='http://127.0.0.1:'+cfg.server.port
  async function boot(){svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})}
  await boot()
  if(requested==='firefox'){
    const driver=process.env.QA_FIREFOX_DRIVER?createRequire(import.meta.url)(process.env.QA_FIREFOX_DRIVER).firefox:firefox
    const executablePath=process.env.QA_FIREFOX_EXECUTABLE||driver.executablePath()
    if(!existsSync(executablePath)){console.log('SKIP Firefox: no compatible Playwright binary installed');process.exitCode=2;throw Error('Firefox binary unavailable')}
    browser=await driver.launch({headless:true,executablePath})
  }else browser=await chromium.launch({channel:requested==='edge'?'msedge':'chrome',headless:true,args:['--disable-background-networking','--disable-component-update','--disable-sync']})
  const ctx=await browser.newContext({serviceWorkers:'block'}), errors=[], external=[]
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==origin,r=>{external.push(new URL(r.request().url()).hostname);return r.abort()})
  const newPage=async()=>{const p=await ctx.newPage();p.setDefaultTimeout(20000);p.on('pageerror',e=>errors.push(e.message));return p}
  const area=p=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv')
  const cookieName='localmd_'+cfg.server.port
  const sid=async()=> (await ctx.cookies(origin)).find(c=>c.name===cookieName)?.value
  assert.equal((await ctx.request.get(origin+'/api/catalog')).status(),401)
  const p=await newPage();await p.goto(origin);await area(p).waitFor();assert.equal(await area(p).inputValue(),original)
  const oldSid=await sid();assert.ok(oldSid);assert.equal(new URL(p.url()).hash,'')
  console.log('PASS '+requested+' '+browser.version()+': first visit without ticket opens exact document')
  // An invalid legacy launch URL cannot grant authority itself; localhost
  // frontend retries using the normal bootstrap after the explicit rejection.
  const staleContext=await browser.newContext({serviceWorkers:'block'}),stale=await staleContext.newPage()
  await stale.goto(origin+'/#expired-legacy-fixture');await area(stale).waitFor()
  assert.equal(new URL(stale.url()).hash,'');assert.equal(await area(stale).inputValue(),original);await staleContext.close()
  console.log('PASS '+requested+': expired launcher URL does not block local startup')
  if(requested==='chrome'){
    await area(p).fill(dirty);assert.equal(await area(p).inputValue(),dirty)
    const clean=await newPage();await clean.goto(origin);await area(clean).waitFor();assert.equal(await area(clean).inputValue(),original)
    const writes=[];p.on('request',r=>{if(/\/api\/docs\//.test(r.url())&&['PUT','DELETE'].includes(r.method()))writes.push(r.method())})
    await svc.close();svc=undefined;await boot()
    const passive=await fetch(origin+'/api/session',{method:'POST',headers:{origin,'content-type':'application/json',cookie:cookieName+'='+oldSid},body:'{"resumeOnly":true}'})
    assert.equal(passive.status,401);assert.equal(passive.headers.get('set-cookie'),null)
    const expired=page=>page.getByRole('status').filter({hasText:'当前会话已失效'})
    await expired(p).waitFor({timeout:30000});await expired(clean).waitFor({timeout:30000})
    assert.equal(await sid(),oldSid,'passive probes never mint replacement cookies')
    await p.getByRole('button',{name:'重新连接',exact:true}).click()
    await p.getByText('本页还有未保存或未完成的编辑。已保留当前文字，请先复制需要的内容；不要刷新或关闭本页。',{exact:true}).waitFor()
    await Promise.all([clean.waitForNavigation({waitUntil:'domcontentloaded'}),clean.getByRole('button',{name:'重新连接',exact:true}).click()])
    await area(clean).waitFor();assert.notEqual(await sid(),oldSid);assert.equal(await area(clean).inputValue(),original)
    assert.equal(await area(p).inputValue(),dirty);assert.deepEqual(writes,[]);assert.equal(await fs.readFile(note,'utf8'),original)
    console.log('PASS chrome: no-ticket session restart, passive 401, clean reload, dirty text and disk preserved')
  }
  assert.deepEqual(errors,[]);assert.deepEqual(external,[])
}finally{
  await browser?.close();await svc?.close()
  assert.equal(path.dirname(path.resolve(temp)),path.resolve(os.tmpdir()))
  assert.ok(path.basename(temp).startsWith('LocalMD-loopback-smoke-'))
  await fs.rm(temp,{recursive:true,force:true,maxRetries:4})
}
