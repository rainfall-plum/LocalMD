// LocalMD favicon and notification layout, using Chrome and disposable Markdown.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const project=process.cwd(), stage=process.env.LOCALMD_STAGED_ROOT
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-feedback-'))
const notes=path.join(dir,'notes'), original='# LocalMD\n\n提示样式测试。\n'
await mkdir(notes)
await writeFile(path.join(notes,'欢迎.md'),original)
const open=new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port))})})
const cfg=loadConfig('localmd.example.yaml')
cfg.server.port=await open
cfg.roots=[{id:'test',path:notes,access:'edit'}]
Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
let browser, service
try {
 if(stage)process.chdir(path.resolve(stage))
 service=await createServer(cfg)
 await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
 browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 const context=await browser.newContext({viewport:{width:390,height:844},colorScheme:'light'})
 const requests=[], errors=[]
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{requests.push(r.request().url());return r.abort()})
 await context.addInitScript(()=>{
  Object.defineProperty(navigator,'clipboard',{value:{writeText:()=>Promise.reject(new Error('fixture blocked clipboard'))}})
 })
 const page=await context.newPage()
 page.on('pageerror',e=>errors.push(e.message))
 await page.goto(service.ticket())
 await page.frameLocator('iframe').locator('h1:visible').waitFor()
 await page.waitForFunction(()=>document.title==='欢迎')
 const icon=page.locator('link[rel=icon]')
 const href=await icon.getAttribute('href')
 assert.equal(href,'/favicon.svg?v=folio-1')
 const iconAsset=await context.request.get(new URL(href,service.origin).href)
 assert.equal(iconAsset.ok(),true)
 assert.match((await iconAsset.text()),/viewBox="0 0 32 32"/)
 const close=page.getByRole('button',{name:'关闭提示'})
 const toast=page.locator('.workspace-toast')
 const bounds=async()=> {
  const p=await toast.boundingBox(), c=await close.boundingBox(), v=page.viewportSize()
  assert.ok(p.x>=0&&p.y>=0&&p.x+p.width<=v.width+1&&p.y+p.height<=v.height+1,'notice stays in the visible workspace')
  assert.ok(c.width>=24&&c.height>=24,'notice can be dismissed')
 }
 const shots=process.env.LOCALMD_FEEDBACK_SCREENSHOTS
 if(shots)await mkdir(shots,{recursive:true})
 const long='新笔记'+('含长文件名混排ABCDE'.repeat(8))+'.md'
 await writeFile(path.join(notes,long),'# 新笔记\n')
 await toast.getByRole('status').waitFor()
 assert.match(await toast.innerText(),/新笔记/)
 await bounds()
 if(shots)await page.screenshot({path:path.join(shots,'notice-light-narrow.png')})
 await close.click()
 await toast.waitFor({state:'hidden'})
 await page.emulateMedia({colorScheme:'dark'})
 await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
 await page.getByRole('button',{name:'更多',exact:true}).click()
 await page.getByRole('menuitem',{name:'复制 Markdown 内容',exact:true}).click()
 await toast.getByRole('alert').waitFor()
 assert.match(await toast.innerText(),/剪贴板/)
 await bounds()
 if(shots)await page.screenshot({path:path.join(shots,'notice-dark-error.png')})
 await close.click()
 await toast.waitFor({state:'hidden'})
 assert.equal(await readFile(path.join(notes,'欢迎.md'),'utf8'),original)
 assert.deepEqual(requests,[])
 assert.deepEqual(errors,[])
 console.log('Feedback Chrome checks passed: versioned SVG, narrow long-text notice, light/dark, error semantics, visible close, unaffected Markdown.')
} finally {
 process.chdir(project)
 await browser?.close();await service?.close();await rm(dir,{recursive:true,force:true,maxRetries:3})
}
