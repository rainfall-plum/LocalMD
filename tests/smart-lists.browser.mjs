// Actual list typing/selection through LocalMD's isolated browser editor; no editor mutation by script.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const prefix='BeforeGuard\n\n',suffix='\n\nAfterGuard\n'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const decode=b=>b.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n')
import {cases,rawSource,sourceListCases} from './smart-lists-cases.mjs'
import {quoteCases} from './list-quote-cases.mjs'
const viewports={width:1366,height:900}, report={cases:[],errors:[],external:[]}
const chosen=(process.env.CASES||'').split(',').filter(Boolean)
const modes=(process.env.MODES||'wysiwyg,ir,sv').split(',')
const evidence=process.env.QA_EVIDENCE, dir=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-smart-lists-')),notes=path.join(dir,'notes')
const selected=[...cases,...quoteCases].filter(c=>!chosen.length||chosen.includes(c.id))
const canonical=s=>s.replace(/^( *[-*+] \[)X(\] )/gm,'$1x$2').replace(/^( *)(?:\*|\+) /gm,'$1- ').replace(/^( *)(\d+)[.)] /gm,'$1$2. ')
let svc,browser,ctx
try{
 await fs.mkdir(notes)
 for(const m of modes)for(const c of selected)await fs.writeFile(path.join(notes,'q-'+m+'-'+c.id+'.md'),bytes(prefix+c.body+suffix))
 await fs.writeFile(path.join(notes,'000-start.md'),bytes('Bootstrap file\n'))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}]; Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')}); cfg.lan.sharesFile=path.join(dir,'shares.yaml'); cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:viewports});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else{window.klog=[];addEventListener('keydown',e=>window.klog.push([e.key,e.isTrusted]),true)}})
 if(selected.some(c=>c.keys.some(k=>k.startsWith('paste:')||k==='copy-quote')))await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin})
 const bootstrap=await ctx.newPage();await bootstrap.goto(svc.ticket());await bootstrap.waitForFunction(()=>document.querySelector('.lmd-editor')||document.querySelector('.sidebar'));const docs=await bootstrap.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('Catalog '+r.status);return (await r.json()).docs});await bootstrap.close();
 for(const m of modes)for(const c of selected){
  const srcCase=m==='sv'&&sourceListCases.find(([id])=>id===c.id)
  if(m==='sv'&&c.richOnly)continue
  if(m==='sv' && c.keys.some(k=>k==='Tab'||k==='Shift+Tab')&&!srcCase&&c.raw===undefined) continue
  const p=await ctx.newPage(), title='q-'+m+'-'+c.id,file=path.join(notes,title+'.md'), raw=prefix+c.body+suffix, rec={id:c.id,mode:m};report.cases.push(rec);p.on('pageerror',e=>report.errors.push(title+': '+e.message));p.setDefaultTimeout(7500)
  try{
   const id=docs.find(d=>d.path===title+'.md')?.docId;assert(id,'missing fixture row');const url=new URL(svc.origin);url.searchParams.set('doc',id)
   rec.stage='open target'
   const opening=performance.now()
   await p.goto(url.href);await p.waitForFunction(t=>document.title===t,title,{timeout:6000})
   rec.openMs=Math.round(performance.now()-opening)
   const target=svc.origin+'/api/docs/'+encodeURIComponent(id)+'/content'
   const isContentPut=req=>req.method()==='PUT'&&req.url()===target
   const draftPrefix=svc.origin+'/api/docs/'+encodeURIComponent(id)+'/drafts/'
   rec.contentPuts=0;rec.draftPuts=0;rec.saves=[]
   p.on('request',req=>{
    if(isContentPut(req))rec.contentPuts++
    if(req.method()==='PUT'&&req.url().startsWith(draftPrefix))rec.draftPuts++
   })
   const initial=await fs.stat(file,{bigint:true})
   rec.stage='editor interaction'
   await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();if(m!=='wysiwyg')await p.getByRole('button',{name:names[m],exact:true}).click()
   const f=p.frameLocator('iframe.lmd-editor'), iframe=()=>p.frames().find(fr=>fr.url().includes('/editor.html'))
   await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const scope=f.locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible')
   const place=async(text,offset)=>{
   if(m==='sv'){await scope.click();await scope.evaluate((e,[t,o])=>{const i=e.value.indexOf(t);if(i<0)throw Error('missing');e.setSelectionRange(i+o,i+o)},[text,offset])}
   else {
    const xy=await scope.evaluate((e,[t,o])=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){let i=n.data.indexOf(t);if(i<0)continue;const r=document.createRange(),j=i+o,left=o<t.length;r.setStart(n,left?j:j-1);r.setEnd(n,left?j+1:j);let b=r.getBoundingClientRect();if(b.width>0&&b.height>0)return [left?b.left+.1:b.right-.1,b.top+b.height*.5]}throw Error('missing visible token '+t)},[text,offset]);const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+xy[0],box.y+xy[1]);
   }
   };await place(c.text,c.offset)
   const getPos=()=>iframe().evaluate(()=>{if(document.activeElement instanceof HTMLTextAreaElement){const e=document.activeElement;return [e.value.slice(Math.max(0,e.selectionStart-12),e.selectionStart),e.value.slice(e.selectionEnd,e.selectionEnd+12)]}const s=getSelection(),n=s.anchorNode;return [n?.textContent?.slice(0,s.anchorOffset).replaceAll('\u200b',''),n?.textContent?.slice(s.anchorOffset).replaceAll('\u200b',''),s.isCollapsed,n?.parentElement?.tagName]})
   if(m!=='sv'&&['nested-tail-enter','continuation-deep','continuation-fresh-strike'].includes(c.id)){
     rec.firstClick=await getPos();assert(c.offset===c.text.length,'verified boundary fixture is label end');
     await p.keyboard.press('End');const actual=await getPos();assert(actual[0]?.endsWith(c.text)&&actual[1]===''&&actual[2]===true,'real click + End establishes requested initial caret');
   }
   rec.before=await getPos();assert(await scope.evaluate(e=>e.isContentEditable || (e instanceof HTMLTextAreaElement&&!e.readOnly)),'fixture not editable');if(process.env.LIST_DEBUG)rec.beforeDom=await scope.evaluate(e=>e.innerHTML)
   for(const key of c.keys){if(key.startsWith('at:')){const [,t,o]=key.split(':');await place(t,Number(o)||0)}else if(key.startsWith('tool:')){const tool=f.locator(`button[data-type="${key.slice(5)}"]`);if(!await tool.isVisible())await f.getByRole('button',{name:'更多格式',exact:true}).click();await tool.click()}else if(key==='copy-quote'){
    await p.keyboard.press('Control+c');rec.clipboard=await p.evaluate(()=>navigator.clipboard.readText())
    assert.match(rec.clipboard,/^\\?> Q$/u,'copy lost the visible literal')
   }else if(key.startsWith('paste:')&&process.env.LIST_PASTE_EVENT==='1'){await scope.evaluate((el,text)=>{const data=new DataTransfer();data.setData('text/plain',text);el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))},key.slice(6))
   }else if(key.startsWith('paste:')){await p.evaluate(t=>navigator.clipboard.writeText(t),key.slice(6));await p.keyboard.press('Control+v')}else if(key.startsWith('type:'))await p.keyboard.type(key.slice(5),{delay:15});else if(key.startsWith('insert:'))await p.keyboard.insertText(key.slice(7));else await p.keyboard.press(key)}
   rec.after=await getPos();await p.waitForTimeout(220);if(process.env.LIST_DEBUG)rec.afterDom=await scope.evaluate(e=>e.innerHTML)
   // A disk read alone can succeed on the previous version while Ctrl+S is still in flight.
   // Observe this document's response (including failures), then compare its payload to disk.
   const save=async(stage,expectWrite=true)=>{
    rec.stage=stage
    const sample={stage,expected:expectWrite?'write':'no-write'};rec.saves.push(sample)
    const start=performance.now(),prior=rec.contentPuts
    if(expectWrite){
     const [res]=await Promise.all([
      p.waitForResponse(r=>isContentPut(r.request()),{timeout:15000}),
      p.keyboard.press('Control+s')
     ])
     sample.status=res.status();assert.ok(res.ok(),stage+': content PUT returned '+res.status())
     const completion=await res.finished();assert.equal(completion,null,stage+': incomplete content PUT response')
     const text=res.request().postDataJSON()?.text;assert.equal(typeof text,'string',stage+': missing saved text')
     const b=await fs.readFile(file)
     assert.deepEqual(b,bytes(text),stage+': content PUT differs from disk (including BOM/CRLF)')
     assert.equal(rec.contentPuts,prior+1,stage+': expected one original write')
     sample.ms=Math.round(performance.now()-start)
     return decode(b)
    }
    // Clean navigation must acknowledge Ctrl+S, without silently rewriting identical bytes.
    await p.keyboard.press('Control+s')
    await p.getByText('原文件已是最新版本',{exact:true}).waitFor({timeout:15000})
    await p.waitForTimeout(cfg.save.draftDelayMs+100)
    assert.equal(rec.contentPuts,0,stage+': navigation issued a content PUT')
    assert.equal(rec.draftPuts,0,stage+': navigation issued a draft PUT')
    const b=await fs.readFile(file)
    assert.deepEqual(b,bytes(raw),stage+': clean document bytes changed')
    assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,initial.mtimeNs,stage+': clean file rewritten')
    sample.ms=Math.round(performance.now()-start)
    return decode(b)
   }
   rec.disk=await save('initial save',!c.nav);rec.keys=await iframe().evaluate(()=>window.klog);assert(rec.keys.some(a=>a[1]));assert(rec.disk.startsWith(prefix)&&rec.disk.endsWith(suffix),'untouched outer text changed')
   rec.body=rec.disk.slice(prefix.length,-suffix.length)
   if(c.scope && m!=='sv'){
    assert.equal(await scope.locator('blockquote').count(),c.quotes,'wrong number of rendered blockquotes')
    assert.ok(await scope.locator(c.scope).count(),'expected rendered structure '+c.scope)
   }
   if(m==='sv')assert.equal(rec.body,srcCase?(srcCase[1]??c.expect):(c.raw??rawSource(c)));else if(c.expect!==null)assert.equal(canonical(rec.body),canonical(c.expect))
   else{assert(rec.body.includes('ALPHA')&&rec.body.includes('BRAVO'));assert(rec.body.includes('\n'));assert.equal(rec.body.match(/^ *([-*+]|\d+[.)]) /gm)?.length,1)}
   if(c.nav){assert.equal(rec.disk,raw);assert.deepEqual(rec.after,rec.before)}
   if(c.undo&&(m!=='sv'||srcCase)){await p.keyboard.press('Control+z');await p.waitForTimeout(210);rec.undo=await save('save undo');assert.equal(canonical(rec.undo),canonical(raw),'undo');await p.keyboard.press('Control+y');await p.waitForTimeout(210);rec.redo=await save('save redo');assert.equal(rec.redo,rec.disk,'redo');await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await p.getByRole('button',{name:names.sv,exact:true}).click();const ta=p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible');await ta.waitFor();assert.equal(await ta.inputValue(),rec.disk,'reopen in source mode should show the saved contents');rec.reopened=true}
   rec.pass=true
  }catch(e){rec.host=await p.locator('body').innerText().then(t=>t.slice(-500)).catch(()=>null);rec.error=String(e.message).slice(0,350);rec.actual=decode(await fs.readFile(file))}
  finally{await p.close();console.log(title,rec.pass?'PASS':JSON.stringify([rec.body,rec.error]));if(evidence)await fs.writeFile(evidence,JSON.stringify(report,null,2))}
 }
}finally{await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{});await fs.rm(dir,{recursive:true,force:true});if(evidence)await fs.writeFile(evidence,JSON.stringify(report,null,2))}
assert.equal(report.errors.length,0,report.errors.join(';'));assert.equal(report.external.length,0);assert(report.cases.every(x=>x.pass),'list expectations failed')
