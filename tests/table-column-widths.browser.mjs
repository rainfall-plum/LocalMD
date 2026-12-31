// Real native separator drags, production host+opaque editor, disposable SQLite and Markdown.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {DatabaseSync} from 'node:sqlite'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-table-columns-')),root=path.join(tmp,'notes'),file=path.join(root,'example.md')
const raw='\ufeff# Table fixture\r\n\r\n| **Project** | Status |\r\n| --- | --- |\r\n| Alpha | Open |\r\n\r\n| Other | Row |\r\n| --- | --- |\r\n| Beta | Closed |\r\n\r\n| Other | Row |\r\n| --- | --- |\r\n| Gamma | Open |\r\n'
let svc,browser,db
try{
 await fs.mkdir(root);await fs.writeFile(file,raw)
 const old=(await fs.stat(file,{bigint:true})).mtimeNs
 const cfg=parse(await fs.readFile('localmd.example.yaml','utf8'));cfg.roots=[{id:'qa',path:root,access:'edit'}];cfg.save.mode='manual'
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan={host:'auto',port:17681,sharesFile:path.join(tmp,'shares.yaml')};cfg.logging.enabled=cfg.plantuml.enabled=false
 cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({channel:'chrome',headless:true})
 const ctx=await browser.newContext({viewport:{width:1200,height:850}})
 const p=await ctx.newPage();p.setDefaultTimeout(6000);const errors=[],writes=[],puts=[]
 p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{
  const u=new URL(r.url()).pathname
  if(r.method()==='PUT'&&u.endsWith('/table-widths'))puts.push(r.postDataJSON())
  if(!['GET','HEAD'].includes(r.method())&&/\/(content|drafts)(\/|$)/.test(u))writes.push(u)
 })
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>r.abort())
 await p.goto(svc.ticket());const loaded=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await loaded()
 const f=p.frameLocator('iframe.lmd-editor'),grip=f.locator('.lmd-table-width-grip'),heads=()=>f.locator('.vditor-wysiwyg > .vditor-reset:visible table').first().locator('th')
 const getWidths=async cells=>cells.evaluateAll(x=>x.map(c=>Math.round(c.getBoundingClientRect().width)))
 const until=async(fn,msg)=>{for(let i=0;i<80;i++){if(await fn())return;await p.waitForTimeout(60)}throw Error(msg)}
 const seek=async(cells,index=0)=>{
   const cell=cells.nth(index);await cell.scrollIntoViewIfNeeded()
   await until(async()=>{const b=await cell.boundingBox();await p.mouse.move(b.x+b.width-15,b.y+b.height/2);await p.mouse.move(b.x+b.width-3,b.y+b.height/2);return await grip.isVisible()},'no resize affordance')
   const b=await grip.boundingBox();return {x:b.x+b.width/2,y:b.y+b.height/2}
 }
 const initial=await getWidths(heads()),at=await seek(heads())
 // Instrument only the selected cell's geometry method; all 12 pointer
 // movements still use the real Chrome input path.
 const cell=heads().first(),box=await cell.boundingBox()
 await p.mouse.move(box.x+box.width*.65,box.y+box.height/2)
 await cell.evaluate(e=>{const orig=e.getBoundingClientRect;window.__columnReads=0;e.getBoundingClientRect=function(){window.__columnReads++;return orig.call(this)}})
 for(let i=0;i<12;i++)await p.mouse.move(box.x+box.width*.65+(i%4),box.y+box.height/2)
 const reads=await cell.evaluate(e=>{const count=window.__columnReads;delete e.getBoundingClientRect;delete window.__columnReads;return count})
 assert.ok(reads<=1,'same-header movement should reuse geometry: '+reads)
 console.log('PASS 12 same-header pointer movements, cell geometry reads:',reads)
 await p.mouse.move(at.x,at.y);await p.mouse.down()
 await p.mouse.move(at.x+78,at.y,{steps:16})
 assert.equal(puts.length,0,'no writes during drag')
 const saved=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/table-widths'))
 await p.mouse.up();assert.equal((await saved).status(),200)
 const measure=await getWidths(heads());assert.ok(measure[0]>=initial[0]+67,JSON.stringify({initial,measure}));assert.ok(Math.abs(measure[1]-initial[1])<=2)
 assert.equal(puts.length,1)
 db=new DatabaseSync(path.join(cfg.storage.stateDir,'state.sqlite'),{readOnly:true})
 const rows=()=>db.prepare('SELECT tableKey,widths FROM document_table_widths').all()
 assert.equal(rows().length,1);assert.match(rows()[0].tableKey,/^tw1-[0-9a-f]{64}$/)
 assert.deepEqual(JSON.parse(rows()[0].widths),puts[0].widths)
 assert.deepEqual(db.prepare('PRAGMA table_info(document_table_widths)').all().map(r=>r.name),['doc','tableKey','widths'])
 console.log('PASS native drag; one metadata write after release; actual geometry and SQLite-only schema')
 const duplicate=f.locator('.vditor-wysiwyg > .vditor-reset:visible table').nth(1).locator('th').first()
 await duplicate.hover();assert.equal(await grip.isVisible(),false,'duplicate header identity must not guess')
 for(const [label,sel] of [['即时渲染','.vditor-ir > .vditor-reset:visible'],['分屏预览','.vditor-preview > .vditor-reset:visible'],['所见即所得','.vditor-wysiwyg > .vditor-reset:visible']]){
  await p.getByRole('button',{name:label,exact:true}).click();await loaded()
  const cells=f.locator(sel+' table').first().locator('th')
  await until(async()=>Math.abs((await getWidths(cells))[0]-measure[0])<=2,label+' did not retain width')
 }
 await p.getByRole('button',{name:'更多',exact:true}).click()
 await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()
 const reader=f.locator('.vditor-preview > .vditor-reset:visible table').first().locator('th')
 await until(async()=>Math.abs((await getWidths(reader))[0]-measure[0])<=2,'owner reader did not retain width')
 await reader.first().hover();assert.equal(await grip.isVisible(),false,'reader width is display only')
 await p.reload();await loaded();await until(async()=>Math.abs((await getWidths(heads()))[0]-measure[0])<=2,'width lost on reopen')
 console.log('PASS formatted header identity across WYS/IR/split and reopen; duplicate headers declined')
 const fresh=await seek(heads());await p.mouse.move(fresh.x,fresh.y);await p.mouse.down();await p.mouse.move(fresh.x+40,fresh.y,{steps:5});await p.keyboard.press('Escape');await p.mouse.up()
 assert.deepEqual(await getWidths(heads()),measure);assert.equal(puts.length,1)
 const resetAt=await seek(heads());const reset=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/table-widths'))
 await p.mouse.dblclick(resetAt.x,resetAt.y);assert.equal((await reset).status(),200)
 assert.deepEqual(rows(),[]);assert.deepEqual(await getWidths(heads()),initial)
 assert.equal(await fs.readFile(file,'utf8'),raw);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,old)
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
 console.log('PASS Escape cancels, double-click resets; file bytes/BOM/mtime unchanged, no draft/content writes')
}finally{
 db?.close();await browser?.close();await svc?.close();const checked=await fs.realpath(tmp)
 assert.equal(path.dirname(checked).toLowerCase(),path.resolve(os.tmpdir()).toLowerCase());assert.ok(path.basename(checked).startsWith('LocalMD-table-columns-'));await fs.rm(checked,{recursive:true,force:true,maxRetries:4})
}
