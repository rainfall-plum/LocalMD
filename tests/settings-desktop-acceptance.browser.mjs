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
  main:['theme','width','documentLinks','toolbar','markdownConversion','lanAccess'],
  local:['roots','scan','excludes','size','mode','original','draft','history','access','config'],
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
    const body = modal.querySelector('.settings-content:not([inert])')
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
  cfg.scan.excludeFiles=['private-test.md']; cfg.plantuml.enabled=false
  service=await startService(); browser=await chromium.launch(browserOpts)
  for(const [width,height] of [[1440,900],[1280,800],[1024,768]])for(const theme of ['light','dark']){
    const ctx=await browser.newContext({viewport:{width,height},colorScheme:theme,locale:'zh-CN'})
    try {
      const p=await app(ctx),d=await open(p), prefix=width+'x'+height+'-'+theme
      await p.waitForFunction(t=>document.documentElement.dataset.theme===t,theme)
      await p.evaluate(()=>document.fonts.ready)
      await p.mouse.move(2,2)
      assert.equal(await d.locator('select,[role=tablist],input[type=search]').count(),0)
      const main=await inspect(d,'main')
      assert.ok(Math.abs(main.frame.width-680)<1,JSON.stringify(main.frame))
      assert.ok(Math.abs(main.frame.height-488.75)<1,JSON.stringify(main.frame))
      const gutters=await d.evaluate(modal=>{
        const shell=modal.getBoundingClientRect()
        const row=modal.querySelector('[data-setting=theme]')
        const label=row.querySelector('.settings-row-label').getBoundingClientRect()
        const controls=row.querySelector('.settings-options').getBoundingClientRect()
        const footer=modal.querySelector('.settings-navigation > span').getBoundingClientRect()
        return {label:label.left-shell.left,options:shell.right-controls.right,footer:footer.left-shell.left,gap:controls.left-label.right}
      })
      assert.ok(Math.abs(gutters.label-21)<1,JSON.stringify(gutters))
      assert.ok(gutters.options>=20 && gutters.options<=38,JSON.stringify(gutters))
      assert.ok(Math.abs(gutters.footer-gutters.label)<1,JSON.stringify(gutters))
      assert.ok(gutters.gap>420,JSON.stringify(gutters))
      if(width===1440&&theme==='light')console.log('Settings horizontal alignment: '+JSON.stringify(gutters))
      if(width===1440 && theme==='light'){
        const density=await d.evaluate(modal=>{
          const content=modal.querySelector('.settings-content')
          const footer=modal.querySelector('.settings-footer')
          const gap=()=>content.scrollHeight-content.clientHeight
          const chosen=gap()
          modal.style.height='425px'
          const alternative=gap()
          modal.style.removeProperty('height')
          const footerVisible=footer.getBoundingClientRect().bottom<=modal.getBoundingClientRect().bottom
          const clearance=field=>content.getBoundingClientRect().bottom-content.querySelector('[data-setting='+field+'] button').getBoundingClientRect().bottom
          const lanClearance=clearance('lanAccess'),conversionClearance=clearance('markdownConversion')
          return {chosen,alternative,footerVisible,lanVisible:lanClearance>=0,conversionVisible:conversionClearance>=0,lanClearance,conversionClearance}
        })
        assert.ok(density.footerVisible && density.lanVisible && density.conversionVisible,JSON.stringify(density))
        assert.ok(density.alternative>density.chosen,JSON.stringify(density))
        console.log('Settings 680px: 11.5:16 vs 10:16 content scroll '+JSON.stringify(density))
      }
      await screenshot(p,prefix+'-settings')
      await d.getByRole('button',{name:/^本机配置/}).click()
      const local=p.getByRole('dialog',{name:'本机配置',exact:true})
      await local.locator('.panel-header .settings-badge').filter({hasText:'只读'}).waitFor()
      await local.getByText(alias,{exact:true}).waitFor()
      await local.getByText(longDir,{exact:true}).waitFor()
      assert.equal(await local.locator('.settings-policy :is(button:not(.path-copy-button),input,textarea,select,[contenteditable=true],[role=switch])').count(),0)
      const policy=await inspect(local,'local')
      assert.deepEqual(policy.frame,main.frame,'preferences and policies use the same dialog dimensions')
      assert.ok(policy.scroll>0,'long policy list really scrolls')
      const columns=await local.locator('.settings-fact').evaluateAll(rows=>rows.map(row=>{
        const rect=row.getBoundingClientRect()
        const label=row.querySelector('.settings-fact-label').getBoundingClientRect()
        const value=row.querySelector('.settings-fact-value').getBoundingClientRect()
        return {label:label.left, value:value.left, right:value.right, width:rect.width, x:rect.left, end:rect.right}
      }))
      for(const col of columns){
        const expected=col.x+col.width*.32+16
        assert.ok(Math.abs(col.label-col.x)<1 && Math.abs(col.value-expected)<1 &&
          Math.abs(col.right-col.end)<1 && Math.abs(col.value-columns[0].value)<1,JSON.stringify(col))
      }
      if(width===1440&&theme==='light')console.log('Read-only values shifted '+(columns[0].width*.04).toFixed(1)+' CSS px')
      await screenshot(p,prefix+'-policy')
      await local.locator('[data-setting=config]').scrollIntoViewIfNeeded()
      await screenshot(p,prefix+'-policy-end')
      geometry.push({width,height,theme,main,policy})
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
  await sw().focus(); await p.keyboard.press('Space')
  await radio('工作区首页').click()
  await p.waitForFunction(()=>!new URL(location.href).searchParams.has('doc'))
  await d.getByRole('button',{name:'使用配置默认值'}).click()
  await p.waitForFunction(()=>new URL(location.href).searchParams.has('doc'))
  await radio('工作区首页').click()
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
  assert.equal(await sw().getAttribute('aria-checked'),'true'); assert.ok(await radio('完整').isChecked())
  await p.frameLocator('iframe').locator('html[data-width="full"][data-toolbar="full"]').waitFor({state:'attached'})
  await p.keyboard.press('Escape'); await d.waitFor({state:'hidden'})
  await p.getByRole('button',{name:'更多',exact:true}).click()
  await p.getByRole('menuitemcheckbox',{name:'全宽显示'}).waitFor(); await p.keyboard.press('Escape')
  assert.ok(await p.locator('.file-row').filter({hasText:'工作记录'}).first().isVisible())
  assert.equal(await fs.readFile(note,'utf8'),content)
  assert.deepEqual(errors,[]); assert.deepEqual(network,[])
  console.log('Settings desktop acceptance: 12 view/theme/size combinations, control states, keyboard, close/focus, long policy, same-profile browser + fixture-server process restart passed.')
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
