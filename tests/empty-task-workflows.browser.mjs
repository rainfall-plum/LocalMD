// Real Chrome empty-task lifecycle, clipboard, rendering and source receipt.
// All documents and service state are synthetic and isolated.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const wrap=s=>'# Task lifecycle\n\nBEFORE_KEEP\n\n'+s+'\n\nAFTER_KEEP\n'
const names=['clear-open','clear-checked','dynamic-toggle','copy-last','single-paste','preview','deep-toggle','opaque']
const modes=['wysiwyg','ir']
const cases=names.flatMap(n=>modes.map((m,i)=>({name:n,mode:m,id:n+'-'+m,bom:i===0,crlf:i===0}))).filter(c=>process.argv.length<=2||process.argv.slice(2).some(x=>new RegExp(x).test(c.id)))
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s4-empty-workflows-')),notes=path.join(root,'notes')
const report={cases:[],errors:[],external:[],cleanup:{}},out=process.env.QA_EVIDENCE,wait=ms=>new Promise(r=>setTimeout(r,ms))
const bytes=(s,c)=>Buffer.from((c.bom?'\ufeff':'')+(c.crlf?s.replaceAll('\n','\r\n'):s))
const sample=c=>c.name==='clear-open'?wrap('- [ ] Existing\n- [X] Peer'):
 c.name==='clear-checked'?wrap('- [X] Existing\n- [ ] Peer'):
 c.name==='dynamic-toggle'?wrap('- [ ] Existing'):
 c.name==='copy-last'?'- [ ] FIRST\n- [x] \n':
 c.name==='single-paste'?wrap('PLACEHOLDER'):
 c.name==='preview'?wrap('- [ ] \n- [x] \n- [ ]\n\n> - [X] \n\n- [ ] \n  - Child'):
 c.name==='deep-toggle'?wrap('- Parent\n  - Child\n    - [x] \n      - Leaf'):
 wrap('~~~text\n- [ ] \n- [x] \n~~~\n\n- [ ]\n- \\[ ] \n- [ ]Literal\n\n- [X] ')
