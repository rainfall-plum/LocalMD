// Real isolated Chromium owner UI. No user documents/configuration.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile,stat} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {parse} from 'yaml'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
const parent=await realpath(os.tmpdir()),base=await mkdtemp(path.join(parent,'lmd-document-protection-ui-'))
const notes=path.join(base,'notes'),text='# 笔记\n\n正文\n',enc=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n'))
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
async function until(fn,desc,ms=10000){const end=Date.now()+ms;while(Date.now()<end){if(await fn().catch(()=>false))return;await sleep(80)}throw Error(desc)}
const errors=[],pages=[],outside=[]
let service,browser
try{
 await mkdir(notes);for(const n of ['Draft','Direct','Unopened','Other'])await writeFile(path.join(notes,n+'.md'),enc(text))
 const cfg=parse(await readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(base,'state'),imageDir:path.join(base,'images')})
 if(cfg.lan){cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(base,'shares.yaml')}
 cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='sv'
 cfg.server.port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject).listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>resolve(n))})})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 const executablePath=process.env.LOCALMD_CHROME_EXECUTABLE
 browser=await chromium.launch(executablePath?{headless:true,executablePath,args:['--no-sandbox','--disable-gpu']}:{headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
 async function create(mode){
  const ctx=await browser.newContext({viewport:{width:1440,height:900}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{outside.push(r.request().url());return r.abort()})
  await ctx.addInitScript(mode=>{if(window===top){localStorage.setItem('localmd.ui.persistenceMode',JSON.stringify(mode));localStorage.setItem('localmd.ui.startup','"blank"')}},mode)
  const p=await ctx.newPage();pages.push(p);p.setDefaultTimeout(9000);p.on('pageerror',e=>errors.push(e.message))
  const cat=p.waitForResponse(r=>new URL(r.url()).pathname==='/api/catalog'&&r.ok())
  await p.goto(service.ticket())
  const ids=Object.fromEntries((await(await cat).json()).docs.map(x=>[x.path.slice(0,-3),x.docId]))
  await p.getByRole('button',{name:'设置',exact:true}).waitFor()
  const tree=p.locator('aside.sidebar .tree-body')
  const root=p.locator('aside.sidebar .root-row')
  if(await root.getAttribute('aria-expanded')==='false')await root.click()
  const file=n=>tree.locator('button[data-menu-doc='+JSON.stringify(ids[n])+']').first()
  const area=()=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible').first()
  const waitState=(editable)=>until(async()=>await area().isEditable()===editable,'editor expected '+editable)
  const open=async n=>{await file(n).click();await until(async()=>await p.locator('.breadcrumb').getAttribute('title')==='qa/'+n+'.md','open '+n);await area().waitFor()}
  async function command(n,action,more=false){
   if(more)await p.getByRole('button',{name:'更多',exact:true}).click()
   else await file(n).press('Shift+F10')
   const el=p.getByRole('menuitem',{name:action,exact:true});await el.waitFor();await el.click()
  }
  return {p,ctx,ids,file,area,waitState,open,command}
 }
 const a=await create('draft')
 const disk=n=>readFile(path.join(notes,n+'.md'))
 const snapshot=async(p,id)=>{const r=await p.request.get(service.origin+'/api/docs/'+id);assert.equal(r.status(),200);return r.json()}
 const revisionBefore=(await stat(path.join(notes,'Unopened.md'),{bigint:true})).mtimeNs
 await a.command('Unopened','设为只读')
 await until(async()=>(await snapshot(a.p,a.ids.Unopened)).userReadOnly===true,'unopened protected')
 await a.open('Unopened');await a.waitState(false)
 assert.deepEqual(await disk('Unopened'),enc(text));assert.equal((await stat(path.join(notes,'Unopened.md'),{bigint:true})).mtimeNs,revisionBefore)
 await a.command('Unopened','设为可编辑',true);await a.waitState(true)
 console.log('PASS unopened file sidebar protection, top-right unlock, unchanged bytes/mtime')
 await a.open('Draft');await a.waitState(true)
 const dirty=text+'草稿新增'
 await a.area().fill(dirty)
 await a.command('Draft','设为只读',true);await a.waitState(false)
 await until(async()=>(await snapshot(a.p,a.ids.Draft)).drafts.some(x=>x.text===dirty),'durable private draft')
 assert.deepEqual(await disk('Draft'),enc(text));assert.equal(await a.area().inputValue(),dirty)
 await a.command('Draft','设为可编辑');await a.waitState(true);assert.equal(await a.area().inputValue(),dirty)
 console.log('PASS draft dirty checkpoint preserved without writing original, reversible')
 const b=await create('draft');await b.open('Draft');await b.waitState(false)
 await b.command('Draft','设为只读',true)
 await b.p.getByText(/请在拥有编辑权的标签页设置只读/).first().waitFor()
 await a.waitState(true)
 assert.equal((await snapshot(a.p,a.ids.Draft)).userReadOnly,false)
 await a.command('Draft','设为只读',true);await a.waitState(false);await b.waitState(false)
 await until(async()=>await b.p.frameLocator('iframe.lmd-editor').getByText(/当前文档已设为只读/).count()>0,'cross-tab note')
 console.log('PASS foreign writer not displaced; protection updates observing tab')
 await a.ctx.close();await b.ctx.close()
 const c=await create('direct');await c.open('Direct');await c.waitState(true)
 const direct=text+'直写新增'
 await c.area().fill(direct);await c.command('Direct','设为只读',true);await c.waitState(false)
 await until(async()=>(await disk('Direct')).equals(enc(direct)),'direct original saved')
 await c.p.getByText('已设为只读 · Direct.md',{exact:true}).first().waitFor()
 await c.open('Other');await c.waitState(true);await c.open('Direct');await c.waitState(false)
 await c.command('Direct','设为可编辑',true);await c.waitState(true)
 console.log('PASS direct mode saves before protection, document switch retains protection and unlocks')
 await c.open('Other');await c.waitState(true)
 const failed=text+'保留内容'
 await c.area().fill(failed)
 const block=r=>r.fulfill({status:507,json:{code:'STATE_READONLY',message:'测试存储失败'}})
 await c.p.route('**/api/docs/'+c.ids.Other+'/content',block)
 await c.command('Other','设为只读',true)
 await c.p.getByText('原文件尚未可靠保存，编辑保护未更改。',{exact:true}).first().waitFor()
 await c.waitState(true);assert.equal(await c.area().inputValue(),failed)
 assert.deepEqual(await disk('Other'),enc(text));assert.equal((await snapshot(c.p,c.ids.Other)).userReadOnly,undefined)
 await c.p.unroute('**/api/docs/'+c.ids.Other+'/content',block)
 console.log('PASS direct-save failure leaves content and editing state intact')
 assert.deepEqual(errors,[]);assert.deepEqual(outside,[])
}finally{
 for(const p of pages)await p.context().close().catch(()=>{})
 await browser?.close();await service?.close()
 if(path.dirname(base)===parent&&path.basename(base).startsWith('lmd-document-protection-ui-'))await rm(base,{recursive:true,force:true})
}
