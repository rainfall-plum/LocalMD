// Isolated Chrome: native heading-level change preserves an authored explicit anchor.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {pathToFileURL} from 'node:url'
const repo=path.resolve(process.env.LOCALMD_STAGED_ROOT||process.cwd());process.chdir(repo)
const load=n=>import(pathToFileURL(path.join(repo,n)).href)
const {chromium}=await load('node_modules/playwright/index.mjs')
const {loadConfig}=await load('dist/server/config.js'),{createServer}=await load('dist/server/server.js')
const tempRoot=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(tempRoot,'LocalMD-heading-anchor-')),notes=path.join(tmp,'notes')
const out=process.env.LOCALMD_HEADING_ANCHOR_EVIDENCE
const modes={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'},bytes=s=>Buffer.from('\uFEFF'+s.replaceAll('\n','\n'))
const source=m=>['# Anchor document '+m,'[Jump to explicit anchor](#custom-'+m+')',...Array.from({length:24},(_,i)=>'Short line '+i+'.'),'## Anchored **title** {custom-'+m+'}','Tail sentinel.'].join('\n\n')+'\n'
const level=(m,n,top=1)=>source(m).replace('# Anchor document','#'.repeat(top)+' Anchor document').replace('## Anchored', '#'.repeat(n)+' Anchored')
const natural=['# Natural','[Jump to second](#repeated-1)',...Array.from({length:25},(_,i)=>'First '+i+'.'),'## Repeated',...Array.from({length:26},(_,i)=>'Middle '+i+'.'),'## Repeated','Tail duplicate.'].join('\n\n')+'\n'
let service,browser,ctx,p,port
const report={repo,groups:[],errors:[],external:[],writes:[],port:null}
const until=async(fn,label)=>{for(let i=0;i<90;i++){if(await fn())return;await new Promise(r=>setTimeout(r,50))}throw Error('timed out '+label)}
try{
 await fs.mkdir(notes);if(out)await fs.mkdir(out,{recursive:true})
 for(const m of Object.keys(modes))await fs.writeFile(path.join(notes,m+'.md'),bytes(source(m)))
 await fs.writeFile(path.join(notes,'natural.md'),bytes(natural))
 const cfg=loadConfig(path.join(repo,'localmd.example.yaml'));cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 port=await new Promise((r,j)=>{const s=net.createServer().once('error',j).listen(0,'127.0.0.1',()=>{const v=s.address().port;s.close(()=>r(v))})});assert.notEqual(port,17680);cfg.server.port=port;report.port=port
 service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
 browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 ctx=await browser.newContext({viewport:{width:1440,height:900}});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.external.push(r.request().url());return r.abort()})
 p=await ctx.newPage();p.setDefaultTimeout(8500);p.on('pageerror',e=>report.errors.push(e.message));p.on('response',r=>{if(r.request().method()==='PUT'&&r.url().endsWith('/content'))report.writes.push(r.status())})
 const fr=p.frameLocator('iframe.lmd-editor'),b=n=>p.getByRole('button',{name:n,exact:true}),expand=fr.getByRole('button',{name:'展开标题级别菜单',exact:true}),menu=fr.locator('#lmd-heading-levels')
 const pane=m=>fr.locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible')
 const heading=(m,n)=>pane(m).locator('h'+n).filter({hasText:'Anchored'})
 const ready=async m=>{await fr.locator('html[data-mode='+m+']').waitFor();await pane(m).waitFor();await fr.locator('#editor:not(.locked)').waitFor();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()}
 const raw=async m=>m==='sv'?await pane(m).inputValue():await pane(m).locator('h1,h2,h3,h4,h5,h6').filter({hasText:'Anchored'}).evaluate(h=>({tag:h.tagName,anchor:h.getAttribute('data-id'),markers:Array.from(h.querySelectorAll('[data-type=heading-id]')).map(e=>e.textContent),text:h.textContent}))
 const selected=async(m,n)=>{
  if(m==='sv'){
   await pane(m).focus()
   // Keep native caret on the visible source row; use the shortest path
   // from the end for first entry. No DOM mutation or synthetic input.
   const value=await pane(m).inputValue(),lines=value.split('\n'),row=lines.findIndex(line=>line.startsWith('#'.repeat(n)+' Anchored '))
   assert.ok(row>=0)
   const at=lines.slice(0,row).reduce((n,s)=>n+s.length+1,0),end=at+lines[row].length
   let caret=await pane(m).evaluate(e=>e.selectionStart)
   if(caret<at||caret>end){
     await p.keyboard.press('Control+End')
     for(let i=lines.length-1;i>row;i--)await p.keyboard.press('ArrowUp')
   }
   await p.keyboard.press('End')
   caret=await pane(m).evaluate(e=>e.selectionStart);assert.ok(caret>=at&&caret<=end,'native caret in source heading')
  }else{await heading(m,n).click()}
 }
 const expect=async(m,n,top=1)=>{
  await until(async()=>m==='sv'?(await pane(m).inputValue()).split('\n').some(line=>line.startsWith('#'.repeat(n)+' Anchored ')):await heading(m,n).count()===1,m+' h'+n)
  const value=await raw(m)
  if(m==='sv')assert.equal(value,level(m,n,top),'native source exactly preserves explicit ID')
  else if(m==='wysiwyg')assert.equal(value.anchor,'custom-'+m)
  else assert.equal(value.markers.join('').trim(),'{custom-'+m+'}')
  if(m!=='sv')assert.equal(await pane(m).locator('h1,h2,h3,h4,h5,h6').first().evaluate(h=>Number(h.tagName[1])),top)
 }
 const manual=async(m,from,to)=>{await selected(m,from);await expand.click();await menu.locator('button[data-tag=h'+to+']').click();await expect(m,to)}
 const action=async(m,from,act,to,top=1)=>{await selected(m,from);await expand.click();await menu.locator('button[data-lmd-heading-action='+act+']').click();await expect(m,to,top)}
 const save=async(m)=>{await selected(m,4);const r=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content'));await p.keyboard.press('Control+s');assert.equal((await r).status(),200);return fs.readFile(path.join(notes,m+'.md'))}
 await p.goto(service.ticket());await p.getByRole('combobox',{name:'搜索文件',exact:true}).waitFor()
 for(const m of Object.keys(modes)){
   await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件',exact:true}).fill(m+'.md');await p.getByRole('option').filter({hasText:m+'.md'}).click();await p.waitForFunction(m=>document.title===m,m);await b(modes[m]).click();await ready(m);await expect(m,2)
   const before=await raw(m);await manual(m,2,4);const after=await raw(m)
   await selected(m,4);await p.keyboard.press('Control+z');await expect(m,2)
   await p.keyboard.press('Control+y');await expect(m,4)
   await manual(m,4,5);await manual(m,5,4)
   await action(m,4,'promote',3);await action(m,3,'demote',4,2);await action(m,4,'reset',2)
   await manual(m,2,4)
   const saved=await save(m),exact=saved.equals(bytes(level(m,4))),group={mode:m,before,after,exact}
   report.groups.push(group);console.log(JSON.stringify(group));if(out){await fs.writeFile(path.join(out,m+'-actual.md'),saved);await fs.writeFile(path.join(out,m+'-expected.md'),bytes(level(m,4)));await p.screenshot({path:path.join(out,m+'.png'),animations:'disabled'})}
   {
     assert.deepEqual(saved,bytes(level(m,4)),m+' exact custom anchor and neighbor bytes')
     await p.reload();await p.waitForFunction(m=>document.title===m,m);await b(modes[m]).click();await ready(m);await b('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()
     await fr.locator('html[data-reading=yes]').waitFor();const preview=fr.locator('.vditor-preview > .vditor-reset:visible')
     const target=preview.getByRole('heading',{name:'Anchored title',exact:true}),link=preview.getByRole('link',{name:'Jump to explicit anchor',exact:true})
     await link.scrollIntoViewIfNeeded()
     assert.ok(await target.evaluate(h=>h.getBoundingClientRect().top>innerHeight),'test starts with the target below the viewport')
     await link.click();await until(()=>target.evaluate(h=>{const r=h.getBoundingClientRect(),v=h.closest('.vditor-content')?.getBoundingClientRect();return !!v&&r.height>0&&r.top>=v.top-2&&r.bottom<=Math.min(v.bottom,innerHeight)+2}),m+' exact explicit anchor navigation')
     await b('退出阅读模式').click();await ready(m)
   }
 }
 // No explicit ID must be invented for ordinary duplicate titles. Their
 // generated second-fragment alias remains valid after changing the first.
 await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件',exact:true}).fill('natural.md');await p.getByRole('option').filter({hasText:'natural.md'}).click();await p.waitForFunction(()=>document.title==='natural');await b(modes.wysiwyg).click();await ready('wysiwyg')
 const duplicate=pane('wysiwyg').getByRole('heading',{name:'Repeated',exact:true});assert.equal(await duplicate.count(),2)
 assert.ok((await duplicate.evaluateAll(nodes=>nodes.map(e=>e.getAttribute('data-id')))).every(id=>!id))
 await duplicate.first().click();await expand.click();await menu.locator('button[data-tag=h4]').click()
 await until(()=>duplicate.first().evaluate(e=>e.tagName==='H4'),'first ordinary heading H4')
 assert.ok((await duplicate.evaluateAll(nodes=>nodes.map(e=>e.getAttribute('data-id')))).every(id=>!id))
 const savedNatural=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content'));await p.keyboard.press('Control+s');assert.equal((await savedNatural).status(),200)
 assert.deepEqual(await fs.readFile(path.join(notes,'natural.md')),bytes(natural.replace('## Repeated','#### Repeated')))
 await p.reload();await ready('wysiwyg');await b('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await fr.locator('html[data-reading=yes]').waitFor()
 const preview=fr.locator('.vditor-preview > .vditor-reset:visible'),second=preview.getByRole('heading',{name:'Repeated',exact:true}).nth(1)
 await preview.getByRole('link',{name:'Jump to second',exact:true}).click()
 await until(()=>second.evaluate(e=>{const r=e.getBoundingClientRect(),v=e.closest('.vditor-content')?.getBoundingClientRect();return !!v&&r.top>=v.top-2&&r.bottom<=Math.min(v.bottom,innerHeight)+2}),'ordinary duplicate alias jump')
 report.groups.push({mode:'generated-duplicate-control',exact:true});if(out)await p.screenshot({path:path.join(out,'natural-duplicate.png'),animations:'disabled'})
 assert.ok(report.groups.every(g=>g.exact))
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}finally{
 await ctx?.close();await browser?.close();await service?.close();const resolved=await fs.realpath(tmp);assert.equal(path.dirname(resolved),tempRoot);assert.ok(path.basename(resolved).startsWith('LocalMD-heading-anchor-'));await fs.rm(resolved,{recursive:true,force:true,maxRetries:3});if(out)await fs.writeFile(path.join(out,'heading-anchor-report.json'),JSON.stringify(report,null,2))
}
