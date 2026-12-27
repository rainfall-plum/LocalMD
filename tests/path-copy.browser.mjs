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
  s.listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(() => port === 17680 ? reject(Error('formal host port is forbidden')) : resolve(port)) })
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
  // This test must only contact its own two loopback services. The visitor
  // origin is admitted only after this test creates its random local listener.
  const loopback = origin => {
    const url = new URL(origin)
    assert.equal(url.protocol,'http:')
    assert.equal(url.hostname,'127.0.0.1')
    assert.notEqual(url.port,'17680')
    assert.equal(url.origin,origin)
    return origin
  }
  const approvedOrigins=new Set([loopback(owner.origin)]),blocked=[]
  await context.route(url=>/^https?:$/.test(url.protocol)&&!approvedOrigins.has(url.origin),route=>{
    blocked.push(new URL(route.request().url()).origin)
    return route.abort()
  })
  await context.addInitScript(() => {
    const state = { calls: [], deny: false }
    const virtual=Object.freeze({
      async writeText(text) {
        if (state.deny) throw new DOMException('Denied by test fixture', 'NotAllowedError')
        state.calls.push(text)
      }
    })
    Object.defineProperty(state,'virtual',{value:virtual})
    Object.defineProperty(window, 'testClipboard', { value: state })
    Object.defineProperty(navigator, 'clipboard', { value: virtual })
    // A clipboard fallback must not escape the in-context recorder on denied writes.
    const exec=document.execCommand
    if(typeof exec==='function')Object.defineProperty(document,'execCommand',{value:function(command,...args){
      if(/^(copy|cut|paste)$/i.test(command))throw new Error('Native clipboard fallback is forbidden by this fixture')
      return Reflect.apply(exec,this,[command,...args])
    }})
  })
  const page = await context.newPage()
  page.setDefaultTimeout(8500)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click()
  const copy = async (control, expected, key) => {
    const n = await page.evaluate(() => {
      if(navigator.clipboard!==testClipboard.virtual||!Object.hasOwn(navigator,'clipboard'))throw Error('Virtual clipboard was not installed')
      return testClipboard.calls.length
    })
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
  const copyCount=await page.evaluate(()=>testClipboard.calls.length)
  // A parent breadcrumb opens the real scoped directory page, not a
  // populated search field. Reopen that directory's sole original document.
  await page.getByTitle('查看 深层目录 中的文件', { exact: true }).click()
  const directory=page.getByRole('region',{name:'目录页',exact:true})
  await directory.getByRole('heading',{name:'深层目录',exact:true}).waitFor()
  const folderTitle=await page.locator('.breadcrumb').getAttribute('title')
  equal(folderTitle,'文档库/深层目录','parent breadcrumb opens the exact folder scope')
  const entry=directory.getByRole('button',{name,exact:true})
  await entry.waitFor()
  equal(await directory.locator('.folder-entry').count(),1,'directory lists only the original fixture')
  equal(await directory.locator('.folder-entry[data-kind=doc]').count(),1,'the only entry is the original Markdown document')
  const entryTitle=await entry.getAttribute('title')
  equal(entryTitle,'深层目录/'+name,'directory entry retains its exact relative path')
  await entry.click()
  await directory.waitFor({state:'hidden'})
  await crumb.waitFor()
  await page.frameLocator('iframe.lmd-editor').getByRole('heading',{name:'路径复制夹具',exact:true}).waitFor()
  equal(await crumb.textContent(),name,'reopening preserves the original filename')
  equal(await page.locator('.breadcrumb').getAttribute('title'),'文档库/深层目录/'+name,'reopening preserves the exact document scope')
  equal(page.url(),originalURL,'reopening the same document preserves its URL')
  equal(await page.evaluate(()=>testClipboard.calls.length),copyCount,'folder and document navigation do not copy paths')
  const navigation={folderTitle,entryTitle,originalURLRestored:page.url()===originalURL,noExtraCopies:true}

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

  const settingsChecks=[]
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 900 })
    if (width < 600) {
      await page.getByRole('button', { name: '设置', exact: true }).waitFor({ state: 'hidden' })
      await openMenu('设置')
    } else await click('设置')
    const local = page.getByRole('dialog', { name: '设置', exact: true })
    await local.getByRole('tab', { name: '文档目录', exact: true }).click()
    const controls = local.getByRole('tabpanel', { name: '文档目录', exact: true })
    // The directory-heading preference has six genuine radios, H1-H6.
    // Copying the root must neither create/remount nor alter any editable
    // controls, and its own wrapper must not become editable.
    const editable='input, select, textarea, [contenteditable=true], [role=switch]'
    const nodes=controls.locator(editable)
    const snapshot=items=>items.map(el=>({tag:el.tagName,type:el.getAttribute('type'),name:el.getAttribute('name'),
      value:el.value,checked:el.checked,disabled:el.disabled,editable:el.isContentEditable}))
    const before=await nodes.evaluateAll(snapshot)
    equal(before.length,6,'only the six directory-heading preference controls exist before copying')
    equal(before.map(v=>[v.tag,v.type,v.value]),['1','2','3','4','5','6'].map(v=>['INPUT','radio',v]),'directory-heading H1-H6 are the existing controls')
    for(const value of [1,2,3,4,5,6])equal(await controls.getByRole('radio',{name:'H'+value,exact:true}).count(),1,'existing named directory-heading choice H'+value)
    equal(before.filter(v=>v.checked).length,1,'one directory-heading choice is selected')
    const identities=await controls.evaluateHandle((el,selector)=>Array.from(el.querySelectorAll(selector)),editable)
    const pathControl=controls.getByRole('button', { name: '复制目录路径：' + root, exact: true })
    await copy(pathControl, root)
    equal(await controls.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, width + ' settings root path fits')
    const after=await nodes.evaluateAll(snapshot)
    const sameNodes=await controls.evaluate((el,{selector,original})=>{
      const current=Array.from(el.querySelectorAll(selector))
      return current.length===original.length&&current.every((node,i)=>node===original[i]&&node.isConnected)
    },{selector:editable,original:identities})
    await identities.dispose()
    equal(sameNodes,true,'copy preserves the same real editable controls')
    equal(after,before,'copy does not create or change editable controls')
    const wrapperSafe=await pathControl.evaluate((el,selector)=>{
      const wrapper=el.closest('.path-copy')
      return !!wrapper&&!el.matches(selector)&&!el.isContentEditable&&!wrapper.querySelector(selector)
    },editable)
    equal(wrapperSafe,true,'the copied path itself exposes no editable control')
    settingsChecks.push({width,before,after,sameNodes,wrapperSafe})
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
  approvedOrigins.add(loopback(origin))
  const catalog = await (await fetch(origin + '/api/visitor/catalog')).json()
  equal(catalog.roots, [{ id: '文档库' }], 'no absolute root path in visitor catalog')
  equal(catalog.docs.length, 1, 'visitor uses the shared synthetic document')
  const g = await context.newPage()
  g.on('pageerror', err => errors.push(err.message))
  await g.goto(origin + '/?doc=' + catalog.docs[0].id)
  equal(await g.evaluate(()=>navigator.clipboard===testClipboard.virtual&&Object.hasOwn(navigator,'clipboard')),true,'guest uses the virtual clipboard too')
  const reader = g.frameLocator('iframe[title="Markdown 阅读器"]')
  await reader.getByRole('heading', { name: '路径复制夹具', exact: true }).waitFor()
  equal((await g.content()).includes(root), false, 'visitor HTML does not include the host path')
  equal(await g.locator('.path-copy-button').count(), 0, 'no owner path control for guest')
  equal(await g.evaluate(() => testClipboard.calls), [], 'guest action does not copy host paths')
  const img = await fetch(origin + '/api/visitor/docs/' + catalog.docs[0].id + '/images?path=' + encodeURIComponent(image))
  equal(img.ok, true, 'valid guest image still renders')
  equal(img.headers.get('x-localmd-image-path'), null, 'guest image response contains no host paths')
  equal(errors, [], 'no uncaught Chrome page errors')
  equal(blocked, [], 'no attempted HTTP requests to unapproved origins')
  console.log(JSON.stringify({ title: 'click-to-copy paths', result: 'pass', checks, chrome: browser.version(),navigation,settingsChecks,blocked,clipboard:'virtual only' }))
} finally {
  await browser?.close()
  await visitor?.close()
  await files?.close()
  await owner?.close()
  if (path.dirname(temp) === base && path.basename(temp).startsWith('LocalMD-path-copy-')) {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
