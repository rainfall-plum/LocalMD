// Run after npm run build. This fixture exercises only the production sandbox.
// The server and filesystem adapters are deliberately replaced by a MessagePort peer.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const html = await readFile('dist/web/editor.html', 'utf8')
const hash = await readFile('dist/web/editor.sha256', 'utf8')
const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1]
assert.ok(script)
assert.equal(hash,'sha256-' + createHash('sha256').update(script).digest('base64'))
assert.doesNotMatch(script, /www\.plantuml\.com\/plantuml|unpkg\.com\/vditor@/)
const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true})
try {
  const page = await browser.newPage({viewport:{width:1250,height:840}})
  const errors = []
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text().slice(0,200)) })
  const origin = 'http://127.0.0.1:17680'
  await page.route('**/*', route => {
    switch (route.request().url()) {
      case origin + '/': return route.fulfill({contentType:'text/html', body:'<!doctype html><body></body>'})
      case origin + '/editor.html': return route.fulfill({contentType:'text/html; charset=utf-8', body:html})
      default: errors.push(route.request().url()); return route.abort()
    }
  })
  await page.goto(origin)
  await page.evaluate(() => {
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox','allow-scripts')
    frame.style.cssText = 'width:1100px;height:700px'
    frame.src = '/editor.html'
    window.messages = []
    const {port1,port2} = new MessageChannel()
    window.postState = state => port1.postMessage({type:'state',...state})
    port1.onmessage = ({data}) => {
      window.messages.push(data)
      if (data.type !== 'resource') return
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),c=>c.charCodeAt(0))
      const result = data.kind === 'upload' ? '../images/test.png' : new Blob([bytes],{type:'image/png'})
      port1.postMessage({type:'reply',id:data.id,result})
    }
    frame.onload = () => frame.contentWindow.postMessage({type:'connect',challenge:'verify'},'*',[port2])
    document.body.append(frame)
  })
  await page.waitForFunction(() => window.messages.some(m => m.challenge === 'verify'))
  const editor = page.frameLocator('iframe')
  const state = async (mode,value,readOnly=false) => {
    await page.evaluate(data => { window.messages=[];window.postState(data) }, {mode,value,readOnly})
    await page.waitForFunction(() => window.messages.some(m => m.type === 'ready'))
  }
  const original = '# 测试\n\n段落\n\n| 标题 | 示例 |\n| --- | --- |\n| A | B |'
  await state('wysiwyg',original)
  assert.equal(await editor.locator('#guard').isVisible(), false)
  await editor.locator('h1:visible').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type('123')
  await page.keyboard.press('Control+s')
  await page.waitForFunction(() => window.messages.some(m => m.type === 'save'))
  assert.equal(await page.evaluate(() => window.messages.filter(m=>m.type==='change').at(-1).value),original.replace('测试','测试123'))
  await state('ir')
  await state('sv')
  assert.equal(await editor.locator('textarea.vditor-sv').inputValue(),original.replace('测试','测试123'))
  const code = String.fromCharCode(96).repeat(3)
  const diagram = '![图](../images/local.png)\n\n' + code + 'plantuml\nA -> B\n' + code + '\n'
  for (const mode of ['wysiwyg','ir','sv']) {
    await state(mode,diagram)
    await editor.locator('img[alt="PlantUML 图表"][src^="blob:"]').first().waitFor()
    await editor.locator('img[alt="图"][src^="blob:"]').first().waitFor()
    await state(mode,'# 测试\n\n段落')
    await editor.locator('p:visible,.vditor-sv:visible').first().click()
    await page.keyboard.press('End')
    await editor.locator('input[type=file]').setInputFiles({name:'test.png',mimeType:'image/png',buffer:Buffer.from([1])})
    await page.waitForFunction(() => window.messages.some(m => m.type === 'change' && m.value.includes('![test](../images/test.png)')))
  }
  await state('wysiwyg','<img src="https://example.org/evil" onerror="alert(1)">\n\n![图](https://example.org/abc)\n',true)
  assert.equal(await editor.locator('#editor [onerror], #editor img[src^="http"]').count(),0)
  assert.equal(await editor.locator('.vditor-wysiwyg .vditor-reset').evaluate(e => getComputedStyle(e).opacity),'1')
  assert.equal(await editor.locator('.vditor-wysiwyg .vditor-reset').getAttribute('contenteditable'),'false')
  assert.deepEqual(errors,[])
  console.log('Editor sandbox passed: hash, editing, Ctrl+S, modes, table fidelity, diagrams, images, uploads, read-only and remote blocking.')
} finally {
  await browser.close()
}
