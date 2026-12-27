// Windows Chromium, production assets and a temporary library. No real notes or shares.
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const project=process.cwd(), temp=await mkdtemp(path.join(tmpdir(),'LocalMD-workspace-actions-'))
const root=path.join(temp,'notes'), nested=path.join(root,'nested','deep')
const shotDir=process.env.LOCALMD_WORKSPACE_SCREENSHOTS
let service,browser
try{
  await mkdir(nested,{recursive:true})
  for (const [base,n] of [[root,'Alpha'],[nested,'Bravo'],[nested,'Charlie']])await writeFile(path.join(base,n+'.md'),'# '+n+'\n')
  await utimes(path.join(root,'Alpha.md'),new Date(),new Date(Date.now()+1500))
  const randomPort=()=>new Promise((resolve,reject)=>{const s=net.createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})
  const port=await randomPort()
  let lanPort
  do{lanPort=await randomPort()}while(lanPort===port)
  const cfg=loadConfig('localmd.example.yaml');cfg.server.port=port
  cfg.roots=[{id:'notes',path:root,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')})
  // Only exercise owner policy edits. TEST-NET and disabled sharing must
  // stay inert; never bind to a real configured LAN port or address.
  cfg.lan={host:'192.0.2.1',port:lanPort,sharesFile:path.join(temp,'shares.yaml')}
  console.log(JSON.stringify({stage:'isolated ports',port,lanPort}))
  await writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'});service.startLan()
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  const ctx=await browser.newContext({viewport:{width:1440,height:900}})
  const outside=[]
  await ctx.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin,route=>{outside.push(new URL(route.request().url()).origin);return route.abort()})
  const page=await ctx.newPage();page.setDefaultTimeout(8500)
  const errors=[];ctx.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));page.on('pageerror',e=>errors.push(e.message))
  const shot=async(n,p=page)=>{if(shotDir){await mkdir(shotDir,{recursive:true});await p.screenshot({path:path.join(shotDir,n+'.png'),animations:'disabled'})}}
  const crumb=page.locator('.breadcrumb [aria-current=page]'), search=page.getByRole('combobox',{name:'搜索文件'}),tree=page.locator('aside > .tree-body'), menu=page.locator('.workspace-context')
  const open=async name=>{await search.click();await search.fill(name+'.md');await page.getByRole('option').first().waitFor();await search.press('Enter');await crumb.filter({hasText:name+'.md'}).waitFor()}
  const item=name=>menu.getByRole('menuitem',{name,exact:true})
  const manage=async(name)=>{await page.getByRole('button',{name:'标签管理',exact:true}).click();await item(name).click()}
  await page.goto(service.ticket());await crumb.filter({hasText:'Alpha.md'}).waitFor()
  const assertLanInert=async()=>{
    const response=await page.request.get(service.origin+'/api/lan/status')
    try{
      assert.equal(response.status(),200)
      const state=await response.json()
      assert.equal(state.enabled,false);assert.equal(state.requestedEnabled,undefined);assert.equal(state.address,service.origin)
      assert.match(await readFile(cfg.lan.sharesFile,'utf8'),/^enabled: false$/m)
    }finally{await response.dispose()}
  }
  await assertLanInert()
  const rootRow=tree.locator('[data-menu-folder="notes"]')
  assert.equal(await rootRow.getAttribute('aria-expanded'),'false')
  await open('Bravo');await open('Charlie')
  assert.equal(await rootRow.getAttribute('aria-expanded'),'false','search opens files without forcing the tree open')
  const before=page.url(),other=page.locator('.tab').filter({hasText:'Bravo.md'})
  const hoverGrace=()=>page.waitForTimeout(220)
  await other.click({button:'right'});await menu.waitFor()
  const shell=await menu.boundingBox()
  const inside={x:shell.x+62,y:shell.y+48}
  const drift={x:shell.x-8,y:shell.y-4}
  const away={x:shell.x-55,y:shell.y-10}
  await page.mouse.move(drift.x,drift.y);await hoverGrace()
  assert.ok(await menu.isVisible(),'small drift outside the menu must not dismiss it')
  await page.mouse.move(away.x,away.y)
  await page.mouse.move(inside.x,inside.y);await hoverGrace()
  assert.ok(await menu.isVisible(),'return during the grace period cancels dismissal')
  await page.mouse.move(away.x,away.y);await menu.waitFor({state:'hidden'})
  assert.equal(page.url(),before,'mouse dismissal cannot select an inactive tab')
  // Move across the boundary into the actual, opaque editor iframe.
  await other.click({button:'right'});await menu.waitFor()
  const editorBounds=await page.locator('iframe.lmd-editor').boundingBox()
  await page.mouse.move(editorBounds.x+editorBounds.width-70,editorBounds.y+editorBounds.height-70)
  await menu.waitFor({state:'hidden'})
  await other.click({button:'right'});await item('文档信息').click()
  const info=page.getByRole('dialog',{name:'文档信息'});await info.waitFor()
  assert.match(await info.textContent(),/Bravo\.md/);await page.keyboard.press('Escape')
  assert.equal(page.url(),before);assert.equal(await page.title(),'Charlie')
  await other.click({button:'right'});await item('在目录中定位').click()
  await tree.locator('[data-menu-doc]').filter({hasText:'Bravo.md'}).waitFor()
  assert.equal(await rootRow.getAttribute('aria-expanded'),'true');assert.equal(page.url(),before)
  for(const row of [tree.locator('[data-menu-doc]').filter({hasText:'Bravo.md'}),page.locator('.recent-items [data-menu-doc]').filter({hasText:'Bravo.md'})]){
    await row.click({button:'right'});await item('文档信息').waitFor()
    const m=await menu.boundingBox();assert.ok(m.x>=0&&m.y>=0&&m.x+m.width<=1441&&m.y+m.height<=901)
    await page.mouse.move(10,m.y+40);await menu.waitFor({state:'hidden'});assert.equal(page.url(),before)
  }
  // Moving just beyond a menu edge overlays the isolated editor; this is
  // still within tolerance. Continuing inside the iframe must close it.
  const recent=page.locator('.recent-items [data-menu-doc]').filter({hasText:'Bravo.md'})
  await recent.click({button:'right'});await menu.waitFor()
  const edge=await menu.boundingBox(), edgeX=edge.x+edge.width, edgeY=edge.y+48
  await page.mouse.move(edgeX-8,edgeY)
  await page.mouse.move(edgeX+8,edgeY,{steps:5});await hoverGrace()
  assert.ok(await menu.isVisible(),'8 px into the iframe must not dismiss the menu')
  await page.mouse.move(edgeX+56,edgeY,{steps:8});await menu.waitFor({state:'hidden'})
  assert.equal(page.url(),before)
  // A queued iframe sample must not dismiss after the mouse has already returned.
  await recent.click({button:'right'});await menu.waitFor()
  await page.mouse.move(edgeX+64,edgeY);await page.mouse.move(edgeX-20,edgeY)
  await hoverGrace();assert.ok(await menu.isVisible())
  await page.keyboard.press('Escape')
  const folder=tree.locator('[data-menu-folder="notes/nested"]')
  await folder.focus();await folder.press('Shift+F10');await item('目录信息').waitFor()
  await page.mouse.move(25,85);await hoverGrace()
  assert.ok(await menu.isVisible(),'keyboard-opened menu does not lose focus to the mouse')
  await page.keyboard.press('End')
  assert.ok(await menu.locator('button:not(:disabled)').last().evaluate(e=>e===document.activeElement))
  // Home is the first actual action (open the directory), not the info action.
  // Reach the intended dialog by native menu keyboard navigation without
  // executing directory navigation, generation, sharing or clipboard actions.
  await page.keyboard.press('Home')
  const focusedMenuItem=name=>item(name).evaluate(e=>e===document.activeElement)
  assert.ok(await focusedMenuItem('打开目录页'),'Home lands on the first directory action')
  assert.ok(await item('生成目录索引').isEnabled())
  await page.keyboard.press('ArrowDown')
  assert.ok(await focusedMenuItem('生成目录索引'),'ArrowDown reaches the index action without activating it')
  await page.keyboard.press('ArrowDown')
  assert.ok(await focusedMenuItem('目录信息'),'ArrowDown reaches the intended directory information action')
  await page.keyboard.press('Enter')
  const details=page.getByRole('dialog',{name:'目录信息'});await details.waitFor()
  assert.match(await details.textContent(),/2 份 Markdown · 1 个含文档的子目录/);await page.keyboard.press('Escape')
  assert.equal(page.url(),before,'directory information does not navigate the active document')
  assert.equal(await page.title(),'Charlie')
  await folder.click({button:'right'});await shot('01-folder-actions')
  const shareAction=menu.getByRole('menuitemcheckbox')
  await shareAction.click();await menu.getByText(/已有及以后新增的可见 Markdown/).waitFor()
  await item('确认共享此目录').click();await menu.getByRole('menuitemcheckbox',{name:'取消目录共享'}).waitFor()
  await hoverGrace();assert.equal(await shareAction.getAttribute('aria-checked'),'true','moving/shrinking the menu under an idle pointer is not mouse exit')
  await assertLanInert()
  await shareAction.click();await item('确认取消本目录共享').click();await menu.getByRole('menuitemcheckbox',{name:'允许局域网查看目录内容'}).waitFor()
  assert.equal(await shareAction.getAttribute('aria-checked'),'false')
  await item('折叠全部子目录').click();assert.equal(await folder.getAttribute('aria-expanded'),'false')
  await folder.click({button:'right'});await item('展开全部子目录').click()
  const updated=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/catalog'&&r.ok())
  await writeFile(path.join(nested,'Delta.md'),'# Delta\n');await updated
  await tree.locator('[data-menu-doc]').filter({hasText:'Delta.md'}).waitFor()
  await page.getByRole('button',{name:'分屏预览',exact:true}).click()
  const input=page.frameLocator('iframe.lmd-editor').locator('textarea:visible').first()
  await input.fill('# Charlie\n\nUncommitted text');await page.getByText(/草稿已保存/).first().waitFor()
  assert.equal(await readFile(path.join(nested,'Charlie.md'),'utf8'),'# Charlie\n')
  await manage('关闭已保存标签')
  assert.equal(await page.title(),'Charlie');assert.equal(await page.locator('.tab').count(),0,'only Charlie remains, no multi-tab rail')
  await open('Alpha');await open('Bravo');await page.frameLocator('iframe.lmd-editor').locator('.vditor-toolbar').waitFor()
  const manageButton=page.getByRole('button',{name:'标签管理',exact:true})
  await manageButton.click();assert.equal(await manageButton.getAttribute('aria-expanded'),'true')
  await page.mouse.move(20,20);await hoverGrace()
  assert.ok(await menu.isVisible(),'left-click tag management is not a pointer-exit context menu')
  await manageButton.click();await menu.waitFor({state:'hidden'});assert.equal(await manageButton.getAttribute('aria-expanded'),'false')
  await manageButton.click()
  await shot('02-tab-actions');await item('关闭全部标签').click()
  const review=page.getByRole('dialog',{name:'关闭标签'});await review.waitFor()
  assert.match(await review.textContent(),/Charlie\.md/);assert.doesNotMatch(await review.locator('ul').textContent(),/Alpha|Bravo/)
  await shot('03-unsaved-review');await review.getByRole('button',{name:'取消',exact:true}).click()
  assert.equal(await page.locator('.tab').count(),3);assert.equal(await page.title(),'Bravo')
  await page.route('**/api/docs/*/content',r=>r.request().method()==='PUT'?r.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'测试保存失败'})}):r.continue())
  await manage('关闭全部标签');await review.getByRole('button',{name:'保存并关闭',exact:true}).click()
  await review.getByRole('alert').waitFor();assert.equal(await page.locator('.tab').count(),3)
  assert.equal(await readFile(path.join(nested,'Charlie.md'),'utf8'),'# Charlie\n');await page.unroute('**/api/docs/*/content')
  await review.getByRole('button',{name:'保留草稿并关闭',exact:true}).click();await review.waitFor({state:'hidden'})
  await page.getByRole('button',{name:'重新打开已关闭标签',exact:true}).click();await crumb.filter({hasText:'Bravo.md'}).waitFor()
  // Exercise each relative command against an inactive target; boundary operations must be disabled.
  await open('Alpha');await open('Delta')
  const docTab=n=>page.locator('.tab').filter({hasText:n+'.md'})
  const targetClose=async(n,action)=>{await docTab(n).click({button:'right'});await item(action).click()}
  await docTab('Bravo').click({button:'right'});assert.equal(await item('关闭左侧标签').isEnabled(),false);await page.keyboard.press('Escape')
  await targetClose('Alpha','关闭左侧标签');assert.equal(await docTab('Bravo').count(),0);assert.equal(await page.title(),'Delta')
  await open('Bravo');await targetClose('Alpha','关闭右侧标签');assert.equal(await page.title(),'Alpha');assert.equal(await page.locator('.tab').count(),0)
  await open('Bravo');await open('Delta');await targetClose('Bravo','关闭其他标签');assert.equal(await page.title(),'Bravo');assert.equal(await page.locator('.tab').count(),0)
  await open('Alpha');await manage('关闭当前标签');assert.equal(await page.title(),'Bravo')
  // The second browser page does not inherit the first page's lease. The read-only actions must be
  // in the actual editor toolbar and must not expose a writable surface before confirmation.
  const b=await ctx.newPage();await b.goto(page.url());await b.locator('.breadcrumb [aria-current=page]').filter({hasText:'Bravo.md'}).waitFor()
  const frame=b.frameLocator('iframe.lmd-editor'),claim=frame.getByRole('button',{name:'接管编辑',exact:true})
  await claim.waitFor();assert.equal(await b.getByRole('button',{name:'接管编辑',exact:true}).count(),0)
  assert.ok(await claim.evaluate(el=>!!el.closest('.vditor-toolbar')))
  await frame.getByRole('button',{name:'复制正文',exact:true}).waitFor();await shot('04-readonly-toolbar',b)
  for(const [width,height] of [[1024,768],[1366,768],[1920,1080],[2560,1440],[390,844]]){
    await b.setViewportSize({width,height})
    const metrics=await claim.evaluate(el=>{
      const bar=el.closest('.vditor-toolbar'),copy=Array.from(bar.querySelectorAll('button')).find(b=>b.textContent==='复制正文')
      const a=el.getBoundingClientRect(),c=copy.getBoundingClientRect(),t=bar.getBoundingClientRect()
      return {inside:a.x>=0&&a.right<=innerWidth+1&&a.bottom<=t.bottom+1,overlap:a.x<c.right-1&&a.right>c.x+1&&a.y<c.bottom-1&&a.bottom>c.y+1}
    })
    assert.deepEqual(metrics,{inside:true,overlap:false},'readonly buttons '+width)
  }
  await b.setViewportSize({width:1440,height:900})
  await claim.click();const transfer=b.getByRole('dialog',{name:'接管编辑权'});await transfer.waitFor();await b.keyboard.press('Escape')
  assert.equal(await readFile(path.join(nested,'Bravo.md'),'utf8'),'# Bravo\n')
  // A source-protection fallback must not strand the owner without copy/takeover.
  await b.route('**/editor.html',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>isolated handshake timeout</title>'}))
  await b.reload();await b.getByRole('textbox',{name:'源码保护模式'}).waitFor({timeout:28000})
  const fallback=b.locator('.lmd-fallback')
  await fallback.getByRole('button',{name:'复制正文'}).waitFor()
  await fallback.getByRole('button',{name:'接管编辑'}).click();await transfer.waitFor();await b.keyboard.press('Escape')
  await assertLanInert();assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);console.log('Workspace Chromium passed: collapsed tree, watcher, inactive file/tab/folder menus, explicit locate, disk vs draft, safe close cancellation/save failure/removal, reopen, and real owner read-only toolbar.')
}finally{process.chdir(project);await browser?.close();await service?.close();await rm(temp,{recursive:true,force:true,maxRetries:3})}
