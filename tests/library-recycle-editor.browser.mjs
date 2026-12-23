// End-to-end recycle QA. All originals, backend state and browser profiles are disposable.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm,utimes} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-recycle-editor-')), root=path.join(tmp,'notes')
const disk=n=>path.join(root,n+'.md'), original=n=>n+' original\n', edited=n=>n+' 最新编辑\n'
let service,browser
try {
  await mkdir(root)
  for(const n of ['active','background','keep','blocked','foreign','conflict','only'])await writeFile(disk(n),original(n))
  await utimes(disk('keep'),new Date(),new Date(Date.now()+1000))
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:root,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan={host:'192.0.2.1',port:17682,sharesFile:path.join(tmp,'shares.yaml')}
  cfg.ui.mode='sv';cfg.save.mode='manual';cfg.plantuml.enabled=false
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail).listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
  service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
  const ctx=await browser.newContext({viewport:{width:1440,height:900}})
  const errors=[],ops=[]
  const record=p=>{p.setDefaultTimeout(9000);p.on('pageerror',e=>errors.push(e.message))}
  const p=await ctx.newPage();record(p);await p.goto(service.ticket())
  const body=page=>page.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible')
  const current=p.locator('.breadcrumb [aria-current=page]'),dialog=p.getByRole('dialog')
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true})
  const row=(n,page=p)=>page.locator('.tree-body [data-menu-doc]').filter({hasText:n+'.md'})
  const expand=async page=>{const folder=page.locator('[data-menu-folder="notes"]');if(await folder.getAttribute('aria-expanded')!=='true')await folder.click()}
  const open=async n=>{await row(n).click();await current.filter({hasText:n+'.md'}).waitFor();await body(p).waitFor()}
  const start=async (n,page=p)=>{await row(n,page).press('Shift+F10');await page.getByRole('menuitem',{name:'移到回收站',exact:true}).click();await button(page.getByRole('dialog'),'移到回收站').click()}
  const cancel=async()=>{await button(dialog,'取消').click();await dialog.waitFor({state:'hidden'})}
  const restore=async n=>{
    await button(p.locator('footer.side-bottom'),'设置').click();await dialog.getByRole('tab',{name:'存储与维护',exact:true}).click()
    await button(dialog,'回收站').click()
    await button(dialog.locator('.lh-recycle').filter({hasText:n+'.md'}),'还原').click()
    await dialog.getByText('回收站为空',{exact:true}).waitFor()
    assert.deepEqual(await readFile(disk(n)),Buffer.from(edited(n)))
    await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
  }
  await current.waitFor();await expand(p)
  p.on('request',r=>{
    const u=new URL(r.url()).pathname
    if(r.method()==='PUT' && u.endsWith('/content'))ops.push('save')
    if(r.method()==='POST' && u.endsWith('/lease') && r.postDataJSON()?.action==='release')ops.push('release')
    if(r.method()==='POST' && u.endsWith('/library/files') && r.postDataJSON()?.action==='trash')ops.push('trash')
  })
  for(const n of ['active','background']){
    await open(n);await body(p).fill(edited(n))
    if(n==='background')await open('keep')
    ops.length=0;await start(n);await dialog.waitFor({state:'hidden'})
    assert.deepEqual(ops,['save','release','trash'])
    await current.filter({hasText:'keep.md'}).waitFor()
    assert.equal(await p.locator('.tabs [data-menu-doc]').filter({hasText:n+'.md'}).count(),0)
    await assert.rejects(readFile(disk(n)),{code:'ENOENT'});await restore(n)
    console.log('PASS '+n+' unsaved document: save, confirmed release, move, close only target, restore exact bytes')
  }

  await open('blocked');await body(p).fill(edited('blocked'))
  const saveRoute='**/api/docs/*/content'
  await p.route(saveRoute,r=>r.request().method()==='PUT'?r.fulfill({status:507,json:{code:'SAVE_TEST',message:'模拟保存失败'}}):r.continue())
  ops.length=0;await start('blocked');await dialog.getByRole('alert').waitFor()
  assert.deepEqual(ops,['save']);assert.equal(await readFile(disk('blocked'),'utf8'),original('blocked'))
  await cancel();assert.equal(await body(p).inputValue(),edited('blocked'));await p.unroute(saveRoute)
  const fileRoute='**/api/library/files'
  await p.route(fileRoute,r=>r.fulfill({status:409,json:{code:'SHARED',message:'请先取消共享'}}))
  ops.length=0;await start('blocked');await dialog.getByText('请先取消共享',{exact:true}).waitFor()
  assert.deepEqual(ops,['save','release','trash']);await cancel()
  assert.equal(await readFile(disk('blocked'),'utf8'),edited('blocked'))
  await body(p).fill('still editable\n');await p.unroute(fileRoute)
  console.log('PASS save failure never releases or deletes; rejected move retains saved bytes, tab, and editability')

  // A separate window owns this document. Neither a closed item nor a local read-only
  // copy may release that lease or interfere with the other window's unsaved text.
  const other=await ctx.newPage();record(other)
  const link=new URL(p.url());link.searchParams.set('doc',await row('foreign').getAttribute('data-menu-doc'))
  await other.goto(link.toString());await body(other).fill(edited('foreign'))
  ops.length=0;await start('foreign');await dialog.getByRole('alert').waitFor();assert.deepEqual(ops,['trash']);await cancel()
  await row('foreign').click();await current.filter({hasText:'foreign.md'}).waitFor()
  await p.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true}).waitFor()
  ops.length=0;await start('foreign');await dialog.getByRole('alert').waitFor();assert.deepEqual(ops,[]);await cancel()
  assert.equal(await readFile(disk('foreign'),'utf8'),original('foreign'))
  assert.equal(await body(other).inputValue(),edited('foreign'))
  console.log('PASS foreign lease: no takeover, no data loss, both closed and read-only local targets rejected')

  await open('conflict');await body(p).fill(edited('conflict'));await writeFile(disk('conflict'),'external\n')
  await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await button(p,'查看差异').waitFor()
  ops.length=0;await start('conflict');await dialog.getByRole('alert').waitFor();assert.deepEqual(ops,[]);await cancel()
  assert.equal(await readFile(disk('conflict'),'utf8'),'external\n');assert.equal(await body(p).inputValue(),edited('conflict'))
  console.log('PASS unresolved conflict preserves both versions and issues no write')

  const solo=await ctx.newPage();record(solo)
  link.searchParams.set('doc',await row('only').getAttribute('data-menu-doc'))
  await solo.goto(link.toString());await body(solo).fill(edited('only'));await expand(solo);await start('only',solo)
  await solo.getByRole('dialog').waitFor({state:'hidden'});await solo.locator('iframe.lmd-editor').waitFor({state:'detached'})
  assert.equal(new URL(solo.url()).searchParams.has('doc'),false);assert.deepEqual(errors,[])
  console.log('PASS last document closes the editor and clears the document URL; zero page errors')
} finally {await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
