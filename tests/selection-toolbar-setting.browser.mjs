// Real owner settings UI and service with a disposable Markdown root.
// The only test instrumentation records outgoing preference messages; all
// toggles/page changes are driven by actual browser clicks and keystrokes.
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {parse} from 'yaml'
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import assert from 'node:assert/strict'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-selection-toolbar-pref-')),notes=path.join(dir,'notes'),file=path.join(notes,'fixture.md')
const source='# Fixture\n\nSelection setting **must not edit** this Markdown.\n\n- One\n- Two\n'
const errors=[],writes=[],passes=[]
let service,browser
try {
  await mkdir(notes);await writeFile(file,source);const originalTime=(await stat(file,{bigint:true})).mtimeNs
  const cfg=parse(await readFile(new URL('../localmd.example.yaml',import.meta.url),'utf8'))
  cfg.roots=[{id:'fixture',path:notes,access:'edit'}];cfg.plantuml.enabled=false;cfg.save.mode='manual'
  Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.lan.sharesFile=path.join(dir,'shares.yaml')
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome',headless:true})
  async function context(width,height){
    const ctx=await browser.newContext({viewport:{width,height}})
    await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
    await ctx.addInitScript(()=>{
      if(window!==window.top)return
      const messages=[],original=MessagePort.prototype.postMessage
      Object.defineProperty(window,'selectionPrefMessages',{value:messages})
      MessagePort.prototype.postMessage=function(data,...rest){
        if(['selectionToolbar','autoContextPanel','blockOptions'].includes(data?.type))messages.push({type:data.type,enabled:data.enabled})
        else if(data?.type==='state'&&typeof data.value==='string')messages.push({type:'sourceMount'})
        return original.call(this,data,...rest)
      }
    })
    return ctx
  }
  let ctx=await context(1260,850),p
  async function openPage(){
    const page=await ctx.newPage();page.setDefaultTimeout(9000)
    page.on('pageerror',e=>errors.push(e.message))
    page.on('request',r=>{if(['PUT','POST'].includes(r.method())&&/\/(?:content|draft)$/.test(new URL(r.url()).pathname))writes.push(r.url())})
    await page.goto(service.ticket())
    await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    return page
  }
  const frame=()=>p.frameLocator('iframe.lmd-editor'),iframe=()=>p.locator('iframe.lmd-editor')
  const dialog=()=>p.getByRole('dialog',{name:'设置',exact:true}),btn=n=>p.getByRole('button',{name:n,exact:true})
  const selection=()=>dialog().getByRole('switch',{name:'选区浮动工具栏',exact:true})
  const property=()=>dialog().getByRole('switch',{name:'自动显示块属性窗',exact:true})
  const block=()=>dialog().getByRole('switch',{name:'块状编辑',exact:true})
  const messages=()=>p.evaluate(()=>window.selectionPrefMessages.slice())
  const pref=(name)=>p.evaluate(key=>localStorage.getItem('localmd.ui.'+key),name)
  async function openSettings(){
    if(await btn('设置').isVisible())await btn('设置').click()
    else{await btn('更多').click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}
    await dialog().getByRole('tab',{name:'编辑与保存',exact:true}).click()
    await selection().waitFor()
  }
  async function closeSettings(){await p.keyboard.press('Escape');await dialog().waitFor({state:'hidden'})}
  async function toggled(locator,type,on){
    const before=(await messages()).length
    await locator.click()
    await p.waitForFunction(({before,type,on})=>window.selectionPrefMessages.slice(before).some(x=>x.type===type&&x.enabled===on),{before,type,on})
    assert.deepEqual((await messages()).slice(before),[{type,enabled:on}],'a toggle sends only its own preference, not a source mount or unrelated settings')
    assert.equal(await locator.getAttribute('aria-checked'),String(on))
    assert.ok(await dialog().isVisible(),'settings must remain open after change')
    assert.equal(await dialog().getByRole('tab',{name:'编辑与保存',exact:true}).getAttribute('aria-selected'),'true')
  }
  p=await openPage()
  const initial=await messages()
  for(const [type,enabled] of [['selectionToolbar',true],['autoContextPanel',true],['blockOptions',false]])
    assert.ok(initial.some(x=>x.type===type&&x.enabled===enabled),type+' initial handshake')
  const old=await iframe().elementHandle()
  await openSettings()
  assert.equal(await selection().getAttribute('aria-checked'),'true')
  assert.equal(await property().getAttribute('aria-checked'),'true')
  assert.equal(await block().getAttribute('aria-checked'),'false')
  passes.push('default enabled and independent settings in owner UI')
  await toggled(selection(),'selectionToolbar',false)
  assert.equal(await pref('selectionToolbar'),'false')
  assert.equal(await property().getAttribute('aria-checked'),'true')
  assert.equal(await block().getAttribute('aria-checked'),'false')
  await toggled(block(),'blockOptions',true);await toggled(property(),'autoContextPanel',false)
  assert.equal(await selection().getAttribute('aria-checked'),'false')
  assert.equal(await pref('selectionToolbar'),'false')
  await toggled(selection(),'selectionToolbar',true);await toggled(selection(),'selectionToolbar',false)
  assert.ok(await old.evaluate(e=>e===document.querySelector('iframe.lmd-editor')&&e.isConnected))
  passes.push('no settings close/reload, no source mount; three independent preference messages')
  await closeSettings()
  const heading=frame().getByRole('heading',{name:'Fixture',exact:true})
  await heading.click()
  await frame().getByRole('button',{name:'块操作',exact:true}).waitFor()
  await p.reload();await iframe().waitFor()
  await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  await openSettings()
  for(const [type,enabled,control] of [['selectionToolbar',false,selection()],['autoContextPanel',false,property()],['blockOptions',true,block()]]){
    assert.equal(await control.getAttribute('aria-checked'),String(enabled))
    assert.ok((await messages()).some(x=>x.type===type&&x.enabled===enabled),type+' persisted handshake')
  }
  passes.push('refresh restores selection toolbar separately from property and block editing')
  await toggled(selection(),'selectionToolbar',true);await closeSettings()
  await btn('即时渲染').click();await frame().locator('html[data-mode=ir]').waitFor({state:'attached'})
  await btn('分屏预览').click();await frame().locator('textarea.vditor-sv:visible').waitFor()
  assert.equal(await frame().locator('textarea.vditor-sv:visible').inputValue(),source)
  passes.push('switches editing modes without changing Markdown')
  await ctx.close()
  ctx=await context(390,844);p=await openPage()
  await openSettings()
  assert.equal(await selection().getAttribute('aria-checked'),'true')
  assert.equal(await property().getAttribute('aria-checked'),'true')
  assert.equal(await block().getAttribute('aria-checked'),'false')
  const box=await selection().boundingBox();assert.ok(box&&box.width>20&&box.x>=0&&box.x+box.width<=390)
  await toggled(selection(),'selectionToolbar',false)
  passes.push('fresh narrow browser profile uses independent defaults; actual toggle accessible')
  assert.equal(await readFile(file,'utf8'),source)
  assert.equal((await stat(file,{bigint:true})).mtimeNs,originalTime)
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
  passes.push('source bytes/mtime unchanged, no draft/original writes, zero pageerror')
  console.log('PASS selection-toolbar-setting: '+passes.length+'/'+passes.length,passes)
  await ctx.close()
} finally {
  await browser?.close();await service?.close();await rm(dir,{recursive:true,force:true})
}
