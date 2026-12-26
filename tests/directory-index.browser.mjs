// Read-only folder pages and explicitly generated Markdown indexes on a
// disposable local library. No production service, notes or browser profile.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,readdir,writeFile,utimes,stat,rename,rm} from 'node:fs/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const tmp=await mkdtemp(path.join(tmpdir(),'localmd-index-ui-')),root=path.join(tmp,'notes'),read=path.join(tmp,'read'),group=path.join(root,'Group')
let browser,service
const reports=[],errors=[],apiCalls=[]
const check=(name,data)=>reports.push({name,data})
const wait=async(fn,ms=11000)=>{const until=Date.now()+ms;let error;do{try{if(await fn())return}catch(e){error=e}await new Promise(r=>setTimeout(r,80))}while(Date.now()<until);throw error??Error('condition did not converge')}
const absent=async(file)=>!(await stat(file).catch(e=>{if(e.code==='ENOENT')return null;throw e}))
try{
 await mkdir(path.join(group,'Child'),{recursive:true});await mkdir(path.join(group,'Empty'));await mkdir(read)
 const ties=path.join(root,'Ties');await mkdir(ties)
 const blocked=path.join(root,'Blocked');await mkdir(path.join(blocked,'Inner'),{recursive:true})
 const blockedIndex=path.join(blocked,'Blocked.md');await writeFile(blockedIndex,'# Ordinary same-name file, must stay unchanged\n')
 await writeFile(path.join(blocked,'Inner','note.md'),'# Child of blocked branch\n')
 const blockedBytes=await readFile(blockedIndex),blockedMtime=(await stat(blockedIndex,{bigint:true})).mtimeNs
 for(const name of ['2.md','Á.md','02.md','A.md'])await writeFile(path.join(ties,name),'# tie '+name+'\n')
 const veryLong='长名称'.repeat(process.platform==='win32'?34:26)
 const files=[[path.join(group,'A.md'),'# Document A\n'],[path.join(group,'B.md'),'# Document B\r\n'],[path.join(group,'Child',veryLong+'.md'),'# Long title test\n'],[path.join(read,'Readonly.md'),'# read me\n']]
 for(const [file,text] of files)await writeFile(file,text)
 await utimes(files[0][0],new Date(),new Date(Date.now()+5000))
 const before=await Promise.all(files.map(async([file])=>({file,bytes:await readFile(file),mtime:(await stat(file,{bigint:true})).mtimeNs})))
 const cfg=parse(await readFile('localmd.example.yaml','utf8'))
 cfg.server.port=await new Promise((ok,err)=>{const s=net.createServer().once('error',err);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
 cfg.roots=[{id:'文库',path:root,access:'edit'},{id:'只读库',path:read,access:'read'}];cfg.ui.documentLinks=true;cfg.save.mode='manual';cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'})
 const p=await ctx.newPage();p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(String(e)))
 p.on('request',r=>{if(new URL(r.url()).pathname.startsWith('/api/'))apiCalls.push({method:r.method(),path:new URL(r.url()).pathname})})
 const dir=p.getByRole('region',{name:'目录页'}),crumb=p.locator('.breadcrumb'),tree=p.locator('aside.sidebar>.tree-body'),menu=p.getByRole('menu')
 const title=n=>dir.getByRole('heading',{name:n,exact:true}),entry=n=>dir.getByRole('button',{name:n,exact:true})
 const crumbOpen=async(n,heading=n)=>{await crumb.getByRole('button',{name:n,exact:true}).click();await title(heading).waitFor()}
 const editorHeading=n=>p.frameLocator('iframe.lmd-editor').getByRole('heading',{name:n,exact:true})
 const rootRow=tree.locator('[data-menu-folder="文库"]'),folderRow=n=>tree.locator('[data-menu-folder="文库/'+n+'"]')
 const expand=async(row)=>{await row.waitFor();if(await row.getAttribute('aria-expanded')==='false')await row.click()}
 const groupEntries=()=>dir.locator('.folder-entry').allTextContents()
 const index=path.join(group,'Group.md'),generations=()=>apiCalls.filter(c=>c.path==='/api/library/directory-page')
 await p.goto(service.ticket());await editorHeading('Document A').waitFor();await crumbOpen('Group')
 assert.deepEqual(await groupEntries(),['Child','Empty','A.md','B.md'])
 assert.equal(await p.locator('iframe.lmd-editor').count(),0);assert.equal(await dir.getByRole('textbox').count(),0)
 assert.ok(await dir.getByText('只读',{exact:false}).first().isVisible())
 assert.ok(await absent(index));assert.equal(generations().length,0)
 check('opening breadcrumbs is a real dynamic read-only view with no write or generated file')
 await expand(rootRow);await expand(folderRow('Group'))
 // Generate the child first, then introduce a new descendant. Parent creation
 // must stop the whole already-managed Child branch instead of silently
 // visiting its new descendant.
 const childCreated=p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/library/directory-page')
 await folderRow('Group/Child').click({button:'right'});await menu.getByRole('menuitem',{name:'生成目录索引',exact:true}).click()
 const childResponse=await childCreated;assert.equal(childResponse.status(),200);assert.equal((await childResponse.json()).createdCount,1)
 await wait(async()=>!(await absent(path.join(group,'Child','Child.md'))))
 const newNested=path.join(group,'Child','NewNested');await mkdir(newNested)
 await writeFile(path.join(newNested,'new.md'),'# Not generated by the parent\n')
 await wait(async()=>{const r=await p.request.get(service.origin+'/api/catalog'),c=await r.json();return c.folders.some(f=>f.path==='Group/Child/NewNested')})
 const generation= p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/library/directory-page')
 await folderRow('Group').click({button:'right'});await menu.getByRole('menuitem',{name:'生成目录索引',exact:true}).click()
 const generated=await generation;assert.equal(generated.status(),200)
 const result=await generated.json();assert.equal(result.complete,true);assert.equal(result.createdCount,2);assert.ok(result.skippedCount>=1)
 await wait(async()=>(await readFile(index,'utf8')).includes('A.md'))
 const indexText=await readFile(index,'utf8')
 assert.ok(indexText.includes('B.md')&&indexText.includes('](./Child/Child.md)')&&indexText.includes('](./Empty/Empty.md)'))
 assert.ok(!(await absent(path.join(group,'Empty','Empty.md'))))
 assert.ok(await absent(path.join(newNested,'NewNested.md')))
 check('recursive parent generation is children-first; existing child branch skipped, actual child index links on disk',result)
 const ix=tree.getByRole('button',{name:'Group.md',exact:true});await ix.waitFor()
 assert.ok(await ix.evaluate(el=>!el.closest('[data-sort-id]')))
 assert.ok(await ix.evaluate(el=>el.closest('.tree-row')?.previousElementSibling?.querySelector('.folder-row')?.textContent?.includes('Group')))
 assert.ok(!(await groupEntries()).includes('Group.md'))
 await folderRow('Group').click({button:'right'})
 assert.equal(await menu.getByRole('menuitem',{name:'生成目录索引（已生成）'}).isDisabled(),true)
 await p.keyboard.press('Escape')
 await ix.click({button:'right'});assert.equal(await menu.getByRole('menuitem',{name:/重命名|移动文档|移到回收站|复制文档/}).count(),0);await p.keyboard.press('Escape')
 await ix.click();await title('Group').waitFor();assert.equal(await p.locator('iframe.lmd-editor').count(),0)
 const generatedId=new URL(p.url()).searchParams.get('doc');assert.match(generatedId,/^[a-f0-9]{32}$/)
 await p.reload();await title('Group').waitFor();assert.deepEqual(await groupEntries(),['Child','Empty','A.md','B.md'])
 check('explicit generation, protected index fixed immediately after its folder, disabled regenerate, direct opaque index link and reload')
 // The ordinary child reorder is a real keyboard gesture. Then drag another
 // ordinary sibling back; verify both immediate UI and actual Markdown order.
 await expand(rootRow);await expand(folderRow('Group'))
 const aRow=tree.getByRole('button',{name:'A.md',exact:true}),bRow=tree.getByRole('button',{name:'B.md',exact:true})
 await bRow.press('Alt+ArrowUp')
 await wait(async()=>JSON.stringify(await groupEntries())===JSON.stringify(['Child','Empty','B.md','A.md']))
 await wait(async()=>{const s=await readFile(index,'utf8');return s.indexOf('B.md')>=0&&s.indexOf('B.md')<s.indexOf('A.md')})
 const from=await aRow.boundingBox(),to=await bRow.boundingBox()
 await p.mouse.move(from.x+from.width/2,from.y+from.height/2);await p.mouse.down()
 await p.mouse.move(to.x+to.width/2,to.y+2,{steps:10});await p.mouse.up()
 await wait(async()=>JSON.stringify(await groupEntries())===JSON.stringify(['Child','Empty','A.md','B.md']))
 await wait(async()=>{const s=await readFile(index,'utf8');return s.indexOf('A.md')>=0&&s.indexOf('A.md')<s.indexOf('B.md')})
 check('real keyboard reorder and held mouse drag update folder view and generated Markdown without reload')
 const panel=p.getByRole('dialog',{name:'设置'})
 await p.getByRole('button',{name:'设置',exact:true}).click();await panel.getByRole('tab',{name:'文档目录',exact:true}).click()
 await panel.getByRole('radiogroup',{name:'目录页标题大小'}).getByRole('radio',{name:'H3',exact:true}).check()
 await panel.getByRole('button',{name:'关闭对话框',exact:true}).click();await dir.getByRole('heading',{name:'Group',level:3,exact:true}).waitFor()
 const alignment=await p.evaluate(()=>{const h=document.querySelector('.folder-view-title'),rows=Array.from(document.querySelectorAll('.folder-entry')),body=document.querySelector('.folder-view-body');return {heading:h.getBoundingClientRect().left,icons:rows.map(r=>r.querySelector('svg').getBoundingClientRect().left),labels:rows.map(r=>r.querySelector('span').getBoundingClientRect().left),body:body.getBoundingClientRect().width}})
 assert.ok(alignment.icons.every(x=>Math.abs(x-alignment.heading)<=1)&&alignment.labels.every(x=>Math.abs(x-alignment.labels[0])<=1)&&alignment.body<=960);check('configurable actual H3 and aligned body width',alignment)
 await entry('Child').click();await title('Child').waitFor();assert.ok(await entry(veryLong+'.md').isVisible())
 await expand(folderRow('Group/Child'));const childIndexRow=tree.getByRole('button',{name:'Child.md',exact:true});await childIndexRow.waitFor();await childIndexRow.click();await title('Child').waitFor()
 assert.equal(await p.locator('iframe.lmd-editor').count(),0);assert.ok(!(await groupEntries()).includes('Child.md'))
 check('opening a generated child index reaches its own readonly folder without self-link')
 for(const [w,h] of [[390,844],[1024,700]]){
   await p.setViewportSize({width:w,height:h})
   const metrics=await p.evaluate(()=>{const el=document.querySelector('.folder-view'),all=[document.documentElement,el,...el.querySelectorAll('*')]
     return {w:innerWidth,scroll:document.documentElement.scrollWidth,folder:el.clientWidth,folderScroll:el.scrollWidth,overflow:all.filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>[e.tagName,e.className,e.clientWidth,e.scrollWidth,getComputedStyle(e).whiteSpace]).slice(0,12)}})
   if(metrics.scroll>w+1||metrics.folderScroll>metrics.folder+2){
     await p.screenshot({path:path.join(process.env.LOCALMD_DIRECTORY_EVIDENCE??tmp,'directory-narrow-'+w+'.png')})
     assert.fail(JSON.stringify(metrics))
   }
   check('long file name fits narrow and desktop widths '+w,metrics)
 }
 await p.setViewportSize({width:1440,height:900});await crumbOpen('Group')
 // Native file rename and full parent rename follow the original directory,
 // backing file name, and exact ordinary source identities.
 await rename(files[0][0],path.join(group,'A-new.md'));await entry('A-new.md').waitFor()
 await wait(async()=>{const s=await readFile(index,'utf8');return s.includes('A-new.md')&&!s.includes('[A.md]')})
 const changed=path.join(root,'Changed');await rename(group,changed);await title('Changed').waitFor()
 await wait(async()=>await absent(path.join(changed,'Group.md'))&&(await readFile(path.join(changed,'Changed.md'),'utf8')).includes('A-new.md'),16000)
 check('file rename, directory rename and actual generated Markdown name/content update live')
 // Navigate through original empty directory, create a replacement at the
 // old spelling, then use the real browser Back history.
 await entry('Empty').click();await title('Empty').waitFor();assert.equal((await groupEntries()).length,0)
 await crumbOpen('Changed');await rename(path.join(changed,'Empty'),path.join(changed,'OriginalEmpty'))
 await mkdir(path.join(changed,'Empty'));await writeFile(path.join(changed,'Empty','Replacement.md'),'# replacement\n')
 await entry('OriginalEmpty').waitFor();await p.goBack();await title('OriginalEmpty').waitFor()
 assert.equal((await groupEntries()).length,0);assert.equal(await dir.getByText('Replacement.md').count(),0)
 await p.goForward();await title('Changed').waitFor();await entry('B.md').click();await editorHeading('Document B').waitFor();await p.goBack();await title('Changed').waitFor()
 check('browser directory history follows native identity rather than a same-name substitute; child opens ordinary editor')
 // Both history systems must preserve document identity when the user hides
 // the document id from the address bar.
 const settings=()=>p.getByRole('button',{name:'设置',exact:true}).click()
 await settings();await panel.getByRole('tab',{name:'外观',exact:true}).click()
 await panel.getByRole('radio',{name:'工作区首页',exact:true}).check();await panel.getByRole('button',{name:'关闭对话框',exact:true}).click()
 assert.ok(!new URL(p.url()).searchParams.has('doc'))
 await entry('B.md').click();await editorHeading('Document B').waitFor()
 await p.goBack();await title('Changed').waitFor();await p.goForward();await editorHeading('Document B').waitFor()
 await settings();await panel.getByRole('tab',{name:'工作区',exact:true}).click();await panel.getByRole('button',{name:'后退',exact:true}).click();await title('Changed').waitFor()
 await settings();await panel.getByRole('tab',{name:'工作区',exact:true}).click();await panel.getByRole('button',{name:'前进',exact:true}).click();await editorHeading('Document B').waitFor()
 await crumbOpen('Changed');check('hidden-address mode preserves document and folder through browser/workspace back and forward')
 await crumbOpen('文库','notes');assert.ok(await entry('Changed').isVisible())
 // Root generation is separately explicit; use the actual folder basename in
 // its Markdown, while the sidebar continues to use the user-configured id.
 const rootGeneration=p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/library/directory-page')
 await rootRow.click({button:'right'});await menu.getByRole('menuitem',{name:'生成目录索引',exact:true}).click()
 const rootResponse=await rootGeneration;assert.equal(rootResponse.status(),200);const rootResult=await rootResponse.json()
 assert.equal(rootResult.complete,false);assert.equal(rootResult.createdCount,2);assert.ok(rootResult.skippedCount>=1)
 assert.ok(rootResult.failures.some(f=>f.path==='Blocked'))
 await wait(async()=>(await readFile(path.join(root,'notes.md'),'utf8')).includes('](./Changed/Changed.md)'))
 assert.ok((await readFile(path.join(root,'notes.md'),'utf8')).includes('](./Ties/Ties.md)'))
 assert.ok(await absent(path.join(blocked,'Inner','Inner.md')));assert.ok(blockedBytes.equals(await readFile(blockedIndex)))
 assert.equal((await stat(blockedIndex,{bigint:true})).mtimeNs,blockedMtime)
 const partial=dir.locator('.folder-generation-report');await partial.waitFor();await partial.locator('summary').click()
 assert.ok((await partial.innerText()).includes('Blocked'))
 const rootIndex=tree.getByRole('button',{name:'notes.md',exact:true});await rootIndex.waitFor();assert.ok(await rootIndex.evaluate(el=>!el.closest('[data-sort-id]')))
 assert.ok(!(await groupEntries()).includes('notes.md'))
 check('recursive root uses actual basename, preserves blocked ordinary branches and presents partial failure detail',rootResult)
 // Collation ties must not depend on the API's mtime order or the scanner's
 // original insertion order. Check all three representations after mtime change.
 await entry('Ties').click();await title('Ties').waitFor();await expand(folderRow('Ties'))
 const expectedTies=['02.md','2.md','A.md','Á.md'];assert.deepEqual(await groupEntries(),expectedTies)
 await folderRow('Ties').click({button:'right'});assert.ok(await menu.getByRole('menuitem',{name:'生成目录索引（已生成）',exact:true}).isDisabled());await p.keyboard.press('Escape')
 const tieIndex=path.join(ties,'Ties.md')
 const tieText=await readFile(tieIndex,'utf8')
 const inOrder=txt=>expectedTies.every((name,i)=>txt.includes('['+name+']')&&(i===0||txt.indexOf('['+expectedTies[i-1]+']')<txt.indexOf('['+name+']')))
 assert.ok(inOrder(tieText))
 await utimes(path.join(ties,'2.md'),new Date(),new Date(Date.now()+15000))
 await wait(async()=>{const r=await p.request.get(service.origin+'/api/catalog'),c=await r.json();return c.docs.find(d=>d.path==='Ties/2.md')?.docId===c.docs[0]?.docId})
 assert.deepEqual(await groupEntries(),expectedTies)
 const treeTies=await tree.locator('.tree-row button[data-menu-doc]').evaluateAll(els=>els.filter(e=>e.getAttribute('title')?.startsWith('文库/Ties/')&&e.getAttribute('aria-label')!=='Ties.md').map(e=>e.getAttribute('aria-label')))
 assert.deepEqual(treeTies,expectedTies);assert.equal(await readFile(tieIndex,'utf8'),tieText)
 check('collation-equivalent names preserve exact UI/sidebar/Markdown order after native mtime change')
 const readRoot=tree.locator('[data-menu-folder="只读库"]');await readRoot.waitFor();await readRoot.click({button:'right'});assert.equal(await menu.getByRole('menuitem',{name:'生成目录索引',exact:true}).isDisabled(),true)
 await menu.getByRole('menuitem',{name:'打开目录页',exact:true}).click();await title('read').waitFor();assert.ok(await entry('Readonly.md').isVisible())
 assert.ok(await absent(path.join(read,'read.md')))
 for(const old of before){const file=old.file.startsWith(group)?old.file.replace(group,changed).replace(/A\.md$/,'A-new.md'):old.file;assert.ok(old.bytes.equals(await readFile(file)));assert.equal((await stat(file,{bigint:true})).mtimeNs,old.mtime)}
 assert.equal(generations().length,3);assert.ok(generations().every(c=>c.method==='POST'));assert.deepEqual(errors,[])
 check('root and read-only root browse safely; all ordinary source bytes/mtime unchanged; only three explicit recursive generations (existing child, its parent and root)',generations())
 await ctx.close();console.log(JSON.stringify({passed:reports.length,reports,errors},null,2))
}finally{await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