let svc,browser,ctx
try{
 await fs.mkdir(notes);await fs.writeFile(path.join(notes,'000-Start.md'),'# Start\n')
 for(const c of cases){await fs.writeFile(path.join(notes,c.id+'.md'),bytes(sample(c),c));if(c.name==='copy-last')await fs.writeFile(path.join(notes,c.id+'-paste.md'),bytes('\n',c))}
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')});cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.save.draftDelayMs=160;cfg.save.draftMaxWaitMs=440;cfg.ui.mode='wysiwyg'
 const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=s.address().port;await new Promise(r=>s.close(r));svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port});browser=await chromium.launch({headless:true,channel:'chrome'});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1360,height:850}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false')})
 for(const c of cases){
  const r={id:c.id,stage:'open',requests:[],receipts:[],snapshots:[]};report.cases.push(r)
  const p=await ctx.newPage();p.setDefaultTimeout(13000);p.on('pageerror',e=>report.errors.push({id:c.id,message:e.message}))
  p.on('request',q=>{if(q.method()==='PUT'&&/\/(?:content$|drafts\/)/.test(new URL(q.url()).pathname))r.requests.push({path:new URL(q.url()).pathname,text:q.postDataJSON()?.text})})
  p.on('response',q=>{if(q.request().method()==='PUT'&&/\/(?:content$|drafts\/)/.test(new URL(q.url()).pathname))r.receipts.push({path:new URL(q.url()).pathname,status:q.status()})})
  const file=path.join(notes,c.id+'.md'),original=sample(c),f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),pane=()=>f.locator('.vditor-'+c.mode+' > .vditor-reset:visible'),raw=()=>f.locator('textarea.vditor-sv:visible')
  const switchMode=async m=>{await p.getByRole('button',{name:labels[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
  const open=async id=>{await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(id+'.md');await p.getByRole('option').filter({hasText:id+'.md'}).first().click();await p.waitForFunction(v=>document.title===v,id);await ready();await switchMode(c.mode)}
  const guard=()=>f.getByRole('button',{name:'\u5141\u8bb8\u8f6c\u6362',exact:true})
  const snapshot=async()=>{const data=await pane().evaluate(e=>[...e.querySelectorAll('li')].map(n=>({own:[...n.childNodes].filter(x=>!(x instanceof Element&&x.matches('ol,ul'))).map(x=>x.textContent).join(''),boxes:[...n.querySelectorAll('input[type=checkbox]')].filter(cb=>cb.closest('li')===n).map(cb=>cb.checked),html:n.outerHTML.slice(0,400)})));assert.ok(!JSON.stringify(data).includes('LMDEMPTYTASK'));r.snapshots.push(data);return data}
  const states=async expected=>assert.deepEqual((await snapshot()).map(x=>x.boxes),expected)
  const save=async (expected,target=file)=>{const count=r.requests.filter(x=>x.path.endsWith('/content')).length;const got=p.waitForResponse(q=>q.request().method()==='PUT'&&q.url().endsWith('/content'));await p.keyboard.press('Control+s');const res=await got;assert.equal(res.status(),200);assert.equal(await res.finished(),null);assert.equal(res.request().postDataJSON().text,expected);assert.deepEqual(await fs.readFile(target),bytes(expected,c));assert.equal(r.requests.filter(x=>x.path.endsWith('/content')).length,count+1);assert.ok(!expected.includes('LMDEMPTYTASK'));r.sha=createHash('sha256').update(await fs.readFile(target)).digest('hex')}
  const clickLabel=async text=>{const node=pane().getByText(text,{exact:false}).filter({visible:true}).last();await node.scrollIntoViewIfNeeded();const xy=await node.evaluate((e,text)=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){const i=n.data.indexOf(text);if(i<0)continue;const range=document.createRange();range.setStart(n,i+text.length-1);range.setEnd(n,i+text.length);const b=range.getBoundingClientRect();if(b.width&&b.height)return [b.x+b.width*.8,b.y+b.height/2]}throw Error('fixture glyph unavailable')},text);const b=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(b.x+xy[0],b.y+xy[1]);await p.keyboard.press('End')}
  const reload=async()=>{await p.reload();await ready();await switchMode(c.mode);await wait(150)}
  try{
   await p.goto(svc.ticket());await ready();await open(c.id);await wait(250)
   // Existing non-task normalization may still require the standard guard.
   // Never silently authorize it; the two basic empty tasks must open directly.
   if(['clear-open','clear-checked','dynamic-toggle','copy-last','single-paste','deep-toggle'].includes(c.name))assert.equal(await guard().isVisible(),false,'unexpected conversion guard')
   assert.deepEqual(await fs.readFile(file),bytes(original,c));assert.equal(r.requests.length,0)
   if(c.name.startsWith('clear-')){
    const checked=c.name==='clear-checked';await states([[checked],[!checked]])
    r.stage='clear';await clickLabel('Existing');for(let i=0;i<8;i++)await p.keyboard.press('Shift+ArrowLeft')
    const sel=await pane().evaluate(()=>getSelection().toString());assert.equal(sel,'Existing');await p.keyboard.press('Backspace');await wait(260)
    const cleared=original.replace('Existing','');await states([[checked],[!checked]]);assert.deepEqual(await fs.readFile(file),bytes(original,c));await save(cleared)
    r.stage='undo';await p.keyboard.press('Control+z');await wait(260);await states([[checked],[!checked]]);assert.ok((await snapshot())[0].own.includes('Existing'));await save(original)
    r.stage='redo';await p.keyboard.press('Control+y');await wait(260);await states([[checked],[!checked]]);assert.equal((await snapshot())[0].own.trim(),'');await save(cleared)
    r.stage='reopen';await reload();await states([[checked],[!checked]]);assert.equal((await snapshot())[0].own.trim(),'')
   }else if(c.name==='dynamic-toggle'){
    r.stage='enter';await clickLabel('Existing');await p.keyboard.press('Enter');await wait(220);await states([[false],[false]])
    const checkbox=pane().locator('input[type=checkbox]').nth(1)
     r.hitBefore=await checkbox.evaluate(e=>{const b=e.getBoundingClientRect(),points=[]
       for(const x of [.2,.5,.8])for(const y of [.2,.5,.8]){const hit=e.ownerDocument.elementFromPoint(b.x+b.width*x,b.y+b.height*y);points.push(hit===e)}
       return {self:points.every(Boolean),points,x:b.x+b.width/2,y:b.y+b.height/2}
     })
     assert.equal(r.hitBefore.self,true,'real checkbox must receive all nine pointer hits immediately after Enter, without dismissing context strip')
     const frameBox=await p.locator('iframe.lmd-editor').boundingBox()
     await p.mouse.click(frameBox.x+r.hitBefore.x,frameBox.y+r.hitBefore.y)
     await wait(250);await states([[false],[true]]);const expected=original.replace('Existing','Existing\n- [X] ');await save(expected);await reload();await states([[false],[true]])
   }else if(c.name==='copy-last'){
    r.stage='copy';await states([[false],[true]]);await clickLabel('FIRST');await p.keyboard.press('Control+a')
    const copied=await pane().evaluate(()=>{const s=getSelection(),range=s.getRangeAt(0),t=document.createElement('div');t.append(range.cloneContents());return {text:s.toString(),boxes:[...t.querySelectorAll('li.vditor-task input')].map(n=>n.hasAttribute('checked'))}})
    r.selection=copied;assert.deepEqual(copied.boxes,[false,true]);await p.keyboard.press('Control+c')
    r.clipboard=await p.evaluate(()=>navigator.clipboard.readText());assert.equal(r.clipboard,'- [ ] FIRST\n- [x] ','clipboard exact final separator')
    assert.deepEqual(await fs.readFile(file),bytes(original,c));assert.equal(r.requests.length,0)
    r.stage='paste';await open(c.id+'-paste');await pane().click();await p.keyboard.press('Control+v');await wait(400);await states([[false],[true]])
    const target=path.join(notes,c.id+'-paste.md');assert.deepEqual(await fs.readFile(target),bytes('\n',c));await save(r.clipboard+'\n',target);await reload();await states([[false],[true]])
   }else if(c.name==='single-paste'){
    r.stage='paste-single';await clickLabel('PLACEHOLDER');await p.keyboard.press('Shift+Home');assert.equal(await pane().evaluate(()=>getSelection().toString()),'PLACEHOLDER')
    await p.evaluate(()=>navigator.clipboard.writeText('- [X] \t'));await p.keyboard.press('Control+v');await wait(350);await states([[true]])
    const expected=original.replace('PLACEHOLDER','- [X] \t');assert.deepEqual(await fs.readFile(file),bytes(original,c));await save(expected);await reload();await states([[true]])
   }else if(c.name==='preview'||c.name==='opaque'){
    r.stage='preview';await switchMode('sv');const preview=f.locator('.vditor-preview .vditor-reset')
    const expected=c.name==='preview'?[false,true,true,false]:[true]
    await preview.locator('input[type=checkbox]').nth(expected.length-1).waitFor();assert.deepEqual(await preview.locator('input[type=checkbox]').evaluateAll(a=>a.map(x=>x.checked)),expected)
    assert.ok(await preview.locator('input[type=checkbox]').evaluateAll(a=>a.every(x=>x.disabled)));assert.equal(await raw().inputValue(),original)
    await switchMode(c.mode);await p.getByRole('button',{name:'\u66f4\u591a',exact:true}).click();await p.getByRole('menuitemcheckbox',{name:'\u9605\u8bfb\u6a21\u5f0f',exact:true}).click()
    await f.locator('html[data-reading=yes]').waitFor();await preview.locator('input[type=checkbox]').nth(expected.length-1).waitFor();assert.deepEqual(await preview.locator('input[type=checkbox]').evaluateAll(a=>a.map(x=>x.checked)),expected)
    assert.ok(await preview.locator('input[type=checkbox]').evaluateAll(a=>a.every(x=>x.disabled)))
    assert.ok(!((await preview.textContent())||'').includes('LMDEMPTYTASK'));assert.deepEqual(await fs.readFile(file),bytes(original,c));assert.equal(r.requests.length,0)
   }else if(c.name==='deep-toggle'){
    r.stage='deep';await states([[],[],[true],[]]);await pane().locator('input[type=checkbox]').click();await wait(250);await states([[],[],[false],[]])
    const expected=original.replace('[x] ','[ ] ');await save(expected);await reload();await states([[],[],[false],[]])
   }
   r.pass=true;r.stage='done'
  }catch(e){r.error=String(e.stack||e).slice(0,1200);r.disk=await fs.readFile(file,'utf8').catch(()=>null)}
  finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));console.log(JSON.stringify({id:c.id,pass:r.pass,stage:r.stage,error:r.error,clipboard:r.clipboard,receipts:r.receipts,sha:r.sha}))}
 }
}finally{
 report.cleanup.pages=ctx?.pages().length;await ctx?.close();await browser?.close();await svc?.close()
 if(svc){const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(Number(new URL(svc.origin).port),'127.0.0.1',r));await new Promise(r=>s.close(r));report.cleanup.portReleased=true}
 const rp=await fs.realpath(root);if(path.dirname(rp).toLowerCase()===(await fs.realpath(os.tmpdir())).toLowerCase()&&path.basename(rp).startsWith('localmd-s4-empty-workflows-')){await fs.rm(rp,{recursive:true,force:true,maxRetries:4});report.cleanup.removed=true}
 if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.ok(report.cases.every(x=>x.pass),JSON.stringify(report.cases.filter(x=>!x.pass).map(x=>[x.id,x.stage,x.error])))
