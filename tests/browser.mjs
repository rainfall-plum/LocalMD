import { chromium } from 'playwright'
import { mkdtemp, mkdir, readFile, writeFile, rm, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-ui-'))
const cfg=loadConfig('localmd.example.yaml')
const docs=path.join(dir,'文档 空格')
cfg.roots=[{id:'notes',path:docs,access:'edit'}]
cfg.storage.stateDir=path.join(dir,'state')
cfg.storage.imageDir=path.join(dir,'images')
const automatic=process.argv.includes('--auto')
if(automatic){cfg.save.mode='auto';cfg.save.idleMs=2200}
cfg.server.port=automatic?19673:19672
await mkdir(docs)
const file=path.join(docs,'欢迎使用.md')
await copyFile('scripts/welcome.md',file)
const service=await createServer(cfg)
let browser
try{
  await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const page=await browser.newPage({viewport:{width:1380,height:890}})
  const failed=[],outside=[]
  page.on('console',msg=>{if(msg.type()==='error')console.log('browser',msg.text().slice(0,260))})
  page.on('pageerror',e=>{failed.push(e.message);console.log(e.message)})
  page.on('response',r=>{if(r.status()>=400)console.log(r.status(),r.url().split('?')[0])})
  page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(service.origin+'/'))outside.push(r.url())})
  page.setDefaultTimeout(18000)
  await page.goto(service.ticket())
  await page.locator('iframe').waitFor()
  const frame=page.frameLocator('iframe')

  await frame.locator('img[alt="PlantUML 图表"]').first().waitFor({state:'visible'})
  assert.equal(await frame.getByText('允许转换').isVisible(),false)
  if(!automatic)await page.screenshot({path:path.join(tmpdir(),'localmd-preview.png')})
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
  if(!automatic)await area.press('Control+s')
  await page.getByText(/已写入原文件/).waitFor()
  assert.match(await readFile(file,'utf8'),/正在测试保存/)
  await writeFile(path.join(docs,'新拖入.md'),'# 新文件')
  await page.getByText('新拖入.md',{exact:true}).first().waitFor()
  await writeFile(file,'# 外部修改\n')
  for(let attempts=0; attempts<50 && !(await area.inputValue()).includes('外部修改'); attempts++)await page.waitForTimeout(200)
  assert.match(await area.inputValue(),/外部修改/)
  await area.fill('# 本地草稿')
  await page.getByText(/草稿已保存/).waitFor()
  await writeFile(file,'# 另一次修改\n')
  await page.getByText(/冲突/).first().waitFor()
  assert.equal(await readFile(file,'utf8'),'# 另一次修改\n')
  assert.deepEqual(failed,[]);assert.deepEqual(outside,[])
  console.log('Browser smoke test passed',cfg.save.mode)
}finally{
  await browser?.close()
  await service.close()
  await rm(dir,{recursive:true,force:true,maxRetries:3})
}