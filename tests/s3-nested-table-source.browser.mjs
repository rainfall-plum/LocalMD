// Deep-list table format and exact Undo/Redo provenance. Real isolated Chrome.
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
const F=String.fromCharCode(96).repeat(3),I=String.fromCharCode(96)
const indent=x=>x.split('\n').map(s=>s?'  '+s:'').join('\n')
const fancy='|H|V|\n|:---|---:|\n| escaped \\| pipe | '+I+'a\\|b'+I+' |'
const literal=F+'text\n'+fancy+'\n'+F
const compound='- LEAD_OWNER\n- MOVE_OWNER\n\n'+indent(literal)+'\n\n'+indent(fancy)+'\n\n  - CHILD_KEEP\n- PEER_KEEP'
const dupA='|X|Y|\n|:---|---:|\n|1|2|',dupB='| X | Y |\n| :------ | ------: |\n| 1 | 2 |'
const duplicate='- LEAD_OWNER\n- MOVE_OWNER\n\n'+indent(dupA)+'\n- PEER_KEEP\n\nIndependent block.\n\n- OTHER_ROOT\n\n'+indent(dupB)
const authored='- LEAD_OWNER\n  - MOVE_OWNER\n\n'+indent(indent(literal))+'\n\n'+indent(indent(fancy))+'\n\n    - CHILD_KEEP\n- PEER_KEEP\n\nIndented literal:\n\n'+fancy.split('\n').map(line=>'    '+line).join('\n')
const wrap=s=>'# QA\n\nBEFORE_GUARD\n\n'+s+'\n\nAFTER_GUARD\n'
const cases=['wysiwyg','ir'].flatMap(mode=>[['moved-format',compound],['authored-deep',authored],['duplicate',duplicate]].map(([kind,body])=>({id:mode+'-'+kind,mode,kind,body})))
const selected=cases.filter(c=>!process.argv.slice(2).length||process.argv.slice(2).includes(c.id));assert(selected.length)
const names={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const byte=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const hash=b=>createHash('sha256').update(b).digest('hex')
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-cross-owners-')),notes=path.join(tmp,'notes')
let svc,browser,context
const report={hash:hash(await fs.readFile('dist/web/editor.html')),cases:[],errors:[],external:[],cleanup:{}}
const evidence=()=>process.env.QA_EVIDENCE?fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2)):Promise.resolve()
try{
 await fs.mkdir(notes)
 for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),byte(wrap(c.body)))
 await fs.writeFile(path.join(notes,'Start.md'),'# Start\n')
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
 Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.logging.enabled=false;cfg.plantuml.enabled=false
 const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=s.address().port;await new Promise(r=>s.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 context=await browser.newContext({viewport:{width:1440,height:1000}})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await context.addInitScript(()=>{
   if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
   window.qa={keys:[],pointer:[]}
   addEventListener('keydown',e=>window.qa.keys.push({key:e.key,shift:e.shiftKey,trusted:e.isTrusted,composing:e.isComposing}),true)
   for(const type of ['pointerdown','pointerup','click'])addEventListener(type,e=>window.qa.pointer.push({type,trusted:e.isTrusted,button:e.button,target:e.target?.nodeName,zone:e.target?.closest?.('pre')?.className||'',detail:e.detail}),true)
 })
 const boot=await context.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return (await r.json()).docs});await boot.close()
 for(const c of selected){
   const p=await context.newPage(),file=path.join(notes,c.id+'.md'),original=byte(wrap(c.body)),mtime=(await fs.stat(file,{bigint:true})).mtimeNs,doc=docs.find(d=>d.path===c.id+'.md')
   assert(doc)
   const row={id:c.id,stage:'open',steps:[],puts:[]};report.cases.push(row);p.setDefaultTimeout(16000)
   p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
   p.on('request',q=>{const u=new URL(q.url());if(q.method()==='PUT'&&/\/(content$|drafts\/)/.test(u.pathname))row.puts.push(u.pathname.endsWith('/content')?'content':'draft')})
   const f=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(fr=>fr.url().includes('/editor.html'))
   const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const change=async mode=>{await p.getByRole('button',{name:names[mode],exact:true}).click();await f.locator('html[data-mode='+mode+']').waitFor({state:'attached'});await ready()}
   const pane=()=>f.locator('.vditor-'+c.mode+' > .vditor-reset:visible'),key=k=>p.keyboard.press(k),settle=()=>p.waitForTimeout(320)
   const tableNode=()=>pane().locator('table').first(),cell=(r,col)=>tableNode().locator('tr').nth(r).locator('td,th').nth(col)
   const sourceCode=()=>pane().locator(c.mode==='ir'?'pre.vditor-ir__marker--pre > code':'pre.vditor-wysiwyg__pre > code').first()
   const codeText=async()=> (await sourceCode().textContent()).replace(/\n$/,'')
   const shape=()=>tableNode().evaluate(t=>Array.from(t.rows,r=>Array.from(r.cells,c=>({text:c.textContent.replaceAll('\u200b','').trim(),align:c.getAttribute('align')}))))
   const where=()=>tableNode().evaluate(t=>{const n=getSelection().focusNode,c=(n instanceof Element?n:n?.parentElement)?.closest('td,th');return c?.closest('table')===t?[c.parentElement.rowIndex,c.cellIndex]:null})
   const locate=async token=>pane().evaluate((p,token)=>{
     const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT)
     for(let n=w.nextNode();n;n=w.nextNode())if(n.data.includes(token)&&n.parentElement?.getClientRects().length){n.parentElement.scrollIntoView({block:'center'});return}
     throw Error('No visible '+token)
   },token)
   const point=token=>pane().evaluate((p,token)=>{
     const w=document.createTreeWalker(p,NodeFilter.SHOW_TEXT)
     for(let n=w.nextNode();n;n=w.nextNode()){
       const at=n.data.indexOf(token);if(at<0)continue
       const r=document.createRange()
       r.setStart(n,at+Math.min(2,token.length-1));r.setEnd(n,at+Math.min(3,token.length))
       const b=r.getBoundingClientRect(),x=b.x+b.width*.4,y=b.y+b.height/2
       if(b.width&&b.height&&n.parentElement?.contains(document.elementFromPoint(x,y)))return [x,y]
     }throw Error('Unhit glyph '+token)
   },token)
   const click=async token=>{await locate(token);const xy=await point(token),b=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(b.x+xy[0],b.y+xy[1])}
   const snapshot=()=>pane().evaluate(el=>{
     const s=getSelection(),r=s.rangeCount?s.getRangeAt(0):null
     const ep=n=>{const e=n instanceof Element?n:n?.parentElement,li=e?.closest('li');return {tag:e?.tagName||null,li:li?Array.from(li.childNodes).filter(k=>!(k instanceof Element&&k.matches('ul,ol,pre,table,blockquote,[data-type=code-block]'))).map(k=>k.textContent).join('').replaceAll('\u200b','').trim().slice(0,80):null,table:!!e?.closest('td,th'),fence:!!e?.closest('[data-type=code-block]'),quote:!!e?.closest('blockquote')}}
     return {inside:document.activeElement===el,anchor:ep(s.anchorNode),focus:ep(s.focusNode),selected:s.toString().replaceAll('\u200b',''),reverse:!s.isCollapsed&&!(s.anchorNode===r?.startContainer&&s.anchorOffset===r?.startOffset),collapsed:s.isCollapsed}
   })
   const listInfo=token=>pane().evaluate((el,token)=>{
     // A history WBR can split a label into multiple live Text nodes.
     const label=k=>Array.from(k?.childNodes||[]).filter(n=>n instanceof Text||n instanceof Element&&n.matches('p')).map(n=>n.textContent).join('').replaceAll('\u200b','').trim()
     const li=Array.from(el.querySelectorAll('li')).find(li=>label(li).includes(token))
     if(!li)throw Error('No LI '+token)
     let depth=1;for(let p=li.parentElement?.closest('li');p;p=p.parentElement?.closest('li'))depth++
     return {depth,parent:label(li.parentElement?.closest('li')),quote:!!li.closest('blockquote'),code:li.querySelectorAll('[data-type=code-block]').length,table:li.querySelectorAll('table').length,text:label(li)}
   },token)
   const structural=()=>pane().evaluate(el=>[...el.querySelectorAll('li,blockquote,table,[data-type=code-block]')].map(e=>{
     const parent=e.parentElement?.closest('li,blockquote,table,[data-type=code-block]');const tag=e.matches('[data-type=code-block]')?'fence':e.tagName
     return {tag,parent:parent?.matches('[data-type=code-block]')?'fence':parent?.tagName||null,text:e.textContent.replaceAll('\u200b','')}
   }))
   const noPut=async (count,expected)=>{await p.waitForTimeout(550);assert.equal(row.puts.length,count,'non-mutation emitted a write');assert.deepEqual(await fs.readFile(file),expected)}
   try{
     await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(t=>document.title===t,c.id);await ready();await change(c.mode);await pane().waitFor();await settle()
     if(c.kind==='duplicate'){
       row.stage='duplicate content separate list roots'
       const shapes=()=>pane().evaluate(el=>[...el.querySelectorAll('table')].map(t=>[...t.rows].map(r=>[...r.cells].map(c=>({text:c.textContent.replaceAll('\u200b','').trim(),align:c.getAttribute('align')})))))
       const sourceShape=await shapes();assert.equal(sourceShape.length,2);assert.deepEqual(sourceShape[0],sourceShape[1])
       await cell(0,0).click();await key('Tab');assert.deepEqual(await where(),[0,1]);await key('Control+s');await noPut(0,original)
       const saveDuplicate=async(label,depth,changed=false)=>{
         row.stage=label
         const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/api/docs/'+encodeURIComponent(doc.docId)+'/content')),key('Control+s')])
         assert(res.ok());await res.finished();const text=res.request().postDataJSON().text;assert.deepEqual(await fs.readFile(file),byte(text))
         const boundary=text.indexOf('Independent block.');assert(boundary>=0)
         const before=text.slice(0,boundary),after=text.slice(boundary)
         const first=depth===2?indent(indent(dupA)):indent(dupA)
         if(changed){assert(before.includes('1X'));assert(!before.includes(first),'changed row got old spelling/content back')}
         else assert(before.includes(first),'first table original formatting lost')
         assert(after.includes(indent(dupB)),'duplicate in the other root acquired wrong formatting')
         assert(!text.includes('data-lmd-history-table'));assert.equal(await pane().locator('[data-lmd-history-table]').count(),0)
         row.steps.push({label,depth,changed,text,sha:hash(byte(text)),shapes:await shapes()})
         return text
       }
       await click('MOVE_OWNER');await key('End');await key('Tab');await settle();assert.equal((await listInfo('MOVE_OWNER')).depth,2)
       assert(await pane().evaluate(e=>e.isContentEditable));assert.deepEqual(await shapes(),sourceShape)
       await saveDuplicate('duplicate moved',2)
       await key('Control+z');await settle();assert.equal((await listInfo('MOVE_OWNER')).depth,1);assert.deepEqual(await shapes(),sourceShape)
       await saveDuplicate('duplicate undo',1)
       await key('Control+y');await settle();assert.equal((await listInfo('MOVE_OWNER')).depth,2);assert.deepEqual(await shapes(),sourceShape)
       await saveDuplicate('duplicate redo',2)
       await cell(1,0).click();await key('End');await p.keyboard.insertText('X');await settle()
       const edited=await shapes();assert.equal(edited[0][1][0].text,'1X');assert.deepEqual(edited[1],sourceShape[1])
       row.source=await saveDuplicate('duplicate edited',2,true);assert.equal(row.puts.filter(s=>s==='content').length,4)
     }else{
     row.stage='opening deep table and code preserve bytes'
     const originalShape=await shape()
     assert.equal(originalShape.length,2)
     // Vditor's editable projection preserves the escape in plain cells;
     // IR also shows the inline code markers. Actual Markdown below is exact.
     assert.equal(originalShape[1][0].text,'escaped \\| pipe')
     assert.equal(originalShape[1][1].text,c.mode==='ir'?I+'a|b'+I:'a|b')
     assert.deepEqual(originalShape[0].map(c=>c.align),['left','right'])
     assert.equal(await codeText(),fancy)
     assert.equal(await pane().evaluate(e=>e.querySelectorAll('table').length),1,'literal examples must not be real tables')
     await cell(0,0).click();await key('Tab');assert.deepEqual(await where(),[0,1]);await key('Shift+Tab');assert.deepEqual(await where(),[0,0]);await key('Control+s');await noPut(0,original)
     assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime)
     row.steps.push({step:'clean navigation',shape:originalShape})
     if(c.kind==='moved-format'){
       row.stage='move and save original table spelling'
       await click('MOVE_OWNER');await key('End');await key('Tab');await settle()
       assert.equal((await listInfo('MOVE_OWNER')).depth,2)
       assert(await pane().evaluate(e=>e.isContentEditable));assert.deepEqual(await shape(),originalShape);assert.equal(await codeText(),fancy)
       const save=async(label,depth)=>{
         row.stage=label;const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/api/docs/'+encodeURIComponent(doc.docId)+'/content')),key('Control+s')])
         assert(res.ok());await res.finished();const text=res.request().postDataJSON().text;assert.deepEqual(await fs.readFile(file),byte(text))
         // Literal fence followed by the actual table, both with exact source
         // spelling at the changed list content column; no delimiter/pipes lost.
         const raw=depth===2?indent(indent(fancy)):indent(fancy)
         const rawFence=depth===2?indent(indent(literal)):indent(literal)
         assert(text.includes(rawFence),'literal fence spelling lost')
         const afterFence=text.slice(text.indexOf(rawFence)+rawFence.length)
         assert(afterFence.includes('\n'+raw+'\n'),'actual table spelling changed across list move')
         assert.equal(text.split('BEFORE_GUARD').length,2);assert.equal(text.split('AFTER_GUARD').length,2)
         row.steps.push({label,depth,text,sha:hash(byte(text))})
         return text
       }
       row.source=await save('save nested move',2)
       // Undo to original normalized preview, then redo. Preserve same
       // table source on each history step (not just the live moved node).
       await key('Control+z');await settle();assert.equal((await listInfo('MOVE_OWNER')).depth,1);assert.deepEqual(await shape(),originalShape)
       await save('save undo',1)
       await key('Control+y');await settle();assert.equal((await listInfo('MOVE_OWNER')).depth,2);assert.deepEqual(await shape(),originalShape)
       row.source=await save('save redo',2)
       assert.equal(row.puts.filter(s=>s==='content').length,3)
       assert(!row.source.includes('data-lmd-history-table'));assert.equal(await pane().locator('[data-lmd-history-table]').count(),0)
     }else row.source=wrap(c.body)
     }
     row.diskHash=hash(await fs.readFile(file));row.events=await frame().evaluate(()=>window.qa)
     assert(row.events.keys.some(e=>e.key==='Tab'&&e.trusted))
     await p.reload();await ready();await change('sv');assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),row.source)
     assert.deepEqual(await fs.readFile(file),byte(row.source))
     row.pass=true
   }catch(e){row.error=String(e.stack||e.message).slice(0,2800);try{row.snapshot=await snapshot();row.structure=await structural();row.events=await frame().evaluate(()=>window.qa)}catch{}}
   finally{await p.close();await evidence();console.log(JSON.stringify({id:row.id,stage:row.stage,pass:row.pass,error:row.error}))}
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}finally{
 report.cleanup.pages=context?.pages().length??null;await context?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{})
 if(path.dirname(path.resolve(tmp))===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('localmd-cross-owners-'))await fs.rm(tmp,{recursive:true,force:true,maxRetries:3})
 report.cleanup.fixtureRemoved=!(await fs.stat(tmp).catch(()=>null));await evidence()
}
assert.equal(report.cases.length,selected.length);assert.ok(report.cases.every(r=>r.pass),JSON.stringify(report.cases.filter(r=>!r.pass).map(r=>[r.id,r.stage,r.error])))
