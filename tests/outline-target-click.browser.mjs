// Outline click acceptance: real application, actual viewport and target, no user data.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {pathToFileURL} from 'node:url'
const repo=path.resolve(process.env.LOCALMD_STAGED_ROOT||process.cwd());process.chdir(repo)
const load=n=>import(pathToFileURL(path.join(repo,n)).href)
const {chromium}=await load('node_modules/playwright/index.mjs'),{loadConfig}=await load('dist/server/config.js'),{createServer}=await load('dist/server/server.js')
const tmpRoot=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(tmpRoot,'LocalMD-outline-target-')),notes=path.join(tmp,'notes'),out=process.env.LOCALMD_OUTLINE_TARGET_EVIDENCE
const q=String.fromCharCode(96),fold=q+'lmd:toggle'+q
const pad=(name,n=27)=>Array.from({length:n},(_,i)=>name+' '+i+'：保持真实正文布局。').join('\n\n')
const documentText=['# Outline test',pad('Start'),'## Repeated {first-id}','First duplicate payload.',pad('First duplicate'),'## 中间标题 Mixed title','Middle payload.',pad('Middle'),
 '## Repeated {second-id}','Second duplicate payload.',pad('Second duplicate'),
 '- '+fold+' Outer fold\n\n  - '+fold+' Inner fold\n\n    ### Nested hidden title {folded-id}\n\n    Hidden heading payload.\n\n    Internal filler paragraph.',
 pad('After fold'),'### Late section','Late payload.',pad('Late',35),
 ...Array.from({length:19},(_,i)=>'## Section '+i+'\n\n'+pad('Section '+i,7)),
 '## Final section','Last payload.',pad('End',12)].join('\n\n')+'\n'
