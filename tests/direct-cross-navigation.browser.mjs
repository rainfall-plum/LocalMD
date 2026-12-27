// Real direct-mode structure edits followed by favorites, recent, search, folder and history navigation.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const root=await realpath(os.tmpdir()),tmp=await mkdtemp(path.join(root,'lmd-direct-cross-nav-')),notes=path.join(tmp,'notes'),project=path.join(notes,'Project')
const original={A:'# Alpha\n\n- Parent\n- Target\n- Tail\n\nAFTER\n',B:'# Beta\n\nALPHABRAVO\n\nKEEP\n',C:'# Gamma\n\nUNIQUE_SEARCH\n\n- P\n- TargetC\n- Tail\n'}
const expected={A:original.A.replace('- Target','  - Target'),B:original.B.replace('ALPHABRAVO','ALPHA\n\nBRAVO'),C:original.C.replace('- TargetC','  - TargetC')}
const bytes=text=>Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const until=async(fn,label,ms=10000)=>{let end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await sleep(40)}throw Error(label)}
const reserve=async(port=0)=>{const s=net.createServer();await new Promise((res,rej)=>s.once('error',rej).listen(port,'127.0.0.1',res));const n=s.address().port;await new Promise(r=>s.close(r));return n}
const report={cases:[],errors:[],outside:[],requests:[],cleanup:{}}
let svc,browser,context,port
try{
 await mkdir(project,{recursive:true})
 for(const[name,source]of Object.entries(original))await writeFile(path.join(project,name+'.md'),bytes(source))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lan.enabled=cfg.logging.enabled=cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 port=await reserve();assert.notEqual(port,17680);cfg.server.port=port
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({headless:true,channel:'chrome'});report.chrome=browser.version()
 context=await browser.newContext({viewport:{width:1440,height:900}})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.outside.push(r.request().url());return r.abort()})
 await context.addInitScript(()=>{if(window===top){localStorage.setItem('localmd.ui.persistenceMode','"direct"');localStorage.setItem('localmd.ui.startup','"blank"')}})
 const p=await context.newPage();p.setDefaultTimeout(10000);p.on('pageerror',e=>report.errors.push(e.message))
 const tracked=new Map()
 p.on('request',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/')){let body;try{body=r.postDataJSON()}catch{};const rec={path:u.pathname,method:r.method(),body,time:Date.now()};tracked.set(r,rec);report.requests.push(rec)}})
 p.on('response',r=>{const rec=tracked.get(r.request());if(rec){rec.status=r.status();rec.ack=Date.now()}})
 const btn=name=>p.getByRole('button',{name,exact:true}),f=p.frameLocator('iframe.lmd-editor'),tree=p.locator('aside.sidebar>.tree-body')
 const region=p.getByRole('region',{name:'目录页'}),menu=p.getByRole('menu'),folderHead=()=>region.getByRole('heading',{name:'Project',exact:true})
 const cat=async()=>{const r=await p.request.get(svc.origin+'/api/catalog');assert.equal(r.status(),200);return(await r.json()).docs}
 const label=()=>p.locator('.breadcrumb').getAttribute('title'),disk=name=>readFile(path.join(project,name+'.md'))
 const modes={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
 const pane=mode=>mode==='sv'?f.locator('textarea.vditor-sv:visible'):f.locator('.vditor-'+mode+' > .vditor-reset:visible')
 const ready=async(name,mode)=>{
   await until(async()=>await label()==='qa/Project/'+name+'.md','active breadcrumb '+name)
   if(await f.locator('html').getAttribute('data-mode')!==mode)await btn(modes[mode]).click()
   await f.locator('html[data-mode='+mode+']').waitFor({state:'attached'})
   await until(()=>pane(mode).isEditable(),name+' editable');assert.equal(await p.locator('iframe.lmd-editor').count(),1);assert.equal(await p.locator('#localmd-open-tabs').count(),0)
 }
 const done=(name,evidence={})=>{report.cases.push({name,...evidence});console.log('PASS',name)}
 await p.goto(svc.ticket());await btn('设置').waitFor()
 const docs=await cat(),id=name=>docs.find(x=>x.path==='Project/'+name+'.md').docId,docPath=name=>'/api/docs/'+id(name)
 const file=(name,within=tree)=>within.locator('button[data-menu-doc='+JSON.stringify(id(name))+']').first()
 const puts=(name,mark=0)=>report.requests.slice(mark).filter(r=>r.path===docPath(name)+'/content'&&r.method==='PUT')
 const verify=async(name,text,mark)=>{
    await until(()=>puts(name,mark).some(r=>r.status===200),'original write confirmed')
    const rows=puts(name,mark);assert.equal(rows.length,1);assert.equal(rows[0].body.text,text);assert.deepEqual(await disk(name),bytes(text))
    assert.equal(report.requests.slice(mark).filter(r=>r.path.startsWith(docPath(name)+'/drafts/')&&r.method==='PUT'&&r.body?.kind!=='recovery').length,0)
    return rows[0]
 }
 const folder=tree.locator('[data-menu-folder="qa/Project"]')
 const rootRow=tree.locator('[data-menu-folder="qa"]')
 if(await rootRow.getAttribute('aria-expanded')==='false')await rootRow.click()
 await folder.waitFor();if(await folder.getAttribute('aria-expanded')==='false')await folder.click()
 await file('B').click({button:'right'});await menu.getByRole('menuitem',{name:'添加收藏',exact:true}).click()
 const fav=file('B',p.locator('.sidebar-favorites'));await fav.waitFor()
 await folder.click({button:'right'});await menu.getByRole('menuitem',{name:'生成目录索引',exact:true}).click()
 let index;await until(async()=>{index=(await cat()).find(x=>x.path==='Project/Project.md'&&x.generatedIndex);return index},'generated index')
 const indexBytes=await disk('Project')
 await p.keyboard.press('Control+k');await p.getByRole('combobox',{name:'搜索文件'}).fill('Project.md');await p.getByRole('option').filter({hasText:'Project.md'}).click()
 await folderHead().waitFor();assert.equal(await p.locator('iframe.lmd-editor').count(),0);assert.equal(new URL(p.url()).searchParams.get('doc'),index.docId)
 done('generated recursive index opens read-only directory without editor')
 await region.getByRole('button',{name:'A.md',exact:true}).click();await ready('A','wysiwyg')
 let mark=report.requests.length
 await pane('wysiwyg').getByText('Target',{exact:true}).click();await p.keyboard.press('End');await p.keyboard.press('ArrowLeft');await p.keyboard.press('Tab')
 await until(()=>pane('wysiwyg').locator('li li').filter({hasText:'Target'}).count().then(n=>n===1),'native WYS nested list')
 assert.deepEqual(await disk('A'),bytes(original.A));assert.equal(puts('A',mark).length,0)
 await fav.click();await ready('B','ir');const ackA=await verify('A',expected.A,mark)
 const acquireB=report.requests.slice(mark).find(r=>r.path===docPath('B')+'/lease'&&r.body?.action==='acquire')
 assert.ok(acquireB&&acquireB.time>=ackA.ack)
 done('WYS list indentation at middle caret, favorite navigation saves exact original before B lease')
 mark=report.requests.length
 await pane('ir').getByText('ALPHABRAVO',{exact:true}).click();await p.keyboard.press('End');for(let i=0;i<5;i++)await p.keyboard.press('ArrowLeft');await p.keyboard.press('Enter')
 await until(async()=>await pane('ir').locator('p').allTextContents().then(t=>t.includes('ALPHA')&&t.includes('BRAVO')),'native IR paragraph split')
 assert.deepEqual(await disk('B'),bytes(original.B));assert.equal(puts('B',mark).length,0)
 await file('A',p.locator('.recent-items')).click();await ready('A','wysiwyg');await verify('B',expected.B,mark)
 done('IR Enter split, recent-document navigation saves exact text')
 mark=report.requests.length
 await p.keyboard.press('Control+Shift+F');const search=p.getByRole('dialog',{name:'全文搜索',exact:true});await search.waitFor()
 await search.getByRole('group',{name:'打开方式'}).getByRole('button',{name:'分屏预览',exact:true}).click()
 await search.getByRole('textbox',{name:'搜索正文'}).fill('UNIQUE_SEARCH')
 if(await search.getByRole('button',{name:'输入即搜'}).getAttribute('aria-pressed')==='false')await search.getByRole('button',{name:'搜索',exact:true}).click()
 await search.getByRole('button',{name:/C\.md，/}).click();await search.waitFor({state:'hidden'});await ready('C','sv')
 assert.equal(puts('A',mark).length,0);assert.equal(await pane('sv').inputValue(),original.C)
 mark=report.requests.length
 const sv=pane('sv');await sv.click();await p.keyboard.press('Control+Home');for(let i=0;i<5;i++)await p.keyboard.press('ArrowDown');await p.keyboard.press('End');await p.keyboard.press('ArrowLeft');await p.keyboard.press('Tab')
 assert.equal(await sv.inputValue(),expected.C)
 await p.keyboard.press('Control+s');await verify('C',expected.C,mark)
 done('full search chooses source mode and exact source list Tab is saved by Ctrl+S')
 mark=report.requests.length
 await sv.press('Control+End');await p.keyboard.insertText('LAST_EDIT')
 const C2=expected.C+'LAST_EDIT';assert.equal(await sv.inputValue(),C2)
 await p.locator('.breadcrumb').getByRole('button',{name:'Project',exact:true}).click();await folderHead().waitFor()
 assert.equal(await p.locator('iframe.lmd-editor').count(),0);await verify('C',C2,mark)
 await p.goBack();await ready('C','sv');assert.equal(await pane('sv').inputValue(),C2)
 await btn('版本历史').click();const history=p.getByRole('dialog',{name:'版本历史',exact:true});await history.waitFor();await history.getByRole('button',{name:'恢复此版本',exact:true}).waitFor()
 assert.ok(await history.locator('.diff').isVisible())
 await p.keyboard.press('Escape');await history.waitFor({state:'hidden'})
 assert.equal(puts('C',mark).length,1);assert.deepEqual(await disk('C'),bytes(C2));assert.deepEqual(await disk('Project'),indexBytes)
 done('dirty breadcrumb directory save, browser Back exact source, history inspection no extra write')
 assert.equal(report.requests.filter(r=>r.path.startsWith('/api/docs/')&&r.method==='PUT'&&r.path.includes('/drafts/')&&r.body?.kind!=='recovery').length,0)
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.outside,[])
}finally{
 report.cleanup.pagesBefore=context?.pages().length??0
 await context?.close();report.cleanup.pages=context?.pages().length??0
 await browser?.close();await svc?.close()
 assert.equal(report.cleanup.pages,0)
 if(port){assert.equal(await reserve(port),port);report.cleanup.portReleased=true}
 const target=await realpath(tmp);assert.equal(path.dirname(target),root);assert.ok(path.basename(target).startsWith('lmd-direct-cross-nav-'));await rm(target,{recursive:true,force:true,maxRetries:4})
 report.cleanup.fixtureRemoved=true;if(process.env.QA_EVIDENCE)await writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2))
}
