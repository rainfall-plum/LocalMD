// Windows Chromium, production assets and a temporary library. No real notes or shares.
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const project=process.cwd(), temp=await mkdtemp(path.join(tmpdir(),'LocalMD-library-'))
const root=path.join(temp,'notes'), nested=path.join(root,'nested','deep')

let service,browser
try{
  await mkdir(nested,{recursive:true})
  for (const [base,n] of [[root,'Alpha'],[nested,'Bravo'],[nested,'Charlie']])await writeFile(path.join(base,n+'.md'),'# '+n+'\n')
  const extra=path.join(temp,'extra')
  for(const dir of [extra,path.join(root,'other'),path.join(root,'nested','second')]){
    await mkdir(dir,{recursive:true})
    await writeFile(path.join(dir,'Example.md'),'Example')
  }
  for(let i=0;i<85;i++)await writeFile(path.join(extra,'List'+i+'.md'),'demo')
  await writeFile(path.join(nested,'Charlie.md'),'# Charlie\n\n## 章节\n\n中文收藏内容\n')
  await writeFile(path.join(root,'Alpha.md'),'# Alpha\n\n[去章节](nested/deep/Charlie.md#章节)\n')
  await utimes(path.join(root,'Alpha.md'),new Date(),new Date(Date.now()+1500))
  const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})
  const cfg=loadConfig('localmd.example.yaml');cfg.server.port=port
  cfg.roots=[{id:'notes',path:root,access:'edit'},{id:'extra',path:extra,access:'read'}]
  cfg.save.draftDelayMs=2500;cfg.save.draftMaxWaitMs=5000
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')})
  cfg.lan={host:'192.0.2.1',port:17682,sharesFile:path.join(temp,'shares.yaml')}
  await writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'});service.startLan()
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  const ctx=await browser.newContext({viewport:{width:1440,height:900}})
  await ctx.addInitScript(()=>{if(self===top)try{localStorage.setItem('localmd.ui.searchAsYouType','false');localStorage.setItem('localmd.ui.searchResultMode','"sv"')}catch{}})
  const page=await ctx.newPage();page.setDefaultTimeout(8500)
  const errors=[];ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));page.on('pageerror',e=>errors.push(e.message))
  const crumb=page.locator('.breadcrumb [aria-current=page]'), search=page.getByRole('combobox',{name:'搜索文件'}),tree=page.locator('aside > .tree-body'), menu=page.locator('.workspace-context')
  const open=async name=>{await search.click();await search.fill(name+'.md');await page.getByRole('option').first().waitFor();await search.press('Enter');await crumb.filter({hasText:name+'.md'}).waitFor()}
  const item=name=>menu.getByRole('menuitem',{name,exact:true})
  const manage=async(name)=>{await page.getByRole('button',{name:'标签管理',exact:true}).click();await item(name).click()}
  await page.goto(service.ticket());await crumb.filter({hasText:'Alpha.md'}).waitFor()
  const b=name=>page.getByRole('button',{name,exact:true})
  const f=page.frameLocator('iframe.lmd-editor')
  const dialog=page.getByRole('dialog')
  const openCategory=async name=>{await b('设置').click();await dialog.getByRole('tab',{name,exact:true}).click()}
  const pick=async(label, option)=>{
    await dialog.getByRole('combobox',{name:label,exact:true}).click()
    const items=dialog.getByRole('listbox',{name:label,exact:true}).getByRole('option')
    await (typeof option==='number'?items.nth(option):items.filter({hasText:option})).click()
  }
  await f.getByText('去章节').click({modifiers:['Control']})
  await crumb.filter({hasText:'Charlie.md'}).waitFor()
  await b('全文搜索').click()
  const q=dialog.getByRole('textbox',{name:'搜索正文'})
  await q.fill('收藏内容')
  await q.press('Enter')
  await dialog.locator('.library-hit').first().click()
  const input=f.locator('textarea.vditor-sv:visible')
  await input.waitFor()
  await page.waitForTimeout(400)
  assert.equal(await input.evaluate(t=>t.value.slice(t.selectionStart,t.selectionEnd)),'收藏内容')
  await openCategory('工作区')
  await pick('启动时','恢复上次工作区')
  await b('生成或更新目录').click()
  // The accepted TOC command now follows an ordered editor checkpoint.
  // Wait for the actual one-command notice and exact projected result, not
  // an arbitrary delay or the mere presence of an old textarea.
  const expectedToc='# Charlie\n\n<!-- localmd:toc:start -->\n\n- [Charlie](#charlie)\n  - [章节](#章节)\n\n<!-- localmd:toc:end -->\n\n\n## 章节\n\n中文收藏内容\n'
  await page.getByText('目录已更新，请在分屏中核对后保存。',{exact:true}).waitFor()
  const editorFrame=page.frames().find(frame=>frame.url().endsWith('/editor.html'))
  assert.ok(editorFrame,'accepted TOC editor frame')
  await editorFrame.waitForFunction(expected=>Array.from(document.querySelectorAll('textarea.vditor-sv')).some(el=>el.getClientRects().length&&el.value===expected),expectedToc,{timeout:8500})
  assert.match(await input.inputValue(),/localmd:toc:start/)
  assert.equal(await input.inputValue(),expectedToc)
  const savedToc=page.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.request().postDataJSON().text===expectedToc&&r.status()===200)
  await page.keyboard.press('Control+s')
  await savedToc
  await page.waitForFunction(()=>!document.querySelector('.tab.current [aria-label="未保存"]'))
  assert.equal(await readFile(path.join(nested,'Charlie.md'),'utf8'),expectedToc)
  await page.locator('.tab.current').click({button:'right'})
  await item('添加收藏').click()
  await page.locator('.sidebar-favorites').waitFor()
  await page.locator('.tab.current').click({button:'right'})
  await item('固定标签').click()
  await page.locator('.tab-pin').waitFor()
  await page.reload()
  await page.locator('.tab-pin').waitFor()
  assert.equal(await page.locator('.tab').count(),2)
  await manage('关闭全部标签')
  await page.waitForTimeout(300)
  assert.equal(await page.title(),'Charlie')
  await openCategory('文档目录')
  await b('新建文件夹').click()
  await dialog.getByRole('textbox').fill('资料')
  await b('新建文件夹').click()
  await page.getByRole('dialog',{name:'设置',exact:true}).waitFor()
  assert.equal(await dialog.getByRole('tab',{name:'文档目录',exact:true}).getAttribute('aria-selected'),'true')
  await b('新建文件夹').and(page.locator(':focus')).waitFor()
  await b('新建文档').click()
  await dialog.getByRole('textbox').fill('资料/记录')
  await dialog.getByRole('combobox',{name:'文档模板'}).click()
  await dialog.getByRole('listbox',{name:'文档模板'}).getByRole('option').nth(1).click()
  await b('新建文档').click()
  await crumb.filter({hasText:'记录.md'}).waitFor()
  assert.equal(await dialog.count(),0,'opening the new document dismisses Settings')
  assert.ok((await readFile(path.join(root,'资料/记录.md'),'utf8')).length>20)
  await openCategory('工作区')
  await pick('启动时',0)
  await page.keyboard.press('Escape')
  await page.goto(service.origin)
  await crumb.filter({hasText:'记录.md'}).waitFor()
  assert.deepEqual(errors,[])
  console.log('PASS relative links, full search, selection, generated TOC, favorites, pinned tabs, resume and templates')
}finally{process.chdir(project);await browser?.close();await service?.close();await rm(temp,{recursive:true,force:true,maxRetries:3})}
