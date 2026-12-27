// Capture the actual built application using disposable notes and a temporary loopback port.
import { chromium } from 'playwright'
import { mkdtemp, mkdir, rm, writeFile, utimes, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'
import assert from 'node:assert/strict'

const phase=process.argv[2]
if(!['before','after'].includes(phase)) throw Error('Usage: node tests/ui-workspace-capture.mjs before|after')
const out=path.resolve('docs','screenshots',phase)
const fixture=await mkdtemp(path.join(tmpdir(),'LocalMD-workspace-'))
const notes=path.join(fixture,'notes')
await mkdir(out,{recursive:true})
await mkdir(path.join(notes,'项目手记'),{recursive:true})
await mkdir(path.join(notes,'参考资料'),{recursive:true})
const text=await readFile('scripts/welcome.md','utf8')
await writeFile(path.join(notes,'项目手记','设计讨论.md'),'# 设计讨论\n\n工作区导航与文档排版。\n')
await writeFile(path.join(notes,'参考资料','阅读清单.md'),'# 阅读清单\n\n离线资料。\n')
await writeFile(path.join(notes,'欢迎使用.md'),text)
await utimes(path.join(notes,'欢迎使用.md'),new Date(),new Date(Date.now()+1000))
const port=await new Promise((resolve,reject)=>{const socket=net.createServer();socket.once('error',reject);socket.listen(0,'127.0.0.1',()=>{const p=socket.address().port;socket.close(()=>resolve(p))})})
const cfg=loadConfig('localmd.example.yaml')
Object.assign(cfg.server,{port})
cfg.roots=[{id:'notes',path:notes,access:'edit'}]
Object.assign(cfg.storage,{stateDir:path.join(fixture,'state'),imageDir:path.join(fixture,'images')})
const service=await createServer(cfg)
let browser
try {
  await service.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light',locale:'zh-CN'})
  const external=[]
  await context.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin, route=>{external.push(route.request().url());return route.abort()})
  const page=await context.newPage()
  page.setDefaultTimeout(14000)
  await page.goto(service.ticket())
  await page.frameLocator('iframe').locator('h1:visible').filter({hasText:'欢迎使用 LocalMD'}).first().waitFor()
  if(phase==='after') await page.frameLocator('iframe').locator('img[alt="PlantUML 图表"]').first().waitFor()
  await page.screenshot({path:path.join(out,'light-workspace.png')})
  if(phase==='after') {
    const frame=page.frameLocator('iframe')
    const expectTheme=async mode=> {
      await page.waitForFunction(value=>document.documentElement.dataset.theme===value,mode)
      await frame.locator('html[data-theme="'+mode+'"]').waitFor({state:'attached'})
    }
    const menu=()=>page.getByRole('button',{name:'更多',exact:true})
    const choose=async (name,role='menuitem')=>{await menu().click();await page.getByRole(role,{name,exact:true}).click()}
    const screenshot=name=>page.screenshot({path:path.join(out,name+'.png'),animations:'disabled'})
    const failed=[]
    page.on('pageerror',e=>failed.push(e.message))
    await expectTheme('light')
    await screenshot('editor-wysiwyg')
    await page.keyboard.press('Control+k')
    const search=page.getByRole('combobox',{name:'搜索文件',exact:true})
    await search.fill('项目手记')
    await page.getByRole('option').filter({hasText:'设计讨论'}).waitFor()
    await screenshot('search')
    await search.press('Enter')
    await frame.locator('h1:visible').filter({hasText:'设计讨论'}).first().waitFor()
    await page.getByRole('button',{name:'保存原文件：已同步',exact:true}).waitFor()
    await screenshot('multi-tabs')
    await page.getByRole('button',{name:'关闭 设计讨论.md',exact:true}).click()
    await page.getByRole('navigation',{name:'打开的文档'}).waitFor({state:'hidden'}).catch(async e=>{
      console.error('Current close state:',await page.locator('body').innerText())
      throw e
    })
    await frame.locator('h1:visible').filter({hasText:'欢迎使用 LocalMD'}).first().waitFor().catch(async e=>{
      console.error('Captured pageerrors:',failed); console.error('Active tab status:',await page.locator('body').innerText())
      console.error('iframe state:',await page.locator('iframe').getAttribute('aria-busy',{timeout:1000}).catch(()=>null),await frame.locator('body').innerText({timeout:1000}).catch(()=>null))
      throw e
    })
    const divider=page.getByRole('separator',{name:'调整侧栏宽度'})
    const box=await divider.boundingBox()
    assert.ok(box,'desktop splitter is visible')
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2)
    await page.mouse.down()
    await page.mouse.move(box.x+85,box.y+box.height/2,{steps:5})
    await page.mouse.up()
    assert.ok((await divider.boundingBox()).x>box.x+50,'pointer resizes sidebar')
    await page.reload()
    await divider.waitFor()
    assert.ok((await divider.boundingBox()).x>box.x+50,'sidebar width survives reload')
    await page.getByRole('button',{name:'收起侧栏',exact:true}).click()
    await page.getByRole('button',{name:'展开侧栏',exact:true}).click()
    for(const mode of ['即时渲染','分屏预览','所见即所得']){
      await page.getByRole('button',{name:mode,exact:true}).click()
      await page.getByRole('button',{name:mode,exact:true,pressed:true}).waitFor()
      if(mode==='分屏预览') {
        await frame.locator('textarea:visible').waitFor()
        assert.match(await frame.locator('textarea:visible').inputValue(),/欢迎使用 LocalMD/)
        await screenshot('editor-split')
      }
    }
    await choose('文档大纲','menuitemcheckbox')
    await frame.locator('#lmd-outline').waitFor()
    await screenshot('outline')
    await choose('全宽显示','menuitemcheckbox')
    await frame.locator('html[data-width="full"]').waitFor({state:'attached'})
    await choose('全宽显示','menuitemcheckbox')
    await frame.locator('html[data-width="normal"]').waitFor({state:'attached'})
    await choose('设置')
    let settings=page.getByRole('dialog')
    await settings.getByRole('radiogroup',{name:'主题',exact:true}).getByRole('radio',{name:'深色',exact:true}).click()
    await expectTheme('dark')
    await screenshot('settings')
    await page.keyboard.press('Escape')
    await settings.waitFor({state:'hidden'})
    await screenshot('dark-workspace')
    await page.reload()
    await expectTheme('dark')
    await choose('设置')
    await page.getByRole('dialog').getByRole('radiogroup',{name:'主题',exact:true}).getByRole('radio',{name:'跟随系统',exact:true}).click()
    await expectTheme('light')
    await page.keyboard.press('Escape')
    await page.emulateMedia({colorScheme:'dark'})
    await expectTheme('dark')
    await page.emulateMedia({colorScheme:'light'})
    await expectTheme('light')
    await page.getByRole('button',{name:'版本历史',exact:true}).click()
    await page.getByRole('dialog').waitFor()
    await screenshot('history-empty')
    await page.keyboard.press('Escape')
    await choose('文档图片')
    await page.getByRole('dialog').waitFor()
    await screenshot('images')
    await page.keyboard.press('Escape')
    for(const [width,height] of [[1366,768],[1440,900],[1920,1080],[2560,1440],[610,815]]) {
      await page.setViewportSize({width,height})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'page overflow at '+width)
      if(width===610) await screenshot('narrow-workspace')
    }
    const hc=await browser.newContext({viewport:{width:1366,height:768},deviceScaleFactor:1.5,colorScheme:'light'})
    await hc.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin, route=>{external.push(route.request().url());return route.abort()})
    const hp=await hc.newPage()
    await hp.goto(service.ticket())
    await hp.frameLocator('iframe').locator('h1:visible').filter({hasText:'欢迎使用 LocalMD'}).first().waitFor()
    await hp.screenshot({path:path.join(out,'high-dpi.png')})
    await hc.close()
    assert.deepEqual(failed,[])
    assert.equal(await readFile(path.join(notes,'欢迎使用.md'),'utf8'),text,'UI preferences must not change the Markdown')
    console.log('Workspace capture, preferences and layout checks passed')
  }

  assert.equal(external.length,0,'no external requests')
} finally {
  await browser?.close(); await service.close(); await rm(fixture,{recursive:true,force:true})
}
