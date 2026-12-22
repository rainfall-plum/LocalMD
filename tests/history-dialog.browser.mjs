/** Real Chromium regression for history and conflict navigation.
 * Requires npm run build. The service, notes, state and Chrome profile are disposable. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { chromium } from 'playwright'
import { verifyHistoryReadRetry } from './history-read-retry.mjs'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'

const fixture = await mkdtemp(path.join(tmpdir(), 'LocalMD-history-dialog-'))
const notes = path.join(fixture, 'notes')
const file = path.join(notes, '交接计划.md')
const original = '# 季度交接\n\n' + Array.from({ length: 80 }, (_, i) => '第 ' + (i + 1) + ' 项：核对到货记录。').join('\n\n') + '\n'
const revised = original.replace('第 77 项：核对到货记录。', '第 77 项：调货截止日推迟。')
const evidence = process.env.LOCALMD_DIALOG_SCREENSHOTS
let service, context
try {
  await mkdir(notes)
  if (evidence) await mkdir(evidence, { recursive: true })
  await writeFile(file, original)
  const config = loadConfig('localmd.example.yaml')
  Object.assign(config.storage, { stateDir: path.join(fixture, 'state'), imageDir: path.join(fixture, 'images') })
  config.roots = [{ id: 'test', path: notes, access: 'edit' }]
  config.save.mode = 'manual'
  config.plantuml.enabled = false
  const reserve = net.createServer()
  await new Promise((resolve, reject) => reserve.once('error', reject).listen(0, '127.0.0.1', resolve))
  config.server.port = reserve.address().port
  await new Promise(resolve => reserve.close(resolve))
  service = await createServer(config)
  await service.app.listen({ port: config.server.port, host: '127.0.0.1' })
  context = await chromium.launchPersistentContext(path.join(fixture, 'chrome'), {
    ...(process.env.LOCALMD_BROWSER_EXECUTABLE
      ? { executablePath: process.env.LOCALMD_BROWSER_EXECUTABLE }
      : { channel: process.env.BROWSER_CHANNEL || 'chrome' }),
    headless: true, viewport: { width: 1920, height: 1080 }, locale: 'en-US'
  })
  await context.route(url => /^https?:/.test(url.href) && url.origin !== service.origin, route => route.abort())
  const page = await context.newPage()
  const options = await context.newPage()
  await options.goto('chrome://settings/appearance')
  const zoom = options.locator('select').filter({ has: options.getByRole('option', { name: '125%', exact: true }) }).first()
  await zoom.selectOption({ label: '100%' })
  await page.goto(service.ticket())
  page.setDefaultTimeout(10000)
  await page.frameLocator('iframe').locator('html[data-mode]').waitFor({ state: 'attached' })

  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const dialog = page.locator('dialog[open]')
  const history = button('版本历史')
  const pre = dialog.locator('.diff pre')
  const jump = button('跳到首处变更', dialog)
  const esc = () => page.keyboard.press('Escape')
  const active = locator => locator.evaluate(node => node === document.activeElement)
  const snap = async name => { if (evidence) await page.screenshot({ path: path.join(evidence, name + '.png'), animations: 'disabled' }) }

  await history.click()
  await dialog.getByText(/暂无历史版本/).waitFor()
  assert.ok(await dialog.evaluate(el => { const {width,height}=el.getBoundingClientRect(); return width<=560 && height<=225 }), 'empty history uses a compact dialog')
  assert.equal(await dialog.getByText(/选择一个历史版本/).count(), 0)
  assert.equal(await button('取消', dialog).count(), 0)
  assert.equal(await button('恢复此版本', dialog).count(), 0)
  await snap('history-empty-desktop')
  await button('关闭', dialog).click()
  assert.ok(await active(history), 'empty history restores focus to the opener')

  await button('分屏预览').click()
  const area = page.frameLocator('iframe').locator('textarea:visible').first()
  async function save(text) {
    await area.fill(text)
    const saved = page.waitForResponse(r => r.ok() && r.request().method() === 'PUT' && r.url().endsWith('/content'))
    await area.press('Control+s')
    await saved
    assert.equal(await readFile(file, 'utf8'), text)
  }
  const measure = () => dialog.evaluate(el => {
    const content = el.querySelector('.diff pre')
    const mark = content.querySelector('.added,.removed')
    const panel = el.getBoundingClientRect()
    return {
      panel: panel.toJSON(),
      viewport: [innerWidth, innerHeight],
      diffScroll: content.scrollTop,
      outerScroll: el.querySelector('.dialog-content').scrollTop,
      windowScroll: window.scrollY,
      topOfDiff: content.getBoundingClientRect().top,
      bottomOfDiff: content.getBoundingClientRect().bottom,
      topOfMark: mark?.getClientRects()[0]?.top ?? null
    }
  })
  async function tabToJump() {
    for (let i = 0; i < 12 && !await active(jump); i++) await page.keyboard.press('Tab')
    assert.ok(await active(jump), 'keyboard can reach the jump without using the pointer')
  }
  async function activateJump(key) {
    const prior = await measure()
    assert.ok(prior.topOfMark > prior.bottomOfDiff, 'fixture initially changes only beyond the visible diff region')
    await page.keyboard.press(key)
    const after = await measure()
    assert.ok(after.diffScroll > prior.diffScroll, 'only the diff scrolls to the first change')
    assert.equal(after.outerScroll, prior.outerScroll)
    assert.equal(after.windowScroll, prior.windowScroll)
    assert.equal(after.topOfDiff, prior.topOfDiff)
    assert.ok(after.topOfMark >= after.topOfDiff - 1 && after.topOfMark < after.bottomOfDiff)
    assert.ok(await active(jump), 'jump does not trap or steal focus')
    await page.keyboard.press('Tab')
    assert.ok(await active(pre), 'diff contents remain independently keyboard-scrollable')
    return after
  }

  await save(revised)
  await history.click()
  await jump.waitFor()
  assert.ok(await dialog.evaluate(el => el.getBoundingClientRect().width >= 800), 'populated desktop history still has space for both panes')
  assert.equal(await pre.textContent().then(t => t.includes('第 1 项') && t.includes('第 80 项')), true, 'full comparison context is still available')
  await tabToJump()
  await activateJump('Enter')
  await snap('history-jump-desktop')
  const restore = button('恢复此版本', dialog)
  await restore.click()
  assert.ok(await active(button('返回', dialog)), 'existing safe confirmation remains intact')
  await esc()
  assert.ok(await active(restore), 'cancel returns to the action that opened confirmation')
  assert.equal(await readFile(file, 'utf8'), revised, 'jump and cancelled confirmation did not change the original')
  await esc()

  await save(original)
  await history.click()
  const versions = dialog.getByRole('group', { name: '版本列表' }).getByRole('button')
  await versions.nth(1).click()
  await dialog.getByText('两个版本的内容相同。', { exact: true }).waitFor()
  assert.equal(await jump.count(), 0, 'an identical document has nowhere to jump')
  assert.equal(await pre.textContent(), original, 'identical history still exposes the original comparison text')
  assert.equal(await restore.isEnabled(), true, 'preserve the existing history restore semantics')
  await snap('history-same-desktop')
  await esc()
  await page.setViewportSize({ width:1280, height:800 })
  await zoom.selectOption({ label:'150%' })
  await page.waitForFunction(() => Math.abs(devicePixelRatio - 1.5) < .015 && Math.abs(visualViewport.scale - 1) < .01)
  await verifyHistoryReadRetry({ page, file, history, dialog, snap })

  await area.fill(original.replace('第 78 项：核对到货记录。', '第 78 项：编辑区版改到北门。'))
  await page.getByText(/草稿已保存/).first().waitFor({ state: 'attached' })
  const onDisk = original.replace('第 78 项：核对到货记录。', '第 78 项：磁盘版改到东门。')
  await writeFile(file, onDisk)
  await button('查看差异').click()
  await jump.waitFor()
  await page.setViewportSize({ width: 1024, height: 768 })
  await zoom.selectOption({ label: '150%' })
  await page.waitForFunction(() => Math.abs(devicePixelRatio - 1.5) < 0.015 && Math.abs(visualViewport.scale - 1) < 0.01)
  await tabToJump()
  const atZoom = await activateJump('Space')
  assert.ok(atZoom.panel.bottom < atZoom.viewport[1], 'close and footer remain inside view at native Chrome 150%')
  assert.equal(await button('保留我的版本', dialog).isEnabled(), true)
  await snap('conflict-jump-1024-native-150')
  await dialog.getByRole('button', { name: '原始版本', exact: true }).click()
  assert.equal((await measure()).diffScroll, 0, 'new comparison does not inherit the previous scroll position')
  await esc()
  assert.equal(await readFile(file, 'utf8'), onDisk, 'reviewing the conflict did not apply a version')
  console.log('History and conflict: compact empty, desktop comparison jump, identical versions, native 150% conflict and safe focus verified.')
} finally {
  await context?.close()
  await service?.close()
  const resolved = await realpath(fixture), parent = await realpath(tmpdir())
  if (path.dirname(resolved).toLowerCase() === parent.toLowerCase() && path.basename(resolved).startsWith('LocalMD-history-dialog-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 350 })
  }
}
