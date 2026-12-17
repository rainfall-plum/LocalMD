// Modal accessibility / loss prevention. Windows + installed Chrome, same as test:browser.
// Run after build, or pass --isolated-build to compile a separate front end in TEMP.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const root = process.cwd()
const phase=process.env.LOCALMD_POPUP_CAPTURE
const screenshots=phase ? path.join(root,'docs','screenshots','popup-review',phase) : undefined
if(screenshots) await mkdir(screenshots,{recursive:true})
const dir = await mkdtemp(path.join(tmpdir(), 'LocalMD-dialog-'))
const cfg = loadConfig(path.join(root, 'localmd.example.yaml'))
const notes = path.join(dir, 'notes')
const file = path.join(notes, '交接记录.md')
const original = '# 交接记录\n\n这是一个用于验收的隔离文件。\n\n![测试图片](样图.png)\n'
let browser, service
try {
  await mkdir(notes)
  await writeFile(file, original)
  await sharp({ create:{ width:1120, height:430, channels:3, background:'#c9d9cb' } }).png().toFile(path.join(notes,'样图.png'))
  if (process.env.LOCALMD_STAGED_ROOT) {
    process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  } else if (process.argv.includes('--isolated-build')) {
    const out = path.join(dir, 'dist', 'web')
    const { build } = await import('vite')
    await build({ root: path.join(root, 'web'), logLevel: 'warn', build: { outDir: out, emptyOutDir: false } })
    for (const name of ['editor.html', 'editor.sha256']) await copyFile(path.join(root, 'dist', 'web', name), path.join(out, name))
    process.chdir(dir)
  }
  cfg.roots = [{ id: 'test', path: notes, access: 'edit' }]
  cfg.storage.stateDir = path.join(dir, 'state')
  cfg.storage.imageDir = path.join(dir, 'images')
  cfg.save.mode = 'manual'
  const probe = net.createServer()
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve))
  cfg.server.port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  service = await createServer(cfg)
  await service.app.listen({ port: cfg.server.port, host: '127.0.0.1' })
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 } })
  await page.context().route(url => /^https?:/.test(url.href) && url.origin !== service.origin, route => route.abort())
  page.setDefaultTimeout(14000)
  await page.goto(service.ticket())
  await page.locator('iframe').waitFor()
  const shot=async(name)=>{if(screenshots) await page.screenshot({path:path.join(screenshots,name+'.png'),animations:'disabled'})}
  const panelLayout=async(dlg,label)=>{
    if(phase==='before') return
    const fit=await dlg.evaluate(el=>{
      const b=el.getBoundingClientRect(), foot=el.querySelector(':scope > footer')
      if(!foot) return {fits:false,controls:false}
      const fb=foot.getBoundingClientRect()
      const buttons=[...foot.querySelectorAll('button')].filter(btn=>btn.getClientRects().length)
      return {fits:b.left>=-1&&b.right<=innerWidth+1&&b.top>=-1&&b.bottom<=innerHeight+1,
        controls:buttons.length>0&&buttons.every(btn=>{const r=btn.getBoundingClientRect();return r.left>=b.left-1&&r.right<=b.right+1&&r.top>=fb.top-1&&r.bottom<=Math.min(fb.bottom,innerHeight)+1&&r.height>=30})}
    })
    assert.deepEqual(fit,{fits:true,controls:true},label+' actions must fit and remain reachable')
  }
  const settings = page.getByRole('button', { name: /^(设置|工作区配置)$/ }).first()
  await settings.click()
  let dlg = page.getByRole('dialog', { name: '工作区配置' })
  await dlg.waitFor()
  assert.equal(await dlg.locator('h2').evaluate(el => el === document.activeElement), true, 'initial focus is a non-destructive heading')
  await panelLayout(dlg,'desktop settings')
  await shot('settings-light')
  await page.keyboard.press('Shift+Tab')
  assert.equal(await dlg.getByRole('button', { name:'完成' }).evaluate(el => el === document.activeElement), true, 'reverse wraps to last control')
  await page.keyboard.press('Tab')
  assert.equal(await dlg.getByRole('button', { name:'关闭对话框' }).evaluate(el => el === document.activeElement), true, 'forward wraps to first control')
  await page.keyboard.press('Escape')
  await dlg.waitFor({ state:'hidden' })
  assert.equal(await settings.evaluate(el => el === document.activeElement), true, 'restore the settings opener')
  await settings.click()
  await dlg.waitFor()
  await page.mouse.click(3, 3)
  await dlg.waitFor({ state:'hidden' })
  const more = page.getByRole('button', { name:'更多', exact:true })
  if (await more.isVisible()) {
    await more.click()
    await page.getByRole('menuitem', { name:'文档图片', exact:true }).click()
  } else await page.getByRole('button',{ name:'文档图片', exact:true }).click()
  dlg = page.getByRole('dialog',{name:'文档图片'})
  const thumb = dlg.getByRole('button',{name:'预览 样图.png'})
  await panelLayout(dlg,'image list')
  await shot('image-library')
  await thumb.click()
  const preview = page.getByRole('dialog',{name:'图片预览'})
  await panelLayout(preview,'image preview')
  await shot('image-preview')
  await preview.getByRole('button',{name:'查看原始尺寸'}).click()
  assert.equal(await preview.getByRole('img').evaluate(el => Math.round(el.getBoundingClientRect().width)),1120,'original image pixel width')
  await page.keyboard.press('Escape')
  await dlg.waitFor()
  assert.equal(await thumb.evaluate(el=>el===document.activeElement),true,'return to image entry')
  await page.keyboard.press('Escape')
  await dlg.waitFor({state:'hidden'})
  await page.getByRole('button', { name:'分屏预览', exact:true }).click()
  const area = page.frameLocator('iframe').locator('textarea:visible').first()
  await area.fill('# 已保存的第一版\n')
  const wrote=page.waitForResponse(r=>r.request().method()==='PUT' && r.url().endsWith('/content') && r.ok())
  await area.press('Control+s')
  await wrote
  await page.getByText(/已写入原文件/).first().waitFor()
  await page.getByRole('button',{name:'版本历史',exact:true}).click()
  dlg=page.getByRole('dialog',{name:'版本历史'})
  await dlg.getByRole('button',{name:'恢复此版本',exact:true}).waitFor()
  await panelLayout(dlg,'history')
  await shot('history')
  await page.keyboard.press('Escape')
  await dlg.waitFor({state:'hidden'})

  await area.fill('# 我的未保存版本\n')
  await page.getByText(/草稿已保存/).first().waitFor()
  const external = '# 磁盘上的版本\n\n不应被修改。\n'
  await writeFile(file, external)
  await page.getByRole('button', { name:'查看差异', exact:true }).click()
  dlg = page.getByRole('dialog', { name:'处理外部修改' })
  await dlg.waitFor()
  await page.mouse.click(3, 3)
  assert.equal(await dlg.isVisible(), true, 'backdrop must not close an active conflict')
  await panelLayout(dlg,'desktop conflict')
  await shot('conflict')
  await dlg.getByRole('button', { name:'手动合并', exact:true }).click()
  const merge = dlg.getByRole('textbox', { name:'合并结果', exact:true })
  const merged = '# 保留这份手动合并文本'
  await merge.fill(merged)
  await page.keyboard.press('Escape')
  await dlg.getByRole('button', { name:'继续合并' }).click()
  assert.equal(await merge.inputValue(), merged, 'leaving the manual merge requires explicit confirmation')
  await page.setViewportSize({ width:390, height:680 })
  const box = await dlg.boundingBox()
  assert.ok(box.x >= 0 && box.y >= 0 && box.x+box.width <= 391 && box.y+box.height <= 681)
  await panelLayout(dlg,'390px merge')
  await shot('merge-narrow')
  await dlg.getByRole('button', { name:'关闭对话框' }).click()
  await dlg.getByRole('button', { name:'放弃这次合并' }).click()
  await dlg.waitFor({state:'hidden'})
  assert.equal(await readFile(file, 'utf8'), external, 'no UI-only action may write the original')
  await page.getByRole('button', { name:'查看差异', exact:true }).waitFor()
  if(await more.isVisible()) {
    await more.click()
    await page.getByRole('menuitem',{name:'关闭当前文档',exact:true}).click()
    dlg=page.getByRole('dialog',{name:'关闭文档'})
    await dlg.waitFor()
    await panelLayout(dlg,'close-dirty')
    if(phase!=='before'){
      const safe=dlg.getByRole('button',{name:'保留草稿并关闭',exact:true})
      assert.equal(await safe.isEnabled(),true,'the safe draft action remains available')
      assert.ok(await safe.evaluate(button=>button.classList.contains('primary')),'draft is primary if disk save is unavailable')
      assert.equal(await dlg.getByRole('button',{name:'保存并关闭',exact:true}).count(),0,'do not show an unusable disk action in a conflict')
    }
    await shot('close-dirty-narrow')
    await dlg.getByRole('button',{name:'取消',exact:true}).click()
    await dlg.waitFor({state:'hidden'})
    for(const [label,name,slug] of [['文档信息','文档信息','document-info'],['快捷键说明','快捷键说明','shortcuts']]) {
      await more.click()
      await page.getByRole('menuitem',{name:label,exact:true}).click()
      dlg=page.getByRole('dialog',{name,exact:true})
      await dlg.waitFor()
      await panelLayout(dlg,name)
      await shot(slug)
      await page.keyboard.press('Escape')
      await dlg.waitFor({state:'hidden'})
    }
    await more.click()
    await page.getByRole('menuitem',{name:'设置',exact:true}).click()
    dlg=page.getByRole('dialog',{name:'工作区配置'})
    if(phase==='before')await dlg.getByText('深色',{exact:true}).click()
    else await dlg.getByLabel('主题',{exact:true}).selectOption('dark')
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
    await panelLayout(dlg,'dark settings 390px')
    await shot('settings-dark-narrow')
    await page.keyboard.press('Escape')
    await dlg.waitFor({state:'hidden'})
  }
  console.log('Dialog checks passed: native modal focus, tab loop, Esc/opener, safe backdrop, manual merge exit, narrow viewport, image zoom/return and untouched disk content.')
} finally {
  process.chdir(root)
  await browser?.close()
  await service?.close()
  await rm(dir, { recursive:true, force:true, maxRetries:3 })
}
