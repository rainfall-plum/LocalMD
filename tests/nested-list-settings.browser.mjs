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
const rows=[],writes=[],errors=[]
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
  const group=d.getByRole('radiogroup',{name:'子级有序列表编号',exact:true});await group.getByRole('radio',{name:value==='decimal'?'1. 2. 3.':'a. b. c.',exact:true}).locator('..').click()
  await p.keyboard.press('Escape');await d.waitFor({state:'hidden'});await ready()}
 async function measure(mode,style){const pane=f.locator(mode==='wysiwyg'||mode==='ir'?'.vditor-'+mode+' > .vditor-reset:visible':'.vditor-preview > .vditor-reset:visible')
  await pane.locator('li > ol').last().waitFor();// The reading preview can replace list elements between resolving an OL locator
  // and inspecting its handles. Take one DOM snapshot from the current pane.
  const styles=await pane.evaluate(root=>Array.from(root.querySelectorAll('ol'),e=>[e.parentElement.tagName,getComputedStyle(e).listStyleType,getComputedStyle(e.querySelector('li')).listStyleType]))
  assert(styles.length>=4,JSON.stringify(styles));for(const [parent,list,item]of styles){assert.equal(list,parent==='LI'?style:'decimal');assert.equal(item,list)}
  rows.push({mode,style,lists:styles.length});if(mode==='sv')assert.equal(await f.locator('textarea.vditor-sv').inputValue(),body)}
 await measure('wysiwyg','decimal')
 for(const style of ['lower-alpha','decimal','lower-alpha']){
  await choose(style);for(const [i,mode]of ['wysiwyg','ir','sv'].entries()){await button(labels[i]).click();await f.locator('html[data-mode='+mode+']').waitFor({state:'attached'});await ready();await measure(mode,style)}
  await button('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await f.locator('html[data-reading=yes]').waitFor({state:'attached'});await measure('reading',style);await button('退出阅读模式').click()
 }
 await p.reload();await ready();await button(labels[0]).click();await measure('wysiwyg','lower-alpha')
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(await fs.readFile(file),bytes);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime)
 await p.close()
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
 await g.close();assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(await fs.readFile(file),bytes);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime)
 console.log(JSON.stringify({browser:browser.version(),rows,writes,errors,sameBytesAndMtime:true}))
}finally{await browser?.close();await guest?.close();await store?.close();await svc?.close();await fs.rm(temp,{recursive:true,force:true})}
