// Real UI flow, an isolated LocalMD service, and actual Markdown on disk.
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { chromium } from 'playwright'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'
import { fixtureWriteLease } from './browser-fixture-write-lease.mjs'
const dir=await mkdtemp(path.join(os.tmpdir(),'LocalMD-qa007-e2e-'))
const notes=path.join(dir,'notes'),disk=path.join(notes,'Fixture.md')
const filler=Array.from({length:32},(_,i)=>'Paragraph '+i+' stays unchanged.').join('\n\n')
const body='# Fixture\n\n[Authored link](#ADDED-ANCHOR)\n\n[Ordinary link](#named-destination)\n\n'+filler+'\n\n## Named Destination\n\nEditable body.\n\n'+filler+'\n'
let browser,service
const errors=[],results=[]
try {
  await mkdir(notes);await writeFile(disk,body)
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.ui.mode='wysiwyg';cfg.save.mode='manual';cfg.plantuml.enabled=false
  cfg.server.port=await new Promise((res,rej)=>{const n=net.createServer();n.once('error',rej);n.listen(0,'127.0.0.1',()=>{const p=n.address().port;n.close(()=>res(p))})})
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({channel:'chrome',headless:true})
  const ctx=await browser.newContext({viewport:{width:1366,height:768},colorScheme:'dark'})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  const page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(9000)
  await page.goto(service.ticket())
  const fr=page.frameLocator('iframe.lmd-editor'),wys=fr.locator('.vditor-wysiwyg > .vditor-reset:visible')
  await fixtureWriteLease(page,fr)
  const b=name=>page.getByRole('button',{name,exact:true}), labels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
  const ready=()=>page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  await ready()
  const h2=wys.getByRole('heading',{name:'Named Destination',exact:true})
  await h2.click()
  const field=fr.getByRole('textbox',{name:'标题锚点',exact:true})
  await field.waitFor();await field.click()
  await page.keyboard.type('added-anchor')
  await page.keyboard.press('Escape')
  assert.equal(await h2.evaluate(el=>el.parentElement===document.activeElement),true,'Esc returns focus to the content editor')
  assert.equal(await h2.getAttribute('data-id'),'added-anchor')
  assert.equal(await readFile(disk,'utf8'),body)
  const saved=page.waitForResponse(r=>r.url().endsWith('/content')&&r.request().method()==='PUT'&&r.ok())
  await page.keyboard.press('Control+s');await saved
  const after=await readFile(disk,'utf8')
  const expected=body.replace('## Named Destination\n','## Named Destination {added-anchor}\n')
  assert.equal(after,expected,'only the authored id line may change on disk')
  results.push('typed property, Escape, Ctrl+S, exact bytes')
  await page.reload();await ready()
  await fixtureWriteLease(page,fr)
  await ready()
  assert.equal(await fr.locator('#guard').isVisible(),false,'persisted native id must round-trip without source warning')
  for (const mode of ['wysiwyg','ir','sv','reader']){
    if(mode==='reader'){await b('更多').click();await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await fr.locator('html[data-reading=yes]').waitFor()}
    else{await b(labels[mode]).click();await fr.locator('html[data-mode='+mode+']').waitFor()}
    await ready()
    const pane=mode==='wysiwyg'?wys:mode==='ir'?fr.locator('.vditor-ir > .vditor-reset:visible'):fr.locator('.vditor-preview > .vditor-reset:visible')
    const box=el=>el.evaluate(e=>{const b=e.getBoundingClientRect(),top=e.closest('.vditor-content').getBoundingClientRect().top;return b.height>0&&b.top>=top-1&&b.bottom<=innerHeight+1})
    const jump=label=>mode==='ir'?pane.locator('.vditor-ir__link').filter({hasText:label}):pane.getByRole('link',{name:label,exact:true})
    const options={modifiers:mode==='wysiwyg'||mode==='ir'?['Control']:[]}

    const h=pane.locator('h2').first()
    await h.waitFor()
    await jump('Authored link').click(options)
    assert.equal(await box(h),true,mode+' custom persisted anchor jump')
    await jump('Ordinary link').click(options)
    assert.equal(await box(h),true,mode+' preserved normal title alias jump')
    if (mode==='reader'){
      await h.click()
      await page.keyboard.press('Escape')
      await fr.locator('html[data-reading=yes]').waitFor({state:'hidden'})
      assert.equal(await b('退出阅读模式').isVisible(),false)
    }
    assert.equal(await readFile(disk,'utf8'),after,mode+' navigation must not alter bytes')
    assert.equal(ctx.pages().length,1)
    results.push(mode+' authored and ordinary anchors without disk changes or new tabs')
  }
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({passed:results.length,results,chrome:browser.version()}))
} finally {
  try {await browser?.close()}
  finally {try {await service?.close()} finally {
    if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('LocalMD-qa007-e2e-'))await rm(dir,{recursive:true,force:true,maxRetries:3})
  }}
}
