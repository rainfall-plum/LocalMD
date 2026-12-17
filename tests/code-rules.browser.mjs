import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import assert from 'node:assert/strict'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-syntax-')),project=process.cwd(),stage=process.env.LOCALMD_STAGED_ROOT
const docs=path.join(dir,'notes'),file=path.join(docs,'syntax.md'),errors=[],outside=[]
const source='# Syntax\n\n'+'`'.repeat(3)+'javascript\n/* stable */ const intValue = 42;\n'+'`'.repeat(3)+'\n'
let app,browser
try{
  const cfg=loadConfig('localmd.example.yaml')
  await mkdir(docs);await writeFile(file,source)
  cfg.roots=[{id:'fixture',path:docs,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer();s.once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
  if(stage)process.chdir(stage);app=await createServer(cfg);await app.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const ctx=await browser.newContext({viewport:{width:1120,height:800}}), page=await ctx.newPage()
  page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(String(e)))
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==app.origin,r=>{outside.push(r.request().url());return r.abort()})
  await page.goto(app.ticket())
  const frame=page.frameLocator('iframe.lmd-editor'),block=frame.locator('.vditor-wysiwyg__preview code').first()
  await block.locator('.hljs-keyword').waitFor();await block.click()
  const rule=frame.getByRole('combobox',{name:'代码语言'})
  assert.equal(await rule.inputValue(),'javascript')
  assert.ok(await rule.locator('option').count()>180)
  await rule.selectOption('c');await page.keyboard.press('Control+s')
  const expected=source.replace('javascript\n','c\n')
  for(let i=0;i<60 && await readFile(file,'utf8')!==expected;i++)await page.waitForTimeout(100)
  assert.equal(await readFile(file,'utf8'),expected,'only language tag changed on disk')
  await page.reload()
  await frame.locator('.vditor-wysiwyg__preview code.language-c .hljs-comment').waitFor()
  await page.getByRole('button',{name:'即时渲染',exact:true}).click()
  await frame.locator('.vditor-ir__preview .language-c .hljs-comment').waitFor({state:'attached'})
  await page.getByRole('button',{name:'分屏预览',exact:true}).click()
  assert.equal(await frame.locator('textarea.vditor-sv').inputValue(),expected)
  await page.getByRole('button',{name:'更多',exact:true}).click()
  await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()
  await frame.locator('html[data-reading=yes] .vditor-preview pre > code.language-c .hljs-comment').waitFor()
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[])
  console.log('Full app: language picker → disk → reload → IR/SV/reader; no external requests or page errors.')
}finally{process.chdir(project);await browser?.close();await app?.close();await rm(dir,{recursive:true,force:true,maxRetries:3})}
