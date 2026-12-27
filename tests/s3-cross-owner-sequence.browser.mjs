// S3 cross-owner paths, actual Chrome pointer+trusted keyboard; isolated files.
// The optional baseline receipt compares documented native fall-through
// (quote-only Tab, mixed selection) without asserting a newly invented owner.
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
const table=['| HEAD_A | HEAD_B |','| :--- | ---: |','| CELL_A | LAST_CELL |'].join('\n')
const fence=F+'text\nFIRST_CODE\nSECOND_CODE\n'+F
const indent=x=>x.split('\n').map(s=>s?'  '+s:'').join('\n')
const compound='- LEAD_OWNER\n- MOVE_OWNER\n\n'+indent(fence)+'\n\n'+indent(table)+'\n\n  - CHILD_KEEP\n- PEER_KEEP'
const quote='> - QUOTE_LEAD\n> - QUOTE_MOVE\n>\n> QUOTE_KEEP\n\n- INNER_LEAD\n- INNER_OWNER\n\n  > INNER_QUOTE\n  >\n  > INNER_KEEP\n\n- INNER_TAIL'
const mixed='- MIX_LEAD\n- MIX_TARGET\n\n'+indent(table)+'\n\n- MIX_FENCE\n\n'+indent(fence)+'\n\n- MIX_TAIL'
const wrap=s=>'# QA\n\nBEFORE_GUARD\n\n'+s+'\n\nAFTER_GUARD\n'
const cases=['wysiwyg','ir'].flatMap(mode=>[['sequence',compound],['quote',quote],['reverse',mixed]].map(([kind,body])=>({id:mode+'-'+kind,mode,kind,body})))
const selected=cases.filter(c=>!process.argv.slice(2).length||process.argv.slice(2).includes(c.id));assert(selected.length)
const names={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const byte=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const hash=b=>createHash('sha256').update(b).digest('hex')
const baseline=process.env.QA_BASELINE?JSON.parse(await fs.readFile(process.env.QA_BASELINE,'utf8')):null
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
   // Hit a painted glyph, not PRE's arbitrary blank center. Require the same real source and focus before a structural key.
   const openCode=async()=>{await click('FIRST_CODE');await sourceCode().waitFor();assert(await sourceCode().evaluate(e=>e.isContentEditable&&e.contains(getSelection()?.focusNode)),'click must activate editable fence source')}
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
   const dragReverse=async(from,to)=>{
     await locate(from);await p.waitForTimeout(120)
     const a=await point(from),b=await point(to),box=await p.locator('iframe.lmd-editor').boundingBox()
     await p.mouse.move(box.x+a[0],box.y+a[1]);await p.mouse.down();await p.mouse.move(box.x+b[0],box.y+b[1],{steps:18});await p.mouse.up()
     const snap=await snapshot();assert(snap.reverse&&snap.selected.length>0,'actual reverse drag must select text');return snap
   }
   let mutation=false
   try{
     await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(t=>document.title===t,c.id);await ready();await change(c.mode);await pane().waitFor();await settle()
     if(c.kind==='sequence'){
       row.stage='list move compound'
       const before=await listInfo('MOVE_OWNER');assert.deepEqual([before.depth,before.code,before.table],[1,1,1]);const originalShape=await shape()
       await click('MOVE_OWNER');await key('End');await key('Tab');await settle()
       const nested=await listInfo('MOVE_OWNER');assert.equal(nested.depth,2);assert.equal(nested.parent,'LEAD_OWNER');assert.deepEqual([nested.code,nested.table],[1,1]);assert.equal(await codeText(),'FIRST_CODE\nSECOND_CODE');assert.deepEqual(await shape(),originalShape)
       row.steps.push({action:'indent',before,nested})
       row.stage='fence owner after list move'
       await openCode();await key('Home');assert(await sourceCode().evaluate(e=>e.isContentEditable&&e.contains(getSelection()?.focusNode)),'Home stays inside editable code');await key('Tab');await settle()
       assert.equal(await codeText(),'\tFIRST_CODE\nSECOND_CODE');assert.equal((await listInfo('MOVE_OWNER')).depth,2)
       await key('Control+z');await settle();assert.equal(await codeText(),'FIRST_CODE\nSECOND_CODE');await key('Control+y');await settle();assert.equal(await codeText(),'\tFIRST_CODE\nSECOND_CODE')
       row.steps.push({action:'code',value:await codeText()})
       row.stage='table owner after fence and list move'
       await cell(0,0).click();await key('Tab');assert.deepEqual(await where(),[0,1])
       await cell(1,1).click();await key('Tab');await settle();assert.deepEqual(await where(),[2,0])
       const appended=await shape();assert.deepEqual(appended.slice(0,2),originalShape);assert.deepEqual(appended[2].map(c=>c.align),originalShape[0].map(c=>c.align))
       await key('Control+z');await settle();assert.deepEqual(await shape(),originalShape);await key('Control+y');await settle();assert.deepEqual(await shape(),appended)
       await cell(2,0).click();await p.keyboard.insertText('NEW_CELL');await settle();assert.equal((await shape())[2][0].text,'NEW_CELL')
       row.steps.push({action:'table',shape:await shape()})
       row.stage='list owner after code and table'
       await click('MOVE_OWNER');await key('End');await key('Shift+Tab');await settle()
       const final=await listInfo('MOVE_OWNER');assert.equal(final.depth,1);assert.deepEqual([final.code,final.table],[1,1]);assert.equal(await codeText(),'\tFIRST_CODE\nSECOND_CODE');assert.equal((await shape())[2][0].text,'NEW_CELL')
       await key('Control+z');await settle();assert.equal((await listInfo('MOVE_OWNER')).depth,2);await key('Control+y');await settle();assert.deepEqual(await listInfo('MOVE_OWNER'),final)
       row.steps.push({action:'outdent',final,shape:await shape(),value:await codeText()});mutation=true
     }else if(c.kind==='quote'){
       row.stage='outer quote list'
       const before=await listInfo('QUOTE_MOVE');assert.equal(before.depth,1);assert(before.quote)
       await click('QUOTE_MOVE');await key('End');await key('Tab');await settle()
       const nested=await listInfo('QUOTE_MOVE');assert.equal(nested.depth,2);assert(nested.quote);assert.equal(nested.parent,'QUOTE_LEAD');assert((await snapshot()).inside)
       await p.keyboard.insertText('X');await settle();await key('Shift+Tab');await settle()
       const final=await listInfo('QUOTE_MOVEX');assert.equal(final.depth,1);assert(final.quote);assert((await snapshot()).inside)
       row.steps.push({action:'outer-quote-list',before,nested,final})
       row.stage='save outer list before native quote navigation'
       const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/api/docs/'+encodeURIComponent(doc.docId)+'/content')),key('Control+s')])
       assert(res.ok());await res.finished();const text=res.request().postDataJSON().text;assert.deepEqual(await fs.readFile(file),byte(text));assert(text.includes('> - QUOTE_MOVEX'));row.source=text
       row.stage='inner quote not a list move'
       await p.waitForTimeout(700);const count=row.puts.length,expected=await fs.readFile(file),stable=await structural()
       for(const k of ['Tab','Shift+Tab']){
         await click('INNER_QUOTE');const pre=await snapshot();assert(pre.focus.quote&&pre.focus.li==='INNER_OWNER')
         await key(k);await settle();assert.deepEqual(await structural(),stable,'inner quote moved list or modified subtree')
         row.steps.push({action:'inner-quote-'+k,before:pre,after:await snapshot()});await noPut(count,expected)
       }
       assert.equal(row.puts.filter(s=>s==='content').length,1)
     }else{
       row.stage='reverse real drag list to table'
       const stable=await structural(),beforeShape=await shape()
       for(const k of ['Tab','Shift+Tab']){
         const before=await dragReverse('CELL_A','MIX_TARGET');assert(before.anchor.table&&!before.focus.table)
         await key(k);await settle();assert.deepEqual(await shape(),beforeShape);assert.deepEqual(await structural(),stable)
         row.steps.push({action:'reverse-table-'+k,before,after:await snapshot()});await noPut(0,original)
       }
       row.stage='reverse real drag across fence'
       await openCode();await settle()
       const stableCode=await structural();const before=await dragReverse('FIRST_CODE','MIX_FENCE');assert(before.anchor.fence&&!before.focus.fence)
       await key('Tab');await settle();assert.deepEqual(await structural(),stableCode);assert.equal(await codeText(),'FIRST_CODE\nSECOND_CODE')
       const after=await snapshot();assert(after.reverse,'mixed fence protection must preserve reverse selection')
       row.steps.push({action:'reverse-fence-Tab',before,after});await noPut(0,original)
       assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime)
       await key('Control+s');await noPut(0,original);row.source=wrap(c.body)
     }
     row.stage='save and reopen'
     if(mutation){
       const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/api/docs/'+encodeURIComponent(doc.docId)+'/content')),key('Control+s')])
       assert(res.ok());await res.finished();const text=res.request().postDataJSON().text
       assert.deepEqual(await fs.readFile(file),byte(text));assert(text.includes('\tFIRST_CODE')&&text.includes('NEW_CELL'))
       for(const token of ['LEAD_OWNER','MOVE_OWNER','PEER_KEEP','CHILD_KEEP','FIRST_CODE','SECOND_CODE','HEAD_A','HEAD_B','CELL_A','LAST_CELL','NEW_CELL','BEFORE_GUARD','AFTER_GUARD'])assert.equal(text.split(token).length,2,token+' missing or duplicated')
       assert.equal(row.puts.filter(s=>s==='content').length,1);row.source=text
     }
     assert.ok(row.source.includes('BEFORE_GUARD')&&row.source.includes('AFTER_GUARD'))
     row.diskHash=hash(await fs.readFile(file));row.events=await frame().evaluate(()=>window.qa);assert(row.events.keys.some(e=>e.key==='Tab'&&e.trusted));assert(row.events.pointer.some(e=>e.type==='pointerup'&&e.trusted))
     if(c.kind==='reverse')assert(row.events.pointer.filter(e=>e.type==='pointerdown'&&e.trusted).length>=3)
     await p.reload();await ready();await change('sv');assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),row.source)
     assert.deepEqual(await fs.readFile(file),byte(row.source))
     if(baseline){
       const prior=baseline.cases.find(x=>x.id===row.id);assert(prior?.pass,'missing passing baseline '+row.id)
       assert.equal(row.source,prior.source,'different saved Markdown than baseline');assert.equal(row.diskHash,prior.diskHash)
       assert.deepEqual(row.steps,prior.steps,'owner behavior changed from baseline')
     }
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
