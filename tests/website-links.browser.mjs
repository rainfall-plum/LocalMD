// Targeted release smoke: use the app's real opaque iframe, genuine modifier
// clicks and isolated popups. Inject a text/plain paste payload so the user's
// shared Windows clipboard is never touched; no website traffic leaves Chrome.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {fixtureConfig,confirmClosed} from './frontend-release-evidence.mjs'

const dir=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-web-links-')),notes=path.join(dir,'notes')
const host='https://example.org',website=host+'/a?q=1&x=2#loc',edited=host+'/edited',nested=host+'/nested'
let browser,ctx,svc,port
try{
 await fs.mkdir(notes);await fs.writeFile(path.join(notes,'test.md'),'# Test\n\nalpha ONE end\n\nbeta TWO end\n\n[EDIT SITE](#old)\n\n## Destination\n\nhttps://example.org/source\n\n1. Parent list\n   a. [Nested web](https://example.org/nested)\n   b. [Other web](https://example.org/other)\n\n'+String.fromCharCode(96)+'literal PLACE'+String.fromCharCode(96)+'\n')
 const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(0,'127.0.0.1',r));port=probe.address().port;await new Promise(r=>probe.close(r));assert(![17680,18680].includes(port))
 const cfg=await fixtureConfig(dir,notes,port,{save:{mode:'manual'},ui:{mode:'wysiwyg'}})
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']})
 ctx=await browser.newContext({viewport:{width:1350,height:900}})
 const calls=[],errors=[]
 await ctx.route(u=>/^https?:/.test(u.protocol)&&u.origin!==svc.origin,r=>{
   calls.push(r.request().url());return r.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Offline URL receipt</title>'})
 })
 await ctx.addInitScript(()=>{if(self===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')})
 const p=await ctx.newPage();p.setDefaultTimeout(4500);p.on('pageerror',e=>errors.push(e.message))
 const f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 await p.goto(svc.ticket());await ready()
 const pane=m=>f.locator('.vditor-'+m+'>.vditor-reset:visible')
 const anchor=(m,label)=>m==='wysiwyg'?pane(m).locator('a').filter({hasText:label}):pane(m).locator('.vditor-ir__link').filter({hasText:label})
 async function paste(m,word,url){
   await pane(m).evaluate((el,{word,url})=>{
     el.focus();const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
     for(let n=it.nextNode();n;n=it.nextNode()){
       const i=n.data.indexOf(word);if(i<0)continue
       const range=document.createRange();range.setStart(n,i);range.setEnd(n,i+word.length)
       const sel=getSelection();sel.removeAllRanges();sel.addRange(range)
       const data=new DataTransfer();data.setData('text/plain',url)
       n.parentElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
       return
     }throw Error('missing paste marker '+word)
   },{word,url})
 }
 async function open(link,url,ctrlFirst=true,focusTarget){
   // Use native input in sequence, not locator.click({modifiers}), which
   // positions the pointer before setting the modifier.
   if(focusTarget){await focusTarget.click();await p.mouse.move(15,15)}else await p.locator('body').click({position:{x:15,y:15}})
   const box=await link.boundingBox();assert.ok(box)
   const x=box.x+box.width/2,y=box.y+box.height/2
   if(!ctrlFirst)await p.mouse.move(x,y)
   await p.keyboard.down('Control')
   let pending,tab
   try{
     if(ctrlFirst)await p.mouse.move(x,y,{steps:8})
     assert.equal(await link.evaluate(el=>getComputedStyle(el).cursor),'pointer','Ctrl hover must show navigation intent')
     pending=ctx.waitForEvent('page',{timeout:4000});pending.catch(()=>{})
     await p.mouse.down();await p.waitForTimeout(120);await p.mouse.up();await p.keyboard.up('Control')
     tab=await pending;await tab.waitForURL(url);assert.equal(await tab.title(),'Offline URL receipt');assert.equal(await tab.evaluate(()=>window.opener),null)
   }finally{await p.keyboard.up('Control');if(tab)await tab.close();await p.bringToFront()}
 }
 await paste('wysiwyg','ONE',website)
 await anchor('wysiwyg',website).waitFor()
 const first=anchor('wysiwyg',website);await first.click();assert.equal(ctx.pages().length,1);assert.deepEqual(calls,[])
 assert.equal(await first.evaluate(a=>a.parentElement.textContent.replace(/\u200b/g,'')),'alpha '+website+' end')
 await open(first,website)
 await open(first,website,false,pane('wysiwyg').locator('h1'))
 console.log('PASS website paste preserves surrounding text; ordinary click edits, Ctrl+click opens correct isolated tab')
 await paste('wysiwyg','PLACE',host+'/literal')
 assert.equal(await pane('wysiwyg').locator('code a').count(),0)
 assert.match(await pane('wysiwyg').locator('code').first().textContent(),/https:\/\/example\.org\/literal/)
 await anchor('wysiwyg','EDIT SITE').click();const field=f.getByRole('textbox',{name:'链接地址',exact:true})
 await field.fill('Destination');await field.press('Tab');assert.equal(await anchor('wysiwyg','EDIT SITE').getAttribute('href'),'#Destination')
 await field.fill(edited);await field.press('Tab');await p.keyboard.press('Escape');await open(anchor('wysiwyg','EDIT SITE'),edited)
 await anchor('wysiwyg','Other web').click();await field.waitFor();await open(anchor('wysiwyg','Nested web'),nested,true,pane('wysiwyg').locator('h1'))
 console.log('PASS toolbar/property website and automatic heading #; inline-code URL stays literal')
 await p.getByRole('button',{name:'即时渲染',exact:true}).click();await ready();const ir=host+'/ir'
 await paste('ir','TWO',ir);await open(anchor('ir',ir),ir);await open(anchor('ir',ir),ir,true,pane('ir').locator('h1'))
 await p.getByRole('button',{name:'分屏预览',exact:true}).click();await ready()
 await open(f.locator('.vditor-preview:visible a').filter({hasText:host+'/source'}),host+'/source')
 assert.deepEqual(calls,[website.split('#')[0],website.split('#')[0],edited,nested,ir,ir,host+'/source']);assert.deepEqual(errors,[])
 console.log('PASS IR website paste + Ctrl+click; split preview bare URL; only seven deliberate, locally intercepted navigations')
}finally{
 await confirmClosed(ctx,browser,svc,port)
 if(path.dirname(dir)===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('localmd-web-links-'))await fs.rm(dir,{recursive:true,force:true})
}
