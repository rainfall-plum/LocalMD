// R09: real Windows Chrome editor geometry. The real notebook and formal server are never read.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
const repo=process.cwd(),require=createRequire(path.join(repo,'package.json')),{chromium}=require('playwright')
const {createServer}=await import(pathToFileURL(path.join(repo,'dist/server/server.js')).href),{loadConfig}=await import(pathToFileURL(path.join(repo,'dist/server/config.js')).href)
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'lmd-r09-body-width-')),notes=path.join(tmp,'notes'),out=process.env.LOCALMD_R09_EVIDENCE,baseline=process.argv.includes('--baseline'),maxWidth=baseline?800:960
const long='WIDE_PROBE '+('阅读宽度应当取决于可用空间和固定正文上限，而不是跟着侧栏开关无限放大。'.repeat(10))
const fence=String.fromCharCode(96).repeat(3),cells=Array.from({length:12},(_,i)=>'Column_'+i+'_VeryLongWithoutBreak')
const doc=['# Width geometry','',long,'','[Link probe](#width-geometry)','','| '+cells.join(' | ')+' |','| '+cells.map(()=> '---').join(' | ')+' |','| '+cells.map(x=>x+'123456').join(' | ')+' |','',fence+'text','LONG_CODE_'+'abcdef0123456789'.repeat(42),fence,'','## Another heading','','尾部不改变。',''].join('\n')
const r={baseline,maxWidth,cases:[],errors:[],external:[],writes:[],cleanup:{}}
let svc,browser,ctx,p,port
async function probe(n){return new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject);s.listen(n,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p))})})}
const frame=()=>p.frameLocator('iframe.lmd-editor'),paneNames={wysiwyg:'.vditor-wysiwyg > .vditor-reset',ir:'.vditor-ir > .vditor-reset',sv:'.vditor-preview > .vditor-reset',reader:'.vditor-preview > .vditor-reset'},modeNames={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const view=mode=>frame().locator(paneNames[mode]+':visible')
const b=(name)=>p.getByRole('button',{name,exact:true})
const tick=()=>p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))))
async function menu(name){await b('更多').click();await p.getByRole('menuitemcheckbox',{name,exact:true}).click();await tick()}
async function modeTo(mode){
 if(mode==='reader'){await menu('阅读模式');await frame().locator('html[data-reading=yes]').waitFor()}
 else{
   if(await b('退出阅读模式').isVisible())await b('退出阅读模式').click()
   await b(modeNames[mode]).click();await frame().locator('html[data-mode='+mode+']').waitFor()
 }
 await view(mode).waitFor();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await tick()
}
async function side(open){
 const toggle=b(open?'展开侧栏':'收起侧栏')
 if(await toggle.isVisible())await toggle.click()
 if(open)await p.getByRole('separator',{name:'调整侧栏宽度'}).waitFor()
 else await p.getByRole('separator',{name:'调整侧栏宽度'}).waitFor({state:'detached'})
 await tick()
}
async function measure(mode,sideOpen,widthMode,label){
 const area=view(mode);await area.locator('p').filter({hasText:'WIDE_PROBE'}).first().waitFor({state:'attached'});await area.locator('table').first().waitFor({state:'attached'});await tick();const data=await area.evaluate(root=>{
   const s=getComputedStyle(root),r=root.getBoundingClientRect(),par=[...root.querySelectorAll('p')].find(e=>e.textContent.startsWith('WIDE_PROBE'))
   const q=par.getBoundingClientRect(),host=root.parentElement.getBoundingClientRect(),css=n=>parseFloat(s[n])||0
   const table=root.querySelector('table'), code=[...root.querySelectorAll('pre code')].find(e=>e.textContent.includes('LONG_CODE_')&&e.getClientRects().length)
   return {pane:{x:r.x,w:r.width,clientWidth:root.clientWidth,scrollWidth:root.scrollWidth,padLeft:css('paddingLeft'),padRight:css('paddingRight')},container:{x:host.x,w:host.width},
     paragraph:{x:q.x,w:q.width,h:q.height},viewport:innerWidth,docScroll:document.documentElement.scrollWidth,
     table:table?{w:table.clientWidth,scroll:table.scrollWidth}:null,code:code?{w:code.clientWidth,scroll:code.scrollWidth}:null}
 })
 const iframe=await p.locator('iframe.lmd-editor').boundingBox(),vp=p.viewportSize()
 const css=data.paragraph.w,center=Math.abs((data.paragraph.x+css/2)-(data.pane.x+data.pane.clientWidth/2))
 assert.ok(Number.isFinite(css)&&css>40,label+' content lost')
 assert.ok(data.docScroll<=data.viewport+2,label+' iframe viewport overflow '+JSON.stringify(data))
 assert.ok(iframe.x>=-1&&iframe.x+iframe.width<=vp.width+2,label+' host iframe overflow '+JSON.stringify(iframe))
 assert.ok(center<=2,label+' content not centered '+center)
 assert.ok(data.pane.scrollWidth<=data.pane.clientWidth+2,label+' outer text surface overflows')
 assert.ok(data.table&&data.table.scroll>data.table.w,label+' wide table should use its own horizontal scrolling')
 assert.ok(data.code&&data.code.scroll>data.code.w,label+' long code should use its own horizontal scrolling')
 if(widthMode==='normal'){
   if(baseline&&mode==='sv'||baseline&&mode==='reader'){
     assert.ok(css<=850&&css>=Math.min(350,data.pane.w-90))
   }else{
     const expected=Math.min(maxWidth,data.pane.clientWidth-data.pane.padLeft-data.pane.padRight)
     assert.ok(css<=maxWidth+2&&Math.abs(css-expected)<=2,label+' text cap or gutter '+JSON.stringify(data))
     if(data.container.w>maxWidth+120)assert.ok(Math.abs(css-maxWidth)<=2,label+' desktop cap should be '+maxWidth+': '+css)
   }
 }
 const rec={viewport:vp,mode,sideOpen,widthMode,label,iframe,data,center};r.cases.push(rec);return rec
}
async function screenshot(name){if(out)await p.screenshot({path:path.join(out,name+'.png'),animations:'disabled'})}
try{
 if(out)await fs.mkdir(out,{recursive:true});await fs.mkdir(notes)
 await fs.writeFile(path.join(notes,'geometry.md'),doc);const stamp=(await fs.stat(path.join(notes,'geometry.md'),{bigint:true})).mtimeNs
 const cfg=loadConfig(path.join(repo,'localmd.example.yaml'));cfg.server.port=port=await probe(0);cfg.roots=[{id:'notes',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lan.enabled=cfg.plantuml.enabled=cfg.logging.enabled=false;cfg.save.mode='manual'
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port});browser=await chromium.launch({headless:true,channel:'chrome'});r.browser=browser.version()
 for(const [w,h,theme] of [[1440,900,'light'],[1440,900,'dark'],[1920,1080,'light'],[1920,1080,'dark'],[1024,768,'light'],[1024,768,'dark']]){
  ctx=await browser.newContext({viewport:{width:w,height:h},colorScheme:theme,locale:'zh-CN'})
  try{
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,route=>{r.external.push(u.href);return route.abort()})
   p=await ctx.newPage();p.setDefaultTimeout(7000);p.on('pageerror',e=>r.errors.push(e.message));p.on('request',req=>{if(req.method()==='PUT'&&/drafts|\/content$/.test(new URL(req.url()).pathname))r.writes.push(req.url())})
   await p.goto(svc.ticket());await modeTo('wysiwyg')
   const set=[]
   for(const mode of ['wysiwyg','ir','sv','reader']){
     await modeTo(mode)
     await side(true);const opened=await measure(mode,true,'normal',w+' '+theme+' '+mode+' open');set.push(opened)
     if(mode==='wysiwyg'||mode==='reader')await screenshot(w+'-'+theme+'-'+mode+'-open')
     await side(false);const closed=await measure(mode,false,'normal',w+' '+theme+' '+mode+' closed');set.push(closed)
     if(mode==='wysiwyg'||mode==='reader')await screenshot(w+'-'+theme+'-'+mode+'-closed')
     if(!baseline&&w>=1440&&mode!=='sv')assert.ok(Math.abs(opened.data.paragraph.w-closed.data.paragraph.w)<=2,'wide desktop toggle rewraps centered text')
   }
   if(!baseline){
    for(const sideOpen of [true,false]){
      const same=set.filter(x=>x.sideOpen===sideOpen&&['wysiwyg','ir','reader'].includes(x.mode)).map(x=>x.data.paragraph.w)
      assert.ok(Math.max(...same)-Math.min(...same)<=2,'normal editing/reading column mismatch '+same)
    }
   }
   await modeTo('wysiwyg');await side(true)
   const sep=p.getByRole('separator',{name:'调整侧栏宽度'}),rect=await sep.boundingBox(),beforeWidth=Number(await sep.getAttribute('aria-valuenow'))
   await p.mouse.move(rect.x+rect.width/2,rect.y+80);await p.mouse.down();try{await p.mouse.move(rect.x+rect.width/2+70,rect.y+80,{steps:7})}finally{await p.mouse.up()}
   await tick();const afterWidth=Number(await sep.getAttribute('aria-valuenow'));assert.ok(afterWidth>beforeWidth)
   await measure('wysiwyg',true,'normal',w+' '+theme+' resized');await screenshot(w+'-'+theme+'-resized')
   await menu('全宽显示');await frame().locator('html[data-width=full]').waitFor();await measure('wysiwyg',true,'full',w+' '+theme+' full WYS')
   await modeTo('sv');await measure('sv',true,'full',w+' '+theme+' full preview')
   await modeTo('reader');await side(true);await measure('reader',true,'full',w+' '+theme+' full reader')
   await menu('全宽显示');await frame().locator('html[data-width=normal]').waitFor();await modeTo('wysiwyg')
   const current=view('wysiwyg'),link=current.getByText('Link probe',{exact:true});await link.click()
   if(!await frame().getByRole('group',{name:'链接属性',exact:true}).isVisible()){await p.keyboard.press('ArrowRight')}
   const panel=frame().getByRole('group',{name:'链接属性',exact:true})
   await panel.waitFor();const pb=await panel.boundingBox(),ib=await p.locator('iframe.lmd-editor').boundingBox()
   assert.ok(pb.x>=ib.x-1&&pb.x+pb.width<=ib.x+ib.width+1&&pb.y>=ib.y-1&&pb.y+pb.height<=ib.y+ib.height+1,'link panel out of viewport')
   await screenshot(w+'-'+theme+'-link-popover');await p.keyboard.press('Escape')
   const cell=current.getByRole('cell',{name:cells[0]+'123456',exact:true}).first()
   await cell.click();const tablePanel=frame().getByRole('group',{name:'表格设置',exact:true});await tablePanel.waitFor();const tb=await tablePanel.boundingBox()
   assert.ok(tb.x>=ib.x-1&&tb.x+tb.width<=ib.x+ib.width+1&&tb.y>=ib.y-1&&tb.y+tb.height<=ib.y+ib.height+1)
   await p.keyboard.press('Escape')
   // Narrower desktop/mobile drawer transition: viewport may cross the breakpoint.
   if(w===1024&&theme==='dark'){
      await p.setViewportSize({width:760,height:780});await tick();await measure('wysiwyg',false,'normal','760 breakpoint')
      await p.setViewportSize({width:390,height:844});await tick();await measure('wysiwyg',false,'normal','390 narrow')
   }
   console.log('PASS',w,h,theme,set.map(v=>[v.mode,v.sideOpen,Math.round(v.data.paragraph.w*100)/100]),'sidebar',beforeWidth,'->',afterWidth)
  }catch(e){if(out)await p.screenshot({path:path.join(out,'failure-'+w+'-'+theme+'.png'),animations:'disabled'}).catch(()=>{});throw e}finally{await ctx.close();ctx=undefined}
 }
 assert.equal(await fs.readFile(path.join(notes,'geometry.md'),'utf8'),doc);assert.equal((await fs.stat(path.join(notes,'geometry.md'),{bigint:true})).mtimeNs,stamp);assert.deepEqual(r.errors,[]);assert.deepEqual(r.external,[]);assert.deepEqual(r.writes,[])
}catch(e){r.failure=String(e.stack);throw e}finally{
 await ctx?.close();if(browser){r.cleanup.contexts=browser.contexts().length;await browser.close();r.cleanup.browserClosed=!browser.isConnected()}await svc?.close();if(port)r.cleanup.portFree=(await probe(port))===port
 assert.equal(path.dirname(tmp),path.resolve(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('lmd-r09-body-width-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});r.cleanup.removed=true
 if(out)await fs.writeFile(path.join(out,'r09.json'),JSON.stringify(r,null,2));console.log(JSON.stringify({geometryCases:r.cases.length,cleanup:r.cleanup,errors:r.errors,writes:r.writes}))
}
