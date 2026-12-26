// Additional real Chromium directory/ordinary editor crossover; no live data.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-dir-cross-')),notes=path.join(tmp,'notes'),read=path.join(tmp,'read-only')
const project=path.join(notes,'Project'),newProject=path.join(notes,'Renamed 项目')
const fileNames=['WYS.md','IR.md','SV.md','Anchor.md'],modes=['wysiwyg','ir','sv'],labels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const tag=['WYS','IR','SV'],title=t=>'Heading '+t,source=t=>'# '+title(t)+'\n\nBASE '+t+'\n'
const wire=x=>Buffer.from('\ufeff'+x.replaceAll('\n','\r\n')),originals=[],report=[],errors=[],events=[]
const evidence=process.env.LOCALMD_DIRECTORY_EVIDENCE
const pass=(name,data={})=>{report.push({name,...data});console.log('PASS',JSON.stringify(report.at(-1)))}
const wait=async(fn,label,ms=17000)=>{const end=Date.now()+ms;let last;do{try{last=await fn();if(last)return last}catch(e){last=e}await sleep(75)}while(Date.now()<end);throw Error(label+': '+String(last))}
const viewport=(process.env.DIR_CROSS_SMALL==='1'||process.argv.includes('--small'))?{width:1024,height:768}:{width:1440,height:900}
let service,browser,ctx,p
try{
 await fs.mkdir(path.join(project,'层级 Deep','Empty'),{recursive:true})
 await fs.mkdir(read,{recursive:true})
 for(const name of fileNames){
  const f=path.join(project,name),t=name.slice(0,-3),b=wire(source(t));await fs.writeFile(f,b)
  originals.push({name,bytes:b,mtime:(await fs.stat(f,{bigint:true})).mtimeNs})
 }
 const longName='长名称'.repeat(22)+'😀.md',longFile=path.join(project,'层级 Deep',longName),longData=wire('# Long name\n')
 await fs.writeFile(longFile,longData)
 const readFile=path.join(read,'只读文档.md'),readData=wire('# Read-only root\n');await fs.writeFile(readFile,readData)
 const longMtime=(await fs.stat(longFile,{bigint:true})).mtimeNs,readMtime=(await fs.stat(readFile,{bigint:true})).mtimeNs
 const cfg=parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
 assert.notEqual(cfg.server.port,17680);cfg.roots=[{id:'QA',path:notes,access:'edit'},{id:'READ',path:read,access:'read'}]
 cfg.ui.mode='wysiwyg';cfg.ui.documentLinks=true;cfg.save.mode='manual';cfg.save.draftDelayMs=900;cfg.logging.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 ctx=await browser.newContext({viewport,colorScheme:viewport.width===1024?'dark':'light',locale:'zh-CN'})
 await ctx.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.startup','"blank"')})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{errors.push('external request '+new URL(r.request().url()).origin);return r.abort()})
 p=await ctx.newPage();p.setDefaultTimeout(11000);p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/')){let body;try{body=r.postDataJSON()}catch{}events.push({request:r,path:u.pathname,method:r.method(),body})}})
 p.on('response',r=>{const e=events.find(e=>e.request===r.request());if(e)e.status=r.status()})
 const btn=n=>p.getByRole('button',{name:n,exact:true}),tree=p.locator('aside.sidebar>.tree-body'),menu=p.getByRole('menu')
 const region=p.getByRole('region',{name:'目录页'}),folderHead=n=>region.getByRole('heading',{name:n,exact:true}),row=n=>region.getByRole('button',{name:n,exact:true})
 const fr=p.frameLocator('iframe.lmd-editor'),html=fr.locator('html'),sourceField=fr.locator('textarea.vditor-sv:visible')
 const cat=async()=>{const r=await p.request.get(service.origin+'/api/catalog');assert.equal(r.status(),200);return await r.json()}
 const expand=async(key)=>{const el=tree.locator('[data-menu-folder="'+key+'"]');await el.waitFor();if(await el.getAttribute('aria-expanded')==='false')await el.click();return el}
 const quick=async(name)=>{await p.keyboard.press('Control+k');const q=p.getByRole('combobox',{name:'搜索文件'});await q.fill(name);const hit=p.getByRole('option').filter({hasText:name});await hit.click()}
 const docReady=async(t,mode)=>{await p.waitForFunction(t=>document.title===t,t);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();if(mode)await fr.locator('html[data-mode="'+mode+'"]').waitFor({state:'attached'})}
 const setMode=async(t,mode)=>{if(await html.getAttribute('data-mode')!==mode)await btn(labels[mode]).click();await docReady(t,mode)}
 const activeBody=mode=>mode==='sv'?sourceField:fr.locator((mode==='ir'?'.vditor-ir':'.vditor-wysiwyg')+' > .vditor-reset:visible')
 const content=async(mode)=>mode==='sv'?await sourceField.inputValue():await activeBody(mode).innerText()
 const showFolder=async(name,expect=name)=>{await p.locator('.breadcrumb').getByRole('button',{name,exact:true}).click();await folderHead(expect).waitFor()}
 const layout=async()=>region.evaluate(el=>{const h=el.querySelector('.folder-view-title').getBoundingClientRect(),b=el.querySelector('.folder-view-body').getBoundingClientRect();return {title:h.x,width:b.width,view:el.clientWidth,rows:[...el.querySelectorAll('.folder-entry')].map(r=>{const i=r.querySelector('svg').getBoundingClientRect(),s=r.querySelector('span').getBoundingClientRect();return [i.x,s.x,s.right]})}})
 const settings=p.getByRole('dialog',{name:'设置'})
 const openSettings=async(category)=>{await btn('设置').click();await settings.getByRole('tab',{name:category,exact:true}).click()}
 const closeSettings=async()=>{await p.keyboard.press('Escape');await settings.waitFor({state:'hidden'})}
 const distinctDrafts=new Map(),ids={}
 const generation=()=>events.filter(e=>e.method==='POST'&&e.path==='/api/library/directory-page')
 const ordinaryWrites=()=>events.filter(e=>e.method==='PUT'&&e.path.endsWith('/content'))
 await p.goto(service.ticket());await p.getByRole('combobox',{name:'搜索文件'}).waitFor()
 for(const d of (await cat()).docs)if(d.path.startsWith('Project/'))ids[path.basename(d.path)]=d.docId
 await expand('QA');const group=await expand('QA/Project')
 await group.click({button:'right'});await menu.getByRole('menuitem',{name:'生成目录索引',exact:true}).click()
 await wait(async()=>{const c=await cat();return c.docs.find(d=>d.path==='Project/Project.md')?.generatedIndex},'index creation')
 const index=(await cat()).docs.find(d=>d.path==='Project/Project.md'),indexId=index.docId
 assert.equal(generation().length,1)
 await quick('Project.md');await folderHead('Project').waitFor()
 assert.equal(await p.locator('iframe.lmd-editor').count(),0);assert.equal(new URL(p.url()).searchParams.get('doc'),indexId)
 pass('manual recursive index generated exactly once and quick search selects read-only folder',{id:indexId})
 for(let i=0;i<modes.length;i++){
  const mode=modes[i],t=tag[i],name=t+'.md',id=ids[name],marker=' DRAFT-'+t+'-保持'
  await row(name).click();await docReady(t);await setMode(t,mode)
  const body=activeBody(mode)
  await wait(()=>body.isEditable(),mode+' editor is writable')
  if(mode==='sv'){await body.press('Control+End');await body.press('Backspace');await body.press('End');await p.keyboard.insertText(marker);await body.press('Enter')}
  else{await body.getByText('BASE '+t,{exact:true}).click();await p.keyboard.press('End');await p.keyboard.insertText(marker)}
  await wait(async()=>(await content(mode)).includes(marker.trim()),mode+' typed marker appears')
  // Three different real user paths away from a live edit. No waiting for
  // draft debounce is necessary; entering directory flushes current buffer.
  if(i===0)await showFolder('Project')
  else if(i===1){await quick('Project.md');await folderHead('Project').waitFor()}
  else{await p.locator('.breadcrumb').getByRole('button',{name:'Project',exact:true}).focus();await p.keyboard.press('Enter');await folderHead('Project').waitFor()}
  assert.equal(await p.locator('iframe.lmd-editor').count(),0)
  const draft=await wait(()=>events.find(e=>e.status===200&&e.method==='PUT'&&e.path.startsWith('/api/docs/'+id+'/drafts/')&&e.body?.text.includes(marker.trim())),'persist typed draft')
  assert.ok(draft.body.text.includes('# '+title(t))&&draft.body.text.includes('BASE '+t))
  distinctDrafts.set(t,draft.body.text)
  // A browser history traversal must preserve both exact document and mode.
  await p.goBack();await docReady(t,mode);await wait(async()=>(await content(mode)).includes(marker.trim()),'browser Back restores active buffer')
  await setMode(t,'sv');await wait(async()=>(await sourceField.inputValue()).trim()===draft.body.text.trim(),'exact Markdown after mode switch')
  // Real directory navigation again, and selection of a different ordinary
  // document by full-text search result from the read-only page.
  await showFolder('Project')
  await p.keyboard.press('Control+Shift+f')
  const search=p.getByRole('dialog',{name:'全文搜索'});await search.waitFor()
  const automatic=viewport.width===1024,auto=search.getByRole('button',{name:'输入即搜',exact:true})
  if((await auto.getAttribute('aria-pressed')==='true')!==automatic)await auto.click()
  assert.equal(await auto.getAttribute('aria-pressed'),String(automatic))
  await search.getByRole('group',{name:'打开方式'}).getByRole('button',{name:labels[mode],exact:true}).click()
  const mark=events.length
  await search.getByRole('textbox',{name:'搜索正文'}).fill('BASE Anchor')
  if(!automatic)await search.getByRole('button',{name:'搜索',exact:true}).click()
  try{
    await wait(()=>events.slice(mark).some(e=>e.path==='/api/library/search'&&e.status===200&&e.body?.q==='BASE Anchor'),'actual search response')
    await search.getByRole('button',{name:/Anchor\.md，/}).click()
  }catch(e){
    console.log('SEARCH DIAGNOSTIC',JSON.stringify({mode,automatic,dialog:await search.innerText().catch(()=>null),calls:events.slice(mark).filter(x=>x.path==='/api/library/search').map(({path,method,status,body})=>({path,method,status,body}))}))
    if(evidence)await p.screenshot({path:path.join(evidence,'search-failure-'+viewport.width+'-'+mode+'.png')})
    throw e
  }
  await docReady('Anchor',mode)
  assert.ok((await content(mode)).includes('BASE Anchor'))
  await p.goBack();await folderHead('Project').waitFor()
  assert.equal(await p.locator('iframe.lmd-editor').count(),0)
  // The old dirty document is still in the ordinary tab strip, distinct
  // from the managed index.
  const tabs=p.getByRole('navigation',{name:'打开的文档'})
  await tabs.getByRole('button',{name,exact:true}).click();await docReady(t,'sv')
  await wait(async()=>(await sourceField.inputValue()).trim()===draft.body.text.trim(),'tab return keeps full dirty Markdown')
  await showFolder('Project')
  pass('mode crossover '+mode,{id,characters:draft.body.text.length,automaticSearch:automatic,draftPuts:events.filter(e=>e.path.startsWith('/api/docs/'+id+'/drafts/')&&e.status===200).length})
 }
 if(viewport.width===1024){
  // From a real directory page, a manually stopped input-as-you-type query
  // must preserve prior results, keep usable focus, and ignore late completion.
  await p.keyboard.press('Control+Shift+f')
  const search=p.getByRole('dialog',{name:'全文搜索'}),input=search.getByRole('textbox',{name:'搜索正文'})
  await search.waitFor();await input.fill('BASE Anchor')
  const prior=search.getByRole('button',{name:/Anchor\.md，/});await prior.waitFor()
  let entered,release
  const intercepted=new Promise(r=>entered=r),held=new Promise(r=>release=r)
  let hold=true
  const pattern='**/api/library/search'
  const route=async r=>{if(hold&&r.request().postDataJSON()?.q==='BASE WYS'){hold=false;entered();await held}await r.continue().catch(()=>{})}
  await p.route(pattern,route)
  try{
   await input.fill('BASE WYS')
   await Promise.race([intercepted,sleep(12000).then(()=>{throw Error('automatic request did not start')})])
   await search.getByRole('button',{name:'停止',exact:true}).click()
   await search.getByRole('status').filter({hasText:'搜索已停止'}).waitFor()
   await prior.waitFor();assert.equal(await prior.isEnabled(),true)
   const focus=await search.evaluate(d=>({inside:d.contains(document.activeElement),text:document.activeElement?.textContent,role:document.activeElement?.tagName}))
   assert.ok(focus.inside,'stopped search must retain visible dialog focus')
   release();await sleep(350)
   assert.equal(await search.getByRole('button',{name:/WYS\.md，/}).count(),0);assert.ok(await prior.isEnabled())
   await input.press('Enter')
   await search.getByRole('button',{name:/WYS\.md，/}).waitFor();assert.equal(await prior.count(),0)
   assert.equal(await input.evaluate(e=>document.activeElement===e),true)
   await p.keyboard.press('Escape');await search.waitFor({state:'hidden'});await folderHead('Project').waitFor()
   pass('automatic query from directory: actual Stop preserves old result and modal focus; late response ignored; Enter retries current query',{focus})
  }finally{release();await p.unroute(pattern,route)}
 }
 assert.equal(ordinaryWrites().length,0)
 // All three unsaved documents are retained while the native folder is
 // renamed and temporarily replaced at its previous spelling.
 await fs.rename(project,newProject);await fs.mkdir(project);await fs.writeFile(path.join(project,'DECOY.md'),'# unrelated replacement\n')
 await folderHead('Renamed 项目').waitFor();assert.equal(await row('DECOY.md').count(),0)
 const newIndex=path.join(newProject,'Renamed 项目.md')
 await wait(async()=>(await fs.readFile(newIndex,'utf8')).includes('WYS.md'),'physical generated index renamed')
 const fresh=(await cat()).docs
 assert.equal(fresh.find(d=>d.path==='Renamed 项目/Renamed 项目.md')?.docId,indexId)
 for(const name of fileNames)assert.equal(fresh.find(d=>d.path==='Renamed 项目/'+name)?.docId,ids[name])
 assert.equal(new URL(p.url()).searchParams.get('doc'),indexId)
 await p.reload();await folderHead('Renamed 项目').waitFor();assert.equal(await row('DECOY.md').count(),0)
 // Reopen via generated-index link; each draft is server-persisted, not
 // merely the in-memory buffer or contents of a same-name substitute.
 for(const t of tag){
  await row(t+'.md').click();await docReady(t);await setMode(t,'sv')
  await wait(()=>sourceField.isEditable(),t+' lease reacquired',25000)
  await btn('查看草稿').click()
  const recover=p.getByRole('dialog',{name:'恢复草稿'});await recover.waitFor()
  await recover.getByRole('group',{name:'草稿列表'}).getByRole('button').first().click()
  await recover.getByRole('button',{name:'恢复到编辑区',exact:true}).click();await recover.waitFor({state:'hidden'})
  await wait(async()=>(await sourceField.inputValue()).trim()===distinctDrafts.get(t).trim(),'exact recovered persisted draft '+t)
  await showFolder('Renamed 项目')
 }
 pass('folder identity + generated index direct/reload across native rename and same-name substitute; all 3 persisted drafts restored by UI',{id:indexId})
 // Compare physical visible paragraph left with directory title/icons after
 // changing real heading and width controls, in a different viewport/theme.
 await openSettings('文档目录')
 const target=viewport.width===1024?6:2
 await settings.getByRole('radiogroup',{name:'目录页标题大小'}).getByRole('radio',{name:'H'+target,exact:true}).check()
 await closeSettings();await region.getByRole('heading',{name:'Renamed 项目',level:target,exact:true}).waitFor()
 await openSettings('编辑区宽度');await settings.getByRole('slider',{name:'正文宽度',exact:true}).press('End');await closeSettings()
 const g=await layout();for(const [icon,text,right] of g.rows){assert.ok(Math.abs(icon-g.title)<2&&Math.abs(text-g.title-28)<2&&right<=g.title+g.width+2)}
 await row('Anchor.md').click();await docReady('Anchor');await setMode('Anchor','wysiwyg')
 const paragraph=await activeBody('wysiwyg').getByText('BASE Anchor',{exact:true}).boundingBox()
 assert.ok(Math.abs(paragraph.x-g.title)<2,'ordinary paragraph x='+paragraph.x+' vs folder='+g.title)
 await showFolder('Renamed 项目');await row('层级 Deep').click();await folderHead('层级 Deep').waitFor();await row(longName).waitFor()
 await row('Empty').click();await folderHead('Empty').waitFor();assert.equal(await region.locator('.folder-entry').count(),0)
 await p.goBack();await folderHead('层级 Deep').waitFor();assert.ok(await row(longName).isVisible())
 if(evidence)await p.screenshot({path:path.join(evidence,'cross-'+viewport.width+'-long-nested.png'),animations:'disabled'})
 const rootRead=tree.locator('[data-menu-folder="READ"]');await rootRead.click({button:'right'})
 assert.equal(await menu.getByRole('menuitem',{name:'生成目录索引',exact:true}).isDisabled(),true)
 await menu.getByRole('menuitem',{name:'打开目录页',exact:true}).click();await folderHead('read-only').waitFor();await row('只读文档.md').click();await docReady('只读文档')
 assert.equal(await activeBody('wysiwyg').evaluate(el=>el.isContentEditable||!!el.querySelector('[contenteditable=true]')),false)
 pass('H'+target+', wide layout actual folder/document alignment, unicode nested and empty history, read-only root',{folder:g.title,paragraph:paragraph.x,viewport})
 for(const f of originals){const disk=path.join(newProject,f.name);assert.deepEqual(await fs.readFile(disk),f.bytes);assert.equal((await fs.stat(disk,{bigint:true})).mtimeNs,f.mtime)}
 assert.deepEqual(await fs.readFile(path.join(newProject,'层级 Deep',longName)),longData);assert.deepEqual(await fs.readFile(readFile),readData);assert.equal((await fs.stat(path.join(newProject,'层级 Deep',longName),{bigint:true})).mtimeNs,longMtime);assert.equal((await fs.stat(readFile,{bigint:true})).mtimeNs,readMtime)
 assert.equal(generation().length,1);assert.equal(ordinaryWrites().length,0)
 assert.equal(events.filter(e=>e.method==='PUT'&&e.path.startsWith('/api/docs/'+indexId+'/drafts/')).length,0);assert.deepEqual(errors,[])
 pass('all ordinary original bytes+mtime unchanged; exactly one generation POST and no index drafts/original writes',{api:events.length,ordinaryOriginals:originals.length+2})
 console.log(JSON.stringify({browser:browser.version(),platform:process.platform,viewport,passed:report.length,report,errors},null,2))
}finally{await ctx?.close();await browser?.close();await service?.close();await fs.rm(tmp,{recursive:true,force:true,maxRetries:3})}
