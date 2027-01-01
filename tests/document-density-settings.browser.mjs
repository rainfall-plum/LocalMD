// Actual owner settings UI on a random loopback port, with an isolated note.
// Observe outbound messages and computed styles; never edit the real library.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
import {mkdtemp,mkdir,readFile,writeFile,rm,stat,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
const tempRoot=await realpath(tmpdir()),dir=await mkdtemp(path.join(tempRoot,'LocalMD-density-settings-')),notes=path.join(dir,'notes'),file=path.join(notes,'fixture.md')
const source='# Typography\n\nFirst paragraph from the original Markdown.\n\nSecond paragraph with **bold** and `inline` text.\n\n- one\n- two\n\n> Quoted text.\n'
const key='localmd.ui.documentDensity',errors=[],writes=[],passes=[]
let service,browser
try{
 await mkdir(notes);await writeFile(file,source);const originalTime=(await stat(file,{bigint:true})).mtimeNs
 const cfg=loadConfig('localmd.example.yaml')
 cfg.roots=[{id:'fixture',path:notes,access:'edit'}];cfg.plantuml.enabled=false;cfg.save.mode='manual'
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.lan.sharesFile=path.join(dir,'shares.yaml')
 cfg.server.port=await new Promise((ok,fail)=>{const sock=net.createServer().once('error',fail);sock.listen(0,'127.0.0.1',()=>{const port=sock.address().port;sock.close(()=>ok(port))})})
 assert.notEqual(cfg.server.port,17680)
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
 browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 let ctx,p
 async function openPage(width,height,invalid=false){
  ctx=await browser.newContext({viewport:{width,height},locale:'zh-CN',hasTouch:width===390})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  await ctx.addInitScript(({key,invalid})=>{
   if(window!==window.top)return
   if(invalid&&localStorage.getItem(key)===null)localStorage.setItem(key,JSON.stringify('unknown-future-typo'))
   const log=[],post=MessagePort.prototype.postMessage
   Object.defineProperty(window,'densityPrefMessages',{value:log})
   MessagePort.prototype.postMessage=function(data,...args){
    if(data?.type==='appearance')log.push({type:'appearance',density:data.documentDensity,densityOnly:data.documentDensityOnly===true,widthOnly:data.widthOnly===true})
    else if(data?.type==='state')log.push({type:'state',mount:typeof data.value==='string'})
    return post.call(this,data,...args)
   }
  },{key,invalid})
  p=await ctx.newPage();p.setDefaultTimeout(9000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(['PUT','POST','PATCH','DELETE'].includes(r.method())&&/\/(?:content|draft)$/.test(new URL(r.url()).pathname))writes.push(r.url())})
  await p.goto(service.ticket());await ready()
 }
 const frame=()=>p.frameLocator('iframe.lmd-editor'),iframe=()=>p.locator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const dialog=()=>p.getByRole('dialog',{name:'设置',exact:true}),btn=name=>p.getByRole('button',{name,exact:true}),select=()=>dialog().getByRole('combobox',{name:'正文排版',exact:true})
 const messages=()=>p.evaluate(()=>window.densityPrefMessages.slice())
 const density=value=>frame().locator('html[data-document-density='+value+']').waitFor({state:'attached'})
 const labels={default:'默认',notion:'Notion 风格',compact:'紧凑大纲',docs:'GitHub 文档',relaxed:'舒展阅读',book:'宋体书页',draft:'等宽手稿',kai:'楷体随笔'}
 const modeLabel={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
 const pane=(mode,reading=false)=>frame().locator(reading||mode==='sv'?'.vditor-preview > .vditor-reset:visible':'.vditor-'+mode+' > .vditor-reset:visible')
 async function openSettings(){
  if(await btn('设置').isVisible())await btn('设置').click()
  else {await btn('更多').click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}
  await dialog().getByRole('tab',{name:'外观',exact:true}).click()
  await select().waitFor()
 }
 async function closeSettings(){await p.keyboard.press('Escape');await dialog().waitFor({state:'hidden'})}
 async function choose(value,input='mouse'){
  assert.notEqual(await select().locator('span').innerText(),labels[value])
  const before=(await messages()).length,old=await iframe().elementHandle()
  const docFrame=await old.contentFrame(),docRoot=await docFrame.locator('html').elementHandle()
  await select().click()
  const list=dialog().getByRole('listbox',{name:'正文排版',exact:true});await list.waitFor()
  assert.deepEqual(await list.getByRole('option').allTextContents(),Object.values(labels),'eight options in approved order')
  const option=list.getByRole('option',{name:labels[value],exact:true})
  if(input==='keyboard'){
   await p.keyboard.press(value==='kai'?'End':'Home')
   if(value!=='kai')for(let i=0;i<Object.keys(labels).indexOf(value);i++)await p.keyboard.press('ArrowDown')
   assert.equal(await select().getAttribute('aria-activedescendant'),await option.getAttribute('id'))
   await p.keyboard.press('Enter')
  }else if(input==='touch')await option.tap()
  else await option.click()
  await density(value)
  assert.ok(await dialog().isVisible(),'settings dismissed by preference write')
  assert.equal(await dialog().getByRole('tab',{name:'外观',exact:true}).getAttribute('aria-selected'),'true')
  assert.equal(await select().locator('span').innerText(),labels[value])
  assert.ok(await select().evaluate(e=>document.activeElement===e),'combobox lost focus on choice')
  assert.equal(await p.evaluate(key=>localStorage.getItem(key),key),JSON.stringify(value))
  assert.ok(await old.evaluate(e=>e===document.querySelector('iframe.lmd-editor')&&e.isConnected))
  assert.ok(await docRoot.evaluate(e=>e===document.documentElement),'iframe document was remounted')
  assert.deepEqual((await messages()).slice(before),[{type:'appearance',density:value,densityOnly:true,widthOnly:false}],'density changed document state or unrelated appearance')
  await old.dispose();await docRoot.dispose()
 }
 async function measure(mode,reading=false){
  const paragraph=pane(mode,reading).locator('p').filter({hasText:'Second paragraph with'}).first()
  await paragraph.waitFor()
  return paragraph.evaluate(e=>{
   const css=getComputedStyle(e),root=e.closest('.vditor-reset'),code=e.querySelector('code')
   return {line:css.lineHeight,size:css.fontSize,marginTop:css.marginTop,marginBottom:css.marginBottom,width:root.getBoundingClientRect().width,code:code?getComputedStyle(code).fontSize:null}
  })
 }
 async function sourceAppearance(){
  return frame().locator('textarea.vditor-sv:visible').evaluate(e=>{
   const css=getComputedStyle(e)
   return {line:css.lineHeight,size:css.fontSize,marginTop:css.marginTop,marginBottom:css.marginBottom,content:e.value}
  })
 }
 async function changeAndCompare(mode,reading=false){
  await density('default')
  const normal=await measure(mode,reading)
  const textarea=mode==='sv'&&!reading?await sourceAppearance():null
  await openSettings();assert.equal(await select().locator('span').innerText(),labels.default)
  await choose('notion','keyboard')
  const changed=await measure(mode,reading)
  assert.notDeepEqual(changed,normal,'density did not alter actual Markdown layout')
  assert.equal(changed.width,normal.width,'density unexpectedly changed body width')
  if(textarea)assert.deepEqual(await sourceAppearance(),textarea,'rendered paragraph density changed the raw textarea')
  await choose('default')
  assert.deepEqual(await measure(mode,reading),normal,'default did not restore original computed typography')
  if(textarea)assert.deepEqual(await sourceAppearance(),textarea)
  await closeSettings()
  passes.push((reading?'reading':mode)+' actual unchanged document and reversible typography')
 }
 await openPage(1260,850)
 await density('default')
 assert.ok((await messages()).some(m=>m.type==='appearance'&&m.density==='default'&&!m.densityOnly&&!m.widthOnly),'initial handshake omitted fallback layout')
 for(const mode of ['wysiwyg','ir','sv']){
  if(mode!=='wysiwyg'){await btn(modeLabel[mode]).click();await frame().locator('html[data-mode='+mode+']').waitFor({state:'attached'});await ready()}
  await changeAndCompare(mode)
 }
 await btn('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()
 await frame().locator('html[data-reading=yes]').waitFor({state:'attached'});await ready()
 // This exercises the same preference while preview rendering is active.
 await changeAndCompare('sv',true)
 await btn('退出阅读模式').click();await frame().locator('html[data-reading=yes]').waitFor({state:'detached'});await ready()
 await openSettings()
 for(const value of Object.keys(labels).slice(2))await choose(value)
 await choose('default','keyboard');await choose('notion','keyboard');await closeSettings()
 await p.reload();await ready();await density('notion')
 assert.ok((await messages()).some(m=>m.type==='appearance'&&m.density==='notion'&&!m.densityOnly&&!m.widthOnly),'reloaded iframe handshake omitted persisted layout')
 await openSettings();assert.equal(await select().locator('span').innerText(),labels.notion);await closeSettings()
 passes.push('fresh defaults and same-profile reload persist the new setting')
 await ctx.close()
 await openPage(390,844,true);await density('default');await openSettings()
 assert.equal(await select().locator('span').innerText(),labels.default)
 const trigger=await select().boundingBox()
 assert.ok(trigger&&trigger.width>=64&&trigger.height>=36&&trigger.x>=0&&trigger.x+trigger.width<=390)
 await select().click()
 const list=dialog().getByRole('listbox',{name:'正文排版',exact:true})
 const option=await list.getByRole('option',{name:labels.notion,exact:true}).boundingBox()
 assert.ok(option&&option.x>=0&&option.x+option.width<=390&&option.y>=0&&option.y+option.height<=844)
 await p.keyboard.press('Escape');await list.waitFor({state:'hidden'});assert.ok(await dialog().isVisible())
 // Eight rows exceed the capped list height. Wheel to the end and hit the
 // actual final row; rendered-but-clipped options are not sufficient.
 await select().click()
 await list.hover();await p.mouse.wheel(0,420)
 await p.waitForFunction(()=>{const el=document.querySelector('[role=listbox]:popover-open');return !!el&&el.scrollTop>0})
 const last=list.getByRole('option',{name:labels.kai,exact:true})
 const box=await last.boundingBox(), clip=await list.boundingBox()
 assert.ok(box&&clip&&box.x>=clip.x&&box.x+box.width<=clip.x+clip.width+1&&box.y>=clip.y&&box.y+box.height<=clip.y+clip.height+1)
 await last.tap();await density('kai');assert.ok(await dialog().isVisible())
 await choose('default','keyboard');await choose('kai','keyboard');await choose('notion','touch')
 await choose('draft','touch');await closeSettings()
 // The invalid seed must apply only to the first navigation of this profile.
 await p.reload();await ready();await density('draft')
 passes.push('invalid legacy fallback, narrow overflow scrolling, touch, last item, keyboard Home/End, persisted draft')
 await ctx.close()
 assert.equal(await readFile(file,'utf8'),source)
 assert.equal((await stat(file,{bigint:true})).mtimeNs,originalTime)
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
 passes.push('original bytes and mtime unchanged, no draft writes, no page errors')
 console.log('PASS document-density-settings '+passes.length+'/'+passes.length,passes)
}finally{
 await browser?.close();await service?.close()
 const checked=await realpath(dir)
 assert.ok(path.dirname(checked).toLowerCase()===tempRoot.toLowerCase()&&path.basename(checked).startsWith('LocalMD-density-settings-'))
 await rm(checked,{recursive:true,force:true})
}
