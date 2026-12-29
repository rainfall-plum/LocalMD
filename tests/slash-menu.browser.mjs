// Real Chromium, the production UI and a disposable library. Never opens a user's notes.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, readFile, cp, copyFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { parse } from 'yaml'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'

const repo=process.cwd(), temp=await mkdtemp(path.join(os.tmpdir(),'LocalMD-slash-audit-'))
const record=process.env.LOCALMD_SLASH_EVIDENCE, baseline=process.argv.includes('--baseline')
const file=path.join(temp,'notes','写作试页.md')
const original='# 整理书架\n\n试着把这一段变成列表，再为下一节插入一个标题。\n\n### 本次盘点\n\n保留原来的段落。\n'
const sizes=[[1920,1080],[1440,900],[1366,768],[1024,768],[390,844],[430,720],[320,600]]
let browser,service,checks=0
try{
  await mkdir(path.dirname(file));await writeFile(file,original)
  if(record) await mkdir(record,{recursive:true})
  // Windows validates Windows paths; on Linux the synthetic fixture supplies
  // explicit POSIX paths, as in the other cross-platform browser tests.
  const cfg=process.platform==='win32'?loadConfig(path.join(repo,'localmd.example.yaml')):parse(await readFile(path.join(repo,'localmd.example.yaml'),'utf8'))
  cfg.roots=[{id:'audit',path:path.dirname(file),access:'edit'}]
  cfg.storage.stateDir=path.join(temp,'state');cfg.storage.imageDir=path.join(temp,'images')
  cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.logging.enabled=false;cfg.lan.sharesFile=path.join(temp,'shares.yaml')
  const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));cfg.server.port=socket.address().port;await new Promise(r=>socket.close(r))
  if(process.env.LOCALMD_SLASH_STAGE){
    const dest=path.join(temp,'dist','web');await cp(path.join(repo,'dist','web'),dest,{recursive:true})
    for(const entry of ['editor.html','editor.sha256'])await copyFile(path.join(process.env.LOCALMD_SLASH_STAGE,entry),path.join(dest,entry))
    process.chdir(temp)
  }
  service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
  const ctx=await browser.newContext();const errors=[];const page=await ctx.newPage()
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(8000)
  await page.goto(service.ticket())
  const iframe=page.frameLocator('iframe.lmd-editor'), plane=iframe.locator('.vditor-wysiwyg > .vditor-reset[contenteditable=true]')
  await plane.waitFor();await plane.getByText('保留原来的段落。').click();await page.keyboard.press('End');await page.keyboard.press('Enter')
  const start=async()=>{await page.keyboard.press('/');await iframe.locator('.lmd-slash').waitFor()}
  const search=iframe.getByLabel('搜索块类型'),menu=iframe.locator('.lmd-slash')
  const typeFilter=async text=>{
    assert.ok(await search.evaluate(el=>el===document.activeElement),'native keyboard owner remains focused')
    await page.keyboard.press('Control+a')
    if(text)await page.keyboard.insertText(text);else await page.keyboard.press('Backspace')
    assert.equal(await search.inputValue(),text)
  }
  await start()
  for(const [width,height] of sizes)for(const colorScheme of ['light','dark']){
    await page.setViewportSize({width,height});await page.emulateMedia({colorScheme})
    await iframe.locator('html[data-theme='+colorScheme+']').waitFor({state:'attached'})
    const measure=await menu.evaluate(e=>{const b=e.getBoundingClientRect();return {width:b.width,height:b.height,left:b.left,right:b.right,top:b.top,bottom:b.bottom,vw:innerWidth,vh:innerHeight}})
    if(!baseline){assert.ok(measure.left>=0&&measure.top>=0&&measure.right<=measure.vw&&measure.bottom<=measure.vh,JSON.stringify(measure));checks++}
    if(record&&(width===390||width===1440))await page.screenshot({path:path.join(record,(baseline?'before':'compact')+'-slash-'+width+'-'+colorScheme+'.png'),animations:'disabled'})
  }
  if(!baseline){
    // Informative rows retain exact option names and the original first action.
    const list=menu.getByRole('listbox',{name:'块类型'})
    const option=menu.getByRole('option',{name:'一级标题',exact:true})
    assert.equal(await option.getAttribute('aria-selected'),'true')
    assert.equal(await option.locator('.lmd-slash-icon svg').count(),1)
    assert.equal(await option.locator('.lmd-slash-detail').textContent(),'文章主标题')
    assert.equal(await menu.locator('.lmd-slash-search,.lmd-slash-hint').count(),0)
    assert.equal(await menu.locator('.lmd-slash-caption').isVisible(),false)
    assert.ok(await search.evaluate(el=>{const r=el.getBoundingClientRect(),cs=getComputedStyle(el);return r.width<=1&&r.height<=1&&cs.clipPath!=='none'&&cs.pointerEvents==='none'&&el===document.activeElement}))
    checks++
    // Keyboard wrapping to the last item must keep it inside the scrolling
    // list at a narrow viewport without horizontally overflowing the popup.
    await page.keyboard.press('ArrowUp')
    const last=menu.getByRole('option',{name:'分隔线',exact:true})
    assert.equal(await last.getAttribute('aria-selected'),'true')
    assert.ok(await last.evaluate(el=>{const a=el.getBoundingClientRect(),l=el.parentElement, b=l.getBoundingClientRect();return l.scrollTop>0&&a.top>=b.top-1&&a.bottom<=b.bottom+1&&l.scrollWidth<=l.clientWidth+1}))
    await page.keyboard.press('ArrowDown');assert.equal(await option.getAttribute('aria-selected'),'true');checks++
    await page.setViewportSize({width:1440,height:900})
    await typeFilter('代码');assert.equal(await list.getByRole('option').count(),1)
    assert.equal(await list.getByRole('option',{name:'代码',exact:true}).getAttribute('aria-selected'),'true')
    assert.equal(await menu.locator('.lmd-slash-caption').textContent(),'筛选 · 代码')
    if(record)await page.screenshot({path:path.join(record,'compact-slash-filter-1440-dark.png'),animations:'disabled'})
    await typeFilter('');checks++
    await page.setViewportSize({width:390,height:530})
    await iframe.locator('html[data-theme=dark]').waitFor({state:'attached'})
    await page.waitForFunction(()=>window.innerHeight===530)
    await menu.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
    const placement=await menu.evaluate(e=>{
      const edit=document.querySelector('.vditor-wysiwyg > .vditor-reset')
      const p=Array.from(edit.querySelectorAll('p')).find(p=>!p.textContent.replace(/\u200b/g,'').trim())
      const b=e.getBoundingClientRect(),a=p?.getBoundingClientRect()
      return {rect:b.toJSON(),anchor:a?.toJSON(),vw:innerWidth,vh:innerHeight,above:!!a&&b.bottom<=a.top,clipped:b.top<0||b.bottom>innerHeight}
    })
    assert.equal(placement.clipped,false,JSON.stringify(placement));assert.equal(placement.above,true,JSON.stringify(placement));checks++
    await page.setViewportSize({width:1440,height:900})
    await typeFilter('not-a-command');await menu.getByText('没有匹配的块类型').waitFor()
    assert.equal(await menu.getByRole('option').count(),0);checks++
    await typeFilter('h');await page.keyboard.press('ArrowDown')
    const active=await search.getAttribute('aria-activedescendant')
    assert.equal(await iframe.locator('#'+active).getAttribute('aria-selected'),'true');checks++
    await typeFilter('quote');await page.keyboard.press('Enter');await menu.waitFor({state:'hidden'})
    await plane.locator('blockquote').getByText('引用').waitFor();checks++
    await plane.getByText('保留原来的段落。').click();await page.keyboard.press('End');await page.keyboard.press('Enter')
    await start();await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'})
    assert.ok(await plane.getByText('/',{exact:true}).count());checks++
    await page.keyboard.press('End');await page.keyboard.press('Enter');await start()
    await typeFilter('h2');await menu.getByRole('option',{name:'二级标题',exact:true}).click();await plane.locator('h2').getByText('标题').waitFor();checks++
    const writingDialog=page.getByRole('dialog',{name:'设置',exact:true})
    const openWriting=async()=>{await page.locator('footer.side-bottom').getByRole('button',{name:'设置',exact:true}).click();await writingDialog.getByRole('tab',{name:'编辑与保存',exact:true}).click()}
    await openWriting()
    const tint=writingDialog.getByLabel('高亮当前段落',{exact:true});await tint.click()
    await page.getByRole('button',{name:'专注写作',exact:true}).click()
    await plane.getByText('保留原来的段落。').click()
    await iframe.locator('#lmd-line-tint').waitFor()
    if(record)await page.screenshot({path:path.join(record,'compact-focus-1440-dark.png'),animations:'disabled'})
    checks++
    const exit=page.getByRole('button',{name:'退出专注',exact:true});await exit.waitFor()
    await iframe.locator('.vditor-toolbar').waitFor({state:'hidden'})
    assert.ok(!await page.locator('aside.sidebar:visible').count());checks++
    await plane.getByText('保留原来的段落。').click();await page.keyboard.press('End');await page.keyboard.press('Enter');await start()
    await page.keyboard.press('Escape');await menu.waitFor({state:'hidden'});assert.ok(await exit.isVisible());checks++
    await plane.getByText('保留原来的段落。').click()
    await plane.evaluate(el=>el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',isComposing:true,bubbles:true})))
    assert.ok(await exit.isVisible());checks++
    await page.keyboard.press('Escape')
    try{await exit.waitFor({state:'hidden'})}catch(error){
      console.error('Focus exit snapshot',await plane.evaluate(el=>({active:document.activeElement?.outerHTML.slice(0,140),anchor:getSelection()?.anchorNode?.parentElement?.outerHTML.slice(0,140),panels:[...document.querySelectorAll('.vditor-hint,.vditor-panel--none')].filter(p=>p.offsetHeight>0).map(p=>p.outerHTML.slice(0,180)),menuHidden:document.querySelector('.lmd-slash')?.hidden,outlineHidden:document.querySelector('#lmd-outline')?.hidden})))
      throw error
    }
    await iframe.locator('.vditor-toolbar').waitFor();checks++
    await openWriting()
    await writingDialog.getByLabel('高亮当前段落',{exact:true}).click()
    await page.keyboard.press('Escape');await plane.getByText('保留原来的段落。').click()
    await iframe.locator('#lmd-line-tint').waitFor({state:'hidden'});checks++
  }
  assert.deepEqual(errors,[]);assert.equal(await readFile(file,'utf8'),original)
  console.log((baseline?'BASELINE':'PASS')+' Chromium '+browser.version()+', 7 sizes × 2 themes; '+checks+' UI checks; original file unchanged')
}finally{
  await browser?.close();await service?.close();process.chdir(repo)
  await rm(temp,{recursive:true,force:true,maxRetries:4})
}
