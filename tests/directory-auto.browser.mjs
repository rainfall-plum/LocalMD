// Real isolated Windows/Chrome regression: auto-write is distinct from manual mode.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,writeFile,stat,rm} from 'node:fs/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const tmp=await mkdtemp(path.join(tmpdir(),'lmd-auto-directory-')),root=path.join(tmp,'notes'),sub=path.join(root,'Section')
let browser,service
const reports=[],errors=[]
try{
 await mkdir(sub,{recursive:true});const ordinary=path.join(sub,'A.md'),index=path.join(sub,'Section.md')
 await writeFile(ordinary,'# Document A\n')
 const original=await readFile(ordinary),oldMtime=(await stat(ordinary,{bigint:true})).mtimeNs
 const cfg=parse(await readFile('localmd.example.yaml','utf8'))
 cfg.server.port=await new Promise((ok,err)=>{const s=net.createServer().once('error',err);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
 cfg.roots=[{id:'library',path:root,access:'edit'}]
 cfg.save.mode='auto';cfg.save.idleMs=900;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'})
 const p=await ctx.newPage();p.setDefaultTimeout(7500);p.on('pageerror',e=>errors.push(e.message))
 const count={put:0}
 p.on('request',r=>{if(r.method()==='PUT'&&r.url().includes('/directory-page'))count.put++})
 const dir=p.getByRole('region',{name:'目录页'}),title=n=>dir.getByRole('heading',{name:n,exact:true})
 const field=n=>dir.getByRole('textbox',{name:n,exact:true}),slot=n=>dir.getByRole('button',{name:n,exact:true})
 const section=p.locator('.breadcrumb').getByRole('button',{name:'Section',exact:true})
 const editor=p.frameLocator('iframe.lmd-editor').getByRole('heading',{name:'Document A'})
 const txt='**automatic**\nA\n\nB\nC',more=txt+'\nretained after failure',after='编辑「A.md」之后的说明'
 const pending=()=>dir.locator('.directory-save')
 const writeComplete=async()=>{await pending().waitFor({state:'detached'})}
 await p.goto(service.ticket());await editor.waitFor();await section.click();await title('Section').waitFor()
 assert.equal(count.put,0);assert.ok(!await stat(index).catch(()=>null))
 // Actual native browser input into toolbar-independent directory textarea.
 await slot(after).click();await field(after).fill(txt);await field(after).press('Escape')
 await pending().waitFor();await writeComplete()
 assert.equal(count.put,1);assert.ok((await readFile(index,'utf8')).includes(txt));reports.push('idle automatic save with exact Markdown bytes')
 // Re-open after switching to a child. No explicit save dialog in auto mode.
 await dir.getByRole('button',{name:'A.md',exact:true}).click();await editor.waitFor();await section.click();await title('Section').waitFor()
 // NotePreview is rendered asynchronously; the heading can appear one
 // paint before its Markdown text. Wait for this specific slot, not a title
 // or an unrelated note, while retaining all disk/PUT/identity assertions.
 await slot(after).getByText('automatic',{exact:true}).waitFor({state:'visible',timeout:3000})
 assert.ok((await slot(after).innerText()).includes('automatic'));reports.push('saved note survives navigation without extra PUT or a manual prompt')
 assert.equal(count.put,1)
 // Real transport/API refusal prevents navigation from silently losing the pending note.
 await p.route('**/api/library/directory-page',async route=>{
   if(route.request().method()==='PUT')await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({message:'auto test conflict'})})
   else await route.continue()
 })
 await slot(after).click();await field(after).fill(more);await field(after).press('Escape');await dir.getByRole('alert').getByText('auto test conflict').waitFor()
 assert.ok((await slot(after).innerText()).includes('retained after failure'));assert.ok(!(await readFile(index,'utf8')).includes('retained after failure'))
 const rejected=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/directory-page')&&r.status()===409)
 await dir.getByRole('button',{name:'A.md',exact:true}).click();await rejected;await dir.getByRole('button',{name:'保存说明',exact:true}).waitFor()
 await title('Section').waitFor()
 assert.ok((await slot(after).innerText()).includes('retained after failure'));assert.equal(await p.getByRole('dialog',{name:'保存目录说明后离开？'}).count(),0)
 await p.unroute('**/api/library/directory-page');await dir.getByRole('button',{name:'保存说明',exact:true}).click();await writeComplete()
 await dir.getByRole('button',{name:'A.md',exact:true}).click();await editor.waitFor();await section.click();await title('Section').waitFor()
 await slot(after).getByText('retained after failure').first().waitFor({state:'visible',timeout:3000})
 assert.ok((await slot(after).innerText()).includes('retained after failure'));assert.ok((await readFile(index,'utf8')).includes(more))
 // Workspace history uses all the same identity checks without requiring a URL parameter.
 const panel=p.getByRole('dialog',{name:'设置'})
 const settings=()=>p.getByRole('button',{name:'设置',exact:true}).click()
 await settings();await panel.getByRole('tab',{name:'外观',exact:true}).click()
 await panel.getByRole('radio',{name:'工作区首页',exact:true}).check();await panel.getByRole('button',{name:'关闭对话框',exact:true}).click()
 assert.ok(!new URL(p.url()).searchParams.has('doc'))
 await dir.getByRole('button',{name:'A.md',exact:true}).click();await editor.waitFor()
 await p.goBack();await title('Section').waitFor();await p.goForward();await editor.waitFor()
 await section.click();await title('Section').waitFor()
 await settings();await panel.getByRole('tab',{name:'工作区',exact:true}).click();await panel.getByRole('button',{name:'后退',exact:true}).click();await editor.waitFor()
 await settings();await panel.getByRole('tab',{name:'工作区',exact:true}).click();await panel.getByRole('button',{name:'前进',exact:true}).click();await title('Section').waitFor()
 reports.push('browser Back/Forward and workspace Back/Forward preserve identity even with document address hidden')
 assert.ok(original.equals(await readFile(ordinary)));assert.equal((await stat(ordinary,{bigint:true})).mtimeNs,oldMtime)
 reports.push('failed auto PUT preserves edited text, blocks unsafe departure, supports retry; ordinary document unchanged')
 assert.deepEqual(errors,[]);await ctx.close();console.log(JSON.stringify({passed:reports.length,reports,put:count.put,errors},null,2))
}finally{await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
