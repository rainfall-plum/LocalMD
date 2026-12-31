// Desktop acceptance, in addition to the fast settings matrix. Build dist first.
// Optional argument: an evidence directory for per-view screenshots and JSON.
// Without an argument no files are retained. Never opens the user's LocalMD instance.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

if (process.argv[2] === '--fixture-service') {
  let server
  process.on('message', async message => {
    try {
      if (message.config) {
        server = await createServer(message.config)
        await server.app.listen({ host:'127.0.0.1', port:message.config.server.port })
        process.send({ ready:true })
      } else if (message.ticket) {
        process.send({ ticket:server.ticket() })
      } else if (message.stop) {
        await server.close()
        process.disconnect()
      }
    } catch (error) {
      process.exitCode = 1
      process.send({ error:error.message }, () => process.disconnect())
    }
  })
  await once(process, 'disconnect')
  process.exit(process.exitCode || 0)
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'LocalMD-settings-desktop-'))
const out = process.argv[2] ? path.resolve(process.argv[2]) : null
const cfg = loadConfig(path.resolve('localmd.example.yaml'))
const scratch = path.join(root,'fixture')
const note = path.join(scratch,'工作记录.md')
const content = '# 交接记录\n\n完成校验后交还书目。\n'
const alias = '另一个资料库'
const longDir = path.join(root,'记录-A123456789'.repeat(7))
const geometry = [], interactions = {}, processes = [], errors = [], network = []
const browserOpts = { headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE
  ? { executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE } : { channel:process.env.BROWSER_CHANNEL || 'chrome' }) }
let browser, service, profile
const fields = {
  '外观':['theme','documentDensity','documentLinks'], '编辑区宽度':['width','documentWidthPercent','widthPreviewTransparency'], '编辑与保存':['persistenceMode','saveTrigger','toolbar','blockEditing','autoContextPanel','selectionToolbar','nestedOrderedMarkers','showHeadingActions','markdownConversion','mode','size','original','draft','history'],
  '工作区':[], '文档目录':['directoryHeading','roots','scan','excludes'], '存储与维护':[], '局域网与服务':['lanAccess','access','config'],
}

async function startService() {
  const child = fork(fileURLToPath(import.meta.url), ['--fixture-service'], {
    cwd:process.cwd(), windowsHide:true, stdio:['ignore','ignore','inherit','ipc'],
  })
  const exited = once(child,'exit')
  const request = message => new Promise((resolve,reject) => {
    const cleanup = () => {
      child.off('message', receive); child.off('exit', died); child.off('error', failed)
    }
    const receive = reply => { cleanup(); if (reply.error) reject(Error(reply.error)); else resolve(reply) }
    const failed = err => { cleanup(); reject(err) }
    const died = code => failed(Error('Fixture exited before replying: '+code))
    child.once('message',receive).once('exit',died).once('error',failed)
    child.send(message, err => { if (err) failed(err) })
  })
  await request({config:cfg})
  processes.push(child.pid)
  return {
    origin:'http://127.0.0.1:'+cfg.server.port, ticket:async () => (await request({ticket:true})).ticket,
    close:async () => { if(child.connected) child.send({stop:true}); assert.equal((await exited)[0],0) },
  }
}

async function app(context) {
  await context.route(u => /^https?:$/.test(u.protocol) && u.origin!==service.origin, route => {
    network.push(route.request().url()); return route.abort()
  })
  const p = await context.newPage()
  p.setDefaultTimeout(8000)
  p.on('pageerror',error => errors.push(error.message))
  p.on('console',msg => { if(msg.type()==='error') errors.push(msg.text()) })
  await p.goto(await service.ticket())
  await p.frameLocator('iframe').getByText('完成校验后交还书目。',{exact:true}).first().waitFor()
  return p
}
const trigger = p => p.getByRole('button',{name:'设置',exact:true})
async function open(p) {
  await trigger(p).click()
  const d = p.getByRole('dialog',{name:'设置',exact:true})
  await d.getByRole('heading',{name:'外观',exact:true}).waitFor()
  return d
}
async function screenshot(p,name) {
  if(out) await p.screenshot({path:path.join(out,name+'.png'),animations:'disabled'})
}

