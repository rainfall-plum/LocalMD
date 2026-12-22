// Save must be an exact Ctrl+S or Meta+S, not a side effect of another chord.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'

const cwd = process.cwd(), tmp = await mkdtemp(path.join(tmpdir(), 'LocalMD-save-shortcut-'))
const notes = path.join(tmp, 'notes'), file = path.join(notes, 'shortcut.md')
const initial = '# Save\n\nText\n', encode = s => Buffer.from('\ufeff' + s.replaceAll('\n', '\r\n'))
const stamp = async () => (await stat(file, {bigint:true})).mtimeNs
const portAt = async port => {
  const socket = net.createServer().listen(port, '127.0.0.1')
  try { await once(socket, 'listening'); return socket.address().port }
  finally { await new Promise(resolve => socket.close(resolve)) }
}
let port, browser, service
try {
  await mkdir(notes); await writeFile(file, encode(initial))
  const cfg = loadConfig('localmd.example.yaml')
  cfg.roots = [{id:'notes', path:notes, access:'edit'}]
  Object.assign(cfg.storage, {stateDir:path.join(tmp,'state'), imageDir:path.join(tmp,'images')})
  Object.assign(cfg.save, {mode:'manual', draftDelayMs:120})
  cfg.lan.sharesFile = path.join(tmp, 'shares.yaml')
  cfg.ui.mode = 'wysiwyg'
  cfg.plantuml.enabled = false
  cfg.server.port = port = await portAt(0)
  if (process.env.LOCALMD_STAGED_ROOT) process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  service = await createServer(cfg); await service.app.listen({host:'127.0.0.1',port})
  browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome', headless:true})
  const ctx = await browser.newContext({viewport:{width:1366,height:768}})
  await ctx.route(u => /^https?:/.test(u.href) && u.origin !== service.origin, route => route.abort())
  const page = await ctx.newPage(), writes = [], errors = []
  page.setDefaultTimeout(8000)
  const isContentPut = r => r.method()==='PUT' && new URL(r.url()).pathname.endsWith('/content')
  ctx.on('request', r => { if (isContentPut(r)) writes.push(r.url()) })
  ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)))
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(service.ticket()); await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const id = new URL(page.url()).searchParams.get('doc'); assert.ok(id)
  const history = () => page.evaluate(async id => {
    const r = await fetch('/api/docs/'+id+'/history'); if (!r.ok) throw Error(String(r.status))
    return (await r.json()).map(row => row.version)
  }, id)
  const frame = page.frameLocator('iframe.lmd-editor'), button = name => page.getByRole('button',{name,exact:true})
  const modes = [
    ['所见即所得','.vditor-wysiwyg > .vditor-reset'],
    ['即时渲染','.vditor-ir > .vditor-reset'],
    ['分屏预览','textarea.vditor-sv'],
    ['源码保护模式',null],
  ]
  let text = initial
  for (let i=0; i<modes.length; i++) {
    const [name,selector] = modes[i]
    if (selector) await button(name).click()
    else {
      // Exercise the actual existing timeout fallback, not a mock textarea.
      await page.route('**/editor.html', route=>route.fulfill({status:503,contentType:'text/plain',body:'Fixture'}))
      await page.reload({waitUntil:'domcontentloaded'})
    }
    const pane = selector ? frame.locator(selector+':visible').first() : page.getByRole('textbox',{name})
    await pane.waitFor({timeout:28000})
    const before = await stamp(), versions = await history(), previousWrites = writes.length
    if (i<2) { await pane.locator('p').filter({hasText:'Text'}).first().click(); await page.keyboard.press('Home') }
    else {
      await pane.click(); await page.keyboard.press('Control+Home')
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Home')
    }
    const marker = String.fromCharCode(65+i)
    const draft = page.waitForResponse(r=>r.request().method()==='PUT' && r.url().includes('/drafts/') && r.ok())
    await page.keyboard.type(marker); await draft // draft already durable; no queued checkpoint to mask an accidental save
    assert.deepEqual(await readFile(file), encode(text))
    for (const chord of ['Control+Shift+KeyS','Control+Alt+KeyS','Control+Meta+KeyS']) {
      await page.keyboard.press(chord)
      // Let both the iframe message and the host's save request reach the server.
      const owner = selector ? page.frames().find(f=>new URL(f.url()).pathname==='/editor.html') : page.mainFrame()
      for (const frame of new Set([owner,page.mainFrame()])) await frame.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
      assert.deepEqual(await history(), versions, name+' '+chord+' wrote a version')
      assert.equal(writes.length,previousWrites,name+' '+chord+' submitted a save')
      assert.equal(await stamp(),before); assert.deepEqual(await readFile(file),encode(text))
      assert.ok(await page.locator('button.save-state').isEnabled(),'edit stays pending')
    }
    // Only the documented shortcut may commit, and only once.
    if (!selector) {
      // React owns the fallback; the host shortcut must not handle this key a second time.
      await page.evaluate(() => {
        window.__hostSawFallbackSave = false
        window.addEventListener('keydown', e => {
          if (e.ctrlKey && e.code==='KeyS') window.__hostSawFallbackSave = true
        }, {once:true})
      })
    }
    const saved = page.waitForResponse(r=>isContentPut(r.request()) && r.ok())
    await page.keyboard.press('Control+KeyS'); await saved
    if (!selector) assert.equal(await page.evaluate(()=>window.__hostSawFallbackSave),false,'fallback handles save only once')
    text = text.replace(/\n\n/, '\n\n'+marker)
    assert.deepEqual(await readFile(file),encode(text),name+' preserves final key, BOM and CRLF')
    assert.equal(writes.length,previousWrites+1); assert.equal((await history()).length,versions.length+1)
    if(i===0) {
      const locked=await ctx.newPage()
      try {
        await locked.goto(page.url());const lf=locked.frameLocator('iframe.lmd-editor')
        await lf.getByRole('button',{name:'接管编辑',exact:true}).waitFor()
        await lf.getByText(marker+'Text',{exact:true}).first().click()
        const finalStamp = await stamp(), finalVersions = await history()
        await locked.keyboard.press('Control+KeyS')
        for (const view of locked.frames())
          await view.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        assert.deepEqual(await history(),finalVersions); assert.equal(await stamp(),finalStamp)
        assert.equal(writes.length,previousWrites+1)
        assert.deepEqual(await readFile(file),encode(text))
      } finally { await locked.close() }
    }
    console.log('PASS',name,': modified chords preserve dirty state/history/disk; Ctrl+S writes once')
  }
  assert.deepEqual(errors,[]); await ctx.close()
} finally {
  try { await browser?.close() } finally {
    try { await service?.close() } finally {
      process.chdir(cwd)
      if(port) assert.equal(await portAt(port),port)
      assert.equal(path.dirname(path.resolve(tmp)),path.resolve(tmpdir()))
      assert.ok(path.basename(tmp).startsWith('LocalMD-save-shortcut-'))
      await rm(tmp,{recursive:true,force:true,maxRetries:4})
    }
  }
}
