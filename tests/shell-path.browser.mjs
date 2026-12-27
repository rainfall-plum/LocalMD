import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,rm,writeFile,utimes} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
// Deep paths should never push the identity of the open document out of view.
const cwd=process.cwd(),evidence=process.env.LOCALMD_AUDIT,stage=process.env.LOCALMD_STAGED_ROOT
const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-readable-path-'))
const parents=['这是一组较长的项目目录名','International_Research_Summaries','Design_Review_With_Appendices','很长的评审资料分组','Captured_Implementation_Details','Mixed-123-中文-Requirements']
const notes=path.join(tmp,'notes'),nested=path.join(notes,...parents)
const shallowTitle='LONGTITLE-中英-'+ 'LongFileName'.repeat(6)+'.md'
let service,browser
try{
 await mkdir(nested,{recursive:true});await writeFile(path.join(nested,'评审汇总-读者应看见当前文件名.md'),'# Review\n\nFixture.')
 const other=path.join(notes,'测试目录-组件');await mkdir(other);await writeFile(path.join(other,shallowTitle),'# Shallow\n\nAnother fixture.')
 await utimes(path.join(nested,'评审汇总-读者应看见当前文件名.md'),new Date(),new Date(Date.now()+2000))
 const cfg=loadConfig('localmd.example.yaml')
 cfg.server.port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port))})})
 cfg.roots=[{id:'notes',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 if(stage)process.chdir(path.resolve(stage))
 service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
 browser=await chromium.launch({channel:'chrome',headless:true})
 const rows=[],failures=[],errors=[],blocked=[]
 const check=(condition,msg)=>{if(!condition)failures.push(msg)}
 if(evidence)await mkdir(evidence,{recursive:true})
 for(const theme of ['light','dark']){
  const ctx=await browser.newContext({colorScheme:theme});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{blocked.push(r.request().url());return r.abort()})
  const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message))
  await p.goto(service.ticket());await p.frameLocator('iframe').getByRole('heading',{name:'Review'}).waitFor()
  for(const [w,h] of [[1440,900],[1024,768],[768,1024],[600,800],[390,844],[320,640]]){
   await p.setViewportSize({width:w,height:h});await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   const data=await p.locator('.breadcrumb').evaluate(nav=>{
    const rect=e=>{const b=e.getBoundingClientRect();return {x:b.x,y:b.y,right:b.right,width:b.width,height:b.height}}
    const here=nav.querySelector('[aria-current=page]'), c=rect(here), n=rect(nav), bar=rect(document.querySelector('.document-bar')), name=getComputedStyle(here), p=nav.querySelector('button')
    return {theme:document.documentElement.dataset.theme,nav:n,current:c,bar,visibleWidth:Math.max(0,Math.min(c.right,n.right)-Math.max(c.x,n.x)),font:name.fontSize,parents:nav.querySelectorAll('.crumb-parents button').length,firstTarget:p?.getBoundingClientRect().width,viewport:innerWidth,docWidth:document.documentElement.scrollWidth}
   })
   rows.push({w,h,...data});check(data.theme===theme&&data.docWidth<=w,'theme/page width '+w+' '+theme)
   check(data.visibleWidth>=Math.min(95,data.nav.width*.50),'document name not visible at '+w+' '+theme+': '+JSON.stringify(data))
   check(data.parents===parents.length+1,'some folder actions missing')
   if(w>=600)check(data.bar.height<=50,'extra header row on tablet '+w+': '+data.bar.height)
   if(evidence&&[390,768,1440].includes(w))await p.screenshot({path:path.join(evidence,'shell-path-'+theme+'-'+w+'.png'),animations:'disabled'})
  }
  // All original ancestor actions remain keyboard-reachable even if the breadcrumb itself must scroll.
  const btn=p.locator('.breadcrumb .crumb-parents button').last();await btn.focus();await btn.press('Enter')
  // Folder breadcrumbs now navigate to the real directory page. Verify the
  // exact opened scope and its sole fixture document before global search.
  const folder=p.getByRole('region',{name:'目录页',exact:true})
  await folder.getByRole('heading',{name:parents.at(-1),exact:true}).waitFor()
  check((await p.locator('.breadcrumb').getAttribute('title'))===['notes',...parents].join('/'),'deepest folder selection')
  await folder.getByRole('button',{name:'评审汇总-读者应看见当前文件名.md',exact:true}).waitFor()
  check(await folder.locator('.folder-entry[data-kind=doc]').count()===1,'deepest folder contains its fixture only')
  await p.keyboard.press('Control+k')
  const search=p.getByRole('combobox',{name:'搜索文件'})
  await search.waitFor()
  await search.fill('LONGTITLE-');await p.getByRole('option').filter({hasText:shallowTitle}).waitFor();await search.press('Enter')
  await p.locator('.breadcrumb [aria-current=page]').filter({hasText:shallowTitle}).waitFor()
  for(const w of [600,390,320]){
   await p.setViewportSize({width:w,height:800});await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   const hits=await p.locator('.breadcrumb .crumb-parents button').evaluateAll(buttons=>buttons.map(b=>{const r=b.getBoundingClientRect();const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!hit&&b.contains(hit)}))
   check(hits.length===2&&hits.every(Boolean),'Short parent path must stay directly clickable beside long filenames: '+theme+' '+w+' '+hits)
  }
  await ctx.close()
 }
 if(evidence)await writeFile(path.join(evidence,'shell-path.json'),JSON.stringify({rows,failures,errors,blocked},null,2))
 console.log(JSON.stringify(rows.map(r=>[r.theme,r.w,r.visibleWidth,r.bar.height])))
 assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);assert.deepEqual(failures,[])
}finally{process.chdir(cwd);await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
