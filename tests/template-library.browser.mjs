// Run after npm run build from the repository root. Creates only synthetic documents.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {cp, mkdtemp, readdir, readFile, rm} from 'node:fs/promises'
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
  const probe=net.createServer()
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
  cfg.server.port=probe.address().port; await new Promise(resolve=>probe.close(resolve))
  process.chdir(stage)
  server=await createServer(cfg)
  await server.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
  const page=await browser.newPage({viewport:{width:1366,height:768}}), errors=[], failed=[]
  page.setDefaultTimeout(12000)
  page.on('pageerror',e=>errors.push(e.message))
  page.on('response',res=>{ if(res.status()>=400) failed.push({status:res.status(),path:new URL(res.url()).pathname}) })
  await page.goto(server.ticket())
  const frame=page.frameLocator('iframe')
  const files=(await readdir(source)).filter(f=>f.endsWith('.md')).sort()
  assert.equal(files.length,11)
  for (const f of files) {
    await page.keyboard.press('Control+k')
    const box=page.getByRole('combobox',{name:'搜索文件'})
    await box.fill(f)
    await page.getByRole('option').first().waitFor()
    await box.press('Enter')
    await page.waitForFunction(title=>document.title===title,f.slice(0,-3))
    const original=await readFile(path.join(source,f),'utf8')
    if(f.startsWith('01-') && process.env.LOCALMD_TEMPLATE_SCREENSHOT){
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
    }),original)
    const edited=original+'\n此行只存在于隔离验收副本。\n'
    await body.fill(edited)
    await body.press('Control+s')
    for(let i=0;i<100 && await readFile(path.join(fixture,f),'utf8')!==edited;i++)await page.waitForTimeout(80)
    assert.equal(await readFile(path.join(fixture,f),'utf8'),edited,f+' did not save exactly')
  }
  assert.deepEqual(errors,[])
  assert.deepEqual(failed.filter(r=>r.status!==503 || r.path!=='/api/plantuml'),[])
  console.log('Handled optional offline diagram responses: '+JSON.stringify(failed))
  console.log('11/11 Chinese templates opened through search, edited, and saved to isolated files.')
} finally {
  await browser?.close()
  await server?.close()
  process.chdir(repo)
  if(path.dirname(dir)===tmpdir()&&path.basename(dir).startsWith('LocalMD-template-ui-'))await rm(dir,{recursive:true,force:true,maxRetries:3})
}
