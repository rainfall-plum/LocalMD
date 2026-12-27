// Windows/Chromium rich Tab owner contract: isolated fixtures and actual keypresses.
// DOM ranges are set deliberately for precise cross/backward selection endpoints.
// IME uses CDP composition and an explicitly synthetic composing Tab; not a workstation IME.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-rich-tab-owner-')),notes=path.join(tmp,'notes')
const F=String.fromCharCode(96).repeat(3),q=String.fromCharCode(96), marker=q+'lmd:toggle'+q
const table=['| HEAD_A | HEAD_B |','| :--- | ---: |','| '+q+'INLINE_A'+q+' | LAST_CELL |'].join('\n')
const fence=F+'text\nFIRST_CODE\nSECOND_CODE\n'+F
const wrap=x=>'# Guard\n\nBEFORE_GUARD\n\n'+x+'\n\nAFTER_GUARD\n'
const nested=(block,fold)=>'- '+(fold?marker+' ':'')+'PARENT_OWNER\n\n'+block.split('\n').map(s=>'  '+s).join('\n')+'\n\n  - CHILD_KEEP\n- PEER_KEEP'
const encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const hash=b=>createHash('sha256').update(b).digest('hex')
const modes=['wysiwyg','ir'],names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const cases=modes.flatMap(mode=>[
 ['list-fence',nested(fence,false)],['fold-fence',nested(fence,true)],
 ['list-table',nested(table,false)],['fold-table',nested(table,true)],
 ['cross-fence',fence],['cross-table',table],['ime-table',table]
].map(([kind,body])=>({mode,kind,body,id:mode+'-'+kind})))
cases.push({mode:'wysiwyg',kind:'field',body:'[FIELD_LINK](#target "Field title")\n\n## target',id:'wysiwyg-field'})
const filters=process.argv.slice(2),selected=cases.filter(c=>!filters.length||filters.includes(c.id))
assert(selected.length)
let service,browser,context
const report={editor:hash(await fs.readFile('dist/web/editor.html')),started:new Date().toISOString(),cases:[],errors:[],external:[],cleanup:{}}
const saveReport=()=>process.env.QA_EVIDENCE?fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2)):Promise.resolve()
try{
 await fs.mkdir(notes)
 for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),encode(wrap(c.body)))
 await fs.writeFile(path.join(notes,'Startup.md'),'# Startup\n')
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual'
 const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=s.address().port;await new Promise(r=>s.close(r))
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 context=await browser.newContext({viewport:{width:1440,height:900}})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await context.addInitScript(()=>{
   if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
   window.tabQA={keys:[],composition:[]}
   addEventListener('keydown',e=>window.tabQA.keys.push({key:e.key,shift:e.shiftKey,composing:e.isComposing,trusted:e.isTrusted,tag:e.target?.nodeName}),true)
   for(const type of ['compositionstart','compositionupdate','compositionend'])addEventListener(type,e=>window.tabQA.composition.push({type,trusted:e.isTrusted,data:e.data}),true)
 })
 const bootstrap=await context.newPage();await bootstrap.goto(service.ticket())
 await bootstrap.getByRole('button',{name:/搜索/}).first().waitFor()
 const docs=await bootstrap.evaluate(async()=>{const r=await fetch('/api/catalog');assertStatus(r);return (await r.json()).docs;function assertStatus(r){if(!r.ok)throw Error('Catalog '+r.status)}});await bootstrap.close()
 for(const c of selected){
   const p=await context.newPage(),file=path.join(notes,c.id+'.md'),original=encode(wrap(c.body)),id=docs.find(d=>d.path===c.id+'.md')?.docId
   assert(id)
   const record={id:c.id,mode:c.mode,kind:c.kind,puts:[],steps:[]};report.cases.push(record);p.setDefaultTimeout(12000)
   p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
   p.on('request',r=>{const url=new URL(r.url());if(r.method()==='PUT'&&/\/(content$|drafts\/)/.test(url.pathname))record.puts.push(url.pathname)})
   const f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),frame=()=>p.frames().find(e=>e.url().includes('/editor.html'))
   const pane=()=>f.locator('.vditor-'+c.mode+' > .vditor-reset:visible')
   const key=k=>p.keyboard.press(k),settle=()=>p.waitForTimeout(300)
   const change=async m=>{await p.getByRole('button',{name:names[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
   const current=()=>pane().evaluate(e=>{const s=getSelection();return {focusInside:e===document.activeElement&&e.contains(s.focusNode),selected:s.toString().replace(/\u200b/g,''),back:!s.isCollapsed&&!(s.anchorNode===s.getRangeAt(0).startContainer&&s.anchorOffset===s.getRangeAt(0).startOffset)}})
   const locateText=async(a,i,b=a,j=i,reverse=false)=>pane().evaluate((p,[a,i,b,j,reverse])=>{
     const point=(needle,off)=>{const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){
       const at=n.data.indexOf(needle);if(at>=0&&n.parentElement.getClientRects().length)return [n,at+off]
     }throw Error('No visible text '+needle)}
     const x=point(a,i),y=point(b,j);getSelection().setBaseAndExtent(...(reverse?y:x),...(reverse?x:y))
   },[a,i,b,j,reverse])
   const tableLoc=()=>pane().locator('table').first()
   const cell=(r,k)=>tableLoc().locator('tr').nth(r).locator('td,th').nth(k)
   const shape=()=>tableLoc().evaluate(t=>Array.from(t.rows,r=>Array.from(r.cells,c=>({text:c.textContent.replace(/\u200b/g,'').trim(),align:c.getAttribute('align')}))))
   const where=()=>tableLoc().evaluate(t=>{const n=getSelection().focusNode,c=(n instanceof Element?n:n?.parentElement)?.closest('td,th');return c?.closest('table')===t?[c.parentElement.rowIndex,c.cellIndex]:null})
   const code=()=>pane().locator(c.mode==='ir'?'pre.vditor-ir__marker--pre:visible > code':'pre.vditor-wysiwyg__pre:visible > code').first()
   // Undo legitimately switches the fence back to its painted preview.
   // Read the same real source CODE even while hidden, not the presentation.
   const sourceCode=()=>pane().locator(c.mode==='ir'?'pre.vditor-ir__marker--pre > code':'pre.vditor-wysiwyg__pre > code').first()
   const codeText=async()=> (await sourceCode().textContent()).replace(/\n$/,'')
   const openCode=async()=>{const pv=pane().locator('pre.vditor-wysiwyg__preview:visible,pre.vditor-ir__preview:visible').first();if(await pv.count())await pv.click();else await code().click();await code().waitFor()}
   const noWrite=async(before=0)=>{await p.waitForTimeout(cfg.save.draftDelayMs+200);assert.equal(record.puts.length,before,'unexpected original/draft PUT');assert.deepEqual(await fs.readFile(file),original)}
   let mutation=false
   try{
     record.stage='open';const url=new URL(service.origin);url.searchParams.set('doc',id);await p.goto(url.href);await p.waitForFunction(t=>document.title===t,c.id);await ready();await change(c.mode)
     if(await f.locator('#guard').isVisible())await p.getByRole('button',{name:'允许转换',exact:true}).click()
     record.stage='exercise'
     if(c.kind.endsWith('-fence')){
       await openCode()
       const initial=await codeText();assert.equal(initial,'FIRST_CODE\nSECOND_CODE')
       if(c.kind==='cross-fence'){
         await locateText('FIRST_CODE',3,'AFTER_GUARD',4,true);const prior=await current();assert.ok(prior.back&&prior.selected.includes('FIRST_CODE'.slice(3)))
         await key('Tab');await settle();assert.deepEqual(await current(),prior,'mixed fence protection');assert.equal(await codeText(),initial);await noWrite()
       }else{
         assert.equal(await code().evaluate(e=>!!e.closest('li')),true)
         if(c.kind==='fold-fence')assert.equal(await code().evaluate(e=>!!e.closest('li[data-lmd-fold]')),true)
         await locateText('FIRST_CODE',0);const prior=await current();assert.ok(prior.focusInside)
         await key('Shift+Tab');await settle();assert.equal(await codeText(),initial);assert.deepEqual(await current(),prior);await noWrite()
         await locateText('FIRST_CODE',0,'SECOND_CODE','SECOND_CODE'.length,true);assert.ok((await current()).back)
         await key('Tab');await settle();const changed='\tFIRST_CODE\n\tSECOND_CODE';assert.equal(await codeText(),changed)
         const selection=await current();assert.ok(selection.focusInside&&selection.back&&selection.selected.includes('FIRST_CODE')&&selection.selected.includes('SECOND_CODE'))
         await key('Control+z');await settle();assert.equal(await codeText(),initial);await key('Control+y');await settle();assert.equal(await codeText(),changed)
         assert.ok(await sourceCode().evaluate(e=>!!e.closest('li')))
         record.steps.push({kind:'code-indent',original:initial,changed,selection})
         mutation=true
       }
     }else if(c.kind.endsWith('-table')&&c.kind!=='ime-table'){
       await tableLoc().waitFor();const originalRows=await shape();assert.equal(originalRows.length,2)
       if(c.kind==='cross-table'){
         await cell(1,1).click();await locateText('LAST_CELL',2,'AFTER_GUARD',4);const prior=await current();assert.ok(prior.selected.includes('LAST_CELL'.slice(2)))
         await key('Tab');await settle();assert.deepEqual(await shape(),originalRows);assert.deepEqual(await current(),prior);await noWrite()
       }else{
         assert.ok(await tableLoc().evaluate(e=>!!e.closest('li')))
         if(c.kind==='fold-table')assert.ok(await tableLoc().evaluate(e=>!!e.closest('li[data-lmd-fold]')))
         await cell(0,0).click();const first=await current();assert.ok(first.focusInside);await key('Shift+Tab');await settle();assert.deepEqual(await where(),[0,0]);assert.deepEqual(await current(),first)
         await key('Tab');assert.deepEqual(await where(),[0,1]);await key('Tab');assert.deepEqual(await where(),[1,0]);await key('Shift+Tab');assert.deepEqual(await where(),[0,1])
         await cell(1,0).locator('code').first().click();assert.deepEqual(await where(),[1,0]);await key('Tab');assert.deepEqual(await where(),[1,1]);await settle();assert.deepEqual(await shape(),originalRows);await noWrite()
         await key('Tab');await settle();assert.deepEqual(await where(),[2,0]);const appended=await shape()
         assert.deepEqual(appended.slice(0,2),originalRows);assert.deepEqual(appended[2].map(c=>c.align),originalRows[0].map(c=>c.align));assert.deepEqual(appended[2].map(c=>c.text),['',''])
         await key('Control+z');await settle();assert.deepEqual(await shape(),originalRows);await key('Control+y');await settle();assert.deepEqual(await shape(),appended)
         await cell(2,0).click();await p.keyboard.insertText('NEW_CELL');await settle();assert.equal((await shape())[2][0].text,'NEW_CELL')
         assert.ok(await tableLoc().evaluate(e=>!!e.closest('li')))
         record.steps.push({kind:'table-append',before:originalRows,after:await shape()});mutation=true
       }
     }else if(c.kind==='field'){
       await pane().getByText('FIELD_LINK',{exact:true}).click();const group=f.getByRole('group',{name:'链接属性',exact:true});if(!await group.isVisible()){await settle();if(!await group.isVisible())await key('ArrowRight')}
       await group.waitFor();const input=group.locator('input').first();await input.click();assert.ok(await input.evaluate(e=>document.activeElement===e))
       const before=await input.inputValue();await key('Tab');await settle();record.steps.push({kind:'native-field',before,focus:await frame().evaluate(()=>document.activeElement?.nodeName)})
       await noWrite()
     }else if(c.kind==='ime-table'){
       await cell(1,1).click();await key('End');const before=await shape(),cdp=await context.newCDPSession(p)
       try{
         await cdp.send('Input.imeSetComposition',{text:'拼',selectionStart:1,selectionEnd:1})
         await pane().evaluate(e=>e.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',code:'Tab',isComposing:true,bubbles:true,cancelable:true})))
         await p.waitForTimeout(100);assert.equal((await shape()).length,before.length);assert.deepEqual(await where(),[1,1])
         assert.deepEqual(await fs.readFile(file),original);assert.deepEqual(record.puts,[])
         await cdp.send('Input.insertText',{text:'拼音'})
       }finally{await cdp.detach()}
       await settle();assert.equal((await shape()).length,before.length);assert.match((await shape())[1][1].text,/拼音/);mutation=true
     }
     record.stage='save';record.stats=await frame().evaluate(()=>window.tabQA)
     if(c.kind==='ime-table'){
       assert.ok(record.stats.composition.some(e=>e.type==='compositionstart'&&e.trusted))
       assert.ok(record.stats.keys.some(e=>e.key==='Tab'&&e.composing&&!e.trusted))
     }else assert.ok(record.stats.keys.some(e=>e.key==='Tab'&&e.trusted))
     if(mutation){
       const [rsp]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/api/docs/'+encodeURIComponent(id)+'/content'),{timeout:15000}),key('Control+s')])
       assert.ok(rsp.ok());assert.equal(await rsp.finished(),null);const text=rsp.request().postDataJSON().text
       assert.deepEqual(await fs.readFile(file),encode(text));assert.ok(text.includes('BEFORE_GUARD')&&text.includes('AFTER_GUARD'))
       if(c.kind.startsWith('fold-'))assert.ok(text.includes(marker))
       if(c.kind.startsWith('fold-')||c.kind.startsWith('list-'))for(const token of ['PARENT_OWNER','CHILD_KEEP','PEER_KEEP'])assert.equal(text.split(token).length,2)
       if(c.kind.endsWith('-table')&&c.kind!=='ime-table')assert.ok(text.includes('NEW_CELL'))
       if(c.kind==='list-fence'||c.kind==='fold-fence')assert.ok(text.includes('\tFIRST_CODE')&&text.includes('\tSECOND_CODE'),'saved literal indentation')
       assert.equal(record.puts.filter(s=>s.endsWith('/content')).length,1)
       await p.reload();await ready();await change('sv');assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),text)
       record.savedHash=hash(encode(text))
     }else{
       await key('Control+s');await noWrite();record.savedHash=hash(original)
     }
     record.pass=true
   }catch(e){record.error=e.message.slice(0,700);try{if(c.kind.endsWith('-table'))record.table=await shape();record.selection=await current();record.stats=await frame().evaluate(()=>window.tabQA)}catch{}}
   finally{await p.close();await saveReport();console.log(JSON.stringify({id:record.id,stage:record.stage,pass:record.pass,error:record.error}))}
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}finally{
 report.cleanup.pages=context?.pages().length??null
 await context?.close().catch(()=>{});await browser?.close().catch(()=>{});await service?.close().catch(()=>{})
 if(path.dirname(path.resolve(tmp))===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('localmd-rich-tab-owner-'))await fs.rm(tmp,{recursive:true,force:true,maxRetries:3})
 report.finished=new Date().toISOString();report.cleanup.fixtureRemoved=!(await fs.stat(tmp).catch(()=>null));await saveReport()
}
assert.equal(report.cases.length,selected.length);assert.ok(report.cases.every(c=>c.pass),JSON.stringify(report.cases.filter(c=>!c.pass).map(c=>[c.id,c.stage,c.error])))
