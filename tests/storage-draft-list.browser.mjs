// Test real drafts and the Windows Chrome settings layout using a disposable vault.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
const project=process.cwd(),require=createRequire(path.join(project,'package.json')), {chromium}=require('playwright')
const {loadConfig}=await import(pathToFileURL(path.join(project,'dist/server/config.js')).href),{createServer}=await import(pathToFileURL(path.join(project,'dist/server/server.js')).href)
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'lmd-r22-draft-layout-')),root=path.join(tmp,'notes'),before=process.argv.includes('--baseline'),out=process.env.LOCALMD_R22_EVIDENCE
const cases=[],report={before,cases,external:[],errors:[],cleanup:{},http:{}}
let svc,browser,port
async function reserve(n){return new Promise((r,j)=>{const s=net.createServer().once('error',j);s.listen(n,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?j(e):r(p))})})}
const fixtureNames=['普通短名.md','技术手册/第二篇.md','长目录中的项目说明/一种非常长的无空格标签'+('A'.repeat(100))+'.md','复合字🙂/🔖'+'跨项目说明'.repeat(15)+'.md',...Array.from({length:20},(_,i)=>'项目'+String(i).padStart(2,'0')+'/归档.md')]
const fixtureText='# 历史原始文档\n\n不修改原文件。\n'
const positions=async p=>p.evaluate(panel=>{
 const box=panel.getBoundingClientRect(),row=label=>{const s=[...panel.querySelectorAll('h3')].find(h=>h.textContent===label);return s.getBoundingClientRect().top-box.top+panel.scrollTop}
 const sum=[...panel.querySelectorAll('summary')].find(e=>e.textContent.includes('含草稿的文档')),navigation=panel.querySelector('.settings-route-link')
 return {status:row('运行状态'),usage:row('存储用量'),checks:row('检查与诊断'),recycle:navigation.getBoundingClientRect().top-box.top+panel.scrollTop,
    summary:sum.getBoundingClientRect().top-box.top+panel.scrollTop,h:box.height,w:box.width,overflow:panel.scrollWidth-panel.clientWidth,scroll:panel.scrollTop}
})
try{
 if(out)await fs.mkdir(out,{recursive:true});await fs.mkdir(root)
 const initial=new Map()
 for(const f of fixtureNames){const file=path.join(root,f);await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,fixtureText);initial.set(f,(await fs.stat(file,{bigint:true})).mtimeNs)}
 const cfg=loadConfig(path.join(project,'localmd.example.yaml'));cfg.server.port=port=await reserve(0);cfg.roots=[{id:'notes',path:root,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lan.enabled=cfg.logging.enabled=cfg.plantuml.enabled=false;cfg.save.mode='manual'
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 const headers={host:new URL(svc.origin).host,origin:svc.origin},call=(url,method='GET',payload)=>svc.app.inject({method,url:'/api'+url,headers,payload})
 const ses=await call('/session','POST',{ticket:svc.ticket().split('#')[1]});assert.equal(ses.statusCode,200)
 headers.cookie=String(ses.headers['set-cookie']).split(';')[0];headers['x-csrf-token']=ses.json().csrf
 const cat=(await call('/catalog')).json();assert.equal(cat.docs.length,fixtureNames.length)
 for(const [i,doc] of cat.docs.entries()){
   const snap=(await call('/docs/'+doc.docId)).json()
   const d=await call('/docs/'+doc.docId+'/drafts/seed','PUT',{editSeq:1,baseText:snap.text,baseRev:snap.baseRev,text:'# Draft '+i+'\n\n未提交内容。\n'})
   assert.equal(d.statusCode,200,JSON.stringify(d.json()))
 }
 const usage=(await call('/library/usage')).json();assert.equal(usage.draftDocs.length,fixtureNames.length)
 browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE,headless:true}:{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true});report.browser=browser.version();report.seed=usage.draftDocs.length;report.port=port
 for(const [w,h,theme] of [[1440,900,'light'],[1280,800,'dark'],[1024,768,'light'],[390,844,'dark']]){
  const ctx=await browser.newContext({viewport:{width:w,height:h},colorScheme:theme,locale:'zh-CN'}),p=await ctx.newPage()
  try{
   p.setDefaultTimeout(8000);await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(u.origin);return r.abort()})
   p.on('pageerror',e=>report.errors.push(e.message));p.on('response',r=>{if(new URL(r.url()).pathname.startsWith('/api/')){const k=r.request().method()+' '+r.status();report.http[k]=(report.http[k]??0)+1}})
   await p.goto(svc.ticket());await p.locator('.breadcrumb [aria-current=page]').waitFor()
   const settings=p.getByRole('button',{name:'设置',exact:true});if(!await settings.isVisible())await p.getByRole('button',{name:'展开侧栏',exact:true}).click()
   await settings.click();const dialog=p.getByRole('dialog',{name:'设置',exact:true});await dialog.getByRole('tab',{name:'存储与维护',exact:true}).click()
   const panel=dialog.getByRole('tabpanel',{name:'存储与维护',exact:true}),summary=panel.locator('summary').filter({hasText:'含草稿的文档'})
   await summary.waitFor();assert.ok((await summary.innerText()).includes(String(fixtureNames.length)))
   const closed=await positions(panel),d0=await dialog.boundingBox()
   if(out)await p.screenshot({path:path.join(out,w+'-'+theme+'-closed.png'),animations:'disabled'})
   await summary.click();await panel.locator('.lh-draft').first().waitFor()
   const rows=panel.locator('.lh-draft'),opened=await positions(panel),d1=await dialog.boundingBox()
   assert.equal(await rows.count(),fixtureNames.length)
   const rowGeometry=await rows.evaluateAll(rows=>rows.map(row=>{
     const a=row.querySelector('span').getBoundingClientRect(),b=row.querySelector('small').getBoundingClientRect(),r=row.getBoundingClientRect()
     return {name:row.querySelector('span').textContent,offsetA:a.left-r.left,offsetB:b.left-r.left,rightA:a.right-r.right,rightB:b.right-r.right,scroll:row.scrollWidth-row.clientWidth,height:a.height}
   }))
   if(before){assert.ok(closed.summary<closed.status&&opened.status>closed.status+100)}
   else{
     assert.ok(closed.summary>closed.status)
     for(const prop of ['status','usage','checks','recycle'])assert.ok(Math.abs(opened[prop]-closed[prop])<=1,prop+' moved')
     assert.ok(Math.abs(d1.width-d0.width)<=1&&Math.abs(d1.height-d0.height)<=1,'dialog size jumps')
     assert.ok(opened.overflow<=1,'panel horizontal overflow')
     const x=rowGeometry[0].offsetA
     assert.ok(rowGeometry.every(v=>Math.abs(v.offsetA-v.offsetB)<=1&&Math.abs(v.offsetA-x)<=1&&v.rightA<=1&&v.rightB<=1&&v.scroll<=1),'misaligned or clipped row text '+JSON.stringify(rowGeometry))
     assert.ok(rowGeometry.some(v=>v.name.includes('A'.repeat(100))&&v.height>=25),'long unbroken path did not wrap')
   }
   if(out)await p.screenshot({path:path.join(out,w+'-'+theme+'-expanded.png'),animations:'disabled'})
   const last=rows.last();await last.scrollIntoViewIfNeeded();await last.focus()
   const hit=await last.evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest('[role=tabpanel]').getBoundingClientRect();return r.top>=p.top-1&&r.bottom<=p.bottom+1&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))})
   assert.equal(hit,true)
   if(out)await p.screenshot({path:path.join(out,w+'-'+theme+'-last.png'),animations:'disabled'})
   if(w===1280){const want=await last.locator('span').innerText();await p.keyboard.press('Enter')
     await p.getByRole('dialog',{name:'恢复草稿',exact:true}).waitFor();assert.equal(await p.locator('.breadcrumb').getAttribute('title'),want)
   }else{
     await summary.focus();await p.keyboard.press('Enter');await rows.first().waitFor({state:'hidden'});assert.ok(await summary.evaluate(e=>document.activeElement===e))
   }
   cases.push({viewport:[w,h],theme,closed,opened,rowGeometry,hit})
   console.log('PASS',w,h,theme,JSON.stringify({before:closed.status,after:opened.status,overflow:opened.overflow,rows:rowGeometry.length}))
  }catch(e){if(out)await p.screenshot({path:path.join(out,'failure-'+w+'.png'),animations:'disabled'}).catch(()=>{});throw e}finally{await ctx.close()}
 }
 for(const f of fixtureNames){assert.equal(await fs.readFile(path.join(root,f),'utf8'),fixtureText);assert.equal((await fs.stat(path.join(root,f),{bigint:true})).mtimeNs,initial.get(f))}
 assert.equal((await call('/library/usage')).json().draftDocs.length,fixtureNames.length);assert.deepEqual(report.external,[]);assert.deepEqual(report.errors,[])
}catch(e){report.failure=String(e.stack);throw e}finally{
 if(browser){report.cleanup.contexts=browser.contexts().length;await browser.close();report.cleanup.browserClosed=!browser.isConnected()}await svc?.close();if(port)report.cleanup.portFree=(await reserve(port))===port
 assert.equal(path.dirname(tmp),path.resolve(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('lmd-r22-draft-layout-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:4});report.cleanup.removed=true
 if(out)await fs.writeFile(path.join(out,'r22.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({cases:cases.length,seed:report.seed,cleanup:report.cleanup,errors:report.errors}))
}
