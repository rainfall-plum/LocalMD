// Count-only observation of the outline-cache candidate in the real LocalMD application.
// QA_EVIDENCE must be a new file. No clipboard, product changes or performance claims.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {build} from 'esbuild'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const out=process.env.QA_EVIDENCE;assert(out,'new QA_EVIDENCE path required');await(await fs.open(out,'wx')).close()
// Test-only oracle: the actual original full descriptor functions. This
// bundle is injected into the disposable browser, never the product build.
const oracleBundle=await build({
 stdin:{contents:"export {documentHeadings,headingTitle,explicitHeadingId} from './editor/document-anchors'",resolveDir:process.cwd(),loader:'ts'},
 bundle:true,write:false,format:'iife',globalName:'OutlineFullOracle',platform:'browser'
})
const tempRoot=await fs.realpath(os.tmpdir()),tmp=await fs.mkdtemp(path.join(tempRoot,'lmd-outline-owner-count-')),notes=path.join(tmp,'notes')
const rep={purpose:'candidate actual outline owner counts, not a latency benchmark',chrome:null,ports:null,cases:[],errors:[],external:[],contentWrites:[],cleanup:{}}
const sha=text=>createHash('sha256').update(text).digest('hex'),bytes=text=>Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const fixture=(count,target)=>{
 const head=i=>'QA H'+String(i).padStart(3,'0'),para=i=>'QA P'+String(i).padStart(3,'0')
 const payload='ordinary paragraph text ',fill=payload.repeat(Math.floor((target/count-100)/payload.length)).trimEnd()
 const blocks=Array.from({length:count},(_,i)=>'## '+head(i)+'\n\n'+para(i)+' '+fill)
 const slack=target-bytes(blocks.join('\n\n')+'\n').length
 assert(slack>0)
 // Avoid one pathological last line: distribute exact ASCII padding.
 for(let i=0;i<count;i++){const extra=Math.floor(slack/count)+(i<slack%count?1:0);if(extra)blocks[i]+=' '+'a'.repeat(extra-1)}
 const text=blocks.join('\n\n')+'\n';assert.equal(bytes(text).length,target)
 return {text,count,head,para}
}
const control=[
 '# QA control root {qa-root}',
 '[QA local anchor](#qa-first)',
 '## QA duplicate {qa-first}\n\nFirst paragraph.',
 '## QA duplicate {qa-second}\n\nSecond paragraph.',
 '## QA reference [caption][qa-ref]',
 '[qa-ref]: #qa-first',
 '> ### QA quoted heading\n>\n> Nested paragraph.',
 '- `lmd:toggle` QA folded\n\n  ### QA nested H {qa-nested}\n\n  Nested payload.',
 '```md\n# QA fence NOT heading\n```',
 '<!--\n# QA comment NOT heading\n-->',
 'QA Setext title\n---------------',
 '## QA final title'
].join('\n\n')+'\n'
const fixtures=new Map([['count-wysiwyg.md',fixture(128,128*1024)],['count-ir.md',fixture(384,384*1024)],['count-control.md',{text:control}]])
const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
// Optional deterministic regression: delay a genuine scheduled conditional GET.
let svc,browser,ctx,p,held
const listen=async()=>{const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));const n=s.address().port;await new Promise(r=>s.close(r));assert.notEqual(n,17680);return n}
const until=async(fn,label,ms=15000)=>{const end=Date.now()+ms;do{const x=await fn();if(x)return x;await new Promise(r=>setTimeout(r,40))}while(Date.now()<end);throw Error('Timed out '+label)}
const evidence=()=>fs.writeFile(out,JSON.stringify(rep,null,2))
try{
 await fs.mkdir(notes);for(const [name,entry] of fixtures){const file=path.join(notes,name);await fs.writeFile(file,bytes(entry.text));entry.mtime=(await fs.stat(file,{bigint:true})).mtimeNs}
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'outline-count-qa',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 Object.assign(cfg.lan,{enabled:false,host:'192.0.2.1',port:await listen(),sharesFile:path.join(tmp,'shares.yaml')})
 await fs.writeFile(cfg.lan.sharesFile,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n')
 cfg.server.port=await listen();assert.notEqual(cfg.server.port,cfg.lan.port);rep.ports={owner:cfg.server.port,disabledLan:cfg.lan.port}
 cfg.plantuml.enabled=cfg.logging.enabled=false;cfg.ui.mode='wysiwyg';cfg.save.mode='manual'
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 rep.runtime={editor:sha(await fs.readFile('dist/web/editor.html')),index:sha(await fs.readFile('dist/web/index.html'))}
 browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-sync']});rep.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'})
 await ctx.route('**/*',async route=>{const u=new URL(route.request().url());if(u.protocol==='http:'||u.protocol==='https:'){if(u.origin!==svc.origin){rep.external.push(u.origin);return route.abort('blockedbyclient')}
   if(held&&!held.seen&&route.request().method()==='GET'&&route.request().headers()['if-none-match']&&/^\/api\/docs\/[^/]+$/.test(u.pathname)){
    const during=held;during.seen=Date.now();during.url=u.href
    await new Promise(resolve=>{const timeout=setTimeout(resolve,8000);during.release=()=>{clearTimeout(timeout);resolve()}})
   }
  }return route.continue()})
 ctx.on('response',response=>{if(held?.url===response.url()&&response.request().headers()['if-none-match'])held.status=response.status()})
 await ctx.addInitScript({content:oracleBundle.outputFiles[0].text+'\n;globalThis.OutlineFullOracle=OutlineFullOracle;'})
 await ctx.addInitScript(()=>{
  const now=()=>performance.timeOrigin+performance.now()
  const rawPost=MessagePort.prototype.postMessage
  const qa=window.qaOutlineCount={frameToken:crypto.randomUUID(),phase:'boot',batches:[],errors:[],keys:[],history:[],changes:0,lastChange:null,mutations:{total:0,headings:[],other:0,paneChildren:0,unknown:0},overflow:false}
  MessagePort.prototype.postMessage=function(data,...rest){
   const result=rawPost.call(this,data,...rest)
   if(window===top&&data?.type==='state'&&data.history)qa.history.push({t:now(),domain:data.history.domain,seq:data.history.seq,editable:data.history.editable,outlineDuringRoutineCheck:data.outlineDuringRoutineCheck===true,mode:data.mode})
   if(window!==top&&data?.type==='change'&&typeof data.value==='string'){qa.changes++;qa.lastChange={t:now(),domain:data.domain,source:data.value}}
   return result
  }
  if(window===top)return
  const H='h1,h2,h3,h4,h5,h6',ID=':scope > .vditor-ir__marker[data-type=heading-id]',ignored='pre:not(.vditor-reset), [data-type^="html-"], .vditor-toc'
  const nativeOne=Element.prototype.querySelector,nativeAll=Element.prototype.querySelectorAll,nativeStringify=JSON.stringify
  const ids=new WeakMap();let sequence=0,batch=null,observer,oracleReading=false
  const token=node=>{let n=ids.get(node);if(!n){n=++sequence;ids.set(node,n)}return n}
  const scope=()=>{const root=document.getElementById('editor');const mode=document.documentElement.dataset.mode,reading=document.documentElement.dataset.reading==='yes';const selector=reading||mode==='sv'?'.vditor-preview > .vditor-reset':mode==='ir'?'.vditor-ir > .vditor-reset':'.vditor-wysiwyg > .vditor-reset';return {mode,reading,pane:root?nativeOne.call(root,selector):null}}
  const stack=()=>String(new Error().stack||'').split('\n').slice(2,10).map(line=>line.replace(/http:\/\/127\.0\.0\.1:\d+/g,'<loopback>')).join('\n')
  const topTuple=h=>{
   function visible(n){if(n instanceof Element&&n.matches('.vditor-ir__marker, wbr'))return '';if(n.nodeType===Node.TEXT_NODE)return n.textContent??'';return Array.from(n.childNodes,visible).join('')}
   const attr=h.getAttribute('data-id')??h.getAttribute('data-lmd-heading-id'),marker=nativeOne.call(h,ID)?.textContent?.trim()
   return [Number(h.tagName[1]),visible(h).replace(/\u200b/g,'').trim(),attr??(marker?.startsWith('{')&&marker.endsWith('}')?marker.slice(1,-1):'')]
  }
  // A documentHeadings scan opens a synchronous observation batch. Its
  // actual tuple-array JSON.stringify is unique to presentation.rebuild;
  // resolveHeading uses a different object-array path. Callsite stacks
  // and a separate genuine local-anchor control retain independent proof.
  Element.prototype.querySelectorAll=function(selector,...args){
   const result=nativeAll.call(this,selector,...args)
   if(selector===H&&!oracleReading)try{
    const {mode,reading,pane}=scope()
    if(this===pane){
     const headings=Array.from(result).filter(h=>!h.closest(ignored))
     if(qa.batches.length>=32||headings.length>512){qa.overflow=true;return result}
     const item={phase:qa.phase,mode,reading,pane:token(pane),t:now(),scanStack:stack(),nodes:headings.map(h=>({id:token(h),level:Number(h.tagName[1]),top:h.parentElement===pane})),markerCalls:0,markerNodes:[],markerStack:null,owner:'unclassified'}
     qa.batches.push(item);batch={item,headings,set:new Set(headings)}
     const owned=batch;queueMicrotask(()=>{if(batch===owned)batch=null})
    }
   }catch(e){qa.errors.push(String(e))}
   return result
  }
  Element.prototype.querySelector=function(selector,...args){
   const result=nativeOne.call(this,selector,...args)
   if(selector===ID&&batch&&!oracleReading)try{
    if(batch.set.has(this)){const item=batch.item;item.markerCalls++;if(item.markerNodes.length<1024)item.markerNodes.push(token(this));else qa.overflow=true;if(!item.markerStack)item.markerStack=stack()}
   }catch(e){qa.errors.push(String(e))}
   return result
  }
  JSON.stringify=function(value,...args){
   const result=nativeStringify.call(this,value,...args)
   if(batch&&!oracleReading)try{
    const {item,headings}=batch
    if(Array.isArray(value)&&value.length===headings.length&&value.every((row,i)=>Array.isArray(row)&&row.length===3&&row[0]===Number(headings[i].tagName[1])&&typeof row[1]==='string'&&typeof row[2]==='string')){
     if(value.some(row=>row[1].length+row[2].length>4096)){qa.overflow=true;return result}
     item.owner='outline-tuple-serialization';item.tuples=value.map(row=>[...row]);item.tupleStack=stack();item.end=now()
     // Same JS task, actual active pane and exact authored descriptor order.
     // Keep the independent direct-H check as well as the full original
     // functions, including folded/nested headings and explicit IDs.
     const active=scope().pane
     item.topOracle=headings.map((h,i)=>h.parentElement===active?nativeStringify(topTuple(h))===nativeStringify(value[i]):null)
     batch=null;oracleReading=true
     try{
      const full=window.OutlineFullOracle,actualHeads=full.documentHeadings(active)
      const fullTuples=actualHeads.map(h=>[Number(h.tagName[1]),full.headingTitle(h),full.explicitHeadingId(h)])
      item.oracle={count:actualHeads.length,sameNodes:headings.length===actualHeads.length&&headings.every((h,i)=>h===actualHeads[i]),sameTuples:nativeStringify(fullTuples)===nativeStringify(value)}
     }finally{oracleReading=false}
    }
   }catch(e){qa.errors.push(String(e))}
   return result
  }
  const record=records=>{
   const {pane}=scope();if(!pane)return
   const m=qa.mutations,changed=new Set(m.headings)
   for(const r of records){
    const el=r.target instanceof Element?r.target:r.target.parentElement
    if(!el||(!pane.contains(el)&&el!==pane))continue
    m.total++
    const h=el.closest(H);if(h&&pane.contains(h))changed.add(token(h));else m.other++
    if(el===pane&&r.type==='childList')m.paneChildren++
    if(r.type==='childList')for(const n of [...r.addedNodes,...r.removedNodes])if(n instanceof Element){
     if(n.matches(H))changed.add(token(n))
     else for(const h of nativeAll.call(n,H))changed.add(token(h))
    }
   }
   m.headings=[...changed]
  }
  addEventListener('DOMContentLoaded',()=>{const root=document.getElementById('editor');if(root){observer=new MutationObserver(record);observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','data-type','data-id','data-lmd-heading-id']})}}, {once:true})
  addEventListener('pagehide',()=>observer?.disconnect(),{once:true})
  addEventListener('keydown',e=>{if(e.isTrusted)qa.keys.push({t:now(),key:e.key,ctrl:e.ctrlKey,active:document.activeElement?.tagName,mode:scope().mode})},true)
  qa.begin=name=>{if(observer)record(observer.takeRecords());qa.phase=name;qa.batches=[];qa.keys=[];qa.mutations={total:0,headings:[],other:0,paneChildren:0,unknown:0};qa.overflow=false}
  qa.read=()=>{
   if(observer)record(observer.takeRecords())
   const {mode,reading,pane}=scope(),list=document.querySelector('#lmd-outline nav')
   return {frameToken:qa.frameToken,phase:qa.phase,mode,reading,pane:pane?token(pane):null,batches:qa.batches,errors:qa.errors,keys:qa.keys,mutations:qa.mutations,overflow:qa.overflow,changes:qa.changes,lastChange:qa.lastChange?{t:qa.lastChange.t,domain:qa.lastChange.domain,length:qa.lastChange.source.length}:null,rows:list?[...list.querySelectorAll('button')].map(b=>({title:b.textContent,level:Number(b.style.getPropertyValue('--level'))})):[]}
  }
 })
 const boot=await ctx.newPage();await boot.goto(svc.ticket());const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');return (await r.json()).docs});await boot.close()
 const actualFrame=()=>p.frames().find(f=>f.url().includes('/editor.html'))
 const frameRead=()=>actualFrame().evaluate(()=>window.qaOutlineCount.read())
 const hostRead=()=>p.evaluate(()=>window.qaOutlineCount.history)
 const waitFrame=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const mode=async m=>{if(await actualFrame().evaluate(()=>document.documentElement.dataset.mode)!==m)await p.getByRole('button',{name:names[m],exact:true}).click();await until(async()=>await actualFrame().evaluate(()=>document.documentElement.dataset.mode)===m,'mode '+m);await waitFrame()}
 const outline=async(label,count,afterTime=0)=>{
  const state=await until(async()=>{const s=await frameRead(),last=s.batches.filter(b=>b.owner==='outline-tuple-serialization'&&b.mode===s.mode&&b.reading===s.reading&&b.pane===s.pane&&b.end>=afterTime).at(-1);if(!last||!last.nodes.length||count!==undefined&&last.nodes.length!==count)return false
   const visible=last.tuples.map(([level,title])=>({title:title||'无标题',level}))
   if(JSON.stringify(s.rows)!==JSON.stringify(visible))return false
   return {s,last}
  },label+' completed actual outline')
  assert.deepEqual(state.s.errors,[]);assert.equal(state.s.overflow,false)
  for(const b of state.s.batches.filter(x=>x.owner==='outline-tuple-serialization')){
   assert.equal(b.markerCalls,b.markerNodes.length)
   assert.equal(new Set(b.markerNodes).size,b.markerNodes.length,'no repeated descriptor in one actual rebuild')
   assert(b.markerNodes.every(id=>b.nodes.some(n=>n.id===id)))
   if(b.mode==='sv'||b.reading)assert.deepEqual(b.markerNodes,b.nodes.map(n=>n.id),'preview/reader uses original full computation')
   assert(b.nodes.filter(n=>!n.top).every(n=>b.markerNodes.includes(n.id)),'nested headings use original descriptor')
   assert(b.topOracle.every(v=>v===true||v===null),'pure direct-H same-task oracle')
   assert.deepEqual(b.oracle,{count:b.nodes.length,sameNodes:true,sameTuples:true},'actual full same-task source-projection oracle')
   assert(b.scanStack&&b.tupleStack&&(!b.markerCalls||b.markerStack))
  }
  return state
 }
 const open=async(file,m)=>{
  const id=docs.find(d=>d.path===file)?.docId;assert(id);p=await ctx.newPage();p.setDefaultTimeout(10000);p.on('pageerror',e=>rep.errors.push(e.message));p.on('request',r=>{if(r.method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'))rep.contentWrites.push({file,sourceSHA:sha(r.postData()??'')})})
  await p.goto(svc.origin+'/?doc='+encodeURIComponent(id));await waitFrame();await mode(m);await until(async()=>{const last=(await hostRead()).at(-1);return last?.editable},'actual editable host')
  return id
 }
 const begin=async label=>{await actualFrame().evaluate(label=>window.qaOutlineCount.begin(label),label)}
 const phase=async(row,label,before,next,loc,insert,count)=>{
  const a=await outline(label+' before',count);const h0=(await hostRead()).at(-1);const child0=a.s.changes
  await loc.click()
  // A precise selection placement is allowed; all edits are trusted physical
  // browser keyboard events, never assignment to contenteditable/source.
  await loc.evaluate((el,at)=>{const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n;while((n=walk.nextNode())){if(n.parentElement?.closest('.vditor-ir__marker,wbr'))continue;const i=n.data.indexOf(at);if(i>=0){getSelection().collapse(n,i+at.length);return}}throw Error('unique source marker not in native text')},insert)
  const delayed=row.mode==='ir'&&label==='ordinary text mutation'
  if(delayed){
   held={};await until(()=>held.seen,'actual timer conditional read',17000)
   held.history=await until(async()=>{const state=(await hostRead()).at(-1);return state?.editable===false&&state?.outlineDuringRoutineCheck?state:false},'separate write denial from display-only access')
  }
  await begin(label);await p.keyboard.press('x')
  if(delayed)setTimeout(()=>held?.release?.(),1400)
  await until(async()=>await actualFrame().evaluate(({before,next})=>{const q=window.qaOutlineCount;return q.changes>before&&q.lastChange?.source===next},{before:child0,next}),'exact trusted canonical input')
  const h1=await until(async()=>{const h=(await hostRead()).at(-1);return h?.domain===h0.domain&&h.seq>h0.seq&&h.editable?h:false},'real host acceptance')
  const changedAt=await actualFrame().evaluate(()=>window.qaOutlineCount.lastChange.t)
  const after=await outline(label+' after',count,changedAt)
  assert(after.s.keys.some(k=>k.key==='x'))
  const priorIds=new Set(a.last.nodes.map(n=>n.id)),surviving=after.last.nodes.filter(n=>n.top&&priorIds.has(n.id)).length
  row.phases.push({label,beforeSHA:sha(before),afterSHA:sha(next),hostBefore:h0,hostAfter:h1,before:{frameToken:a.s.frameToken,pane:a.s.pane,nodes:a.last.nodes,tuples:a.last.tuples,oracle:a.last.oracle,batches:a.s.batches.filter(b=>b.owner==='outline-tuple-serialization'&&b.pane===a.s.pane&&b.mode===a.s.mode&&b.reading===a.s.reading)},after:after.s,samePane:after.s.pane===a.s.pane,survivingTopLevelHeadingNodes:surviving,scanMarkerCounts:after.s.batches.filter(x=>x.owner==='outline-tuple-serialization').map(x=>x.markerCalls)})
  assert.equal(after.s.frameToken,a.s.frameToken)
  // The frozen original baseline retained all top-level heading identities
  // for the paragraph edit and replaced exactly one heading for title input.
  // Require the same live pane and this actual owner to reuse only untouched H.
  assert.equal(after.s.pane,a.s.pane)
  if(delayed){
   await until(()=>held?.status===304,'an actual unchanged-file HTTP 304')
   row.routineRead={status:held.status,editable:held.history.editable,outlineOnly:held.history.outlineDuringRoutineCheck,domain:held.history.domain};held=undefined
  }
  const expected=label==='ordinary text mutation'?0:1
  assert.equal(surviving,count-expected)
  const passes=after.s.batches.filter(b=>b.owner==='outline-tuple-serialization')
  assert.equal(passes.reduce((sum,b)=>sum+b.markerCalls,0),expected,'actual owner miss count across this accepted edit')
 }
 for(const m of ['wysiwyg','ir']){
  const file='count-'+m+'.md',f=fixtures.get(file),row={file,mode:m,bytes:bytes(f.text).length,expectedHeadings:f.count,phases:[]};rep.cases.push(row)
  try{
   await open(file,m);const pane=p.frameLocator('iframe.lmd-editor').locator('.vditor-'+m+' > .vditor-reset:visible')
   let source=f.text;const pmark=f.para(3),hmark=f.head(4),pnext=source.replace(pmark,pmark+'x')
   await phase(row,'ordinary text mutation',source,pnext,pane.locator('p').filter({hasText:pmark}).first(),pmark,f.count);source=pnext
   const hnext=source.replace(hmark,hmark+'x')
   await phase(row,'one top-level heading mutation',source,hnext,pane.locator('h2').filter({hasText:hmark}).first(),hmark,f.count)
   row.pass=true
  }catch(e){row.pass=false;row.error=String(e.stack||e);try{row.lastFrame=await frameRead()}catch{}}finally{held?.release?.();held=undefined;await p?.close();p=undefined;await evidence()}
 }
 const ctrl={file:'count-control.md',phases:[]};rep.cases.push(ctrl)
 try{
  await open(ctrl.file,'sv');const initial=await outline('control preview');ctrl.phases.push({label:'preview full baseline: duplicate IDs, references, fold, quote, fence, comment, Setext',state:initial.s})
  const frame=p.frameLocator('iframe.lmd-editor')
  await begin('native local fragment control')
  const link=frame.locator('.vditor-preview a[href="#qa-first"]').filter({hasText:'QA local anchor'})
  await link.click()
  // The same selector may be called by resolveHeading, not rebuild. This
  // positive control proves the two paths have distinguishable evidence.
  const anchor=await until(async()=>{const s=await frameRead(),scans=s.batches.filter(b=>b.owner==='unclassified'&&b.markerCalls>0);return scans.length?{s,scans}:false},'actual local fragment resolution')
  assert(anchor.scans.every(b=>b.markerCalls===b.nodes.length));ctrl.phases.push({label:'separate actual anchor owner',state:anchor.s,outlineOwnerStack:initial.last.tupleStack,anchorOwnerStacks:anchor.scans.map(b=>({scan:b.scanStack,marker:b.markerStack}))})
  // Source mode reference-definition edit changes global meaning without
  // assuming a local grammar. Baseline full projection on the same source.
  const area=frame.locator('textarea.vditor-sv:visible'),needle='[qa-ref]: #qa-first'
  await area.click();await area.evaluate((e,s)=>{const at=e.value.indexOf(s);if(at<0)throw Error('reference definition absent');e.setSelectionRange(at+s.length,at+s.length)},needle)
  await begin('reference-definition edit in SV');await p.keyboard.press('x')
  const next=control.replace(needle,needle+'x')
  await until(async()=>await actualFrame().evaluate(s=>window.qaOutlineCount.lastChange?.source===s,next),'exact reference change')
  const reference=await outline('reference global fallback',undefined,await actualFrame().evaluate(()=>window.qaOutlineCount.lastChange.t));assert(reference.s.keys.some(k=>k.key==='x'));ctrl.phases.push({label:'reference-definition full baseline',sourceSHA:sha(next),state:reference.s})
  ctrl.pass=true
 }catch(e){ctrl.pass=false;ctrl.error=String(e.stack||e)}finally{await p?.close();p=undefined;await evidence()}
 for(const [name,entry] of fixtures){const file=path.join(notes,name);assert.deepEqual(await fs.readFile(file),bytes(entry.text));assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,entry.mtime)}
 assert.deepEqual(rep.external,[]);assert.deepEqual(rep.errors,[]);assert.deepEqual(rep.contentWrites,[])
 // Optional exact old production evidence from the same synthetic documents.
 // Compare all complete owner tuple vectors on the same actual source/mode;
 // node identities differ between browser instances and are not compared.
 if(process.env.QA_BASELINE_EVIDENCE){
  const baseline=JSON.parse(await fs.readFile(process.env.QA_BASELINE_EVIDENCE,'utf8'))
  assert(baseline.cases.every(c=>c.pass))
  for(const c of rep.cases){
   const old=baseline.cases.find(x=>x.file===c.file);assert(old)
   for(const f of c.phases){
    const prior=old.phases.find(x=>x.label===f.label);assert(prior)
    if(f.after){assert.equal(f.beforeSHA,prior.beforeSHA);assert.equal(f.afterSHA,prior.afterSHA);assert.deepEqual(f.before.tuples,prior.before.tuples);assert.deepEqual(f.after.batches.filter(b=>b.owner==='outline-tuple-serialization').at(-1).tuples,prior.after.batches.filter(b=>b.owner==='outline-tuple-serialization').at(-1).tuples)}
    else if(f.state){assert.deepEqual(f.state.batches.filter(b=>b.owner==='outline-tuple-serialization').map(b=>b.tuples),prior.state.batches.filter(b=>b.owner==='outline-tuple-serialization').map(b=>b.tuples))}
   }
  }
  rep.baselineTupleParity=true
 }
 assert(rep.cases.every(x=>x.pass),JSON.stringify(rep.cases.filter(x=>!x.pass).map(x=>[x.file,x.error])))
}finally{
 await p?.close().catch(()=>{});rep.cleanup.pages=ctx?.pages().length??0;await ctx?.close();await browser?.close();await svc?.close()
 if(rep.ports){for(const port of Object.values(rep.ports)){const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(port,'127.0.0.1',r));await new Promise(r=>s.close(r))}rep.cleanup.portsReleased=true}
 assert.equal(path.dirname(await fs.realpath(tmp)),tempRoot);assert(path.basename(tmp).startsWith('lmd-outline-owner-count-'));assert(!(await fs.lstat(tmp)).isSymbolicLink());await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});rep.cleanup.fixtureRemoved=!(await fs.stat(tmp).catch(()=>null));await evidence()
}
console.log(JSON.stringify({chrome:rep.chrome,caseCount:rep.cases.length,passed:rep.cases.filter(x=>x.pass).length,cleanup:rep.cleanup,headline:'Count-only; no timing or product speed claim'}))
