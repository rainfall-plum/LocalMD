// Owner-only UI can exercise failed/lost/delayed replies without switching on a real LAN listener.
// The actual permission store and guest listener are covered separately by LAN integration tests.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'
const dir=await mkdtemp(path.join(os.tmpdir(),'LocalMD-owner-lan-'))
const out=process.argv[2]&&path.resolve(process.argv[2])
let browser,service
try {
  const noteDir=path.join(dir,'notes'); await mkdir(noteDir)
  const fixture='# Owner fixture\n\nIndependent reading copy.\n'
  await writeFile(path.join(noteDir,'example.md'),fixture)
  const reserve=net.createServer();await new Promise((r,j)=>reserve.once('error',j).listen(0,'127.0.0.1',r))
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'fixture',path:noteDir,access:'edit'}]
  cfg.server.port=reserve.address().port
  await new Promise(r=>reserve.close(r));Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  if(cfg.lan){cfg.lan.sharesFile=path.join(dir,'share-list.yaml');cfg.lan.host='192.0.2.1'} // TEST-NET cannot qualify as a private LAN interface.
  cfg.plantuml.enabled=false
  service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
  if(out)await mkdir(out,{recursive:true})
  for(const [width,height,theme] of [[1440,900,'light'],[1280,800,'dark'],[1024,768,'light'],[390,844,'dark']]){
    const ctx=await browser.newContext({viewport:{width,height},colorScheme:theme})
    try{
      let enabled=false,shared=true,failNext=false,hold=null,holdRead=null, reads=0, writes=0
      const p=await ctx.newPage();p.setDefaultTimeout(5500)
      const errors=[];p.on('pageerror',e=>errors.push(e.message))
      await ctx.route('**/api/lan/**',async route=>{
        const r=route.request(),global=new URL(r.url()).pathname.endsWith('/status')
        if(global&&r.method()==='GET')reads++
        if(r.method()==='PUT'){
          assert.ok(r.headers()['x-csrf-token'],'authenticated owner write')
          writes++
          if(hold)await hold
          const body=r.postDataJSON()
          if(global)enabled=body.enabled;else shared=body.shared
          if(failNext){failNext=false;return route.fulfill({status:503,json:{message:'缺少响应，请核对状态。'}})}
        }
        const json=global?{enabled,localAddress:service.origin,address:enabled?'http://192.168.10.24:17681':service.origin}:{shared}
        // Capture the representation before holding it: this is a genuinely stale GET on release.
        if(r.method()==='GET'&&holdRead){const wait=holdRead;holdRead=null;await wait}
        await route.fulfill({json})
      })
      await p.goto(service.ticket());await p.locator('.breadcrumb [aria-current=page]').getByText('example.md',{exact:true}).waitFor()
      const more=p.getByRole('button',{name:'更多',exact:true})
      const openSettings=async()=>{
        const direct=p.getByRole('button',{name:'设置',exact:true})
        if(await direct.isVisible())await direct.click()
        else{await more.click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}
        await p.getByRole('dialog').getByRole('tab',{name:'局域网与服务',exact:true}).click()
      }
      const menu=p.getByRole('menu',{name:'文档操作'}),share=menu.getByRole('menuitemcheckbox',{name:'允许局域网查看此文档'})
      const sw=p.getByRole('switch',{name:'允许局域网访问',exact:true}), d=p.getByRole('dialog')
      const shot=async name=>{if(out)await p.screenshot({path:path.join(out,width+'-'+theme+'-'+name+'.png'),animations:'disabled'})}
      const active=(loc,on)=>loc.and(p.locator('[aria-busy=false][aria-checked='+on+']')).waitFor()
      await openSettings();await active(sw,false)
      await d.getByText(service.origin,{exact:true}).waitFor();await shot('off')
      const box=await d.boundingBox(),initialReads=reads,initialWrites=writes
      const policy=d.locator('.settings-policy');await policy.locator('[data-setting=access]').filter({hasText:'仅限本机'}).waitFor()
      await d.getByRole('tab',{name:'文档目录',exact:true}).click()
      assert.deepEqual(await d.boundingBox(),box,'scrolling policy does not resize the frame')
      assert.equal(await policy.locator('input, select, textarea, [contenteditable]:not([contenteditable=false]), [role=switch], [role=checkbox], [role=combobox], [role=radio], [role=textbox]').count(),0,'policy has no editable controls')
      await policy.locator('[data-setting=roots]').getByRole('button',{name:'复制目录路径：'+noteDir,exact:true}).waitFor()
      assert.equal(await policy.locator('button, [role=button]').count(),1,'copying the fixture root path is the only policy action')
      await d.getByRole('tab',{name:'局域网与服务',exact:true}).click()
      await active(sw,false)
      assert.deepEqual([reads,writes],[initialReads,initialWrites],'merely changing category must not reread or toggle the service')
      await p.keyboard.press('Escape')
      await more.click();await active(share,true)
      const right=share.locator('.lan-menu-state'), bounds=await share.boundingBox()
      let releaseRead,releaseShare
      holdRead=new Promise(r=>{releaseRead=r});hold=new Promise(r=>{releaseShare=r})
      const reading=p.waitForRequest(r=>r.url().includes('/api/lan/docs/')&&r.method()==='GET')
      await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await reading
      assert.equal(await right.innerText(),'开启','a background read cannot blank the prior value')
      await share.focus();await p.keyboard.press('Space');await share.locator('[data-writing]').waitFor()
      assert.equal(await right.innerText(),'开启','slow write never substitutes an ellipsis or claims the new value')
      assert.equal(await share.getAttribute('aria-checked'),'true')
      assert.equal(await share.evaluate(el=>el===el.ownerDocument.activeElement),true)
      assert.deepEqual(await share.boundingBox(),bounds,'the selected row does not move')
      if(width===1440)await shot('pending-doc-disable')
      await p.keyboard.press('Enter');assert.equal(writes,1,'a duplicate toggle cannot start')
      hold=null;releaseShare();await active(share,false)
      const staleReply=p.waitForResponse(r=>r.url().includes('/api/lan/docs/')&&r.request().method()==='GET')
      releaseRead();await staleReply;await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
      assert.equal(await right.innerText(),'关闭','stale GET must not undo a confirmed write')
      assert.equal(enabled,false);assert.equal(shared,false)
      await shot('doc-disabled');await p.keyboard.press('Escape')
      await openSettings();await active(sw,false)
      let other,otherSwitch
      if(width===1440){
        other=await ctx.newPage();await other.goto(service.ticket())
        await other.locator('.breadcrumb [aria-current=page]').getByText('example.md',{exact:true}).waitFor()
        await other.getByRole('button',{name:'设置',exact:true}).click()
        await other.getByRole('tab',{name:'局域网与服务',exact:true}).click()
        otherSwitch=other.getByRole('switch',{name:'允许局域网访问',exact:true})
        await otherSwitch.and(other.locator('[aria-checked=false][aria-busy=false]')).waitFor()
      }
      let release;hold=new Promise(r=>{release=r})
      // Measure independent visual acknowledgement before allowing the HTTP response through.
      await p.bringToFront();await active(sw,false)
      await sw.evaluate(el=>{
        const note=el.parentElement.querySelector('[role=status]')
        el.addEventListener('click',()=>{
          const at=performance.now();const obs=new MutationObserver(()=>{
            if(!note.textContent)return
            obs.disconnect();requestAnimationFrame(()=>{el.dataset.feedbackMs=String(performance.now()-at)})
          });obs.observe(note,{subtree:true,childList:true,characterData:true})
        },{once:true,capture:true})
      })
      const stableSwitch=await sw.boundingBox()
      const sending=p.waitForRequest(r=>r.url().endsWith('/api/lan/status')&&r.method()==='PUT')
      await sw.focus();await p.keyboard.press('Space');await sending;await sw.and(p.locator('[aria-busy=true]')).waitFor()
      await d.getByRole('status').filter({hasText:'正在开启'}).waitFor()
      assert.equal(await sw.getAttribute('aria-checked'),'false','no premature success');await d.getByText(service.origin,{exact:true}).waitFor()
      assert.deepEqual(await sw.boundingBox(),stableSwitch)
      await sw.and(p.locator('[data-feedback-ms]')).waitFor()
      console.log('input -> pending frame / '+width+': '+Number(await sw.getAttribute('data-feedback-ms')).toFixed(1)+' ms (PUT intentionally held)')
      if(width===1440)await shot('pending-enable')
      const n=writes;await p.keyboard.press('Enter')
      await d.getByRole('tab',{name:'文档目录',exact:true}).click()
      await d.getByRole('tab',{name:'局域网与服务',exact:true}).click()
      assert.equal(await sw.getAttribute('aria-busy'),'true','in-flight write survives a category switch')
      assert.equal(writes,n);await p.keyboard.press('Escape')
      await openSettings();assert.equal(writes,n,'no duplicate write while request is outstanding')
      hold=null;release();await active(sw,true);await d.getByText('http://192.168.10.24:17681',{exact:true}).waitFor()
      if(other){await otherSwitch.and(other.locator('[aria-checked=true][aria-busy=false]')).waitFor();await other.close()}
      await shot('on')
      failNext=true;hold=new Promise(r=>{release=r});await sw.click()
      await d.getByRole('status').filter({hasText:'正在关闭'}).waitFor()
      assert.equal(await sw.getAttribute('aria-checked'),'true')
      await d.getByText('http://192.168.10.24:17681',{exact:true}).waitFor()
      hold=null;release()
      await d.getByRole('alert').getByText('缺少响应，请核对状态。',{exact:true}).waitFor()
      await d.getByRole('tab',{name:'文档目录',exact:true}).click()
      assert.equal(await d.getByRole('alert').count(),0,'LAN error does not appear in document policies')
      await d.getByRole('tab',{name:'局域网与服务',exact:true}).click()
      await d.getByRole('alert').getByText('缺少响应，请核对状态。',{exact:true}).waitFor()
      assert.equal(writes,n+1,'switching category does not retry the failed write')
      await d.getByRole('button',{name:'重新读取'}).click()
      await active(sw,false);await d.getByText(service.origin,{exact:true}).waitFor()
      await p.keyboard.press('Escape')
      await more.click();await active(share,false);failNext=true;await share.click()
      await menu.getByRole('status').waitFor();const beforeRetry=writes
      await share.click();await active(share,true);assert.equal(writes,beforeRetry)
      await p.keyboard.press('Escape');assert.deepEqual(errors,[])
      assert.equal(await readFile(path.join(noteDir,'example.md'),'utf8'),fixture)
      console.log('PASS owner controls: '+width+'x'+height+' / '+theme)
    } finally {await ctx.close()}
  }
  // No route interception here. The root folder is initially shared but the global
  // listener remains off. This exercises real HTTP, owner auth, YAML and inherited denial.
  await writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: [{root: fixture, path: "."}]\nexcludeFiles: []\n')
  service.startLan()
  const ctx=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light'})
  try{
    const p=await ctx.newPage();p.setDefaultTimeout(7500)
    await p.goto(service.ticket());await p.locator('.breadcrumb [aria-current=page]').getByText('example.md',{exact:true}).waitFor()
    const settings=p.getByRole('button',{name:'设置',exact:true}), d=p.getByRole('dialog')
    const more=p.getByRole('button',{name:'更多',exact:true})
    const share=p.getByRole('menuitemcheckbox',{name:'允许局域网查看此文档'})
    const sw=p.getByRole('switch',{name:'允许局域网访问',exact:true})
    const active=(loc,on)=>loc.and(p.locator('[aria-busy=false][aria-checked='+on+']')).waitFor()
    const second=await ctx.newPage();second.setDefaultTimeout(7500);await second.goto(service.ticket());await second.locator('.breadcrumb [aria-current=page]').getByText('example.md',{exact:true}).waitFor()
    await second.getByRole('button',{name:'更多',exact:true}).click()
    const secondShare=second.getByRole('menuitemcheckbox',{name:'允许局域网查看此文档'})
    // Keep the other menu open: changes must not require close/reopen or a later focus event.
    await secondShare.and(second.locator('[aria-checked=true][aria-busy=false]')).waitFor()
    const timedPut=async (action,label)=>{
      const incoming=p.waitForResponse(r=>r.url().includes('/api/lan/')&&r.request().method()==='PUT')
      await action();const res=await incoming;await res.finished()
      console.log(label+' / real HTTP '+res.status()+': '+res.request().timing().responseEnd.toFixed(1)+' ms')
    }
    await more.click();await active(share,true);await timedPut(()=>share.click(),'remove inherited share');await active(share,false)
    await secondShare.and(second.locator('[aria-checked=false][aria-busy=false]')).waitFor()
    await second.close()
    assert.match(await readFile(cfg.lan.sharesFile,'utf8'),/example\.md/)
    await p.keyboard.press('Escape');await more.click();await active(share,false)
    if(out)await p.screenshot({path:path.join(out,'actual-http-owner-doc-off.png'),animations:'disabled'})
    await timedPut(()=>share.click(),'restore share');await active(share,true)
    await p.keyboard.press('Escape');await settings.click();await d.getByRole('tab',{name:'局域网与服务',exact:true}).click();await active(sw,false)
    await d.getByText(service.origin,{exact:true}).waitFor()
    if(out)await p.screenshot({path:path.join(out,'actual-http-owner-settings-off.png'),animations:'disabled'})
    await timedPut(()=>sw.click(),'attempt enable without a LAN adapter (rollback)');await d.getByRole('alert').getByText(/没有可用的本机私有/).waitFor()
    await d.getByRole('button',{name:'重新读取'}).click();await active(sw,false)
    await d.getByText(service.origin,{exact:true}).waitFor()
    assert.match(await readFile(cfg.lan.sharesFile,'utf8'),/enabled: false/)
    // Leave Settings open: background reconciliation notifies the owner without a
    // focus change, a dialog reopen, a polling GET, or an optimistic permission value.
    const yaml=await readFile(cfg.lan.sharesFile,'utf8');await writeFile(cfg.lan.sharesFile,yaml.replace('enabled: false','enabled: true'))
    await active(sw,true)
    await d.getByText(service.origin,{exact:true}).waitFor();await d.getByRole('alert').getByText(/已设为允许，但当前未开放/).waitFor()
    // Editing the policy in the other direction must also refresh a focused page.
    await writeFile(cfg.lan.sharesFile,yaml);await active(sw,false)
    await d.getByRole('alert').waitFor({state:'hidden'})
    await writeFile(cfg.lan.sharesFile,yaml.replace('enabled: false','enabled: true'));await active(sw,true)
    await timedPut(()=>sw.click(),'disable configured sharing');await active(sw,false);await d.getByRole('alert').waitFor({state:'hidden'})
    assert.match(await readFile(cfg.lan.sharesFile,'utf8'),/enabled: false/)
    await p.keyboard.press('Escape');assert.equal(await readFile(path.join(noteDir,'example.md'),'utf8'),fixture)
    console.log('PASS actual owner HTTP, inherited folder sharing/deny/restore, persisted state, absent NIC/off/retry')
  } finally {await ctx.close()}
} finally {try{await browser?.close()}finally{try{await service?.close()}finally{await rm(dir,{recursive:true,force:true})}}}
