// Built LocalMD + real Chrome, no personal documents, settings or LAN listener.
// Optional positional argument: directory for individual, unmodified screenshots.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir,mkdtemp,readFile,rm,writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'

const out=process.argv[2], temp=await mkdtemp(path.join(tmpdir(),'LocalMD-library-home-')), notes=path.join(temp,'notes')
const file='设计评审与项目交接说明以及后续测试范围和交付清单.md', body='# 设计评审与交接说明\n\n## 排版记录\n\n合成测试文档。\n', retired='准备从隔离测试的回收站还原的非常长名称示例文档.md', restoredBytes='# 待还原\n\n仅用于隔离测试。\n'
const sizes=[[1920,1080],[1440,900],[1366,768],[1024,768],[390,844]]
// Intercept only this synthetic page's log launch: exercise the UI lifetime, never open Explorer.
async function slowLogReplies(page,dialog,b,select) {
  const usageRoute='**/api/library/usage', logRoute='**/api/library/logs'
  const exposeLogs=async route=>{
    const real=await route.fetch()
    try { await route.fulfill({response:real,json:{...(await real.json()),canOpenLogs:true}}) }
    finally { await real.dispose() }
  }
  let next,calls=0
  const holdLog=route=>{
    calls++
    if(next){const take=next;next=undefined;take(route);return}
    return route.fulfill({status:409,json:{message:'unexpected duplicate test launch'}})
  }
  await page.route(usageRoute,exposeLogs);await page.route(logRoute,holdLog)
  try {
    for(const place of ['stay','trash','return']){
      const open=b('打开日志'),marker='LOGS_TEST_503_'+place
      await select('存储与维护');await open.waitFor()
      const before=calls,held=new Promise(resolve=>{next=resolve})
      const request=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/library/logs')
      await open.click();await request;const route=await held
      assert.equal(await open.isDisabled(),true,'pending OS launch is not retried')
      if(place!=='stay'){
        if(place==='trash')await b('回收站').click()
        else {await select('工作区');await select('存储与维护')}
        if(place==='trash')await dialog.getByText('回收站为空',{exact:true}).waitFor()
        else {await open.waitFor();assert.equal(await open.isDisabled(),true)}
      }
      const replied=page.waitForResponse(r=>r.request()===route.request())
      await route.fulfill({status:503,json:{message:marker}})
      assert.equal(await (await replied).finished(),null)
      const error=dialog.getByRole('alert').filter({hasText:marker})
      if(place==='stay')await error.waitFor()
      else {
        // Observe the completed response across a paint; an immediately checked DOM
        // would allow the previous view's delayed catch to run after the assertion.
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
        assert.equal(await error.count(),0,'old log failure must not surface in '+place)
      }
      if(place!=='trash')await open.and(dialog.locator(':enabled')).waitFor()
      assert.equal(calls-before,1,'exactly one OS launch attempt')
      await select('工作区')
    }
  } finally {
    await page.unroute(logRoute,holdLog);await page.unroute(usageRoute,exposeLogs)
  }
}
let browser,service
try {
  await mkdir(notes);await writeFile(path.join(notes,retired),restoredBytes);await writeFile(path.join(notes,file),body)
  const cfg=loadConfig('localmd.example.yaml')
  const s=net.createServer();await new Promise((res,rej)=>s.once('error',rej).listen(0,'127.0.0.1',res))
  cfg.server.port=s.address().port; await new Promise(res=>s.close(res)); cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});cfg.plantuml.enabled=false
  const blockedLogs=path.join(temp,'logs-not-a-directory');await writeFile(blockedLogs,'not a directory');cfg.logging.enabled=true;service=await createServer(cfg,undefined,blockedLogs);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
  if(out)await mkdir(out,{recursive:true})
  let functional=false
  for(const [width,height] of sizes) for(const colorScheme of ['light','dark']) {
    const ctx=await browser.newContext({viewport:{width,height},colorScheme})
    try {
      const page=await ctx.newPage();page.setDefaultTimeout(10000);const errors=[]
      page.on('pageerror',e=>errors.push(e.message))
      let usage=0;page.on('request',r=>{if(new URL(r.url()).pathname==='/api/library/usage')usage++})
      await page.goto(service.ticket());await page.locator('.breadcrumb [aria-current=page]').waitFor()
      const dialog=page.getByRole('dialog'), b=(n,root=dialog)=>root.getByRole('button',{name:n,exact:true})
      const select=async name=>{
        const tab=dialog.getByRole('tab',{name,exact:true});await tab.click()
        await dialog.getByRole('tabpanel',{name,exact:true}).waitFor()
        assert.equal(await tab.getAttribute('aria-selected'),'true');assert.ok(await tab.evaluate(e=>e===document.activeElement))
      }
      const enter=async()=>{
        const launch=b('设置',page)
        if(!await launch.isVisible())await b('展开侧栏',page).click()
        await launch.click();await dialog.getByRole('heading',{name:'设置',exact:true}).waitFor()
        assert.ok(await dialog.getByRole('tab',{name:'外观',exact:true,selected:true}).isVisible(),'a fresh settings dialog opens on Appearance')
      }
      const snap=async label=>{if(out)await page.screenshot({path:path.join(out,'workspace-'+width+'-'+colorScheme+'-'+label+'.png'),animations:'disabled'})}
      const geometry=async label=>{
        const value=await dialog.evaluate(d=>{
          const r=d.getBoundingClientRect(),c=d.querySelector('[role=tabpanel]')
          return {x:r.left,y:r.top,width:r.width,height:r.height,overflow:c.scrollWidth-c.clientWidth}
        })
        assert.ok(value.x>=0 && value.y>=0 && value.x+value.width<=width+1 && value.y+value.height<=height+1 && value.overflow<=1,label+' '+JSON.stringify(value))
        return value
      }
      await enter();assert.equal(usage,0,'opening the workspace must not scan storage')
      assert.equal(await page.locator('html').getAttribute('data-theme'),colorScheme)
      await select('文档目录');for(const n of ['新建文档','新建文件夹','全文搜索'])assert.equal(await b(n).count(),1,n)
      await select('编辑与保存');assert.equal(await b('专注写作').count(),1);assert.equal(await dialog.getByRole('radiogroup',{name:'独立图片对齐'}).getByRole('radio').count(),3)
      await select('工作区');for(const n of ['前进','后退','生成或更新目录'])assert.equal(await b(n).count(),1,n)
      assert.equal(usage,0,'only storage may trigger storage statistics')
      const combo=dialog.getByRole('combobox',{name:'启动时'}), toggle=dialog.getByRole('switch',{name:'高亮当前段落'})
      const box=await geometry('workspace')
      await snap('home')
      await combo.press('Space');const list=dialog.getByRole('listbox');await list.waitFor()
      const rect=await list.boundingBox();assert.ok(rect.x>=0&&rect.y>=0&&rect.x+rect.width<=width+1&&rect.y+rect.height<=height+1)
      const anchor=await combo.boundingBox()
      assert.ok(rect.x>=box.x-1 && rect.x+rect.width<=box.x+box.width+1,'menu remains inside dialog horizontally')
      assert.ok(Math.abs(rect.x-anchor.x)<=1 && Math.abs(rect.width-anchor.width)<=1,'menu aligns to both trigger edges')
      if(width>=1024)assert.equal(anchor.width,245,'desktop startup control is 245px wide')
      else assert.ok(anchor.width<=245,'startup control fits on narrow screens')
      const current=list.getByRole('option',{name:/打开当前文档/})
      assert.equal(await current.locator('span').evaluate(el=>el.scrollWidth>el.clientWidth&&getComputedStyle(el).textOverflow==='ellipsis'),true)
      const fullName=await current.getAttribute('title')
      await current.click();await list.waitFor({state:'hidden'})
      assert.equal(await combo.getAttribute('title'),fullName,'full title remains available on hover')
      assert.equal(await combo.locator('span').evaluate(el=>el.scrollWidth>el.clientWidth&&getComputedStyle(el).textOverflow==='ellipsis'),true)
      const chosen=await combo.boundingBox()
      assert.equal(chosen.width,anchor.width,'long or short choices never resize the trigger')
      await combo.press('Space');await list.waitFor()
      const separation=rect.y>=anchor.y+anchor.height ? rect.y-(anchor.y+anchor.height) : anchor.y-(rect.y+rect.height)
      assert.ok(separation>=7 && separation<=9,'8px gap from the trigger')
      const spacing=await list.getByRole('option').first().evaluate(el=>[getComputedStyle(el.parentElement).paddingTop,getComputedStyle(el).borderTopWidth,getComputedStyle(el).borderBottomWidth,getComputedStyle(el).backgroundClip])
      assert.deepEqual(spacing,['6px','2px','2px','padding-box'],'inset menu options and space between their highlights')
      await snap('startup-options')
      await combo.press('Escape');await list.waitFor({state:'hidden'});assert.ok(await dialog.isVisible())
      await combo.press('Space');await list.getByRole('option',{name:'打开最近修改的文档',exact:true}).click()
      await select('编辑与保存');await toggle.focus();await page.keyboard.press('Space');assert.equal(await toggle.getAttribute('aria-checked'),'true')
      const left=dialog.getByRole('radio',{name:'左对齐',exact:true}),center=dialog.getByRole('radio',{name:'居中',exact:true})
      await left.focus();await page.keyboard.press('ArrowRight');assert.equal(await center.isChecked(),true)
      await select('存储与维护');await dialog.getByText('Markdown 文档',{exact:true}).waitFor()
      assert.equal(usage,1);for(const n of ['数据库','版本快照','草稿与基线','图片库','运行日志','文件监听','离线目录'])assert.equal(await dialog.getByText(n,{exact:true}).count(),1)
      await dialog.getByRole('status').filter({hasText:'无法统计日志目录'}).waitFor()
      assert.equal(await b('打开日志').count(),0,'unavailable log directory stays inaccessible')
      await geometry('maintenance');await snap('maintenance')
      await b('检查文档和图片').click();await dialog.getByText(/份不可读或过大/).waitFor()
      const auditDetails=dialog.locator('details').filter({hasText:/份不可读或过大/}),summary=auditDetails.locator('summary')
      const active=locator=>locator.evaluate(el=>document.activeElement===el)
      await b('导出诊断摘要').press('Tab');assert.ok(await active(summary),'Tab reaches the final native disclosure')
      assert.equal(await auditDetails.evaluate(el=>el.open),true)
      await page.keyboard.press('Space');assert.equal(await auditDetails.evaluate(el=>el.open),false)
      await page.keyboard.press('Tab');assert.ok(await active(b('关闭对话框')),'Tab wraps from the actual last control')
      await page.keyboard.press('Shift+Tab');assert.ok(await active(summary),'reverse wrap reaches closed disclosure')
      await page.keyboard.press('Enter');assert.equal(await auditDetails.evaluate(el=>el.open),true)
      if (!functional) {
        const [download]=await Promise.all([page.waitForEvent('download'), b('导出诊断摘要').click()])
        const report=JSON.parse(await readFile(await download.path(),'utf8'))
        assert.equal(download.suggestedFilename(),'localmd-diagnostics.json')
        assert.equal(report.documents,2);assert.equal(report.unreadable,0);assert.equal(typeof report.watching,'boolean')
        for(const key of ['recycled','draftDocs'])assert.equal(key in report,false,'export omits file lists')
        assert.equal(typeof report.offline,'number')
        assert.ok(!JSON.stringify(report).includes(file)&&!JSON.stringify(report).includes(notes))
      }
      await select('工作区');await select('存储与维护');await dialog.getByText('Markdown 文档',{exact:true}).waitFor()
      const usageBeforeTrash=usage
      await b('回收站').click();await dialog.getByText('回收站为空',{exact:true}).waitFor()
      assert.equal(usage,usageBeforeTrash,'recycle listing never requests disk statistics')
      await geometry('empty trash')
      if(width===1440)await snap('recycle')
      if(!functional) {
        functional=true
        // Set up one synthetic recycled document using the normally authenticated
        // app API after confirming the active file is not the one being removed.
        const active=await page.locator('.breadcrumb [aria-current=page]').innerText()
        const original=active.includes(retired)?file:retired
        const bytes=await readFile(path.join(notes,original),'utf8')
        await b('返回存储与维护').click()
        assert.ok(await b('回收站').evaluate(e=>e===document.activeElement),'return from trash restores its entry')
        const prepared=await page.evaluate(async original=>{
          const session=await fetch('/api/session',{method:'POST',headers:{'content-type':'application/json'},body:'{"ticket":""}'})
          const {csrf}=await session.json()
          const r=await fetch('/api/library/files',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':csrf},body:JSON.stringify({action:'trash',root:'notes',source:original})})
          return r.status
        },original)
        assert.equal(prepared,200,'seed synthetic recycle entry')
        await b('回收站').click();await dialog.getByText(original,{exact:true}).waitFor()
        await b('还原').click();await dialog.getByText('回收站为空',{exact:true}).waitFor()
        assert.equal(await readFile(path.join(notes,original),'utf8'),bytes,'restore preserves original bytes')
        await select('工作区')
        await page.route('**/api/library/usage',route=>route.fulfill({status:503,contentType:'application/json',body:'{"message":"统计暂不可用"}'}),{times:1})
        await select('存储与维护');await dialog.getByRole('alert').filter({hasText:'统计暂不可用'}).waitFor()
        await b('重试').click();await dialog.getByText('Markdown 文档',{exact:true}).waitFor()
        await select('工作区')
        await slowLogReplies(page,dialog,b,select)
        await select('编辑与保存')
        // Only this disposable tab denies the write. The switch must not claim
        // a persisted new value, and must allow another attempt afterwards.
        await page.evaluate(()=>{window.__restoreStorageSet=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){
          if(k==='localmd.ui.highlightLine')throw new DOMException('disabled','SecurityError')
          return window.__restoreStorageSet.call(this,k,v)
        }})
        await toggle.click();await dialog.getByRole('alert').filter({hasText:'浏览器未保存'}).waitFor()
        assert.equal(await toggle.getAttribute('aria-checked'),'true')
        await page.evaluate(()=>{Storage.prototype.setItem=window.__restoreStorageSet;delete window.__restoreStorageSet})
        await toggle.click();assert.equal(await toggle.getAttribute('aria-checked'),'false');await toggle.click()
        await select('存储与维护');await b('回收站').click();await dialog.getByText('回收站为空').waitFor()
      }
      await b('返回存储与维护').click();assert.equal(await b('回收站').evaluate(el=>document.activeElement===el),true)
      await select('工作区')
      await combo.click();await dialog.getByRole('option',{name:'恢复上次工作区'}).click()
      await page.mouse.click(2,2);await dialog.waitFor({state:'hidden'})
      await enter();await select('工作区');assert.ok(await combo.getAttribute('title')==='恢复上次工作区');await select('编辑与保存');assert.equal(await toggle.getAttribute('aria-checked'),'true');assert.equal(await center.isChecked(),true)
      await select('存储与维护');await dialog.getByRole('heading',{name:'存储与维护'}).waitFor()
      await page.mouse.click(2,2);await dialog.waitFor({state:'hidden'})
      await enter();await select('存储与维护');await b('回收站').click();await dialog.getByRole('heading',{name:'回收站'}).waitFor()
      await page.mouse.click(2,2);await dialog.waitFor({state:'hidden'})
      assert.deepEqual(errors,[])
      console.log('PASS',width+'×'+height,colorScheme,'home',box.width+'×'+box.height,'usage-on-demand, subviews, audit, keyboard and persistent controls')
    } finally {await ctx.close()}
  }
  console.log('PASS 10 workspace configurations; trash restore byte check; usage failure with retry')
} finally {
  await browser?.close();await service?.close()
  if(path.dirname(temp)===tmpdir()&&path.basename(temp).startsWith('LocalMD-library-home-'))await rm(temp,{recursive:true,force:true,maxRetries:3})
}