const sentinel='# Neighbor\n\nNeighbor stays unchanged.\n'
const raceText=['# Race root','Race input marker.',pad('Race root filler',35),'## Race target','Race target payload.',pad('Race target filler',35),'## Race other','Other payload.',pad('Race end filler',20),'## Race duplicate {race-first}','First race duplicate.',pad('Race duplicate filler',26),'## Race duplicate {race-second}','Second race duplicate.',pad('Race trailing filler',28)].join('\n\n')+'\n'
const bytes=s=>Buffer.from('\uFEFF'+s.replaceAll('\n','\r\n'))
const report={repo,port:null,chrome:null,groups:[],failures:[],errors:[],external:[],writes:[],cleanup:null}
let service,browser,ctx,p,port
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const until=async(fn,label,t=5000)=>{const start=Date.now();let result;do{result=await fn();if(result)return result;await wait(45)}while(Date.now()-start<t);throw Error(label)}
try{
 await fs.mkdir(notes);if(out)await fs.mkdir(out,{recursive:true})
 const file=path.join(notes,'outline.md'),neighbor=path.join(notes,'neighbor.md')
 await fs.writeFile(file,bytes(documentText));await fs.writeFile(neighbor,bytes(sentinel))
 const raceFile=path.join(notes,'race.md');await fs.writeFile(raceFile,bytes(raceText))
 const rt=(await fs.stat(raceFile,{bigint:true})).mtimeNs
 const mt=(await fs.stat(file,{bigint:true})).mtimeNs,nt=(await fs.stat(neighbor,{bigint:true})).mtimeNs
 const cfg=loadConfig(path.join(repo,'localmd.example.yaml'));cfg.roots=[{id:'qa',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.logging.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg';cfg.save.mode='manual'
 port=await new Promise((r,j)=>{const s=net.createServer().once('error',j).listen(0,'127.0.0.1',()=>{const v=s.address().port;s.close(()=>r(v))})});assert.notEqual(port,17680);cfg.server.port=port;report.port=port
 service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
 browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1440,height:900}});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{
   if(window===top)return
   window.__qaOutlineClicks=[]
   window.addEventListener('click',e=>{const b=e.target instanceof Element?e.target.closest('#lmd-outline nav button'):null;if(e.isTrusted&&b)window.__qaOutlineClicks.push({name:b.textContent,index:Array.from(b.parentElement.children).indexOf(b),at:performance.now()})},true)
 })
 p=await ctx.newPage();p.setDefaultTimeout(8000);p.on('pageerror',e=>report.errors.push(e.message));p.on('response',r=>{if(r.request().method()==='PUT'&&r.url().endsWith('/content'))report.writes.push({status:r.status(),path:r.url()})})
 const fr=p.frameLocator('iframe.lmd-editor'),html=fr.locator('html'),outline=fr.locator('#lmd-outline'),rail=fr.locator('#lmd-outline-rail'),rows=outline.locator('nav button')
 const b=n=>p.getByRole('button',{name:n,exact:true}),pane=(m,reading=false)=>fr.locator(reading||m==='sv'?'.vditor-preview > .vditor-reset:visible':'.vditor-'+m+' > .vditor-reset:visible')
 const title=(m,reading,name,n=0)=>pane(m,reading).locator('h1,h2,h3,h4,h5,h6').filter({hasText:name}).nth(n)
 const measure=loc=>loc.evaluate(h=>{const pane=h.closest('.vditor-reset'),root=h.closest('.vditor-content'),scroller=pane?.closest('.vditor-preview')??pane,r=h.getBoundingClientRect(),b=scroller?.getBoundingClientRect(),view=root?.getBoundingClientRect();return {connected:h.isConnected,tag:h.tagName,id:h.getAttribute('data-id')??h.getAttribute('data-lmd-heading-id')??h.querySelector('[data-type=heading-id]')?.textContent,top:r.top,bottom:r.bottom,height:r.height,viewTop:Math.max(0,b?.top??0,view?.top??0),viewBottom:Math.min(innerHeight,b?.bottom??innerHeight,view?.bottom??innerHeight),scroll:scroller?.scrollTop??null,scrollHeight:scroller?.scrollHeight??null,visible:r.height>0&&r.top>=Math.max(0,b?.top??0,view?.top??0)-2&&r.bottom<=Math.min(innerHeight,b?.bottom??innerHeight,view?.bottom??innerHeight)+2}})
 const menu=async(name)=>{await b('更多').click();await p.getByRole('menuitemcheckbox',{name,exact:true}).click()}
 const open=async(method)=>{if(await outline.isVisible())return;if(method==='rail'&&await rail.isVisible())await rail.click();else await menu('文档大纲');await outline.waitFor();await rows.first().waitFor()}
 const close=async()=>{if(await outline.isVisible()){await p.keyboard.press('Escape');await outline.waitFor({state:'hidden'})}}
 const mode=async m=>{await close();await b({wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}[m]).click();await fr.locator('html[data-mode='+m+']').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await pane(m).locator('h1').first().waitFor({state:'attached'})}
 const snap=async label=>{if(out)await p.screenshot({path:path.join(out,label.replace(/[^a-zA-Z0-9_-]/g,'_')+'.png'),animations:'disabled'})}
 const check=async(label,fn)=>{try{const details=await fn();report.groups.push({label,details});console.log('PASS',label);await snap('pass-'+label)}catch(e){report.failures.push({label,message:e.message});console.error('FAIL',label,e.message);await snap('failure-'+label);await close().catch(()=>{})}}
 const jump=async(m,reading,name,n=0,method='rail',nearBottom=false,keyboard=false)=>{
   await open(method)
   const row=outline.getByRole('button',{name,exact:true}).nth(n),target=title(m,reading,name,n)
   await row.waitFor();await target.waitFor({state:'attached'})
   const before=await measure(target)
   const begin=Date.now()
   if(keyboard){await row.focus();await p.keyboard.press('Enter')}else await row.click()
   let result
   try{
    await until(async()=>{result=await measure(target);return result.visible},'target remained outside viewport after actual outline click')
    await wait(220);result=await measure(target)
    assert.ok(result.visible,'target lost view after delayed browser scroll/preview update')
    if(!nearBottom)assert.ok(result.top-result.viewTop<=75,'correct target should be near visible pane top, actual '+JSON.stringify(result))
    assert.ok(await outline.isVisible(),'inside click preserves outline')
    const aria=await row.getAttribute('aria-current')
    return {before,result,aria,ms:Date.now()-begin,sourceScroll:m==='sv'&&!reading?await fr.locator('textarea.vditor-sv').evaluate(e=>e.scrollTop):undefined}
   }catch(e){const state=await outline.evaluate(el=>({rows:Array.from(el.querySelectorAll('nav button')).map(x=>({text:x.textContent,aria:x.getAttribute('aria-current')})),active:document.activeElement?.textContent?.slice(0,80)}));throw Error(e.message+' '+JSON.stringify({before,result,state}))}
 }
 await p.goto(service.ticket());await p.getByRole('combobox',{name:'搜索文件',exact:true}).waitFor()
 await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件',exact:true}).fill('outline.md');await p.getByRole('option').filter({hasText:'outline.md'}).click();await p.waitForFunction(()=>document.title==='outline');await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 for(const m of ['wysiwyg','ir','sv','reader']){
  const reading=m==='reader',real=reading?'sv':m
  if(reading){await close();await menu('阅读模式');await fr.locator('html[data-reading=yes]').waitFor({state:'attached'});await pane(real,true).locator('h1').first().waitFor({state:'attached'})}
  else await mode(real)
  const method=m==='ir'?'menu':'rail'
  await check(m+'-middle',()=>jump(real,reading,'中间标题 Mixed title',0,method))
  await check(m+'-repeat-second',async()=>{const r=await jump(real,reading,'Repeated',1,method);assert.equal(r.result.id?.replace(/[{} ]/g,''),'second-id');assert.equal((await measure(title(real,reading,'Repeated',0))).visible,false);return r})
  await check(m+'-back-first',async()=>{const r=await jump(real,reading,'Repeated',0,method,false,true);assert.equal(r.result.id?.replace(/[{} ]/g,''),'first-id');return r})
  await check(m+'-folded',async()=>{
    await close()
    const outer=fr.getByRole('button',{name:'折叠：Outer fold',exact:true}),inner=fr.getByRole('button',{name:'折叠：Inner fold',exact:true})
    // Use actual fold controls, nested first, then outer. Outline click
    // must reveal both closed containers and the correct authored heading.
    const descendants=pane(real,reading).locator('li[data-lmd-fold]').filter({hasText:'Inner fold'})
    await descendants.last().scrollIntoViewIfNeeded()
    await inner.waitFor();await inner.click();assert.equal(await descendants.last().getAttribute('data-lmd-fold'),'closed')
    await descendants.first().scrollIntoViewIfNeeded()
    await outer.waitFor();await outer.click();assert.equal(await descendants.first().getAttribute('data-lmd-fold'),'closed')
    const hidden=title(real,reading,'Nested hidden title')
    await hidden.waitFor({state:'attached'})
    assert.equal((await measure(hidden)).height,0,'nested heading must really be collapsed before the outline click')
    const r=await jump(real,reading,'Nested hidden title',0,method)
    assert.equal(r.result.id?.replace(/[{} ]/g,''),'folded-id')
    assert.equal(await descendants.first().getAttribute('data-lmd-fold'),'open')
    assert.equal(await descendants.last().getAttribute('data-lmd-fold'),'open')
    return r
  })
  await check(m+'-late-and-close',async()=>{const r=await jump(real,reading,'Late section',0,method);await close();await open(method);const second=await jump(real,reading,'Section 15',0,method);return {r,second}})
  if(reading){await close();await b('退出阅读模式').click();await fr.locator('html[data-reading=yes]').waitFor({state:'detached'})}
 }
 await mode('wysiwyg')
 await check('desktop-sidebar-resize',async()=>{
  await close();const sep=p.getByRole('separator',{name:'调整侧栏宽度'});await sep.waitFor();const rect=await sep.boundingBox(),before=Number(await sep.getAttribute('aria-valuenow'))
  await p.mouse.move(rect.x+rect.width/2,rect.y+80);await p.mouse.down();try{await p.mouse.move(rect.x+rect.width/2+78,rect.y+80,{steps:7})}finally{await p.mouse.up()}
  const after=Number(await sep.getAttribute('aria-valuenow'));assert.ok(after>before)
  const result=await jump('wysiwyg',false,'中间标题 Mixed title',0,'menu');return {before,after,result}
 })
 await check('narrow-desktop',async()=>{await close();await p.setViewportSize({width:1024,height:768});return jump('wysiwyg',false,'Section 12',0,'menu')})
 await check('mobile-narrow',async()=>{await close();await p.setViewportSize({width:390,height:844});return jump('wysiwyg',false,'Section 16',0,'menu')})
 // Observe a real recent workflow: global title level replaces heading
 // wrappers; now immediately click the existing outline. The user-visible
 // title stays the same and the correct live target must still scroll.
 await close();await p.setViewportSize({width:1440,height:900})
 await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件',exact:true}).fill('race.md');await p.getByRole('option').filter({hasText:'race.md'}).click();await p.waitForFunction(()=>document.title==='race');await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const expand=fr.getByRole('button',{name:'展开标题级别菜单',exact:true}),headMenu=fr.locator('#lmd-heading-levels')
 for(const m of ['wysiwyg','ir']){
   await mode(m)
   await check(m+'-immediate-bulk-outline',async()=>{
     await title(m,false,'Race root').click();await open('rail')
     const targetRow=outline.getByRole('button',{name:'Race target',exact:true}),target=title(m,false,'Race target')
     await targetRow.waitFor();await target.waitFor({state:'attached'})
     const before=await measure(target);assert.equal(before.visible,false)
     const r=await rail.boundingBox(),t=await targetRow.boundingBox();assert.ok(r&&t)
     await close();await title(m,false,'Race root').click();await expand.click()
     const action=headMenu.locator('button[data-lmd-heading-action=demote]')
     await action.click()
     // No waitForTimeout or synthetic DOM mutation. Two actual pointer
     // clicks use the previously visible rail/row locations, before debounce.
     await p.mouse.click(r.x+r.width/2,r.y+r.height/2)
     await p.mouse.click(t.x+t.width/2,t.y+t.height/2)
     let result
     await wait(450)
     const clicked=await html.evaluate(()=>window.__qaOutlineClicks.at(-1))
     const actual=await target.evaluate(e=>e.tagName);assert.equal(actual,'H3','real global heading change was applied')
     assert.equal(clicked?.name,'Race target','real trusted outline target activated')
     await until(async()=>{result=await measure(target);return result.visible},'bulk change clicked outline but correct target is still outside viewport '+JSON.stringify({before,clicked,actual}))
     return {before,result,clicked,actual}
   })
   // Restore original levels without writing the disk; this also exercises
   // natural outline selection after reset. Explicit source comparison below.
   await close()
   await title(m,false,'Race root').click();await expand.click();await headMenu.locator('button[data-lmd-heading-action=reset]').click()
   await until(()=>title(m,false,'Race root').evaluate(e=>e.tagName==='H1'),'reset preserved original level')
   await check(m+'-immediate-bulk-duplicate-id',async()=>{
     await title(m,false,'Race root').click();await open('rail')
     const targetRow=outline.getByRole('button',{name:'Race duplicate',exact:true}).nth(1),target=title(m,false,'Race duplicate',1),first=title(m,false,'Race duplicate',0)
     await targetRow.waitFor();const r=await rail.boundingBox(),t=await targetRow.boundingBox()
     const index=await targetRow.evaluate(e=>Array.from(e.parentElement.children).indexOf(e))
     const count=await html.evaluate(()=>window.__qaOutlineClicks.length)
     await close();await title(m,false,'Race root').click();await expand.click();await headMenu.locator('button[data-lmd-heading-action=demote]').click()
     await p.mouse.click(r.x+r.width/2,r.y+r.height/2);await p.mouse.click(t.x+t.width/2,t.y+t.height/2)
     await wait(450)
     const clicked=await html.evaluate(()=>window.__qaOutlineClicks.at(-1))
     assert.equal(await html.evaluate(()=>window.__qaOutlineClicks.length),count+1)
     assert.equal(clicked?.name,'Race duplicate');assert.equal(clicked?.index,index)
     let result;await until(async()=>{result=await measure(target);return result.visible},'correct duplicate title still outside viewport')
     assert.equal(result.id?.replace(/[{} ]/g,''),'race-second')
     assert.equal((await measure(first)).visible,false,'must not silently jump the other same-name heading')
     return {result,clicked}
   })
   await close();await title(m,false,'Race root').click();await expand.click();await headMenu.locator('button[data-lmd-heading-action=reset]').click()
   await until(()=>title(m,false,'Race root').evaluate(e=>e.tagName==='H1'),'second reset preserved original level')
 }
 await mode('sv')
 await check('split-immediate-preview-outline',async()=>{
   const area=fr.locator('textarea.vditor-sv:visible')
   await area.click();await p.keyboard.press('Control+Home');await open('rail')
   const targetRow=outline.getByRole('button',{name:'Race target',exact:true}),target=title('sv',false,'Race target')
   const r=await rail.boundingBox(),t=await targetRow.boundingBox();assert.ok(r&&t)
   await close();await area.click();await p.keyboard.press('Control+Home');await p.keyboard.press('ArrowDown');await p.keyboard.press('ArrowDown');await p.keyboard.press('End')
   await p.keyboard.insertText(' one')
   await p.mouse.click(r.x+r.width/2,r.y+r.height/2);await p.mouse.click(t.x+t.width/2,t.y+t.height/2)
   await wait(500);const clicked=await html.evaluate(()=>window.__qaOutlineClicks.at(-1));assert.equal(clicked?.name,'Race target')
   let result;await until(async()=>{result=await measure(target);return result.visible},'split preview re-render discarded a trusted jump '+JSON.stringify({clicked,result}))
   return {result,clicked}
 })
 await close();await fr.locator('textarea.vditor-sv:visible').focus();await p.keyboard.press('Control+z')
 await until(async()=>await fr.locator('textarea.vditor-sv:visible').inputValue()===raceText,'undo exact race text')
 assert.deepEqual(await fs.readFile(raceFile),bytes(raceText));assert.equal((await fs.stat(raceFile,{bigint:true})).mtimeNs,rt)
 assert.deepEqual(await fs.readFile(file),bytes(documentText));assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mt)
 assert.deepEqual(await fs.readFile(neighbor),bytes(sentinel));assert.equal((await fs.stat(neighbor,{bigint:true})).mtimeNs,nt)
 assert.deepEqual(report.writes,[]);assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
 assert.deepEqual(report.failures,[])
}finally{
 await ctx?.close();await browser?.close();await service?.close()
 const dir=await fs.realpath(tmp);assert.equal(path.dirname(dir),tmpRoot);assert.ok(path.basename(dir).startsWith('LocalMD-outline-target-'));await fs.rm(dir,{recursive:true,force:true,maxRetries:3})
 report.cleanup={closed:true,fixtureRemoved:true};if(out)await fs.writeFile(path.join(out,'outline-target-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({groups:report.groups.length,failures:report.failures.length,port,cleanup:report.cleanup}))
}
