// Actual Windows Chrome mouse drags and real owner/server persistence.
// A temporary editor artifact can be routed into the real frontend for A/B
// verification without changing the project's running LocalMD instance.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {DatabaseSync} from 'node:sqlite'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'

const base=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(base,'LocalMD-cell-wrap-')),root=path.join(tmp,'notes'),file=path.join(root,'wrap.md')
const evidence=process.env.LOCALMD_TABLE_WRAP_EVIDENCE
const baseline=process.env.QA_TABLE_WRAP_EXPECT_BASELINE==='1'
const html=process.env.LOCALMD_EDITOR_OUT_DIR?await fs.readFile(path.join(process.env.LOCALMD_EDITOR_OUT_DIR,'editor.html'),'utf8'):undefined
const header='说明 标识符 AlphaBetaGammaDeltaEpsilon'
const rows=[
 ['cjk','中文连续字符没有任何空格需要按列宽正常换行','中文'],
 ['words','English words should wrap at their spaces','English'],
 ['token','AlphaBetaGammaDeltaEpsilonIdentifier','Token'],
 ['code','`long_code_identifier_without_spaces`','Code'],
 ['link','[VeryLongReferenceLinkLabelWithoutSpace](https://example.org/test)','Link'],
 ['rich','**粗体说明** *italic words with spaces*','Rich'],
 ['short','A','Short']
]
const raw='\ufeff'+[
 '# Wrap fixture','',
 '| **'+header+'** | Status |',
 '| :---: | ---: |',
 ...rows.map(r=>'| '+r[1]+' | '+r[2]+' |'),
 '',
 '## Unrelated table','',
 '| Unrelated | Table |',
 '| --- | --- |',
 '| Ordinary unchanged table | 2 |',''
].join('\r\n')
let browser,service,db
const errors=[],puts=[],writes=[],report=[]
try{
 await fs.mkdir(root);await fs.writeFile(file,raw)
 const mtime=(await fs.stat(file,{bigint:true})).mtimeNs
 const cfg=parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'wrap',path:root,access:'edit'}];cfg.save.mode='manual'
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan={host:'auto',port:17681,sharesFile:path.join(tmp,'shares.yaml')};cfg.logging.enabled=cfg.plantuml.enabled=false
 cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
 assert.notEqual(cfg.server.port,17680)
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
 browser=await chromium.launch(bin?{executablePath:bin,headless:true}:{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 const ctx=await browser.newContext({viewport:{width:1320,height:850}})
 await ctx.route('**/*',r=>{
  const u=new URL(r.request().url())
  if(/^https?:/.test(u.href)&&u.origin!==service.origin)return r.abort()
  if(html!==undefined&&u.pathname==='/editor.html')return r.fulfill({contentType:'text/html;charset=utf-8',body:html})
  return r.continue()
 })
 const p=await ctx.newPage();p.setDefaultTimeout(8000)
 p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{
  const u=new URL(r.url()).pathname
  if(r.method()==='PUT'&&u.endsWith('/table-widths'))puts.push(r.postDataJSON())
  if(!['GET','HEAD'].includes(r.method())&&/\/(content|drafts?)(\/|$)/.test(u))writes.push(u)
 })
 if(evidence)await fs.mkdir(evidence,{recursive:true})
 const shot=async name=>{if(evidence)await p.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'})}
 const f=p.frameLocator('iframe.lmd-editor'),grip=f.locator('.lmd-table-width-grip'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const table=pane=>f.locator('.vditor-'+pane+' > .vditor-reset:visible table').first()
 const heads=pane=>table(pane).locator('th')
 const cells=pane=>table(pane).locator('tbody tr > td:first-child')
 const until=async(fn,msg)=>{const end=Date.now()+6000;do{if(await fn())return;await p.waitForTimeout(50)}while(Date.now()<end);throw Error(msg)}
 const sample=cell=>cell.evaluate(c=>{
  const b=c.getBoundingClientRect(),css=getComputedStyle(c),walk=document.createTreeWalker(c,NodeFilter.SHOW_TEXT),rects=[]
  for(let n;n=walk.nextNode();){
   if(n.parentElement?.matches('[contenteditable=false]'))continue
   const r=document.createRange();r.selectNodeContents(n);rects.push(...[...r.getClientRects()].filter(v=>v.width>.5&&v.height>0))
  }
  const centres=rects.map(r=>(r.top+r.bottom)/2).sort((a,b)=>a-b),lineHeight=parseFloat(css.lineHeight)||parseFloat(css.fontSize)*1.5
  let lines=0,prior=-Infinity
  for(const y of centres)if(y-prior>lineHeight*.5){prior=y;lines++}
  return {w:Math.round(b.width),height:Math.round(b.height),lines,outside:rects.some(r=>r.left<b.left-1||r.right>b.right+1),align:css.textAlign,whiteSpace:css.whiteSpace,overflowWrap:css.overflowWrap,text:c.textContent.replace(/[\r\n\u200b\ufeff]/g,'').trim()}
 })
 const measure=async pane=>({header:await sample(heads(pane).first()),body:await Promise.all(rows.map((r,i)=>sample(cells(pane).nth(i)).then(v=>({id:r[0],...v})))),sibling:Math.round((await heads(pane).nth(1).boundingBox()).width)})
 const nowrap=css=>css==='nowrap'
 function assertWrapped(s,px,label){
  const check=(v,id)=>{
   assert.ok(Math.abs(v.w-px)<=2,label+' '+id+' width '+JSON.stringify(v))
   assert.ok(v.lines>=2&&!v.outside&&v.whiteSpace==='normal'&&v.overflowWrap==='anywhere',label+' '+id+' did not wrap inside its own column: '+JSON.stringify(v))
   assert.ok(v.align==='center'||v.align==='-webkit-center',label+' alignment changed')
  }
  check(s.header,'header')
  for(const v of s.body)if(v.id!=='short')check(v,v.id);else{
   assert.ok(Math.abs(v.w-px)<=2&&!v.outside&&v.lines===1&&v.whiteSpace==='normal',label+' short cell needlessly broke '+JSON.stringify(v))
  }
 }
 async function seek(pane,index=0){
  const c=heads(pane).nth(index)
  await c.scrollIntoViewIfNeeded()
  assert.ok(await c.evaluate(e=>e.isContentEditable),pane+' read-only: '+await f.locator('#guard').textContent())
  await until(async()=>{const b=await c.boundingBox(),iframe=await p.locator('iframe.lmd-editor').boundingBox(),localY=await c.evaluate(e=>{const r=e.getBoundingClientRect(),a=e.closest('.vditor-reset').getBoundingClientRect();return Math.max(0,a.top,r.top)+(Math.min(innerHeight,a.bottom,r.bottom)-Math.max(0,a.top,r.top))/2})
   const visible=iframe.y+localY;await p.mouse.move(b.x+b.width-12,visible);await p.mouse.move(b.x+b.width-2,visible);return grip.isVisible()
  },'no '+pane+' separator')
  const b=await grip.boundingBox();return {x:b.x+b.width/2,y:b.y+b.height/2}
 }
 async function drag(pane,px,label,expectWrap=true){
  const before=await measure(pane),at=await seek(pane),prior=puts.length
  await p.mouse.move(at.x,at.y);await p.mouse.down()
  await p.mouse.move(at.x+px-before.header.w,at.y,{steps:12})
  // It is essential to measure LIVE rendering before pointerup: otherwise
  // a display fix applied only after the persistence ACK would still pass.
  const within=async()=>Math.abs((await sample(heads(pane).first())).w-px)<=2
  if(!baseline)await until(within,label+' drag failed to reach target')
  else await p.waitForTimeout(160)
  const live=await measure(pane);assert.equal(puts.length,prior,'width writes during drag')
  await shot(label+'-live')
  const pending=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/table-widths'))
  await p.mouse.up();assert.equal((await pending).status(),200)
  await until(async()=>puts.length===prior+1,label+' one metadata write on release')
  const after=await measure(pane)
  assert.equal(puts.length,prior+1)
  if(!baseline){
   if(expectWrap){assertWrapped(live,px,label+' live');assertWrapped(after,px,label+' after release')}
   else for(const m of [live,after]){
    assert.ok(Math.abs(m.header.w-px)<=2&&!m.header.outside)
    assert.ok(m.body.every(v=>!v.outside&&v.whiteSpace==='normal'))
   }
   assert.ok(Math.abs(after.sibling-before.sibling)<=2,label+' sibling width changed')
   assert.equal(puts.at(-1).widths[0],px)
   assert.deepEqual(JSON.parse(db.prepare('SELECT widths FROM document_table_widths').get().widths),puts.at(-1).widths)
  }
  await shot(label+'-after')
  console.log(label,JSON.stringify({before,live,after}))
  return after
 }
 async function retained(pane,px,label){
  await until(async()=>Math.abs((await sample(heads(pane).first())).w-px)<=2,label+' width not retained')
  const s=await measure(pane);assertWrapped(s,px,label)
  const untouched=f.locator('.vditor-'+pane+' > .vditor-reset:visible table').nth(1)
  for(const selector of ['th','td'])assert.ok(nowrap((await sample(untouched.locator(selector).first())).whiteSpace),label+' unrelated auto-sized '+selector+' changed')
  await shot(label);report.push(label);return s
 }
 const btn=name=>p.getByRole('button',{name,exact:true})
 const modeName={wysiwyg:'所见即所得',ir:'即时渲染',preview:'分屏预览'}
 async function mode(pane){await btn(modeName[pane]).click();await ready();await table(pane).waitFor()}
 async function density(value){
  if(await btn('设置').isVisible())await btn('设置').click()
  else {await btn('更多').click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}
  const d=p.getByRole('dialog',{name:'设置',exact:true})
  await d.getByRole('tab',{name:'外观',exact:true}).click()
  await d.getByRole('combobox',{name:'正文排版',exact:true}).click()
  await d.getByRole('option',{name:value==='notion'?'Notion 风格':'默认',exact:true}).click()
  await f.locator('html[data-document-density='+value+']').waitFor({state:'attached'})
  await p.keyboard.press('Escape');await d.waitFor({state:'hidden'})
 }
 async function reader(on){
  if(on){await btn('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await f.locator('html[data-reading=yes]').waitFor({state:'attached'})}
  else{await btn('退出阅读模式').click();await f.locator('html[data-reading=yes]').waitFor({state:'detached'})}
  await ready()
 }
 await p.goto(service.ticket());await ready()
 db=new DatabaseSync(path.join(cfg.storage.stateDir,'state.sqlite'),{readOnly:true})
 const original=await measure('wysiwyg')
 assert.ok(nowrap(original.header.whiteSpace)&&original.body.every(v=>nowrap(v.whiteSpace)),'untouched table behavior must stay unchanged')
 if(baseline){
  const res=await drag('wysiwyg',114,'baseline-bug')
  assert.ok(res.header.whiteSpace==='normal','prior header fix not present in baseline')
  assert.ok(res.body.slice(0,6).every(v=>nowrap(v.whiteSpace))&&res.body.some(v=>v.outside||v.lines<2),'expected baseline tbody nowrap regression not reproduced')
  assert.equal(await fs.readFile(file,'utf8'),raw);assert.deepEqual(writes,[])
  console.log('REPRODUCED baseline header can wrap but body inherits Vditor nowrap',JSON.stringify(res))
 }else{
  const narrow=await drag('wysiwyg',114,'default-wysiwyg-narrow')
  const enlarged=await drag('wysiwyg',Math.max(420,original.header.w),'default-wysiwyg-enlarge',false)
  assert.ok(enlarged.header.lines<narrow.header.lines,enlarged.header.text+' heading did not reflow on expand')
  assert.ok(enlarged.body.every((v,i)=>v.lines<=narrow.body[i].lines)&&enlarged.body.some((v,i)=>v.lines<narrow.body[i].lines),'body did not reflow on expansion')
  // Width metadata must be its own reversible user action, not a Markdown edit.
  await p.keyboard.press('Control+z');await retained('wysiwyg',114,'default-wysiwyg-undo')
  await p.keyboard.press('Control+y')
  await until(async()=>Math.abs((await sample(heads('wysiwyg').first())).w-enlarged.header.w)<=2,'redo width expansion')
  await p.keyboard.press('Control+z');await retained('wysiwyg',114,'default-wysiwyg-undo-again')
  await mode('ir');await retained('ir',114,'default-ir-retain')
  await drag('ir',82,'default-ir-narrow');await mode('preview');await retained('preview',82,'default-preview')
  const sv=f.locator('textarea.vditor-sv:visible');await sv.waitFor();const sourceView=await sv.inputValue()
  await reader(true);await retained('preview',82,'default-reader');await reader(false)
  await density('notion');await retained('preview',82,'notion-preview')
  assert.equal(await sv.inputValue(),sourceView,'appearance changed raw source')
  await mode('wysiwyg');await retained('wysiwyg',82,'notion-wysiwyg-retain')
  await drag('wysiwyg',62,'notion-wysiwyg-very-narrow')
  await drag('wysiwyg',42,'notion-wysiwyg-minimum')
  await p.keyboard.press('Control+z');await retained('wysiwyg',62,'notion-wysiwyg-undo')
  await p.keyboard.press('Control+z');await retained('wysiwyg',82,'notion-wysiwyg-undo-again')
  await p.keyboard.press('Control+y');await retained('wysiwyg',62,'notion-wysiwyg-redo')
  await p.keyboard.press('Control+y');await retained('wysiwyg',42,'notion-wysiwyg-redo-minimum')
  await mode('ir');await retained('ir',42,'notion-ir-retain')
  await drag('ir',114,'notion-ir-enlarge');await reader(true);await retained('preview',114,'notion-reader')
  await reader(false);await mode('preview');await retained('preview',114,'notion-preview-retain')
  assert.equal(await sv.inputValue(),sourceView,'width metadata changed Markdown')
  await mode('wysiwyg');await density('default');await retained('wysiwyg',114,'switch-back-default')
  // Resize the last column too, at the lower supported width. Preserve the
  // other column exactly; verify right aligned header and regular labels
  // (no need to change a short label into multiple lines).
  const lastHead=heads('wysiwyg').nth(1),lastCell=table('wysiwyg').locator('tbody tr:nth-child(2) > td:last-child')
  const initialLast=await sample(lastHead),prior=puts.length,at=await seek('wysiwyg',1)
  await p.mouse.move(at.x,at.y);await p.mouse.down();await p.mouse.move(at.x+42-initialLast.w,at.y,{steps:6})
  await until(async()=>Math.abs((await sample(lastHead)).w-42)<=2,'last column minimum width')
  assert.equal(puts.length,prior)
  const live=await Promise.all([sample(lastHead),sample(lastCell)])
  for(const v of live)assert.ok(v.lines>1&&!v.outside&&v.whiteSpace==='normal'&&v.align===initialLast.align,JSON.stringify(v))
  assert.equal((await sample(heads('wysiwyg').first())).w,114)
  await shot('default-last-column-live')
  const receipt=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/table-widths'));await p.mouse.up();assert.equal((await receipt).status(),200)
  assert.deepEqual(JSON.parse(db.prepare('SELECT widths FROM document_table_widths').get().widths),[114,42])
  assert.equal(puts.length,prior+1)
  await lastHead.click();await p.keyboard.press('Control+s')
  assert.ok(await p.locator('.save-state').isDisabled(),'width metadata must not mark the original file dirty')
  report.push('right-aligned last column at minimum width; clean Ctrl+S')
  // Reopening in a new iframe retrieves the SQLite width rather than retaining
  // inline style state. The editor must still be clean; the file stays exact.
  assert.equal(await p.locator('.save-state.needs-save').count(),0,'width/density operations made document dirty')
  await p.reload();await ready();await retained('wysiwyg',114,'default-reopen')
  await until(async()=>Math.abs((await sample(heads('wysiwyg').nth(1))).w-42)<=2,'last column reopen')
  assert.ok((await sample(table('wysiwyg').locator('tbody tr:nth-child(2) > td:last-child'))).lines>1)
  assert.equal(await fs.readFile(file,'utf8'),raw)
  assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime)
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
  assert.deepEqual(db.prepare('PRAGMA table_info(document_table_widths)').all().map(r=>r.name),['doc','tableKey','widths'])
  console.log('PASS header/body automatic reflow across live drag/release, mixed content, both densities, WYS/IR/preview/reader/reopen, SQLite-only and undo/redo',report)
 }
 assert.deepEqual(errors,[])
}finally{
 db?.close();await browser?.close();await service?.close()
 const checked=await fs.realpath(tmp);assert.equal(path.dirname(checked).toLowerCase(),base.toLowerCase());assert.ok(path.basename(checked).startsWith('LocalMD-cell-wrap-'));await fs.rm(checked,{recursive:true,force:true,maxRetries:4})
}
