import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { parse } from 'yaml'
import { createServer } from '../dist/server/server.js'

const root = await mkdtemp(path.join(tmpdir(), 'lmd-nav-polish-'))
const notes = path.join(root, 'notes'), archive = path.join(root, 'archive')
const evidence = process.env.LOCALMD_NAV_POLISH_EVIDENCE
const title = '同名.md', heading = '当前稿', oldHeading = '归档稿'
let service, browser
try {
  await Promise.all([mkdir(notes), mkdir(archive)])
  await Promise.all([
    writeFile(path.join(notes, title), `# ${heading}\n\n内容。\n`),
    writeFile(path.join(archive, title), `# ${oldHeading}\n\n内容。\n`),
    ...Array.from({ length: 70 }, (_, i) => writeFile(path.join(notes, `附件-${i}.md`), `# 附件 ${i}\n`)),
  ])
  await utimes(path.join(notes, title), new Date(), new Date(Date.now() + 2000))
  const cfg = parse(await readFile('localmd.example.yaml', 'utf8'))
  cfg.server.port = await new Promise((resolve, reject) => {
    const listener = net.createServer().once('error', reject)
    listener.listen(0, '127.0.0.1', () => { const { port } = listener.address(); listener.close(() => resolve(port)) })
  })
  cfg.roots = [{ id: '项目', path: notes, access: 'edit' }, { id: '归档', path: archive, access: 'read' }]
  Object.assign(cfg.storage, { stateDir: path.join(root, 'state'), imageDir: path.join(root, 'images') })
  cfg.plantuml.enabled = false
  service = await createServer(cfg)
  await service.app.listen({ host: '127.0.0.1', port: cfg.server.port })
  browser = await chromium.launch({ headless: true, ...(process.env.LOCALMD_BROWSER_EXECUTABLE
    ? { executablePath: process.env.LOCALMD_BROWSER_EXECUTABLE }
    : { channel: process.env.BROWSER_CHANNEL || 'chrome' }) })
  if (evidence) await mkdir(evidence, { recursive: true })
  for (const config of [{ width: 1440, height: 900, touch: false }, { width: 390, height: 844, touch: true }, { width: 320, height: 350, touch: true }]) {
    const { width, height, touch } = config
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, locale: 'zh-CN', colorScheme: width === 320 ? 'dark' : 'light' })
    try {
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      page.setDefaultTimeout(5500)
      const button = name => page.getByRole('button', { name, exact: true })
      const snap = async state => { if (evidence) await page.screenshot({ path: path.join(evidence, `${width}-${state}.png`), animations: 'disabled' }) }
      const editor = page.frameLocator('iframe.lmd-editor')
      const search = page.getByRole('combobox', { name: '搜索文件' })
      await page.goto(service.ticket())
      await editor.getByRole('heading', { name: heading, exact: true }).waitFor()
      if (touch) await button('展开侧栏').click()
      assert.equal(await page.locator('.search-shortcut').isVisible(), !touch)

      const recent = page.locator('.recent .file-row')
      const layout = row => row.evaluate(el => ({ labelX: el.querySelector('.truncate').getBoundingClientRect().x, time: el.querySelector('time')?.textContent, timeRight: el.querySelector('time')?.getBoundingClientRect().right }))
      const before = await layout(recent.first())
      assert.ok(before.time && Number.isFinite(before.timeRight))
      await button('全部').click()
      const after = await layout(recent.first())
      assert.equal(after.time, before.time)
      assert.equal(after.labelX, before.labelX)
      // A narrow scrollbar can occupy the trailing gutter, but text must not jump.
      assert.ok(Math.abs(after.timeRight - before.timeRight) <= 10)
      const matches = await recent.count()
      assert.ok(matches < 72, 'Expanded list should still be virtualized')
      assert.equal(await page.locator('.recent .file-row time').count(), matches)
      await snap('recent')

      await search.fill(title)
      const options = page.getByRole('option')
      await options.nth(1).waitFor()
      await search.press('ArrowDown')
      if (!touch) await options.first().hover()
      await page.waitForFunction(() => {
        const open = document.querySelector('.search-results [aria-current="true"]')
        const candidate = document.querySelector('.search-results [aria-selected="true"]')
        const box = document.querySelector('.search-results')
        return open && candidate && box && open !== candidate && !!open.querySelector('.result-current')
          && getComputedStyle(open).backgroundColor === 'rgba(0, 0, 0, 0)'
          && getComputedStyle(candidate).backgroundColor !== 'rgba(0, 0, 0, 0)'
      })
      await snap('search')
      await search.press('Enter')
      await editor.getByRole('heading', { name: oldHeading, exact: true }).waitFor()
      if (touch) await page.locator('.sidebar').waitFor({ state: 'hidden' })

      await page.keyboard.press('Alt+w')
      await editor.getByRole('heading', { name: heading, exact: true }).waitFor()
      await page.keyboard.press('Alt+w')
      await page.getByRole('heading', { name: '选择一份文档' }).waitFor()
      assert.equal(await page.locator('.empty-keyboard-hint').isVisible(), !touch)
      await snap('empty')
      await button('搜索文件').click()
      await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'combobox')
      assert.equal(await search.getAttribute('aria-expanded'), 'true')
      await search.press('Escape')
      if (touch) await search.press('Escape')
      await button('打开最近修改的文档').click()
      await editor.getByRole('heading', { name: heading, exact: true }).waitFor()
      assert.deepEqual(errors, [])
      console.log(JSON.stringify({ viewport: `${width}x${height}`, touch, before, after, visibleRecent: matches, searchCandidate: '归档/同名.md', emptyActions: '两种入口通过' }))
    } finally { await ctx.close() }
  }
} finally {
  await browser?.close()
  await service?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
