import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {parse} from 'yaml'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-smart-code-')), notes=path.join(dir,'notes')
const fence='`'.repeat(3), prefix='PRE_MARKER\n\n', suffix='\n\nTAIL_MARKER\n\n- Outside list item\n'
const payload='  ONE\n    TWO\nTHREE', table=['| Left | Right |','| :--- | ---: |','| A1 | A2 |','| B1 | B2 |'].join('\n')
const doc=x=>prefix+x+suffix, code=x=>doc(fence+'text\n'+x+'\n'+fence), full=code(payload), tabSource=doc(table)
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')), names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const cases=[]
for(const mode of Object.keys(names))for (const op of ['tab','outdent','selection-tab','selection-outdent','terminal-selection','navigation','enter','softenter','deletion','reverse-selection'])cases.push({id:mode+'-'+op,mode,op,src:full})
for(const mode of ['wysiwyg','ir'])for(const op of ['table-edges','table-last','table-keys','table-break','table-softbreak'])cases.push({id:mode+'-'+op,mode,op,src:tabSource})
for(const mode of Object.keys(names))for(const op of ['typed-fence','typed-table'])cases.push({id:mode+'-'+op,mode,op,src:doc('SEED')})
cases.push({id:'sv-list-source-tab',mode:'sv',op:'list-source-tab',src:doc('- ALPHA\n  - BRAVO')})
for(const mode of ['wysiwyg','ir'])for(const op of ['fence-exit','fence-end','table-header-tab','table-header-down','table-exit','table-select-break']){
 const header=doc('| H1 | H2 |\n| --- | --- |')
 const src=op==='fence-exit'?full:op==='fence-end'?prefix+fence+'text\n'+payload+'\n'+fence+'\n':op.startsWith('table-header')?header:tabSource
 cases.push({id:mode+'-'+op,mode,op,src})
}
const selected=cases.filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id))
assert.ok(selected.length)
// Fixtures, loopback, and original uploads never use a real document root.
const result={tests:[],errors:[],external:[]},out=process.env.QA_EVIDENCE
let app,browser
try{
 await fs.mkdir(notes);for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.src))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'fixture',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual'
 await fs.writeFile(path.join(notes,'START.md'),'# Startup\n');const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=s.address().port;await new Promise(r=>s.close(r))
 app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})})
 result.chromium=browser.version()
 const ctx=await browser.newContext({viewport:{width:1440,height:900}});await ctx.route(url=>/^https?:/.test(url.href)&&url.origin!==app.origin,r=>{result.external.push(r.request().url());return r.abort()})
 const p=await ctx.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>result.errors.push(e.message));await p.goto(app.ticket());await p.getByRole('button',{name:/搜索/}).first().waitFor();
 // Resolve exactly the synthetic document whose successful response will be
 // observed on every changed case; draft PUTs and other documents cannot satisfy it.
 const docs=await p.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('Catalog '+r.status);return (await r.json()).docs})
 for(const c of selected){
 const f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const pane=f.locator('.vditor-'+c.mode+' > .vditor-reset:visible'),sv=f.locator('textarea.vditor-sv:visible'),key=key=>p.keyboard.press(key)
 const source=f.locator(c.mode==='wysiwyg'?'pre.vditor-wysiwyg__pre:visible > code':'pre.vditor-ir__marker--pre:visible > code').first()
 const mode=async m=>{await p.getByRole('button',{name:names[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
 const rec={id:c.id};result.tests.push(rec)
 let boundaryWatch
 const setPos=async(start,end=start,reverse=false)=>{
   if(c.mode==='sv'){
     await sv.click();await sv.evaluate((e,[start,end,reverse])=>{const off=e.value.indexOf('  ONE');e.setSelectionRange(off+start,off+end,reverse?'backward':'forward')},[start,end,reverse]);return
   }
   await source.evaluate((e,[start,end,rev])=>{
     const byOffset=offset=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){if(offset<=n.length)return [n,offset];offset-=n.length}throw Error('missing source offset')},a=byOffset(start),b=byOffset(end)
     getSelection().setBaseAndExtent(...(rev?b:a),...(rev?a:b))
   },[start,end,reverse])
 }
 const editorValue=async()=>c.mode==='sv'?(await sv.inputValue()).split(fence+'text\n')[1]?.split('\n'+fence)[0]:(await pane.locator(c.mode==='wysiwyg'?'pre.vditor-wysiwyg__pre > code':'pre.vditor-ir__marker--pre > code').first().textContent({timeout:2500})).replace(/\n$/,'')
 const focus=async()=>c.mode==='sv'?await sv.evaluate(e=>e===document.activeElement):await source.evaluate(e=>e.contains(getSelection().focusNode)&&e.closest('.vditor-reset')===document.activeElement).catch(()=>false)
 const file=path.join(notes,c.id+'.md')
 try{
 rec.stage='open';await key('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md');await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click();await p.waitForFunction(t=>document.title===t,c.id);await ready();rec.stage='mode';await mode(c.mode)
 rec.openingConversion=await f.locator('#guard').isVisible();if(rec.openingConversion){await p.getByRole('button',{name:'允许转换',exact:true}).click()}
 let expected
 rec.stage='edit';if(c.op==='list-source-tab'){
   await sv.click();await sv.evaluate(e=>{const pos=e.value.indexOf('BRAVO');e.setSelectionRange(pos,pos)})
   // A first child cannot be indented without an earlier sibling at its own
   // level. Do not insert a literal Tab into the source or move its caret.
   const boundary=()=>sv.evaluate(e=>({value:e.value,start:e.selectionStart,end:e.selectionEnd,focused:e===document.activeElement}))
   const before=await boundary();assert.equal(before.value,c.src);assert.ok(before.focused)
   rec.boundaryWrites=[]
   boundaryWatch=q=>{if(q.method()==='PUT'&&/\/(content$|drafts\/)/.test(new URL(q.url()).pathname))rec.boundaryWrites.push(q.url())}
   p.on('request',boundaryWatch);await key('Tab');await p.waitForTimeout(400)
   assert.deepEqual(await boundary(),before,'first-child Tab changed source, focus or selection');expected=c.src
 }else if(c.op.startsWith('typed-')){
   if(c.mode==='sv'){await sv.click();await sv.evaluate(e=>{const pos=e.value.indexOf('SEED');e.setSelectionRange(pos,pos+4)})}
   else {await pane.locator('p').filter({hasText:'SEED'}).click();await key('Home');await key('Shift+End')}
   if(c.op==='typed-fence'){
      await p.keyboard.type(fence+'js',{delay:12});await key('Enter');await p.keyboard.type('foo()', {delay:12});
      if(c.mode==='sv'){await key('Enter');await p.keyboard.type(fence,{delay:12})}
      else{rec.fenceDOM=await pane.locator('[data-type=code-block]').count();if(!rec.fenceDOM)rec.unexpectedBlocks=await pane.innerHTML();assert.equal(rec.fenceDOM,1,'typed fence activated')}
      expected=doc(fence+'js\nfoo()\n'+fence)
   }else{
      await p.keyboard.type('| H1 | H2 |',{delay:12});await key('Enter')
      if(c.mode==='sv'){await p.keyboard.type('| --- | --- |');await key('Enter');await p.keyboard.type('| alpha | beta |')}
      else {const t=pane.locator('table');rec.tableDOM=await t.count();assert.equal(rec.tableDOM,1,'typed pipe row activated');await p.keyboard.type('alpha');await key('Tab');await p.keyboard.type('beta')}
      expected=doc('| H1 | H2 |\n| --- | --- |\n| alpha | beta |')
   }
 }else if(c.op==='fence-exit'||c.op==='fence-end'){
   const b=pane.locator('[data-type=code-block]').first(),pv=b.locator('pre.vditor-wysiwyg__preview:visible,pre.vditor-ir__preview:visible')
   if(await pv.count())await pv.click();else await source.click()
   await setPos(payload.length);await key('ArrowDown');await p.keyboard.type('NEXT')
   expected=c.op==='fence-end'?c.src+'\nNEXT\n':c.src.replace('TAIL_MARKER','NEXTTAIL_MARKER')
 }else if(!c.op.startsWith('table')){
   if(c.mode!=='sv'){const b=pane.locator('[data-type=code-block]').first();const pv=b.locator('pre.vditor-wysiwyg__preview:visible,pre.vditor-ir__preview:visible');if(await pv.count())await pv.click();else await source.click();await source.waitFor()}
   const op=c.op
   if(op==='tab'){await setPos(3);await key('Tab');expected=payload.slice(0,3)+'\t'+payload.slice(3)}
   if(op==='outdent'){await setPos(12);await key('Shift+Tab');expected=payload.replace('    TWO','TWO')}
   if(op==='selection-tab'||op==='reverse-selection'){await setPos(2,13,op==='reverse-selection');await key('Tab');expected='\t  ONE\n\t    TWO\nTHREE'}
   if(op==='selection-outdent'){await setPos(2,13);await key('Shift+Tab');expected='ONE\nTWO\nTHREE'}
   if(op==='terminal-selection'){await setPos(2,14);await key('Tab');expected='\t  ONE\n\t    TWO\nTHREE'}
   if(op==='navigation'){await setPos(3);for(const k of ['ArrowDown','ArrowUp','ArrowRight','ArrowLeft'])await key(k);await p.keyboard.insertText('!');expected='  O!NE\n    TWO\nTHREE'}
   if(op==='enter'||op==='softenter'){await setPos(3);await key(op==='enter'?'Enter':'Shift+Enter');await p.keyboard.insertText('X');expected='  O\nXNE\n    TWO\nTHREE'}
   if(op==='deletion'){await setPos(3);await key('Backspace');await key('Delete');await p.keyboard.insertText('Q');expected='  QE\n    TWO\nTHREE'}
   await p.waitForTimeout(160);rec.value=await editorValue();rec.focus=await focus();assert.ok(rec.focus,'keyboard leaves code editor');assert.equal(rec.value,expected)
   if(['tab','outdent','selection-tab','selection-outdent','terminal-selection','reverse-selection'].includes(op)){
      if(['selection-tab','selection-outdent','reverse-selection'].includes(op)){
        const sel=c.mode==='sv'?await sv.evaluate(e=>({s:e.value.slice(e.selectionStart,e.selectionEnd),back:e.selectionDirection==='backward'})):await source.evaluate(e=>{const s=getSelection(),r=s.getRangeAt(0);return {s:s.toString(),back:!(s.anchorNode===r.startContainer&&s.anchorOffset===r.startOffset)}})
        assert.ok(sel.s.includes('ONE')&&sel.s.includes('TWO'),'line contents stay selected');if(op==='reverse-selection')assert.ok(sel.back,'backward-direction preserved')
      }
      await key('Control+z');await p.waitForTimeout(150);assert.equal(await editorValue(),payload,'one undo restores all lines')
      await key('Control+y');await p.waitForTimeout(150);assert.equal(await editorValue(),expected,'one redo restores indent')
   }
   expected=code(expected)
 }else{
   const tbl=pane.locator('table').first(),cell=(r,k)=>tbl.locator('tr').nth(r).locator('td,th').nth(k)
   const where=()=>tbl.evaluate(t=>{const n=getSelection()?.focusNode,e=n?.nodeType===1?n:n?.parentElement,c=e?.closest('th,td');return c&&c.closest('table')===t?[c.parentElement.rowIndex,c.cellIndex]:null})
   if(c.op==='table-exit'){await cell(2,1).click();await key('ArrowDown');await p.keyboard.type('NEXT');expected=c.src.replace('TAIL_MARKER','NEXTTAIL_MARKER')}
   if(c.op==='table-header-tab'||c.op==='table-header-down'){
     await cell(0,1).click();await key(c.op==='table-header-tab'?'Tab':'ArrowDown')
     if(c.op==='table-header-tab'){assert.deepEqual(await where(),[1,0]);await p.keyboard.type('NEW');expected=doc('| H1 | H2 |\n| --- | --- |\n| NEW | |')}
     else{await p.keyboard.type('NEXT');expected=c.src.replace('TAIL_MARKER','NEXTTAIL_MARKER')}
   }
   if(c.op==='table-select-break'){await cell(1,1).click();await key('Home');await key('Shift+ArrowRight');await key('Enter');await p.keyboard.type('X');expected=doc(table.replace('A2','<br />X2'))}
   if(c.op==='table-edges'){await cell(0,0).click();await key('Tab');assert.deepEqual(await where(),[0,1]);await key('Tab');assert.deepEqual(await where(),[1,0]);await key('Shift+Tab');assert.deepEqual(await where(),[0,1]);await key('ArrowDown');assert.deepEqual(await where(),[1,1]);await key('ArrowUp');assert.deepEqual(await where(),[0,1]);await key('End');await p.keyboard.insertText('!');expected=doc(table.replace('Right','Right!'))}
   if(c.op==='table-last'){await cell(2,1).click();await key('Tab');rec.rows=await tbl.locator('tr').count();assert.deepEqual(await where(),[3,0],'last Tab creates a row and selects its first cell');await p.keyboard.insertText('Next');expected=doc(table+'\n| Next |  |')}
   if(c.op==='table-keys'){await cell(1,1).click();await key('End');await key('ArrowLeft');await key('Backspace');await key('Delete');await p.keyboard.insertText('X');expected=doc(table.replace('A2','X'))}
   if(c.op==='table-break'||c.op==='table-softbreak'){await cell(1,1).click();await key('End');await key('ArrowLeft');const snapshot=()=>cell(1,1).evaluate(e=>{const s=getSelection();return {html:e.innerHTML,text:s.toString(),focus:s.focusNode?.nodeName,offset:s.focusOffset,anchor:s.anchorNode?.nodeName,a:s.anchorOffset}});rec.preBreak=await snapshot();await key(c.op==='table-break'?'Enter':'Shift+Enter');rec.postBreak=await snapshot();await p.keyboard.insertText('X');rec.postType=await snapshot();assert.deepEqual(await where(),[1,1]);assert.equal(await tbl.locator('tr').count(),3);expected=doc(table.replace('A2','A<br />X2'))}
 }
 rec.expected=expected
 rec.stage='save';let saved
 if(boundaryWatch){
   await key('Control+s');await p.waitForTimeout(cfg.save.draftDelayMs+100);assert.deepEqual(rec.boundaryWrites,[],'structural no-op should not save or create a draft')
   saved=await fs.readFile(file)
 }else{
   const id=docs.find(d=>d.path===c.id+'.md')?.docId;assert.ok(id,'missing fixture document')
   const target=app.origin+'/api/docs/'+encodeURIComponent(id)+'/content'
   // On Windows ReplaceFile can briefly deny an unrelated read or report no
   // target while the save still runs. Wait for the actual write receipt,
   // not a disk poll that could race that transaction or accept stale bytes.
   const [response]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===target,{timeout:15000}),key('Control+s')])
   rec.saveStatus=response.status();assert.ok(response.ok(),'content PUT returned '+rec.saveStatus)
   assert.equal(await response.finished(),null,'incomplete content PUT response')
   const text=response.request().postDataJSON()?.text;assert.equal(typeof text,'string','missing saved text payload')
   saved=await fs.readFile(file);assert.deepEqual(saved,bytes(text),'successful content PUT differs from persisted BOM/CRLF bytes')
 }
 rec.saved=saved.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n')
 // Lute canonicalizes the table's visual padding/delimiter runs on an edit.
 // Compare every cell, alignment, row boundary, trailing list and paragraph,
 // then verify the on-disk BOM/CRLF representation and reopened source.
 if(c.op.startsWith('table-')||c.op==='typed-table'){
   const norm=(s)=>s.replace(c.mode==='ir'&&c.op==='typed-table'?/^PRE_MARKER\n\n\n(?=\|)/:/^$/,c.mode==='ir'?prefix:'').replace(/<br\s*\/?>/g,'<br />').split('\n').map(line=>line.startsWith('|')?line.split('|').map(cell=>cell.trim().replace(/^(:?)-+(:?)$/,'$1---$2')).join('|'):line).join('\n')
   assert.equal(norm(rec.saved),norm(expected));expected=rec.saved
 }
 assert.ok(saved.equals(bytes(expected)),'saved bytes differ: '+rec.saved)
 await p.reload();await ready();await mode('sv');assert.equal(await sv.inputValue(),expected,'reload source');rec.pass=true
 }catch(e){rec.error=e.message;rec.page=(await p.locator('body').innerText().catch(()=>'' )).slice(0,550);rec.pass=false}
 if(boundaryWatch)p.off('request',boundaryWatch)
 if(out)await fs.writeFile(out,JSON.stringify(result,null,2))
 console.log(c.id,rec.pass?'PASS':('FAIL '+rec.error),rec.value??'',rec.saved??'')
 }
}finally{await browser?.close();await app?.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:2});if(out)await fs.writeFile(out,JSON.stringify(result,null,2))}
assert.deepEqual(result.errors,[]);assert.deepEqual(result.external,[]);assert.equal(result.tests.filter(x=>!x.pass).length,0)
