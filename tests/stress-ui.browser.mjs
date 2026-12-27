// Windows acceptance: npm run build && node tests/stress-ui.browser.mjs [--evidence DIRECTORY]
// Starts the real compiled LocalMD CLI twice, on a random loopback port, with isolated
// directories and state. Only its Explorer handoff is captured in child IPC and sent
// to installed headless Chrome; authentication, event stream and filesystem are real.
// LOCALMD_STAGED_ROOT may point to a staged build. No production profile or notes used.
import assert from 'node:assert/strict'
import {fork,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {createHash} from 'node:crypto'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {mkdtemp,mkdir,readFile,writeFile,utimes,cp,copyFile,symlink,unlink,lstat,rm} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {stringify} from 'yaml'
import {chromium} from 'playwright'
import sharp from 'sharp'

assert.equal(process.platform,'win32','Run on Windows with installed Chrome')
const project=process.cwd(),stage=path.resolve(process.env.LOCALMD_STAGED_ROOT||project)
const where=process.argv.indexOf('--evidence'),evidence=where<0?undefined:path.resolve(process.argv[where+1])
const base=await mkdtemp(path.join(tmpdir(),'LocalMD-ui-stress-')),runtime=path.join(base,'app')
const deps=path.join(runtime,'node_modules'),config=path.join(base,'fixture.yaml'),hook=path.join(base,'observe-open.cjs')
const roots=['知识库','参考','资料'].map(n=>path.join(base,n)),appData=path.join(base,'appdata')
const branches=roots.map(p=>path.join(p,'级1','工作室2','级3','归档4','级5','主题6','级7','总览8'))
const home=path.join(branches[0],'资源说明.md'),main=path.join(runtime,'dist','server','main.js')
const listener=createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening')
const port=listener.address().port,origin='http://127.0.0.1:'+port
await new Promise(r=>listener.close(r))
const env={...process.env,LOCALAPPDATA:appData,LOCALMD_CONFIG:config,LOCALMD_NO_BROWSER:'0',LOCALMD_TEST_ORIGIN:origin}
const failures=[],external=[],resources=[],log=[]
const metrics={documents:0,logicalBytes:0,depth:8,roots:3,singleInstance:false,restarts:0,points:[]}
const hash=buf=>createHash('sha256').update(buf).digest('hex')
async function until(fn,desc,ms=20000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await delay(100)}throw Error('Timed out: '+desc+'; '+log.slice(-4).join(' '))}
let child,done,opens=[],browser
function start(){
  opens=[]
  child=fork(main,[],{cwd:runtime,env,windowsHide:true,execArgv:['--require',hook],stdio:['ignore','pipe','pipe','ipc']})
  for(const s of [child.stdout,child.stderr])s.on('data',b=>{log.push(b.toString());if(log.length>25)log.shift()})
  child.on('message',m=>{if(typeof m?.url==='string'&&m.url.startsWith(origin+'/#'))opens.push(m.url)})
  done=once(child,'exit')
}
async function ticket(){await until(()=>{if(child.exitCode!==null)throw Error('Exited: '+log.join(''));return opens.length},'launcher ticket');return opens.shift()}
async function command(...args){return promisify(execFile)(process.execPath,[main,...args],{cwd:runtime,env,windowsHide:true,timeout:15000})}
async function stop(){
  if(!child||child.exitCode!==null)return
  await command('--stop')
  await until(()=>child.exitCode!==null,'graceful exit')
  assert.equal((await done)[0],0)
  await until(async()=>{try{await fetch(origin+'/api/health',{signal:AbortSignal.timeout(300)});return false}catch{return true}},'port release')
}
try{
  await mkdir(runtime);await mkdir(appData)
  await cp(path.join(stage,'dist','server'),path.join(runtime,'dist','server'),{recursive:true})
  await cp(path.join(stage,'dist','web'),path.join(runtime,'dist','web'),{recursive:true})
  for(const name of ['package.json','localmd.example.yaml'])await copyFile(path.join(project,name),path.join(runtime,name))
  await symlink(path.join(project,'node_modules'),deps,'junction')
  await writeFile(hook,`
    const cp=require('node:child_process'),path=require('node:path'),origin=process.env.LOCALMD_TEST_ORIGIN
    const spawn=cp.spawn
    cp.spawn=function(file,args,opts){
      if(path.resolve(file).toLowerCase()===path.join(process.env.SystemRoot,'explorer.exe').toLowerCase() &&
        args.length===1 && args[0].startsWith(origin+'/#') && typeof process.send==='function'){
        process.send({url:args[0]});return {on(){return this},unref(){}}
      }
      return spawn.apply(this,arguments)
    }
    require('node:module').syncBuiltinESMExports()
  `)
  await writeFile(config,stringify({roots:roots.map((p,i)=>({id:'root'+i,path:p,access:i===1?'read':'edit'})),server:{port},
    scan:{settleMs:130,reconcileSeconds:3},storage:{stateDir:path.join(base,'state'),imageDir:path.join(base,'images'),maxImageMiB:1},
    plantuml:{enabled:true,jar:path.join(base,'no-renderer.jar')}}))
  const refs=['palette.png','near-limit.png','broken.png','missing.png','over-limit.png']
  const bytes=async(w,h)=>sharp({create:{width:w,height:h,channels:3,background:'#357765'}}).png({compressionLevel:0}).toBuffer()
  const near=await bytes(640,480),big=await bytes(720,515)
  assert.ok(near.length>900000&&near.length<1048576&&big.length>1048576)
  for(const dir of branches)await mkdir(dir,{recursive:true})
  const lines=Array.from({length:90},(_,i)=>'段落 '+i+'：'+('这是一段用于测试资源视图和离线恢复的文字。清晰区分各个章节，不借用用户笔记。'.repeat(5))).join('\n\n')
  for(const [i,p] of branches.entries())for(let j=0;j<40;j++){
    const body='# 样本 '+i+'-'+j+'\n\n'+lines+'\n\n末端 '+i+'-'+j+'\n'
    await writeFile(path.join(p,'笔记-'+String(j).padStart(2,'0')+'.md'),body);metrics.documents++;metrics.logicalBytes+=Buffer.byteLength(body)
  }
  await writeFile(path.join(branches[0],refs[0]),await bytes(64,32));await writeFile(path.join(branches[0],refs[1]),near)
  await writeFile(path.join(branches[0],refs[2]),'not an image');await writeFile(path.join(branches[0],refs[4]),big)
  const source=['# 资源回归','',...refs.flatMap((name,i)=>['![素材'+i+']('+name+')','']),
    '公式检验 $\\frac{1}{2}$。','','无效公式 $\\unknowncommand{x}$。','','```plantuml','@startuml','Alice -> Bob: hello','@enduml','```','',
    '## 大型资料正文','',lines,'','末尾标记 ACCESS-RECOVERY-OK',''].join('\n')
  await writeFile(home,source);await utimes(home,new Date(),new Date(Date.now()+2000))
  metrics.documents++;metrics.logicalBytes+=Buffer.byteLength(source);metrics.sourceBytes=Buffer.byteLength(source);metrics.imagesBytes=[near.length,big.length]
  start();const first=await ticket(),pid=child.pid
  await command();const again=await ticket()
  assert.notEqual(again,first);assert.equal(child.pid,pid);assert.equal(child.exitCode,null);metrics.singleInstance=true
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const ctx=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light'})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==origin,r=>{external.push(r.request().url());return r.abort()})
  const page=await ctx.newPage();page.setDefaultTimeout(12000);page.on('pageerror',e=>failures.push(e.message))
  page.on('response',r=>{const u=new URL(r.url());if(u.searchParams.has('path'))resources.push([u.searchParams.get('path'),r.status()])})
  const frame=page.frameLocator('iframe.lmd-editor'),more=page.getByRole('button',{name:'更多',exact:true}),dialog=page.getByRole('dialog')
  const enter=url=>page.goto(url,{waitUntil:'domcontentloaded'})
  const waitHome=()=>frame.locator('h1:visible').filter({hasText:'资源回归'}).first().waitFor()
  const menu=async name=>{await more.click();await page.getByRole('menuitem',{name,exact:true}).click();await dialog.waitFor()}
  const bounded=async who=>{const b=await who.boundingBox(),v=page.viewportSize();assert.ok(b&&b.x>=-1&&b.y>=-1&&b.x+b.width<=v.width+1&&b.y+b.height<=v.height+1,JSON.stringify(b))}
  const snap=async name=>{if(evidence){await mkdir(evidence,{recursive:true});await page.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'})}}
  await enter(again);await waitHome()
  await frame.locator('math mfrac').first().waitFor()
  await frame.locator('[title="该公式不能离线排版，已保留源码"]').first().waitFor()
  await frame.locator('.diagram-error').filter({hasText:'图表未渲染'}).first().waitFor()
  await frame.locator('img[data-lmd-src="near-limit.png"][src^="blob:"]').first().waitFor()
  // Source-mode fallback, valid assets and the text body must survive neighbouring invalid resources.
  assert.equal(await frame.locator('#guard').isVisible(),false)
  for(const [width,height,colorScheme] of [[1440,900,'light'],[390,844,'dark']]){
    await page.setViewportSize({width,height});await page.emulateMedia({colorScheme})
    await page.waitForFunction(c=>document.documentElement.dataset.theme===c,colorScheme)
    await menu('设置');await bounded(dialog)
    await dialog.getByRole('tab',{name:'文档目录',exact:true}).click()
    await dialog.getByRole('tabpanel',{name:'文档目录',exact:true}).waitFor()
    for(const p of roots)assert.ok((await dialog.innerText()).includes(p))
    await snap('settings-'+width);await page.keyboard.press('Escape')
    await page.getByRole('button',{name:'版本历史',exact:true}).click();await bounded(dialog)
    await dialog.getByText('暂无历史版本。每次保存修改前会备份原文件。').waitFor();await page.keyboard.press('Escape')
    await menu('文档图片');await until(async()=>await dialog.locator('.gallery article').count()===refs.length,'gallery fully settled')
    for(const [name,valid] of refs.map((name,i)=>[name,i<2])){
      const item=dialog.locator('article').filter({has:page.locator('.gallery-path',{hasText:name})})
      assert.equal(await item.count(),1);assert.equal(await item.locator('button.image-thumb').count(),valid?1:0)
      if(!valid)assert.ok((await item.locator('.bad').innerText()).trim().length>0)
    }
    await bounded(dialog);await snap('gallery-'+width)
    await dialog.getByRole('button',{name:'预览 near-limit.png'}).click()
    await dialog.locator('img').evaluate(im=>im.decode());assert.equal(await dialog.locator('img').evaluate(im=>im.naturalWidth),640)
    await dialog.getByRole('button',{name:'查看原始尺寸'}).click();await bounded(dialog);await snap('image-'+width)
    await page.keyboard.press('Escape');await dialog.locator('.gallery').waitFor();await page.keyboard.press('Escape')
    metrics.points.push(width+' '+colorScheme+' settings roots/history empty/gallery failure+success/decoded image zoom, close')
  }
  for(const [name,code] of [[refs[0],200],[refs[1],200],[refs[2],422],[refs[3],404],[refs[4],413]])
    assert.ok(resources.some(([n,status])=>n===name&&status===code),'missing HTTP evidence: '+name+':'+code+' observed '+JSON.stringify(resources))
  // Some EventSource failures close the connection permanently instead of invoking
  // Chromium's native retry. A short 503 must not disable subsequent file events.
  let eventCalls=0
  await page.route('**/api/events',r=>{eventCalls++;return eventCalls<=2?r.fulfill({status:503,contentType:'text/plain',body:'temporarily unavailable'}):r.continue()})
  await page.reload({waitUntil:'domcontentloaded'});await waitHome()
  await page.locator('.watch-warning').waitFor()
  await until(()=>eventCalls>=3,'EventSource resumed after two transient 503s',12000)
  await page.locator('.watch-warning').waitFor({state:'hidden'})
  const watched=path.join(branches[2],'监听恢复文档.md')
  await writeFile(watched,'# 监听恢复文档\n\n'+lines+'\n')
  await page.getByText('刚发现 监听恢复文档.md',{exact:true}).waitFor()
  assert.equal(eventCalls,3,'exactly one recovery stream after two failed handshakes');metrics.newFilesObserved=1
  await page.unroute('**/api/events')
  metrics.points.push('503 during event stream handshake → real reconnect → newly added file toast')
  // Real dropped EventSource: graceful server close, observed alert and new
  // process. The same session cookie restores its bounded private grant; the
  // old page must explicitly reconnect without consuming the new ticket.
  await stop();const warning=page.getByRole('status').filter({hasText:'文件变更监听暂时中断'});await warning.waitFor()
  await waitHome();await snap('offline-retained')
  await writeFile(path.join(branches[0],'missing.png'),await bytes(20,20))
  start();await ticket();metrics.restarts++
  await page.getByRole('status').filter({hasText:'服务已重新启动或浏览器会话已更新'}).waitFor({timeout:25000});await waitHome()
  await page.getByRole('button',{name:'重新连接',exact:true}).click()
  await page.locator('.watch-warning').waitFor({state:'hidden'})
  // Respect the current document link; verify the newly observed document by
  // actual search rather than require a different default after reconnect.
  await page.keyboard.press('Control+k');const watchedSearch=page.getByRole('combobox',{name:'搜索文件'});await watchedSearch.fill('监听恢复文档');await watchedSearch.press('Enter')
  const newest=frame.locator('h1:visible').filter({hasText:'监听恢复文档'}).first();await newest.waitFor()
  await page.reload({waitUntil:'domcontentloaded'});await newest.waitFor()
  await page.keyboard.press('Control+k');const search=page.getByRole('combobox',{name:'搜索文件'});await search.fill('资源说明');await search.press('Enter');await waitHome()
  await frame.locator('img[data-lmd-src="missing.png"][src^="blob:"]').first().waitFor()
  await menu('文档图片');await dialog.getByRole('button',{name:'预览 missing.png'}).click()
  assert.equal(await dialog.locator('img').evaluate(async im=>{await im.decode();return im.naturalWidth}),20)
  await page.keyboard.press('Escape');await page.keyboard.press('Escape')
  assert.equal(hash(await readFile(home)),hash(source));assert.deepEqual(failures,[]);assert.deepEqual(external,[])
  metrics.points.push('actual stop/offline banner, real restart/private grant, protected reconnect without new launcher ticket, reload and missing image recovered')
  if(evidence)await writeFile(path.join(evidence,'summary.json'),JSON.stringify(metrics,null,2))
  console.log(JSON.stringify(metrics))
}finally{
  await browser?.close()
  try{await stop()}finally{
    if(!child||child.exitCode!==null){
      if(await lstat(deps).then(s=>s.isSymbolicLink(),()=>false))await unlink(deps)
      assert.equal(path.dirname(base),path.resolve(tmpdir()));assert.ok(path.basename(base).startsWith('LocalMD-ui-stress-'))
      await rm(base,{recursive:true,force:true,maxRetries:5})
    }
  }
}
