// Real owner page and editor, synthetic notes and separate Chrome profile only.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig,confirmClosed,readFixtureFiles} from './frontend-release-evidence.mjs'

const temp=await mkdtemp(path.join(tmpdir(),'lmd-shell-hints-')),notes=path.join(temp,'notes')
const name='长说明 · 快捷键与日常整理.md',markdown='# Synthetic\n\nHover fixture only.\n',errors=[]
const port=await new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})
let app,browser,ctx
try{
  await mkdir(notes);await writeFile(path.join(notes,name),markdown)
  app=await createServer(await fixtureConfig(temp,notes,port))
  await app.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({channel:'chrome',headless:true})
  ctx=await browser.newContext({viewport:{width:1200,height:780},locale:'zh-CN'})
  const p=await ctx.newPage();p.setDefaultTimeout(5000);p.on('pageerror',err=>errors.push(String(err)))
  await p.goto(app.ticket())
  const frame=p.frameLocator('iframe.lmd-editor')
  await frame.getByRole('heading',{name:'Synthetic'}).waitFor()
  const row=p.locator('.recent .file-row').first(),tip=p.getByRole('tooltip')
  const original=await row.getAttribute('title')
  assert.ok(original.includes(name))
  await row.hover();await tip.waitFor()
  console.log('Chrome',browser.version(),'recent hover',JSON.stringify(await tip.evaluate(e=>[e.textContent,getComputedStyle(e).backgroundColor,e.getBoundingClientRect().width])))
  assert.equal(await row.getAttribute('title'),'')
  await p.keyboard.press('Escape');await tip.waitFor({state:'hidden'})
  assert.equal(await row.getAttribute('title'),'','do not bring the native tooltip back under a stationary pointer')
  await p.mouse.move(2,2,{steps:14})
  await p.waitForFunction(t=>document.querySelector('.recent .file-row')?.title===t,original)
  await row.hover();await tip.waitFor()
  assert.equal(await tip.locator('.lmd-hint-caption').innerText(),'qa/'+name)
  assert.match(await tip.locator('.lmd-hint-detail').innerText(),/\d/)
  await tip.hover();assert.ok(await tip.isVisible())
  await p.mouse.move(2,2,{steps:14});await tip.waitFor({state:'hidden'})
  // Keyboard events belong to the document with focus. Start in the editor.
  await frame.locator('.vditor-wysiwyg .vditor-reset p').filter({hasText:'Hover fixture only.'}).first().click()
  const action=frame.locator('.vditor-toolbar__item > .vditor-tooltipped[aria-label]:visible').first()
  await action.hover();const editorTip=frame.locator('#lmd-action-tooltip')
  await editorTip.waitFor()
  assert.equal(await editorTip.locator('span').first().innerText(),await action.getAttribute('aria-label'))
  const key=editorTip.locator('kbd:not([hidden])');if(await key.count()){
    const r=await editorTip.evaluate(e=>[...e.children].map(n=>n.getBoundingClientRect().toJSON()))
    assert.ok(r[1].x>=r[0].right&&r[1].top<r[0].bottom,'shortcut beside label')
  }
  await p.keyboard.press('Escape');await editorTip.waitFor({state:'hidden'})
  await frame.getByRole('heading',{name:'Synthetic'}).hover()
  await action.hover();await editorTip.waitFor()
  await frame.getByRole('heading',{name:'Synthetic'}).hover();await editorTip.waitFor({state:'hidden'})
  await readFixtureFiles(notes,[[name,markdown]]);assert.deepEqual(errors,[])
  console.log('PASS owner recent path + date, same-target dismissal, title restored on leave, editor tool and shortcut, no page errors or note changes')
}finally{
  try{await confirmClosed(ctx,browser,app,port)}
  finally{await rm(temp,{recursive:true,force:true,maxRetries:3})}
}
