// Partial ordinary paragraph clipboard round-trip, QA-SKY-008 adjacent regression.
// Real Chrome events and a unique synthetic root, no production notes.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig,confirmClosed} from './frontend-release-evidence.mjs'
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-partial-inline-')),notes=path.join(tmp,'notes')
await fs.mkdir(notes)
const tick=String.fromCharCode(96),plain='HEAD KEEP\n\nLEFT MASK RIGHT\n\nTAIL KEEP\n'
const modes={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const cases=['wysiwyg','ir'].flatMap(mode=>[false,true].map(multi=>({id:mode+(multi?'-multiline':'-single'),mode,clip:'*literal* and '+tick+'code'+tick+(multi?'\nThird line':'')})))
for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),plain)
const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r))
assert(![17680,18680].includes(port))
let svc,browser,ctx
const results=[],errors=[],external=[]
try{
 const cfg=await fixtureConfig(tmp,notes,port,{save:{mode:'manual'},ui:{mode:'sv'}})
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']})
 ctx=await browser.newContext({viewport:{width:1440,height:960},permissions:['clipboard-read','clipboard-write']})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(self===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else{window.qaPaste=[];addEventListener('paste',e=>window.qaPaste.push({trusted:e.isTrusted,text:e.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n')}),true)}})
 console.log('Chrome',browser.version(),'port',port)
 for(const c of cases){
  const rec={id:c.id};results.push(rec);const p=await ctx.newPage()
  try{
   p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(6000)
   const f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const pane=(m=c.mode)=>f.locator('.vditor-'+m+'>.vditor-reset:visible')
   const mode=async(m)=>{if(!await f.locator('html[data-mode='+m+']').count())await p.getByRole('button',{name:modes[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
   await p.goto(svc.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md')
   await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click();await ready();await mode(c.mode)
   await pane().getByText('MASK',{exact:false}).first().click()
   const host=await p.locator('iframe.lmd-editor').boundingBox(),points=await pane().evaluate(e=>{
    const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){const i=n.data.indexOf('MASK');if(i<0)continue;return [[i,.1],[i+3,.9]].map(([j,f])=>{const r=document.createRange();r.setStart(n,j);r.setEnd(n,j+1);const b=r.getBoundingClientRect();return [b.left+b.width*f,b.top+b.height/2]})}throw Error('missing MASK')
   })
   await p.mouse.move(host.x+points[0][0],host.y+points[0][1]);await p.mouse.down();try{await p.mouse.move(host.x+points[1][0],host.y+points[1][1],{steps:8})}finally{await p.mouse.up()}
   assert.equal(await pane().evaluate(()=>getSelection().toString()),'MASK')
   await p.evaluate(x=>navigator.clipboard.writeText(x),c.clip);await p.keyboard.press('Control+v')
   const snapshot=async(m)=>pane(m).evaluate(e=>({html:e.innerHTML,em:[...e.querySelectorAll('em')].map(x=>x.textContent.replaceAll('\u200b','')),code:[...e.querySelectorAll('code')].map(x=>x.textContent.replaceAll('\u200b',''))}))
   await p.waitForTimeout(200)
   assert.deepEqual(await pane().evaluate(()=>window.qaPaste),[{trusted:true,text:c.clip}])
   rec.beforeSwitch=await snapshot()
   assert.deepEqual(rec.beforeSwitch.em,['literal']);assert.deepEqual(rec.beforeSwitch.code,['code'])
   await p.keyboard.press('Control+z');await p.waitForTimeout(180)
   rec.undo=await snapshot();assert(rec.undo.html.includes('LEFT MASK RIGHT'));assert.deepEqual(rec.undo.em,[]);assert.deepEqual(rec.undo.code,[])
   await p.keyboard.press('Control+y');await p.waitForTimeout(180)
   rec.redo=await snapshot();assert.deepEqual(rec.redo.em,['literal']);assert.deepEqual(rec.redo.code,['code'])
   await mode('sv');const area=f.locator('textarea.vditor-sv:visible'),preview=pane('preview')
   const expected=plain.replace('MASK',c.clip)
   rec.source=await area.inputValue();assert.equal(rec.source,expected)
   await preview.getByText('TAIL KEEP',{exact:true}).waitFor()
   const view=await snapshot('preview');assert.deepEqual(view.em,['literal']);assert.deepEqual(view.code,['code'])
   await area.focus();await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.status()===200),p.keyboard.press('Control+s')])
   assert.equal(await fs.readFile(path.join(notes,c.id+'.md'),'utf8'),expected)
   await p.reload();await ready();await mode(c.mode)
   const reopened=await snapshot();assert.deepEqual(reopened.em,['literal']);assert.deepEqual(reopened.code,['code'])
   rec.ok=true
  }catch(e){rec.error=e.stack}finally{await p.close()}
  console.log(JSON.stringify(rec))
 }
}finally{console.log('Cleanup',await confirmClosed(ctx,browser,svc,port));console.log('Fixture',tmp);await fs.writeFile(path.join(tmp,'evidence.json'),JSON.stringify({results,errors,external},null,2))}
assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert(results.every(x=>x.ok),'failed: '+results.filter(x=>!x.ok).map(x=>x.id).join(','))
