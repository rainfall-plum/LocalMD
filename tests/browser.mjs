import { chromium } from 'playwright'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import assert from 'node:assert/strict'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-ui-'))
const screenshotDir=process.env.LOCALMD_CAPTURE_UI ? path.resolve('docs','screenshots','after') : dir
if(process.env.LOCALMD_CAPTURE_UI) await mkdir(screenshotDir,{recursive:true})
const cfg=loadConfig('localmd.example.yaml')
const docs=path.join(dir,'文档 空格')
cfg.roots=[{id:'notes',path:docs,access:'edit'}]
cfg.storage.stateDir=path.join(dir,'state')
cfg.storage.imageDir=path.join(dir,'images')
const automatic=process.argv.includes('--auto')
if(automatic){cfg.save.mode='auto';cfg.save.idleMs=2200}
const probe=net.createServer()
await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
cfg.server.port=probe.address().port
await new Promise(resolve=>probe.close(resolve))
console.log(JSON.stringify({stage:'isolated runtime',port:cfg.server.port,fixture:dir}))
await mkdir(docs)
const file=path.join(docs,'欢迎使用.md')
const fences=String.fromCharCode(96).repeat(3)
const sample=await readFile('scripts/welcome.md','utf8')
await writeFile(file,sample.trimEnd()+'\n\n## 离线公式与代码\n\n$$\n\\frac{1}{2}\n$$\n\n'+fences+'javascript\nconst answer = 42;\n'+fences+'\n')
const project=process.cwd()
if(process.env.LOCALMD_STAGED_ROOT) process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
const service=await createServer(cfg)
let browser
try{
  await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const context=await browser.newContext({viewport:{width:1380,height:890}})
  const page=await context.newPage()
  const changes=[]
  const cdp=await context.newCDPSession(page)
  await cdp.send('Network.enable')
  cdp.on('Network.eventSourceMessageReceived',({data})=>{
    try { const event=JSON.parse(data);if(event.type==='catalog.upsert')changes.push(event) }catch{}
  })
  const failed=[],outside=[]
  // Isolated verification: no requests can reach an external host even if
  // rendering would accidentally create one. Also assert none were attempted.
  await context.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin, route=>route.abort())
  context.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(service.origin+'/'))outside.push(r.url())})
  page.on('console',msg=>{if(msg.type()==='error')console.log('browser',msg.text().slice(0,260))})
  page.on('pageerror',e=>{failed.push(e.message);console.log(e.message)})
  page.on('response',r=>{if(r.status()>=400)console.log(r.status(),r.url().split('?')[0])})
  page.setDefaultTimeout(18000)
  await page.goto(service.ticket())
  await page.locator('iframe').waitFor()
  const frame=page.frameLocator('iframe')

  await frame.locator('img[alt="PlantUML 图表"]').first().waitFor({state:'visible'})
  await frame.locator('math mfrac').first().waitFor({state:'visible'})
  await frame.locator('.hljs-keyword').first().waitFor({state:'visible'})
  assert.equal(await frame.getByText('允许转换').isVisible(),false,await frame.locator('#guard').textContent())
  if(!automatic){
    for (const size of [[1366,768],[1920,1080],[2560,1440]]) {
      await page.setViewportSize({width:size[0],height:size[1]})
      assert.ok(await page.getByRole('button',{name:'分屏预览',exact:true}).isVisible())
      const bounds=await page.evaluate(()=>({ width:innerWidth, content:document.documentElement.scrollWidth }))
      assert.ok(bounds.content<=bounds.width+1,'主页面不应出现横向溢出：'+size.join('×'))
    }
    await page.setViewportSize({width:1380,height:890})
    await page.screenshot({path:path.join(dir,'localmd-preview.png')})
  }
  await page.getByRole('button',{name:'即时渲染',exact:true}).click()
  await page.waitForTimeout(350)
  await page.getByRole('button',{name:'分屏预览',exact:true}).click()
  const area=frame.locator('textarea:visible').first()
  await area.waitFor()
  const old=await area.inputValue()
  assert.match(old,/欢迎使用 LocalMD/)
  await area.fill(old+'\n正在测试保存\n')
  await page.getByText(/草稿已保存/).waitFor()
  assert.doesNotMatch(await readFile(file,'utf8'),/正在测试保存/)
  if(!automatic){
    let release, seen
    const arrived=new Promise(resolve=>{seen=resolve})
    const allowed=new Promise(resolve=>{release=resolve})
    await page.route('**/api/docs/*/content',async route=>{
      seen()
      await allowed
      await route.continue()
    },{times:1})
    try{
      await area.press('Control+s')
      await Promise.race([arrived,new Promise((_,reject)=>{
        const timer=setTimeout(()=>reject(new Error('未观察到第一次保存请求')),6000)
        timer.unref()
      })])
      await area.fill(old+'\n正在测试保存\n提交后的新字\n')
    } finally { release() }
    for(let i=0;i<80&&!(await readFile(file,'utf8')).includes('正在测试保存');i++) await page.waitForTimeout(100)
    assert.doesNotMatch(await readFile(file,'utf8'),/提交后的新字/)
    await page.getByText(/草稿已保存/).waitFor()
    assert.match(await area.inputValue(),/提交后的新字/)
    await area.press('Control+s')
  }
  await page.getByText(/已写入原文件/).waitFor()
  assert.match(await readFile(file,'utf8'),/正在测试保存/)
  if(!automatic)assert.match(await readFile(file,'utf8'),/提交后的新字/)
  await writeFile(path.join(docs,'新拖入.md'),'# 新文件')
  await page.getByText('新拖入.md',{exact:true}).first().waitFor()
  await writeFile(file,'# 外部修改\n')
  for(let attempts=0; attempts<50 && !(await area.inputValue()).includes('外部修改'); attempts++)await page.waitForTimeout(200)
  assert.match(await area.inputValue(),/外部修改/)

  if(!automatic){
    await area.dispatchEvent('compositionstart',{data:'中文'})
    await page.locator('button[aria-label="分屏预览"]:disabled').waitFor()
    await area.fill('# 中文尚未确认\n')
    changes.length=0
    await writeFile(file,'# 输入期间的外部版本\n')
    const observed=()=>changes.some(event=>event.path===path.basename(file)&&event.size===Buffer.byteLength('# 输入期间的外部版本\n'))
    for(let i=0;i<100&&!observed();i++)await page.waitForTimeout(100)
    assert.ok(observed(),'received external catalog delta while composing')
    assert.match(await area.inputValue(),/中文尚未确认/)
    await area.dispatchEvent('compositionend',{data:'中文'})
    await page.getByRole('button',{name:'查看差异',exact:true}).click()
    await page.getByText('# 中文尚未确认',{exact:true}).first().waitFor()
    assert.equal(await readFile(file,'utf8'),'# 输入期间的外部版本\n')
    await page.getByRole('button',{name:'采用磁盘版',exact:true}).click()
    for(let i=0;i<60&&!(await area.inputValue()).includes('输入期间的外部版本');i++) await page.waitForTimeout(150)
    assert.match(await area.inputValue(),/输入期间的外部版本/)
  }

  await area.fill('# 本地草稿')
  await page.getByText(/草稿已保存/).waitFor()
  await writeFile(file,'# 另一次修改\n')
  await page.getByText(/冲突/).first().waitFor()
  assert.equal(await readFile(file,'utf8'),'# 另一次修改\n')

  if(!automatic){
    await page.getByRole('button',{name:'查看差异',exact:true}).click()
    await page.getByRole('button',{name:'手动合并',exact:true}).click()
    const manual=page.getByRole('textbox',{name:'合并结果'})
    await manual.fill('# 检查后的合并稿\n')
    const newest='# 合并期间再次被外部编辑\n'
    await writeFile(file,newest)
    await page.getByText('磁盘内容再次变化，请核对最新差异。',{exact:true}).waitFor()
    const commit=page.getByRole('button',{name:'保存合并结果',exact:true})
    assert.equal(await commit.isEnabled(),false,'新的磁盘版本未经确认时禁止写回合并稿')
    assert.equal(await manual.inputValue(),'# 检查后的合并稿\n')
    assert.equal(await readFile(file,'utf8'),newest)

    await page.screenshot({path:path.join(screenshotDir,process.env.LOCALMD_CAPTURE_UI ? 'conflict.png' : 'localmd-conflict-preview.png')})

    await page.getByRole('button',{name:'已核对最新磁盘版',exact:true}).click()
    await commit.click()
    await page.getByText(/已写入原文件/).waitFor()
    assert.equal(await readFile(file,'utf8'),'# 检查后的合并稿\n')


    const historical='\uFEFF# 历史格式\r\n'
    await writeFile(file,historical)
    await page.waitForFunction(expected=>document.querySelector('iframe') && document.querySelector('iframe').getAttribute('src'), true)
    for(let i=0;i<60&&!(await area.inputValue()).includes('历史格式');i++) await page.waitForTimeout(150)
    assert.match(await area.inputValue(),/历史格式/)
    await area.fill('# 替换历史格式\n')
    const recorded=page.waitForResponse(r=>r.request().method()==='PUT' && r.url().endsWith('/content') && r.ok())
    await area.press('Control+s')
    await recorded
    await page.getByText(/已写入原文件/).waitFor()
    for(let i=0;i<60&&!(await readFile(file,'utf8')).includes('替换历史格式');i++) await page.waitForTimeout(150)
    assert.match(await readFile(file,'utf8'),/替换历史格式/)
    await writeFile(file,'# 外部不同编码布局\n')
    for(let i=0;i<60&&!(await area.inputValue()).includes('外部不同编码布局');i++) await page.waitForTimeout(150)
    assert.match(await area.inputValue(),/外部不同编码布局/)
    await page.getByRole('button',{name:'版本历史',exact:true}).click()
    await page.getByRole('button',{name:'恢复此版本',exact:true}).waitFor()
    if(process.env.LOCALMD_CAPTURE_UI) await page.screenshot({path:path.join(screenshotDir,'history.png')})
    await page.getByRole('button',{name:'恢复此版本',exact:true}).click()
    const restored=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/restore') && r.ok())
    await page.getByRole('button',{name:'确认写入原文件',exact:true}).click()
    await restored
    await page.getByText(/已写入原文件/).waitFor()
    for(let i=0;i<60&&!(await readFile(file,'utf8')).includes('历史格式');i++) await page.waitForTimeout(150)
    assert.equal(await readFile(file,'utf8'),historical,'恢复历史必须保留 BOM 与 CRLF 字节')

    // Two independent browser tabs in one session must never co-edit.
    await area.fill('# 接管前未写入的草稿\n')
    await page.getByText(/草稿已保存/).waitFor()
    const other=await page.context().newPage()
    try {
      await other.goto(service.origin)
      await other.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true}).waitFor()
      await other.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true}).click()
      await other.getByRole('button',{name:'确认接管',exact:true}).click()
      await page.frameLocator('iframe.lmd-editor').getByText(/当前标签只读/).waitFor()
      await other.getByRole('button',{name:'查看草稿',exact:true}).waitFor()
      assert.equal(await readFile(file,'utf8'),historical)
    } finally { await other.close() }

  }

  assert.deepEqual(failed,[]);assert.deepEqual(outside,[])
  console.log('Browser smoke test passed',cfg.save.mode)
}finally{
  process.chdir(project)
  await browser?.close()
  await service.close()
  await rm(dir,{recursive:true,force:true,maxRetries:3})
}