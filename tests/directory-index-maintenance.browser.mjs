// Real Chrome, native file changes and the actual Settings update entry.
// No production directory, port or browser profile is used.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,writeFile,stat,rename,rm,utimes} from 'node:fs/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const tmp=await mkdtemp(path.join(tmpdir(),'localmd-index-maintenance-')),root=path.join(tmp,'notes'),group=path.join(root,'Group'),child=path.join(group,'Child'),independent=path.join(root,'Independent')
const sameName='Same-long-name-'+('abcdefghij'.repeat(3)),same=path.join(group,sameName),fresh=path.join(group,'New'),leaf=path.join(fresh,'Leaf')
let service,browser,releaseHeld
const checks=[],errors=[],requests=[],receipts=[]
const evidence=process.env.LOCALMD_INDEX_MAINTENANCE_EVIDENCE
const check=(name,data)=>checks.push({name,data})
const wait=async(fn,ms=16000)=>{const until=Date.now()+ms;let error;do{try{if(await fn())return}catch(e){error=e}await new Promise(r=>setTimeout(r,100))}while(Date.now()<until);throw error??Error('condition did not converge')}
const absent=async(file)=>!(await stat(file).catch(e=>{if(e.code==='ENOENT')return null;throw e}))
const disk=async(file)=>({bytes:await readFile(file),mtime:(await stat(file,{bigint:true})).mtimeNs})
const unchanged=async(file,before)=>{const after=await disk(file);assert.ok(before.bytes.equals(after.bytes),file+' bytes');assert.equal(after.mtime,before.mtime,file+' mtime')}
const marker=async(file)=>(await readFile(file,'utf8')).startsWith('<!-- localmd:directory-index-v1 ')
const endpoint='/api/library/directory-indexes/update'
try{
  if(evidence)await mkdir(evidence,{recursive:true})
  await mkdir(child,{recursive:true});await mkdir(independent)
  const original=path.join(group,'ordinary.md'),note=path.join(child,'note.md'),other=path.join(independent,'keep.md')
  for(const [file,text] of [[original,'# Document A\r\n'],[note,'# Nested note\n'],[other,'# Unmanaged\n']])await writeFile(file,text)
  await utimes(original,new Date(),new Date(Date.now()+5000))
  const baseline=await Promise.all([original,note,other].map(disk))
  const cfg=parse(await readFile('localmd.example.yaml','utf8'))
  cfg.server.port=await new Promise((ok,err)=>{const s=net.createServer().once('error',err);s.listen(0,'127.0.0.1',()=>{const x=s.address().port;s.close(()=>ok(x))})})
  assert.notEqual(cfg.server.port,17680)
  cfg.roots=[{id:'Fixture',path:root,access:'edit'}];cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false;cfg.save.mode='manual'
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'})
  const p=await ctx.newPage();p.setDefaultTimeout(9000)
  p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/'))requests.push({method:r.method(),pathname:new URL(r.url()).pathname})})
  let behavior='regular',failCatalog=false
  await p.route('**'+endpoint,async r=>{
    const reply=await r.fetch(),json=await reply.json()
    assert.equal(reply.status(),200);receipts.push(json)
    if(behavior==='hold')await new Promise(resolve=>releaseHeld=resolve)
    if(behavior==='lost'){failCatalog=true;await r.abort('connectionfailed');return}
    if(behavior==='catalog-failure')failCatalog=true
    await r.fulfill({response:reply})
  })
  await p.route('**/api/catalog',async r=>{if(failCatalog)await r.abort('connectionfailed');else await r.continue()})
  const dialog=p.getByRole('dialog',{name:'设置',exact:true}),tab=n=>dialog.getByRole('tab',{name:n,exact:true})
  const section=dialog.getByRole('region',{name:'目录索引',exact:true})
  const update=()=>section.getByRole('button',{name:/更新目录索引|正在更新|正在刷新|重试更新|正在生成/})
  const open=async()=>{const button=p.getByRole('button',{name:'设置',exact:true});if(await button.isVisible())await button.click();else{await p.getByRole('button',{name:'更多',exact:true}).click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}await tab('文档目录').click();await section.waitFor()}
  const close=async()=>{await dialog.getByRole('button',{name:'关闭对话框',exact:true}).click();await dialog.waitFor({state:'hidden'})}
  const summary=()=>section.locator('.settings-index-summary')
  const countPosts=()=>requests.filter(x=>x.method==='POST'&&x.pathname===endpoint).length
  const assertReceipt=async(result)=>{
    await summary().waitFor()
    const text=await summary().innerText(),f=result.failedCount-result.conflictCount
    for(const value of ['新增 '+result.createdCount,'更新 '+result.updatedCount,'跳过 '+result.skippedCount,'冲突 '+result.conflictCount,'失败 '+f])assert.ok(text.includes(value),text+' missing '+value)
    assert.equal(await summary().getAttribute('role'),result.complete?'status':'alert')
    await wait(async()=>!(await update().isDisabled()))
  }
  await p.goto(service.ticket());await p.frameLocator('iframe.lmd-editor').getByRole('heading',{name:'Document A',exact:true}).waitFor()
  await open();assert.ok((await section.innerText()).includes('未生成索引的独立目录不会创建文件'))
  await update().click();await wait(()=>receipts.length===1);await assertReceipt(receipts[0])
  assert.deepEqual([receipts[0].createdCount,receipts[0].updatedCount,receipts[0].skippedCount,receipts[0].failedCount],[0,0,0,0])
  assert.match(await summary().innerText(),/没有需要更新/);assert.ok(await absent(path.join(root,'notes.md'))&&await absent(path.join(group,'Group.md')))
  check('no managed tree: real Settings update is an exact no-op',receipts[0])
  await close()
  const tree=p.locator('aside.sidebar>.tree-body'),menu=p.getByRole('menu'),rootRow=tree.locator('[data-menu-folder="Fixture"]'),groupRow=tree.locator('[data-menu-folder="Fixture/Group"]')
  await rootRow.waitFor();if(await rootRow.getAttribute('aria-expanded')==='false')await rootRow.click()
  await groupRow.waitFor();await groupRow.click({button:'right'})
  const generated=p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/library/directory-page')
  await menu.getByRole('menuitem',{name:/生成目录索引/}).click();const generation=await generated;assert.equal(generation.status(),200)
  await wait(async()=>await marker(path.join(group,'Group.md'))&&await marker(path.join(child,'Child.md')))
  // Newly discovered subdirectories remain unmaterialized until the user
  // explicitly updates an existing managed tree.
  await mkdir(leaf,{recursive:true});await mkdir(same)
  const freshDoc=path.join(leaf,'new.md'),collision=path.join(same,sameName+'.md'),tampered=path.join(child,'Child.md')
  await writeFile(freshDoc,'# New source\r\n');await writeFile(collision,'# Ordinary collision: preserve me\n')
  const childIndexBefore=await readFile(tampered)
  await writeFile(tampered,Buffer.concat([childIndexBefore,Buffer.from('\nExternal edit, do not replace.\n')]))
  const protectedBefore=[await disk(freshDoc),await disk(collision),await disk(tampered)]
  assert.ok(await absent(path.join(fresh,'New.md'))&&await absent(path.join(leaf,'Leaf.md'))&&await absent(path.join(independent,'Independent.md')))
  await open();behavior='hold'
  const press=await update().boundingBox();await p.mouse.dblclick(press.x+press.width/2,press.y+press.height/2)
  await wait(()=>receipts.length===2&&typeof releaseHeld==='function')
  assert.equal(countPosts(),2);assert.ok(await update().isDisabled())
  await tab('外观').click();await dialog.getByRole('heading',{name:'外观',exact:true}).waitFor();await tab('文档目录').click()
  assert.ok(await update().isDisabled());await close()
  const independentRow=tree.locator('[data-menu-folder="Fixture/Independent"]')
  await independentRow.click({button:'right'});assert.ok(await menu.getByRole('menuitem',{name:'正在更新目录索引…',exact:true}).isDisabled());await p.keyboard.press('Escape')
  await open();assert.ok(await update().isDisabled())
  behavior='regular';releaseHeld();releaseHeld=undefined
  const partial=receipts[1];await assertReceipt(partial)
  assert.equal(partial.createdCount,2);assert.equal(partial.conflictCount,2);assert.equal(partial.failedCount,2);assert.equal(partial.complete,false)
  assert.ok(await marker(path.join(fresh,'New.md'))&&await marker(path.join(leaf,'Leaf.md'))&&await absent(path.join(independent,'Independent.md'))&&await absent(path.join(root,'notes.md')))
  assert.match(await readFile(path.join(group,'Group.md'),'utf8'),/\]\(\.\/New\/New\.md\)/)
  assert.match(await readFile(path.join(fresh,'New.md'),'utf8'),/\]\(\.\/Leaf\/Leaf\.md\)/)
  await unchanged(freshDoc,protectedBefore[0]);await unchanged(collision,protectedBefore[1]);await unchanged(tampered,protectedBefore[2])
  await section.locator('details summary').click();const failures=await section.locator('.settings-index-failures li').allTextContents()
  assert.equal(failures.length,2);assert.ok(failures.some(t=>t.includes(sameName))&&failures.some(t=>t.includes('Child')))
  if(evidence)await p.screenshot({path:path.join(evidence,'settings-index-partial-1440.png'),animations:'disabled'})
  check('partial real update: child-before-parent files, collision/tamper untouched, double-click and cross-entry blocked, state survives close',partial)
  await p.setViewportSize({width:390,height:844});await p.emulateMedia({colorScheme:'dark'})
  assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.querySelector('.settings-content:not([hidden])').scrollWidth<=d.querySelector('.settings-content:not([hidden])').clientWidth+1))
  assert.ok(await section.evaluate(e=>e.scrollWidth<=e.clientWidth+1));if(evidence)await p.screenshot({path:path.join(evidence,'settings-index-partial-390.png'),animations:'disabled'});await p.setViewportSize({width:1440,height:900})
  check('narrow viewport, expanded failure details and long path wrap')
  // Lost HTTP response after a new child was actually committed. The automatic
  // GET also fails; retrying that GET must never replay the mutation.
  const lostFolder=path.join(group,'Lost');await mkdir(lostFolder);await writeFile(path.join(lostFolder,'source.md'),'# lost-reply fixture\n')
  await wait(async()=>{const response=await p.request.get(service.origin+'/api/catalog');const catalog=await response.json();return catalog.folders.some(f=>f.path==='Group/Lost')})
  behavior='lost';await update().click();await wait(()=>receipts.length===3)
  await section.getByRole('alert').filter({hasText:'更新结果未确认'}).waitFor()
  assert.equal(countPosts(),3);assert.equal(await summary().count(),0);assert.ok(await marker(path.join(lostFolder,'Lost.md')))
  await section.getByRole('alert').filter({hasText:'目录显示也尚未刷新'}).waitFor()
  await section.getByRole('button',{name:'重试刷新目录'}).waitFor();failCatalog=false;behavior='regular'
  await section.getByRole('button',{name:'重试刷新目录'}).click();await section.getByRole('button',{name:'重试刷新目录'}).waitFor({state:'detached'})
  await wait(async()=>!(await update().isDisabled()))
  assert.equal(countPosts(),3);assert.equal(await summary().count(),0)
  assert.ok(await section.getByRole('alert').filter({hasText:'更新结果未确认'}).isVisible())
  check('actual committed mutation reply lost: attempted catalogue GET, retry-only GET restores view without inventing a receipt')
  await writeFile(tampered,childIndexBefore)
  const moved=path.join(same,'ordinary-kept.md');await rename(collision,moved)
  behavior='catalog-failure';await update().click();await wait(()=>receipts.length===4)
  const after=receipts[3];await assertReceipt(after);assert.equal(after.complete,true);assert.equal(after.failedCount,0)
  await section.getByRole('button',{name:'重试刷新目录'}).waitFor()
  const posts=countPosts();failCatalog=false;behavior='regular'
  await section.getByRole('button',{name:'重试刷新目录'}).click();await section.getByRole('button',{name:'重试刷新目录'}).waitFor({state:'detached'})
  await wait(async()=>!(await update().isDisabled()));assert.equal(countPosts(),posts)
  assert.ok(await marker(collision)&&await absent(path.join(independent,'Independent.md')))
  await unchanged(moved,protectedBefore[1]);await unchanged(original,baseline[0]);await unchanged(note,baseline[1]);await unchanged(other,baseline[2]);await unchanged(freshDoc,protectedBefore[0])
  assert.equal(requests.filter(r=>r.method==='PUT'&&r.pathname.endsWith('/content')).length,0)
  assert.deepEqual(errors,[])
  check('resolved conflicts: explicit retry completes, failed catalog reload retries only GET, ordinary originals bytes/mtime preserved',after)
  await close();await ctx.close()
  console.log(JSON.stringify({passed:checks.length,checks,requests:countPosts(),errors},null,2))
}finally{releaseHeld?.();await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:4,retryDelay:100})}
