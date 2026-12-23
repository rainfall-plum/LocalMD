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
  browser = await chromium.launch({ ...(process.env.LOCALMD_BROWSER_EXECUTABLE ? {executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE} : {channel:process.env.BROWSER_CHANNEL || 'chrome'}), headless: true })
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 } })
  const page = await context.newPage()
  await page.context().route(url => /^https?:/.test(url.href) && url.origin !== service.origin, route => route.abort())
  page.setDefaultTimeout(14000)
  await page.goto(service.ticket())
  await page.locator('iframe').waitFor()
  const regressions=[]
  const expectFocus=async(target,label)=>{ if(!await target.evaluate(e=>e===document.activeElement)) regressions.push(label) }
  const shot=async(name)=>{if(screenshots) await page.screenshot({path:path.join(screenshots,name+'.png'),animations:'disabled'})}
  const panelLayout=async(dlg,label)=>{
    if(phase==='before') return
    const fit=await dlg.evaluate(el=>{
      const b=el.getBoundingClientRect(), foot=el.querySelector(':scope > footer')
      if(el.classList.contains('md-panel-settings')){
        // Settings may have more preferences than fit in its independently scrollable body.
        // An invisible reset still reserves height, but is not a currently available action.
        const body=el.querySelector('[role=tabpanel]:not([hidden])')
        const header=el.querySelector(':scope > .panel-header')
        const close=header?.querySelector('.panel-close')
        const controls=[...el.querySelectorAll('button,select,input:not([type=hidden])')].filter(control=>
          !control.closest('[inert]')&&control.getClientRects().length&&getComputedStyle(control).visibility==='visible')
        const fits=b.left>=-1&&b.right<=innerWidth+1&&b.top>=-1&&b.bottom<=innerHeight+1
        if(!body||!header||!close)return {fits,controls:false}
        const beforeScroll=body.scrollTop, headerBox=header.getBoundingClientRect(), closeBox=close.getBoundingClientRect()
        const inside=(r,box)=>r.left>=box.left-1&&r.right<=box.right+1&&r.top>=box.top-1&&r.bottom<=box.bottom+1
        const fixed=(r,box)=>Math.abs(r.x-box.x)<1&&Math.abs(r.y-box.y)<1&&Math.abs(r.width-box.width)<1&&Math.abs(r.height-box.height)<1
        const hit=(control,r)=>control.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
        const failures=[]
        if(el.scrollWidth>el.clientWidth+1||body.scrollWidth>body.clientWidth+1)failures.push('horizontal overflow')
        try {
          for(const control of controls){
            const target=control.matches('input[type=radio]')?control.closest('label')??control:control
            const inBody=body.contains(target)
            const region=inBody?body.getBoundingClientRect():b
            if(inBody){
              const before=target.getBoundingClientRect()
              if(before.top<region.top)body.scrollTop+=before.top-region.top-1
              else if(before.bottom>region.bottom)body.scrollTop+=before.bottom-region.bottom+1
            }
            const r=target.getBoundingClientRect(), currentClose=close.getBoundingClientRect()
            if(!inside(r,region)||!inside(r,b)||r.height<30||!hit(target,r))
              failures.push('not reachable: '+(control.getAttribute('aria-label')||control.id||target.textContent.trim()))
            if(!fixed(header.getBoundingClientRect(),headerBox)||!fixed(currentClose,closeBox)||!inside(currentClose,b)||!hit(close,currentClose))
              failures.push('heading or close button moved or was covered')
          }
        } finally {body.scrollTop=beforeScroll}
        return {fits,controls:!foot&&controls.length>0&&failures.length===0,...(failures.length?{failures}:{})}
      }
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
  let dlg = page.getByRole('dialog', { name: '设置',exact:true })
  await dlg.waitFor()
  assert.equal(await dlg.locator('h2').evaluate(el => el === document.activeElement), true, 'initial focus is a non-destructive heading')
  await panelLayout(dlg,'desktop settings')
  await shot('settings-light')
  await page.keyboard.press('Shift+Tab')
  const lastControl = dlg.getByRole('radiogroup',{name:'浏览器地址'}).getByRole('radio',{checked:true})
  assert.equal(await lastControl.evaluate(el => el === document.activeElement), true, 'reverse wraps to the last visible control')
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
  const suggest=dlg.getByRole('button',{name:'改用集中副本',exact:true})
  await suggest.focus();await page.keyboard.press('Enter')
  const proposal=page.getByRole('dialog',{name:'确认图片引用',exact:true})
  const rollback=proposal.getByRole('button',{name:'返回图片列表'})
  await rollback.waitFor();await expectFocus(rollback,'image proposal: focus its safe return action')
  await shot('image-proposal')
  await page.keyboard.press('Escape');await dlg.waitFor()
  await expectFocus(suggest,'image proposal: return focus to its invoking action')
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
  const restore=dlg.getByRole('button',{name:'恢复此版本',exact:true})
  await restore.click()
  const back=dlg.getByRole('button',{name:'返回',exact:true})
  await expectFocus(back,'restore: initial focus on safe action')
  await page.keyboard.press('Escape')
  await restore.waitFor();await expectFocus(restore,'restore: cancellation returns focus to its invoking action')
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
  await dlg.getByRole('button',{name:'退出合并',exact:true}).click()
  const keepMerge=dlg.getByRole('button',{name:'继续合并',exact:true})
  if(await keepMerge.isVisible()) {
    await page.keyboard.press('Escape')
    assert.equal(await merge.inputValue(),merged,'Escape on a confirmation returns to editing')
    await expectFocus(merge,'cancel merge discard: return to merge text')
    await dlg.getByRole('button',{name:'退出合并',exact:true}).click()
    await dlg.getByRole('button',{name:'放弃这次合并',exact:true}).click()
    const toggle=dlg.getByRole('button',{name:'手动合并',exact:true})
    await expectFocus(toggle,'confirmed discard: stay in conflict and return to manual merge action')
    await toggle.click();assert.equal(await merge.inputValue(),'# 我的未保存版本\n')
    await merge.fill(merged)
  } else {
    regressions.push('edited manual merge must be protected when switching back to version choices')
    await dlg.getByRole('button',{name:'手动合并',exact:true}).click()
  }
  assert.equal(await merge.inputValue(),merged)
  try { await page.keyboard.down('Escape'); await page.keyboard.down('Escape') }
  finally { await page.keyboard.up('Escape') }
  await dlg.getByRole('button', { name:'继续合并' }).waitFor({timeout:2000}).catch(async e=>{
    await shot('unexpected-merge-escape')
    throw new Error('Merge Escape: '+JSON.stringify(await dlg.evaluate(d=>({open:d.open,focus:document.activeElement?.outerHTML.slice(0,200),footer:d.querySelector('footer')?.innerText})).catch(()=>({mounted:false}))),{cause:e})
  })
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
    dlg=page.getByRole('dialog',{name:'设置',exact:true})
    if(phase==='before')await dlg.getByText('深色',{exact:true}).click()
    else await dlg.getByRole('radiogroup',{name:'主题',exact:true}).getByRole('radio',{name:'深色',exact:true}).click()
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
    await panelLayout(dlg,'dark settings 390px')
    await shot('settings-dark-narrow')
    if(screenshots&&phase!=='before'){
      await dlg.getByRole('tab',{name:'局域网与服务',exact:true}).click()
      await dlg.getByRole('switch',{name:'允许局域网访问',exact:true}).scrollIntoViewIfNeeded()
      await shot('settings-dark-narrow-lan')
    }
    await page.keyboard.press('Escape')
    await dlg.waitFor({state:'hidden'})
  }
  const other=await page.context().newPage()
  try {
    await other.setViewportSize({width:390,height:844})
    await other.addInitScript(()=>{
      if (self===top) return
      // Exercise the observed Chrome ordering deterministically: the host has
      // returned focus to the frame, but the child still reports no focus when
      // the handback arrives. All keys, clicks and modal transitions are real.
      const descriptor=Object.getOwnPropertyDescriptor(MessagePort.prototype,'onmessage')
      Object.defineProperty(MessagePort.prototype,'onmessage',{...descriptor,set(handler){
        if(typeof handler!=='function')return descriptor.set.call(this,handler)
        return descriptor.set.call(this,function(event){
          if(event.data?.type==='cancelTakeoverFocus' && window.__qaFocusMode==='hold')window.__qaCancelled=Date.now()<window.__qaUntil
          if(event.data?.type!=='restoreTakeoverFocus'||!window.__qaFocusMode)return handler.call(this,event)
          window.__qaLateFocus=true;window.__qaUntil=event.data.until
          Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false})
          try{return handler.call(this,event)}
          finally{if(window.__qaFocusMode==='once'){delete document.hasFocus;window.__qaFocusMode=''}}
        })
      }})
    })
    await other.goto(service.origin)
    // Browser focus and keyboard input must target the tab used for the takeover.
    await other.bringToFront()
    const claim=other.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true})
    await claim.click()
    const lease=other.getByRole('dialog',{name:'接管编辑权'})
    await lease.waitFor();await panelLayout(lease,'takeover on narrow screen')
    if(screenshots)await other.screenshot({path:path.join(screenshots,'takeover.png')})
    const returned = async () => {
      await lease.waitFor({state:'hidden'})
      await other.waitForFunction(() => document.activeElement?.matches('iframe.lmd-editor'))
      await claim.and(other.frameLocator('iframe.lmd-editor').locator(':focus')).waitFor({timeout:2500}).catch(async cause=>{
        const inspect=()=>({visible:document.visibilityState,focused:document.hasFocus(),element:document.activeElement?.tagName,modal:!!document.querySelector('dialog:modal')})
        const frames=await Promise.all(other.frames().map(frame=>frame.evaluate(inspect)))
        throw new Error('Takeover cancellation did not return to its owning control: '+JSON.stringify(frames),{cause})
      })
    }
    await other.keyboard.press('Shift+Tab')
    assert.ok(await lease.getByRole('button',{name:'确认接管'}).evaluate(e=>e===document.activeElement),'takeover: Shift+Tab reaches the last action before Esc')
    // Force only the one child-side focus observation to be late.
    const frameBody=other.frameLocator('iframe.lmd-editor').locator('body')
    await frameBody.evaluate(()=>{window.__qaFocusMode='once';window.__qaLateFocus=false})
    await other.keyboard.press('Escape')
    await returned()
    assert.equal(await frameBody.evaluate(()=>window.__qaLateFocus),true)
    await other.keyboard.press('Enter')
    await lease.getByRole('button',{name:'取消',exact:true}).click()
    await returned()
    // A real action in another control revokes a pending handback. Releasing
    // the simulated late child focus must not pull focus out of the new modal.
    await frameBody.evaluate(()=>{window.__qaFocusMode='hold';window.__qaLateFocus=false;window.__qaCancelled=false})
    await other.keyboard.press('Enter')
    await lease.getByRole('button',{name:'取消',exact:true}).click()
    await lease.waitFor({state:'hidden'})
    const child=other.frames().find(f=>f!==other.mainFrame())
    await child.waitForFunction(()=>window.__qaLateFocus)
    const historyButton=other.getByRole('button',{name:'版本历史',exact:true})
    await historyButton.click()
    const next=other.getByRole('dialog',{name:'版本历史',exact:true})
    await next.waitFor();await child.waitForFunction(()=>window.__qaCancelled)
    await frameBody.evaluate(()=>{window.__qaFocusMode='';delete document.hasFocus})
    assert.ok(await next.evaluate(el=>el.contains(document.activeElement)))
    await other.keyboard.press('Escape');await next.waitFor({state:'hidden'})
    assert.ok(await historyButton.evaluate(e=>e===document.activeElement))
    await claim.click()
    await lease.getByRole('button',{name:'确认接管'}).click()
    await other.getByRole('button',{name:'查看草稿',exact:true}).click()
    const drafts=other.getByRole('dialog',{name:'恢复草稿'})
    const erase=drafts.getByRole('button',{name:'丢弃草稿',exact:true})
    await panelLayout(drafts,'drafts on narrow screen')
    await erase.click()
    await expectFocus(drafts.getByRole('button',{name:'返回',exact:true}),'draft confirmation: initially select safe action')
    if(screenshots)await other.screenshot({path:path.join(screenshots,'draft-confirm.png')})
    await other.keyboard.press('Escape')
    await expectFocus(erase,'draft confirmation: return to invoking action')
    await other.keyboard.press('Escape');await drafts.waitFor({state:'hidden'})
    assert.equal(await readFile(file,'utf8'),external,'no takeover or cancelled draft action may modify the original')
  } finally {await other.close()}
  assert.deepEqual(regressions,[],'Dialog interaction regressions')
  console.log('Dialog checks passed: native modal focus, tab loop, Esc/opener, safe backdrop, manual merge exit, narrow viewport, image zoom/return and untouched disk content.')
} finally {
  process.chdir(root)
  await browser?.close()
  await service?.close()
  await rm(dir, { recursive:true, force:true, maxRetries:3 })
}