async function inspect(dialog,view) {
  const data = await dialog.evaluate(modal => {
    const body = modal.querySelector('[role=tabpanel]:not([hidden])')
    const box = el => { const {x,y,width,height,right,bottom} = el.getBoundingClientRect(); return {x,y,width,height,right,bottom} }
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility==='visible'
    const controls = []
    for(const el of [...modal.querySelectorAll('button,input')].filter(visible)){
      const target = el.matches('input[type=radio]') ? el.closest('label') : el
      target.scrollIntoView({block:'nearest'})
      const r = box(target)
      controls.push({label:el.getAttribute('aria-label') || target.textContent.trim(),width:r.width,height:r.height,
        hit:target.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})
    }
    body.scrollTop = 0
    const frame = box(modal)
    // Resolve computed colors in sRGB, including modern color-mix output.
    const ctx = document.createElement('canvas').getContext('2d',{willReadFrequently:true})
    const cache = new Map()
    const rgba = css => {
      if(!cache.has(css)) { ctx.clearRect(0,0,1,1); ctx.fillStyle=css; ctx.fillRect(0,0,1,1)
        cache.set(css,Array.from(ctx.getImageData(0,0,1,1).data)) }
      return cache.get(css)
    }
    const over = (fg,bg) => fg.slice(0,3).map((n,i)=>n*fg[3]/255 + bg[i]*(1-fg[3]/255))
    const lum = rgb => rgb.map(v=>v/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
      .reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0)
    const ranges = [], contrast = []
    const walk = document.createTreeWalker(modal,NodeFilter.SHOW_TEXT)
    for(let node;node=walk.nextNode();){
      const el=node.parentElement
      if(!node.textContent.trim() || !visible(el))continue
      const range=document.createRange(); range.selectNodeContents(node)
      const rects=[...range.getClientRects()].filter(r=>r.width>0 && r.height>0)
      if(!rects.length)continue
      if(rects.some(r=>r.left < frame.x-1 || r.right > frame.right+1))ranges.push(node.textContent.slice(0,30))
      const chain=[]
      for(let n=el;n;n=n.parentElement)chain.push(n)
      let bg=[255,255,255]
      for(const ancestor of chain.reverse())bg=over(rgba(getComputedStyle(ancestor).backgroundColor),bg)
      const fg=over(rgba(getComputedStyle(el).color),bg), a=lum(fg),b=lum(bg)
      contrast.push({text:node.textContent.trim().slice(0,20),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)})
    }
    const overflows=[document.documentElement,modal,body].some(el=>el.scrollWidth>el.clientWidth+1)
    const scroll=body.scrollHeight-body.clientHeight
    body.scrollTop=body.scrollHeight
    const bottomReach=scroll-body.scrollTop<=1
    body.scrollTop=0
    return {frame,controls,ranges,contrast:contrast.sort((a,b)=>a.ratio-b.ratio).slice(0,3),
      fields:[...body.querySelectorAll('[data-setting]')].map(el=>el.dataset.setting),
      outside:frame.x<0 || frame.y<0 || frame.right>innerWidth+1 || frame.bottom>innerHeight+1,
      overflows,scroll,bottomReach}
  })
  assert.deepEqual(data.fields,fields[view])
  assert.equal(data.outside,false); assert.equal(data.overflows,false); assert.deepEqual(data.ranges,[])
  assert.ok(data.controls.every(c=>c.hit && c.width>=24 && c.height>=24),JSON.stringify(data.controls))
  assert.ok(data.contrast.length && data.contrast.every(c=>c.ratio>=4.5),JSON.stringify(data.contrast))
  assert.ok(data.bottomReach)
  return data
}

