// Real Chrome regression: a completely empty IR root must not serialize
// pending toolbar/keyboard marks into user Markdown. No editor API or DOM
// mutations, only native UI commands; all disk files are disposable fixtures.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig,observeSourceRequests,readFixtureFiles,confirmClosed} from './frontend-release-evidence.mjs'

const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'lmd-pending-ir-')),notes=path.join(tmp,'notes')
const report={groups:[],errors:[],external:[],writes:[]}
let svc,browser,ctx,port
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async (fn,label,ms=6000)=>{const end=Date.now()+ms;do{if(await fn())return;await delay(60)}while(Date.now()<end);assert.fail(label)}
const cases=[
 {name:'italic-blank',marks:['italic'],expected:''},
 {name:'bold-blank',marks:['bold'],expected:''},
 {name:'strike-blank',marks:['strike'],expected:''},
 {name:'italic-toggle',marks:['italic','italic'],expected:''},
 {name:'bold-toggle',marks:['bold','bold'],expected:''},
 {name:'strike-toggle',marks:['strike','strike'],expected:''},
 {name:'italic-toolbar',marks:['italic'],toolbar:true,expected:''},
 {name:'bold-toolbar',marks:['bold'],toolbar:true,expected:''},
 {name:'combined-blank',marks:['bold','italic'],expected:''},
 {name:'italic-typed',marks:['italic'],typing:'Italic',expected:'*Italic*',tags:['em']},
 {name:'bold-typed',marks:['bold'],typing:'Bold',expected:'**Bold**',tags:['strong']},
 {name:'strike-typed',marks:['strike'],typing:'Strike',expected:'~~Strike~~',tags:['del']},
 {name:'combined-typed',marks:['bold','italic'],typing:'Both',tags:['strong','em']},
 {name:'literal-stars',body:'Literal ** and **** remain. \u0060**\u0060\n',marks:[]},
 {name:'literal-escaped',body:'Literal \\*\\* and \\*\\*\\*\\* remain.\n',marks:[]},
]
const expectedFiles=new Map(cases.map(c=>[c.name+'.md',c.body??'']))
const tags={italic:'em',bold:'strong',strike:'s'}
try{
 await fs.mkdir(notes)
 for(const [name,body] of expectedFiles)await fs.writeFile(path.join(notes,name),body)
 const reserve=net.createServer()
 await new Promise((ok,fail)=>reserve.once('error',fail).listen(0,'127.0.0.1',ok))
 port=reserve.address().port;await new Promise(ok=>reserve.close(ok));assert(![17680,18680].includes(port))
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual'},ui:{mode:'sv'}})
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']})
 report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 observeSourceRequests(ctx,report.writes)
 const p=await ctx.newPage();p.setDefaultTimeout(6000);p.on('pageerror',e=>report.errors.push(e.message))
 const fr=p.frameLocator('iframe.lmd-editor'),root=()=>fr.locator('.vditor-ir > .vditor-reset:visible')
 const source=()=>fr.locator('textarea.vditor-sv:visible'),preview=()=>fr.locator('.vditor-preview > .vditor-reset:visible')
 const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const mode=async m=>{
  if(await fr.locator('html[data-mode='+m+']').count()===0)await p.getByRole('button',{name:m==='ir'?'即时渲染':'分屏预览',exact:true}).click()
  await ready();await fr.locator('html[data-mode='+m+']').waitFor({state:'attached'});await delay(175)
 }
 const open=async c=>{
  await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.name+'.md')
  await p.getByRole('option').filter({hasText:c.name+'.md'}).first().click()
  await p.locator('.breadcrumb [aria-current=page]').filter({hasText:c.name+'.md'}).waitFor();await ready()
 }
 const toolbar=async name=>{
  const btn=fr.locator('button[data-type="'+name+'"]')
  if(!await btn.isVisible()){const more=fr.getByRole('button',{name:/更多格式/});if(await more.isVisible())await more.click()}
  await btn.click()
 }
 const receipt=async()=>root().evaluate(e=>{
  const s=document.getSelection(),r=s?.rangeCount?s.getRangeAt(0):undefined
  return {html:e.innerHTML,active:document.activeElement===e,inside:!!r&&e.contains(r.startContainer),atRoot:r?.startContainer===e,offset:r?.startOffset}
 })
 await p.goto(svc.ticket());await ready()
 for(const c of cases){
  const writesStart=report.writes.length,name=c.name+'.md',file=path.join(notes,name),original=await fs.readFile(file)
  const st=await fs.stat(file,{bigint:true})
  await open(c);await mode('ir')
  let before,after
  if(!c.body){
   assert(await root().isEditable(),c.name+' empty editor editable')
   // The exact original bug used an actual click on the empty PRE, never a
   // fake P or JavaScript selection.
   await root().click({position:{x:30,y:25}});before=await receipt()
   assert(before.active&&before.inside&&before.atRoot&&before.html==='',JSON.stringify({name,before}))
   for(const mark of c.marks){
    if(c.toolbar||mark==='strike')await toolbar(mark)
    else await p.keyboard.press(mark==='bold'?'Control+b':'Control+i')
    await delay(120)
   }
   after=await receipt()
   if(c.typing){
    assert(await root().locator('[data-lmd-pending-inline-format]').count()>0,c.name+' did not create an owned pending mark')
    await p.keyboard.type(c.typing);await delay(250)
   }else if(c.marks.length===2&&c.marks[0]===c.marks[1]){
    assert.equal(await root().locator('[data-lmd-pending-inline-format]').count(),0,c.name+' failed to cancel')
   }else{
    for(const mark of c.marks)assert.ok(await root().locator('[data-lmd-pending-inline-format="'+tags[mark]+'"]').count(),c.name+' unowned placeholder')
   }
   // Save directly from IR after focusing the original keyboard owner.
   // Clicking a toolbar no longer necessarily leaves focus on the PRE;
   // for that case use the host's Ctrl+S from the root via actual focus.
   if(!await root().evaluate(e=>document.activeElement===e))await root().focus()
   await p.keyboard.press('Control+s')
   if(c.typing)await wait(()=>report.writes.slice(writesStart).some(w=>w.status===200),name+' real save missing')
   else await delay(350)
  }
  await mode('sv')
  const raw=await source().inputValue()
  const wanted=c.body??c.expected??raw
  assert.equal(raw,wanted,c.name+' source mismatch')
  if(c.tags)for(const tag of c.tags){const node=preview().locator(tag);await node.waitFor();assert.equal(await node.textContent(),c.typing)}
  if(c.typing){
   assert.deepEqual(await fs.readFile(file),Buffer.from(wanted),c.name+' saved bytes')
   assert.equal(report.writes.slice(writesStart).length,1,c.name+' requires one source commit')
   expectedFiles.set(name,wanted)
  }else{
   // Explicit save after switching must also be a true no-op.
   await source().focus();await p.keyboard.press('Control+s');await delay(300)
   assert.deepEqual(await fs.readFile(file),original,c.name+' unexpectedly modified disk bytes')
   assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,st.mtimeNs,c.name+' changed file mtime')
   assert.equal(report.writes.slice(writesStart).length,0,c.name+' generated a source write from an empty mark')
  }
  await p.reload();await ready();await mode('sv')
  assert.equal(await source().inputValue(),wanted,c.name+' reopen')
  assert.deepEqual(await fs.readFile(file),Buffer.from(wanted))
  const result={name,before,after,source:raw,writes:report.writes.slice(writesStart).length,reopened:true}
  report.groups.push(result);console.log('PASS',c.name,JSON.stringify(result))
 }
 report.files=await readFixtureFiles(notes,expectedFiles)
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}finally{
 if(port&&svc)report.cleanup=await confirmClosed(ctx,browser,svc,port)
 else{await ctx?.close();await browser?.close();await svc?.close()}
 const resolved=await fs.realpath(tmp),parent=await fs.realpath(os.tmpdir())
 if(path.dirname(resolved)===parent&&path.basename(resolved).startsWith('lmd-pending-ir-')){
  await fs.rm(resolved,{recursive:true,force:true,maxRetries:3});report.removed=true
 }
 console.log(JSON.stringify(report))
}
