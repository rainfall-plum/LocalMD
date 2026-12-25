// Native owner UI after retiring directory pages. Existing generated Markdown
// remains an ordinary local document. No real notes or formal service are used.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,readdir,writeFile,utimes,stat,rm} from 'node:fs/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const tmp=await mkdtemp(path.join(tmpdir(),'localmd-directory-rollback-')),root=path.join(tmp,'notes'),dir=path.join(root,'Project')
const token=randomUUID(),tag=s=>createHash('sha256').update(s).digest('hex').slice(0,16)
const id='a'.repeat(32),title='# Project',link='- [A.md](./A.md)'
const original='<!-- localmd:page-v1 '+token+' '+tag(title)+' -->\n'+title+'\n\n\n\n<!-- localmd:child f:'+id+' '+tag(link)+' -->\n'+link+'\n\nRetained original directory prose.\n'
const backing=path.join(dir,'Project.md'),a=path.join(dir,'A.md'),b=path.join(dir,'B.md')
let service,browser
const reports=[],errors=[],calls=[]
const pass=name=>reports.push(name)
try{
 await mkdir(path.join(dir,'Empty'),{recursive:true})
 await writeFile(a,'# Document A\n');await writeFile(b,'# Document B\n');await writeFile(backing,original)
 await utimes(a,new Date(),new Date(Date.now()+5000))
 const aBytes=await readFile(a),bBytes=await readFile(b),before=await readFile(backing),mt=(await stat(backing,{bigint:true})).mtimeNs
 const cfg=parse(await readFile('localmd.example.yaml','utf8'))
 cfg.server.port=await new Promise((ok,err)=>{const s=net.createServer().once('error',err);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
 cfg.roots=[{id:'notes',path:root,access:'edit'}];cfg.ui.mode='sv';cfg.ui.documentLinks=true;cfg.save.mode='manual'
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 const ctx=await browser.newContext({viewport:{width:1366,height:800},locale:'zh-CN'})
 const p=await ctx.newPage();p.setDefaultTimeout(8000)
 p.on('pageerror',e=>errors.push(String(e)))
 p.on('request',r=>calls.push({path:new URL(r.url()).pathname,method:r.method()}))
 const editor=p.frameLocator('iframe.lmd-editor'),source=editor.locator('textarea.vditor-sv:visible')
 const crumb=p.locator('.breadcrumb'),btn=(scope,n)=>scope.getByRole('button',{name:n,exact:true})
 const list=p.getByRole('listbox',{name:'搜索结果'}),search=p.getByRole('combobox',{name:'搜索文件'})
 const fileTitle=name=>p.waitForFunction(n=>document.title===n,name)
 const waitUntil=async(fn,ms=8000)=>{const end=Date.now()+ms;do{if(await fn())return;await new Promise(r=>setTimeout(r,60))}while(Date.now()<end);throw Error('editor not ready')}
 const expectOrdinary=async (name,body)=>{await fileTitle(name);assert.equal(await p.locator('.folder-view').count(),0);await source.waitFor();await waitUntil(async()=>await source.inputValue()===body)}
 await p.goto(service.ticket());await expectOrdinary('A','# Document A\n')
 const response=await p.request.get(service.origin+'/api/catalog');assert.equal(response.status(),200)
 const catalog=await response.json(),entry=catalog.docs.find(x=>x.path==='Project/Project.md')
 assert.ok(entry);assert.equal(entry.access,'edit');assert.ok(!entry.directoryPage)
 // Simulate a browser tab left open on the now-retired directory page. Only
 // the opaque authorized doc link must be honored, never its saved folder path.
 await p.evaluate(x=>history.replaceState({...history.state,localmdFolder:{root:'notes',path:'../../does-not-exist',indexDocId:x},localmdHistoryStep:4},'',location.pathname+'?doc='+x),entry.docId)
 await p.reload();await expectOrdinary('Project',original)
 assert.equal(await crumb.getAttribute('title'),'notes/Project/Project.md')
 assert.equal(await source.inputValue(),original)
 assert.ok(before.equals(await readFile(backing)));assert.equal((await stat(backing,{bigint:true})).mtimeNs,mt)
 pass('old directory-page history and opaque index link resolve a normal source editor, unchanged bytes')
 await btn(crumb,'Project').click();const preview=p.getByRole('region',{name:'目录页'});await preview.getByRole('heading',{name:'Project',exact:true}).waitFor()
 assert.deepEqual(new Set(await preview.locator('.folder-entry').allTextContents()),new Set(['A.md','B.md','Project.md','Empty']))
 assert.equal(await list.count(),0)
 await btn(preview,'Project.md').click();await expectOrdinary('Project',original)
 pass('new read-only folder preview preserves retired ordinary Markdown as a navigable child')
 const settings=p.getByRole('dialog',{name:'设置'})
 await btn(p,'设置').click();await settings.getByRole('tab',{name:'文档目录'}).click()
 assert.ok(await settings.getByText('目录页标题大小',{exact:true}).isVisible())
 assert.ok(await settings.getByText('监听目录',{exact:true}).isVisible());await btn(settings,'关闭对话框').click()
 const tree=p.locator('aside > .tree-body')
 const rootRow=tree.locator('[data-menu-folder="notes"]');await rootRow.waitFor()
 if(await rootRow.getAttribute('aria-expanded')==='false')await rootRow.click()
 const folder=tree.locator('[data-menu-folder="notes/Project"]');await folder.waitFor()
 if(await folder.getAttribute('aria-expanded')==='false')await folder.click()
 await folder.click({button:'right'});const menu=p.getByRole('menu')
 assert.ok(await menu.getByRole('menuitem',{name:'打开目录页'}).isVisible())
 assert.ok(await menu.getByRole('menuitem',{name:'在此目录搜索',exact:true}).isVisible())
 const collision=p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/library/directory-page')
 await menu.getByRole('menuitem',{name:'生成目录索引',exact:true}).click();assert.equal((await collision).status(),409)
 assert.ok(before.equals(await readFile(backing)));assert.equal((await stat(backing,{bigint:true})).mtimeNs,mt)
 pass('manual generation refuses the retired ordinary same-name MD without changing its content')
 const row=tree.locator('[data-menu-doc="'+entry.docId+'"]');await row.waitFor()
 assert.ok(await row.evaluate(e=>!!e.closest('[data-sort-id]')))
 await row.click({button:'right'});assert.ok(await menu.getByRole('menuitem',{name:'重命名',exact:true}).isVisible());assert.ok(await menu.getByRole('menuitem',{name:'移到回收站',exact:true}).isVisible())
 await p.keyboard.press('Escape')
 pass('retired backing file has ordinary sorting and rename/trash menus; current read-only index setting is separate')
 await waitUntil(()=>source.isEditable())
 const revised=original+'\nEdited as ordinary Markdown.\n'
 await source.fill(revised)
 // The disk can contain the new bytes before the ordinary save operation
 // has published its receipt and cleaned up the ReplaceFile backup. Wait
 // for the actual successful save, then keep the strict file set assertion.
 const confirmed=p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/docs/'+entry.docId+'/content')
 await source.press('Control+s')
 const saved=await confirmed
 assert.equal(saved.status(),200,'ordinary Ctrl+S must be confirmed, not merely staged')
 const deadline=Date.now()+10000
 while((await readFile(backing,'utf8'))!==revised&&Date.now()<deadline)await new Promise(r=>setTimeout(r,80))
 assert.equal(await readFile(backing,'utf8'),revised)
 assert.ok(aBytes.equals(await readFile(a)));assert.ok(bBytes.equals(await readFile(b)))
 assert.deepEqual(new Set(await readdir(dir)),new Set(['A.md','B.md','Project.md','Empty']))
 assert.deepEqual(await readdir(path.join(dir,'Empty')),[])
 assert.equal(calls.filter(c=>c.path==='/api/library/directory-page').length,1)
 assert.deepEqual(errors,[])
 pass('explicit Ctrl+S edits an ordinary retained Markdown file; no extra files or peer changes; only explicit generation attempt sent')
 await ctx.close();console.log(JSON.stringify({passed:reports.length,reports,errors},null,2))
}finally{await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
