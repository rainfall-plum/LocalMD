// Run after npm run build from the repository root. Creates only synthetic documents.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {cp, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import net from 'node:net'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
const repo=process.cwd(), stage=path.resolve(process.env.LOCALMD_STAGED_ROOT||repo)
const {loadConfig}=await import(pathToFileURL(path.join(stage,'dist/server/config.js')).href)
const {createServer}=await import(pathToFileURL(path.join(stage,'dist/server/server.js')).href)
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-template-ui-'))
const fixture=path.join(dir,'notes'), source=path.resolve('templates/zh-CN')
let browser, server
try {
  await cp(source,fixture,{recursive:true})
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'templates',path:fixture,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  cfg.plantuml.enabled=false
  const probe=net.createServer(), lanProbe=net.createServer()
  const listen=p=>new Promise((resolve,reject)=>p.once('error',reject).listen(0,'127.0.0.1',resolve))
  const close=p=>p.listening?new Promise(resolve=>p.close(resolve)):Promise.resolve()
  try{
    await listen(probe); await listen(lanProbe)
    cfg.server.port=probe.address().port
    cfg.lan={host:'192.0.2.1',port:lanProbe.address().port,sharesFile:path.join(dir,'shares.yaml')}
    assert.notEqual(cfg.server.port,cfg.lan.port)
  }finally{await Promise.all([close(probe),close(lanProbe)])}
  await writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
  process.chdir(stage)
  server=await createServer(cfg)
  await server.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  const origin='http://127.0.0.1:'+cfg.server.port
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
  const page=await browser.newPage({viewport:{width:1366,height:768},serviceWorkers:'block'}), errors=[], failed=[]
  const external=[]
  await page.context().route('**/*',r=>{
    const u=new URL(r.request().url())
    if(u.origin===origin||u.protocol==='data:'||(u.protocol==='blob:'&&u.origin==='null'))return r.continue()
    external.push({origin:u.origin,path:u.pathname})
    return r.abort('blockedbyclient')
  })
  const puts=[], isContent=req=>{
    const u=new URL(req.url())
    return req.method()==='PUT'&&u.origin===origin&&u.pathname.endsWith('/content')
  }
  page.on('request',req=>{if(isContent(req)) puts.push(req)})
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('response',res=>{ if(res.status()>=400) failed.push({status:res.status(),path:new URL(res.url()).pathname}) })
  // The actual page exchanges its one-shot launch ticket asynchronously.
  // Navigation load alone does not mean the session cookie is established.
  // Observe the application's own first authenticated catalogue fetch rather
  // than racing it with a separate APIRequestContext read or retrying 401.
  const [catalog]=await Promise.all([
    page.waitForResponse(r=>{
      const u=new URL(r.url())
      return u.origin===origin&&u.pathname==='/api/catalog'&&r.request().method()==='GET'&&r.request().frame()===page.mainFrame()
    }),
    page.goto(server.ticket())
  ])
  assert.equal(catalog.status(),200)
  assert.equal(await catalog.finished(),null)
  const docs=(await catalog.json()).docs
  const frame=page.frameLocator('iframe')
  const files=(await readdir(source)).filter(f=>f.endsWith('.md')).sort()
  assert.equal(files.length,11)
  assert.equal(docs.length,11)
  assert.equal(new Set(docs.map(d=>d.docId)).size,11)
  const saved=[]
  const readAPI=async(id,text,rev)=>{
    const response=await page.request.get(origin+'/api/docs/'+encodeURIComponent(id))
    try{
      assert.equal(response.status(),200)
      const doc=await response.json()
      assert.equal(doc.text,text,'exact canonical target source')
      assert(!doc.truncated)
      if(rev!==undefined)assert.equal(doc.baseRev,rev,'confirmed server revision')
      return doc.baseRev
    }finally{await response.dispose()}
  }
  async function openTemplate(f,expected,screenshot=false) {
    await page.keyboard.press('Control+k')
    const box=page.getByRole('combobox',{name:'搜索文件'})
    await box.fill(f)
    await page.getByRole('option').first().waitFor()
    await box.press('Enter')
    await page.waitForFunction(title=>document.title===title,f.slice(0,-3))
    if(screenshot && f.startsWith('01-') && process.env.LOCALMD_TEMPLATE_SCREENSHOT){
      await frame.locator('h1:visible').first().waitFor()
      await page.screenshot({path:process.env.LOCALMD_TEMPLATE_SCREENSHOT,animations:'disabled'})
    }
    const body=frame.locator('textarea.vditor-sv')
    if (!await body.isVisible()) await page.getByRole('button',{name:'分屏预览',exact:true}).click()
    await body.waitFor()
    await frame.locator('textarea.vditor-sv').evaluate((el,expected)=>new Promise((resolve,reject)=>{
      const deadline=Date.now()+7000
      const tick=()=>{if(el.value===expected)return resolve(true);if(Date.now()>=deadline)return reject(Error('模板未载入'));setTimeout(tick,50)}
      tick()
    }),expected)
    return body
  }
  for(const f of files){
    const original=await readFile(path.join(source,f),'utf8')
    const body=await openTemplate(f,original,true)
    const doc=docs.find(d=>d.rootId==='templates'&&d.path===f)
    assert(doc,'exact fixture document identity')
    const id=doc.docId, file=path.join(fixture,f)
    const baseRev=await readAPI(id,original)
    assert.deepEqual(await readFile(file),Buffer.from(original))
    const edited=original+'\n此行只存在于隔离验收副本。\n'
    const contentPath='/api/docs/'+encodeURIComponent(id)+'/content', before=puts.length
    // File.ReplaceW can transiently displace the original path before the
    // save completes. A timed disk poll is not a confirmed save receipt.
    const [response]=await Promise.all([
      page.waitForResponse(r=>isContent(r.request())&&new URL(r.url()).pathname===contentPath,{timeout:8000}),
      (async()=>{await body.fill(edited);await body.press('Control+s')})()
    ])
    assert.equal(response.status(),200)
    const request=response.request().postDataJSON()
    assert.equal(request.text,edited)
    assert.equal(request.baseRev,baseRev)
    assert(request.requestId,'actual content PUT request identity')
    assert.equal(puts.length,before+1,'exactly one original content PUT')
    assert.equal(new URL(puts.at(-1).url()).pathname,contentPath)
    assert.equal(puts.at(-1).postDataJSON().requestId,request.requestId)
    assert.equal(await response.finished(),null)
    const result=await response.json()
    assert(result.baseRev&&!result.pending,'confirmed original revision, not pending')
    assert.notEqual(result.baseRev,baseRev)
    // FIRST physical read after receipt; no retry on ENOENT or wrong bytes.
    assert.deepEqual(await readFile(file),Buffer.from(edited),f+' did not save exactly')
    await readAPI(id,edited,result.baseRev)
    saved.push({f,id,edited,rev:result.baseRev})
  }
  assert.equal(puts.length,11,'one content PUT per template')
  for(const {f,id,edited,rev} of saved){
    await openTemplate(f,edited)
    await readAPI(id,edited,rev)
    assert.deepEqual(await readFile(path.join(fixture,f)),Buffer.from(edited))
  }
  assert.equal(saved.length,11)
  assert.equal(puts.length,11,'reopening must not save')
  assert.deepEqual(external,[],'unexpected external request')
  console.log('Unexpected external requests: '+external.length)
  assert.deepEqual(errors,[])
  assert.deepEqual(failed.filter(r=>r.status!==503 || r.path!=='/api/plantuml'),[])
  console.log('Handled optional offline diagram responses: '+JSON.stringify(failed))
  console.log('11/11 Chinese templates opened through search, edited, saved with confirmed receipts, and reopened.')
} finally {
  await browser?.close()
  await server?.close()
  process.chdir(repo)
  if(path.dirname(dir)===tmpdir()&&path.basename(dir).startsWith('LocalMD-template-ui-'))await rm(dir,{recursive:true,force:true,maxRetries:3})
}
