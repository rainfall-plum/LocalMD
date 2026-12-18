// Browser regression: App keeps immediate typing and save semantics without serializing
// a second time from the Vditor input callback. All data is disposable.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'

const tmp = await mkdtemp(path.join(os.tmpdir(), 'LocalMD-editor-input-'))
const notes = path.join(tmp, 'notes'), file = path.join(notes, 'synthetic.md')
const paragraph = 'A normal local Markdown paragraph with a short conclusion. '.repeat(12).trimEnd()
const original = Array.from({ length: 200 }, (_, i) => '## Chapter ' + i + '\n\n' + paragraph).join('\n\n') + '\n'
const onDisk = s => Buffer.from('\ufeff' + s.replaceAll('\n', '\r\n'))

let service, browser
try {
  await mkdir(notes)
  await writeFile(file, onDisk(original))
  const cfg = loadConfig('localmd.example.yaml')
  cfg.roots = [{ id: 'notes', path: notes, access: 'edit' }]
  Object.assign(cfg.storage, { stateDir: path.join(tmp, 'state'), imageDir: path.join(tmp, 'images') })
  cfg.ui.mode = 'wysiwyg'
  cfg.save.mode = 'manual'
  cfg.server.port = await new Promise((resolve, reject) => {
    const socket = net.createServer()
    socket.once('error', reject)
    socket.listen(0, '127.0.0.1', () => { const port = socket.address().port; socket.close(() => resolve(port)) })
  })
  service = await createServer(cfg)
  await service.app.listen({ host: '127.0.0.1', port: cfg.server.port })
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.addInitScript(() => {
    if (window === parent) return
    let adapter
    Object.defineProperty(window, 'localLute', {
      configurable: true,
      get() { return adapter },
      set(prepare) {
        adapter = (...args) => {
          const lute = prepare(...args)
          const convert = lute.VditorDOM2Md.bind(lute)
          lute.VditorDOM2Md = (...input) => {
            const current = window.localmdInputProbe
            if (current && input[0]?.length >= 100_000) {
              current.fullConversions++
            }
            return convert(...input)
          }
          return lute
        }
      },
    })
  })
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.goto(service.ticket())
  await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const frame = page.frames().find(x => new URL(x.url()).pathname === '/editor.html')
  assert.ok(frame, 'editor sandbox loaded')
  const pane = frame.locator('.vditor-wysiwyg > .vditor-reset')
  await frame.waitForFunction(() => document.querySelector('.vditor-wysiwyg > .vditor-reset')?.isContentEditable)
  assert.ok(!(await frame.locator('#guard').isVisible()), 'fixture should not trigger format conversion')
  await pane.locator('p').first().click()
  await page.keyboard.press('Home')
  await frame.evaluate(() => { window.localmdInputProbe = { fullConversions: 0 } })
  // Each separate key must cycle through the native input path and Vditor's
  // delayed callback. Check expected conversion calls, not an unreliable timing limit.
  for (const char of 'ABC') {
    await frame.evaluate(() => { window.localmdInputProbe.fullConversions = 0 })
    await page.keyboard.type(char)
    await frame.waitForFunction(() => window.localmdInputProbe.fullConversions >= 2)
    assert.equal(await frame.evaluate(() => window.localmdInputProbe.fullConversions), 2, 'one native + one Vditor conversion per key')
  }

  const editedFirst = await pane.locator('p').first().textContent()
  assert.equal(editedFirst.replace('ABC', ''), paragraph)
  assert.notEqual(editedFirst, paragraph)
  // No pause between the final keystroke and save: the final value must be
  // current even if the delayed Vditor callback has yet to arrive.
  const save = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/content') && r.ok())
  await page.keyboard.type('Z')
  await page.keyboard.press('Control+s')
  await save
  const savedFirst = await pane.locator('p').first().textContent()
  assert.equal(savedFirst.replace('ABCZ', ''), paragraph)
  assert.deepEqual(await readFile(file), onDisk(original.replace(paragraph, savedFirst)), 'exact UTF-8 BOM and CRLF, including final key')
  assert.deepEqual(pageErrors, [])
  console.log('PASS composite rich input: 2 full conversions per key; immediate Ctrl+S; exact BOM/CRLF')
} finally {
  try { await browser?.close() } finally {
    try { await service?.close() } finally { await rm(tmp, { recursive: true, force: true }) }
  }
}
