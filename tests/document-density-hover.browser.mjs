// Real Windows Chrome mouse trajectories against an isolated production owner.
// A previous build can be explicitly selected to document the old race:
// LOCALMD_HOVER_BUILD_ROOT=<previous build> node tests/document-density-hover.browser.mjs --baseline
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {mkdtemp,mkdir,writeFile,readFile,stat,realpath,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {pathToFileURL} from 'node:url'
const baseline=process.argv.includes('--baseline'),repo=process.cwd(),build=path.resolve(process.env.LOCALMD_HOVER_BUILD_ROOT||repo)
if(baseline&&!process.env.LOCALMD_HOVER_BUILD_ROOT)throw Error('Baseline needs explicit old build')
const {createServer}=await import(pathToFileURL(path.join(build,'dist/server/server.js')).href)
const {loadConfig}=await import(pathToFileURL(path.join(build,'dist/server/config.js')).href)
const base=await realpath(tmpdir()),tmp=await mkdtemp(path.join(base,'LocalMD-hover-density-')),notes=path.join(tmp,'notes'),file=path.join(notes,'fixture.md')
const md='# Hover fixture\n\nA document with **unchanged** Markdown.\n\n- One\n- Two\n'
const trajectories=[
 {name:'instant-horizontal',from:[.5,.5],to:[.88,.065],steps:1,delay:0},
 {name:'fast-horizontal',from:[.96,.5],to:[.4,.065],steps:6,delay:0},
 {name:'fast-diagonal-last',from:[.96,.5],to:[.5,.94],steps:8,delay:0},
 {name:'normal-diagonal-last',from:[.96,.5],to:[.5,.94],steps:14,delay:8},
 {name:'normal-diagonal-middle',from:[.96,.5],to:[.4,.56],steps:12,delay:12},
 {name:'center-diagonal-last',from:[.55,.5],to:[.3,.94],steps:10,delay:12},
 {name:'slow-horizontal',from:[.92,.55],to:[.2,.08],steps:14,delay:15},
 {name:'slow-diagonal-from-right',from:[.96,.55],to:[.5,.91],steps:15,delay:18},
 {name:'left-edge-diagonal',from:[.03,.9],to:[.85,.83],steps:6,delay:8},
 {name:'child-right-border',from:[.85,.45],to:[.98,.43],steps:8,delay:8},
 {name:'child-bottom-border',from:[.92,.6],to:[.8,.98],steps:12,delay:7},
]
let service,browser,ctx,p
const errors=[],writes=[],records=[],leaves=[]
try{
 await mkdir(notes);await writeFile(file,md);const time=(await stat(file,{bigint:true})).mtimeNs
 const cfg=loadConfig(path.join(build,'localmd.example.yaml'));cfg.roots=[{id:'fixture',path:notes,access:'edit'}];cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.save.mode='manual';cfg.lan.enabled=false
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
 cfg.server.port=await new Promise((r,j)=>{const s=net.createServer().once('error',j).listen(0,'127.0.0.1',()=>{const v=s.address().port;s.close(()=>r(v))})})
 assert.notEqual(cfg.server.port,17680);process.chdir(build)
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
 browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 const more=()=>p.getByRole('button',{name:'更多',exact:true}),menu=()=>p.getByRole('menu',{name:'文档操作',exact:true}),anchor=()=>menu().getByRole('menuitem',{name:'正文排版',exact:true}),sub=()=>p.getByRole('menu',{name:'正文排版',exact:true})
 const point=(r,f)=>({x:r.x+r.width*f[0],y:r.y+r.height*f[1]})
 const inside=(r,x,y)=>x>=r.x&&x<=r.x+r.width&&y>=r.y&&y<=r.y+r.height
 async function page(width,height,theme,touch=false){
  ctx=await browser.newContext({viewport:{width,height},locale:'zh-CN',colorScheme:theme,hasTouch:touch})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  p=await ctx.newPage();p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(['PUT','POST','PATCH','DELETE'].includes(r.method())&&/\/(?:content|drafts?)(?:\/|$)/.test(new URL(r.url()).pathname))writes.push(new URL(r.url()).pathname)})
  await p.goto(service.ticket());await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  // Read-only event observation: prove the path crosses actual parent menu
  // rows and record the last mouse point when the child is removed.
  await p.evaluate(()=>{
   const q=window.hoverWitness={trace:[],last:null,visibility:[],shown:false}
   document.addEventListener('pointermove',e=>{
    const hit=document.elementFromPoint(e.clientX,e.clientY),item=hit?.closest('button,[role=menu]')
    q.last={x:e.clientX,y:e.clientY,t:performance.now(),hit:item?.getAttribute('aria-label')||item?.textContent?.slice(0,45)||item?.className||''}
    q.trace.push(q.last)
   },{capture:true,passive:true})
   const o=new MutationObserver(()=>{
    const shown=!!document.querySelector('.density-menu')
    if(shown!==q.shown){q.shown=shown;q.visibility.push({shown,t:performance.now(),last:q.last})}
   });o.observe(document.body,{subtree:true,childList:true})
  })
 }
 async function dismiss(){
  if(await sub().isVisible()){await p.keyboard.press('Escape');await sub().waitFor({state:'hidden'})}
  if(await menu().isVisible()){await p.keyboard.press('Escape');await menu().waitFor({state:'hidden'})}
 }
 async function open(from=[.5,.5],natural=false){
  await more().click();await menu().waitFor()
  if(natural){
   // Move the trigger up through the real scrollable parent. No synthetic
   // hover or injected styling: test the newly shorter pointer corridor.
   const box=await menu().boundingBox(),before=await menu().evaluate(e=>e.scrollTop)
   await p.mouse.move(box.x+box.width-20,box.y+box.height-18)
   await p.mouse.wheel(0,38)
   await p.waitForFunction(v=>document.querySelector('.layout-menu[aria-label="文档操作"]')?.scrollTop>v,before)
  }
  const row=await anchor().boundingBox(),start=point(row,from)
  await p.mouse.move(start.x,start.y);await sub().waitFor()
  assert.equal(await sub().getAttribute('data-placement'),'side')
  const child=await sub().boundingBox(),parent=await menu().boundingBox()
  assert.ok(child&&parent&&row)
  const intrinsic=await sub().evaluate(e=>{const s=getComputedStyle(e);return e.querySelector(':scope > [role=group]').getBoundingClientRect().height+['paddingTop','paddingBottom','borderTopWidth','borderBottomWidth'].reduce((n,k)=>n+parseFloat(s[k]),0)})
  const available=parent.y+parent.height-row.y
  assert.ok(Math.abs(child.y-row.y)<.02&&Math.abs(child.height-(baseline?available:Math.min(available,intrinsic)))<.02,'flyout geometry changed before move')
  if(natural){assert.ok(available>intrinsic&&Math.abs(child.height-intrinsic)<.02,'natural flyout witness');const bridge=await p.locator('.density-menu-bridge').boundingBox();assert.ok(bridge&&Math.abs(bridge.height-child.height)<.02)}
  await p.evaluate(()=>{const q=window.hoverWitness;q.trace=[];q.visibility=[];q.last=null})
  return {row,start,child,parent}
 }
 async function move(from,to,n,ms){
  const start=performance.now()
  for(let i=1;i<=n;i++){
   const t=i/n;await p.mouse.move(from.x+(to.x-from.x)*t,from.y+(to.y-from.y)*t)
   if(ms&&i!==n)await p.waitForTimeout(ms)
  }
  return performance.now()-start
 }
 async function run(caseName,theme,spec,index,natural=false){
  const {row,start,child,parent}=await open(spec.from,natural),end=point(child,spec.to)
  const travel=await move(start,end,spec.steps,spec.delay)
  // Hold on the arrived child longer than the old close timer.
  await p.waitForTimeout(230)
  const shown=await sub().isVisible(),w=await p.evaluate(()=>window.hoverWitness)
  const gone=w.visibility.find(x=>!x.shown)
  const hit=await p.evaluate(({x,y})=>!!document.elementFromPoint(x,y)?.closest('.density-menu'),end)
  const traversedParent=w.trace.filter(e=>inside(parent,e.x,e.y)&&!inside(row,e.x,e.y)).length
  const entry={caseName,theme,index,name:spec.name,travel:Math.round(travel),shown,hit,traversedParent,closedDuringMove:!!gone,closure:gone||null,
    trace:w.trace.slice(0,30),visibleEvents:w.visibility}
  records.push(entry)
  console.log(JSON.stringify({caseName,theme,index,name:spec.name,travel:entry.travel,shown,hit,traversedParent,closedDuringMove:entry.closedDuringMove}))
  await dismiss()
  return shown&&hit&&!gone
 }
 if(process.argv.includes('--leave-probe')){
  await page(1024,768,'dark')
  await p.evaluate(()=>{
   window.leaveTrace=[]
   for(const type of ['pointerout','pointerleave','pointerover','pointerenter','mouseout','mouseleave']){
    document.addEventListener(type,e=>{
     const desc=n=>n instanceof Element?{tag:n.tagName,label:n.getAttribute('aria-label'),class:n.className?.baseVal||n.className||''}:String(n)
     window.leaveTrace.push({type,target:desc(e.target),related:desc(e.relatedTarget),x:e.clientX,y:e.clientY,time:performance.now()})
    },true)
   }
  })
  const {child}=await open([.85,.5]),to={x:Math.max(15,child.x-95),y:child.y+child.height+55}
  await p.evaluate(()=>{window.leaveTrace=[]})
  const state=()=>p.evaluate(({x,y})=>({point:document.elementFromPoint(x,y)?.tagName,active:document.activeElement?.outerHTML.slice(0,240),
   anchorHover:document.querySelector('.density-trigger')?.matches(':hover'),subHover:document.querySelector('.density-menu')?.matches(':hover'),
   bridgeHover:document.querySelector('.density-menu-bridge')?.matches(':hover'),pointer:window.hoverWitness.last,
   trace:window.leaveTrace.slice(-22)}),to)
  const before=await state();await p.mouse.move(to.x,to.y);await p.waitForTimeout(430);const after=await state()
  console.log('CROSS_IFRAME_PROBE',JSON.stringify({before,after,shown:await sub().isVisible()}))
  await dismiss();await ctx.close()
 }else{
 // Use repeated real paths and several border approaches rather than forcing
 // React pointer events or using synthetic hover handlers.
 await page(1440,900,'light')
 for(let repetition=0;repetition<2;repetition++)for(const spec of trajectories)await run('1440x900','light',spec,repetition)
 if(!baseline)for(const spec of trajectories.filter(s=>['instant-horizontal','normal-diagonal-last','slow-diagonal-from-right','child-bottom-border'].includes(s.name)))await run('1440x900-natural','light',spec,0,true)
 await ctx.close()
 // Compact desktop geometry and dark theme, fewer targeted paths.
 await page(1024,768,'dark')
 for(const spec of trajectories.filter(s=>/fast-diagonal|normal-diagonal|slow-diagonal|child-right/.test(s.name)))await run('1024x768','dark',spec,0)
 if(baseline){
  const premature=records.filter(r=>!r.shown||!r.hit||r.closedDuringMove)
  assert.ok(premature.length,'Old build race was not reproduced by this path matrix')
  console.log('REPRODUCED baseline false-close',premature.length,'/',records.length)
  await ctx.close()
 }else{
 // Genuine leave must expire instead of leaving a stagnant popup open.
 for(const [name,fromSub,endpoint] of [
  ['other-parent-row',false,'parent'],['outside-window-region',false,'body'],['leave-submenu',true,'body']
 ]){
  const {row,child,parent,start}=await open([.85,.5])
  if(fromSub){const pos=point(child,[.8,.3]);await move(start,pos,5,0);await sub().waitFor()}
  const to=endpoint==='parent'?point(parent,[.8,.8]):{x:Math.max(15,child.x-95),y:child.y+child.height+55}
  const startTime=performance.now();await p.mouse.move(to.x,to.y)
  await sub().waitFor({state:'hidden',timeout:1800})
  const elapsed=performance.now()-startTime;assert.ok(elapsed<1600,'true leave lingered too long')
  assert.ok(await menu().isVisible(),'pointer leaving flyout alone dismissed parent')
  leaves.push({name,elapsed:Math.round(elapsed)});await dismiss()
 }
 // A cursor that stops within the potential safe triangle is NOT ongoing
 // intent; neither is a cursor that reverses to the right across parent rows.
 for(const reversal of [false,true]){
  const {start,child,parent}=await open([.96,.5]),dest=point(child,[.7,.86])
  const mid={x:start.x+(dest.x-start.x)*.24,y:start.y+(dest.y-start.y)*.28}
  await move(start,mid,3,0)
  if(reversal)await p.mouse.move(parent.x+parent.width-7,mid.y)
  const began=performance.now();await sub().waitFor({state:'hidden',timeout:1400})
  const elapsed=performance.now()-began
  assert.ok(elapsed<1200,'static or reversed mouse incorrectly holds flyout')
  leaves.push({name:reversal?'reverse-right':'stationary-in-corridor',elapsed:Math.round(elapsed)})
  await dismiss()
 }
 // Wheel inside the child must not alter the parent scroll or close the menu.
 await p.setViewportSize({width:1024,height:450})
 let g=await open();const pointer=point(g.child,[.5,.5]);await p.mouse.move(pointer.x,pointer.y)
 const prior=await menu().evaluate(e=>e.scrollTop)
 await p.mouse.wheel(0,480);await p.waitForFunction(()=>document.querySelector('.density-menu')?.scrollTop>0)
 assert.equal(await menu().evaluate(e=>e.scrollTop),prior)
 assert.ok(await sub().isVisible())
 await p.mouse.move(g.child.x+g.child.width/2,g.child.y+g.child.height/2);await p.waitForTimeout(240);assert.ok(await sub().isVisible())
 await p.keyboard.press('Escape');await sub().waitFor({state:'hidden'});assert.ok(await menu().isVisible())
 assert.ok(await anchor().evaluate(e=>document.activeElement===e))
 await p.keyboard.press('Escape');await menu().waitFor({state:'hidden'})
 await p.setViewportSize({width:1024,height:768})
 g=await open();await p.mouse.click(25,23);await menu().waitFor({state:'hidden'});await sub().waitFor({state:'hidden'})
 // Grace across sibling rows must not eat real clicks on existing actions.
 g=await open([.9,.6]);const images=menu().getByRole('menuitem',{name:'文档图片',exact:true})
 await images.click();await p.getByRole('dialog').waitFor();await p.keyboard.press('Escape');await p.getByRole('dialog').waitFor({state:'hidden'})
 // Keyboard entry, selection and exit remain immediate and reliable.
 await more().press('ArrowDown');await menu().waitFor()
 for(let i=0;i<12&&!await anchor().evaluate(e=>document.activeElement===e);i++)await p.keyboard.press('ArrowDown')
 assert.ok(await anchor().evaluate(e=>document.activeElement===e))
 await p.keyboard.press('ArrowLeft');await sub().waitFor();await p.keyboard.press('End')
 assert.ok(await sub().getByRole('menuitemradio',{name:'楷体随笔',exact:true}).evaluate(e=>document.activeElement===e))
 await p.keyboard.press('Enter');await menu().waitFor({state:'hidden'})
 await p.frameLocator('iframe.lmd-editor').locator('html[data-document-density=kai]').waitFor({state:'attached'})
 await ctx.close()
 // Narrow touch fallback does not accidentally open with a synthesized hover.
 await page(390,844,'light',true)
 await more().tap();await anchor().tap();await sub().waitFor();assert.equal(await sub().getAttribute('data-placement'),'inline')
 await sub().getByRole('menuitem',{name:'返回文档操作',exact:true}).tap();await menu().waitFor()
 await anchor().tap();await sub().getByRole('menuitemradio',{name:'Notion 风格',exact:true}).tap()
 await p.frameLocator('iframe.lmd-editor').locator('html[data-document-density=notion]').waitFor({state:'attached'})
 await menu().waitFor({state:'hidden'});await ctx.close()
 assert.equal(await readFile(file,'utf8'),md);assert.equal((await stat(file,{bigint:true})).mtimeNs,time);assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
 const failed=records.filter(r=>!r.shown||!r.hit||r.closedDuringMove)
 assert.equal(failed.length,0,JSON.stringify(failed));console.log('PASS',records.length,'physical paths, true-leave/scroll/outside/Escape/keyboard/touch',JSON.stringify(leaves))
 }
 }
}finally{
 await ctx?.close().catch(()=>{});await browser?.close();await service?.close()
 const checked=await realpath(tmp);assert.ok(path.dirname(checked).toLowerCase()===base.toLowerCase()&&path.basename(checked).startsWith('LocalMD-hover-density-'))
 await rm(checked,{recursive:true,force:true,maxRetries:4})
 if(process.env.LOCALMD_HOVER_EVIDENCE&&!process.argv.includes('--leave-probe')){
  const out=process.env.LOCALMD_HOVER_EVIDENCE;await mkdir(out,{recursive:true})
  await writeFile(path.join(out,baseline?'baseline.json':'candidate.json'),JSON.stringify({baseline,records,leaves,errors,writes},null,2))
 }
}
