import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,rm,writeFile,utimes} from 'node:fs/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'

// The actual application + disposable native files. No platform-specific
// production config loader is needed for these shared frontend behaviours.
const tmp=await mkdtemp(path.join(tmpdir(),'lmd-nav-scope-')),notes=path.join(tmp,'notes'),old=path.join(tmp,'old')
const label='项目',archive='旧项目',chapter='章节📝',home='总览.md',homePath=label+'/'+chapter+'/'+home
const evidence=process.env.LOCALMD_NAV_SCOPE_EVIDENCE
let service,browser
const runs=[],issues=[]
async function seed(folder,rel,heading,mtime=0){
 const name=path.join(folder,rel);await mkdir(path.dirname(name),{recursive:true});await writeFile(name,'# '+heading+'\n\n测试读本。\n')
 if(mtime)await utimes(name,new Date(mtime),new Date(mtime))
}
try{
 const now=Date.now()
 await seed(notes,chapter+'/'+home,'当前项目',now+30000)
 await seed(notes,chapter+'/同名.md','当前版本')
 await seed(old,chapter+'/同名.md','归档版本',now+20000)
 await seed(old,'历史.md','旧项目')
 for(const family of ['甲组','乙组']) for(let i=0;i<68;i++)await seed(notes,family+'/'+String(i).padStart(2,'0')+'.md',family+i)
 const cfg=parse(await readFile('localmd.example.yaml','utf8'))
 cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
 cfg.roots=[{id:label,path:notes,access:'edit'},{id:archive,path:old,access:'read'}]
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'isolated-shares.yaml');cfg.plantuml.enabled=false
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 if(evidence)await mkdir(evidence,{recursive:true})
 for(const [width,height] of [[1440,900],[390,844]]){
  const ctx=await browser.newContext({viewport:{width,height},colorScheme:width===390?'dark':'light',locale:'zh-CN'})
  const p=await ctx.newPage();p.setDefaultTimeout(5500)
  const errors=[];p.on('pageerror',e=>errors.push(e.message))
  const state={width,height,results:[]};runs.push(state)
  const check=async(name,fn)=>{try{const details=await fn();state.results.push({name,pass:true,details})}catch(e){const err=String(e).split('\n').slice(0,5).join(' ');state.results.push({name,pass:false,err});issues.push(name+' @'+width+': '+err)}}
  const snap=async name=>{if(evidence)await p.screenshot({path:path.join(evidence,width+'-'+name+'.png'),animations:'disabled'})}
  const search=p.getByRole('combobox',{name:'搜索文件'}),crumb=p.locator('.breadcrumb'),list=p.getByRole('listbox',{name:'搜索结果'})
  const open=async text=>{await p.keyboard.press('Control+k');await search.fill(text);await p.locator('.search-results').waitFor()}
  const dismiss=async()=>{if(await search.isVisible()&&await search.getAttribute('aria-expanded')==='true')await search.press('Escape');if(await p.locator('.shade:visible').count())await p.getByRole('button',{name:'收起侧栏'}).click()}
  const stable=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  const selected=()=>p.getByRole('option',{selected:true});const total=()=>p.locator('.search-heading [aria-live]').innerText()
  await p.goto(service.ticket());await p.frameLocator('iframe').getByRole('heading',{name:'当前项目'}).waitFor()
  await check('打开最新文档及标签标题',async()=>{assert.equal(await crumb.getAttribute('title'),homePath);assert.equal(await p.title(),'总览')})
  await check('面包屑仅列出真实所属的根与子目录',async()=>{
   const btn=crumb.getByRole('button',{name:chapter,exact:true});await btn.focus();await btn.press('Enter');const page=p.getByRole('region',{name:'目录页'});await page.getByRole('heading',{name:chapter,exact:true}).waitFor();await stable()
   const names=await page.locator('.directory-entry').allTextContents();await snap('folder-scope')
   assert.deepEqual(new Set(names),new Set([home,'同名.md']));assert.equal(await list.count(),0);return names
  });await dismiss()
  await check('上层面包屑也限定根目录；归档结果不能混入',async()=>{
   const btn=crumb.getByRole('button',{name:label,exact:true});await btn.focus();await btn.press('Enter');const page=p.getByRole('region',{name:'目录页'});await page.getByRole('heading',{name:path.basename(notes),exact:true}).waitFor()
   assert.deepEqual(new Set(await page.locator('.directory-entry').allTextContents()),new Set([chapter,'甲组','乙组']))
   assert.equal(await list.count(),0);await page.getByRole('button',{name:chapter,exact:true}).click()
   await page.getByRole('button',{name:home,exact:true}).click();await p.frameLocator('iframe').getByRole('heading',{name:'当前项目'}).waitFor()
  });await dismiss()
  await check('带引号原生路径可直达正确的根与文档',async()=>{
   await open('"'+path.join(old,chapter,'同名.md')+'"');assert.equal(await total(),'1 个');assert.equal(await selected().locator('small').innerText(),archive+'/'+chapter+'/同名.md')
  });await dismiss()
  await check('不限定范围的关键词可跨根搜索；选中归档同名文档不串档',async()=>{
   await open('同名');assert.equal(await total(),'2 个')
   await list.getByRole('option',{name:'同名.md '+archive+'/'+chapter+'/同名.md',exact:true}).click()
   await p.frameLocator('iframe').getByRole('heading',{name:'归档版本'}).waitFor();assert.equal(await crumb.getAttribute('title'),archive+'/'+chapter+'/同名.md');assert.equal(await p.title(),'同名')
   await p.getByRole('navigation',{name:'打开的文档'}).getByRole('button',{name:'总览.md',exact:true}).click()
   await p.frameLocator('iframe').getByRole('heading',{name:'当前项目'}).waitFor()
  });await dismiss()
  await check('文件夹层级可由搜索结果路径区分',async()=>{
   await open('章节📝/同名');assert.equal(await total(),'2 个')
   assert.deepEqual(new Set(await list.locator('small').allTextContents()),new Set([label,archive]))
  });await dismiss()
  await check('滚动到列表底部后换一个等量查询应回到首项',async()=>{
   await open('甲组/');assert.equal(await total(),'68 个')
   const scroll=await list.boundingBox();await p.mouse.move(scroll.x+scroll.width/2,scroll.y+scroll.height/2);await p.mouse.wheel(0,9800)
   await p.waitForFunction(()=>document.querySelector('#quick-results').scrollTop>1600)
   await search.fill('乙组/');assert.equal(await total(),'68 个');await stable();await snap('replacement-query')
   const metrics=await list.evaluate(el=>{const active=document.getElementById(document.querySelector('[role=combobox]').getAttribute('aria-activedescendant'));return {scroll:el.scrollTop,active:!!active,visible:!!active&&active.getBoundingClientRect().top>=el.getBoundingClientRect().top-1&&active.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom+1}})
   assert.ok(metrics.visible,JSON.stringify(metrics))
   const target=await selected().locator('small').innerText();await search.press('Enter')
   await p.waitForFunction(path=>document.querySelector('.breadcrumb')?.getAttribute('title')===path,target)
   assert.ok(target.startsWith(label+'/乙组/'))
   await p.getByRole('navigation',{name:'打开的文档'}).getByRole('button',{name:'总览.md',exact:true}).click()
   await p.frameLocator('iframe').getByRole('heading',{name:'当前项目'}).waitFor();return metrics
  });await dismiss()
  await check('空查询反馈、Escape 及重复打开',async()=>{await open('不存在的文档');await p.getByText('没有匹配的文件',{exact:true}).waitFor();await search.press('Escape');assert.equal(await search.getAttribute('aria-expanded'),'false');assert.equal(await crumb.getAttribute('title'),homePath)})
  await dismiss();await check('窄屏抽屉或桌面侧栏不引起页面横向滚动',async()=>{const box=await p.evaluate(()=>[innerWidth,document.documentElement.scrollWidth]);assert.equal(box[0],box[1]);return box});assert.deepEqual(errors,[])
  await ctx.close()
 }
 console.log(JSON.stringify(runs,null,2));if(evidence)await writeFile(path.join(evidence,'results.json'),JSON.stringify(runs,null,2));assert.deepEqual(issues,[])
}finally{await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
