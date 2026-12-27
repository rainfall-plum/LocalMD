// Trusted real editor keys + strict disk/API receipts. Synthetic isolated notes.
// CDP composition is Blink's IME lifecycle, not a Windows candidate window.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const pre='BEFORE\n\n',post='\n\nAFTER\n',bytes=text=>Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const fold='- `lmd:toggle` Parent\n  - SECRET\n- Next'
const hard=String.fromCharCode(92)+'\n'
const authored='HARD_ALPHA'+hard+'HARD_BRAVO\n\nSOFT_ALPHA\nSOFT_BRAVO'
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3'}
const all=Object.keys(labels).flatMap(mode=>[
 {id:mode+'-plain-enter',mode,body:'ALPHABRAVO',token:'ALPHABRAVO',offset:5,key:'Enter',expected:'ALPHA\n\nBRAVO'},
 {id:mode+'-plain-soft',mode,body:'ALPHABRAVO',token:'ALPHABRAVO',offset:5,key:'Shift+Enter',hard:true,expected:'ALPHA'+hard+'BRAVO'},
 {id:mode+'-hidden-enter',mode,body:fold,key:'Enter',hidden:true},
 {id:mode+'-hidden-soft',mode,body:fold,key:'Shift+Enter',hidden:true},
 {id:mode+'-ime-list-soft',mode,body:'- ALPHA\n- Tail',token:'ALPHA',offset:5,key:'Shift+Enter',ime:true,expected:'- ALPHA\u5019\u9009\n  Z\n- Tail'},
 {id:mode+'-ime-fold-enter',mode,body:fold,token:'Parent',offset:6,key:'Enter',ime:true,expected:fold.replace('Parent','Parent\u5019\u9009').replace('  - SECRET','  - Z\n  - SECRET')},
 {id:mode+'-ime-heading-enter',mode,body:'## **ALPHA** {anchor}',token:'ALPHA',offset:5,key:'Enter',ime:true,expected:'## **ALPHA\u5019\u9009** {anchor}\n\nZ'},
 {id:mode+'-ime-fold-closed',mode,body:fold,token:'Parent',offset:6,key:'Enter',ime:true,closed:true,expected:fold.replace('Parent','Parent\u5019\u9009').replace('- Next','- Z\n- Next')},
 {id:mode+'-ime-fold-cancel',mode,body:fold,token:'Parent',offset:6,key:'Enter',ime:true,cancel:true,expected:fold.replace('  - SECRET','  - Z\n  - SECRET')},
 {id:mode+'-ime-plain-enter',mode,body:'ALPHABRAVO',token:'ALPHABRAVO',offset:5,key:'Enter',ime:true,expected:'ALPHA\u5019\u9009\n\nZBRAVO'},
 {id:mode+'-ime-plain-soft',mode,body:'ALPHABRAVO',token:'ALPHABRAVO',offset:5,key:'Shift+Enter',ime:true,hard:true,expected:'ALPHA\u5019\u9009'+hard+'ZBRAVO'},
 {id:mode+'-authored-breaks-isolation',mode,body:authored,token:'AFTER',offset:5,authored:true}
])
const selected=all.filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(selected.length)
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-rich-enter-')),notes=path.join(tmp,'notes'),out=process.env.QA_EVIDENCE
const report={cases:[],errors:[],external:[]};let svc,browser,ctx
try{
 await fs.mkdir(notes);for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(pre+c.body+post))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680);svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1366,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}window.qaEnterTrace=[];for(const type of ['keydown','beforeinput','input','compositionstart','compositionupdate','compositionend'])window.addEventListener(type,e=>{const rec={type,key:e.key,inputType:e.inputType,data:e.data,trusted:e.isTrusted,composing:!!e.isComposing,prevented:e.defaultPrevented};window.qaEnterTrace.push(rec);if(type==='keydown'||type==='beforeinput')setTimeout(()=>rec.prevented=e.defaultPrevented,0)},true)})
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');assertFetch(r);return (await r.json()).docs;function assertFetch(r){if(!r.ok)throw Error('catalog '+r.status)}});await boot.close()
 for(const c of selected){
  const row={id:c.id,stage:'open',puts:0,drafts:0};report.cases.push(row);const p=await ctx.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  try{
   const doc=docs.find(d=>d.path===c.id+'.md');assert(doc);const file=path.join(notes,doc.path),target=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content',draft=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/drafts/'
   const original=await fs.readFile(file),stat=await fs.stat(file,{bigint:true}),put=q=>q.method()==='PUT'&&q.url()===target
   p.on('request',q=>{if(put(q))row.puts++;if(q.method()==='PUT'&&q.url().startsWith(draft))row.drafts++})
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(id=>document.title===id,c.id);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();if(c.mode==='ir')await p.getByRole('button',{name:labels.ir,exact:true}).click()
   const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(f=>f.url().includes('/editor.html')),pane=f.locator('.vditor-'+c.mode+' > .vditor-reset:visible');await pane.waitFor();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   async function point(token,offset){const xy=await pane.evaluate((el,[t,o])=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){
    const i=n.data.indexOf(t);if(i<0)continue;const j=i+o,left=o<t.length,r=document.createRange();r.setStart(n,left?j:j-1);r.setEnd(n,left?j+1:j);const b=r.getBoundingClientRect();if(b.width&&b.height)return [left?b.left+.1:b.right-.1,b.y+b.height/2]
   }throw Error('visible token '+t)},[token,offset]);const box=await p.locator('iframe.lmd-editor').boundingBox();return {x:box.x+xy[0],y:box.y+xy[1]}}
   const snap=()=>pane.evaluate(e=>{const s=getSelection(),n=s.anchorNode,el=n instanceof Element?n:n?.parentElement;return {focus:document.activeElement===e,selected:s.toString(),text:n?.textContent,offset:s.anchorOffset,li:[...e.querySelectorAll('li')].map(x=>({text:x.textContent,fold:x.dataset.lmdFold??null})),headings:[...e.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(x=>x.textContent),paragraphs:[...e.querySelectorAll(':scope > p')].map(x=>x.textContent)}})
   // Observe the actual installed Lute codec with a standard soft-break
   // setting, the existing live rich projection and exact save receipts.
   // A visible soft LF is not a Markdown HardBreak.
   async function semantics(source,hardCount,softCount,paragraphCount,label){
    const proof=await fr().evaluate(src=>{
      const lute=Lute.New()
      if(typeof lute.SetSoftBreak2HardBreak==='function')lute.SetSoftBreak2HardBreak(false)
      const ast=JSON.parse(lute.RenderJSON(src)),pending=[ast],types=[]
      while(pending.length){const n=pending.pop();types.push(n.Type);for(const child of n.Children??[])pending.push(child)}
      const preview=document.createElement('template');preview.innerHTML=lute.Md2HTML(src)
      return {hard:types.filter(t=>t==='NodeHardBreak').length,soft:types.filter(t=>t==='NodeSoftBreak').length,
        paragraphs:types.filter(t=>t==='NodeParagraph').length,htmlBr:preview.content.querySelectorAll('br').length}
    },source)
    assert.deepEqual(proof,{hard:hardCount,soft:softCount,paragraphs:paragraphCount,htmlBr:hardCount},label+': parser and standard HTML semantics')
    const projection=await pane.evaluate(e=>({paragraphs:e.querySelectorAll(':scope > p').length,
      hard:e.querySelectorAll(':scope > p br[data-lmd-hard-break="1"]').length}))
    assert.deepEqual(projection,{paragraphs:paragraphCount,hard:hardCount},label+': live rich break provenance')
    ;(row.breakProof??=[]).push({label,proof,projection})
   }
   async function saveExact(expected,label){
    const before=row.puts
    const [res]=await Promise.all([p.waitForResponse(r=>put(r.request()),{timeout:15000}),p.keyboard.press('Control+s')])
    assert.ok(res.ok());assert.equal(await res.finished(),null)
    const raw=res.request().postDataJSON()?.text
    assert.equal(raw,expected,label+': exact save payload')
    assert.deepEqual(await fs.readFile(file),bytes(expected),label+': exact raw BOM+CRLF')
    assert.equal(row.puts,before+1,label+': single content PUT')
    ;(row.breakSaves??=[]).push({label,status:res.status(),raw})
   }
   async function replayAndReopen(before,after,beforeCounts,afterCounts){
    await semantics(after,...afterCounts,'initial committed break')
    await pane.focus();await p.keyboard.press('Control+z');await p.waitForTimeout(140)
    await saveExact(before,'break undo');await semantics(before,...beforeCounts,'undo break')
    await p.keyboard.press('Control+y');await p.waitForTimeout(140)
    await saveExact(after,'break redo');await semantics(after,...afterCounts,'redo break')
    const writes=[row.puts,row.drafts],mtime=(await fs.stat(file,{bigint:true})).mtimeNs
    await p.reload();await p.waitForFunction(id=>document.title===id,c.id);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    if(await fr().evaluate(()=>document.documentElement.dataset.mode)!==c.mode)await p.getByRole('button',{name:labels[c.mode],exact:true}).click()
    await f.locator('html[data-mode='+c.mode+']').waitFor({state:'attached'});await pane.waitFor()
    if(afterCounts[0])await pane.locator('br[data-lmd-hard-break="1"]').first().waitFor({state:'attached'})
    await semantics(after,...afterCounts,'reopened rich source')
    await p.getByRole('button',{name:'分屏预览',exact:true}).click()
    const area=f.locator('textarea.vditor-sv:visible');await area.waitFor()
    assert.equal((await area.inputValue()).replaceAll('\r\n','\n'),after,'reopened exact source')
    const preview=f.locator('.vditor-preview > .vditor-reset:visible')
    await preview.locator('p').nth(1).locator('br').waitFor({state:'attached'})
    assert.equal(await preview.locator('p').count(),afterCounts[2]);assert.equal(await preview.locator('p').nth(1).locator('br').count(),1)
    // The application's preview can intentionally display a soft LF on two
    // lines. Its source/parser must still distinguish it from hard break.
    row.reopened={raw:await area.inputValue(),paragraphs:await preview.locator('p').count(),
      firstBodyBr:await preview.locator('p').nth(1).locator('br').count()}
    await p.waitForTimeout(cfg.save.draftDelayMs+150)
    assert.deepEqual([row.puts,row.drafts],writes,'reopen/mode change emitted a write')
    assert.deepEqual(await fs.readFile(file),bytes(after));assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime)
   }
   if(c.authored){
    row.stage='unrelated ordinary edit preserves authored hard and soft line endings'
    const before=pre+c.body+post,after=pre+c.body+post.replace('AFTER','AFTERX')
    await semantics(before,1,1,4,'authored source before unrelated edit')
    const xy=await point(c.token,c.offset);await p.mouse.click(xy.x,xy.y);row.before=await snap();assert(row.before.focus)
    await fr().evaluate(()=>window.qaEnterTrace=[]);await p.keyboard.type('X');await p.waitForTimeout(140)
    row.trace=await fr().evaluate(()=>window.qaEnterTrace);assert(row.trace.some(e=>e.type==='keydown'&&e.key==='X'&&e.trusted))
    await saveExact(after,'unrelated edit');await replayAndReopen(before,after,[1,1,4],[1,1,4])
   }else if(c.hidden){
     await f.getByRole('button',{name:'\u6298\u53e0\uff1aParent',exact:true}).click();await f.getByRole('button',{name:'\u5c55\u5f00\uff1aParent',exact:true}).waitFor()
     const a=await point('Parent',1),b=await point('Next',3);await p.mouse.move(a.x,a.y);await p.mouse.down();await p.mouse.move(b.x,b.y,{steps:12});await p.mouse.up();row.before=await snap();assert(row.before.selected.includes('aren'));assert(row.before.selected.includes('Nex'));assert(!row.before.selected.includes('SECRET'))
     row.stage='guard hidden selection';await fr().evaluate(()=>window.qaEnterTrace=[]);await p.keyboard.press(c.key);await f.getByRole('button',{name:'\u6298\u53e0\uff1aParent',exact:true}).waitFor();await p.waitForTimeout(cfg.save.draftDelayMs+150);row.after=await snap();row.trace=await fr().evaluate(()=>window.qaEnterTrace)
     assert.equal(row.puts+row.drafts,0);assert.deepEqual(await fs.readFile(file),original);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stat.mtimeNs);assert.equal(row.after.li.length,3);assert.equal(row.after.li[0].fold,'open');assert(!row.trace.some(e=>e.type==='input'),'guard must not mutate text');assert(row.trace.some(e=>e.type==='keydown'&&e.key==='Enter'&&e.trusted))
   }else{
    if(c.closed){await f.getByRole('button',{name:'\u6298\u53e0\uff1aParent',exact:true}).click();await f.getByRole('button',{name:'\u5c55\u5f00\uff1aParent',exact:true}).waitFor()}
    const xy=await point(c.token,c.offset);await p.mouse.click(xy.x,xy.y);row.before=await snap();assert(row.before.focus)
    if(c.ime){
      row.stage='composition candidate and Enter';await fr().evaluate(()=>window.qaEnterTrace=[])
      const session=await ctx.newCDPSession(p);try{
       await session.send('Input.imeSetComposition',{text:'\u5019',selectionStart:1,selectionEnd:1});await session.send('Input.imeSetComposition',{text:'\u5019\u9009',selectionStart:2,selectionEnd:2})
       row.tentative=await snap();await p.keyboard.press(c.key);await p.waitForTimeout(70);row.afterKey=await snap();row.trace=await fr().evaluate(()=>window.qaEnterTrace)
       assert(row.trace.some(e=>e.type==='compositionstart'&&e.trusted));assert(row.trace.some(e=>e.type==='compositionupdate'&&e.data==='\u5019\u9009'&&e.trusted))
       const key=row.trace.find(e=>e.type==='keydown'&&e.key==='Enter');assert(key?.trusted);row.composingKey=key.composing
       const structural=row.trace.filter(e=>e.type==='beforeinput'&&/^(insertParagraph|insertLineBreak)$/.test(e.inputType));row.structural=structural
       // Do not swallow the real key; guard only a structural beforeinput
       // while the browser's candidate is still live. Save guard remains active.
       assert.equal(row.puts+row.drafts,0);assert.deepEqual(await fs.readFile(file),original)
       if(c.cancel)await session.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0})
       else await session.send('Input.insertText',{text:'\u5019\u9009'})
       await p.waitForTimeout(230);row.afterEnd=await snap();row.afterEndTrace=await fr().evaluate(()=>window.qaEnterTrace)
       // Continue through the baseline's failure to collect complete evidence
       // (including a normal post-composition Enter and exact save bytes).
       const guardChecks=[];if(!key.composing||key.prevented)guardChecks.push('trusted composing key must be delegated')
       if(!structural.length||structural.some(e=>!e.prevented))guardChecks.push('expected native structural beforeinput during composition not prevented')
       if(row.afterKey.li.length!==row.before.li.length||row.afterKey.headings.length!==row.before.headings.length||row.afterKey.paragraphs.length!==row.before.paragraphs.length)guardChecks.push('composition changed block topology')
       if(!row.afterEndTrace.some(e=>e.type==='compositionend'&&e.data===(c.cancel?'':'\u5019\u9009')))guardChecks.push('compositionend or candidate data missing')
       if(c.cancel){await p.waitForTimeout(cfg.save.draftDelayMs+150);assert.equal(row.puts+row.drafts,0,'cancelled candidate must not write');assert.deepEqual(await fs.readFile(file),original);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stat.mtimeNs)}
       row.stage='normal key after composition';await fr().evaluate(()=>window.qaEnterTrace=[]);await p.keyboard.press(c.key);await p.keyboard.insertText('Z');await p.waitForTimeout(140);row.final=await snap();row.finalTrace=await fr().evaluate(()=>window.qaEnterTrace)
       const [res]=await Promise.all([p.waitForResponse(r=>put(r.request()),{timeout:15000}),p.keyboard.press('Control+s')]);assert.ok(res.ok());assert.equal(await res.finished(),null);row.saved=res.request().postDataJSON()?.text;assert.deepEqual(await fs.readFile(file),bytes(row.saved));assert.equal(row.puts,1)
       if(row.saved!==pre+c.expected+post)guardChecks.push('post-composition key/save changed Markdown semantics')
       row.guardChecks=guardChecks;assert.deepEqual(guardChecks,[])
      }finally{await session.detach()}
    }else{
      row.stage='plain Enter';await fr().evaluate(()=>window.qaEnterTrace=[]);await p.keyboard.press(c.key);await p.waitForTimeout(140);row.after=await snap();row.trace=await fr().evaluate(()=>window.qaEnterTrace);assert(row.after.focus);assert(row.trace.some(e=>e.type==='keydown'&&e.key==='Enter'&&e.trusted));
      const [res]=await Promise.all([p.waitForResponse(r=>put(r.request()),{timeout:15000}),p.keyboard.press('Control+s')]);assert.ok(res.ok());assert.equal(await res.finished(),null);row.saved=res.request().postDataJSON()?.text;assert.equal(row.saved,pre+c.expected+post);assert.deepEqual(await fs.readFile(file),bytes(row.saved));assert.equal(row.puts,1)
    }
   }
   if(c.hard){
    // The newly typed plain Shift+Enter is an actual Markdown hard break.
    // Candidate text and the post-composition Z are separate native edits.
    row.stage='trusted hard-break undo redo and reopen'
    const after=pre+c.expected+post
    const before=c.ime?pre+c.expected.replace('ZBRAVO','BRAVO')+post:pre+c.body+post
    await replayAndReopen(before,after,c.ime?[1,0,3]:[0,0,3],[1,0,3])
   }
   row.pass=true
  }catch(e){row.error=String(e.message).slice(0,1300)}finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));console.log(c.id,row.pass?'PASS':row.stage+' '+row.error)}
 }
}finally{
 await ctx?.close();await browser?.close();await svc?.close();const resolved=await fs.realpath(tmp);if(path.dirname(resolved)===await fs.realpath(os.tmpdir())&&path.basename(resolved).startsWith('localmd-rich-enter-'))await fs.rm(resolved,{recursive:true,force:true});if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.ok(report.cases.every(c=>c.pass),'rich Enter command checks')