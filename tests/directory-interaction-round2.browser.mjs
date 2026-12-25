// Second independent directory UI round: native Chrome/isolated NTFS fixture.
// Count real user workflows separately from the number of synthetic files.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'

const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'lmd-folder-round2-'))
const notes=path.join(tmp,'notes'),project=path.join(notes,'Project'),bulk=path.join(notes,'Bulk'),nested=path.join(bulk,'zz-target')
const evidence=process.env.LOCALMD_DIRECTORY_EVIDENCE
const originals=[],reports=[],errors=[],external=[],calls=[]
const wire=x=>Buffer.from('\ufeff'+x.replaceAll('\n','\r\n'))
const aText='# Draft anchor\n\nORIGINAL A\n',bText='# Stable B\n\nORIGINAL B\n',aFile=path.join(project,'A.md')
const append='DRAFT AFTER DIRECTORY SWITCH'
const wait=async(fn,label,limit=15000)=>{const end=Date.now()+limit;let last;do{try{last=await fn();if(last)return last}catch(e){last=e}await sleep(65)}while(Date.now()<end);throw Error(label+': '+String(last))}
const pass=(name,details={})=>{const r={name,...details};reports.push(r);console.log('PASS '+JSON.stringify(r))}
const approx=(value,expected,label,tolerance=2)=>assert.ok(Math.abs(value-expected)<=tolerance,label+': '+value+' vs '+expected)
let service,browser
try{
 await fs.mkdir(path.join(project,'Empty'),{recursive:true})
 await fs.mkdir(path.join(project,'Chapter','Deep'),{recursive:true})
 await fs.mkdir(nested,{recursive:true})
 const seed=async(file,body)=>{const bytes=wire(body);await fs.writeFile(file,bytes);originals.push({file,bytes})}
 await seed(aFile,aText);await seed(path.join(project,'B.md'),bText);await seed(path.join(project,'Chapter','Deep','重复的标题.md'),'# Nested source\n')
 for(let i=0;i<96;i++)await fs.mkdir(path.join(bulk,'dir-'+String(i).padStart(3,'0')))
 for(let i=0;i<480;i++)await seed(path.join(bulk,'file-'+String(i).padStart(3,'0')+'.md'),'# Bulk file '+i+'\n')
 for(let i=0;i<128;i++)await seed(path.join(nested,'child-'+String(i).padStart(3,'0')+'.md'),'# Child file '+i+'\n')
 await fs.utimes(aFile,new Date(),new Date(Date.now()+30000))
 for(const f of originals)f.mtime=(await fs.stat(f.file,{bigint:true})).mtimeNs
 const cfg=parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.server.port=await new Promise((ok,j)=>{const s=net.createServer().once('error',j);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
 assert.notEqual(cfg.server.port,17680)
 cfg.roots=[{id:'QA',path:notes,access:'edit'}];cfg.ui.mode='sv';cfg.ui.documentLinks=true;cfg.save.mode='manual';cfg.save.draftDelayMs=1000
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lan.enabled=false;cfg.plantuml.enabled=false;cfg.logging.enabled=false
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 if(evidence)await fs.mkdir(evidence,{recursive:true})
 const ctx=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',colorScheme:'light'})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(new URL(r.request().url()).origin);return r.abort()})
 await ctx.addInitScript(()=>{
   if(window!==top)return
   window.__longTasks=[]
   if(window.PerformanceObserver?.supportedEntryTypes?.includes('longtask'))new PerformanceObserver(list=>window.__longTasks.push(...list.getEntries().map(x=>x.duration))).observe({entryTypes:['longtask']})
 })
 const p=await ctx.newPage();p.setDefaultTimeout(9000)
 p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{const u=new URL(r.url());if(!u.pathname.startsWith('/api/'))return;let body;try{body=r.postDataJSON()}catch{}calls.push({request:r,path:u.pathname,method:r.method(),body})})
 p.on('response',r=>{const item=calls.find(x=>x.request===r.request());if(item)item.status=r.status()})
 const view=p.getByRole('region',{name:'目录页'}),crumb=p.locator('.breadcrumb'),tree=p.locator('aside.sidebar>.tree-body'),menu=p.getByRole('menu')
 const head=name=>view.getByRole('heading',{name,exact:true})
 const row=name=>view.getByRole('button',{name,exact:true})
 const btn=name=>p.getByRole('button',{name,exact:true})
 const frame=p.frameLocator('iframe.lmd-editor'),source=frame.locator('textarea.vditor-sv:visible')
 const panel=p.getByRole('dialog',{name:'设置'})
 const showFolder=async(name,expected=name)=>{await crumb.getByRole('button',{name,exact:true}).click();await head(expected).waitFor()}
 const openSettings=async(category)=>{if(await btn('设置').isVisible())await btn('设置').click();else{await btn('更多').click();await menu.getByRole('menuitem',{name:'设置',exact:true}).click()}await panel.getByRole('tab',{name:category,exact:true}).click()}
 const closeSettings=async()=>{await p.keyboard.press('Escape');await panel.waitFor({state:'hidden'})}
 const snap=async(name)=>{if(evidence)await p.screenshot({path:path.join(evidence,'round2-'+name+'.png'),animations:'disabled'})}
 const names=()=>view.locator('.folder-entry').allTextContents()
 const expand=async(folder)=>{const r=tree.locator('[data-menu-folder="'+folder+'"]');await r.waitFor();if(await r.getAttribute('aria-expanded')==='false')await r.click();return r}
 const diskIndex=path.join(project,'Project.md')
 const cat=async()=>{const r=await p.request.get(service.origin+'/api/catalog');assert.equal(r.status(),200);return r.json()}
 const edits=()=>calls.filter(c=>c.method==='PUT'&&c.path.endsWith('/content'))
 const draftCalls=id=>calls.filter(c=>c.method==='PUT'&&c.path.startsWith('/api/docs/'+id+'/drafts/'))
 const generationCalls=()=>calls.filter(c=>c.path==='/api/library/directory-page'&&c.method==='POST')
 const geom=()=>view.evaluate(el=>{
   const body=el.querySelector('.folder-view-body').getBoundingClientRect(),h=el.querySelector('.folder-view-title'),v=el.getBoundingClientRect(),style=getComputedStyle(h)
   return {outer:v.width,client:el.clientWidth,column:body.width,x:h.getBoundingClientRect().left,level:h.tagName,font:parseFloat(style.fontSize),theme:document.documentElement.dataset.theme,scroll:el.scrollTop,
     rows:[...el.querySelectorAll('.folder-entry')].slice(0,10).map(r=>{const icon=r.querySelector('svg').getBoundingClientRect(),text=r.querySelector('span').getBoundingClientRect();return [icon.x,text.x,text.right]}),right:body.right}
 })
 const settle=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
 const aligned=async()=>{await settle();const g=await geom();for(const [icon,text,right] of g.rows){approx(icon,g.x,'icon x');approx(text,g.x+28,'label x');assert.ok(right<=g.right+2)}return g}
 await p.goto(service.ticket());await source.waitFor();await wait(()=>source.isEditable(),'source editor editable')
 const initial=await cat(),id=initial.docs.find(d=>d.path==='Project/A.md').docId
 assert.ok((await source.inputValue()).includes('ORIGINAL A'))
 // Real keyboard input followed immediately by real breadcrumb click, before
 // the ordinary debounce could be relied upon. No editing the index itself.
 await source.press('Control+End');await source.press('Enter');await p.keyboard.insertText(append)
 const expected=await source.inputValue();assert.ok(expected.includes(append))
 await showFolder('Project');assert.equal(await p.locator('iframe.lmd-editor').count(),0)
 await wait(()=>draftCalls(id).some(r=>r.status===200&&r.body?.text===expected),'latest draft persisted after real navigation')
 assert.deepEqual(await fs.readFile(aFile),wire(aText));assert.equal(edits().length,0)
 await row('B.md').click();await wait(async()=>await p.title()==='B','B opened');await source.waitFor()
 assert.ok((await source.inputValue()).includes('ORIGINAL B'))
 await p.goBack();await head('Project').waitFor();await p.goBack()
 await source.waitFor();await wait(async()=>await source.inputValue()===expected,'browser back restores dirty buffer')
 assert.equal(edits().length,0)
 await showFolder('Project')
 pass('keyboard dirty edit → immediate directory → another doc → browser back twice; exact draft and unchanged original bytes',{draftPUTs:draftCalls(id).filter(r=>r.status===200).length,characters:expected.length})
 // Real manual recursive generation must not commit A's draft or open an
 // editor for the managed index. Index files are fixed, including drag guards.
 await expand('QA');const dir=await expand('QA/Project')
 const made=p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/library/directory-page')
 await dir.click({button:'right'});await menu.getByRole('menuitem',{name:'生成目录索引',exact:true}).click()
 const generated=await made;assert.equal(generated.status(),200);const result=await generated.json()
 assert.equal(result.createdCount,4);assert.equal(result.complete,true)
 const idx=tree.getByRole('button',{name:'Project.md',exact:true}),a=tree.getByRole('button',{name:'A.md',exact:true})
 await idx.waitFor();await a.waitFor()
 const indexText=await fs.readFile(diskIndex,'utf8')
 const idxbox=await idx.boundingBox(),abox=await a.boundingBox()
 assert.ok(idxbox&&abox)
 await p.mouse.move(idxbox.x+idxbox.width/2,idxbox.y+idxbox.height/2);await p.mouse.down()
 await p.mouse.move(abox.x+abox.width/2,abox.y+abox.height-2,{steps:12});await p.mouse.up()
 await settle()
 assert.equal(await fs.readFile(diskIndex,'utf8'),indexText);assert.ok(!(await names()).includes('Project.md'))
 assert.ok(await idx.evaluate(e=>!e.closest('[data-sort-id]')))
 await idx.press('Alt+ArrowDown');assert.ok(await idx.evaluate(e=>!e.closest('[data-sort-id]')))
 await idx.click();await head('Project').waitFor();assert.equal(await p.locator('iframe.lmd-editor').count(),0)
 const indexId=new URL(p.url()).searchParams.get('doc');assert.match(indexId,/^[a-f0-9]{32}$/)
 await p.keyboard.press('Control+k');const search=p.getByRole('combobox',{name:'搜索文件'})
 await search.fill('Project.md');const hit=p.getByRole('option').filter({hasText:'Project.md'});await hit.click();await head('Project').waitFor()
 assert.equal(await p.locator('iframe.lmd-editor').count(),0)
 await row('A.md').click();await source.waitFor();await wait(async()=>await source.inputValue()===expected,'dirty text preserved around generated index')
 await showFolder('Project')
 pass('generated-index drag and Alt+Arrow cannot move; quick search opens readonly page; original unsaved text stays intact',{created:result.createdCount,indexId})
 // H1–H6 real semantic tags, actual rendered decreasing sizes, live theme,
 // and two changes to shared width without leaving the directory.
 const levels=[]
 for(const h of [1,2,3,4,5,6]){
   await openSettings('文档目录');const radio=panel.getByRole('radiogroup',{name:'目录页标题大小'}).getByRole('radio',{name:'H'+h,exact:true});await radio.check();assert.ok(await radio.isChecked());await closeSettings()
   await view.getByRole('heading',{name:'Project',level:h,exact:true}).waitFor()
   const m=await aligned();assert.equal(m.level,'H'+h)
   if(levels.length)assert.ok(m.font<levels.at(-1).font,'heading sizes should decrease')
   levels.push(m)
 }
 await openSettings('外观');await panel.getByRole('radio',{name:'深色',exact:true}).check();await closeSettings()
 assert.equal((await geom()).theme,'dark')
 await openSettings('编辑区宽度');const slider=panel.getByRole('slider',{name:'正文宽度',exact:true})
 const widthLabel=async()=>{let actual,label;await wait(async()=>{actual=await geom();label=await panel.locator('.settings-width-effective').innerText();const width=Math.round(actual.column),percent=Math.round(width*100/actual.client);return label.includes('当前正文 '+width+' px · '+percent+'%')},'actual directory width and ratio in settings',5000);return label}
 const recommendedLabel=await widthLabel()
 await slider.press('Home');assert.equal(Number(await slider.inputValue()),40);const narrowLabel=await widthLabel();await closeSettings();const narrow=await aligned()
 await openSettings('编辑区宽度');await slider.press('End');assert.equal(Number(await slider.inputValue()),100);const wideLabel=await widthLabel();await closeSettings();const wide=await aligned()
 assert.ok(wide.column>narrow.column*1.6)
 await btn('收起侧栏').click();const closed=await aligned();assert.ok(closed.column>wide.column)
 await snap('H6-dark-wide')
 await p.reload();await view.getByRole('heading',{name:'Project',level:6,exact:true}).waitFor();assert.equal((await geom()).theme,'dark')
 assert.ok((await geom()).column>narrow.column*1.6)
 await openSettings('编辑区宽度');const reloadLabel=await widthLabel();await closeSettings()
 pass('all actual H1–H6 sizes, live dark theme, widths 40/100, closed sidebar and reload persistence with exact measured width readout',{fonts:levels.map(m=>m.font),labels:[recommendedLabel,narrowLabel,wideLabel,reloadLabel],narrow,wide,closed})
 // External file additions/renames/removal must converge both the directory
 // view and physical generated Markdown. Only disposable file is removed.
 const watch=path.join(project,'即时新增.md'),renamed=path.join(project,'即时改名.md')
 await fs.writeFile(watch,'# Watch this\n');await row('即时新增.md').waitFor();await wait(async()=>(await fs.readFile(diskIndex,'utf8')).includes('即时新增.md'),'generated link to external addition')
 await fs.rename(watch,renamed);await row('即时改名.md').waitFor();await row('即时新增.md').waitFor({state:'detached'})
 await wait(async()=>{const txt=await fs.readFile(diskIndex,'utf8');return txt.includes('即时改名.md')&&!txt.includes('即时新增.md')},'rename link')
 await fs.unlink(renamed);await row('即时改名.md').waitFor({state:'detached'})
 await wait(async()=>!(await fs.readFile(diskIndex,'utf8')).includes('即时改名.md'),'external removal link')
 assert.equal(edits().length,0);assert.equal(generationCalls().length,1)
 pass('native external add → rename → remove: live rows and generated MD converge without reload; no extra generation request')
 // A large directory containing 577 actual entries, plus 128 child docs.
 // Observe native wheel + actual click, not only synthetic filtering/unit counts.
 await showFolder('QA','notes');const bulkStart=Date.now();await row('Bulk').click();await head('Bulk').waitFor();await row('dir-000').waitFor()
 const firstMs=Date.now()-bulkStart,firstMounted=await view.locator('.folder-entry').count();assert.ok(firstMounted<=160&&firstMounted>=80)
 const reveal=async(name)=>{
   const target=row(name),start=Date.now();let wheels=0
   while(!await target.count()&&wheels<90){
     const r=await view.boundingBox();await p.mouse.move(r.x+r.width*.65,r.y+r.height*.7);await p.mouse.wheel(0,2400);wheels++;await sleep(80)
   }
   assert.ok(await target.count(),name+' missing after wheel progressive loading')
   // Any subsequent correction merely places native click point inside the
   // scroll viewport; the initial progressive loading was real wheel input.
   await target.scrollIntoViewIfNeeded();assert.ok(await target.isVisible())
   const s=await geom();return {wheels,ms:Date.now()-start,mounted:await view.locator('.folder-entry').count(),scrollTop:s.scroll}
 }
 const bottom=await reveal('file-479.md');assert.ok(bottom.scrollTop>1000&&bottom.wheels>0)
 await row('file-479.md').click();await wait(async()=>await p.title()==='file-479','last large doc clicked')
 await source.waitFor();assert.ok((await source.inputValue()).includes('Bulk file 479'))
 await openSettings('编辑区宽度')
 let docLabel;await wait(async()=>{const m=await frame.locator('.vditor-preview > .vditor-reset:visible').evaluate(e=>{const s=getComputedStyle(e),w=e.clientWidth;return {column:Math.round(w-parseFloat(s.paddingLeft)-parseFloat(s.paddingRight)),pane:w}});docLabel=await panel.locator('.settings-width-effective').innerText();return docLabel.includes('当前正文 '+m.column+' px · '+Math.round(m.column*100/m.pane)+'%')},'ordinary split-preview measurement replaces directory geometry',5000)
 await closeSettings()
 await p.goBack();await head('Bulk').waitFor()
 const mid=await reveal('zz-target');assert.ok(mid.scrollTop>1000)
 await row('zz-target').click();await head('zz-target').waitFor();await settle()
 const childTop=await geom();assert.equal(childTop.scroll,0,'new large directory starts at its title rather than inheriting old scroll')
 const first=row('child-000.md');await first.focus();await p.keyboard.press('Enter');await wait(async()=>await p.title()==='child-000','first child keyboard activation')
 await source.waitFor();assert.ok((await source.inputValue()).includes('Child file 0'))
 await showFolder('zz-target');const last=await reveal('child-127.md')
 await row('child-127.md').click();await wait(async()=>await p.title()==='child-127','last child clicked');await source.waitFor()
 assert.ok((await source.inputValue()).includes('Child file 127'))
 await showFolder('zz-target');await snap('large-nested')
 const tasks=await p.evaluate(()=>window.__longTasks??[])
 pass('large directory progressive mounting, real wheel/click last entry; nested resets scroll and keyboard Enter navigates exact first/last documents',{entries:577+128,firstMs,firstMounted,bottom,mid,last,docLabel,childTop:childTop.scroll,longTaskCount:tasks.length,longestTaskMs:Math.max(0,...tasks)})
 assert.equal(await fs.stat(path.join(bulk,'Bulk.md')).then(()=>true,e=>e.code!=='ENOENT'),false)
 assert.equal(await fs.stat(path.join(nested,'zz-target.md')).then(()=>true,e=>e.code!=='ENOENT'),false)
 // Exact untouched originals, including dirty A's disk bytes and mtime.
 for(const f of originals){assert.deepEqual(await fs.readFile(f.file),f.bytes);assert.equal((await fs.stat(f.file,{bigint:true})).mtimeNs,f.mtime)}
 assert.equal(edits().length,0);assert.equal(generationCalls().length,1)
 assert.ok(draftCalls(id).some(r=>r.status===200&&r.body?.text===expected))
 assert.equal(calls.filter(r=>r.path.startsWith('/api/docs/'+indexId+'/drafts/')&&r.method==='PUT').length,0)
 assert.deepEqual(errors,[]);assert.deepEqual(external,[])
 pass('final exact BOM/CRLF bytes + nanosecond mtime, no ordinary content writes, no index drafts, no external/page errors',{originals:originals.length,recursivePOSTs:generationCalls().length,api:calls.length})
 await ctx.close()
 console.log(JSON.stringify({passed:reports.length,chrome:browser.version(),reports,errors},null,2))
}finally{await browser?.close();await service?.close();await fs.rm(tmp,{recursive:true,force:true,maxRetries:3})}
