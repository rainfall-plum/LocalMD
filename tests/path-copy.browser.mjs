// Chrome against a disposable LocalMD owner server and its actual visitor routes.
// Clipboard writes are captured in the browser context, never sent to the system clipboard.
import assert from 'node:assert/strict'
import { createServer as allocate } from 'node:net'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { stringify } from 'yaml'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'
import { Storage } from '../dist/server/storage.js'
import { LanPolicy } from '../dist/server/lan-policy.js'
import { createVisitorRoutes } from '../dist/server/lan-server.js'

const base = await realpath(os.tmpdir())
const temp = await mkdtemp(path.join(base, 'LocalMD-path-copy-'))
const root = path.join(temp, '项目 文件')
const folder = path.join(root, '深层目录')
const name = '说明 与 emoji-📝.md', filename = path.join(folder, name)
const image = '带 空格.png'
const markdown = '# 路径复制夹具\n\n![试图](<' + image + '>)\n\n![缺图](<缺 图.png>)\n'
const evidence = process.env.LOCALMD_PATH_COPY_EVIDENCE
let owner, visitor, files, browser, checks = 0
const equal = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++ }
const nextPort = () => new Promise((resolve, reject) => {
  const s = allocate()
  s.on('error', reject)
  s.listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(() => resolve(port)) })
})
async function config(profile, enabled) {
  const configFile = path.join(temp, profile + '.yaml')
  const sharesFile = path.join(temp, profile + '-shares.yaml')
  await writeFile(configFile, stringify({
    server: { port: await nextPort() }, roots: [{ id: '文档库', path: root, access: 'read' }],
    storage: { imageDir: path.join(temp, profile + '-images'), stateDir: path.join(temp, profile + '-state') },
    lan: { sharesFile }, plantuml: { enabled: false }
  }))
  await writeFile(sharesFile, stringify({
    version: 1, enabled, files: [], folders: enabled ? [{ root: '文档库', path: '深层目录' }] : [], excludeFiles: []
  }))
  const cfg = loadConfig(configFile)
  return { cfg, sharesFile }
}
try {
  await mkdir(folder, { recursive: true })
  await writeFile(filename, markdown)
  await writeFile(path.join(folder, image), await sharp({
    create: { width: 60, height: 30, channels: 3, background: '#727c76' }
  }).png().toBuffer())
  const { cfg } = await config('owner', false)
  owner = await createServer(cfg)
  await owner.app.listen({ host: '127.0.0.1', port: cfg.server.port })

  browser = await chromium.launch({
    headless: true, ...(process.env.LOCALMD_BROWSER_EXECUTABLE
      ? { executablePath: process.env.LOCALMD_BROWSER_EXECUTABLE } : { channel: process.env.BROWSER_CHANNEL || 'chrome' })
  })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })
  await context.addInitScript(() => {
    const state = { calls: [], deny: false }
    Object.defineProperty(window, 'testClipboard', { value: state })
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) {
        if (state.deny) throw new DOMException('Denied by test fixture', 'NotAllowedError')
        state.calls.push(text)
      }
    }})
  })
  const page = await context.newPage()
  page.setDefaultTimeout(8500)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click()
  const copy = async (control, expected, key) => {
    const n = await page.evaluate(() => testClipboard.calls.length)
    if (key) { await control.focus(); await control.press(key) }
    else await control.click({ button: 'left' })
    await page.waitForFunction(n => testClipboard.calls.length > n, n)
    equal(await page.evaluate(n => testClipboard.calls.slice(n), n), [expected], 'copies the expected value exactly once')
  }
  const close = () => page.keyboard.press('Escape')
  const openMenu = async action => {
    await click('更多')
    await page.getByRole('menuitem', { name: action, exact: true }).click()
  }

  await page.goto(owner.ticket())
  const crumb = page.locator('.breadcrumb [aria-current=page]')
  await crumb.waitFor()
  const originalURL = page.url()
  await copy(crumb, filename)
  await page.locator('.workspace-toast').getByText('已复制路径', { exact: true }).waitFor()
  if (evidence) {
    await mkdir(evidence, { recursive: true })
    await page.screenshot({ path: path.join(evidence, '01-路径复制反馈.png'), animations: 'disabled' })
  }
  equal(page.url(), originalURL, 'path copy must not navigate')
  equal(await crumb.textContent(), name, 'the breadcrumb retains the filename')
  await page.getByTitle('查看 深层目录 中的文件', { exact: true }).click()
  const query = page.getByRole('combobox', { name: '搜索文件' })
  equal(await query.inputValue(), '文档库/深层目录/', 'parent breadcrumbs still search')
  await close()

  await openMenu('文档信息')
  const info = page.getByRole('dialog', { name: '文档信息', exact: true })
  const pathButton = info.getByRole('button', { name: '复制文件路径：' + filename, exact: true })
  await copy(pathButton, filename, 'Enter')
  await info.locator('[data-copy-state=success]').waitFor()
  if (evidence) await info.screenshot({ path: path.join(evidence, '02-文档路径已复制.png'), animations: 'disabled' })
  equal(await pathButton.evaluate(el => el === document.activeElement), true, 'keyboard focus does not move')
  await page.evaluate(() => { testClipboard.deny = true })
  await pathButton.click()
  await info.getByText('无法访问剪贴板，请检查浏览器权限。', { exact: true }).waitFor()
  equal(await page.evaluate(() => testClipboard.calls.at(-1)), filename, 'clipboard failure leaves the last valid write intact')
  await page.evaluate(() => { testClipboard.deny = false })
  await copy(pathButton, filename, 'Space')
  await close()

  const folders = page.locator('aside [data-menu-folder]')
  const rootRow = folders.filter({ hasText: '文档库' }).first()
  if (await rootRow.getAttribute('aria-expanded') !== 'true') await rootRow.click()
  await folders.filter({ hasText: '深层目录' }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '目录信息', exact: true }).click()
  const infoDir = page.getByRole('dialog', { name: '目录信息', exact: true })
  await copy(infoDir.getByRole('button', { name: '复制目录路径：' + folder, exact: true }), folder)
  await close()

  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 900 })
    if (width < 600) {
      await page.getByRole('button', { name: '设置', exact: true }).waitFor({ state: 'hidden' })
      await openMenu('设置')
    } else await click('设置')
    const local = page.getByRole('dialog', { name: '设置', exact: true })
    await local.getByRole('tab', { name: '文档目录', exact: true }).click()
    const controls = local.getByRole('tabpanel', { name: '文档目录', exact: true })
    await copy(controls.getByRole('button', { name: '复制目录路径：' + root, exact: true }), root)
    equal(await controls.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, width + ' settings root path fits')
    equal(await controls.locator('input, select, textarea, [contenteditable=true], [role=switch]').count(), 0, 'copy does not create editable controls')
    await close()
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await openMenu('文档图片')
  const gallery = page.getByRole('dialog', { name: '文档图片', exact: true })
  await copy(gallery.getByRole('button', { name: '复制图片引用：' + image, exact: true }), image)
  await copy(gallery.getByRole('button', { name: '复制图片引用：缺 图.png', exact: true }), '缺 图.png')
  await click('预览 ' + image, gallery)
  const preview = page.getByRole('dialog', { name: '图片预览', exact: true })
  await copy(preview.getByRole('button', { name: '复制图片引用：' + image, exact: true }), image)
  await close()
  await close()
  equal(await readFile(filename, 'utf8'), markdown, 'the original fixture remains unchanged')

  const guest = await config('guest', true)
  files = new Storage(guest.cfg)
  await files.start()
  visitor = await createVisitorRoutes({ files, policy: new LanPolicy(guest.sharesFile), web: path.resolve('dist/web') })
  const origin = await visitor.listen({ host: '127.0.0.1', port: 0 })
  const catalog = await (await fetch(origin + '/api/visitor/catalog')).json()
  equal(catalog.roots, [{ id: '文档库' }], 'no absolute root path in visitor catalog')
  equal(catalog.docs.length, 1, 'visitor uses the shared synthetic document')
  const g = await context.newPage()
  g.on('pageerror', err => errors.push(err.message))
  await g.goto(origin + '/?doc=' + catalog.docs[0].id)
  const reader = g.frameLocator('iframe[title="Markdown 阅读器"]')
  await reader.getByRole('heading', { name: '路径复制夹具', exact: true }).waitFor()
  equal((await g.content()).includes(root), false, 'visitor HTML does not include the host path')
  equal(await g.locator('.path-copy-button').count(), 0, 'no owner path control for guest')
  equal(await g.evaluate(() => testClipboard.calls), [], 'guest action does not copy host paths')
  const img = await fetch(origin + '/api/visitor/docs/' + catalog.docs[0].id + '/images?path=' + encodeURIComponent(image))
  equal(img.ok, true, 'valid guest image still renders')
  equal(img.headers.get('x-localmd-image-path'), null, 'guest image response contains no host paths')
  equal(errors, [], 'no uncaught Chrome page errors')
  console.log(JSON.stringify({ title: 'click-to-copy paths', result: 'pass', checks, chrome: browser.version() }))
} finally {
  await browser?.close()
  await visitor?.close()
  await files?.close()
  await owner?.close()
  if (path.dirname(temp) === base && path.basename(temp).startsWith('LocalMD-path-copy-')) {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
