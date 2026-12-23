// Real Chrome and a throwaway LocalMD service. Never opens the owner's notes or browser profile.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { createServer } from '../dist/server/server.js'
import { loadConfig } from '../dist/server/config.js'
import { createVisitorRoutes } from '../dist/server/lan-server.js'
import { LanPolicy } from '../dist/server/lan-policy.js'
import { Storage } from '../dist/server/storage.js'

const work=await mkdtemp(path.join(tmpdir(),'LocalMD-conversion-pref-'))
const notes=path.join(work,'edit'),readonly=path.join(work,'read'),shots=process.env.LOCALMD_CONVERSION_SHOTS
const cfg=loadConfig('localmd.example.yaml')
cfg.roots=[{id:'edit',path:notes,access:'edit'},{id:'read',path:readonly,access:'read'}]
cfg.storage.stateDir=path.join(work,'state');cfg.storage.imageDir=path.join(work,'images')
cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.scan.settleMs=110
cfg.save={...cfg.save,mode:'manual',draftDelayMs:700,draftMaxWaitMs:1500,idleMs:950}
cfg.lan.sharesFile=path.join(work,'fixture-shares.yaml')
const fence=String.fromCharCode(96).repeat(3)
const fixtures={}
function sample(name,{root=notes,text}={}){
  const body='原始正文 '+name+'。'
  const original=text??('# '+name+'\n\n~~~text\n保留示例内容\n~~~\n\n'+body+'\n')
  return fixtures[name]={name,body,original,file:path.join(root,name+'.md')}
}
const defaultDoc=sample('默认保护'),allowed=sample('开启后新文档'),manual=sample('单次允许'),conflict=sample('外部冲突')
const whitespace=sample('空白格式',{text:'# 空白格式\n\n- [ ]  保留任务标记双空格\n\n \n'})
const viewOnly=sample('只读根目录',{root:readonly}),auto=sample('自动保存'),later=sample('关闭后新文档')
const tableA='|X|Y|\n|---|---|\n|1|2|',tableB='| X | Y |\n| --- | --- |\n| 1 | 2 |'
const wrap=t=>'Repeated left.\n\n'+t+'\n\nRepeated right.'
const ambiguous=sample('相似表格',{text:'# 相似表格\n\n'+wrap(tableA)+'\n\n'+wrap(tableB)+'\n'})
const bytes=s=>Buffer.from('\uFEFF'+s.replaceAll('\n','\r\n'))
const edits=[],errors=[],external=[],record=[]
let service,visitor,storage,browser,ctx,page,port,guestPort,origin
const bind=async(p=0)=>{
  const probe=net.createServer()
  await new Promise((ok,no)=>probe.once('error',no).listen(p,'127.0.0.1',ok))
  const value=probe.address().port
  await new Promise((ok,no)=>probe.close(error=>error?no(error):ok()))
  return value
}
const mark=s=>{record.push(s);console.log('PASS '+s)}
const frame=()=>page.frameLocator('iframe.lmd-editor')
const guard=()=>frame().locator('#guard')
const live=()=>frame().locator('#editor:not(.locked)').waitFor({state:'visible'})
const pane=(mode='wysiwyg')=>frame().locator('.vditor-'+mode+' > .vditor-reset:visible')
const raw=()=>frame().locator('textarea.vditor-sv:visible')
const switchMode=async(title)=>{await page.getByRole('button',{name:title,exact:true}).click()}
const expectDisk=async(d,text=d.original,originalTime=true)=>{
  assert.deepEqual(await readFile(d.file),bytes(text),d.name+': exact BOM/CRLF bytes')
  if(originalTime)assert.equal((await stat(d.file,{bigint:true})).mtimeNs,d.mtime,d.name+': mtime')
}
const cleanRequests=i=>assert.deepEqual(edits.slice(i),[],'viewing or changing preferences wrote to a document')
const json=async path=>await page.evaluate(async p=>{
  const res=await fetch(p,{cache:'no-store'})
  if(!res.ok)throw Error('GET '+p+' = '+res.status)
  return res.json()
},path)
const id=()=>new URL(page.url()).searchParams.get('doc')
const current=()=>json('/api/docs/'+id())
const assertClean=async d=>{await expectDisk(d);assert.deepEqual((await current()).drafts,[])}
const shot=async name=>{if(shots)await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'})}
const start=async()=>{
  service=await createServer(cfg)
  await service.app.listen({port,host:'127.0.0.1'})
  page=await ctx.newPage()
  page.setDefaultTimeout(8500)
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(service.ticket())
  await page.getByRole('button',{name:'设置',exact:true}).first().waitFor()
}
const stop=async()=>{
  await page?.close();page=undefined
  if(service){await service.close();service=undefined;assert.equal(await bind(port),port)}
}
const settings=async()=>{
  await page.getByRole('button',{name:'设置',exact:true}).first().click()
  const dialog=page.getByRole('dialog',{name:'设置',exact:true})
  await dialog.waitFor()
  await dialog.getByRole('tab',{name:'编辑与保存',exact:true}).click()
  const control=dialog.getByRole('switch',{name:'默认允许 Markdown 格式转换',exact:true})
  await control.waitFor()
  return {control,dialog}
}
const toggle=async(initial,final)=>{
  const {control,dialog}=await settings()
  assert.equal(await control.getAttribute('aria-checked'),String(initial))
  assert.match(await dialog.getByText(/只影响新打开的文档/).innerText(),/需重新打开/)
  if(initial!==final){await control.focus();await page.keyboard.press('Space');assert.equal(await control.getAttribute('aria-checked'),String(final))}
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
}
const open=async d=>{
  if(await page.getByRole('button',{name:'退出阅读模式',exact:true}).isVisible())await page.getByRole('button',{name:'退出阅读模式',exact:true}).click()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox').first().fill(d.name+'.md')
  await page.getByRole('option').filter({hasText:d.name+'.md'}).first().click()
  await page.waitForFunction(title=>document.title===title,d.name)
  await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
}
const place=async(d,mode='wysiwyg')=>{
  await pane(mode).getByText(d.body,{exact:true}).last().click()
  await page.keyboard.press('End')
}
const waitWrite=(kind='content')=>page.waitForResponse(r=>new URL(r.url()).pathname.includes('/'+kind)&&r.request().method()==='PUT'&&r.ok())
const change=async(d,s,mode)=>{await place(d,mode);await page.keyboard.insertText(s)}
const save=async()=>{const write=waitWrite();await page.keyboard.press('Control+s');await write}
const normalized=(d,edit='')=>d.original.replaceAll('~~~',fence).replace(d.body,d.body+edit)
try{
  await mkdir(notes);await mkdir(readonly);if(shots)await mkdir(shots,{recursive:true})
  for(const d of Object.values(fixtures)){await writeFile(d.file,bytes(d.original));d.mtime=(await stat(d.file,{bigint:true})).mtimeNs}
  await writeFile(cfg.lan.sharesFile,JSON.stringify({version:1,enabled:true,files:[{root:'edit',path:defaultDoc.name+'.md'}],folders:[],excludeFiles:[]}))
  port=cfg.server.port=await bind();assert.notEqual(port,17680)
  origin='http://127.0.0.1:'+port
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
  ctx=await browser.newContext({viewport:{width:1280,height:800},serviceWorkers:'block',colorScheme:'light'})
  await ctx.addInitScript(()=>{if(window===top)try{localStorage.setItem('localmd.ui.startup','"blank"')}catch{}})
  await ctx.route('**/*',r=>{
    const u=new URL(r.request().url())
    if(!/^https?:$/.test(u.protocol) || u.origin===origin || (guestPort && u.origin==='http://127.0.0.1:'+guestPort))return r.continue()
    external.push(u.origin);return r.abort()
  })
  ctx.on('request',rq=>{
    const u=new URL(rq.url())
    if(/\/api\/(?:visitor\/)?docs\/[^/]+\/(?:content|restore|drafts(?:\/[^/]+)?)$/.test(u.pathname)&&rq.method()!=='GET')
      edits.push({method:rq.method(),path:u.pathname})
  })
  await start()
  await toggle(false,false)
  await open(defaultDoc)
  await guard().waitFor({state:'visible'})
  assert.match(await guard().locator('summary').innerText(),/已保护原文/)
  const untouched=edits.length
  await shot('01-default-protected')
  await switchMode('分屏预览')
  assert.equal(await raw().inputValue(),defaultDoc.original)
  await raw().click();await page.keyboard.press('Control+s')
  await switchMode('所见即所得');await guard().waitFor({state:'visible'})
  await toggle(false,true)
  await guard().waitFor({state:'visible'})
  await switchMode('分屏预览');assert.equal(await raw().inputValue(),defaultDoc.original)
  await switchMode('所见即所得');await guard().waitFor({state:'visible'})
  cleanRequests(untouched);await assertClean(defaultDoc)
  mark('default protection, exact split source, existing active tab and mode retention')

  await open(allowed);await live();assert.equal(await guard().isVisible(),false)
  await shot('03-open-with-conversion-preference')
  const allowedId=id()
  await page.locator('iframe.lmd-editor').evaluate(el=>el.contentWindow.postMessage({
    type:'state',mode:'sv',readOnly:false,allowMarkdownConversion:true,value:'Unauthenticated window message'
  },'*'))
  await place(allowed);await page.keyboard.press('Control+s')
  await toggle(true,true)
  await switchMode('即时渲染');await live();assert.equal(await guard().isVisible(),false)
  await place(allowed,'ir');await page.keyboard.press('Control+s')
  await switchMode('分屏预览');assert.equal(await raw().inputValue(),allowed.original)
  await switchMode('所见即所得');await live()
  await open(defaultDoc);await guard().waitFor({state:'visible'})
  await open(allowed);await live();assert.equal(id(),allowedId)
  await page.waitForTimeout(1600)
  assert.equal(await guard().isVisible(),false);cleanRequests(untouched);await assertClean(allowed)
  mark('newly opened preference, old/revisited tabs, real blur/save/mode/no edit, untrusted window message ignored')

  await open(whitespace);await live();assert.equal(await guard().isVisible(),false)
  await switchMode('分屏预览');assert.equal(await raw().inputValue(),whitespace.original)
  cleanRequests(untouched);await assertClean(whitespace)
  mark('authored whitespace and original bytes preserved')

  await open(allowed);await live()
  const preUndo=edits.length
  await change(allowed,' 即将撤销')
  await pane().getByText(/即将撤销/).waitFor()
  await page.waitForTimeout(160)
  await page.keyboard.press('Control+z')
  await pane().getByText(allowed.body,{exact:true}).last().waitFor()
  await page.keyboard.press('Control+s')
  await switchMode('分屏预览');assert.equal(await raw().inputValue(),allowed.original)
  await page.waitForTimeout(1600)
  assert.deepEqual(edits.slice(preUndo).filter(x=>x.method==='PUT'),[],'Undo to opening preview must not create a draft or write the normalized file')
  await assertClean(allowed);await switchMode('所见即所得');await live()
  const draft=waitWrite('drafts')
  await change(allowed,' 保存后的编辑')
  await draft;await expectDisk(allowed)
  const pending=await current()
  assert.equal(pending.drafts.length,1);assert.equal(pending.drafts[0].text,normalized(allowed,' 保存后的编辑'))
  assert.equal(pending.drafts[0].baseText,allowed.original)
  await save();await expectDisk(allowed,normalized(allowed,' 保存后的编辑'),false)
  const versions=await json('/api/docs/'+allowedId+'/history')
  assert.equal((await json('/api/docs/'+allowedId+'/history/'+versions[0].version)).text,allowed.original)
  mark('real Undo maps back to opening bytes and remains clean; actual edit drafts and saves with original history')

  await open(ambiguous);await live()
  await pane().locator('table').evaluateAll(nodes=>nodes.forEach(node=>node.replaceWith(node.cloneNode(true))))
  await pane().locator('table td').first().click()
  const riskStart=edits.length
  await frame().locator('.vditor-panel--none:visible [data-type=remove]').click()
  await guard().waitFor({state:'visible'})
  assert.match(await guard().locator('summary').innerText(),/无法准确匹配/)
  await page.keyboard.press('Control+s')
  await page.waitForTimeout(800)
  cleanRequests(riskStart);await assertClean(ambiguous)
  await shot('02-independent-table-risk')
  mark('independent table-risk warning remains enabled after the format preference')

  await open(conflict);await live()
  const willDraft=waitWrite('drafts');await change(conflict,' 保留这份本地编辑');await willDraft
  const externalText=conflict.original+'外部原件更新。\n'
  await writeFile(conflict.file,bytes(externalText))
  await page.getByText(/检测到外部修改，已保留双方内容/).waitFor()
  const risk=edits.length
  await page.keyboard.press('Control+s');await page.waitForTimeout(900)
  assert.equal(edits.slice(risk).filter(x=>x.path.endsWith('/content')).length,0)
  await expectDisk(conflict,externalText,false)
  const states=await current();assert.equal(states.text,externalText)
  assert.ok(states.drafts.some(d=>d.text===normalized(conflict,' 保留这份本地编辑')&&d.baseText===conflict.original))
  mark('external conflict uses actual disk bytes and keeps local draft; no automatic overwrite')

  await open(viewOnly);const roStart=edits.length
  assert.equal(await guard().isVisible(),false)
  await frame().locator('#editor.locked').waitFor()
  await pane().getByText(viewOnly.body,{exact:true}).click();await page.keyboard.insertText('不应写入');await page.keyboard.press('Control+s')
  cleanRequests(roStart);await assertClean(viewOnly)
  mark('read-only root cannot edit even with preference on')

  await stop();cfg.save.mode='auto';await start();await toggle(true,true)
  await open(whitespace);await live()
  await open(auto);await live()
  const autoStart=edits.length
  await place(auto);await page.keyboard.press('Control+s');await toggle(true,true)
  await switchMode('即时渲染');await live();assert.equal(await guard().isVisible(),false)
  await switchMode('分屏预览');assert.equal(await raw().inputValue(),auto.original)
  await switchMode('所见即所得');await live();await page.waitForTimeout(1700)
  cleanRequests(autoStart);await assertClean(auto)
  const autoWrite=waitWrite();await change(auto,' 真正自动保存');await autoWrite
  await expectDisk(auto,normalized(auto,' 真正自动保存'),false)
  await toggle(true,false)
  await open(later);await guard().waitFor({state:'visible'})
  await open(whitespace);await live();assert.equal(await guard().isVisible(),false)
  await switchMode('分屏预览');assert.equal(await raw().inputValue(),whitespace.original);await assertClean(whitespace)
  await stop();cfg.save.mode='manual';await start();await toggle(false,false)
  mark('same-profile service restarts keep both settings; auto no edit writes nothing, actual edit saves once')

  await page.evaluate(()=>{
    const write=Storage.prototype.setItem
    Storage.prototype.setItem=function(key,value){
      if(key==='localmd.ui.allowMarkdownConversion')throw new DOMException('Fixture storage blocked','QuotaExceededError')
      return write.call(this,key,value)
    }
  })
  const unsaved=await settings()
  await unsaved.control.click()
  assert.equal(await unsaved.control.getAttribute('aria-checked'),'true')
  await unsaved.dialog.getByText(/浏览器未保存/).waitFor()
  await shot('04-settings-persistence-feedback')
  await page.keyboard.press('Escape')
  await open(later);await live();assert.equal(await guard().isVisible(),false);await assertClean(later)
  await page.reload();await toggle(false,false)
  mark('blocked preference storage reports failure, applies for this page, and reload reads last stored value')

  await open(manual);await guard().waitFor({state:'visible'})
  await guard().getByRole('button',{name:'允许转换',exact:true}).click()
  await live();assert.equal(await guard().isVisible(),false);await expectDisk(manual)
  await place(manual);await save();await expectDisk(manual,normalized(manual),false)
  await open(defaultDoc);await guard().waitFor({state:'visible'})
  const wantGuest=id()
  await stop()
  // The actual visitor entrypoint is mounted on its own loopback app; no guest writes.
  storage=new Storage(cfg);await storage.start()
  visitor=await createVisitorRoutes({files:storage,policy:new LanPolicy(cfg.lan.sharesFile),web:path.resolve('dist/web')})
  guestPort=await bind()
  const guestOrigin=await visitor.listen({host:'127.0.0.1',port:guestPort})
  page=await ctx.newPage();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(8500)
  const guestStart=edits.length
  const guestResponse=await ctx.request.get(guestOrigin+'/api/visitor/docs/'+wantGuest)
  assert.equal(guestResponse.status(),200);assert.equal((await guestResponse.json()).text,defaultDoc.original)
  await page.goto(guestOrigin+'/?doc='+wantGuest)
  await page.locator('iframe.lmd-editor,iframe[title="Markdown 阅读器"]').waitFor()
  const guestFrame=page.frameLocator('iframe')
  await guestFrame.getByText(defaultDoc.body,{exact:true}).first().waitFor()
  assert.equal(await guestFrame.locator('#guard').isVisible(),false)
  assert.equal(await page.getByRole('switch',{name:'默认允许 Markdown 格式转换'}).count(),0)
  await guestFrame.getByText(defaultDoc.body,{exact:true}).first().click();await page.keyboard.press('Control+s')
  cleanRequests(guestStart);await expectDisk(defaultDoc)
  mark('manual opt-in is local, real visitor only reads and cannot change formatting')
  assert.deepEqual(errors,[]);assert.deepEqual(external,[])
  console.log(JSON.stringify({browser:browser.version(),viewport:await page.evaluate(()=>[innerWidth,innerHeight]),checks:record.length,errors:errors.length,external:external.length,observedWrites:edits.length}))
}finally{
  await page?.close();page=undefined;await ctx?.close();await browser?.close()
  if(service){await service.close();assert.equal(await bind(port),port)}
  if(visitor){await visitor.close();if(guestPort)assert.equal(await bind(guestPort),guestPort)}
  await storage?.close()
  const proof=await realpath(work)
  assert.equal(path.dirname(proof).toLowerCase(),(await realpath(tmpdir())).toLowerCase())
  assert.ok(path.basename(proof).startsWith('LocalMD-conversion-pref-'))
  await rm(proof,{recursive:true,force:true,maxRetries:4,retryDelay:200})
}
