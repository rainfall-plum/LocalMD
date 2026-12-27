// S5 permission, revision and document lifetime history boundaries. Real Chrome
// local fixture; synthetic docs only. Native composition is CDP simulation, not
// claim of a physical Windows IME. No generated editor history calls.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const more='\u66f4\u591a',reading='\u9605\u8bfb\u6a21\u5f0f',takeover='\u63a5\u7ba1\u7f16\u8f91'
const cases=[...Object.keys(labels).map(start=>({id:'readonly-'+start,kind:'readonly',start})),
 ...['reading','another-doc','lease','external-same-bytes','external-changed','restore-draft','rename','native-field','native-field-frame','conflict','old-domain-change','duplicate-receipt','late-receipt','lost-receipt-same-doc'].map(kind=>({id:kind,kind,start:'wysiwyg'})),
 ...Object.keys(labels).map((dest,i,modes)=>({id:'ime-'+dest,kind:'ime',start:modes[(i+1)%3],dest}))]
const filter=new RegExp(process.argv[2]||'.'),selected=cases.filter(c=>filter.test(c.id));assert(selected.length)
const fence=String.fromCharCode(96).repeat(3)
const source=id=>'# '+id+'\n\nKEEP_BEFORE\n\nTARGET \u{1f600}\n\nKEEP_AFTER\n'+(id==='native-field-frame'?'\n'+fence+'powershell\nKEEP_CODE\n'+fence+'\n':'')
const enc=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),sha=b=>createHash('sha256').update(b).digest('hex')
const out=process.env.QA_EVIDENCE;assert(out);await(await fs.open(out,'wx')).close()
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s5-boundaries-')),notes=path.join(tmp,'notes'),readonly=path.join(tmp,'readonly')
let svc,browser,ctx
const report={commit:process.env.QA_COMMIT||'unlabelled',editor:sha(await fs.readFile('dist/web/editor.html')),csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),cases:[],errors:[],external:[],cleanup:{}}
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const poll=async(fn,label,timeout=9000)=>{const end=Date.now()+timeout;do{const val=await fn();if(val)return val;await new Promise(r=>setTimeout(r,70))}while(Date.now()<end);throw Error('timeout '+label)}
const getFrame=p=>p.frameLocator('iframe.lmd-editor'),frame=p=>p.frames().find(f=>f.url().includes('/editor.html')),ready=p=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
const btn=(p,name)=>p.getByRole('button',{name,exact:true}),pane=(p,m)=>getFrame(p).locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible')
const editability=(p,m)=>pane(p,m).evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly&&!e.disabled:e.isContentEditable)
const setMode=async(p,m)=>{if(await frame(p).evaluate(()=>document.documentElement.dataset.mode)!==m)await btn(p,labels[m]).click();await getFrame(p).locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready(p);await pane(p,m).waitFor()}
const mode=async p=>frame(p).evaluate(()=>document.documentElement.dataset.mode)
const projection=async(p,m=undefined)=>pane(p,m??await mode(p)).evaluate(e=>e instanceof HTMLTextAreaElement?{source:e.value}:{paragraphs:[...e.querySelectorAll(':scope > p')].map(x=>x.textContent.replaceAll('\u200b',''))})
const expected=(m,s)=>m==='sv'?{source:s}:{paragraphs:s.trimEnd().split('\n\n').slice(1).filter(x=>!x.startsWith(fence))}
const assertText=async(p,s,m=undefined)=>{m??=await mode(p);assert.deepEqual(await projection(p,m),expected(m,s))}
const place=async(p,token='TARGET')=>{
 const m=await mode(p),target=pane(p,m)
 if(m==='sv'){await target.click();await target.evaluate((e,t)=>{const i=e.value.indexOf(t);if(i<0)throw Error('missing token');e.setSelectionRange(i+t.length,i+t.length)},token)}
 else{const b=target.locator(':scope > p').filter({hasText:token}).first();await b.click();await b.evaluate((e,t)=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){const i=n.data.indexOf(t);if(i>=0){getSelection().collapse(n,i+t.length);return}}throw Error('missing local endpoint')},token)}
}
const keys=async(p,save=true)=>{await p.keyboard.press('Control+z');await p.keyboard.press('Control+y');if(save)await p.keyboard.press('Control+s')}
// Click an actual existing paragraph, not empty editor canvas: Vditor may
// materialize a trailing empty paragraph on canvas click even before keydown.
const focusExisting=async(p,m)=>{if(m==='sv')await pane(p,m).click();else await pane(p,m).locator(':scope > p').filter({hasText:'TARGET'}).first().click()}
const keyUndo=async(p)=>{const m=await mode(p);if(!await pane(p,m).evaluate(e=>document.activeElement===e))await focusExisting(p,m);await p.keyboard.press('Control+z')}
const keyRedo=async(p)=>{await p.keyboard.press('Control+y')}
const openSearch=async(p,id)=>{await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(id+'.md');await p.getByRole('option').filter({hasText:id+'.md'}).first().click();await p.waitForFunction(n=>document.title===n,id);await ready(p)}
try{
 await fs.mkdir(notes);await fs.mkdir(readonly)
 for(const c of selected){await fs.writeFile(path.join(c.kind==='readonly'?readonly:notes,c.id+'.md'),enc(source(c.id)));if(c.kind==='another-doc'||c.kind==='late-receipt')await fs.writeFile(path.join(notes,'Other.md'),enc(source('Other')))}
 await fs.writeFile(path.join(notes,'Lobby.md'),enc('# Lobby\n'))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'},{id:'ro',path:readonly,access:'read'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});Object.assign(cfg.scan,{settleMs:100,openCheckSeconds:1});cfg.lease={heartbeatSeconds:1,ttlSeconds:5}
 cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-sync']});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1440,height:950}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{
   const qa=window.qaHistoryBoundaries={identity:crypto.randomUUID(),events:[],composition:false}
   // Transparent observation of genuine app MessagePort transport. In named
   // fault cases ONLY, retain/replay an actually emitted request/receipt on
   // its original port. No invented document values, IDs or auth material.
   const nativePost=MessagePort.prototype.postMessage,records=[],events=[]
   const wire=window.qaHistoryWire={events,hold:false,held:null,tag:null}
   const keep=new Set(['state','change','historyChange','historyReceipt','historySync'])
   const info=d=>({type:d.type,domain:d.domain??d.history?.domain,requestId:d.requestId,seq:d.seq??d.history?.seq,editable:d.editable??d.history?.editable,requestFloor:d.requestFloor??d.history?.requestFloor,accepted:d.accepted,reason:d.reason,history:d.history,mode:d.mode,value:d.value,before:d.before,next:d.next,text:d.text})
   MessagePort.prototype.postMessage=function(d,...rest){
     if(d&&keep.has(d.type)){
       const data=structuredClone(d),record={port:this,data,rest};records.push(record);events.push(info(data))
       if(wire.hold&&d.type==='historyReceipt'&&d.accepted===true){wire.held=record;wire.hold=false;events.push({fault:'held',requestId:d.requestId,domain:d.domain});return}
     }
     return Reflect.apply(nativePost,this,[d,...rest])
   }
   wire.release=()=>{const r=wire.held;if(!r)throw Error('no real held receipt');wire.held=null;events.push({fault:'release',requestId:r.data.requestId,domain:r.data.domain});return Reflect.apply(nativePost,r.port,[r.data,...r.rest])}
   wire.repeat=(type,requestId,domain)=>{const r=records.findLast(r=>r.data.type===type&&(requestId==null||r.data.requestId===requestId)&&(domain==null||r.data.domain===domain));if(!r)throw Error('no captured genuine '+type);events.push({fault:'repeat',...info(r.data)});return Reflect.apply(nativePost,r.port,[r.data,...r.rest])}
   if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false')
   for(const type of ['keydown','beforeinput','input','compositionstart','compositionupdate','compositionend','pointerdown'])
     addEventListener(type,e=>{if(type==='compositionstart')qa.composition=true;const rec={type,key:e.key??'',data:e.data??'',input:e.inputType??'',active:qa.composition,composing:!!e.isComposing,trusted:e.isTrusted,target:e.target?.tagName,prevented:e.defaultPrevented};qa.events.push(rec);if(type==='compositionend')qa.composition=false;setTimeout(()=>rec.prevented=e.defaultPrevented,0)},true)
 })
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await ready(boot)
 const catalog=async p=>{const r=await p.request.get(svc.origin+'/api/catalog');assert(r.ok());return(await r.json()).docs}
 const docs=await catalog(boot);await boot.close()
 for(const c of selected){
   const id=docs.find(d=>d.path===c.id+'.md')?.docId;assert(id);const original=source(c.id),changed=original.replace('TARGET','TARGETq')
   let file=path.join(c.kind==='readonly'?readonly:notes,c.id+'.md'),other=null,persisted=original
   const row={...c,stage:'open',writes:[],drafts:[],receipts:[],events:[],pass:false,originalHash:sha(await fs.readFile(file))};report.cases.push(row)
   const pages=[]
   const capture=async name=>{
     const p=await ctx.newPage();pages.push(p);p.setDefaultTimeout(9000)
     p.on('pageerror',e=>report.errors.push(c.id+'/'+name+': '+e.message))
     p.on('request',req=>{const u=new URL(req.url());if(u.origin!==svc.origin||req.method()!=='PUT'||!u.pathname.startsWith('/api/docs/'))return
       const d=u.pathname.split('/')[3],item={tab:name,id:d,source:req.postDataJSON()?.text??null}
       if(u.pathname.endsWith('/content'))row.writes.push(item)
       if(u.pathname.includes('/drafts/'))row.drafts.push(item)
     });return p
   }
   const p=await capture('A')
   const api=async (page=p,docId=id)=>{const r=await page.request.get(svc.origin+'/api/docs/'+encodeURIComponent(docId));assert(r.ok());return r.json()}
   const settle=()=>p.waitForTimeout(cfg.save.draftDelayMs+350)
   const disk=async s=>assert.deepEqual(await fs.readFile(file),enc(s))
   const save=async(page,text,docId=id)=>{
     const before=row.writes.length;const [r]=await Promise.all([page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname==='/api/docs/'+docId+'/content'),page.keyboard.press('Control+s')])
     assert(r.ok());assert.equal(await r.finished(),null);assert.equal(r.request().postDataJSON().text,text)
     await poll(async()=>Buffer.from(await fs.readFile(file)).equals(enc(text)),'exact committed bytes')
     assert.equal(row.writes.length,before+1);row.receipts.push({source:text,sha:sha(await fs.readFile(file)),status:r.status(),payloadExact:true});persisted=text
   }
   const wireHistory=async(page=p)=>page.evaluate(()=>window.qaHistoryWire.events.filter(e=>e.type==='state'&&e.history?.domain).at(-1)?.history)
   const wireDomain=async(page=p)=>(await wireHistory(page))?.domain
   const waitDomain=async(page=p)=>poll(()=>wireDomain(page),'real host history domain')
   const wireTrace=async(page=p)=>({host:await page.evaluate(()=>window.qaHistoryWire.events),sandbox:await frame(page).evaluate(()=>window.qaHistoryWire.events)})
   const noWrites=async (count,drafts,expectedDisk=persisted)=>{
     await settle();assert.equal(row.writes.length,count,'history wrote original without authorized save');if(drafts!==null)assert.equal(row.drafts.length,drafts,'history unexpectedly wrote draft');await disk(expectedDisk)
   }
   const prepare=async(saveBefore=true,dest='sv')=>{
     await place(p);await p.keyboard.press('q');await settle();await assertText(p,changed)
     await poll(async()=> (await api()).drafts.some(d=>d.text===changed),'exact durable draft')
     if(saveBefore)await save(p,changed)
     await setMode(p,dest);await assertText(p,changed);await disk(persisted)
   }
   try{
     await p.goto(svc.origin+'/?doc='+id);await p.waitForFunction(n=>document.title===n,c.id);await ready(p);await setMode(p,c.start)
     await assertText(p,original);await disk(original);if(c.kind!=='readonly')await poll(()=>editability(p,c.start),'initial real edit lease');row.initialDomain=await waitDomain()
     if(c.kind==='readonly'){
       row.stage='read-only protected history';assert.equal((await api()).access,'read');assert.equal(await editability(p,c.start),false);assert.equal((await wireHistory()).editable,false)
       const before=(await fs.stat(file,{bigint:true})).mtimeNs;await focusExisting(p,c.start);await assertText(p,original);await keys(p);await noWrites(0,0,original);await assertText(p,original)
       assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,before)
     }else if(c.kind==='reading'){
       row.stage='reading';await prepare(true,'ir')
       await btn(p,more).click();await p.getByRole('menuitemcheckbox',{name:reading,exact:true}).click()
       const viewer=getFrame(p).locator('html[data-reading=yes] .vditor-preview > .vditor-reset:visible');await viewer.waitFor();await viewer.getByText('TARGETq',{exact:false}).first().click()
       const prior=row.writes.length,drafts=row.drafts.length;await keys(p);await noWrites(prior,drafts);assert.match(await viewer.innerText(),/TARGETq/);row.readingHistory=await poll(async()=>{const h=await wireHistory();return h?.editable===false?h:null},'reading history frozen');row.readingDomain=row.readingHistory.domain
       await p.keyboard.press('Escape');await getFrame(p).locator('html:not([data-reading=yes])').waitFor({state:'attached'})
       await ready(p);await assertText(p,changed);await disk(changed);row.readingExit=await poll(async()=>{const h=await wireHistory();return h?.editable===true?h:null},'reading exit authorization restored');assert.equal(row.readingExit.domain,row.initialDomain,'reading mode exit preserves same domain');assert.equal(row.readingDomain,row.initialDomain)
     }else if(c.kind==='another-doc'){
       row.stage='another document cannot consume old history';await prepare(true,'ir')
       const d=docs.find(e=>e.path==='Other.md');assert(d);const count=row.writes.length,drafts=row.drafts.length
       await openSearch(p,'Other');await setMode(p,'sv');await assertText(p,source('Other'));assert.notEqual(await waitDomain(),row.initialDomain,'other document must have distinct history domain');await pane(p,'sv').click();await keys(p);await noWrites(count,drafts)
       assert.deepEqual(await fs.readFile(path.join(notes,'Other.md')),enc(source('Other')));assert.equal((await api(p,d.docId)).drafts.length,0);await assertText(p,source('Other'))
       await openSearch(p,c.id);await setMode(p,'sv');await assertText(p,changed);await disk(changed)
     }else if(c.kind==='lease'){
       row.stage='old lease history invalid after explicit takeover';await prepare(true,'sv')
       other=await capture('B');await other.goto(svc.origin+'/?doc='+id);await ready(other);await setMode(other,'sv')
       const take=getFrame(other).getByRole('button',{name:takeover,exact:true});await take.waitFor()
       assert.equal(await editability(other,'sv'),false);await take.click();await other.getByRole('dialog').getByRole('button',{name:'\u786e\u8ba4\u63a5\u7ba1',exact:true}).click()
       await poll(()=>editability(other,'sv'),'B owns lease');await poll(async()=>!await editability(p,'sv'),'A loses lease');row.leaseDomainAfter=await poll(async()=>{const h=await wireHistory();return h?.domain&&h.domain!==row.initialDomain&&h.editable===false?h.domain:null},'old owner domain invalidated');assert.equal((await wireHistory(other)).editable,true)
       const count=row.writes.length,drafts=row.drafts.length;await pane(p,'sv').click();await keys(p);await noWrites(count,drafts);await assertText(other,changed)
       // B intentionally edits and saves a distinct value. The old owner must
       // still not be able to replay/write the prior history over its bytes.
       await place(other,'TARGETq');await other.keyboard.press('b');await settle();const winner=changed.replace('TARGETq','TARGETqb');await assertText(other,winner,'sv');await save(other,winner)
       const after=row.writes.length,afterDraft=row.drafts.length;await pane(p,'sv').click();await keys(p);await noWrites(after,afterDraft,winner);await assertText(other,winner,'sv')
     }else if(c.kind==='external-same-bytes'||c.kind==='external-changed'){
       row.stage='physical external revision';await prepare(true,'sv')
       const old=await api();const external=c.kind==='external-same-bytes'?changed:changed.replace('KEEP_AFTER','EXTERNAL_KEEP')
       // A same-byte in-place chmod/touch does not change LocalMD baseRev.
       // Use a real atomic physical replacement to exercise same bytes NEW rev.
       const staged=file+'.new';await fs.writeFile(staged,enc(external));await fs.rename(staged,file)
       const next=await poll(async()=>{const d=await api();return d.baseRev!==old.baseRev?d:null},'actual external revision');
       assert.equal(next.text,external);assert.equal((await catalog(p)).find(d=>d.path===c.id+'.md').docId,id,'fixture must retain logical docId');row.revisions=[old.baseRev,next.baseRev]
       persisted=external;await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await poll(async()=>await pane(p,'sv').inputValue()===external,'external source loaded');row.externalDomain=await poll(async()=>{const d=await wireDomain();return d&&d!==row.initialDomain?d:null},'external revision invalidated history')
       const writes=row.writes.length,drafts=row.drafts.length;await pane(p,'sv').click();await keys(p);await noWrites(writes,drafts,external);await assertText(p,external)
     }else if(c.kind==='restore-draft'){
       row.stage='explicit restore of durable draft creates new history boundary';await prepare(false,'sv');const count=row.writes.length;assert.equal(count,0)
       await p.locator('.breadcrumb .path-copy-button').focus();await p.keyboard.press('Alt+w')
       const keep=p.getByRole('dialog').getByRole('button',{name:'\u4fdd\u7559\u8349\u7a3f\u5e76\u5173\u95ed',exact:true});if(await keep.isVisible())await keep.click()
       await p.getByRole('dialog').waitFor({state:'hidden'});await openSearch(p,c.id);await setMode(p,'sv');await assertText(p,original)
       await btn(p,'\u67e5\u770b\u8349\u7a3f').click();const dlg=p.getByRole('dialog',{name:'\u6062\u590d\u8349\u7a3f',exact:true})
       await dlg.getByRole('group',{name:'\u8349\u7a3f\u5217\u8868'}).getByRole('button').first().click();await dlg.getByRole('button',{name:'\u6062\u590d\u5230\u7f16\u8f91\u533a',exact:true}).click()
       await dlg.waitFor({state:'hidden'});await ready(p);await assertText(p,changed);await setMode(p,'ir');await assertText(p,changed);assert.notEqual(await waitDomain(),row.initialDomain,'restore must not revive old history domain')
       await keyUndo(p);await settle();await assertText(p,changed);await keyRedo(p);await settle();await assertText(p,changed);await noWrites(count,null,original)
     }else if(c.kind==='rename'){
       row.stage='real UI rename, same physical document';await prepare(true,'sv')
       const rev=(await api()).baseRev,renamed=c.id+'-new.md',tree=p.locator('aside > .tree-body'),folder=tree.locator('[data-menu-folder="qa"]')
       if(await folder.getAttribute('aria-expanded')==='false')await folder.click()
       const target=tree.locator('button[data-menu-doc="'+id+'"]');await target.waitFor();await target.press('Shift+F10')
       await p.locator('.workspace-context').getByRole('menuitem',{name:'\u91cd\u547d\u540d',exact:true}).press('Enter')
       const panel=p.getByRole('dialog');await panel.waitFor();await panel.getByRole('textbox').fill(renamed);await panel.getByRole('textbox').press('Enter')
       await panel.waitFor({state:'hidden'});await poll(async()=> (await catalog(p)).some(d=>d.path===renamed&&d.docId===id),'renamed identity')
       file=path.join(notes,renamed);assert.equal((await api()).baseRev,rev,'same identity+bytes rename witness');await ready(p);await assertText(p,changed)
       // Same logical+physical identity, same accepted baseRev and lease: domain persists.
       assert.equal(await waitDomain(),row.initialDomain,'same-doc rename must preserve history domain')
       const count=row.writes.length;await keyUndo(p);await settle();row.renameUndo=await projection(p);await assertText(p,original,'sv')
       await keyRedo(p);await settle();await assertText(p,changed);await noWrites(count,null,changed)
       assert.equal(await fs.stat(path.join(notes,c.id+'.md')).catch(()=>null),null)
     }else if(c.kind==='native-field'){
       row.stage='host native search field owns undo';await prepare(true,'ir')
       const count=row.writes.length,drafts=row.drafts.length;await p.keyboard.press('Control+k');const input=p.getByRole('combobox').first();await input.waitFor()
       await input.fill('');await input.press('q');assert.equal(await input.inputValue(),'q')
       await p.keyboard.press('Control+z');assert.equal(await input.inputValue(),'');await p.keyboard.press('Control+y');assert.equal(await input.inputValue(),'q')
       await p.keyboard.press('Escape');await noWrites(count,drafts);await assertText(p,changed)
     }else if(c.kind==='native-field-frame'){
       row.stage='iframe native language field owns undo';await prepare(true,'wysiwyg');const count=row.writes.length,drafts=row.drafts.length
       const f=getFrame(p);await f.locator('.vditor-wysiwyg__preview code').first().click()
       await f.getByRole('button',{name:'\u4ee3\u7801\u8bed\u8a00',exact:true}).click();await f.getByRole('button',{name:'\u624b\u52a8\u8f93\u5165\u6807\u7b7e\u2026',exact:true}).click()
       const field=f.getByRole('textbox',{name:'\u624b\u52a8\u8f93\u5165\u4ee3\u7801\u8bed\u8a00',exact:true});await field.waitFor();const init=await field.inputValue()
       await field.press('End');await p.keyboard.press('q');assert.equal(await field.inputValue(),init+'q');await p.keyboard.press('Control+z');assert.equal(await field.inputValue(),init)
       await p.keyboard.press('Control+y');assert.equal(await field.inputValue(),init+'q');await p.keyboard.press('Control+z');assert.equal(await field.inputValue(),init)
       await p.keyboard.press('Escape');await noWrites(count,drafts);await assertText(p,changed,'wysiwyg');await setMode(p,'sv');assert.equal(await pane(p,'sv').inputValue(),changed)
     }else if(c.kind==='ime'){
       row.stage='history cannot consume live composition';await prepare(true,c.dest)
       const count=row.writes.length,drafts=row.drafts.length;await place(p,'TARGETq')
       const session=await ctx.newCDPSession(p)
       try{
         await session.send('Input.imeSetComposition',{text:'\u5019',selectionStart:1,selectionEnd:1});await session.send('Input.imeSetComposition',{text:'\u5019\u9009',selectionStart:2,selectionEnd:2})
         const tentative=await projection(p,c.dest);assert.match(JSON.stringify(tentative),/\u5019\u9009/)
         await p.keyboard.press('Control+z');const trace=await frame(p).evaluate(()=>window.qaHistoryBoundaries.events)
         assert(trace.some(e=>e.type==='compositionstart'&&e.trusted));const z=trace.filter(e=>e.type==='keydown'&&e.key==='z').at(-1);assert(z?.trusted)
         const active=await frame(p).evaluate(()=>window.qaHistoryBoundaries.composition);row.ime={activeAtKey:z.active,activeAfter:active,liveGateExercised:!!z.active&&active,trace}
         if(active){assert(z.active);assert.deepEqual(await projection(p,c.dest),tentative);await noWrites(count,drafts,changed);await session.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0})}
         else row.ime.nativeCompositionEndedBeforeCommand=true
         await settle();assert.equal(row.writes.length,count);await disk(changed)
       }finally{await session.detach()}
     }else if(c.kind==='old-domain-change'){
       row.stage='actual old-domain change replay after external revision';await prepare(true,'sv')
       const oldDomain=row.initialDomain,old=await api(),external=changed.replace('KEEP_AFTER','EXTERNAL_KEEP')
       await fs.writeFile(file,enc(external));await poll(async()=>{const d=await api();return d.baseRev!==old.baseRev&&d.text===external},'new external revision')
       persisted=external;await p.evaluate(()=>window.dispatchEvent(new Event('focus')));await poll(async()=>await pane(p,'sv').inputValue()===external,'external source');row.newDomain=await poll(async()=>{const d=await wireDomain();return d&&d!==oldDomain?d:null},'new history domain')
       const count=row.writes.length,drafts=row.drafts.length;await frame(p).evaluate(domain=>window.qaHistoryWire.repeat('change',null,domain),oldDomain);await noWrites(count,drafts,external);await assertText(p,external,'sv');assert.deepEqual((await api()).drafts,[]);assert.equal(await wireDomain(),row.newDomain)
     }else if(c.kind==='duplicate-receipt'){
       row.stage='real cross undo then duplicate request and receipt';await prepare(true,'sv');await keyUndo(p);await settle();await assertText(p,original,'sv')
       await poll(async()=> (await api()).drafts.some(d=>d.text===original),'durable cross-undo draft')
       const receipt=await p.evaluate(()=>window.qaHistoryWire.events.findLast(e=>e.type==='historyReceipt'&&e.accepted===true));assert(receipt,'real accepted history receipt')
       const count=row.writes.length,drafts=row.drafts.length;await p.evaluate(({requestId,domain})=>{window.qaHistoryWire.repeat('historyReceipt',requestId,domain);window.qaHistoryWire.repeat('historyReceipt',requestId,domain)},receipt)
       await frame(p).evaluate(({requestId,domain})=>window.qaHistoryWire.repeat('historyChange',requestId,domain),receipt)
       await noWrites(count,drafts,changed);await assertText(p,original,'sv');const acknowledgements=await p.evaluate(({requestId,domain})=>window.qaHistoryWire.events.filter(e=>!e.fault&&e.type==='historyReceipt'&&e.requestId===requestId&&e.domain===domain),receipt);row.duplicateAcknowledgements=acknowledgements;assert.equal(acknowledgements.filter(e=>e.accepted===true).length,1,'duplicate request was accepted twice');await keyRedo(p);await settle();await assertText(p,changed,'sv');await noWrites(count,null,changed)
       row.initialReceipt={requestId:receipt.requestId,domain:receipt.domain}
     }else if(c.kind==='lost-receipt-same-doc'){
       row.stage='accepted receipt lost; authoritative same-doc sync';await prepare(true,'sv');const initialWrites=row.writes.length
       await p.evaluate(()=>{window.qaHistoryWire.hold=true});const started=Date.now();await keyUndo(p)
       const receipt=await poll(()=>p.evaluate(()=>{const r=window.qaHistoryWire.held;return r?{requestId:r.data.requestId,domain:r.data.domain,accepted:r.data.accepted}:null}),'genuine accepted receipt retained');assert(receipt.accepted)
       const sync=await poll(()=>p.evaluate(({requestId,domain})=>window.qaHistoryWire.events.find(e=>!e.fault&&e.type==='historyReceipt'&&e.requestId===requestId&&e.domain===domain&&e.accepted===false&&e.reason==='sync'),receipt),'actual sync authority after lost ack')
       const sent=await frame(p).evaluate(({requestId,domain})=>window.qaHistoryWire.events.some(e=>!e.fault&&e.type==='historySync'&&e.requestId===requestId&&e.domain===domain),receipt);assert(sent,'must observe actual sandbox sync request')
       row.syncReceipt={receipt,sync,elapsedMs:Date.now()-started};assert.equal(sync.text,original);assert.equal(await mode(p),'sv');await poll(async()=>await pane(p,'sv').inputValue()===original,'authority displayed in current mode');await assertText(p,original,'sv');await poll(async()=> (await api()).drafts.some(d=>d.text===original),'durable authoritative undo draft')
       const drafts=row.drafts.length;await keyRedo(p);await noWrites(initialWrites,drafts,changed);await assertText(p,original,'sv')
       await p.evaluate(()=>window.qaHistoryWire.release());await noWrites(initialWrites,drafts,changed);await assertText(p,original,'sv');assert.equal(await mode(p),'sv')
       // Sync must not leave replay permanently busy: a new genuine edit and save succeed.
       await place(p,'TARGET');await p.keyboard.press('r');await settle();const replacement=original.replace('TARGET','TARGETr');await assertText(p,replacement,'sv');await save(p,replacement);await disk(replacement)
     }else if(c.kind==='late-receipt'){
       row.stage='actual accepted receipt held then other doc opens';await prepare(true,'sv')
       await p.evaluate(()=>{window.qaHistoryWire.hold=true});await keyUndo(p)
       const receipt=await poll(()=>p.evaluate(()=>{const r=window.qaHistoryWire.held;return r?{requestId:r.data.requestId,domain:r.data.domain,accepted:r.data.accepted}:null}),'genuine accepted held receipt');assert(receipt.accepted)
       const d=docs.find(e=>e.path==='Other.md');assert(d);await openSearch(p,'Other');await setMode(p,'sv');await assertText(p,source('Other'))
       assert.notEqual(await waitDomain(),receipt.domain);const count=row.writes.length,draftsOther=row.drafts.filter(w=>w.id===d.docId).length
       await p.evaluate(()=>window.qaHistoryWire.release());await settle();assert.equal(row.writes.length,count);assert.equal(row.drafts.filter(w=>w.id===d.docId).length,draftsOther);await assertText(p,source('Other'))
       assert.deepEqual(await fs.readFile(path.join(notes,'Other.md')),enc(source('Other')));await disk(changed);row.lateReceipt=receipt
     }else if(c.kind==='conflict'){
       row.stage='external conflict with local history and dirty draft';await prepare(false,'sv');assert.equal(row.writes.length,0)
       const external=original.replace('KEEP_AFTER','EXTERNAL_CONFLICT');await fs.writeFile(file,enc(external));await btn(p,'\u67e5\u770b\u5dee\u5f02').waitFor();persisted=external
       const count=row.writes.length;await pane(p,'sv').click();await p.keyboard.press('Control+z');await p.keyboard.press('Control+y');await noWrites(count,null,external)
       const info=await api();assert.equal(info.text,external);assert(info.drafts.some(d=>d.text===changed),'unresolved conflict must retain the durable local branch')
     }
     row.stage='done';row.pass=true;row.finalHash=sha(await fs.readFile(file));row.events=await frame(p).evaluate(()=>window.qaHistoryBoundaries.events);row.wire=await wireTrace()
   }catch(e){row.pass=false;row.failure=String(e.stack||e).slice(0,2200);try{row.diskHash=sha(await fs.readFile(file));row.observed=await projection(p);row.events=await frame(p).evaluate(()=>window.qaHistoryBoundaries.events);row.wire=await wireTrace()}catch{}}
   finally{for(const x of pages.reverse())await x.close();await publish();console.log(JSON.stringify({id:c.id,pass:row.pass,stage:row.stage,failure:row.failure}))}
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}finally{
 report.cleanup.pages=ctx?.pages().length??null;await ctx?.close();await browser?.close();await svc?.close()
 if(svc){const probe=net.createServer();await new Promise((r,j)=>probe.once('error',j).listen(Number(new URL(svc.origin).port),'127.0.0.1',r));await new Promise(r=>probe.close(r));report.cleanup.portReleased=true}
 if(path.dirname(path.resolve(tmp))===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('localmd-s5-boundaries-'))await fs.rm(tmp,{recursive:true,force:true,maxRetries:3})
 report.cleanup.fixtureRemoved=!(await fs.stat(tmp).catch(()=>null));await publish()
}
assert.equal(report.cases.length,selected.length)
const imeAll=report.cases.filter(c=>c.kind==='ime');if(imeAll.length===3)assert(imeAll.some(c=>c.ime?.liveGateExercised),'no actual key in live composition remained active; three native-ended controls do not prove live gate')
assert.ok(report.cases.every(c=>c.pass),JSON.stringify(report.cases.filter(c=>!c.pass).map(c=>[c.id,c.stage,c.failure])))
