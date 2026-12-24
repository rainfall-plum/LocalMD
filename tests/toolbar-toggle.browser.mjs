// Real owner UI: the saved toolbar setting is a default, not a lost toggle.
import assert from 'node:assert/strict'
import path from 'node:path'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const base=await realpath(tmpdir()),tmp=await mkdtemp(path.join(base,'LocalMD-toolbar-toggle-')),notes=path.join(tmp,'notes'),ro=path.join(tmp,'readonly')
const source=Buffer.from('# 标题\n\n普通正文。\n\n## 小标题\n\n- [ ] 任务\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n')
const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'notes',path:notes,access:'edit'},{id:'readonly',path:ro,access:'read'}]
Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
const modes=[['wysiwyg','所见即所得'],['ir','即时渲染'],['sv','分屏预览']],checks=[],errors=[],external=[],writes=[]
let browser,service,context,page
const mark=msg=>{checks.push(msg);console.log('PASS '+msg)}
try{
  await mkdir(notes);await mkdir(ro);await writeFile(path.join(notes,'sample.md'),source);await writeFile(path.join(ro,'locked.md'),source)
  cfg.server.port=await new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})});assert.notEqual(cfg.server.port,17680)
  service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  context=await browser.newContext({viewport:{width:1440,height:900}});await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
  await context.addInitScript(()=>{if(window===parent&&localStorage.getItem('localmd.ui.allowMarkdownConversion')===null)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')})
  page=await context.newPage();page.setDefaultTimeout(9000);page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.request().method()==='PUT'&&/\/api\/docs\/[^/]+\/content$/.test(new URL(r.url()).pathname))writes.push(r.status())})
  const f=page.frameLocator('iframe.lmd-editor'),toolbar=f.locator('.vditor-toolbar'),toggle=f.locator('.lmd-more-tools')
  const control=type=>toolbar.locator('[data-type='+type+']'),dialog=page.getByRole('dialog',{name:'设置',exact:true}),btn=name=>page.getByRole('button',{name,exact:true})
  const ready=()=>page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  async function open(name){await page.keyboard.press('Control+k');await page.getByRole('combobox').first().fill(name+'.md');await page.getByRole('option').filter({hasText:name+'.md'}).first().click();await page.waitForFunction(n=>document.title===n,name);await ready()}
  async function settings(){if(await btn('设置').isVisible())await btn('设置').click();else{await btn('更多').click();await page.getByRole('menuitem',{name:'设置',exact:true}).click()}await dialog.waitFor()}
  async function closeSettings(){await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await ready()}
  async function preference(label,value){await settings();await dialog.getByRole('tab',{name:'编辑与保存',exact:true}).click();await dialog.getByRole('radiogroup',{name:'编辑工具栏',exact:true}).getByRole('radio',{name:label,exact:true}).click();await closeSettings();await f.locator('html[data-toolbar='+value+']').waitFor({state:'attached'})}
  async function mode(key,label){await btn(label).click();await f.locator('html[data-mode='+key+']').waitFor({state:'attached'});await ready()}
  async function expanded(want){
    await f.locator('html[data-tools-expanded='+(want?'yes':'no')+']').waitFor({state:'attached'});await toggle.waitFor();assert.equal(await toggle.count(),1);assert.equal(await toggle.textContent(),want?'收起':'更多格式');assert.equal(await toggle.getAttribute('aria-expanded'),String(want));assert.ok(await control('headings').isVisible());assert.ok(await control('bold').isVisible());
    for(const type of ['strike','ordered-list','check','lmd-fold','inline-code','upload','table','line'])assert.equal(await control(type).isVisible(),want,type)
    const g=await toggle.evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest('.vditor-toolbar').getBoundingClientRect();return {inside:r.x>=p.x&&r.right<=p.right+1&&r.y>=p.y&&r.bottom<=p.bottom+1,hit:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),w:r.width,h:r.height}})
    assert.ok(g.inside&&g.hit&&g.w>25&&g.h>15,JSON.stringify(g))
  }
  await page.goto(service.ticket());await ready();await open('sample')
  for(const [w,h] of [[1440,900],[390,844]]){
    await page.setViewportSize({width:w,height:h});await ready()
    // The responsive host rerenders the sidebar after matchMedia changes.
    // Assert its real narrow state before discovering the still-required
    // Settings entry; every following radio/menu/pointer assertion is unchanged.
    if(w===390){await btn('展开侧栏').waitFor();await btn('设置').waitFor({state:'hidden'})}
    await preference('精简','compact');await expanded(false);await toggle.click();await expanded(true);await toggle.click();await expanded(false)
    await preference('完整','full');await expanded(true)
    for(const [key,label] of modes){
      await mode(key,label);await expanded(true)
      await toggle.click();await expanded(false)
      await toggle.focus();await page.keyboard.press('Enter');await expanded(true)
      await toggle.focus();await page.keyboard.press('Space');await expanded(false)
      await toggle.click();await expanded(true)
      mark(w+' '+key+' full preference, real pointer/Enter/Space, geometry, all compact/advanced controls')
    }
    await toggle.click();await expanded(false)
    // A change unrelated to toolbar preference must not undo the live collapse.
    await settings();await dialog.getByRole('tab',{name:'外观',exact:true}).click();await dialog.getByRole('radio',{name:w===1440?'深色':'浅色',exact:true}).click();await closeSettings();await expanded(false)
    await mode('wysiwyg','所见即所得');await expanded(false)
    await btn('更多').click();await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await f.locator('html[data-reading=yes]').waitFor({state:'attached'});await toolbar.waitFor({state:'hidden'});assert.equal(await toggle.isVisible(),false)
    await btn('退出阅读模式').click();await f.locator('html[data-reading=no]').waitFor({state:'attached'});await ready();await expanded(false)
    await preference('隐藏','hidden');await toolbar.waitFor({state:'hidden'});assert.equal(await toggle.isVisible(),false)
    await preference('完整','full');await expanded(true);await toggle.click();await expanded(false)
    await page.reload();await ready();await f.locator('html[data-toolbar=full]').waitFor({state:'attached'});await expanded(true)
    mark(w+' theme and editor changes keep temporary choice; reading/hidden exclude toggle; new setting and reload restore full default')
  }
  await page.setViewportSize({width:1440,height:900});await open('locked');await f.locator('#editor.locked').waitFor();assert.equal(await toggle.isVisible(),false);mark('read-only host does not expose toolbar toggle')
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(await readFile(path.join(notes,'sample.md')),source);assert.deepEqual(await readFile(path.join(ro,'locked.md')),source)
  console.log(JSON.stringify({browser:browser.version(),checks:checks.length,writes,errors,external}))
}finally{
  await page?.close().catch(()=>{});await context?.close().catch(()=>{});await browser?.close().catch(()=>{});await service?.close().catch(()=>{})
  const proof=await realpath(tmp);assert.equal(path.dirname(proof).toLowerCase(),base.toLowerCase());assert.ok(path.basename(proof).startsWith('LocalMD-toolbar-toggle-'));await rm(proof,{recursive:true,force:true,maxRetries:4,retryDelay:150})
}
