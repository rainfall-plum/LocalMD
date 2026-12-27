// S6 release acceptance: physical size boundary and 100 real edit/mode rounds.
// Isolated Windows Chrome. --static checks fixture arithmetic without browser,
// server, disk fixtures, or dependencies beyond Node built-ins.
// Full acceptance: omit --case; --case selects exact named cases, comma list.
// --large-rich=1 additionally tries WYS/IR at BOTH <=8 MiB upper-bound cases.
// No benchmark percentile claim; sizes are physical bytes, not JS string units.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'

const opts=Object.fromEntries(process.argv.slice(2).map(x=>{
 const m=/^--(case|static|large-rich)(?:=(.+))?$/.exec(x);assert(m,'unknown argument '+x)
 return [m[1],m[2]??'1']
}))
assert(['1',undefined].includes(opts.static));assert(['1',undefined].includes(opts['large-rich']))
const M=1048576,limit=8*M
const modes=['sv','wysiwyg','ir']
const names={sv:'\u5206\u5c4f\u9884\u89c8',wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3'}
const rows=[{id:'2MiB',size:2*M,rich:true},{id:'8MiB-minus1',size:limit-1},
 {id:'8MiB-exact',size:limit},{id:'8MiB-plus1',size:limit+1,readonly:true},{id:'cycle100',size:8192,rounds:100}]
const selected=opts.case?.split(',')??rows.map(c=>c.id)
assert(selected.length&&new Set(selected).size===selected.length&&selected.every(id=>rows.some(c=>c.id===id)),'valid case ids: '+rows.map(c=>c.id).join(', '))
const cases=rows.filter(c=>selected.includes(c.id))
const hash=b=>createHash('sha256').update(b).digest('hex')
const encode=text=>Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const decode=buf=>new TextDecoder('utf-8',{fatal:true}).decode(buf).replace(/\r\n?/g,'\n')
const info=s=>({units:s.length,canonicalUtf8:Buffer.byteLength(s),physicalBytes:encode(s).length,physicalSha:hash(encode(s))})
const marker='TARGET\u{1f600}',tail='END UNIQUE TAIL'
function fixture(c){
 // Repeated plain Unicode paragraphs, no empty tasks, links, long syntax
 // markers or ambiguous source controls. One ASCII final byte beyond the
 // cap for the over-limit case; exact prefix is valid UTF-8 and CRLF.
 const start='# '+c.id+'\n\n'+marker+'A\n\n',end=tail+(c.readonly?'!':'')
 // Completed editable sources end in LF. For plus1, its excluded final byte
 // is an ASCII ! after a complete, identical-size prefix with no final LF.
 const ending=c.readonly?end:end+'\n'
 const phrase='\u6d4b\u8bd5\u6587\u5b57 alpha beta gamma delta epsilon '
 const block=phrase.repeat(c.rounds?8:106).trimEnd()+'\n\n'
 const overhead=encode(start+ending).length
 const blockBytes=Buffer.byteLength(block.replaceAll('\n','\r\n'))
 let left=c.size-overhead,n=Math.floor((left-10)/blockBytes)
 assert(n>=0);left-=n*blockBytes
 assert(left>4)
 const value=start+block.repeat(n)+'z'.repeat(left-4)+'\n\n'+ending
 const physical=encode(value)
 assert.equal(physical.length,c.size)
 assert.equal(decode(physical),value)
 assert.notEqual(value.length,physical.length,'UTF-16 units are not physical bytes')
 assert.deepEqual(physical.subarray(0,3),Buffer.from([0xef,0xbb,0xbf]))
 assert(value.includes(marker)&&physical.includes(Buffer.from('\r\n')))
 let preview
 if(c.readonly){preview=decode(physical.subarray(0,limit));assert.equal(preview,value.slice(0,-1));assert(preview.endsWith(tail)&&!preview.endsWith('!'))}
 else {const changed=value.replace(marker+'A',marker+'b');assert.notEqual(changed,value);assert.equal(encode(changed).length,c.size)}
 return {value,physical,preview}
}
if(opts.static){
 const results=cases.map(c=>{const f=fixture(c);return {id:c.id,...info(f.value),previewUnits:f.preview?.length,rounds:c.rounds??null}})
 console.log(JSON.stringify({staticOnly:true,definitions:rows.length,selected:results,limit,largeRich:!!opts['large-rich']},null,2))
 process.exit(0)
}
assert.equal(process.platform,'win32','this gate is Windows acceptance')
const {chromium}=await import('playwright')
const {loadConfig}=await import('../dist/server/config.js')
const {createServer}=await import('../dist/server/server.js')
const out=process.env.QA_EVIDENCE;assert(out?.toLowerCase().endsWith('.json'),'set QA_EVIDENCE to a NEW JSON file')
await(await fs.open(out,'wx')).close()
const report={commit:process.env.QA_COMMIT??'isolated',tree:process.env.QA_TREE??'unlabelled',
 harness:hash(await fs.readFile(new URL(import.meta.url))),editor:hash(await fs.readFile('dist/web/editor.html')),
 csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),environment:{platform:process.platform,release:os.release(),node:process.version,cpu:os.cpus()[0]?.model,viewport:[1360,850]},
 options:opts,limit,selected,cases:[],errors:[],external:[],method:'Real Windows Chrome. Plain Unicode BOM+CRLF fixture, fixed physical byte lengths. UI+API+disk verified; no direct product edits, no network outside own fixture service. 8MiB<= cap uses SV by default; optional large rich coverage is explicitly reported. 100 rounds use separate 8KiB fixture, not 100 8MiB renders. Individual elapsed times are not performance percentiles.'}
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const pause=ms=>new Promise(r=>setTimeout(r,ms))
const poll=async(fn,label,max=45000)=>{const end=Date.now()+max;do{const r=await fn();if(r)return r;await pause(70)}while(Date.now()<end);throw Error('timeout '+label)}
const portFree=port=>new Promise((yes,no)=>{const s=net.connect({host:'127.0.0.1',port});s.once('connect',()=>{s.destroy();yes(false)});s.once('error',e=>e.code==='ECONNREFUSED'?yes(true):no(e))})
for(const c of cases){
 const row={...c,checkedModes:[],stages:[],roundProof:[],history:[],writes:[],requests:[],cleanup:{},pass:false,stage:'setup'}
 report.cases.push(row);await publish()
 const {value:original,physical,preview}=fixture(c)
 row.original=info(original)
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s6-size-cycle-')),notes=path.join(root,'notes'),file=path.join(notes,c.id+'.md')
 let svc,browser,ctx,p,id,apiPath,port,mode='sv',persisted=original,mtime,approved=0
 const counts=()=>({content:row.requests.filter(r=>r.method==='PUT'&&r.path.endsWith('/content')).length,
 draft:row.requests.filter(r=>r.method==='PUT'&&r.path.includes('/drafts/')).length,
 acquire:row.requests.filter(r=>r.path.endsWith('/lease')&&r.action==='acquire').length})
 const disk=async()=>{const b=await fs.readFile(file);assert(b.equals(encode(persisted)),'physical source bytes changed: actual '+hash(b)+' expected '+hash(encode(persisted)))
 assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime,'unexpected physical mtime change');return hash(b)}
 const json=async url=>{const r=await p.request.get(svc.origin+url);try{assert.equal(r.status(),200,url);return await r.json()}finally{await r.dispose()}}
 const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor({timeout:120000})
 const frame=()=>p.frames().find(f=>f.url().includes('/editor.html'))
 const fl=()=>p.frameLocator('iframe.lmd-editor')
 const pane=()=>fl().locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
 const noImplicit=()=>assert.equal(counts().content,approved,'implicit original-content PUT')
 const projection=async s=>{
  if(mode==='sv'){assert(await pane().evaluate((el,s)=>el.value===s,s),'exact source textarea mismatch');return}
  const expected={heading:s.split('\n')[0].slice(2),paras:s.trimEnd().split('\n\n').slice(1)}
  // Compare entire simple projection. Only remove the witnessed IR heading
  // syntax span and zero-width placeholders, absent from authored fixture.
  const actual=await pane().evaluate(el=>{
   const h=el.querySelector(':scope > h1'),first=h?.firstChild
   const marker=first instanceof HTMLSpanElement&&first.getAttribute('data-type')==='heading-marker'&&first.classList.contains('vditor-ir__marker--heading')&&first.textContent==='# '
   return {heading:marker?h.textContent.slice(2):h?.textContent,paras:[...el.querySelectorAll(':scope > p')].map(n=>n.textContent.replaceAll('\u200b',''))}
  })
  assert.equal(actual.heading,expected.heading,'exact heading projection '+mode)
  assert.equal(actual.paras.length,expected.paras.length,'plain paragraph count '+mode)
  assert(actual.paras.every((t,i)=>t===expected.paras[i]),'exact paragraph content '+mode)
 }
 const activate=async dest=>{
  await fl().locator('html[data-mode='+dest+']').waitFor({state:'attached',timeout:120000});await ready();mode=dest
  await pane().waitFor({timeout:120000})
  await poll(()=>pane().evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly&&!e.disabled:e.isContentEditable),'real '+dest+' editable',120000)
  assert.equal(await fl().locator('#guard').isVisible(),false,'plain source unexpectedly guarded')
 }
 const change=async(dest,s)=>{
  const actual=await frame().evaluate(()=>document.documentElement.dataset.mode);assert.notEqual(actual,dest,'actual mode transition expected')
  const start=performance.now()
  await p.getByRole('button',{name:names[dest],exact:true}).click()
  await activate(dest)
  const readyMs=performance.now()-start
  const verify=performance.now();await projection(s);noImplicit()
  row.stages.push({label:'mode-switch',from:actual,to:dest,readyMs,verifyMs:performance.now()-verify})
  row.checkedModes.push(dest)
 }
 const target=s=>s.split('\n\n')[1]
 // Set only deterministic selection; actual trusted keyboard owns every edit.
 const place=async(s,replace=false)=>{
  const t=target(s),at=s.indexOf('\n\n'+t+'\n\n')+2;assert(at>1)
  if(mode==='sv'){
   await pane().click()
   await pane().evaluate((e,{at,len,replace})=>{e.setSelectionRange(at+len-(replace?1:0),at+len)}, {at,len:t.length,replace})
  }else{
   const par=pane().locator(':scope > p').first()
   await par.click()
   await par.evaluate((e,{t,replace})=>{
    const n=[...e.childNodes].find(n=>n instanceof Text&&n.data===t);if(!n)throw Error('expected authored plain target missing')
    getSelection().setBaseAndExtent(n,t.length-(replace?1:0),n,t.length)
   },{t,replace})
  }
 }
 const caret=async(s,replace=false)=>{
  const t=target(s),at=s.indexOf('\n\n'+t+'\n\n')+2;assert(at>1)
  const got=await pane().evaluate((e,{t,at})=>{
   if(e instanceof HTMLTextAreaElement)return {focused:document.activeElement===e,anchor:e.selectionStart,focus:e.selectionEnd,exact:e.value.slice(at,at+t.length)===t}
   const sel=getSelection(),par=e.querySelector(':scope > p')
   if(!sel||!par?.contains(sel.anchorNode)||!par.contains(sel.focusNode))return {focused:false,exact:false}
   const off=(node,num)=>{const r=document.createRange();r.selectNodeContents(par);r.setEnd(node,num);return r.toString().replaceAll('\u200b','').length}
   return {focused:document.activeElement===e,anchor:off(sel.anchorNode,sel.anchorOffset),focus:off(sel.focusNode,sel.focusOffset),exact:par.textContent.replaceAll('\u200b','')===t}
  },{t,at})
  const end=mode==='sv'?at+t.length:t.length
  assert(got.focused&&got.exact,'actual active editor caret');assert.equal(got.anchor,end-(replace?1:0));assert.equal(got.focus,end)
  return got.focus
 }
 const draft=async s=>poll(async()=>{
  const d=await json(apiPath);assert(d.text===persisted,'API baseline source mismatch');assert.equal(d.access,'edit');assert(!d.truncated)
  return s===persisted?d.drafts.length===0:d.drafts.length===1&&d.drafts[0].text===s
 },'exact durable draft',120000)
 const changed=async s=>poll(()=>frame().evaluate(s=>window.qaSizeCycle.source===s,s),'exact emitted canonical source',120000)
 const trusted=()=>frame().evaluate(()=>({keys:window.qaSizeCycle.keys,inputs:window.qaSizeCycle.inputs}))
 const edit=async(before,after,key,{replace=false}={})=>{
  await place(before,replace);await caret(before,replace)
  const baseline=await trusted(),start=performance.now();await p.keyboard.press(key);const keyWallMs=performance.now()-start
  await changed(after);const exactChangeMs=performance.now()-start
  const now=await trusted();assert.equal(now.keys,baseline.keys+1,'trusted real key');assert(now.inputs>baseline.inputs,'trusted native input')
  await projection(after);const pos=await caret(after)
  // Establish separate native groups before replay / next round.
  await pause(250);await draft(after);noImplicit();await disk()
  return {mode,key,keyWallMs,exactChangeMs,caret:pos,trusted:{key:now.keys-baseline.keys,input:now.inputs-baseline.inputs},...info(after)}
 }
 const save=async s=>{
  assert.notEqual(s,persisted)
  const prior=counts().content,start=performance.now()
  const [r]=await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===apiPath+'/content',{timeout:120000}),p.keyboard.press('Control+s')])
  assert.equal(r.status(),200);assert.equal(await r.finished(),null);assert(r.request().postDataJSON().text===s,'explicit save request source mismatch')
  approved++;persisted=s;const want=encode(s)
  await poll(async()=>want.equals(await fs.readFile(file)),'committed physical source',120000)
  mtime=(await fs.stat(file,{bigint:true})).mtimeNs;assert.equal(counts().content,prior+1);noImplicit()
  await draft(s);const diskSha=await disk();row.writes.push({status:r.status(),mode,wallMs:performance.now()-start,diskSha,mtimeNs:String(mtime),...info(s)})
 }
 const replay=async(dir,before,after,cross)=>{
  if(!await pane().evaluate(e=>document.activeElement===e))await place(before)
  await caret(before)
  const hBase=await p.evaluate(()=>window.qaSizeCycle.receipts),fBase=await frame().evaluate(()=>window.qaSizeCycle.requests)
  const start=performance.now();await p.keyboard.press(dir==='undo'?'Control+z':'Control+y')
  if(cross){
   const receipt=await poll(()=>p.evaluate(n=>window.qaSizeCycle.receipts>n?window.qaSizeCycle.receipt:null,hBase),'cross-mode host receipt',45000)
   assert.equal(await p.evaluate(()=>window.qaSizeCycle.receipts),hBase+1)
   const child=await frame().evaluate(()=>({n:window.qaSizeCycle.requests,r:window.qaSizeCycle.request}))
   assert.equal(child.n,fBase+1);assert.equal(child.r.requestId,receipt.requestId);assert.deepEqual(child.r.domain,receipt.domain)
   assert.equal(child.r.before,before);assert.equal(child.r.next,after);assert.equal(receipt.accepted,true);assert.equal(receipt.text,after)
   await p.evaluate(()=>{delete window.qaSizeCycle.receipt});await frame().evaluate(()=>{delete window.qaSizeCycle.request})
  }else await changed(after)
  await poll(()=>pane().evaluate(e=>document.activeElement===e),'replay focus')
  await projection(after);const pos=await caret(after);await draft(after);noImplicit();await disk()
  row.history.push({dir,cross,mode,caret:pos,wallMs:performance.now()-start,...info(after)})
 }
 try{
  await fs.mkdir(notes);await fs.writeFile(file,physical,{flag:'wx'})
  mtime=(await fs.stat(file,{bigint:true})).mtimeNs;row.original.mtimeNs=String(mtime);assert.equal((await fs.stat(file)).size,c.size)
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];cfg.ui.mode='sv';cfg.ui.maxFileMiB=8
  cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false
  Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
  Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450})
  const sock=net.createServer();await new Promise((resolve,reject)=>sock.once('error',reject).listen(0,'127.0.0.1',resolve))
  port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(port,17680);cfg.server.port=port
  svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-component-update','--disable-sync']})
  row.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1360,height:850}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
  await ctx.addInitScript(()=>{
   const q=window.qaSizeCycle={keys:0,inputs:0,requests:0,receipts:0}
   if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','false');localStorage.setItem('localmd.ui.startup','"blank"')}
   const post=MessagePort.prototype.postMessage
   MessagePort.prototype.postMessage=function(d,...rest){
    if(d?.type==='change')q.source=d.value
    if(d?.type==='historyChange'){q.requests++;q.request={requestId:d.requestId,domain:d.domain,before:d.before,next:d.next}}
    if(d?.type==='historyReceipt'){q.receipts++;q.receipt={requestId:d.requestId,domain:d.domain,accepted:d.accepted,text:d.text}}
    return Reflect.apply(post,this,[d,...rest])
   }
   addEventListener('keydown',e=>{if(e.isTrusted&&e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey)q.keys++},true)
   addEventListener('input',e=>{if(e.isTrusted)q.inputs++},true)
  })
  p=await ctx.newPage();p.setDefaultTimeout(120000)
  p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  p.on('request',r=>{
   const u=new URL(r.url());if(u.origin!==svc.origin||!u.pathname.startsWith('/api/docs/')||['GET','HEAD','OPTIONS'].includes(r.method()))return
   const data=r.postDataJSON();row.requests.push({method:r.method(),path:u.pathname,action:data?.action,sourceSha:typeof data?.text==='string'?hash(data.text):undefined})
  })
  row.stage='open';const start=performance.now()
  const [session]=await Promise.all([p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).origin===svc.origin&&new URL(r.url()).pathname==='/api/session',{timeout:120000}),p.goto(svc.ticket(),{timeout:120000})])
  assert.equal(session.status(),200,'real launch ticket session accepted');assert.equal(await session.finished(),null)
  await p.locator('.workspace-shell').waitFor({timeout:120000})
  const catalog=await json('/api/catalog');assert.equal(catalog.docs.length,1)
  const doc=catalog.docs.find(d=>d.path===c.id+'.md');assert(doc);id=doc.docId;apiPath='/api/docs/'+encodeURIComponent(id)
  if(new URL(p.url()).searchParams.get('doc')!==id)await p.goto(svc.origin+'/?doc='+encodeURIComponent(id),{timeout:120000})
  await p.waitForFunction(id=>new URL(location.href).searchParams.get('doc')===id,id)
  const snapshot=await json(apiPath)
  if(c.readonly){
   row.stage='over-limit preview'
   assert.equal(snapshot.truncated,true);assert.equal(snapshot.access,'read');assert(snapshot.text===preview,'API preview source mismatch')
   const raw=p.locator('.editing > .raw');await raw.waitFor()
   assert(await raw.evaluate((el,text)=>el.textContent===text,preview),'exact capped physical prefix after normalization')
   assert.equal(await p.locator('iframe.lmd-editor').count(),0)
   assert.equal(await p.locator('.document-bar .save-state').innerText(),'\u53ea\u8bfb')
   assert.equal(await p.getByRole('button',{name:'\u63a5\u7ba1\u7f16\u8f91',exact:true}).count(),0)
   for(const m of modes)assert.equal(await p.getByRole('button',{name:names[m],exact:true}).count(),0)
   row.stages.push({label:'readonly-open',wallMs:performance.now()-start,previewUnits:preview.length,previewHash:hash(preview)})
   await p.locator('.breadcrumb .path-copy-button').focus();await p.keyboard.press('q');await p.keyboard.press('Control+s');await pause(800)
   assert.deepEqual(counts(),{content:0,draft:0,acquire:0});assert.equal(row.requests.filter(r=>r.path.startsWith(apiPath)&&!r.path.endsWith('/lease')).length,0)
   assert((await json(apiPath)).text===preview,'preview source changed');await disk()
  }else{
   assert(!snapshot.truncated&&!snapshot.warning);assert.equal(snapshot.access,'edit');assert(snapshot.text===original,'exact editable baseline source mismatch')
   await activate('sv');row.checkedModes.push('sv');row.stages.push({label:'editable-open-SV',wallMs:performance.now()-start})
   await projection(original);assert.equal(counts().draft,0);noImplicit();await disk()
   let current=original
   if(c.rounds){
    // One genuine edit and one genuine distinct mode transition per round,
    // in the same page/session. Native & cross replay are additional actions.
    for(let i=1;i<=c.rounds;i++){
     row.stage='round-'+i;const before=current,key=String.fromCharCode(97+(i-1)%26),next=before.replace(target(before),target(before)+key)
     assert.notEqual(next,before)
     const proof=await edit(before,next,key)
     if(i===1){await replay('undo',next,before,false);await replay('redo',before,next,false)}
     const dest=modes[(modes.indexOf(mode)+1)%modes.length]
     await change(dest,next)
     await draft(next);await disk();noImplicit()
     if([10,50,100].includes(i)){await replay('undo',next,before,true);await replay('redo',before,next,true)}
     current=next;row.roundProof.push({round:i,edit:proof,to:dest,explicitSwitch:true})
     if([25,50,75,100].includes(i)){row.stage='save-'+i;if(!await pane().evaluate(e=>document.activeElement===e))await place(current);await save(current)}
     if(i%5===0||i===c.rounds)await publish()
    }
    assert.equal(row.roundProof.length,100);assert.equal(row.stages.filter(x=>x.label==='mode-switch').length,100)
    assert.equal(row.history.length,8);assert.equal(row.writes.length,4)
    row.verifiedEditRounds=100;row.verifiedRoundSwitches=100
   }else{
    // At 2 MiB exercise each rich mode; near the limit keep the default
    // workload SV. Large-rich is opt-in and must not be silently credited.
    if(c.rich||opts['large-rich']){
     for(const dest of ['wysiwyg','ir','sv'])await change(dest,current)
     row.largeRichChecked=true
    }else row.largeRichChecked=false
    noImplicit();assert.equal(counts().draft,0,'display-only operation generated draft')
    row.stage='same-physical-size edit';const next=current.replace(marker+'A',marker+'b')
    assert.equal(encode(next).length,c.size);row.singleEdit=await edit(current,next,'b',{replace:true})
    row.stage='same-physical-size save';await save(next);current=next
   }
   row.stage='reload';await p.reload({timeout:120000});await ready()
   if(await frame().evaluate(()=>document.documentElement.dataset.mode)!=='sv')await change('sv',current)
   else {await activate('sv');await projection(current)}
   assert((await json(apiPath)).text===current,'reload source differs');await draft(current);await disk();noImplicit()
  }
  row.stage='finished';row.final={diskSha:await disk(),counts:counts(),mtimeNs:String(mtime),physicalBytes:(await fs.stat(file)).size}
  row.pass=true
 }catch(e){row.error=String(e?.stack??e).slice(0,2400);row.pass=false}
 finally{
  try{await p?.close();await ctx?.close();row.cleanup.pages=ctx?.pages().length??0;await browser?.close();await svc?.close();if(port)row.cleanup.portReleased=await poll(()=>portFree(port),'own port closed',5000)
   const real=await fs.realpath(root)
   if(path.dirname(real)===await fs.realpath(os.tmpdir())&&path.basename(real).startsWith('localmd-s6-size-cycle-')){await fs.rm(real,{recursive:true,force:true,maxRetries:5});row.cleanup.fixtureRemoved=true}
   assert(row.cleanup.fixtureRemoved&&(!port||row.cleanup.portReleased),'owned fixture cleanup')
  }catch(e){row.cleanup.error=String(e);row.pass=false}
  await publish();console.log(JSON.stringify({id:c.id,pass:row.pass,stage:row.stage,error:row.error,rounds:row.roundProof.length,switches:row.stages.filter(x=>x.label==='mode-switch').length,checkedModes:[...new Set(row.checkedModes)],writes:row.writes.length,cleanup:row.cleanup}))
 }
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
assert.equal(report.cases.length,cases.length);assert(report.cases.every(c=>c.pass),'S6 size / 100-round release gate')
