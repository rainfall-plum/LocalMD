// Actual menu, native Chrome key events, disposable files and loopback service.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const root=await realpath(os.tmpdir()),dir=await mkdtemp(path.join(root,'lmd-sky-history-'))
const notes=path.join(dir,'notes'),initial='alpha\n\n![picture](local.png)\n',footSource='Text[^qa] and $x$.\n\n[^qa]: Synthetic footnote.\n'
const key=process.argv[2]||'both',errors=[],remote=[],writes=[]
let service,browser
try{
 await mkdir(notes);await writeFile(path.join(notes,'image.md'),initial);await writeFile(path.join(notes,'foot.md'),footSource)
 await writeFile(path.join(notes,'local.png'),await sharp({create:{width:16,height:16,channels:3,background:'#778899'}}).png().toBuffer())
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'notes',path:notes,access:'edit'}];cfg.storage.stateDir=path.join(dir,'state');cfg.storage.imageDir=path.join(dir,'images');cfg.plantuml.enabled=false;cfg.save.mode='manual'
 cfg.server.port=await new Promise((r,j)=>{const s=net.createServer();s.once('error',j).listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>r(port))})})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,channel:'chrome'})
 console.log('Chrome',browser.version())
 for(const task of (key==='both'?['foot','image']:[key])){
 const context=await browser.newContext({viewport:{width:1440,height:900}});try{
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{remote.push(r.request().url());return r.abort()})
 const p=await context.newPage();p.setDefaultTimeout(6000);p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{if(r.method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'))writes.push(r.postDataJSON().text)})
 const btn=n=>p.getByRole('button',{name:n,exact:true}),f=p.frameLocator('iframe'),wys=f.locator('.vditor-wysiwyg pre[contenteditable="true"]:visible').first(),sv=f.locator('textarea.vditor-sv:visible')
 await p.goto(service.ticket());await p.locator('iframe').waitFor();await p.keyboard.press('Control+k')
 const search=p.getByRole('combobox',{name:'搜索文件'});await search.fill(task+'.md');await p.getByRole('option').filter({hasText:task+'.md'}).click();await p.waitForFunction(x=>document.title===x,task)
 const allow=f.getByRole('button',{name:'允许转换',exact:true});await f.locator('.vditor-wysiwyg:visible').waitFor();if(await allow.isVisible())await allow.click()
 await wys.waitFor()
 if(task==='image'){
 const gallery=async()=>{await btn('更多').click();await p.getByRole('menuitem',{name:'文档图片',exact:true}).click()}
 const link=wys.locator('img[data-lmd-src]').first(),textrow=wys.locator('p').filter({hasText:'alpha'}).first()
 const apply=async()=>{await gallery();await p.getByRole('button',{name:'改用集中副本',exact:true}).click();await btn('应用到编辑区').click();await p.locator('dialog[open]').waitFor({state:'hidden'})}
 await apply();await wys.locator('img[data-lmd-src*="images/"]').first().waitFor()
 const managed=await link.getAttribute('data-lmd-src');assert.notEqual(managed,'local.png')
 await textrow.click();await p.keyboard.press('End');await p.keyboard.type('X');await textrow.getByText('alphaX',{exact:true}).or(textrow.filter({hasText:'alphaX'})).first().waitFor()
 await p.keyboard.press('Control+z');await textrow.filter({hasText:/^alpha$/}).waitFor();assert.equal(await link.getAttribute('data-lmd-src'),managed)
 await p.keyboard.press('Control+z');await wys.locator('img[data-lmd-src="local.png"]').waitFor()
 await p.keyboard.press('Control+y');await wys.locator('img').filter({visible:true}).first().waitFor();await f.locator('img[data-lmd-src='+JSON.stringify(managed)+']').first().waitFor()
 await p.keyboard.press('Control+z');await wys.locator('img[data-lmd-src="local.png"]').waitFor()
 await btn('分屏预览').click();assert.equal(await sv.inputValue(),initial);assert.equal(await readFile(path.join(notes,'image.md'),'utf8'),initial)
 assert.deepEqual(writes,[],'gallery Undo/Redo must not write the original')
 await btn('所见即所得').click();await wys.waitFor();await apply();await wys.locator('img[data-lmd-src*="images/"]').first().waitFor()
 await textrow.click();const saved=p.waitForResponse(r=>r.ok()&&r.request().method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'))
 await p.keyboard.press('Control+s');await saved
 const expected=initial.replace('local.png',managed);assert.deepEqual(writes,[expected]);assert.equal(await readFile(path.join(notes,'image.md'),'utf8'),expected)
 await p.reload();await f.locator('img[data-lmd-src*="images/"]').first().waitFor();await btn('分屏预览').click();assert.equal(await sv.inputValue(),expected)
 console.log('image PASS: native type/Undo, image Undo/Redo/Undo without disk writes, then one explicit save and exact reopen')
 }else{
 const def=wys.getByText('Synthetic footnote.',{exact:false}).last();await def.click();await p.keyboard.press('End');await p.keyboard.type('Y')
 await btn('分屏预览').click();await sv.waitFor();const edited=await sv.inputValue();assert.ok(edited.includes('footnote.Y'),edited)
 await sv.focus();await p.keyboard.press('Control+z')
 await f.getByText(/无法确认.*选区|选区.*无法/).first().waitFor();assert.equal(await sv.inputValue(),edited)
 await btn('所见即所得').click();await wys.waitFor();await wys.getByText('Synthetic footnote.Y',{exact:false}).last().click();await p.keyboard.press('Control+z')
 await f.getByText(/即使回到原模式|返回原模式|回到原模式/).first().waitFor();await btn('分屏预览').click();assert.equal(await sv.inputValue(),edited)
 assert.equal(await readFile(path.join(notes,'foot.md'),'utf8'),footSource)
 console.log('foot PASS: unresolved cross-mode selection refuses in both mounts with visible guidance; source/disk preserved')
 }
 }finally{await context.close()}
 }
 if(key==='foot')assert.deepEqual(writes,[]);assert.deepEqual(remote,[]);assert.deepEqual(errors,[])
}finally{await browser?.close();await service?.close();const target=await realpath(dir);assert.equal(path.dirname(target),root);assert.ok(path.basename(target).startsWith('lmd-sky-history-'));await rm(target,{recursive:true,force:true,maxRetries:4,retryDelay:200})}
