// Open the real owner UI against a disposable library. No user files or formal service.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,stat,writeFile,utimes,rename,rm} from 'node:fs/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const tmp=await mkdtemp(path.join(tmpdir(),'lmd-directory-pages-')),notes=path.join(tmp,'notes'),folder=path.join(notes,'教程'),ro=path.join(tmp,'read')
const testText='**夹在两个条目之间**\n\n第一行\n第二行\n\n```ts\nconst n = 1\n```'
let browser,service;const reports=[],errors=[]
const check=(name,details)=>reports.push({name,details})
const eventually=async(fn,ms=10000)=>{const until=Date.now()+ms;let err;do{try{if(await fn())return}catch(e){err=e}await new Promise(r=>setTimeout(r,80))}while(Date.now()<until);throw err||Error('deadline') }
try{
 await mkdir(path.join(folder,'空目录'),{recursive:true});await mkdir(path.join(notes,'同名碰撞'));await mkdir(ro)
 const files=[[path.join(folder,'A.md'),'# 文档 A\n'],[path.join(folder,'B.md'),'# 文档 B\r\n'],[path.join(notes,'同名碰撞','同名碰撞.md'),'# 已存在的普通文件\n'],[path.join(ro,'仅供阅读.md'),'# 不可写\n']]
 for(const [p,s] of files)await writeFile(p,s)
 const large=path.join(notes,'批量文档');await mkdir(large)
 for(let batch=0;batch<16;batch++)await Promise.all(Array.from({length:64},(_,i)=>writeFile(path.join(large,'条目-'+(batch*64+i)+'.md'),'# synthetic\n')))
 await utimes(files[0][0],new Date(),new Date(Date.now()+5000))
 const original=await Promise.all(files.map(async([p])=>[p,await readFile(p), (await stat(p,{bigint:true})).mtimeNs]))
 const cfg=parse(await readFile('localmd.example.yaml','utf8'));cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
 cfg.roots=[{id:'文库',path:notes,access:'edit'},{id:'只读库',path:ro,access:'read'}];cfg.save.mode='manual'
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'isolated-shares.yaml');cfg.plantuml.enabled=false
 service=await createServer(cfg);await service.app.listen({port:cfg.server.port,host:'127.0.0.1'})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 const ctx=await browser.newContext({viewport:{width:1366,height:800},locale:'zh-CN'})
 const p=await ctx.newPage();p.setDefaultTimeout(6500);p.on('pageerror',e=>errors.push(String(e)));let puts=0
 const trace=[]
 p.on('response',r=>{const u=new URL(r.url());if(u.pathname==='/api/library/directory-page')void r.json().then(v=>{if(v.path==='教程')trace.push({name:r.request().method(),status:r.status(),revision:v.revision,children:v.children?.map(c=>[c.name,c.id]),notes:v.notes})}).catch(()=>{})})
 p.on('request',r=>{if(r.url().includes('/api/library/directory-page')&&r.method()==='PUT')puts++})
 const dir=p.getByRole('region',{name:'目录页'}),crumb=p.locator('.breadcrumb'),title=n=>dir.getByRole('heading',{name:n,exact:true})
 const child=n=>dir.locator('.directory-entry').getByText(n,{exact:true})
 const openCrumb=async n=>{await crumb.getByRole('button',{name:n,exact:true}).click();await title(n==='文库'?'notes':n).waitFor()}
 const leave=p.getByRole('dialog',{name:'保存目录说明后离开？'})
 const slot=n=>dir.getByRole('button',{name:n,exact:true}),field=n=>dir.getByRole('textbox',{name:n,exact:true})
 const editorHeading=n=>p.frameLocator('iframe.lmd-editor').getByRole('heading',{name:n,exact:true}).first()
 await p.goto(service.ticket());await editorHeading('文档 A').waitFor()
 await openCrumb('教程');assert.equal(await p.locator('#quick-results').count(),0);assert.equal(puts,0);assert.ok(!await stat(path.join(folder,'教程.md')).catch(()=>null));check('breadcrumb opens folder without searching, creating, or writing')
 const names=await dir.locator('.directory-entry').allTextContents();assert.deepEqual(new Set(names),new Set(['空目录','A.md','B.md']))
 const middle='编辑「A.md」之后的说明'
 await slot(middle).click();await field(middle).fill(testText);await field(middle).press('Escape')
 assert.equal(await dir.locator('.directory-note strong').innerText(),'夹在两个条目之间');assert.equal(await dir.locator('.directory-fenced').innerText(),'const n = 1')
 await child('B.md').click();await leave.waitFor();assert.equal(puts,0);assert.ok(!await stat(path.join(folder,'教程.md')).catch(()=>null))
 await leave.getByRole('button',{name:'留在此页'}).click();await title('教程').waitFor();assert.ok((await slot(middle).innerText()).includes('第一行'));assert.equal(puts,0)
 check('manual save: leaving/cancel neither writes nor creates backing MD, retains unsaved input')
 const [receipt]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/library/directory-page'),dir.getByRole('button',{name:'保存说明',exact:true}).click()]);assert.ok(receipt.ok(),'explicit directory save '+receipt.status()+': '+(receipt.ok()?'':await receipt.text()));await dir.locator('.directory-save').waitFor({state:'detached'})
 const actual=await readFile(path.join(folder,'教程.md'),'utf8');assert.ok(actual.includes(testText));assert.equal(puts,1);check('interleaved multiline/Markdown/code and explicit save; index has exact text',puts)
 await p.reload();await title('教程').waitFor();assert.equal(await dir.locator('.directory-note strong').innerText(),'夹在两个条目之间')
 assert.ok(!(await dir.locator('.directory-entry').allTextContents()).includes('教程.md'))
 await child('空目录').click();await title('空目录').waitFor();assert.equal(await dir.locator('.directory-entry').count(),0)
 await p.goBack();await title('教程').waitFor();await p.goForward();await title('空目录').waitFor();await openCrumb('教程');check('empty child/direct browser back/forward/reload/index not duplicated')
 // Opening a child must not deceptively leave if the edited note cannot be persisted.
 await slot(middle).click();await field(middle).fill(testText+'\n补充');await field(middle).press('Escape')
 await p.route('**/api/library/directory-page',async route=>{
   if(route.request().method()==='PUT')await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({message:'测试：版本已变化'})});else await route.continue()
 })
 await child('B.md').click();await leave.getByRole('button',{name:'保存并继续'}).click();await title('教程').waitFor();await dir.getByRole('alert').getByText('测试：版本已变化').waitFor()
 assert.ok((await slot(middle).innerText()).includes('补充'));await p.unroute('**/api/library/directory-page')
 await child('B.md').click();await leave.getByRole('button',{name:'保存并继续'}).click();await editorHeading('文档 B').waitFor();assert.ok((await readFile(path.join(folder,'教程.md'),'utf8')).includes('补充'))
 await p.goBack();await title('教程').waitFor();check('failed navigation save preserves text; retry writes then opens the requested child')
 // File renames on the native filesystem must retain content notes on their actual child identity.
 await rename(path.join(folder,'A.md'),path.join(folder,'A 新名.md'));await eventually(()=>child('A 新名.md').isVisible())
 const retained=()=>slot('编辑「A 新名.md」之后的说明').innerText()
 if(!(await retained()).includes('补充')){
   const atFirst=await retained(),sourceFirst=await readFile(path.join(folder,'教程.md'),'utf8')
   await p.waitForTimeout(2000)
   throw Error('directory note did not follow the renamed child: '+JSON.stringify({atFirst,after2s:await retained(),sourceFirst,source2s:await readFile(path.join(folder,'教程.md'),'utf8'),trace}))
 }
 check('external file rename retains note association')
 // A later file at the original path is a stranger; it must not inherit the note.
 const replacement='# New file at old spelling\n'
 await writeFile(path.join(folder,'A.md'),replacement)
 await eventually(()=>child('A.md').isVisible());await p.reload();await title('教程').waitFor()
 assert.ok((await retained()).includes('补充'));assert.ok(!(await slot(middle).innerText()).includes('补充'))
 assert.equal(await readFile(path.join(folder,'A.md'),'utf8'),replacement)
 check('old-spelling replacement does not acquire the renamed document note after reload')
 await p.getByRole('button',{name:'设置',exact:true}).click()
 const panel=p.getByRole('dialog',{name:'设置'});await panel.getByRole('tab',{name:'文档目录'}).click()
 const group=panel.getByRole('radiogroup',{name:'目录页标题大小'});await group.getByRole('radio',{name:'H3',exact:true}).check();await panel.getByRole('button',{name:'关闭对话框',exact:true}).click()
 await dir.getByRole('heading',{name:'教程',level:3,exact:true}).waitFor()
 await p.reload();await dir.getByRole('heading',{name:'教程',level:3,exact:true}).waitFor();check('settings H3 persists and updates real heading semantics')
 // Browser history must remember a physical unmaterialized folder, not a spelling.
 await child('空目录').click();await title('空目录').waitFor();await openCrumb('教程')
 await rename(path.join(folder,'空目录'),path.join(folder,'原空目录'));await mkdir(path.join(folder,'空目录'))
 await writeFile(path.join(folder,'空目录','替身.md'),'# 新目录的文档\n')
 await eventually(()=>child('原空目录').isVisible());await p.goBack();await title('原空目录').waitFor()
 assert.equal(await dir.locator('.directory-entry').count(),0);assert.equal(await dir.getByText('替身.md').count(),0)
 await openCrumb('教程');check('history follows an unmaterialized folder rename instead of a new same-name directory')
 const left=p.locator('aside.sidebar > .tree-body');const treeBtn=n=>left.getByRole('button',{name:n,exact:true})
 if(!await treeBtn('教程').count())await treeBtn('文库').click()
 if(!await treeBtn('教程.md').count())await treeBtn('教程').click()
 const ix=treeBtn('教程.md');await ix.waitFor();assert.equal(await ix.evaluate(el=>el.closest('[data-sort-id]')),null)
 const first=await ix.evaluate(el=>{const row=el.closest('.tree-row');return row.previousElementSibling?.querySelector('.folder-row')?.textContent})
 assert.ok(first?.includes('教程'),String(first))
 await ix.click({button:'right'});const menu=p.getByRole('menu');assert.equal(await menu.getByRole('menuitem',{name:/重命名|移到回收站/}).count(),0);await p.keyboard.press('Escape');check('materialized index pinned first with no independent drag/rename/trash')
 const renamedFolder=path.join(notes,'改名后的教程')
 await rename(folder,renamedFolder);await title('改名后的教程').waitFor()
 await eventually(async()=>{const bytes=await readFile(path.join(renamedFolder,'改名后的教程.md'),'utf8');return bytes.includes(testText)&&!await stat(path.join(renamedFolder,'教程.md')).catch(()=>null)},16000)
 assert.ok((await slot('编辑「A 新名.md」之后的说明').innerText()).includes('补充'))
 await rename(renamedFolder,folder);await title('教程').waitFor()
 await eventually(async()=>{const bytes=await readFile(path.join(folder,'教程.md'),'utf8');return bytes.includes(testText)&&!await stat(path.join(folder,'改名后的教程.md')).catch(()=>null)},16000)
 check('active materialized directory follows its native rename and the backing MD filename follows both ways; interleaved notes retained')
 await openCrumb('文库')
 const perfStart=Date.now();await child('批量文档').click();await title('批量文档').waitFor()
 const shown=await dir.locator('.directory-entry').count(),ms=Date.now()-perfStart;assert.ok(shown>=80&&shown<=160,JSON.stringify({shown,ms}))
 const topEdit='编辑目录开头的说明';await slot(topEdit).click();const editStart=Date.now();await field(topEdit).pressSequentially('0123456789abcdef');const editMs=Date.now()-editStart
 assert.equal(await field(topEdit).inputValue(),'0123456789abcdef');await field(topEdit).fill('');await field(topEdit).press('Escape')
 await dir.locator('.directory-more').scrollIntoViewIfNeeded();await eventually(async()=>await dir.locator('.directory-entry').count()>shown)
 check('1,024-file directory first interactive render, 16 real keypresses, incremental scroll',{initialMounted:shown,clickToHeadingMs:ms,sixteenKeysMs:editMs})
 await openCrumb('文库');await child('同名碰撞').click();await title('同名碰撞').waitFor()
 assert.equal(await dir.getByRole('textbox').count(),0);assert.equal(await dir.locator('button.directory-note').count(),0);assert.ok(await child('同名碰撞.md').isVisible())
 check('same-name existing original protected and navigable')
 {
   await treeBtn('只读库').click({button:'right'});await p.getByRole('menuitem',{name:'打开目录页'}).click();await title('read').waitFor()
   assert.equal(await dir.locator('button.directory-note').count(),0);assert.ok(await child('仅供阅读.md').isVisible());check('read-only root: navigation allowed, no editor or save button')
 }
 await p.emulateMedia({colorScheme:'dark'});await p.setViewportSize({width:390,height:844})
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
 await p.setViewportSize({width:1024,height:700});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));check('390/1024 responsive layout')
 for(const [old,bytes,mt] of original){const target=old===files[0][0]?path.join(folder,'A 新名.md'):old;assert.ok(bytes.equals(await readFile(target)));assert.equal((await stat(target,{bigint:true})).mtimeNs,mt)}check('all four ordinary Markdown sources byte-for-byte and mtime unchanged')
 assert.deepEqual(errors,[]);await ctx.close();console.log(JSON.stringify({passed:reports.length,reports,puts,errors},null,2))
}finally{await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
