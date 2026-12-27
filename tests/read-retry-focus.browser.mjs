// Storage, recycle and LAN status focus with trusted Chrome keyboard events and a real loopback server.
// Intentional read failures are injected at the browser boundary; all library/LAN writes are blocked.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {lstat,mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-read-retry-'))
const notes=path.join(tmp,'notes'), file=path.join(notes,'synthetic.md'), fixture=Buffer.from('# Synthetic retry fixture\r\n\r\nKeep these bytes unchanged.\r\n')
const policy='version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n'
const usage='/api/library/usage', audit='/api/library/audit', recycle='/api/library/recycle', lan='/api/lan/status'
const plans={
  [usage]:['error','wait-error','wait-error','wait-real','error','wait-error','real','real','real'],
  [audit]:['wait-error','wait-real','wait-real','wait-error','real'],
  [recycle]:['error','wait-real'],
  [lan]:['error','wait-error','wait-error','wait-real','status-error','wait-error','real']
}
const count=Object.fromEntries(Object.keys(plans).map(p=>[p,0]))
const statuses=Object.fromEntries(Object.keys(plans).map(p=>[p,[]]))
const gate=new Map(), unexpected=[], pageErrors=[]
let server,browser,ctx,port
const listen=(listener,p)=>new Promise((resolve,reject)=>listener.once('error',reject).listen(p,'127.0.0.1',resolve))
const close=listener=>new Promise((resolve,reject)=>listener.close(err=>err?reject(err):resolve()))
try{
  await mkdir(notes);await writeFile(file,fixture)
  const initialMtime=(await lstat(file)).mtimeMs
  const cfg=loadConfig('localmd.example.yaml')
  const probe=net.createServer()
  await listen(probe,0);cfg.server.port=port=probe.address().port;await close(probe)
  assert.notEqual(port,17680)
  cfg.roots=[{id:'fixture',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan={host:'192.0.2.1',port:17682,sharesFile:path.join(tmp,'shares.yaml')}
  await writeFile(cfg.lan.sharesFile,policy)
  cfg.plantuml.enabled=false;cfg.logging.enabled=false
  server=await createServer(cfg)
  await server.app.listen({port,host:'127.0.0.1'})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
  ctx=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'})
  const page=await ctx.newPage()
  page.setDefaultTimeout(7000)
  const origin='http://127.0.0.1:'+port
  page.on('pageerror',error=>pageErrors.push(error.message))
  page.on('response',response=>{
    const p=new URL(response.url()).pathname
    if(p in plans)statuses[p].push(response.status())
  })
  await page.route('**/*',async route=>{
    const {pathname:p,origin:host}=new URL(route.request().url()), method=route.request().method()
    const librarian=p.startsWith('/api/library/'), sharing=p.startsWith('/api/lan/')
    if(host!==origin||((librarian||sharing)&&(method!=='GET'||(!(p in plans)&&p!=='/api/library/settings')))){
      unexpected.push(method+' '+(host===origin?p:host));return route.abort('blockedbyclient')
    }
    if(!(p in plans))return route.continue()
    const n=++count[p], action=plans[p][n-1]
    if(!action){unexpected.push(p+' #'+n);return route.abort('blockedbyclient')}
    if(action.startsWith('wait-'))await new Promise(resolve=>gate.set(p+'#'+n,resolve))
    if(action.endsWith('real'))return route.continue()
    if(action==='status-error'){
      return route.fulfill({json:{enabled:false,requestedEnabled:true,address:origin,localAddress:origin,error:'Synthetic saved policy warning'}})
    }
    // The library's AbortController may already have cancelled this specific read after Escape.
    try{await route.fulfill({status:503,json:{message:'Synthetic temporarily unavailable '+n}})}
    catch(error){if(!((p===usage&&n===6)||(p===audit&&n===4)))throw error}
  })
  async function pending(p,n){
    for(let i=0;!gate.has(p+'#'+n)&&i<350;i++)await page.waitForTimeout(20)
    assert.ok(gate.has(p+'#'+n),p+' #'+n+' was sent but not answered')
    return gate.get(p+'#'+n)
  }
  await page.goto(server.ticket())
  await page.locator('.breadcrumb [aria-current=page]').waitFor()
  const dialog=page.getByRole('dialog')
  const button=(name,scope=dialog)=>scope.getByRole('button',{name,exact:true})
  const settings=button('设置',page.locator('footer.side-bottom'))
  const back=button('返回存储与维护')
  const retry=button('重试'), reread=button('重新读取')
  const category=name=>dialog.getByRole('tab',{name,exact:true})
  const maintenance=category('存储与维护'), maintenancePane=dialog.getByRole('tabpanel',{name:'存储与维护',exact:true}), trash=button('回收站')
  const policySwitch=dialog.locator('[data-setting=lanAccess]').getByRole('switch')
  const sharingHeading=dialog.locator('.settings-lan h3')
  const usageText=dialog.getByText('Markdown 文档',{exact:true})
  const focus=loc=>loc.evaluate(el=>el===document.activeElement)
  const isFocused=async (loc,why)=>assert.ok(await focus(loc),why)
  const tab=()=>page.keyboard.press('Tab'), key=()=>page.keyboard.press('Enter')
  const error=n=>dialog.getByRole('alert').filter({hasText:'Synthetic temporarily unavailable '+n})
  async function tabTo(locator){
    for(let i=0;i<18;i++){if(await focus(locator))return;await tab()}
    await isFocused(locator,'target is reachable by Tab')
  }
  async function openSection(name){
    await settings.click();const appearance=category('外观')
    assert.equal(await appearance.getAttribute('aria-selected'),'true');await tabTo(appearance)
    const tablist=dialog.getByRole('tablist',{name:'设置分类',exact:true})
    assert.equal(await tablist.getAttribute('aria-orientation'),'vertical')
    assert.deepEqual(await tablist.getByRole('tab').allTextContents(),['外观','编辑区宽度','编辑与保存','工作区','文档目录','存储与维护','局域网与服务'])
    if(name==='局域网与服务')await page.keyboard.press('End')
    else for(const next of ['编辑区宽度','编辑与保存','工作区','文档目录','存储与维护']){
      await page.keyboard.press('ArrowDown')
      const step=category(next)
      await isFocused(step,'ArrowDown reaches '+next)
      assert.equal(await step.getAttribute('aria-selected'),'true')
      await dialog.getByRole('tabpanel',{name:next,exact:true}).waitFor()
    }
    const active=category(name);await isFocused(active,'arrow keys reach the requested settings category')
    assert.equal(await active.getAttribute('aria-selected'),'true')
  }

  await openSection('存储与维护');await error(1).waitFor();await tabTo(retry)
  await key();let release=await pending(usage,2);await retry.waitFor({state:'hidden'})
  await isFocused(maintenance,'maintenance retry parks on the active category while the read is pending')
  release();await error(2).waitFor()
  await isFocused(retry,'maintenance returns untouched focus to Retry on error')
  await key();release=await pending(usage,3);await retry.waitFor({state:'hidden'})
  await tab();await isFocused(maintenancePane,'Tab moves from the active category to its panel while the read is pending')
  release();await error(3).waitFor()
  await isFocused(maintenancePane,'maintenance does not take the focus back once it moved')
  await tabTo(retry);await key();release=await pending(usage,4);await retry.waitFor({state:'hidden'})
  const usageResponse=page.waitForResponse(r=>r.url()===origin+usage&&r.status()===200)
  release();await usageText.waitFor()
  const result=await (await usageResponse).json()
  assert.equal(result.documents,1);assert.equal(result.bytes,fixture.length)
  await isFocused(maintenance,'real storage recovery leaves focus on the active category')
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await isFocused(settings,'closing returns to Settings launcher')
  await openSection('存储与维护');await error(5).waitFor();await tabTo(retry);await key()
  release=await pending(usage,6);await retry.waitFor({state:'hidden'})
  await isFocused(maintenance,'the active category holds focus before closing pending maintenance')
  const aborted=page.waitForEvent('requestfailed',{predicate:r=>r.url()===origin+usage})
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
  assert.match((await aborted).failure()?.errorText??'',/ABORT/i);release()
  await isFocused(settings,'closing maintenance restores the Settings opener')

  // Unlike the usage/recycle retry, audit stays mounted. Preserve the actual
  // button as keyboard focus, including on a read failure, without stealing
  // focus from a user who deliberately tabs to another action or dismisses.
  const inspect=button('检查文档和图片'), busy=button('检查中…'), report=button('导出诊断摘要')
  await openSection('存储与维护');await inspect.waitFor();await tabTo(inspect)
  await key();release=await pending(audit,1)
  await busy.and(page.locator('[aria-disabled=true][aria-busy=true]')).waitFor()
  await isFocused(busy,'audit is focusable and exposes its pending state')
  await key();await page.keyboard.press('Space')
  await isFocused(busy,'repeated activation stays on the same audit button')
  await page.waitForTimeout(100);assert.equal(count[audit],1,'only one in-flight audit')
  release();await error(1).waitFor();await isFocused(inspect,'error leaves keyboard on Retry-capable audit')
  await key();release=await pending(audit,2);await isFocused(busy,'retry starts in place')
  await tab();await isFocused(report,'deliberate Tab can leave a pending audit')
  let checked=page.waitForResponse(r=>r.url()===origin+audit&&r.status()===200)
  release();assert.deepEqual(await (await checked).json(),{unreadable:[],candidates:[]})
  await inspect.waitFor();await isFocused(report,'completed audit does not steal manually moved focus')
  assert.equal(await dialog.getByRole('alert').count(),0)
  await page.keyboard.press('Shift+Tab');await isFocused(inspect,'Shift+Tab returns to the audit')
  await key();release=await pending(audit,3);await isFocused(busy,'audit stays on its initiating button')
  checked=page.waitForResponse(r=>r.url()===origin+audit&&r.status()===200)
  release();await checked;await inspect.waitFor();await isFocused(inspect,'success retains untouched focus')
  await key();release=await pending(audit,4);await isFocused(busy,'pending audit before Escape')
  const abortedAudit=page.waitForEvent('requestfailed',{predicate:r=>r.url()===origin+audit})
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
  assert.match((await abortedAudit).failure()?.errorText??'',/ABORT/i)
  await isFocused(settings,'Escape restores the opener')
  await openSection('存储与维护');await inspect.waitFor()
  release();await tabTo(inspect);await key()
  await dialog.locator('details.lh-detail summary').filter({hasText:'0 份不可读'}).waitFor()
  await isFocused(inspect,'stale response after close does not affect the next inspection')
  assert.equal(await dialog.getByRole('alert').count(),0)
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})

  await openSection('存储与维护');await usageText.waitFor();await tabTo(trash);await key();await error(1).waitFor();await tabTo(retry);await key()
  release=await pending(recycle,2);await retry.waitFor({state:'hidden'})
  await isFocused(back,'recycle retry still parks keyboard focus on Back')
  release();await dialog.getByText('回收站为空',{exact:true}).waitFor()
  await isFocused(back,'empty recycle result still leaves Back focused')
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})

  assert.equal(count[lan],0,'non-LAN categories must never prefetch LAN status')
  await openSection('局域网与服务');await error(1).waitFor();await tabTo(reread);await key()
  release=await pending(lan,2);await reread.waitFor({state:'hidden'})
  await isFocused(sharingHeading,'LAN reread parks on the stable section heading')
  release();await error(2).waitFor()
  await isFocused(reread,'LAN restores untouched focus to a new Retry on error')
  await key();release=await pending(lan,3);await reread.waitFor({state:'hidden'})
  await tab();await isFocused(policySwitch,'Tab reaches the switch without activating it')
  release();await error(3).waitFor()
  await isFocused(policySwitch,'LAN does not take deliberately moved focus')
  await tabTo(reread);await key();release=await pending(lan,4);await reread.waitFor({state:'hidden'})
  const lanResponse=page.waitForResponse(r=>r.url()===origin+lan&&r.status()===200)
  release()
  const state=await (await lanResponse).json()
  assert.equal(state.enabled,false);assert.equal(state.localAddress,origin)
  await policySwitch.and(page.locator('[aria-busy=false][aria-checked=false]')).waitFor()
  await isFocused(sharingHeading,'real LAN recovery keeps focus on its heading')
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
  await isFocused(settings,'close restores the Settings opener')

  await openSection('局域网与服务')
  await dialog.getByRole('alert').filter({hasText:'Synthetic saved policy warning'}).waitFor()
  await tabTo(reread);await key();release=await pending(lan,6)
  await reread.and(page.locator(':disabled')).waitFor()
  await isFocused(sharingHeading,'read of a server warning also preserves focus while the retry is disabled')
  await key()
  await isFocused(sharingHeading,'another Enter while loading does not activate the LAN switch')
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
  const late=page.waitForResponse(r=>r.url()===origin+lan&&r.status()===503)
  release();await late
  await isFocused(settings,'late read failure must not move focus after close')
  await openSection('局域网与服务')
  await policySwitch.and(page.locator('[aria-busy=false][aria-checked=false]')).waitFor()
  assert.equal(await dialog.getByRole('alert').count(),0,'reopen does not show an earlier read failure')
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})

  assert.deepEqual(unexpected,[]);assert.deepEqual(pageErrors,[])
  assert.deepEqual(count,{[usage]:9,[audit]:5,[recycle]:2,[lan]:7})
  assert.deepEqual(statuses,{[usage]:[503,503,503,200,503,200,200,200],[audit]:[503,200,200,200],[recycle]:[503,200],[lan]:[503,503,503,200,200,503,200]})
  assert.deepEqual(await readdir(notes),['synthetic.md'])
  assert.deepEqual(await readFile(file),fixture);assert.equal((await lstat(file)).mtimeMs,initialMtime)
  assert.equal(await readFile(cfg.lan.sharesFile,'utf8'),policy)
  console.log('PASS maintenance/recycle/LAN read retries and audit focus: native Chrome '+browser.version()+', 23 GET, 0 writes, no stale focus, no unexpected requests or page errors; original note bytes and policy unchanged')
}finally{
  for(const release of gate.values())release()
  try{await ctx?.close()}finally{
    try{await browser?.close()}finally{
      try{
        await server?.close()
        if(port){const probe=net.createServer();await listen(probe,port);await close(probe)}
      }finally{
        const resolved=await realpath(tmp)
        if(path.dirname(resolved)===await realpath(tmpdir())&&/^LocalMD-read-retry-[a-zA-Z0-9]{6}$/.test(path.basename(resolved))&&!(await lstat(tmp)).isSymbolicLink())
          await rm(tmp,{recursive:true,force:true,maxRetries:3})
      }
    }
  }
}