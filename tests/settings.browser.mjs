// Screenshots/reflow from real Chrome zoom, only against a temporary LocalMD fixture.
// node tests/settings.browser.mjs [before|after] [--isolated-build]
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, copyFile, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const root=process.cwd()
const phase=process.argv[2] ?? 'after'
assert.ok(['before','after'].includes(phase),'choose before or after')
const shots=path.join(root,'docs','settings-audit',phase)
await mkdir(shots,{recursive:true})
const dir=await mkdtemp(path.join(os.tmpdir(),'LocalMD-settings-'))
const notes=path.join(dir,'fixtures','中文-Long_Path_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.repeat(2))
const readOnly=path.join(dir,'read-only')
const offline=path.join(dir,'offline')
const file=path.join(notes,'设置验收.md')
const sample='# 设置验收\n\n仅用于独立 Chrome 测试，不修改工作笔记。\n'
let service
const summary=[]
const blocked=[],errors=[]
try {
  await mkdir(notes,{recursive:true})
  await mkdir(readOnly,{recursive:true})
  await writeFile(file,sample)
  if (process.env.LOCALMD_STAGED_ROOT) {
    process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  } else if (process.argv.includes('--isolated-build')) {
    const out=path.join(dir,'dist','web')
    const {build}=await import('vite')
    await build({root:path.join(root,'web'),logLevel:'warn',build:{outDir:out,emptyOutDir:false}})
    for (const name of ['editor.html','editor.sha256']) await copyFile(path.join(root,'dist','web',name),path.join(out,name))
    process.chdir(dir)
  }
  const cfg=loadConfig(path.join(root,'localmd.example.yaml'))
  cfg.roots=[{id:'测试笔记',path:notes,access:'edit'},{id:'归档',path:readOnly,access:'read'},{id:'备用目录',path:offline,access:'read'}]
  cfg.storage.stateDir=path.join(dir,'state')
  cfg.storage.imageDir=path.join(dir,'images')
  cfg.plantuml.enabled=false
  const probe=net.createServer()
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
  cfg.server.port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  service=await createServer(cfg)
  await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  const cases=process.argv.includes('--full-matrix')
    ? [[1440,900],[1280,800],[1024,768],[768,1024],[390,844]].flatMap(([w,h])=>[100,125,150].map(z=>[w,h,z]))
    : [[1440,900,100],[390,844,100],[1440,900,150],[390,844,150]]
  for (const [width,height,zoom] of cases) {
    const context=await chromium.launchPersistentContext(path.join(dir,'chrome-'+width+'-'+zoom),{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true,
      viewport:{width,height},locale:'en-US',colorScheme:'light'})
    try {
      const pref=await context.newPage()
      await pref.goto('chrome://settings/appearance')
      const chromeZoom=pref.locator('select').filter({has:pref.locator('option').filter({hasText:'125%'})}).first()
      await chromeZoom.selectOption({label:zoom+'%'})
      await context.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin,route=>{blocked.push(route.request().url());return route.abort()})
      const page=await context.newPage()
      page.setDefaultTimeout(15000)
      page.on('pageerror',e=>errors.push(e.message))
      await page.goto(service.ticket());await pref.close()
      await page.waitForFunction(z=>Math.abs(devicePixelRatio-z/100)<.015&&Math.abs(visualViewport.scale-1)<.01,zoom)
      await page.locator('iframe').waitFor()
      const frame=page.frameLocator('iframe')
      let opener=page.getByRole('button',{name:'设置',exact:true})
      const byMenu=!(await opener.isVisible())
      const open=async()=>{
        if (byMenu) {
          opener=page.getByRole('button',{name:'更多',exact:true})
          await opener.click();await page.getByRole('menuitem',{name:'设置',exact:true}).click()
        } else await opener.click()
      }
      await open()
      const dlg=page.getByRole('dialog',{name:'工作区配置'})
      await dlg.waitFor()
      const prefix=width+'x'+height+'-z'+zoom
      const shot=async name=>page.screenshot({path:path.join(shots,prefix+'-'+name+'.png'),animations:'disabled'})
      const measure=async name=>{
        const metrics=await dlg.evaluate(modal=>{
          const box=modal.getBoundingClientRect()
          const frame=modal.querySelector('.settings-layout')
          const body=modal.querySelector('.settings-pane:not([hidden])')
          const close=modal.querySelector('header button').getBoundingClientRect()
          const footer=modal.querySelector('footer').getBoundingClientRect()
          const interactive=[...modal.querySelectorAll('button, select')].filter(e=>e.getClientRects().length).map(e=>e.getBoundingClientRect())
          const inside=r=>r.left>=box.left-1&&r.top>=box.top-1&&r.right<=box.right+1&&r.bottom<=box.bottom+1
          return {
            dpr:devicePixelRatio,css:[innerWidth,innerHeight],dialog:[box.x,box.y,box.width,box.height],
            within:box.left>=-1&&box.top>=-1&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1,
            horizontal:[modal,frame,body].filter(Boolean).every(e=>e.scrollWidth<=e.clientWidth+1),
            actions:inside(close)&&inside(footer)&&interactive.every(r=>inside(r)&&r.width>=24&&r.height>=24)
          }
        })
        if(phase==='after')assert.ok(metrics.within&&metrics.horizontal&&metrics.actions,name+': '+JSON.stringify(metrics))
        summary.push({viewport:prefix,state:name,...metrics})
      }
      await measure('light');await shot('light')
      const theme=dlg.getByLabel('主题',{exact:true})
      if (phase==='before')await dlg.getByText('深色',{exact:true}).click()
      else await theme.selectOption('dark')
      await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
      await measure('dark');await shot('dark')
      if(phase==='after') {
        const display=dlg.getByRole('tab',{name:'显示偏好',exact:true})
        const local=dlg.getByRole('tab',{name:'本机配置',exact:true})
        const list=dlg.getByRole('tablist',{name:'设置分类'})
        assert.equal(await display.getAttribute('aria-selected'),'true')
        await display.focus()
        const vertical=(await list.getAttribute('aria-orientation'))==='vertical'
        await page.keyboard.press(vertical?'ArrowDown':'ArrowRight')
        assert.equal(await local.getAttribute('aria-selected'),'true')
        assert.ok(await local.evaluate(e=>e===document.activeElement))
        const panel=dlg.getByRole('tabpanel',{name:'本机配置',exact:true})
        await panel.getByText(notes,{exact:true}).waitFor()
        for(const label of ['可编辑','只读','离线','保存方式','访问范围']) await panel.getByText(label,{exact:true}).waitFor()
        await page.keyboard.press('Tab')
        assert.ok(await panel.evaluate(e=>e===document.activeElement))
        await panel.getByText('访问范围',{exact:true}).scrollIntoViewIfNeeded()
        await measure('local');await panel.evaluate(e=>e.scrollTop=0);await shot('local')
        await local.focus();await page.keyboard.press('Home')
        assert.equal(await display.getAttribute('aria-selected'),'true')
        assert.ok(await display.evaluate(e=>e===document.activeElement))
        const toolbar=dlg.getByLabel('编辑工具栏',{exact:true})
        await toolbar.selectOption('hidden')
        await frame.locator('html[data-toolbar="hidden"]').waitFor({state:'attached'})
        await dlg.getByRole('button',{name:'完成',exact:true}).click()
        await dlg.waitFor({state:'hidden'})
        assert.ok(await opener.evaluate(el=>el===document.activeElement),'opener is restored')
        await page.reload();await page.locator('iframe').waitFor()
        await open();await dlg.waitFor()
        assert.equal(await theme.inputValue(),'dark')
        assert.equal(await toolbar.inputValue(),'hidden')
        await theme.selectOption('system')
        await page.waitForFunction(()=>document.documentElement.dataset.theme==='light')
        await page.emulateMedia({colorScheme:'dark'})
        await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
        await page.keyboard.press('Escape');await dlg.waitFor({state:'hidden'})
      }
    } finally { await context.close() }
  }
  assert.equal(await readFile(file,'utf8'),sample,'settings must not write Markdown')
  assert.deepEqual(errors,[]);assert.deepEqual(blocked,[])
  await writeFile(path.join(shots,'metrics.json'),JSON.stringify(summary,null,2)+'\n')
  console.log('Settings Chrome evidence:', phase, JSON.stringify(summary.map(m=>[m.viewport,m.state,m.css,m.within,m.horizontal,m.actions])))
} finally {
  process.chdir(root)
  await service?.close()
  const target=await realpath(dir),parent=await realpath(os.tmpdir())
  if(path.dirname(target).toLowerCase()===parent.toLowerCase()&&path.basename(target).startsWith('LocalMD-settings-')) {
    await rm(target,{recursive:true,force:true,maxRetries:4,retryDelay:500})
  }
}
