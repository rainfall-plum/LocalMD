// Windows/Chromium desktop navigation regression. Optional LOCALMD_DESKTOP_NAV_EVIDENCE.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { parse } from 'yaml'
import { createServer } from '../dist/server/server.js'

const base = await realpath(tmpdir())
const home = await mkdtemp(path.join(base,'LocalMD-desktop-nav-'))
const evidence = process.env.LOCALMD_DESKTOP_NAV_EVIDENCE
const launch = process.env.LOCALMD_BROWSER_EXECUTABLE
  ? { executablePath: process.env.LOCALMD_BROWSER_EXECUTABLE } : { channel: process.env.BROWSER_CHANNEL || 'chrome' }
const name = '长文件名用来验证白鹭河谷调查会议纪要归档与交接记录'
const pref = '归档/春季调查交接/晚班事项/复核资料/第四周勘察'
const docs = [
  ['值班.md', '值班'], ['日程.md', '日程'],
  ...Array.from({ length: 12 }, (_,i) => [pref+'/'+name+'-'+String(i+1).padStart(2,'0')+'.md', '记录 '+(i+1)]),
  [pref+'/东岸组/最终审阅/同名会议.md', '东岸会议信息'],
  [pref+'/西岸组/最终审阅/同名会议.md', '西岸会议信息'],
]
const notes = path.join(home,'notes')
const save = async (p,s,i) => {
  const loc = path.join(notes,p)
  await mkdir(path.dirname(loc), { recursive:true })
  await writeFile(loc,'# '+s+'\n\n记录显示，第二班收到材料后核对文件。\n')
  await utimes(loc,new Date(),new Date(Date.now()-i*1000))
}
const nextPort = () => new Promise((resolve,reject) => {
  const l=net.createServer().once('error',reject)
  l.listen(0,'127.0.0.1',()=>{const p=l.address().port;l.close(()=>resolve(p))})
})

