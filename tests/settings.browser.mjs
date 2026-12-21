// Settings dialog against a disposable LocalMD fixture in real Chrome.
// node tests/settings.browser.mjs [screenshot-directory]
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const root=process.cwd()
const out=process.argv[2]?path.resolve(process.argv[2]):null
if(out)await mkdir(out,{recursive:true})
const dir=await mkdtemp(path.join(os.tmpdir(),'LocalMD-settings-'))
const longDir='中文-Long_Path_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.repeat(2)
const notes=path.join(dir,'fixtures',longDir)
const readOnly=path.join(dir,'read-only')
const offline=path.join(dir,'offline')
const file=path.join(notes,'设置验收.md')
const sample='# 设置验收\n\n仅用于独立 Chrome 测试，不修改工作笔记。\n'
const blocked=[],errors=[]
let browser,service
try{
  await mkdir(notes,{recursive:true})
  await mkdir(readOnly,{recursive:true})
  await writeFile(file,sample)
  const probe=net.createServer()
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
  const port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  const cfg=loadConfig(path.join(root,'localmd.example.yaml'))
  cfg.server.port=port
  cfg.roots=[{id:'测试笔记',path:notes,access:'edit'},{id:'归档',path:readOnly,access:'read'},{id:'备用目录',path:offline,access:'read'}]
  cfg.storage.stateDir=path.join(dir,'state')
  cfg.storage.imageDir=path.join(dir,'images')
  cfg.plantuml.enabled=false
  cfg.scan.excludeFiles=['synthetic-only.md']
  cfg.history.maxVersions=73
  service=await createServer(cfg)
  await service.app.listen({port,host:'127.0.0.1'})
  browser=await chromium.launch({
    ...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),
    headless:true,
  })

  const open=async page=>{
    const button=page.getByRole('button',{name:'设置',exact:true})
    if(await button.isVisible())await button.click()
    else {
      await page.getByRole('button',{name:'更多',exact:true}).click()
      await page.getByRole('menuitem',{name:'设置',exact:true}).click()
    }
    const dialog=page.getByRole('dialog',{name:'设置',exact:true})
    await dialog.getByRole('heading',{name:'设置',exact:true}).waitFor()
    return dialog
  }
  const newPage=async context=>{
    await context.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin,route=>{blocked.push(route.request().url());return route.abort()})
    const page=await context.newPage()
    await page.addInitScript(()=>{
      const values=[]
      Object.defineProperty(window,'settingsCopiedPaths',{value:values})
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{values.push(value)}}})
    })
    page.on('pageerror',error=>errors.push(error.message))
    await page.goto(service.ticket())
    await page.locator('iframe').waitFor()
    return page
  }

  for(const [width,height,colorScheme] of [[1440,900,'light'],[1440,900,'dark'],[390,844,'dark'],[320,568,'light']]){
    const context=await browser.newContext({viewport:{width,height},colorScheme,locale:'zh-CN'})
    try{
      const page=await newPage(context)
      await page.waitForFunction(scheme=>document.documentElement.dataset.theme===scheme,colorScheme)
      const sidebarSettings=page.getByRole('button',{name:'设置',exact:true})
      const opener=(await sidebarSettings.isVisible())?sidebarSettings:page.getByRole('button',{name:'更多',exact:true})
      const originalOpener=await opener.elementHandle()
      const dialog=await open(page)
      assert.equal(await dialog.getByRole('tab').count(),0,'settings has no category tabs')
      assert.equal(await dialog.getByRole('textbox').count(),0,'settings has no search box')
      assert.equal(await dialog.getByRole('button',{name:'完成',exact:true}).count(),0)
      const box=await dialog.boundingBox()
      assert.ok(box&&box.x>=-1&&box.y>=-1&&box.x+box.width<=width+1&&box.y+box.height<=height+1,JSON.stringify(box))
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'settings dialog has no horizontal overflow')
      if(out)await page.screenshot({path:path.join(out,`${width}x${height}-${colorScheme}-settings.png`),animations:'disabled'})

      const address=dialog.getByRole('radiogroup',{name:'浏览器地址',exact:true})
      const documentRadio=address.getByRole('radio',{name:'文档链接',exact:true})
      const heightBefore=(await dialog.boundingBox()).height
      const reset=dialog.locator('.settings-reset-link')
      const metrics=async el=>el.evaluate(e=>({height:e.getBoundingClientRect().height,visibility:getComputedStyle(e).visibility,display:getComputedStyle(e).display}))
      const collapsed=await metrics(reset)
      assert.equal(collapsed.visibility,'hidden')
      assert.notEqual(collapsed.display,'none')
      assert.ok(collapsed.height>=(width<570 ? 44 : 32),'reset reserves the full hit-area height')
      const labelBoxes=await dialog.locator('.settings-option').evaluateAll(labels=>labels.map(el=>el.getBoundingClientRect().height))
      assert.ok(labelBoxes.length>0 && labelBoxes.every(h=>h>=(width<570 ? 44 : 36)),'radio option minimum height')
      for(const name of ['全宽显示','允许局域网访问']){
        const sw=dialog.getByRole('switch',{name,exact:true})
        assert.ok((await sw.boundingBox()).height>=(width<570 ? 44 : 36),name+' switch minimum height')
      }
      await address.getByRole('radio',{name:'工作区首页',exact:true}).click()
      await dialog.getByRole('button',{name:'使用配置默认值',exact:true}).waitFor()
      assert.ok(Math.abs((await dialog.boundingBox()).height-heightBefore)<.5,'address mode keeps the dialog height')
      await dialog.getByRole('button',{name:'使用配置默认值',exact:true}).click()
      assert.ok(await documentRadio.isChecked())
      assert.equal((await metrics(reset)).height,collapsed.height,'reset retains its size after hiding again')
      assert.ok(Math.abs((await dialog.boundingBox()).height-heightBefore)<.5,'restoring inherited address keeps the dialog height')
      assert.ok(await documentRadio.evaluate(el=>el===document.activeElement),'reset returns focus to the selected address mode')

      await dialog.getByRole('button',{name:/^本机配置/}).click()
      const local=page.getByRole('dialog',{name:'本机配置',exact:true})
      await local.getByRole('heading',{name:'本机配置',exact:true}).waitFor()
      assert.ok(await local.getByRole('heading',{name:'本机配置',exact:true}).evaluate(el=>el===document.activeElement),'local view heading receives focus')
      assert.equal(await local.locator('.panel-header .settings-badge').innerText(),'只读','local policy badge is visible')
      const policy=local.getByRole('region',{name:'本机配置详情',exact:true})
      assert.equal(await policy.locator(':is(button:not(.path-copy-button),input,textarea,select,[contenteditable=true],[role=switch])').count(),0,'server policy is read-only')
      assert.equal(await local.getByRole('radio').count(),0,'hidden preferences are excluded from the accessibility tree')
      await local.getByText(notes,{exact:true}).waitFor()
      await local.getByText('离线',{exact:true}).waitFor()
      await local.getByText(/每篇 73 个版本/).waitFor()
      if(out)await page.screenshot({path:path.join(out,`${width}x${height}-${colorScheme}-local.png`),animations:'disabled'})
      const frame=await local.boundingBox()
      assert.deepEqual(frame,box,'switching to local policies does not resize or move settings')
      assert.ok(await policy.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'long paths do not overflow horizontally')
      // Reach the final fact using the native scroll region, not a scripted scroll.
      const header=local.locator('.panel-header')
      const before=await header.boundingBox()
      await local.getByRole('button',{name:'关闭对话框'}).focus()
      await page.keyboard.press('Tab')
      assert.ok(await policy.evaluate(e=>e===document.activeElement),'tab can enter read-only facts')
      await page.keyboard.press('End')
      await page.waitForFunction(()=>{
        const e=document.querySelector('.settings-policy')
        return e.scrollTop>0 && e.scrollHeight-e.clientHeight-e.scrollTop<=1
      })
      const last=await local.locator('[data-setting=config]').boundingBox()
      const after=await header.boundingBox()
      assert.equal(after.y,before.y,'header stays pinned while reading policies')
      assert.ok(last.y>=after.y+after.height-1 && last.y+last.height<=frame.y+frame.height+1,'final policy row is visible')
      const back=local.getByRole('button',{name:'返回设置',exact:true})
      const rootPaths=[notes,readOnly,offline]
      const pathButton=value=>policy.getByRole('button',{name:'复制目录路径：'+value,exact:true})
      assert.equal(await policy.locator('.path-copy-button').count(),rootPaths.length)
      for(const value of rootPaths){
        await page.keyboard.press('Tab')
        assert.ok(await pathButton(value).evaluate(e=>e===document.activeElement&&e.matches(':focus-visible')),'Tab reaches each copy button in order with a visible focus ring')
        if(value===notes){
          await page.keyboard.press('Space')
          await policy.locator('[data-copy-state=success]').waitFor()
          assert.deepEqual(await page.evaluate(()=>settingsCopiedPaths),[notes],'keyboard copies the exact root path once, without editing or replacing system clipboard')
          assert.deepEqual(await local.boundingBox(),box,'copy feedback does not change the modal size')
        }
      }
      await page.keyboard.press('Tab')
      assert.ok(await back.evaluate(e=>e===document.activeElement),'Tab wraps from the last path to the first visible control')
      await page.keyboard.press('Shift+Tab')
      assert.ok(await pathButton(offline).evaluate(e=>e===document.activeElement),'Shift+Tab wraps to the last path without reaching hidden preferences')
      if(width===1440 && colorScheme==='light'){
        for(const viewport of [{width:1024,height:280},{width:390,height:844},{width:320,height:360}]){
          await page.setViewportSize(viewport)
          const resized=await local.boundingBox()
          assert.ok(resized.y>=0 && resized.y+resized.height<=viewport.height && resized.height>=200,'resized policy fits window')
          assert.ok(await policy.evaluate(e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight>e.clientHeight))
          await back.click()
          assert.deepEqual(await dialog.boundingBox(),resized,'resize while in policies matches preferences')
          await dialog.getByRole('button',{name:/^本机配置/}).click()
          assert.deepEqual(await local.boundingBox(),resized,'reopening policies after resize preserves size')
        }
        await page.setViewportSize({width,height})
        assert.deepEqual(await local.boundingBox(),box,'restoring viewport restores original policy geometry')
      }
      await local.getByRole('button',{name:'返回设置',exact:true}).click()
      assert.deepEqual(await dialog.boundingBox(),box,'return restores preference sheet geometry')
      await dialog.getByRole('heading',{name:'设置',exact:true}).waitFor()
      assert.ok(await dialog.getByRole('heading',{name:'设置',exact:true}).evaluate(el=>el===document.activeElement),'returning to settings focuses its title')
      await page.keyboard.press('Escape')
      await dialog.waitFor({state:'hidden'})
      const restore=(await originalOpener.evaluate(el=>el.isConnected))?opener:page.getByRole('button',{name:'更多',exact:true})
      assert.ok(await restore.evaluate(el=>el===document.activeElement),'Escape restores focus to the opener, or its documented fallback if a responsive resize removed it')
    }finally{await context.close()}
  }

  // Preferences survive a reload; a denied write is reported and never shown as saved.
  const context=await browser.newContext({viewport:{width:1280,height:800},colorScheme:'light',locale:'zh-CN'})
  try{
    let page=await newPage(context)
    const frame=page.frameLocator('iframe')
    let dialog=await open(page)
    await dialog.getByRole('radio',{name:'深色',exact:true}).click()
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
    const toggle=dialog.getByRole('switch',{name:'全宽显示'})
    await toggle.click()
    await frame.locator('html[data-width="full"]').waitFor({state:'attached'})
    await dialog.getByRole('radio',{name:'工作区首页',exact:true}).click()
    await page.waitForFunction(()=>!new URL(location.href).searchParams.has('doc'))
    await dialog.getByRole('radio',{name:'隐藏',exact:true}).click()
    await frame.locator('html[data-toolbar="hidden"]').waitFor({state:'attached'})
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})

    await page.reload()
    await page.locator('iframe').waitFor()
    await frame.locator('html[data-width="full"][data-toolbar="hidden"]').waitFor({state:'attached'})
    dialog=await open(page)
    assert.equal(await dialog.getByRole('radio',{name:'深色',exact:true}).isChecked(),true)
    assert.equal(await dialog.getByRole('switch',{name:'全宽显示'}).getAttribute('aria-checked'),'true')
    assert.equal(await dialog.getByRole('radio',{name:'工作区首页',exact:true}).isChecked(),true)
    assert.equal(await dialog.getByRole('radio',{name:'隐藏',exact:true}).isChecked(),true)
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})

    await page.addInitScript(()=>{
      const set=Storage.prototype.setItem
      Storage.prototype.setItem=function(key,value){
        if(key==='localmd.theme'||key.startsWith('localmd.ui.'))throw new DOMException('Storage unavailable','QuotaExceededError')
        return set.call(this,key,value)
      }
    })
    await page.reload()
    await page.locator('iframe').waitFor()
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
    dialog=await open(page)
    await dialog.getByRole('radio',{name:'浅色',exact:true}).click()
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='light')
    await dialog.getByText(/浏览器未保存/).waitFor()
    assert.equal(await dialog.getByText(/界面偏好只保存在此浏览器/).count(),0,'failed storage replaces the default note')
    if(out)await page.screenshot({path:path.join(out,'storage-failed.png'),animations:'disabled'})
    await page.setViewportSize({width:320,height:568})
    const warningBox=await dialog.boundingBox()
    await dialog.getByRole('button',{name:/^本机配置/}).click()
    const local=page.getByRole('dialog',{name:'本机配置',exact:true})
    assert.deepEqual(await local.boundingBox(),warningBox,'narrow dialog matches even when preferences show a storage warning')
    await local.getByRole('button',{name:'返回设置',exact:true}).click()
    assert.deepEqual(await dialog.boundingBox(),warningBox,'returning retains warning geometry')
    await dialog.getByText(/浏览器未保存/).waitFor()
    await page.reload()
    await page.locator('iframe').waitFor()
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
    dialog=await open(page)
    assert.equal(await dialog.getByRole('radio',{name:'深色',exact:true}).isChecked(),true,'denied write is not read back as saved')
  }finally{await context.close()}

  assert.equal(await readFile(file,'utf8'),sample,'settings must not write Markdown')
  assert.deepEqual(errors,[])
  assert.deepEqual(blocked,[])
  console.log('Settings passed: 4 size/theme cases plus 1280px persistence and denied-storage recovery.')
}finally{
  await browser?.close()
  await service?.close()
  const target=await realpath(dir),parent=await realpath(os.tmpdir())
  if(path.dirname(target).toLowerCase()===parent.toLowerCase()&&path.basename(target).startsWith('LocalMD-settings-')){
    await rm(target,{recursive:true,force:true,maxRetries:4,retryDelay:500})
  }
}
