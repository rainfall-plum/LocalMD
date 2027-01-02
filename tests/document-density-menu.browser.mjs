// Real Chrome, owner routes, real mouse/keyboard/touch; disposable note and profile.
// Run from repo after npm run build: node tests/document-density-menu.browser.mjs
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
import {mkdtemp,mkdir,readFile,writeFile,rm,stat,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
const base=await realpath(tmpdir()),dir=await mkdtemp(path.join(base,'LocalMD-density-menu-')),notes=path.join(dir,'notes'),file=path.join(notes,'fixture.md')
const source='# Typography\n\nFirst editable paragraph.\n\nSecond paragraph with **bold** and \u0060inline\u0060 text.\n\n- one\n- two\n\n> Quoted text.\n'
const labels={default:'默认',notion:'Notion 风格',compact:'紧凑大纲',docs:'GitHub 文档',relaxed:'舒展阅读',book:'宋体书页',draft:'等宽手稿',kai:'楷体随笔'}
const key='localmd.ui.documentDensity',errors=[],writes=[],evidence=[]
const near=(a,b,what,t=.02)=>assert.ok(Math.abs(a-b)<=t,what+': '+a+' != '+b)
let service,browser
try{
 await mkdir(notes);await writeFile(file,source);const originalTime=(await stat(file,{bigint:true})).mtimeNs
 const cfg=loadConfig('localmd.example.yaml')
 cfg.roots=[{id:'fixture',path:notes,access:'edit'}];cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.save.mode='manual'
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.lan.enabled=false
 cfg.server.port=await new Promise((ok,fail)=>{const sock=net.createServer().once('error',fail);sock.listen(0,'127.0.0.1',()=>{const port=sock.address().port;sock.close(()=>ok(port))})})
 assert.notEqual(cfg.server.port,17680)
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
 browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 let ctx,p
 const more=()=>p.getByRole('button',{name:'更多',exact:true})
 const menu=()=>p.getByRole('menu',{name:'文档操作',exact:true})
 const trigger=()=>menu().getByRole('menuitem',{name:'正文排版',exact:true})
 const sub=()=>p.getByRole('menu',{name:'正文排版',exact:true})
 const option=id=>sub().getByRole('menuitemradio',{name:labels[id],exact:true})
 const frame=()=>p.frameLocator('iframe.lmd-editor'),iframe=()=>p.locator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const rich=()=>frame().locator('.vditor-wysiwyg > .vditor-reset:visible')
 const pref=()=>p.evaluate(key=>localStorage.getItem(key),key)
 const messages=()=>p.evaluate(()=>window.densityPrefMessages.slice())
 const density=id=>frame().locator('html[data-document-density='+id+']').waitFor({state:'attached'})
 const center=b=>({x:b.x+b.width/2,y:b.y+b.height/2})
 const tick=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
 async function page(width,height,theme,hasTouch=false){
  ctx=await browser.newContext({viewport:{width,height},locale:'zh-CN',colorScheme:theme,hasTouch})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  await ctx.addInitScript(()=>{
   if(window!==window.top)return
   const log=[],post=MessagePort.prototype.postMessage
   Object.defineProperty(window,'densityPrefMessages',{value:log})
   MessagePort.prototype.postMessage=function(data,...args){
    if(data?.type==='appearance')log.push({type:'appearance',density:data.documentDensity,densityOnly:data.documentDensityOnly===true,widthOnly:data.widthOnly===true})
    else if(data?.type==='state')log.push({type:'state',mount:typeof data.value==='string'})
    return post.call(this,data,...args)
   }
  })
  p=await ctx.newPage();p.setDefaultTimeout(8000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(['PUT','POST','PATCH','DELETE'].includes(r.method())&&/\/(?:content|drafts?)(?:\/|$)/.test(new URL(r.url()).pathname))writes.push({method:r.method(),url:new URL(r.url()).pathname})})
  await p.goto(service.ticket());await ready();await density('default')
  await p.locator('html[data-theme='+theme+']').waitFor({state:'attached'})
 }
 async function openMenu(touch=false){
  if(touch)await more().tap()
  else await more().click()
  await menu().waitFor();assert.equal(await more().getAttribute('aria-expanded'),'true')
  assert.deepEqual(await menu().getByRole('group').evaluateAll(els=>els.map(el=>el.getAttribute('aria-label'))),['视图','外观','文档','工作区'])
  const appearance=menu().getByRole('group',{name:'外观',exact:true})
  assert.equal(await appearance.getByRole('menuitem').count(),1)
  assert.equal(await trigger().getAttribute('aria-haspopup'),'menu')
 }
 async function hover(){
  await trigger().hover();await sub().waitFor()
 }
 async function verifyOptions(selected,placement){
  await sub().waitFor()
  assert.equal(await sub().getAttribute('data-placement'),placement)
  const options=sub().getByRole('menuitemradio')
  const painted=await options.evaluateAll(els=>els.map(e=>{
   const glyph=e.querySelector('.density-glyph'),end=e.querySelector('.end'),text=e.querySelector('span'),r=e.getBoundingClientRect(),g=glyph?.getBoundingClientRect()
   const s=getComputedStyle(e)
   return{id:e.getAttribute('data-document-density'),label:e.textContent,checked:e.getAttribute('aria-checked'),icon:g&&[g.width,g.height],art:glyph?.innerHTML,
    row:r.height,clip:text&&text.scrollWidth>text.clientWidth+1,check:!!end,background:s.backgroundColor}
  }))
  assert.deepEqual(painted.map(r=>r.id),Object.keys(labels));assert.deepEqual(painted.map(r=>r.label.trim()),Object.values(labels))
  assert.deepEqual(painted.filter(r=>r.checked==='true').map(r=>r.id),[selected])
  assert.equal(painted.filter(r=>r.check).length,1);assert.ok(painted.find(r=>r.id===selected)?.check)
  assert.equal(new Set(painted.map(r=>r.art)).size,8,'all eight visible glyphs must differ')
  for(const e of painted){assert.deepEqual(e.icon,[16,16],e.label+' icon dimensions');assert.ok(!e.clip,e.label+' clipped');near(e.row,34,e.label+' row height')}
  assert.notEqual(painted.find(r=>r.id===selected)?.background,painted.find(r=>r.id!==selected)?.background,'current mode row needs a visible distinct fill')
  return painted
 }
 async function geometry(){
  const [parent,row,child]=await Promise.all([menu().boundingBox(),trigger().boundingBox(),sub().boundingBox()])
  assert.ok(parent&&row&&child,'actual menu boxes')
  near(child.width,168,'submenu width')
  near(parent.x-child.x-child.width,6,'horizontal gap')
  // Compare painted border-box edges; no guessed target alignment.
  near(child.y,row.y,'strict top edge alignment')
  const intrinsic=await sub().evaluate(e=>{const s=getComputedStyle(e),g=e.querySelector(':scope > [role=group]');return g.getBoundingClientRect().height+['paddingTop','paddingBottom','borderTopWidth','borderBottomWidth'].reduce((n,k)=>n+parseFloat(s[k]),0)})
  const available=parent.y+parent.height-row.y
  near(child.height,Math.min(available,intrinsic),'natural or constrained height')
  if(available<intrinsic)near(child.y+child.height,parent.y+parent.height,'constrained bottom edge alignment')
  const bridge=await p.locator('.density-menu-bridge').boundingBox()
  assert.ok(bridge);near(bridge.y,child.y,'bridge top');near(bridge.height,child.height,'bridge actual height')
  const scroll=await sub().evaluate(e=>({scroll:e.scrollHeight,client:e.clientHeight,top:e.scrollTop,overflow:getComputedStyle(e).overflowY}))
  assert.equal(scroll.overflow,'auto')
  if(available>=intrinsic){assert.equal(scroll.scroll,scroll.client,'natural menu cannot scroll');assert.equal(scroll.top,0,'natural menu has no residual scroll')}
  else if(intrinsic-available>=1)assert.ok(scroll.scroll>scroll.client,'constrained menu must scroll')
  const vp=p.viewportSize()
  for(const v of [parent,row,child])assert.ok(v.x>=0&&v.y>=0&&v.x+v.width<=vp.width+1&&v.y+v.height<=vp.height+1,'menu clipped at viewport boundary')
  return {parent,row,child,intrinsic,available,scroll}
 }
 async function crossGap(){
  const g=await geometry(),y=g.row.y+g.row.height/2
  await p.mouse.move(g.row.x+2,y,{steps:4})
  const mid=(g.parent.x+g.child.x+g.child.width)/2
  await p.mouse.move(mid,y,{steps:5});await p.waitForTimeout(120)
  assert.ok(await sub().isVisible(),'submenu disappeared while crossing real gap')
  await p.mouse.move(g.child.x+g.child.width-7,y,{steps:5})
  assert.ok(await sub().isVisible(),'submenu disappeared after pointer entered')
 }
 async function choose(id,input='mouse'){
  const old=await iframe().elementHandle(),doc=await old.contentFrame(),root=await doc.locator('html').elementHandle()
  const before=(await messages()).length,prior=await pref(),same=prior===JSON.stringify(id)||prior===null&&id==='default'
  if(input==='touch')await option(id).tap()
  else if(input==='keyboard')await p.keyboard.press('Enter')
  else await option(id).click()
  await density(id);await sub().waitFor({state:'hidden'});await menu().waitFor({state:'hidden'})
  assert.equal(await pref(),JSON.stringify(id),'preference write')
  assert.equal(await more().getAttribute('aria-expanded'),'false')
  assert.ok(await old.evaluate(e=>e.isConnected&&e===document.querySelector('iframe.lmd-editor')),'menu selection remounted editor')
  assert.ok(await root.evaluate(e=>e===document.documentElement),'menu selection replaced iframe content')
  assert.deepEqual((await messages()).slice(before),same?[]:[{type:'appearance',density:id,densityOnly:true,widthOnly:false}],id+' only editor appearance may change')
  await old.dispose();await root.dispose()
 }
 async function settings(id,next){
  await openMenu()
  await menu().getByRole('menuitem',{name:'设置',exact:true}).click()
  const d=p.getByRole('dialog',{name:'设置',exact:true})
  await d.getByRole('tab',{name:'外观',exact:true}).click()
  const select=d.getByRole('combobox',{name:'正文排版',exact:true})
  assert.equal(await select.locator('span').innerText(),labels[id])
  const a=await select.boundingBox()
  near(a.width,156,'settings trigger 132 -> 156px',.05)
  await select.click()
  const list=d.getByRole('listbox',{name:'正文排版',exact:true});await list.waitFor()
  const b=await list.boundingBox()
  near(b.width,156,'settings list matches 156px trigger',.05)
  assert.deepEqual(await list.getByRole('option').allTextContents(),Object.values(labels))
  assert.equal(await list.getByRole('option',{name:labels[id],exact:true}).getAttribute('aria-selected'),'true')
  if(next){await list.getByRole('option',{name:labels[next],exact:true}).click();await density(next);assert.equal(await pref(),JSON.stringify(next))}
  else await p.keyboard.press('Escape')
  await list.waitFor({state:'hidden'});await p.keyboard.press('Escape');await d.waitFor({state:'hidden'})
 }
 await page(1440,450,'light')
 const clean=await rich().innerText(),startWrites=writes.length
 await openMenu();await hover();let rows=await verifyOptions('default','side'),g=await geometry();await crossGap()
 // Menu must scroll INDEPENDENTLY; the parent and underlying note do not move.
 const beforeScroll=await menu().evaluate(e=>e.scrollTop)
 const scroll=await sub().evaluate(e=>({scroll:e.scrollHeight,client:e.clientHeight,top:e.scrollTop}))
 assert.ok(scroll.scroll>scroll.client,'submenu should have actual overflow at approved alignment')
 await sub().hover();await p.mouse.wheel(0,400);await p.waitForFunction(()=>document.querySelector('.density-menu')?.scrollTop>0)
 assert.equal(await menu().evaluate(e=>e.scrollTop),beforeScroll)
 const last=await option('kai').boundingBox(),clip=await sub().boundingBox()
 assert.ok(last&&clip&&last.y>=clip.y&&last.y+last.height<=clip.y+clip.height+1,'last option reachable by actual wheel scrolling')
 if(process.env.QA_DENSITY_SHOTS)await p.screenshot({path:path.join(process.env.QA_DENSITY_SHOTS,'density-constrained.png')})
 await choose('kai')
 await p.setViewportSize({width:1440,height:900})
 // On the actual parent menu, scroll just enough to put the trigger higher
 // and make the content fit. Open explicitly so viewport changes preserve
 // focus, even while the pointer is physically over the parent.
 await openMenu();await trigger().click();await sub().waitFor()
 let fit=await geometry()
 if(fit.available<fit.intrinsic+12){
  const parentBox=fit.parent,old=await menu().evaluate(e=>e.scrollTop)
  await p.mouse.move(parentBox.x+parentBox.width-22,parentBox.y+parentBox.height-18)
  await p.mouse.wheel(0,Math.ceil(fit.intrinsic+12-fit.available))
  await p.waitForFunction(v=>document.querySelector('.layout-menu[aria-label="文档操作"]')?.scrollTop>v,old)
  await tick();fit=await geometry()
 }
 assert.ok(fit.available>=fit.intrinsic+1,'real parent scroll must expose sufficient room')
 assert.ok(fit.child.y+fit.child.height<fit.parent.y+fit.parent.height,'no bottom filler')
 if(process.env.QA_DENSITY_SHOTS)await p.screenshot({path:path.join(process.env.QA_DENSITY_SHOTS,'density-natural.png')})
 // Resize across the intrinsic threshold. The parent can have fractional
 // coordinates, so use the two nearby integer viewports and record actual
 // room rather than assuming a fixed desktop header height.
 const threshold=fit.row.y+fit.intrinsic+8
 const boundary=[]
 for(const h of [Math.floor(threshold)-1,Math.round(threshold),Math.ceil(threshold)+1,900]){
  await p.setViewportSize({width:1440,height:h});await tick()
  const state=await geometry();boundary.push({h,available:state.available,intrinsic:state.intrinsic,height:state.child.height,scroll:state.scroll})
 }
 assert.ok(boundary[0].available<fit.intrinsic&&Math.abs(boundary[0].available-fit.intrinsic)<2.1,'near threshold below')
 assert.ok(boundary[2].available>=fit.intrinsic&&Math.abs(boundary[2].available-fit.intrinsic)<2.1,'near threshold above')
 assert.ok(boundary.at(-1).available>=fit.intrinsic,'resize back to natural')
 evidence.push({natural:fit,boundary})
 await p.keyboard.press('Escape');await sub().waitFor({state:'hidden'});await p.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
 // Every mode is actually selected through the quick menu, not just inspected.
 let prior='kai'
 for(const id of Object.keys(labels).filter(id=>id!=='kai')){
  await openMenu();await hover();await verifyOptions(prior,'side');await choose(id);prior=id
 }
 assert.equal(await rich().innerText(),clean)
 assert.equal(await readFile(file,'utf8'),source);assert.equal((await stat(file,{bigint:true})).mtimeNs,originalTime)
 assert.equal(writes.length,startWrites,'clean density-only changes must not write content/drafts')
 await settings(prior,'notion');prior='notion'
 await p.reload();await ready();await density(prior)
 await openMenu();await hover();const beforeParentScroll=await menu().evaluate(e=>e.scrollTop)
 await p.mouse.wheel(0,38);await p.waitForFunction(v=>document.querySelector('.layout-menu[aria-label="文档操作"]')?.scrollTop>v,beforeParentScroll)
 await p.waitForTimeout(200)
 if(!await sub().isVisible())await hover()
 await geometry();await p.keyboard.press('Escape');await sub().waitFor({state:'hidden'});await p.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
 await openMenu();await hover();await verifyOptions(prior,'side');await p.keyboard.press('Escape')
 await sub().waitFor({state:'hidden'});assert.ok(await menu().isVisible())
 assert.ok(await trigger().evaluate(e=>document.activeElement===e),'Esc child restores parent focus')
 await p.keyboard.press('Escape');await menu().waitFor({state:'hidden'});assert.ok(await more().evaluate(e=>document.activeElement===e))
 // Existing menu actions stay functional and moving to another group closes child.
 await openMenu();await hover();const wide=menu().getByRole('menuitemcheckbox',{name:'全宽显示',exact:true})
 await wide.hover();await sub().waitFor({state:'hidden'});await wide.click();await frame().locator('html[data-width=full]').waitFor({state:'attached'})
 await openMenu();await wide.click();await frame().locator('html[data-width=normal]').waitFor({state:'attached'})
 await openMenu();await hover()
 await p.setViewportSize({width:1366,height:768});await tick()
 if(await sub().isVisible())await geometry()
 else{await hover();await geometry()}
 await p.mouse.click(25,23);await menu().waitFor({state:'hidden'});await sub().waitFor({state:'hidden'})
 // A short but wide viewport can scroll the parent's anchor completely away.
 // Child focus must not dangle; ArrowDown must work even if focus returned
 // to the "more" trigger while the original menu stayed open.
 await p.setViewportSize({width:1440,height:370});await openMenu()
 await trigger().click();await sub().waitFor();await geometry()
 const shortBox=await menu().boundingBox()
 await menu().evaluate(e=>{
  // Observe the physical scroll event before React reacts and dismisses the
  // menu. This is measurement only; actual scrolling is always mouse wheel.
  window.densityScrollWitness=null
  document.addEventListener('scroll',function watch(ev){if(ev.target!==e)return
   const a=e.querySelector('.density-trigger').getBoundingClientRect(),b=e.getBoundingClientRect()
   window.densityScrollWitness={scrollTop:e.scrollTop,anchorBottom:a.bottom,anchorTop:a.top,parentTop:b.top}
   if(a.top<b.top)document.removeEventListener('scroll',watch,true)
  },true)
 })
 await p.mouse.move(shortBox.x+shortBox.width-30,shortBox.y+shortBox.height-15)
 await p.mouse.wheel(0,800)
 await sub().waitFor({state:'hidden'});await menu().waitFor({state:'hidden'})
 const witness=await p.evaluate(()=>window.densityScrollWitness)
 assert.ok(witness?.scrollTop>0&&witness.anchorTop<witness.parentTop,'real wheel did not actually clip anchor: '+JSON.stringify(witness))
 assert.ok(await more().evaluate(e=>e===document.activeElement),'focus lost after detached flyout')
 await p.keyboard.press('ArrowDown');await menu().waitFor()
 assert.ok(await menu().evaluate(e=>e.contains(document.activeElement)),'ArrowDown cannot re-enter the parent menu')
 await p.keyboard.press('Home')
 for(let i=0;i<12&&!await trigger().evaluate(e=>document.activeElement===e);i++)await p.keyboard.press('ArrowDown')
 assert.ok(await trigger().evaluate(e=>e===document.activeElement))
 await p.keyboard.press('ArrowLeft');await sub().waitFor();await geometry();await p.keyboard.press('Escape');await sub().waitFor({state:'hidden'})
 await p.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
 // Desktop cursor in a narrow frame should NOT unexpectedly replace the
 // parent on hover. Explicit click opens the in-place, returnable subpage.
 await p.setViewportSize({width:1440,height:900});await openMenu();await hover()
 await p.setViewportSize({width:390,height:844})
 await sub().waitFor({state:'hidden'});assert.ok(await menu().isVisible(),'hover-only flyout should close, parent should remain')
 await trigger().hover();await p.waitForTimeout(220);assert.equal(await sub().count(),0,'narrow desktop hover unexpectedly enters inline subpage')
 await trigger().click();await sub().waitFor();await verifyOptions(prior,'inline')
 await sub().getByRole('menuitem',{name:'返回文档操作',exact:true}).click();await menu().waitFor()
 await p.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
 await p.setViewportSize({width:1440,height:900});await openMenu();await trigger().click();await sub().waitFor();await geometry()
 await p.setViewportSize({width:390,height:844})
 await sub().locator('[role=menuitemradio]').first().waitFor()
 await p.waitForFunction(()=>document.querySelector('.density-menu')?.dataset.placement==='inline')
 await verifyOptions(prior,'inline')
 await sub().getByRole('menuitem',{name:'返回文档操作',exact:true}).click();await menu().waitFor()
 await p.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
 evidence.push({theme:'light',geometry:g,labels:rows.map(r=>r.label),scroll,allModes:true,settingsWidth:156,hiddenAnchorKeyboardRecovery:true,narrowMouseExplicitEntry:true})
 await ctx.close()
 // Dark theme, real keyboard path and focus restoration. Parent and child each
 // have their own roving focus, so sibling submenu options never pollute parent.
 await page(1440,900,'dark')
 await more().press('ArrowDown');await menu().waitFor()
 for(let i=0;i<12&&!await trigger().evaluate(e=>document.activeElement===e);i++)await p.keyboard.press('ArrowDown')
 assert.ok(await trigger().evaluate(e=>document.activeElement===e),'keyboard can reach submenu trigger')
 await p.keyboard.press('ArrowLeft');await sub().waitFor()
 rows=await verifyOptions('default','side');g=await geometry()
 await p.keyboard.press('End');assert.ok(await option('kai').evaluate(e=>document.activeElement===e))
 await p.keyboard.press('ArrowUp');assert.ok(await option('draft').evaluate(e=>document.activeElement===e))
 await p.keyboard.press('Home');assert.ok(await option('default').evaluate(e=>document.activeElement===e))
 await p.keyboard.press('ArrowDown');assert.ok(await option('notion').evaluate(e=>document.activeElement===e))
 await choose('notion','keyboard')
 assert.ok(await more().evaluate(e=>document.activeElement===e))
 await openMenu();await hover();await crossGap();await choose('docs')
 await settings('docs')
 evidence.push({theme:'dark',geometry:g,keyboard:true,settingsWidth:156})
 await ctx.close()
 // Narrow/touch view: actual taps and wheel reach the final item without a
 // submenu extending off screen; return to parent works before selection.
 await page(390,844,'light',true)
 await openMenu(true);const parent=await menu().boundingBox();await trigger().tap()
 await sub().waitFor();await verifyOptions('default','inline')
 const child=await sub().boundingBox()
 near(child.x,parent.x,'inline menu left');near(child.width,parent.width,'inline menu width')
 assert.ok(child.y>=0&&child.y+child.height<=844&&child.x+child.width<=390)
 await sub().getByRole('menuitem',{name:'返回文档操作',exact:true}).tap();await menu().waitFor();await trigger().tap();await sub().waitFor()
 await option('kai').scrollIntoViewIfNeeded();await choose('kai','touch')
 await p.reload();await ready();await density('kai');await openMenu(true);await trigger().tap();await verifyOptions('kai','inline')
 await p.keyboard.press('Escape');await sub().waitFor({state:'hidden'});await p.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
 evidence.push({theme:'light',viewport:[390,844],fallback:'inline',touch:true})
 await ctx.close()
 // Edit while dirty, change appearance and undo the prior edit. File bytes and
 // mtime cannot be altered by quick-menu selection, even with an active draft.
 await page(1280,720,'light')
 const para=rich().locator('p').filter({hasText:'First editable paragraph.'}).first()
 await para.click();await p.keyboard.press('End');await p.keyboard.insertText(' EDITED')
 await rich().locator('p').filter({hasText:/^First editable paragraph\. EDITED$/}).first().waitFor()
 await p.waitForFunction(()=>document.querySelector('.save-state.needs-save')?.textContent.includes('草稿已保存'))
 const dirty=await para.innerText(),dirtyState=await p.locator('.save-state').innerText(),dirtyWrites=writes.length
 await openMenu();await hover();await choose('book')
 assert.equal(await para.innerText(),dirty,'hot density selection altered dirty editor')
 assert.equal(await p.locator('.save-state').innerText(),dirtyState,'dirty status altered')
 assert.ok(await p.locator('.save-state.needs-save').isVisible())
 assert.equal(writes.length,dirtyWrites,'density choice emitted an extra content/draft write')
 await para.click();await p.keyboard.press('Control+z')
 await para.filter({hasText:/^First editable paragraph\.$/}).waitFor()
 assert.equal(await para.innerText(),'First editable paragraph.','native undo history must survive appearance-only selection')
 await ctx.close()
 assert.equal(await readFile(file,'utf8'),source);assert.equal((await stat(file,{bigint:true})).mtimeNs,originalTime)
 assert.ok(writes.every(w=>!w.url.endsWith('/content')),'original was written');assert.deepEqual(errors,[])
 evidence.push({dirty:true,undo:true,sourcePreserved:true})
 console.log('PASS document-density-menu',JSON.stringify(evidence))
}finally{
 await browser?.close();await service?.close()
 const checked=await realpath(dir)
 assert.ok(path.dirname(checked).toLowerCase()===base.toLowerCase()&&path.basename(checked).startsWith('LocalMD-density-menu-'))
 await rm(checked,{recursive:true,force:true,maxRetries:4})
}
