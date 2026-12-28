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
  cfg.roots.push(...Array.from({length:6},(_,i)=>({id:'归档'+i,path:path.join(dir,'归档'+i),access:'read'})))
  if(cfg.lan)cfg.lan.sharesFile=path.join(dir,'shares.yaml')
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
      const names=['外观','编辑区宽度','编辑与保存','工作区','文档目录','存储与维护','局域网与服务']
      const nav=dialog.getByRole('tablist',{name:'设置分类',exact:true})
      const tab=name=>nav.getByRole('tab',{name,exact:true})
      const panel=name=>dialog.getByRole('tabpanel',{name,exact:true})
      assert.deepEqual(await nav.getByRole('tab').allTextContents(),names)
      const select=async name=>{
        await tab(name).click()
        await panel(name).waitFor()
        assert.equal(await nav.getByRole('tab',{selected:true}).textContent(),name)
        assert.equal(await tab(name).getAttribute('aria-controls'),await panel(name).getAttribute('id'))
        assert.equal(await panel(name).getAttribute('aria-labelledby'),await tab(name).getAttribute('id'))
        assert.equal(await dialog.getByRole('tabpanel').count(),1,'only the selected panel is accessible')
      }
      assert.equal(await dialog.getByRole('textbox').count(),0,'settings has no search box')
      assert.equal(await dialog.getByRole('button',{name:'完成',exact:true}).count(),0)
      assert.equal(await page.locator('footer.side-bottom').getByRole('button',{name:'文库',exact:true,includeHidden:true}).count(),0,'one primary settings entry, no obsolete duplicate')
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
        await select(name==='允许局域网访问'?'局域网与服务':'编辑区宽度')
        const sw=dialog.getByRole('switch',{name,exact:true})
        assert.ok((await sw.boundingBox()).height>=(width<570 ? 44 : 36),name+' switch minimum height')
      }
      await select('外观')
      await address.getByRole('radio',{name:'工作区首页',exact:true}).click()
      await dialog.getByRole('button',{name:'使用配置默认值',exact:true}).waitFor()
      assert.ok(Math.abs((await dialog.boundingBox()).height-heightBefore)<.5,'address mode keeps the dialog height')
      await dialog.getByRole('button',{name:'使用配置默认值',exact:true}).click()
      assert.ok(await documentRadio.isChecked())
      assert.equal((await metrics(reset)).height,collapsed.height,'reset retains its size after hiding again')
      assert.ok(Math.abs((await dialog.boundingBox()).height-heightBefore)<.5,'restoring inherited address keeps the dialog height')
      assert.ok(await documentRadio.evaluate(el=>el===document.activeElement),'reset returns focus to the selected address mode')

      const shell=await dialog.elementHandle()
      const pristine=await dialog.boundingBox()
      for(const source of names)for(const dest of names){
        await select(source); await select(dest)
        assert.ok(await shell.evaluate(el=>el.isConnected && el===document.querySelector('dialog[open]')),'switches reuse the original dialog')
        assert.deepEqual(await dialog.boundingBox(),pristine,'category transition must not resize or move the shell')
        assert.ok(await tab(dest).evaluate(el=>el===document.activeElement && el.tabIndex===0))
        assert.equal(await nav.locator('[role=tab][tabindex="0"]').count(),1)
        const readonly=panel(dest).getByRole('region',{name:'本机配置（只读）'})
        assert.equal(await readonly.count(),['编辑与保存','文档目录','局域网与服务'].includes(dest)?1:0)
        assert.equal(await readonly.locator('button:not(.path-copy-button),input,select,textarea,[contenteditable=true],[role=switch]').count(),0)
      }
      if(width<=640){
        const bounds=await nav.getByRole('tab').evaluateAll(items=>items.map(i=>{const b=i.getBoundingClientRect();return [b.x,b.y,b.width,b.height]}))
        assert.deepEqual(bounds.slice(0,3).map(b=>b[1]),Array(3).fill(bounds[0][1]))
        assert.deepEqual(bounds.slice(3,6).map(b=>b[1]),Array(3).fill(bounds[3][1]))
        assert.ok(Math.abs(bounds[0][0]-bounds[6][0])<1 && bounds[6][1]>=bounds[3][1]+bounds[3][3],'seventh category starts a third row')
        for(let i=0;i<3;i++){
          assert.ok(Math.abs(bounds[i][0]-bounds[i+3][0])<1 && bounds[i+3][1]>=bounds[i][1]+bounds[i][3],'two rows share column baselines')
          await select(names[i]);await page.keyboard.press('ArrowDown');await panel(names[i+3]).waitFor()
          await page.keyboard.press('ArrowUp');await panel(names[i]).waitFor()
        }
        await select(names[3]);await page.keyboard.press('ArrowDown');await panel(names[6]).waitFor()
        await page.keyboard.press('ArrowDown');await panel(names[0]).waitFor()
        await page.keyboard.press('ArrowUp');await panel(names[6]).waitFor()
      }
      await select('编辑与保存')
      const saving = panel('编辑与保存').getByRole('region',{name:'保存策略',exact:true})
      const writing = panel('编辑与保存').getByRole('region',{name:'编辑偏好',exact:true})
      assert.equal(await saving.getByRole('radiogroup').count(),2)
      await writing.getByRole('radiogroup',{name:'子级有序列表编号',exact:true}).waitFor()
      await select('工作区')
      const shortcuts=panel('工作区').getByRole('group',{name:'工作区操作',exact:true})
      assert.deepEqual(await shortcuts.getByRole('button').allTextContents(),['后退','前进','生成或更新目录'])
      await select('编辑与保存')
      await panel('编辑与保存').getByText(/每篇 73 个版本/).waitFor()
      await select('文档目录')
      const local=panel('文档目录'), policy=local.getByRole('region',{name:'本机配置（只读）'})
      await policy.getByText(notes,{exact:true}).waitFor()
      await policy.getByText('离线',{exact:true}).first().waitFor()
      // The directory category has one intentional preference; hidden
      // categories must still expose none of its native controls.
      const headingGroup=local.getByRole('radiogroup',{name:'目录页标题大小',exact:true})
      const headingNames=['H1','H2','H3','H4','H5','H6']
      assert.equal(await headingGroup.count(),1)
      if(width<=560){
        const desc=local.locator('[data-setting=directoryHeading] .settings-conversion-help')
        const h=await desc.boundingBox(),g=await headingGroup.boundingBox()
        assert.ok(h&&g&&g.y>=h.y+h.height-1&&h.width>=120,'long option groups keep their label readable on narrow screens')
      }
      assert.equal(await local.getByRole('radio').count(),headingNames.length)
      assert.equal(await headingGroup.getByRole('radio').count(),headingNames.length)
      assert.equal(await dialog.getByRole('radio').count(),headingNames.length)
      const headingRadio=name=>headingGroup.getByRole('radio',{name,exact:true})
      const headingSnapshot=await headingGroup.ariaSnapshot()
      assert.deepEqual([...headingSnapshot.matchAll(/^\s*- radio "([^"]+)"/gm)].map(match=>match[1]),headingNames)
      for(const name of headingNames){
        const radio=headingRadio(name)
        assert.equal(await radio.count(),1)
        assert.ok(await radio.isVisible()&&await radio.isEnabled(),name+' is visible and enabled')
        assert.ok(await radio.locator('..').isVisible(),name+' label is visible')
        assert.equal((await radio.locator('..').textContent()).trim(),name)
        assert.equal(await radio.isChecked(),name==='H1','one default selected heading level')
      }
      assert.equal(await policy.getByRole('radio',{includeHidden:true}).count(),0,'read-only policy contains no preference radios')
      const directoryPanelId=await tab('文档目录').getAttribute('aria-controls')
      assert.ok(directoryPanelId)
      for(const name of names.filter(n=>n!=='文档目录')){
        await select(name)
        assert.equal(await local.count(),0,'unselected directory panel is inaccessible')
        assert.equal(await dialog.getByRole('radiogroup',{name:'目录页标题大小',exact:true}).count(),0)
        assert.equal(await dialog.getByRole('radio',{name:/^H[1-6]$/}).count(),0)
        const dormant=dialog.locator('[id="'+directoryPanelId+'"]')
        assert.equal(await dormant.count(),1)
        assert.ok(await dormant.isHidden())
        assert.equal(await dormant.locator('input[type=radio]').count(),0,'the unselected category unmounts its preference controls')
      }
      await select('文档目录')
      assert.equal(await headingGroup.getByRole('radio').count(),headingNames.length)
      assert.ok(await headingRadio('H1').isChecked())
      for(const label of ['新建文档','新建文件夹','全文搜索'])assert.equal(await local.getByRole('button',{name:label,exact:true}).count(),1)
      assert.ok(await local.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'long paths do not overflow horizontally')
      // Real navigation, scrolling and copying with the keyboard. Home/End belong to
      // the tablist only while a tab holds focus; inside the panel they scroll it.
      await page.keyboard.press('Home'); await panel('外观').waitFor()
      await page.keyboard.press('End'); await panel('局域网与服务').waitFor()
      const forward=width<=640?'ArrowRight':'ArrowDown', backward=width<=640?'ArrowLeft':'ArrowUp'
      await page.keyboard.press(forward); await panel('外观').waitFor()
      await page.keyboard.press(backward); await panel('局域网与服务').waitFor()
      await page.keyboard.press(backward); await panel('存储与维护').waitFor()
      await page.keyboard.press(backward); await local.waitFor()
      assert.ok(await tab('文档目录').evaluate(e=>e===document.activeElement&&e.matches(':focus-visible')))
      await page.keyboard.press('Tab')
      assert.ok(await local.evaluate(e=>e===document.activeElement),'Tab can enter read-only facts')
      const header=dialog.locator('.panel-header'), before=await header.boundingBox()
      assert.ok(await local.evaluate(e=>e.scrollHeight>e.clientHeight),'fixture must exercise real panel overflow')
      await page.keyboard.press('End')
      await page.waitForFunction(()=>{const e=document.querySelector('[role=tabpanel]:not([hidden])');return e.scrollTop>0&&e.scrollHeight-e.clientHeight-e.scrollTop<=2})
      const last=await local.locator('[data-setting=excludes]').boundingBox(), after=await header.boundingBox()
      assert.equal(after.y,before.y,'header stays pinned while reading policies')
      assert.ok(last.y>=after.y+after.height-1&&last.y+last.height<=box.y+box.height+1,'final policy row is visible')
      const retained=await local.evaluate(async e=>{
        // Native End scrolling is animated. Wait for its final frames, not its
        // first entry into the two-pixel end tolerance above.
        let last=e.scrollTop,stable=0
        for(let i=0;i<100;i++){
          await new Promise(requestAnimationFrame)
          stable=e.scrollTop===last?stable+1:0;last=e.scrollTop
          if(stable>=3&&e.scrollHeight-e.clientHeight-e.scrollTop<=1)return last
        }
        throw Error('Native End scrolling did not settle')
      })
      await select('文档目录'); assert.equal(await local.evaluate(e=>e.scrollTop),retained,'clicking the active category retains its scroll position')
      await select('外观'); await select('文档目录')
      assert.equal(await local.evaluate(e=>e.scrollTop),0,'returning starts at the beginning of the category')
      await page.keyboard.press('Tab')
      for(const name of ['新建文档','新建文件夹','全文搜索']){
        await page.keyboard.press('Tab')
        assert.ok(await local.getByRole('button',{name,exact:true}).evaluate(e=>e===document.activeElement),'Tab reaches '+name+' before directory policy')
      }
      // The selected heading radio is one native tab stop; Arrow keys
      // change its value and focus, then Tab reaches the separate index action.
      const focused=el=>el.evaluate(e=>e===document.activeElement&&e.matches(':focus-visible'))
      await page.keyboard.press('Tab')
      assert.ok(await focused(headingRadio('H1')),'Tab reaches the selected heading radio after document actions')
      await page.keyboard.press('ArrowRight')
      assert.ok(await focused(headingRadio('H2'))&&await headingRadio('H2').isChecked(),'ArrowRight selects and focuses H2')
      assert.ok(!await headingRadio('H1').isChecked())
      await page.keyboard.press('ArrowLeft')
      assert.ok(await focused(headingRadio('H1'))&&await headingRadio('H1').isChecked(),'ArrowLeft restores H1')
      assert.ok(!await headingRadio('H2').isChecked())
      await page.keyboard.press('Tab')
      const indexAction=local.getByRole('region',{name:'目录索引',exact:true}).getByRole('button',{name:'更新目录索引',exact:true})
      assert.equal(await indexAction.count(),1)
      assert.ok(await indexAction.isEnabled()&&await focused(indexAction),'Tab reaches the index maintenance action before read-only policy')
      console.log(JSON.stringify({settingsDirectory:true,width,height,colorScheme,headingNames,headingSnapshot,keyboard:'document actions -> heading H1/H2/H1 -> update index -> copy policy',chrome:browser.version()}))
      const rootPaths=cfg.roots.map(r=>r.path), pathButton=value=>policy.getByRole('button',{name:'复制目录路径：'+value,exact:true})
      assert.equal(await policy.locator('.path-copy-button').count(),rootPaths.length)
      for(const value of rootPaths){
        await page.keyboard.press('Tab')
        assert.ok(await pathButton(value).evaluate(e=>e===document.activeElement&&e.matches(':focus-visible')),'Tab reaches each copy button in order with a visible focus ring')
        if(value===notes){
          await page.keyboard.press('Space')
          await policy.locator('[data-copy-state=success]').waitFor()
          assert.deepEqual(await page.evaluate(()=>settingsCopiedPaths),[notes],'keyboard copies the exact root path once without touching the system clipboard')
          assert.deepEqual(await dialog.boundingBox(),box,'copy feedback does not resize the dialog')
        }
      }
      await page.keyboard.press('Tab')
      assert.ok(await dialog.getByRole('button',{name:'关闭对话框'}).evaluate(e=>e===document.activeElement),'focus wraps inside the dialog')
      await page.keyboard.press('Shift+Tab')
      assert.ok(await pathButton(rootPaths.at(-1)).evaluate(e=>e===document.activeElement),'reverse wrap excludes hidden controls')
      if(width===1440 && colorScheme==='light'){
        for(const viewport of [{width:1024,height:280},{width:390,height:844},{width:320,height:360}]){
          await page.setViewportSize(viewport)
          const resized=await dialog.boundingBox()
          assert.ok(resized.y>=0&&resized.y+resized.height<=viewport.height&&resized.height>=200,'resized policy fits window')
          assert.ok(await local.evaluate(e=>e.scrollWidth<=e.clientWidth+1&&e.scrollHeight>e.clientHeight))
          for(const name of names){await select(name);assert.deepEqual(await dialog.boundingBox(),resized,'all categories preserve bounds after viewport changes')}
          await select('文档目录')
        }
        // In a shallow desktop window the rail itself scrolls. Moving to End/Home
        // must reveal the focused tab without scrolling the document behind the dialog.
        await page.setViewportSize({width:1024,height:210})
        await select('外观')
        const pageY=await page.evaluate(()=>scrollY)
        assert.ok(await nav.evaluate(el=>el.scrollHeight>el.clientHeight),'short viewport must exercise rail overflow')
        for(const [key,name] of [['End','局域网与服务'],['Home','外观']]){
          await page.keyboard.press(key); await panel(name).waitFor()
          assert.ok(await tab(name).evaluate(el=>{
            const nav=el.parentElement,r=el.getBoundingClientRect(),n=nav.getBoundingClientRect()
            return el===document.activeElement&&r.top>=n.top-1&&r.bottom<=n.bottom+1
          }),'keyboard selected category is visible in a scrolled rail')
          assert.equal(await page.evaluate(()=>scrollY),pageY)
        }
        for(const [w,orientation,arrow] of [[640,'horizontal','ArrowRight'],[641,'vertical','ArrowDown']]){
          await page.setViewportSize({width:w,height:650}); await select('外观')
          assert.equal(await nav.getAttribute('aria-orientation'),orientation)
          await page.keyboard.press(arrow); await panel('编辑区宽度').waitFor()
        }
        await page.setViewportSize({width,height}); assert.deepEqual(await dialog.boundingBox(),box)
      }
      await select('外观')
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
    await dialog.getByRole('tab',{name:'编辑区宽度',exact:true}).click()
    const toggle=dialog.getByRole('switch',{name:'全宽显示'})
    await toggle.click()
    await frame.locator('html[data-width="full"]').waitFor({state:'attached'})
    await dialog.getByRole('tab',{name:'外观',exact:true}).click()
    await dialog.getByRole('radio',{name:'工作区首页',exact:true}).click()
    await page.waitForFunction(()=>!new URL(location.href).searchParams.has('doc'))
    await dialog.getByRole('tab',{name:'编辑与保存',exact:true}).click()
    await dialog.getByRole('radio',{name:'隐藏',exact:true}).click()
    await frame.locator('html[data-toolbar="hidden"]').waitFor({state:'attached'})
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})

    await page.reload()
    await page.locator('iframe').waitFor()
    await frame.locator('html[data-width="full"][data-toolbar="hidden"]').waitFor({state:'attached'})
    dialog=await open(page)
    assert.equal(await dialog.getByRole('radio',{name:'深色',exact:true}).isChecked(),true)
    assert.equal(await dialog.getByRole('radio',{name:'工作区首页',exact:true}).isChecked(),true)
    await dialog.getByRole('tab',{name:'编辑区宽度',exact:true}).click()
    assert.equal(await dialog.getByRole('switch',{name:'全宽显示'}).getAttribute('aria-checked'),'true')
    await dialog.getByRole('tab',{name:'编辑与保存',exact:true}).click()
    assert.equal(await dialog.getByRole('radio',{name:'隐藏',exact:true}).isChecked(),true)
    await page.keyboard.press('Escape')
    await dialog.waitFor({state:'hidden'})

    await page.addInitScript(()=>{
      const set=Storage.prototype.setItem
      Storage.prototype.setItem=function(key,value){
        if(key==='localmd.theme'&&!window.allowTestThemeWrite)throw new DOMException('Storage unavailable','QuotaExceededError')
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
    assert.equal(await dialog.getByText(/界面偏好仅保存在此浏览器/).count(),0,'failed storage replaces the default note')
    await dialog.getByRole('tab',{name:'编辑区宽度',exact:true}).click()
    await dialog.getByRole('switch',{name:'全宽显示'}).click()
    assert.equal(await dialog.getByText(/浏览器未保存/).count(),0,'unrelated width category has no theme write error')
    await dialog.getByRole('tab',{name:'外观',exact:true}).click()
    await dialog.getByText(/主题：浅色.*浏览器未保存/).waitFor()
    if(out)await page.screenshot({path:path.join(out,'storage-failed.png'),animations:'disabled'})
    await page.setViewportSize({width:320,height:568})
    const warningBox=await dialog.boundingBox()
    for(const name of ['文档目录','工作区','存储与维护','局域网与服务','编辑区宽度','编辑与保存','外观']){
      await dialog.getByRole('tab',{name,exact:true}).click()
      assert.deepEqual(await dialog.boundingBox(),warningBox,'storage warning does not resize the modal')
      if(name==='外观')await dialog.getByText(/浏览器未保存/).waitFor()
      else assert.equal(await dialog.getByText(/浏览器未保存/).count(),0,'unrelated category does not inherit another preference’s error')
    }
    await dialog.getByText(/浏览器未保存/).waitFor()
    await page.reload()
    await page.locator('iframe').waitFor()
    await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
    dialog=await open(page)
    assert.equal(await dialog.getByRole('radio',{name:'深色',exact:true}).isChecked(),true,'denied write is not read back as saved')
    await dialog.getByRole('radio',{name:'浅色',exact:true}).click()
    await dialog.getByText(/浏览器未保存/).waitFor()
    await page.evaluate(()=>{window.allowTestThemeWrite=true})
    await dialog.getByRole('radio',{name:'跟随系统',exact:true}).click()
    await dialog.getByText(/浏览器未保存/).waitFor({state:'hidden'})
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
    // One broken stored value must not skip the other, valid writing preference.
    for(const value of ['{broken','"diagonal"']){
      await page.evaluate(value=>{localStorage.setItem('localmd.ui.highlightLine','true');localStorage.setItem('localmd.ui.imageAlign',value)},value)
      await page.reload();await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
      await frame.locator('#editor.highlight-line[data-image-align="left"]').waitFor()
    }
    await page.evaluate(()=>localStorage.setItem('localmd.ui.imageAlign','"right"'))
    await page.addInitScript(()=>{
      if(self!==top)return
      const get=Storage.prototype.getItem
      Storage.prototype.getItem=function(key){if(this===localStorage&&key==='localmd.ui.highlightLine')throw new DOMException('Fixture read denied','SecurityError');return get.call(this,key)}
    })
    await page.reload();await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    await frame.locator('#editor:not(.highlight-line)[data-image-align="right"]').waitFor()
  }finally{await context.close()}

  // Real read-only root: no creation or document editing actions should become
  // available just because they now share the owner settings dialog.
  await service.close();service=undefined
  cfg.roots=[{id:'只读测试',path:notes,access:'read'}]
  cfg.storage.stateDir=path.join(dir,'readonly-state')
  service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
  const roContext=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN'})
  try{
    const p=await newPage(roContext), writes=[]
    p.on('request',req=>{if(req.method()==='POST'&&new URL(req.url()).pathname==='/api/library/files')writes.push(req.url())})
    const d=await open(p),to=n=>d.getByRole('tab',{name:n,exact:true}).click()
    await to('文档目录')
    for(const n of ['新建文档','新建文件夹'])assert.ok(await d.getByRole('button',{name:n,exact:true}).isDisabled())
    const search=d.getByRole('button',{name:'全文搜索',exact:true});assert.ok(await search.isEnabled())
    await p.keyboard.press('Tab');await p.keyboard.press('Tab')
    assert.ok(await search.evaluate(e=>e===document.activeElement),'Tab skips disabled creation but still reaches search')
    await search.click();const child=p.getByRole('dialog',{name:'全文搜索',exact:true});await child.waitFor()
    await p.keyboard.press('Escape');await child.waitFor({state:'hidden'})
    assert.ok(await search.evaluate(e=>e===document.activeElement),'cancelled search returns to its settings action')
    await to('工作区');assert.ok(await d.getByRole('button',{name:'生成或更新目录',exact:true}).isDisabled())
    assert.deepEqual(writes,[])
    await p.keyboard.press('Escape');await d.waitFor({state:'hidden'})
  }finally{await roContext.close()}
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
