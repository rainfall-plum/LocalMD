// Actual Desktop Chrome / trusted Ctrl+Shift+Right, formatting shortcuts and clipboard.
// Temporary synthetic notes, random loopback port, no formal instance or external writes.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig,confirmClosed} from './frontend-release-evidence.mjs'

const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-sky-inline-'))
const notes=path.join(tmp,'notes');await fs.mkdir(notes)
const cases=[]
for(const mode of ['wysiwyg','ir']){
 for(const [mark,key,tag] of [['**','b','strong'],['*','i','em']]){
  for(const remove of [false,true])cases.push({mode,key,tag,remove,id:mode+'-'+key+'-'+(remove?'remove':'apply'),source:(remove?mark+'alpha'+mark:'alpha')+' beta gamma\n',want:(remove?'alpha':mark+'alpha'+mark)+' beta gamma'})
 }
 for(const shape of ['empty','replace'])cases.push({mode,shape,id:mode+'-paste-'+shape,source:shape==='empty'?'':'old text\n\n**older**\n'})
}
const requested=process.argv.slice(2);const run=cases.filter(c=>!requested.length||requested.includes(c.id))
assert(run.length&&requested.every(id=>cases.some(c=>c.id===id)),'unknown or empty selection')
const clip='First line\nSecond *literal* and '+String.fromCharCode(96)+'code'+String.fromCharCode(96)+'\nThird line'
for(const c of run)await fs.writeFile(path.join(notes,c.id+'.md'),c.source)
const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r))
assert(![17680,18680].includes(port))
let svc,browser,ctx
const results=[],errors=[],external=[]
const labels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
try{
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual'},ui:{mode:'sv'}})
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']})
 ctx=await browser.newContext({viewport:{width:1440,height:960},permissions:['clipboard-read','clipboard-write']})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(self===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')})
 console.log('Chrome',browser.version(),'port',port)
 for(const c of run){
  const rec={id:c.id};results.push(rec)
  const p=await ctx.newPage();p.setDefaultTimeout(5500)
  try{
   p.on('pageerror',e=>errors.push(e.message))
   const f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const pane=(m=c.mode)=>f.locator('.vditor-'+m+'>.vditor-reset:visible')
   const mode=async(m)=>{if(!await f.locator('html[data-mode='+m+']').count())await p.getByRole('button',{name:labels[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
   await p.goto(svc.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md')
   await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click();await ready();await mode(c.mode)
   if(c.key){
    await pane().getByText('alpha',{exact:false}).last().click();await p.keyboard.press('Home');await p.keyboard.press('Control+Shift+ArrowRight')
    if(c.mode==='ir'&&c.remove)await pane().evaluate((e,tag)=>{const t=e.querySelector(tag).firstChild,next=e.querySelector(tag).parentElement.nextSibling;getSelection().setBaseAndExtent(t,0,next,1)},c.tag)
    rec.selection=await pane().evaluate(e=>({text:getSelection().toString(),html:e.innerHTML}));assert(rec.selection.text.includes('alpha'))
    await p.keyboard.press('Control+'+c.key)
   }else{
    await pane().click();if(c.shape==='replace')await p.keyboard.press('Control+a')
    rec.selection=await pane().evaluate(e=>({text:getSelection().toString(),html:e.innerHTML,anchor:getSelection().anchorNode?.nodeName,focus:getSelection().focusNode?.nodeName}))
    await p.evaluate(x=>navigator.clipboard.writeText(x),clip);await p.keyboard.press('Control+v')
   }
   const snapshot=async()=>pane().evaluate(e=>({html:e.innerHTML,em:[...e.querySelectorAll('em')].map(x=>x.textContent.replaceAll('\u200b','')),code:[...e.querySelectorAll('code')].map(x=>x.textContent.replaceAll('\u200b',''))}))
   await p.waitForTimeout(200);rec.beforeSwitch=await snapshot()
   if(!c.key){
    await p.keyboard.press('Control+z');await p.waitForTimeout(180);assert(!((await snapshot()).html.includes('First line')),'Undo paste')
    await p.keyboard.press('Control+y');await p.waitForTimeout(180);rec.redo=await snapshot()
   }
   await mode('sv');const ta=f.locator('textarea.vditor-sv:visible');rec.source=await ta.inputValue()
   if(c.key)assert.equal(rec.source.trimEnd(),c.want)
   else{
    assert.equal(rec.source.trimEnd(),clip);const preview=pane('preview')
    assert.equal(await preview.locator('em').textContent(),'literal');assert.equal(await preview.locator('code').textContent(),'code')
    for(const s of [rec.beforeSwitch,rec.redo]){assert(s.em.includes('literal'),'paste not immediately italic');assert(s.code.includes('code'),'paste not immediately code')}
   }
   await ta.focus();await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.status()===200),p.keyboard.press('Control+s')])
   assert.equal((await fs.readFile(path.join(notes,c.id+'.md'),'utf8')).trimEnd(),rec.source.trimEnd())
   await p.reload();await ready();await mode(c.mode)
   if(c.key)assert.equal(await pane().locator(c.tag).count(),c.remove?0:1)
   else{const s=await snapshot();assert(s.em.includes('literal'));assert(s.code.includes('code'))}
   rec.ok=true
  }catch(e){rec.error=e.message}finally{await p.close()}
  console.log(JSON.stringify(rec))
 }
}finally{console.log('Cleanup',await confirmClosed(ctx,browser,svc,port));console.log('Fixture',tmp);await fs.writeFile(path.join(tmp,'evidence.json'),JSON.stringify({results,errors,external},null,2))}
assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert(results.every(x=>x.ok),'failed: '+results.filter(x=>!x.ok).map(x=>x.id).join(','))