const makeProfile = () => chromium.launchPersistentContext(path.join(root,'profile'),{
  ...browserOpts,viewport:{width:1280,height:800},colorScheme:'light',locale:'zh-CN',
})
try {
  if(out) await fs.mkdir(out,{recursive:true})
  await fs.mkdir(scratch); await fs.mkdir(longDir); await fs.writeFile(note,content)
  const probe=net.createServer()
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
  cfg.server.port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  cfg.roots=[{id:'工作笔记',path:scratch,access:'edit'},{id:alias,path:longDir,access:'read'},
    ...Array.from({length:5},(_,i)=>({id:'归档-'+i,path:path.join(root,'离线归档-'+i),access:'read'}))]
  cfg.storage.stateDir=path.join(root,'state'); cfg.storage.imageDir=path.join(root,'images')
  if(cfg.lan)cfg.lan.sharesFile=path.join(root,'share-list.yaml')
  cfg.scan.excludeFiles=['private-test.md']; cfg.plantuml.enabled=false
  service=await startService(); browser=await chromium.launch(browserOpts)
  for(const [width,height] of [[1440,900],[1280,800],[1024,768]])for(const theme of ['light','dark']){
    const ctx=await browser.newContext({viewport:{width,height},colorScheme:theme,locale:'zh-CN'})
    try {
      const p=await app(ctx),d=await open(p), prefix=width+'x'+height+'-'+theme
      await p.waitForFunction(t=>document.documentElement.dataset.theme===t,theme)
      await p.evaluate(()=>document.fonts.ready)
      await p.mouse.move(2,2)
      assert.equal(await d.locator('select,input[type=search]').count(),0)
      const nav=d.getByRole('tablist',{name:'设置分类'})
      assert.equal(await nav.getAttribute('aria-orientation'),'vertical')
      assert.deepEqual(await nav.getByRole('tab').allTextContents(),Object.keys(fields))
      const shell=await d.boundingBox()
      // The desktop frame now grows with the viewport but stops well short of full screen.
      const targetWidth=Math.min(1080,width-Math.max(32,Math.min(120,width*.08)))
      const targetHeight=Math.min(752,height*.85)
      assert.ok(Math.abs(shell.width-targetWidth)<1&&Math.abs(shell.height-targetHeight)<1,
        'desktop responsive settings frame: '+JSON.stringify({shell,targetWidth,targetHeight}))
      const rail=await nav.boundingBox()
      assert.ok(Math.abs(rail.width-Math.max(178,Math.min(200,width*.18)))<1,'responsive category rail')
      const measurements={}
      for(const [name,slug] of [['外观','appearance'],['编辑区宽度','width'],['编辑与保存','editor'],['工作区','workspace'],['文档目录','documents'],['存储与维护','storage'],['局域网与服务','service']]){
        const trigger=nav.getByRole('tab',{name,exact:true})
        await trigger.click()
        const body=d.getByRole('tabpanel',{name,exact:true})
        await body.getByRole('heading',{name,exact:true}).waitFor()
        if(name==='工作区'){await body.getByRole('combobox',{name:'启动时'}).waitFor();for(const n of ['后退','前进','生成或更新目录'])assert.equal(await body.getByRole('button',{name:n,exact:true}).count(),1)}
        if(name==='存储与维护'){await body.getByText('Markdown 文档',{exact:true}).waitFor();for(const n of ['检查文档和图片','导出诊断摘要','回收站'])assert.equal(await body.getByRole('button',{name:n,exact:true}).count(),1)}
        if(name==='局域网与服务')await body.getByText(service.origin,{exact:true}).waitFor()
        await p.mouse.move(2,2)
        const model=await inspect(d,name)
        assert.deepEqual(await d.boundingBox(),shell,'one shared frame across category switches')
        const design=await body.evaluate(body=>{
          const nav=body.parentElement.querySelector('[role=tablist]'), title=body.querySelector('h3')
          const box=e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom}}
          const headingBox=box(title),style=getComputedStyle(title);headingBox.left+=parseFloat(style.paddingLeft);headingBox.right-=parseFloat(style.paddingRight)
          return {nav:box(nav),content:box(body),title:headingBox,buttons:[...nav.querySelectorAll('button')].map(box),
            facts:[...body.querySelectorAll('.settings-fact')].map(row=>({row:box(row),label:box(row.querySelector('dt')),value:box(row.querySelector('dd'))})),
            rows:[...body.querySelectorAll('.settings-row')].map(row=>({row:box(row),label:box(row.querySelector('.settings-row-label')),control:box(row.lastElementChild)}))}
        })
        assert.ok(Math.abs(design.nav.right-design.content.left)<1,'navigation rail must meet content at one seam')
        assert.ok(design.title.left-design.content.left>=16&&design.content.right-design.title.right>=16)
        assert.ok(design.buttons.every((r,i)=>Math.abs(r.left-design.buttons[0].left)<1&&Math.abs(r.right-design.buttons[0].right)<1&&(!i||r.top>=design.buttons[i-1].bottom)))
        for(const r of design.rows){
          assert.ok(Math.abs(r.label.left-design.title.left)<1&&r.label.right+12<=r.control.left&&Math.abs(r.control.right-r.row.right)<1,JSON.stringify(r))
        }
        for(const fact of design.facts){
          assert.ok(Math.abs(fact.label.left-design.title.left)<1&&fact.value.left>=fact.label.right+8&&
            Math.abs(fact.value.left-design.facts[0].value.left)<1&&Math.abs(fact.value.right-fact.row.right)<1,JSON.stringify(fact))
        }
        if(name==='外观')assert.equal(model.scroll,0,'short appearance prefs fit without scrolling on desktop')
        if(name==='文档目录'){
          await body.getByText(alias,{exact:true}).waitFor()
          await body.getByText(longDir,{exact:true}).waitFor()
          assert.ok(model.scroll>0,'long directory list actually scrolls')
        }
        if(['编辑与保存','文档目录','局域网与服务'].includes(name)){
          const policy=body.getByRole('region',{name:'本机配置（只读）'})
          assert.equal(await policy.locator(':is(button:not(.path-copy-button),input,textarea,select,[contenteditable=true],[role=switch])').count(),0)
          if(name!=='文档目录')assert.ok(await body.evaluate(e=>{
            const ro=e.querySelector('.settings-policy'),controls=[...e.querySelectorAll('.settings-row')]
            return controls.length>0&&controls.every(c=>c.getBoundingClientRect().bottom<=ro.getBoundingClientRect().top)
          }),'editable controls are above policy rows')
        }
        await screenshot(p,prefix+'-'+slug)
        if(model.scroll>0){
          await body.evaluate(e=>{e.scrollTop=e.scrollHeight});assert.ok(await body.evaluate(e=>e.scrollTop>=e.scrollHeight-e.clientHeight-1),'last content remains reachable')
          await screenshot(p,prefix+'-'+slug+'-end')
        }
        measurements[slug]={...model,alignment:design}
      }
      geometry.push({width,height,theme,categories:measurements})
    } finally { await ctx.close() }
  }

  profile=await makeProfile()
  let p=await app(profile),d=await open(p)
  const radio = name => d.getByRole('radio',{name,exact:true})
  const sw = () => d.getByRole('switch',{name:'全宽显示'})
  const style = el => el.evaluate(n=>{ const s=getComputedStyle(n.closest('label')); const r=n.getBoundingClientRect()
    return {background:s.backgroundColor,outline:s.outlineStyle,border:s.borderColor,width:r.width,height:r.height} })
  await p.mouse.move(1,1)
  const plain=radio('浅色'), selected=radio('跟随系统')
  interactions.idle=await style(plain); interactions.selected=await style(selected)
  await plain.hover()
  await p.waitForFunction(()=>{
    const labels=[...document.querySelectorAll('.settings-option')]
    return !labels.some(el=>el.getAnimations().some(anim=>anim.playState==='running'))
  })
  interactions.hover=await style(plain)
  assert.notEqual(interactions.idle.background,interactions.hover.background)
  assert.notEqual(interactions.hover.background,interactions.selected.background)
  await screenshot(p,'interaction-hover')
  await p.mouse.down(); interactions.active=await style(plain); await screenshot(p,'interaction-pressed'); await p.mouse.up()
  await p.keyboard.press('ArrowRight')
  assert.ok(await radio('深色').evaluate(e=>e===document.activeElement && e.matches(':focus-visible')))
  interactions.keyboard=await style(radio('深色')); assert.equal(interactions.keyboard.outline,'solid')
  await screenshot(p,'keyboard-focus')
  // No normal preference is disabled: this explicitly tests native disabled behavior only.
  await plain.evaluate(e=>{e.disabled=true})
  const b=await plain.boundingBox(); await p.mouse.click(b.x+b.width/2,b.y+b.height/2)
  assert.equal(await plain.isEnabled(),false); assert.equal(await plain.isChecked(),false)
  await plain.evaluate(e=>{e.disabled=false})
  for(const name of ['浅色','深色','跟随系统','深色']){ await radio(name).click(); assert.ok(await radio(name).isChecked()) }
  await d.getByRole('tab',{name:'编辑区宽度',exact:true}).click()
  await sw().focus(); await p.keyboard.press('Space')
  await d.getByRole('tab',{name:'外观',exact:true}).click()
  await radio('工作区首页').click()
  await p.waitForFunction(()=>!new URL(location.href).searchParams.has('doc'))
  await d.getByRole('button',{name:'使用配置默认值'}).click()
  await p.waitForFunction(()=>new URL(location.href).searchParams.has('doc'))
  await radio('工作区首页').click()
  await d.getByRole('tab',{name:'编辑与保存',exact:true}).click()
  for(const name of ['完整','隐藏','精简','完整']){ await radio(name).click(); assert.ok(await radio(name).isChecked()) }
  await p.frameLocator('iframe').locator('html[data-width="full"][data-toolbar="full"]').waitFor({state:'attached'})
  for(const exit of ['escape','backdrop','close']){
    if(exit==='escape')await p.keyboard.press('Escape')
    else if(exit==='backdrop')await p.mouse.click(2,2)
    else await d.getByRole('button',{name:'关闭对话框'}).click()
    await d.waitFor({state:'hidden'})
    assert.ok(await trigger(p).evaluate(e=>e===document.activeElement),'focus restore after '+exit)
    if(exit!=='close')d=await open(p)
  }

  await profile.close(); profile=undefined; await service.close(); service=undefined
  service=await startService(); profile=await makeProfile(); p=await app(profile); d=await open(p)
  assert.equal(processes.length,2); assert.notEqual(processes[0],processes[1])
  assert.ok(await radio('深色').isChecked()); assert.ok(await radio('工作区首页').isChecked())
  await d.getByRole('tab',{name:'编辑区宽度',exact:true}).click()
  assert.equal(await sw().getAttribute('aria-checked'),'true'); await d.getByRole('tab',{name:'编辑与保存',exact:true}).click(); assert.ok(await radio('完整').isChecked())
  await p.frameLocator('iframe').locator('html[data-width="full"][data-toolbar="full"]').waitFor({state:'attached'})
  await p.keyboard.press('Escape'); await d.waitFor({state:'hidden'})
  await p.getByRole('button',{name:'更多',exact:true}).click()
  await p.getByRole('menuitemcheckbox',{name:'全宽显示'}).waitFor(); await p.keyboard.press('Escape')
  assert.ok(await p.locator('.file-row').filter({hasText:'工作记录'}).first().isVisible())
  assert.equal(await fs.readFile(note,'utf8'),content)
  assert.deepEqual(errors,[]); assert.deepEqual(network,[])
  console.log('Settings desktop acceptance: 42 category/theme/size combinations, control states, keyboard, close/focus, long policy, same-profile browser + fixture-server process restart passed.')
} finally {
  try {
    if(out)await fs.writeFile(path.join(out,'acceptance.json'),JSON.stringify({geometry,interactions,processes,errors,network},null,2))
  } finally {
    await profile?.close(); await browser?.close(); await service?.close()
    const target=await fs.realpath(root),parent=await fs.realpath(os.tmpdir())
    if(path.dirname(target).toLowerCase()===parent.toLowerCase() && path.basename(target).startsWith('LocalMD-settings-desktop-')){
      await fs.rm(target,{recursive:true,force:true,maxRetries:4,retryDelay:250})
    }
  }
}
