// Whole-window edge cases, isolated temp Markdown and real Chrome through a startup ticket.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,rm,writeFile,utimes} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const project=process.cwd(),fixture=await mkdtemp(path.join(tmpdir(),'LocalMD-shell-')),folder=path.join(fixture,'notes')
const evidence=process.env.LOCALMD_AUDIT
await mkdir(folder)
for(const name of ['alpha','beta'])await writeFile(path.join(folder,name+'.md'),'# '+name+'\n\nTest\n')
await utimes(path.join(folder,'alpha.md'),new Date(),new Date(Date.now()+1000))
const cfg=loadConfig('localmd.example.yaml')
cfg.server.port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port))})})
cfg.roots=[{id:'notes',path:folder,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(fixture,'state'),imageDir:path.join(fixture,'images')})
let browser,service
try{
 if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
 service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
 browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 const ctx=await browser.newContext({viewport:{width:390,height:844}}),page=await ctx.newPage()
 const errors=[],mismatches=[],evidenceRows=[]
 page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(String(e)))
 const check=(message,ok,detail)=>{evidenceRows.push({message,ok,detail});if(!ok)mismatches.push(message+': '+JSON.stringify(detail))}
 const shot=async name=>{if(evidence){await mkdir(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'})}}
 await page.goto(service.ticket())
 await page.locator('iframe').contentFrame().getByRole('heading',{name:'alpha',exact:true}).waitFor()
 const openDrawer=page.getByRole('button',{name:'展开侧栏',exact:true}),search=page.getByRole('combobox',{name:'搜索文件'})
 const ready=page.getByRole('button',{name:'保存原文件：已同步',exact:true})
 await ready.waitFor()
 const gate=Promise.withResolvers()
 const delay=async route=>{if(route.request().method()==='POST'&&route.request().postDataJSON()?.action==='acquire'){await gate.promise}return route.continue()}
 await page.route('**/lease',delay)
 try{
   await openDrawer.click();await search.fill('beta')
   const pending=page.waitForRequest(r=>r.url().endsWith('/lease')&&r.method()==='POST'&&r.postDataJSON()?.action==='acquire')
   await search.press('Enter');await pending
   await page.locator('.breadcrumb [aria-current=page]').filter({hasText:'beta.md'}).waitFor({state:'attached'})
   await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   const before=await page.evaluate(()=>({drawer:!!document.querySelector('aside.sidebar'),active:document.activeElement?.getAttribute('aria-label'),inert:!!document.querySelector('main[inert]')}))
   check('Selecting a loaded file dismisses the drawer and returns focus before its optional editing lease completes',!before.drawer&&!before.inert&&before.active==='展开侧栏',before)
   await shot('shell-slow-open')
   // A user can start a new search while this document is still acquiring edit access.
   if(!before.drawer){await openDrawer.click();await search.fill('alpha')}
   gate.resolve()
   await ready.waitFor()
   if(!before.drawer){
     const now={visible:await search.isVisible(),value:await search.isVisible()?await search.inputValue():null}
     check('A late editing lease must not dismiss a newly opened search',now.visible&&now.value==='alpha',now)
   }
 }finally{gate.resolve();await page.unroute('**/lease',delay)}
 // Many long root paths: all explanatory text and actions must be reachable, even on a short phone.
 await page.route('**/api/catalog',r=>r.fulfill({status:200,json:{docs:[],roots:Array.from({length:45},(_,i)=>({id:'root'+i,path:'D:/项目/'+('LongDirectoryName'+i).repeat(4)+'/notes-'+i,online:true,access:'edit'}))}}))
 await page.reload({waitUntil:'domcontentloaded'})
 const empty=page.locator('main .empty')
 await empty.getByRole('heading',{name:'等待 Markdown 文档'}).waitFor()
 for(const [w,h] of [[1440,900],[1280,800],[1024,768],[768,1024],[390,844],[320,310]]){
   await page.setViewportSize({width:w,height:h})
   const d=await empty.evaluate(e=>{e.scrollTop=0;const r=e.getBoundingClientRect(),heading=e.querySelector('h1').getBoundingClientRect(),first=e.querySelector('code').getBoundingClientRect();e.scrollTop=e.scrollHeight;const button=e.querySelector('button').getBoundingClientRect();return {top:r.top,headingTop:heading.top,firstTop:first.top,buttonBottom:button.bottom,bottom:r.bottom,pageWidth:document.documentElement.scrollWidth,viewport:innerWidth}})
   check('All paths, heading and retry can scroll into view at '+w+'×'+h,d.headingTop>=d.top-1&&d.firstTop>=d.top-1&&d.buttonBottom<=d.bottom+1&&d.pageWidth<=d.viewport+1,d)
   if(w===390){await empty.evaluate(e=>e.scrollTop=0);await shot('shell-empty-many-roots')}
 }
 assert.deepEqual(errors,[])
 if(evidence){await mkdir(evidence,{recursive:true});await writeFile(path.join(evidence,'shell-edge-measurements.json'),JSON.stringify(evidenceRows,null,2))}
 console.log(JSON.stringify(evidenceRows));assert.deepEqual(mismatches,[])
 console.log('Chrome shell edge checks passed; slow document selection/second search and scroll reachability at six viewport sizes.')
}finally{process.chdir(project);await browser?.close();await service?.close();await rm(fixture,{recursive:true,force:true,maxRetries:3})}
