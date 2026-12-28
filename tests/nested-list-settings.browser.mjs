// Owner settings -> real editor/reader -> preference persistence and physical Markdown.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {LanPolicy} from '../dist/server/lan-policy.js'
import {createVisitorRoutes} from '../dist/server/lan-server.js'
import {Storage} from '../dist/server/storage.js'
import {createServer} from '../dist/server/server.js'
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-nested-')),notes=path.join(temp,'notes'),file=path.join(notes,'list.md')
const body='# 列表\n\n1. 父项\n   1. 子项\n      1. 孙项\n   2. 后项\n2. 结尾\n\n- Bullet\n  1. 不同类型\n'
const bytes=Buffer.from('\ufeff'+body.replaceAll('\n','\r\n')),labels=['所见即所得','即时渲染','分屏预览']
let svc,browser,guest,store
const rows=[],writes=[],errors=[],receipts=[]
try{
 await fs.mkdir(notes);await fs.writeFile(file,bytes);const mtime=(await fs.stat(file,{bigint:true})).mtimeNs
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'lists',access:'edit',path:notes}];Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});cfg.lan.sharesFile=path.join(temp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg';cfg.save.mode='manual'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})})
 const p=await browser.newPage({viewport:{width:1380,height:900}}),f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),button=name=>p.getByRole('button',{name,exact:true})
 p.setDefaultTimeout(8500);p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(r.method()==='PUT'&&/\/(?:content|draft)(?:\?|$)/.test(r.url()))writes.push(r.url())})
 await p.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{errors.push('external request');return r.abort()})
 await p.goto(svc.ticket());await ready()
 async function choose(value){await button('设置').click();const d=p.getByRole('dialog',{name:'设置',exact:true});await d.getByRole('tab',{name:'编辑与保存',exact:true}).click()
  const group=d.getByRole('radiogroup',{name:'子级有序列表编号',exact:true});await group.getByRole('radio',{name:value==='decimal'?'1. 2. 3.':value==='lower-alpha'?'a. b. c.':'i. ii. iii.',exact:true}).locator('..').click()
  await p.keyboard.press('Escape');await d.waitFor({state:'hidden'});await ready()}
 async function measure(mode,style){const pane=f.locator(mode==='wysiwyg'||mode==='ir'?'.vditor-'+mode+' > .vditor-reset:visible':'.vditor-preview > .vditor-reset:visible')
  await pane.locator('li > ol').last().waitFor();// The reading preview can replace list elements between resolving an OL locator
  // and inspecting its handles. Take one DOM snapshot from the current pane.
  const styles=await pane.evaluate(root=>Array.from(root.querySelectorAll('ol'),e=>[e.parentElement.tagName,getComputedStyle(e).listStyleType,getComputedStyle(e.querySelector('li')).listStyleType]))
  assert(styles.length>=4,JSON.stringify(styles));for(const [parent,list,item]of styles){assert.equal(list,parent==='LI'?style:'decimal');assert.equal(item,list)}
  rows.push({mode,style,lists:styles.length});if(mode==='sv')assert.equal(await f.locator('textarea.vditor-sv').inputValue(),body)}
 await measure('wysiwyg','decimal')
 for(const style of ['lower-alpha','decimal','lower-roman']){
  await choose(style);for(const [i,mode]of ['wysiwyg','ir','sv'].entries()){await button(labels[i]).click();await f.locator('html[data-mode='+mode+']').waitFor({state:'attached'});await ready();await measure(mode,'decimal')}
  await button('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await f.locator('html[data-reading=yes]').waitFor({state:'attached'});await measure('reading','decimal');await button('退出阅读模式').click()
 }
 await p.reload();await ready();await button(labels[0]).click();await measure('wysiwyg','decimal')
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(await fs.readFile(file),bytes);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime)
 // Stage a new working copy through SV, then author independent sublists via
 // real Tab. Continuation/settings/reload must never repaint previous content.
 const stages=['wysiwyg','ir','sv'],words=['wys','ir','sv']
 const add='\n'+words.map(x=>'1. Parent'+x+'\n2. Child'+x+'\n').join('\nSeparate\n\n')
 await button(labels[2]).click();await ready();const area=f.locator('textarea.vditor-sv');await area.focus();await p.keyboard.press('Control+End');await p.keyboard.insertText(add)
 const save=async()=>{const receipt=p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'),{timeout:8000});await p.keyboard.press('Control+s');const res=await receipt;await res.finished();assert.equal(res.status(),200);receipts.push(res.status())}
 await save()
 for(const [i,m] of stages.entries()){
   const style=i===1?'lower-roman':'lower-alpha'
   await choose(style);await button(labels[i]).click();await ready()
   const child='Child'+words[i]
   let pane
   if(m==='sv'){await area.focus();await area.evaluate((t,x)=>{const a=t.value.indexOf(x)+2;assertDefined(a);t.setSelectionRange(a,a);function assertDefined(a){if(a<2)throw Error('missing child')}},child)}
   else{pane=f.locator('.vditor-'+m+' > .vditor-reset:visible');await pane.locator('li').filter({hasText:child}).last().click();await p.keyboard.press('End')}
   await p.keyboard.press('Tab');await p.waitForTimeout(500)
   if(m!=='sv'){
     const obs=await pane.locator('li > ol').filter({hasText:child}).last().evaluate(el=>[getComputedStyle(el).listStyleType,el.outerHTML]);assert.equal(obs[0],style,obs[1])
   }
   await save()
   let expected=style==='lower-alpha'?'a':'i'
   const token='<!-- localmd:ol:'+expected+' -->'
   let disk=(await fs.readFile(file,'utf8')).replaceAll('\r\n','\n');assert.ok(disk.includes(child+token),m+' '+disk)
   await p.keyboard.press('Control+z');await p.waitForTimeout(350);await save();assert.ok(!(await fs.readFile(file,'utf8')).includes(child+token),m+' undo')
   await p.keyboard.press('Control+y');await p.waitForTimeout(350);await save();assert.ok((await fs.readFile(file,'utf8')).includes(child+token),m+' redo')
   rows.push({mode:m,created:style,undo:true,redo:true})
 }
 await choose('decimal');await p.reload();await ready()
 for(const [i,m]of stages.entries()){await button(labels[i]).click();await ready()
   const pane=f.locator(m==='sv'?'.vditor-preview > .vditor-reset:visible':'.vditor-'+m+' > .vditor-reset:visible')
   for(const [j,x]of words.entries()){
     const list=pane.locator('li > ol').filter({hasText:'Child'+x}).last()
     await list.waitFor();assert.equal(await list.evaluate(e=>getComputedStyle(e).listStyleType),j===1?'lower-roman':'lower-alpha',m+' '+x+' '+await list.evaluate(e=>e.outerHTML))
   }
 }
 // Changing the default during an existing list must not split the run at Enter.
 await choose('lower-roman');await button(labels[0]).click();await ready()
 const wys=f.locator('.vditor-wysiwyg > .vditor-reset:visible')
 await wys.locator('li > ol > li').filter({hasText:'Childwys'}).last().click();await p.keyboard.press('End');await p.keyboard.press('Enter');await p.keyboard.insertText('NewSibling')
 await save();const existing=wys.locator('li > ol').filter({hasText:'NewSibling'}).last()
 assert.equal(await existing.evaluate(e=>getComputedStyle(e).listStyleType),'lower-alpha')
 assert.ok((await fs.readFile(file,'utf8')).includes('NewSibling'))
 assert.deepEqual(errors,[]);assert.ok(writes.length>0);writes.length=0
 // Restore independent original fixture for the guest projection verification.
 await p.close();await fs.writeFile(file,bytes)
 // Simulate a pre-upgrade alpha profile. An explicit decimal switch freezes the old
 // view even after reload; no migration should write to the document or create a draft.
 const migrated=await browser.newPage(),used=[]
 migrated.on('request',r=>{if(r.method()==='PUT'&&/\/(?:draft|content)$/.test(new URL(r.url()).pathname))used.push(r.url())})
 await migrated.addInitScript(()=>{if(!localStorage.getItem('test-seeded')){localStorage.setItem('localmd.ui.nestedOrderedMarkers','"lower-alpha"');localStorage.setItem('test-seeded','1')}})
 await migrated.goto(svc.ticket());const mf=migrated.frameLocator('iframe.lmd-editor'),ml=mf.locator('.vditor-wysiwyg li > ol').first()
 await ml.waitFor();assert.equal(await ml.evaluate(el=>getComputedStyle(el).listStyleType),'lower-alpha')
 await migrated.getByRole('button',{name:'设置',exact:true}).click();const md=migrated.getByRole('dialog',{name:'设置',exact:true})
 await md.getByRole('tab',{name:'编辑与保存',exact:true}).click();await md.getByRole('radio',{name:'1. 2. 3.',exact:true}).locator('..').click()
 await migrated.keyboard.press('Escape');assert.equal(await ml.evaluate(el=>getComputedStyle(el).listStyleType),'lower-alpha')
 await migrated.reload();await ml.waitFor();assert.equal(await ml.evaluate(el=>getComputedStyle(el).listStyleType),'lower-alpha')
 assert.deepEqual(used,[]);assert.deepEqual(await fs.readFile(file),bytes);await migrated.close()
 rows.push({mode:'upgraded-profile',old:'lower-alpha',newDefault:'decimal',reloaded:true,writes:used.length})
 const guestMtime=(await fs.stat(file,{bigint:true})).mtimeNs
 // A separate loopback guest server uses production read-only routes and its own preferences.
 const shareCfg={...cfg,storage:{...cfg.storage,stateDir:path.join(temp,'guest-state')}}
 await fs.writeFile(cfg.lan.sharesFile,'version: 1\nenabled: true\nfiles:\n  - root: lists\n    path: list.md\nfolders: []\nexcludeFiles: []\n')
 store=new Storage(shareCfg);await store.start();guest=await createVisitorRoutes({files:store,policy:new LanPolicy(cfg.lan.sharesFile),web:path.resolve('dist/web')})
 const url=await guest.listen({host:'127.0.0.1',port:0}),g=await browser.newPage()
 const docs=await (await fetch(url+'/api/visitor/catalog')).json();assert.equal(docs.docs.length,1)
 g.setDefaultTimeout(9000);g.on('pageerror',e=>errors.push(e.message))
 g.on('request',r=>{if(r.url().includes('/api/')&&r.method()!=='GET')writes.push(r.url())})
 await g.goto(url+'/?doc='+docs.docs[0].id)
 const gf=g.frameLocator('iframe[title="Markdown 阅读器"]')
 const gmeasure=async style=>{await gf.locator('.vditor-preview li > ol').last().waitFor()
   const obs=await gf.locator('.vditor-preview').evaluate(root=>Array.from(root.querySelectorAll('li > ol'),e=>getComputedStyle(e).listStyleType));assert.deepEqual(obs,Array(3).fill(style))
   assert.equal(await gf.locator('textarea.vditor-sv:visible,.vditor-toolbar:visible').count(),0);rows.push({mode:'guest',style,lists:obs.length})}
 await gmeasure('decimal');await g.getByRole('button',{name:'阅读设置',exact:true}).click()
 await g.getByRole('radiogroup',{name:'子级有序列表编号'}).getByRole('radio',{name:'a. b. c.'}).locator('..').click()
 await g.keyboard.press('Escape');await gmeasure('lower-alpha');await g.reload();await gmeasure('lower-alpha')
 await g.close();assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(await fs.readFile(file),bytes);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,guestMtime)
 console.log(JSON.stringify({browser:browser.version(),rows,userEditSaves:receipts.length,guestWrites:writes.length,preferenceSwitchWrites:0,errors,originalBytesAndMtimeUnchangedByPreferences:true}))
}finally{await browser?.close();await guest?.close();await store?.close();await svc?.close();await fs.rm(temp,{recursive:true,force:true})}