try {
  for (const [i,[p,s]] of docs.entries()) await save(p,s,i)
  if(evidence) await mkdir(evidence,{recursive:true})
  for (const [w,h,zoom] of [[1920,1080,100],[1440,900,100],[1024,768,100],[1440,900,125],[1440,900,150],[390,844,100]]) {
    const slot = w+'-'+zoom, touch=w===390
    const config=parse(await readFile('localmd.example.yaml','utf8'))
    config.server.port=await nextPort(); config.roots=[{id:'试验',path:notes,access:'edit'}];config.plantuml.enabled=false
    Object.assign(config.storage,{stateDir:path.join(home,'state-'+slot),imageDir:path.join(home,'img-'+slot)})
    const srv=await createServer(config)
    let ctx
    try {
      await srv.app.listen({host:'127.0.0.1',port:config.server.port})
      const profile=path.join(home,'browser-'+slot), edge=process.env.BROWSER_CHANNEL==='msedge'
      if(zoom!==100&&edge) {
        // Native Edge page zoom in the disposable profile, verified below
        // with devicePixelRatio and visualViewport, not CSS zoom.
        await mkdir(path.join(profile,'Default'),{recursive:true})
        await writeFile(path.join(profile,'Default','Preferences'),JSON.stringify({partition:{default_zoom_level:{x:Math.log(zoom/100)/Math.log(1.2)}}}))
      }
      ctx=await chromium.launchPersistentContext(profile,{...launch,headless:true,viewport:{width:w,height:h},colorScheme:w===1024?'dark':'light',hasTouch:touch,locale:'en-US'})
      if(zoom!==100&&!edge) {
        const pref=await ctx.newPage();await pref.goto('chrome://settings/appearance')
        await pref.locator('select').filter({has:pref.locator('option').filter({hasText:'125%'})}).first().selectOption({label:zoom+'%'})
        await pref.close()
      }
      await ctx.route(url=>/^https?:/.test(url.href)&&url.origin!==srv.origin,r=>r.abort())
      const page=await ctx.newPage()
      const errors=[]
      page.on('pageerror',e=>errors.push(e.message))
      page.setDefaultTimeout(9000)
      await page.goto(srv.ticket())
      await page.waitForFunction(z=>Math.abs(devicePixelRatio-z/100)<.02 && Math.abs(visualViewport.scale-1)<.02,zoom)
      const ed=page.frameLocator('iframe.lmd-editor'),tab=page.locator('.tab.current'),rail=page.locator('.tabs')
      const btn=name=>page.getByRole('button',{name,exact:true})
      const box=page.getByRole('combobox',{name:'搜索文件'})
      const group=page.getByRole('group',{name:'浏览打开的文档'})
      const currentHeading=s=>ed.getByRole('heading',{name:s,exact:true}).first().waitFor()
      const activeVisible=()=>page.waitForFunction(()=>{
        const bar=document.querySelector('.tabs').getBoundingClientRect(), tab=document.querySelector('.tab.current').getBoundingClientRect()
        return tab.left>=bar.left-1 && tab.right<=bar.right+1
      })
      const screenshot=tag=>evidence&&page.screenshot({path:path.join(evidence,slot+'-'+tag+'.png')})
      const scroll=()=>rail.evaluate(el=>({left:el.scrollLeft,width:el.clientWidth,max:el.scrollWidth-el.clientWidth}))
      const open=async ([p,s])=>{
        await page.keyboard.press('Control+k')
        await box.fill('试验/'+p);await page.getByRole('option').first().waitFor();await box.press('Enter')
        await currentHeading(s)
      }
      await currentHeading('值班')
      await open(docs[1])
      await group.waitFor({state:'hidden'})
      for (const doc of docs.slice(2,14)) await open(doc)
      await group.waitFor();await activeVisible()
      const previous=btn('查看左侧的标签'), next=btn('查看右侧的标签')
      assert.equal(await next.getAttribute('aria-disabled'),'true')
      const onEnd=await scroll()
      await previous.click()
      await page.waitForFunction(x=>document.querySelector('.tabs').scrollLeft<x-20,onEnd.left)
      await previous.press('Enter')
      await next.waitFor()
      const away=await scroll()
      assert.ok(away.left<onEnd.left-20)
      assert.ok(await tab.evaluate(el=>el.getBoundingClientRect().right>el.closest('.tabs').getBoundingClientRect().right+1))
      const splitter=page.getByRole('separator',{name:'调整侧栏宽度'})
      if(!touch) {
        await splitter.focus();await splitter.press('End')
        await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().width===420)
        assert.ok(Math.abs((await scroll()).left-away.left)<=1,'resize must not drag browsing away from older tabs')
        await splitter.press('Home')
        const tabs=page.getByRole('navigation',{name:'打开的文档'})
        await tabs.getByRole('button',{name:name+'-11.md',exact:true}).evaluate(el=>el.focus())
        await tabs.getByRole('button',{name:name+'-11.md',exact:true}).press('Enter')
        await currentHeading('记录 11');await activeVisible()
        await tabs.getByRole('button',{name:name+'-12.md',exact:true}).evaluate(el=>el.focus())
        await tabs.getByRole('button',{name:name+'-12.md',exact:true}).press('Enter')
        await currentHeading('记录 12');await activeVisible()
        if(w===1024) {
          const rect=await splitter.boundingBox()
          await page.mouse.move(rect.x+rect.width/2,rect.y+100);await page.mouse.down()
          await page.mouse.move(rect.x+rect.width/2+216,rect.y+100,{steps:8});await page.mouse.up()
          await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().width===420)
        } else {await splitter.focus();await splitter.press('End')}
        await activeVisible()
        if(zoom===100) {
          await page.setViewportSize({width:w-100,height:h})
          await activeVisible()
          await page.setViewportSize({width:w,height:h})
          await activeVisible()
        }
        const railBox=await rail.boundingBox(), before=await scroll()
        assert.ok(before.left>20,'the fixture must have earlier tabs to scroll toward')
        const origY=await page.evaluate(()=>window.scrollY)
        await page.mouse.move(railBox.x+railBox.width/2,railBox.y+10)
        await page.mouse.wheel(0,-400)
        await page.waitForFunction(left=>document.querySelector('.tabs').scrollLeft<left-20,before.left)
        await currentHeading('记录 12')
        assert.equal(await page.evaluate(()=>window.scrollY),origY,'scrolling the rail does not scroll the page')
      } else {
        // Overflow controls work with touch, and the drawer doesn't steal the tab rail.
        await next.tap()
      }
      assert.ok(await tab.locator('.file-caption-tail').evaluate(el=>el.textContent.endsWith('-12.md') && el.scrollWidth<=el.clientWidth+1))
      await screenshot('reflow')
      await page.keyboard.press('Control+k');await box.fill('同名会议')
      const option=page.getByRole('option');await option.nth(1).waitFor()
      const paths=await option.locator('.result-text small').allTextContents()
      assert.deepEqual(new Set(paths),new Set(['东岸组','西岸组']))
      await box.press('ArrowDown')
      const selected=page.getByRole('option',{selected:true})
      assert.match(await selected.getAttribute('aria-label'),/最终审阅\/同名会议\.md$/)
      assert.ok(await box.getAttribute('aria-activedescendant'))
      const expected=await selected.locator('small').textContent()
      await screenshot('same-name')
      await box.press('Enter');await currentHeading(expected.replace(/组$/,'')+'会议信息')
      await activeVisible()
      const countBefore=await page.locator('.tab-name').count(), close=tab.getByRole('button',{name:/^关闭 /})
      await tab.locator('.tab-name').focus()
      await page.keyboard.press('Tab')
      assert.equal(await close.evaluate(el=>document.activeElement===el && el.matches(':focus-visible')),true)
      await close.press('Enter');await currentHeading('记录 12');await activeVisible()
      assert.equal(await page.locator('.tab-name').count(),countBefore-1)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      assert.deepEqual(errors,[])
      console.log(JSON.stringify({box:w+'×'+h,zoom,activeAfterResize:!touch,keyboardClose:true,sameName:paths,wholePageOverflow:false}))
    } finally { await ctx?.close(); await srv.close() }
  }
} finally {
  if(path.dirname(await realpath(home))===base && path.basename(home).startsWith('LocalMD-desktop-nav-')) {
    await rm(home,{recursive:true,force:true,maxRetries:3})
  }
}
