// S4 source preservation baseline contract. Actual Chrome on synthetic documents.
// Exact source ranges are never inferred from duplicate DOM text. Rich
// owner-envelope normalization is recorded separately from exact source edits.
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
const T=String.fromCharCode(96),F=T.repeat(3),fold=T+'lmd:toggle'+T
const tocStart='<!-- localmd:toc:start -->',tocEnd='<!-- localmd:toc:end -->'
const names={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const modes=Object.keys(names),cases=[]
const wrap=s=>'# QA \u{1f600}\n\nBEFORE_GUARD\n\n'+s+'\n\nAFTER_GUARD\n'
const repeat='Repeat \u{1f469}\u200d\u{1f4bb} e\u0301 \u{1f600} TARGET'
const repetition=[repeat,repeat,repeat].join('\n\n')
const tableA='|H|V|\n|:---|---:|\n|CELL_TARGET|KEEP_CELL|'
const tableB='| H           | V         |\n| :---------- | ---------: |\n| CELL_TARGET | KEEP_CELL |'
const commonFence=F+'text\nDUP\nCODE_TARGET\nTAIL_CODE\n'+F
const add=(kind,body,opts={})=>modes.forEach(mode=>cases.push({kind,mode,id:kind+'-'+mode,text:wrap(body),token:'TARGET',occurrence:0,insert:'X\u{1f600}',eol:'\n',bom:false,allow:true,oracle:'exact',target:'paragraph',...opts}))
add('repeat-lf',repetition,{occurrence:1,targetNth:1})
add('repeat-bom-crlf',repetition,{occurrence:1,targetNth:1,eol:'\r\n',bom:true,text:wrap(repetition).trimEnd()})
add('repeat-cr-only',repetition,{occurrence:1,targetNth:1,eol:'\r'})
add('inline-double','Code '+T.repeat(2)+' INLINE_TARGET '+T+'literal'+T+' '+T.repeat(2)+'\n\nCode '+T.repeat(2)+' INLINE_TARGET '+T+'literal'+T+' '+T.repeat(2),{token:'INLINE_TARGET',occurrence:1,targetNth:1,target:'inline',allow:false,insert:'Z\u{1f600}'})
add('fenced-repeat',commonFence+'\n\n'+commonFence,{token:'CODE_TARGET',occurrence:1,targetNth:1,target:'fence',bom:true,eol:'\r\n'})
add('fenced-quad','~~~~text\nCODE_TARGET\n'+F+'\nLITERAL_KEEP\n~~~~',{token:'CODE_TARGET',target:'fence',allow:false,bom:true,eol:'\r\n'})
add('fence-entity-protect',F+'text\nLEFT_MASK_RIGHT\nCODE_KEEP\n'+F,{token:'MASK',target:'fence',oracle:'entity-protect',insert:'&amp;',clipboard:true})
add('table-repeat','TABLE_ONE\n\n'+tableA+'\n\nTABLE_TWO\n\n'+tableB,{token:'CELL_TARGET',target:'table',occurrence:1,targetNth:1,oracle:'table-owner',insert:'X',bom:true,eol:'\r\n'})
add('quote-literal','- \\> LIST_LITERAL\n\nQUOTE_BEGIN\n\n> QUOTE_TARGET\n>\n> QUOTE_TARGET',{token:'QUOTE_TARGET',occurrence:1,targetNth:1,target:'quote',oracle:'quote-owner',insert:'X',bom:true,eol:'\r\n'})
add('toc-sentinel',tocStart+'\n\n- [QA](#qa)\n\n'+tocEnd+'\n\nTOC_TARGET\n\n'+T+tocStart+T+'\n\n'+F+'text\n'+tocStart+'\n'+tocEnd+'\n'+F,{token:'TOC_TARGET',target:'paragraph',allow:false,insert:'X',bom:true,eol:'\r\n'})
add('html-unknown','<details>\n<summary>HTML_TARGET</summary>\n\n- FAKE_LIST\n  - FAKE_CHILD\n\n    | H | V |\n    | --- | --- |\n    | X | Y |\n</details>\n\nHTML_TARGET',{token:'HTML_TARGET',occurrence:1,target:'paragraph',allow:false,insert:'X',bom:true,eol:'\r\n'})
add('fold-hidden','- '+fold+' FOLD_PARENT\n  - HIDDEN_KEEP\n  - HIDDEN_TAIL\n- FOLD_NEXT',{token:'FOLD_NEXT',target:'list',oracle:'fold-protect',insert:'X',bom:true,eol:'\r\n'})
add('mixed-eol',repetition,{token:'TARGET',occurrence:1,targetNth:1,oracle:'mixed',bom:true})
const filter=new RegExp(process.argv[2]||'.'),selected=cases.filter(c=>filter.test(c.id));assert(selected.length)
function indexOfOccurrence(text,token,n){
 let at=-1
 for(let i=0;i<=n;i++){at=text.indexOf(token,at+1);if(at<0)throw Error('missing source occurrence '+token+' #'+n)}
 return at
}
function intended(c){const at=indexOfOccurrence(c.text,c.token,c.occurrence)+c.token.length;return c.text.slice(0,at)+c.insert+c.text.slice(at)}
function fileBytes(c,text=c.text){
 const body=c.oracle==='mixed'?text.split('\n').map((s,i,lines)=>s+(i===lines.length-1?'':i%2?'\n':'\r\n')).join(''):text.replaceAll('\n',c.eol)
 return Buffer.from((c.bom?'\ufeff':'')+body,'utf8')
}
function digest(b){return createHash('sha256').update(b).digest('hex')}
function envelope(source,left,right){
 const a=source.indexOf(left),b=source.indexOf(right)
 assert(a>=0&&b>a,'owner envelope sentinels')
 return {before:source.slice(0,a+left.length),owner:source.slice(a+left.length,b),after:source.slice(b)}
}
// These two explicit baseline owners may canonicalize spelling INSIDE the
// target block. No general semantic equivalence or arbitrary byte exemption.
function compare(c,actual,expected,mode,record){
 record.exact=actual===expected
 if(record.exact)return 'exact-source'
 if(mode==='sv'||!['table-owner','quote-owner'].includes(c.oracle))assert.equal(actual,expected,'only the intended source slice may change')
 const isTable=c.oracle==='table-owner',left=isTable?'TABLE_TWO':'QUOTE_BEGIN',right='AFTER_GUARD'
 const a=envelope(actual,left,right),e=envelope(expected,left,right)
 assert.equal(a.before,e.before,'unrelated preceding source changed')
 assert.equal(a.after,e.after,'unrelated following source changed')
 if(isTable){
   const compact=s=>s.trim().split('\n').map((line,i)=>line.split('|').map(cell=>i===1?cell.trim().replace(/-+/g,'-'):cell.trim()))
   assert.deepEqual(compact(a.owner),compact(e.owner),'table content/alignment changed outside intended cell')
 }else{
   const paragraphs=s=>s.trim().split('\n').map(line=>{assert.match(line,/^\s*>/);return line.replace(/^\s*>\s?/,'').trim()}).filter(Boolean)
   assert.deepEqual(paragraphs(a.owner),paragraphs(e.owner),'quote content changed outside intended paragraph')
 }
 return 'known-owner-envelope-normalization'
}
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s4-source-fidelity-')),notes=path.join(tmp,'notes')
let svc,browser,ctx
const report={editor:digest(await fs.readFile('dist/web/editor.html')),csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),matrix:cases.length,cases:[],errors:[],external:[],cleanup:{}}
const evidence=()=>process.env.QA_EVIDENCE?fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2)):Promise.resolve()
const until=async(fn,name,ms=11000)=>{const end=Date.now()+ms;do{const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,70))}while(Date.now()<end);throw Error('timeout: '+name)}
try{
 await fs.mkdir(notes);for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),fileBytes(c));await fs.writeFile(path.join(notes,'Start.md'),'# Start\n')
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
 Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1440,height:950}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin})
 await ctx.addInitScript(()=>{if(window===parent)return;window.qa={keys:[],inputs:[],pastes:[],pointer:[]};addEventListener('keydown',e=>window.qa.keys.push([e.key,e.isTrusted]),true);addEventListener('input',e=>window.qa.inputs.push([e.inputType,e.isTrusted]),true);addEventListener('paste',e=>window.qa.pastes.push([e.isTrusted,e.clipboardData?.getData('text/plain')]),true);for(const type of ['pointerdown','pointerup'])addEventListener(type,e=>window.qa.pointer.push([type,e.isTrusted]),true)})
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const docs=await boot.evaluate(async()=>{const res=await fetch('/api/catalog');if(!res.ok)throw Error('catalog '+res.status);return (await res.json()).docs});await boot.close()
 for(const c of selected){
   const p=await ctx.newPage(),file=path.join(notes,c.id+'.md'),original=await fs.readFile(file),stamp=(await fs.stat(file,{bigint:true})).mtimeNs
   const doc=docs.find(d=>d.path===c.id+'.md');assert(doc)
   const row={id:c.id,requested:c.mode,stage:'open',format:{eol:c.eol,bom:c.bom,mixed:c.oracle==='mixed'},puts:[],saves:[],steps:[],originalHash:digest(original),originalSource:c.text,intendedSource:intended(c)};report.cases.push(row)
   let mode=c.mode
   p.setDefaultTimeout(14000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
   p.on('request',req=>{const u=new URL(req.url());if(req.method()==='PUT'&&u.origin===svc.origin&&/\/(content$|drafts\/)/.test(u.pathname))row.puts.push(u.pathname.endsWith('/content')?'content':'draft')})
   await p.addInitScript(allow=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion',String(allow))},c.allow)
   const f=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(x=>x.url().includes('/editor.html')),key=k=>p.keyboard.press(k)
   const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const change=async m=>{await p.getByRole('button',{name:names[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();mode=m}
   const pane=()=>f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
   const guard=()=>f.locator('#guard').isVisible()
   const settle=()=>p.waitForTimeout(320)
   // SV handles clipboard itself, with no native input event. Require the
   // actual trusted paste event carrying the exact test payload instead.
   const trustedPaste=events=>events.keys.some(x=>x[0]==='v'&&x[1])&&events.pastes.some(x=>x[0]&&x[1]===c.insert)
   const docApi=async()=>{const r=await p.request.get(svc.origin+'/api/docs/'+encodeURIComponent(doc.docId));assert(r.ok());return r.json()}
   const clean=async (prior=0)=>{
     await settle();await key('Control+s');await p.waitForTimeout(cfg.save.draftDelayMs+350)
     assert.equal(row.puts.length,prior,'protected interaction wrote original/draft')
     assert.deepEqual(await fs.readFile(file),original);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stamp)
     assert.deepEqual((await docApi()).drafts,[])
   }
   const snapshot=()=>pane().evaluate(el=>{
     if(el instanceof HTMLTextAreaElement)return {focus:document.activeElement===el,start:el.selectionStart,end:el.selectionEnd,direction:el.selectionDirection,selected:el.value.slice(el.selectionStart,el.selectionEnd)}
     const s=getSelection(),n=s?.focusNode,e=n instanceof Element?n:n?.parentElement
     return {focus:document.activeElement===el,inside:!!n&&el.contains(n),selected:s?.toString(),offset:s?.focusOffset,tag:e?.tagName,owner:e?.closest('td,th,code,p,li,blockquote')?.tagName,context:e?.closest('li,blockquote,table,[data-type=code-block]')?.tagName}
   })
   const findPoint=async(scope,token,end=true)=>{
     await scope.scrollIntoViewIfNeeded()
     return scope.evaluate((el,[token,end])=>{
       const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
       for(let n=w.nextNode();n;n=w.nextNode()){
         const i=n.data.indexOf(token);if(i<0)continue
         const r=document.createRange();const at=i+(end?token.length-1:0);r.setStart(n,at);r.setEnd(n,at+1)
         const b=r.getBoundingClientRect(),x=b.x+b.width*(end?.86:.18),y=b.y+b.height/2
         if(b.width&&b.height&&n.parentElement?.contains(document.elementFromPoint(x,y)))return [x,y]
       }
       throw Error('unhit visible glyph '+token)
     },[token,end])
   }
   const clickGlyph=async(scope,token,end=true)=>{const at=await findPoint(scope,token,end),host=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(host.x+at[0],host.y+at[1])}
   const exactRichPosition=async(scope,token)=>{
     // A genuine pointer activates the block first; exact DOM endpoint setup
     // here is deliberately marked, not claimed as a real mouse selection.
     await scope.evaluate((el,token)=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){const at=n.data.indexOf(token);if(at>=0&&n.parentElement?.getClientRects().length){getSelection().collapse(n,at+token.length);return}}throw Error('no exact local text endpoint')},token)
     row.steps.push({setup:'explicit local DOM endpoint after real pointer',position:await snapshot()})
   }
   const place=async()=>{
     const n=c.targetNth??0,token=c.token,base=pane()
     if(mode==='sv'){
       const at=indexOfOccurrence(c.text,token,c.occurrence)+token.length
       await base.focus();await base.evaluate((el,at)=>el.setSelectionRange(at,at),at)
       row.steps.push({setup:'exact UTF16 textarea offset, actual input follows',position:await snapshot()});return
     }
     let target
     if(c.target==='fence'){
       const block=base.locator('[data-type=code-block]').nth(n);await block.waitFor();await clickGlyph(block,token)
       target=block.locator(mode==='ir'?'pre.vditor-ir__marker--pre:visible > code':'pre.vditor-wysiwyg__pre:visible > code');await target.waitFor()
       assert(await target.evaluate(e=>e.isContentEditable&&e.contains(getSelection()?.focusNode)),'fence click must activate actual editable source')
       await exactRichPosition(target,token);return
     }
     if(c.target==='inline'){
       target=base.locator('code:visible').filter({hasText:token}).nth(n);await clickGlyph(target,token);await exactRichPosition(target,token);return
     }
     if(c.target==='table')target=base.locator('table').nth(n).locator('td,th').filter({hasText:token}).first()
     else if(c.target==='quote')target=base.locator('blockquote').first().locator('p').filter({hasText:token}).nth(n)
     else if(c.target==='list')target=base.locator('li').filter({hasText:token}).last()
     else target=base.locator(':scope > p').filter({hasText:token}).nth(n)
     await clickGlyph(target,token);await exactRichPosition(target,token)
   }
   const save=async label=>{
     row.stage=label
     const [res]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/docs/'+encodeURIComponent(doc.docId)+'/content'),key('Control+s')])
     assert(res.ok(),label+' '+res.status());assert.equal(await res.finished(),null);const text=res.request().postDataJSON().text
     const bytes=await fs.readFile(file);assert.deepEqual(bytes,fileBytes(c,text));assert(!/[\ud800-\udfff]/u.test(text),'invalid UTF16')
     row.saves.push({label,source:text,sha:digest(bytes),status:res.status()});await settle();return text
   }
   try{
     await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(t=>document.title===t,c.id);await ready();await change(c.mode);await pane().waitFor();await settle()
     row.actualMode=mode;row.openGuard=await guard();assert.deepEqual(await fs.readFile(file),original)
     const info=await docApi()
     if(c.oracle==='mixed'){
       row.stage='mixed EOL readonly UI'
       assert.equal(info.access,'read');assert.ok(info.warning)
       assert.equal(await pane().evaluate(el=>el instanceof HTMLTextAreaElement?!el.readOnly&&!el.disabled:el.isContentEditable),false)
       await pane().click();await key('End');await p.keyboard.insertText('BLOCKED');await key('Delete');await clean()
       row.stage='mixed EOL server rejects legitimate synthetic save'
       // Normal authenticated LocalMD API, synthetic disposable note only.
       // Read-only editor acquires no lease; take one real lease, attempt
       // a save, verify the server's own UNSAFE_WRITE gate, then release.
       row.backend=await p.evaluate(async ({docId,source})=>{
         const session=await fetch('/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
         if(!session.ok)throw Error('session '+session.status)
         const {csrf}=await session.json(),headers={'Content-Type':'application/json','x-csrf-token':csrf},url='/api/docs/'+encodeURIComponent(docId)
         const tabId=crypto.randomUUID(),req=(suffix,method,body)=>fetch(url+suffix,{method,headers,body:JSON.stringify(body)})
         const grant=await req('/lease','POST',{action:'acquire',tabId});if(!grant.ok)throw Error('lease contract '+grant.status)
         const {token,epoch}=await grant.json()
         try{
           const snapshot=await (await fetch(url)).json()
           const res=await req('/content','PUT',{token,epoch,baseRev:snapshot.baseRev,requestId:crypto.randomUUID(),editSeq:1,branch:crypto.randomUUID(),text:source})
           const body=await res.json()
           return {status:res.status,code:body.code}
         }finally{const release=await req('/lease','POST',{action:'release',tabId,token});if(!release.ok)throw Error('lease release '+release.status)}
       },{docId:doc.docId,source:intended(c)})
       assert.deepEqual(row.backend,{status:422,code:'UNSAFE_WRITE'})
       assert.deepEqual(await fs.readFile(file),original);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stamp)
       assert.deepEqual((await docApi()).drafts,[]);row.outcome='mixed-eol-protected';row.pass=true
     }else{
       if(row.openGuard&&mode!=='sv'){
         row.stage='conversion gate no write'
         assert.equal(await pane().evaluate(e=>e.isContentEditable),false)
         await pane().click();await key('End');await p.keyboard.insertText('BLOCKED');await clean()
         row.steps.push({result:'existing conversion guard preserved original'})
         await change('sv');assert.equal(await pane().inputValue(),c.text);row.fallback='explicit source mode after protection'
       }
       if(c.oracle==='entity-protect'&&mode!=='sv'){
         row.stage='literal fence paste protection';await place()
         await p.evaluate(text=>navigator.clipboard.writeText(text),c.insert);await key('Control+v');await clean()
         row.outcome='literal-paste-protected';row.pass=true
       }else if(c.oracle==='fold-protect'&&mode!=='sv'){
         row.stage='closed fold selection protection'
         const item=pane().locator('li[data-lmd-fold]').first();await item.waitFor();await f.getByRole('button',{name:/FOLD_PARENT/}).first().click()
         await pane().locator('li[data-lmd-fold=closed]').waitFor();assert.equal(await pane().getByText('HIDDEN_KEEP',{exact:true}).isVisible(),false)
         const first=item,tail=pane().locator('li').filter({hasText:'FOLD_NEXT'}).last()
         const a=await findPoint(tail,'FOLD_NEXT'),b=await findPoint(first,'FOLD_PARENT',false),host=await p.locator('iframe.lmd-editor').boundingBox()
         await p.mouse.move(host.x+a[0],host.y+a[1]);await p.mouse.down();await p.mouse.move(host.x+b[0],host.y+b[1],{steps:20});await p.mouse.up()
         row.steps.push({setup:'real reverse drag',selection:await snapshot()});assert.match(row.steps.at(-1).selection.selected,/FOLD_/)
         await key('Delete');await clean();row.outcome='fold-cross-selection-protected';row.pass=true
       }else{
         row.stage='edit target';await place();row.before=await snapshot()
         if(c.clipboard){await p.evaluate(text=>navigator.clipboard.writeText(text),c.insert);await key('Control+v')}
         else await p.keyboard.insertText(c.insert)
         await settle();row.after=await snapshot();assert.deepEqual(await fs.readFile(file),original,'edit wrote original before Ctrl+S')
         const draft=await until(async()=>{const d=await docApi();return d.drafts.find(x=>x.text!==c.text)},'durable draft after input')
         row.draftSource=draft.text
         const edited=await save('save edited');assert.equal(edited,row.draftSource);row.outcome=compare(c,edited,intended(c),mode,row)
         await key('Control+z');await settle();const undone=await save('save undo');assert.equal(undone,c.text,'undo must restore original source exactly')
         await key('Control+y');await settle();const redone=await save('save redo');assert.equal(redone,edited)
         row.actionEvents=await frame().evaluate(()=>window.qa);assert(row.actionEvents.keys.some(x=>x[1])&&(c.clipboard?trustedPaste(row.actionEvents):row.actionEvents.inputs.some(x=>x[1])),'missing actual trusted keyboard/input or exact paste');row.stage='reopen';await p.reload();await ready();await change('sv');assert.equal(await pane().inputValue(),edited)
         assert.deepEqual(await fs.readFile(file),fileBytes(c,edited));assert.equal(row.puts.filter(x=>x==='content').length,3)
         row.savedHash=digest(await fs.readFile(file));row.pass=true
       }
     }
     if(row.pass&&['literal-paste-protected','fold-cross-selection-protected','mixed-eol-protected'].includes(row.outcome)){
       row.actionEvents=await frame().evaluate(()=>window.qa);assert(row.actionEvents.keys.some(x=>x[1]),'missing actual trusted keyboard');if(c.clipboard)assert(trustedPaste(row.actionEvents),'missing actual trusted paste with exact payload');row.stage='protected reopen';await p.reload();await ready();await change('sv');assert.equal(await pane().inputValue(),c.text)
       assert.deepEqual(await fs.readFile(file),original);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stamp)
     }
     row.stage='done';row.finalMode=mode;row.events=await frame().evaluate(()=>window.qa).catch(()=>null)
   }catch(e){row.pass=false;row.error=String(e.stack||e).slice(0,2800);try{row.snapshot=await snapshot();row.currentGuard=await guard();row.events=await frame().evaluate(()=>window.qa);row.drafts=(await docApi()).drafts.map(x=>x.text);row.disk=(await fs.readFile(file)).toString('utf8')}catch{}}
   finally{await p.close();await evidence();console.log(JSON.stringify({id:row.id,pass:row.pass,stage:row.stage,outcome:row.outcome,fallback:row.fallback,error:row.error}))}
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}finally{
 report.cleanup.pages=ctx?.pages().length??null;await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{})
 if(svc){const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(Number(new URL(svc.origin).port),'127.0.0.1',r));await new Promise(r=>probe.close(r));report.cleanup.portReleased=true}
 if(path.dirname(path.resolve(tmp))===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('localmd-s4-source-fidelity-'))await fs.rm(tmp,{recursive:true,force:true,maxRetries:3})
 report.cleanup.fixtureRemoved=!(await fs.stat(tmp).catch(()=>null));await evidence()
}
assert.equal(report.cases.length,selected.length);assert.ok(report.cases.every(c=>c.pass),JSON.stringify(report.cases.filter(c=>!c.pass).map(c=>[c.id,c.stage,c.error])))
