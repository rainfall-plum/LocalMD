// Separate helper acceptance against real LocalMD Chrome, not a claim of
// integrated cross-mode undo/redo. Tab/paste/save/native Undo are actual app
// actions; the test invokes the standalone selection proof on the live panes.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const out=process.env.QA_EVIDENCE;assert(out);await(await fs.open(out,'wx')).close()
const bundle=(await build({stdin:{contents:`export {captureFenceSelectionWitness,restoreFenceSelectionWitness,proveFenceSelectionProjection} from './editor/history-selection-fence';export {captureSelectionWitness,restoreSelectionWitness,proveSelectionProjection} from './editor/history-selection';`,resolveDir:process.cwd()},bundle:true,format:'iife',globalName:'QAFence',write:false})).outputFiles[0].text+'\nglobalThis.qaFence=QAFence'
const labels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'},modes=Object.keys(labels),tick='`',f=tick.repeat(4),body='ALPHA 😀\nBRAVO line\n'
const documentFor=(a=body,b=body)=>'# Header\n\nIntro.\n\n'+f+'text\n'+a+f+'\n\nBetween.\n\n'+f+'text\n'+b+f+'\n\nTail.\n'
const original=documentFor(),bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const positive=modes.flatMap((from,i)=>modes.filter(to=>to!==from).map((to,j)=>({id:from+'-to-'+to,from,to,kind:(i+j)%2?'paste':'tab'})))
const all=[...positive,{id:'wysiwyg-negative',from:'wysiwyg',kind:'negative'},{id:'ir-negative',from:'ir',kind:'negative'}]
const cases=all.filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(cases.length)
const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-fence-witness-')),notes=path.join(tmp,'notes'),report={cases:[],errors:[],external:[],digest:(await fs.readFile('dist/web/editor.sha256','utf8')).trim()};let svc,browser
function spy(){if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','false');return}window.qaFencePaste=[];addEventListener('paste',e=>window.qaFencePaste.push({text:e.clipboardData?.getData('text/plain'),trusted:e.isTrusted}),true);let bridge;Object.defineProperty(window,'localLute',{configurable:true,get(){return bridge},set(decorate){bridge=(...args)=>{const lute=decorate(...args);window.qaFenceLute=lute;return lute}}})}
try{
 await fs.mkdir(notes);for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(original));const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yml');cfg.save.mode='manual';cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg';const tcp=net.createServer();cfg.server.port=await new Promise((ok,no)=>tcp.once('error',no).listen(0,'127.0.0.1',()=>ok(tcp.address().port)));await new Promise(ok=>tcp.close(ok));assert.notEqual(cfg.server.port,17680);svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port});browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version()
 const boot=await browser.newContext(),b=await boot.newPage();await b.goto(svc.ticket());await b.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await b.evaluate(async()=>(await(await fetch('/api/catalog')).json()).docs);await boot.close()
 for(const c of cases){
  const row={id:c.id,stage:'open',checks:[],puts:0,saves:[]};report.cases.push(row);const file=path.join(notes,c.id+'.md'),doc=docs.find(d=>d.path===c.id+'.md');assert(doc);const ctx=await browser.newContext({viewport:{width:1366,height:900}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin});await ctx.addInitScript({content:bundle});await ctx.addInitScript(spy);await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()});const p=await ctx.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message));const target=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content';p.on('request',r=>{if(r.method()==='PUT'&&r.url()===target)row.puts++})
  let mode=c.from;const frame=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html')),pane=()=>frame.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible'),group=i=>pane().locator(':scope > [data-type=code-block]').nth(i),code=i=>group(i).locator(':scope > '+(mode==='wysiwyg'?'.vditor-wysiwyg__pre':'.vditor-ir__marker--pre')+' > code')
  const choose=async m=>{mode=m;if(!await frame.locator('html[data-mode='+m+']').count())await p.getByRole('button',{name:labels[m],exact:true}).click();await frame.locator('html[data-mode='+m+']').waitFor();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await frame.locator('#editor:not(.locked)').waitFor();await pane().waitFor();await p.waitForTimeout(180)}
  const activate=async i=>{if(mode==='sv')return;if(!(await code(i).evaluate((e,m)=>m==='wysiwyg'?e.getClientRects().length>0:e.closest('[data-type=code-block]').classList.contains('vditor-ir__node--expand'),mode)))await group(i).locator(mode==='wysiwyg'?'.vditor-wysiwyg__preview code':'.vditor-ir__preview code').click();await code(i).waitFor({state:'visible'})}
  const place=async(src,txt,a,foc)=>{if(mode==='sv'){await pane().evaluate((e,[at,a,b])=>{e.focus();e.setSelectionRange(at+Math.min(a,b),at+Math.max(a,b),a>b?'backward':'forward')},[src.lastIndexOf(txt),a,foc]);return}await activate(1);await code(1).evaluate((e,[a,b])=>{const p=at=>{for(const n of e.childNodes){if(n.nodeType!==3)continue;if(at<=n.length)return [n,at];at-=n.length}throw Error('offset')};const [an,ao]=p(a),[fn,fo]=p(b);e.closest('.vditor-reset').focus();getSelection().setBaseAndExtent(an,ao,fn,fo)},[a,foc])}
  const witness=async src=>fr().evaluate(([m,s])=>{const p=document.querySelector(m==='sv'?'textarea.vditor-sv':'.vditor-'+m+'>.vditor-reset');return m==='sv'?qaFence.captureSelectionWitness(m,p,s):qaFence.captureFenceSelectionWitness(m,p,s)},[mode,src])
  const expectWitness=async(src,txt,a,b,stage)=>{const got=await witness(src),at=src.lastIndexOf(txt);assert.deepEqual(got,{kind:'source',mode,anchor:at+a,focus:at+b},stage);row.checks.push({stage,witness:got});return got}
  const save=async text=>{await p.waitForTimeout(240);const count=row.puts;const pending=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===target,{timeout:15000});const [r]=await Promise.all([pending,p.keyboard.press('Control+s')]);assert.equal(r.status(),200);assert.equal(await r.finished(),null);assert.equal(r.request().postDataJSON().text,text);assert.deepEqual(await fs.readFile(file),bytes(text));assert.equal(row.puts,count+1);row.saves.push({status:r.status(),text})}
  try{
   await p.goto(svc.ticket());await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(id=>document.title===id,c.id);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await choose(c.from)
   if(c.kind==='negative'){
    row.stage='non-source candidates'
    // Closed SOURCE PRE and painted preview can both carry a synthetic Range;
    // neither is an eligible live source selection. No projection mutated.
    // Use the actual fixture bytes in the page; no source reconstructed from DOM.
    await fr().evaluate(s=>window.qaFenceNegativeSource=s,original)
    const checked=await pane().evaluate((e,m)=>{const g=e.querySelectorAll(':scope > [data-type=code-block]')[1],pre=g.querySelector(m==='wysiwyg'?'.vditor-wysiwyg__pre code':'.vditor-ir__marker--pre code'),paint=g.querySelector(m==='wysiwyg'?'.vditor-wysiwyg__preview code':'.vditor-ir__preview code');const checks=[];for(const [label,q] of [['closed source',pre],['preview',paint]]){e.focus();const w=document.createTreeWalker(q,NodeFilter.SHOW_TEXT);getSelection().collapse(w.nextNode(),1);const before=e.innerHTML;const s=qaFence.captureFenceSelectionWitness(m,e,window.qaFenceNegativeSource,false);checks.push({label,kind:s.kind,unchanged:e.innerHTML===before})}return checks},mode)
    assert(checked.every(x=>x.kind==='unknown'&&x.unchanged));row.checks.push(...checked);await activate(1)
    for(const [label,off] of [['surrogate interior',body.indexOf('😀')+1],['close-start',body.length]]){await place(original,body,off,off);assert.equal((await witness(original)).kind,'unknown',label);row.checks.push({label,unknown:true})}
    await place(original,body,2,2)
    const probe=await fr().evaluate(([m,t])=>{const L=qaFenceLute,project=s=>()=>m==='wysiwyg'?L.Md2VditorDOM(s):L.Md2VditorIRDOM(s),api=qaFence,mark='`'.repeat(3),inner='TOKEN\n',samples=[
      ['valid same length',mark+'text\n'+inner+mark+'\n',true],['empty body',mark+'\n'+mark+'\n',false],['long closer',mark+'text\n'+inner+mark+'`\n',false],['indented opener','  '+mark+'text\n  '+inner+'  '+mark+'\n',false],['extra info',mark+'text other\n'+inner+mark+'\n',false],['space info',mark+' text\n'+inner+mark+'\n',false],['nested list','- Parent\n\n  '+mark+'text\n  '+inner+'  '+mark+'\n',false],['quote','> '+mark+'text\n> '+inner+'> '+mark+'\n',false],['mixed inline','**BOLD**\n\n'+mark+'text\n'+inner+mark+'\n',false],['special renderer',mark+'mermaid\n'+inner+mark+'\n',false],['tilde','~~~text\n'+inner+'~~~\n',m==='ir']];const results=samples.map(([label,s,expected])=>{const at=Math.max(0,s.indexOf('TOKEN'));const got=api.proveFenceSelectionProjection(m,s,{kind:'source',mode:'sv',anchor:at,focus:at},project(s));return {label,got,expected}})
    const pair=mark+'text\nFIRST\n'+mark+'\n\n'+mark+'text\nSECOND\n'+mark+'\n',w={kind:'source',mode:'sv',anchor:pair.indexOf('SECOND'),focus:pair.indexOf('SECOND')+2},mutate=fn=>()=>{const t=document.createElement('template');t.innerHTML=project(pair)();fn(t.content);return t.innerHTML},sourceClass=m==='wysiwyg'?'.vditor-wysiwyg__pre code':'.vditor-ir__marker--pre code',previewClass=m==='wysiwyg'?'.vditor-wysiwyg__preview code':'.vditor-ir__preview code'
    results.push({label:'whole preceding source block mismatch',got:api.proveFenceSelectionProjection(m,pair,w,mutate(t=>t.querySelector(sourceClass).textContent='WRONG\n')),expected:false},{label:'different fence order',got:api.proveFenceSelectionProjection(m,pair,w,mutate(t=>t.insertBefore(t.lastElementChild,t.firstElementChild))),expected:false},{label:'painted preview staleness never a source witness',got:api.proveFenceSelectionProjection(m,pair,w,mutate(t=>t.querySelector(previewClass).textContent='STALE')),expected:true},{label:'cross-fence selection',got:api.proveFenceSelectionProjection(m,pair,{...w,anchor:pair.indexOf('FIRST')},project(pair)),expected:false},{label:'failed parser returns unknown',got:api.proveFenceSelectionProjection(m,pair,w,()=>{throw Error('fixture')}),expected:false});return results},[mode,f]);assert(probe.every(x=>x.got===x.expected));row.checks.push(...probe)
    if(mode==='wysiwyg'){
     await code(1).click();const button=frame.getByRole('button',{name:'代码语言',exact:true});await button.waitFor();await button.click();await frame.getByRole('button',{name:'手动输入标签…',exact:true}).click();const inp=frame.getByRole('textbox',{name:'手动输入代码语言',exact:true});await inp.focus();const got=await fr().evaluate(s=>qaFence.captureFenceSelectionWitness('wysiwyg',document.querySelector('.vditor-wysiwyg>.vditor-reset'),s,false),original);assert.equal(got.kind,'unknown');row.checks.push({label:'native field',unknown:true})
    }
    assert.equal(row.puts,0);assert.deepEqual(await fs.readFile(file),bytes(original))
   }else{
    row.stage='source exact witness';const a=c.kind==='tab'?6:body.indexOf('BRAVO')+2,b=c.kind==='tab'?6:3;await place(original,body,a,b);await expectWitness(original,body,a,b,'before edit')
    const insert=c.kind==='tab'?'\t':'P\nQ',edited=body.slice(0,Math.min(a,b))+insert+body.slice(Math.max(a,b)),expected=documentFor(body,edited),caret=Math.min(a,b)+insert.length
    if(c.kind==='tab')await p.keyboard.press('Tab');else{await p.evaluate(v=>navigator.clipboard.writeText(v),insert);await p.keyboard.press('Control+v')}
    await p.waitForTimeout(250)
    if(mode==='sv'&&c.kind==='paste'){
     // S6 closes the previously recorded S4/S5 Windows CRLF caret gap.
     // Prove exact native UTF-16 placement, never tolerate the old +1.
     const actual=await pane().evaluate(e=>({value:e.value,start:e.selectionStart,end:e.selectionEnd,paste:window.qaFencePaste.at(-1)})),at=expected.lastIndexOf(edited),ideal=at+caret
     assert.equal(actual.value,expected);assert.equal(actual.start,actual.end);assert(actual.paste.trusted)
     assert.equal(actual.start,ideal);assert.equal(actual.paste.text.replace(/\r\n?/g,'\n'),insert)
     row.nativePasteCaret={ideal,actual:actual.start,delta:actual.start-ideal,paste:actual.paste}
     await expectWitness(expected,edited,caret,caret,'exact SV native paste witness')
    }else await expectWitness(expected,edited,caret,caret,'after actual '+c.kind)
    assert.equal(row.puts,0);await save(expected)
    row.stage='same-mode native undo redo';await p.keyboard.press('Control+z');await save(original);await p.keyboard.press('Control+y');await save(expected)
    row.stage='reverse actual source selection';const end=edited.indexOf('line')+2,start=1;await place(expected,edited,end,start);const selection=await expectWitness(expected,edited,end,start,'before mode switch')
    await choose(c.to);row.stage='exact target projection and native source activation'
    const result=await fr().evaluate(([m,s,w])=>{const el=document.querySelector(m==='sv'?'textarea.vditor-sv':'.vditor-'+m+'>.vditor-reset'),L=qaFenceLute,project=()=>m==='wysiwyg'?L.Md2VditorDOM(s):L.Md2VditorIRDOM(s),api=qaFence;const proved=m==='sv'?api.proveSelectionProjection(m,s,w):api.proveFenceSelectionProjection(m,s,w,project);const restored=proved&&(m==='sv'?api.restoreSelectionWitness(m,el,s,w):api.restoreFenceSelectionWitness(m,el,s,w));return {proved,restored,active:document.activeElement===el,source:m==='sv'?el.value.slice(el.selectionStart,el.selectionEnd):getSelection().toString(),codeIndex:m==='sv'?null:Array.from(el.querySelectorAll(':scope > [data-type=code-block]')).indexOf(getSelection().focusNode?.parentElement?.closest('[data-type=code-block]'))}},[mode,expected,selection])
    assert.equal(result.proved,true);assert.equal(result.restored,true);assert.equal(result.active,true);assert.equal(result.source,edited.slice(start,end));if(mode!=='sv')assert.equal(result.codeIndex,1);row.checks.push({stage:'target restored',...result});await p.waitForTimeout(180);await expectWitness(expected,edited,end,start,'target reverse direction after settle');assert.equal(row.puts,3)
    row.stage='real replacement after target restore';await p.evaluate(()=>navigator.clipboard.writeText('Z'));await p.keyboard.press('Control+v');const final=edited.slice(0,start)+'Z'+edited.slice(end);await save(documentFor(body,final));row.checks.push({stage:'correct duplicate block edited',final});assert.equal(row.puts,4)
   }
   row.pass=true
  }catch(e){row.error=String(e.message).slice(0,1000)}finally{await ctx.close();console.log(c.id,row.pass?'PASS':row.stage+' FAIL '+row.error);await fs.writeFile(out,JSON.stringify(report,null,2))}
 }
}finally{await browser?.close();await svc?.close();const dir=await fs.realpath(tmp);if(path.dirname(dir)===await fs.realpath(os.tmpdir())&&path.basename(dir).startsWith('LocalMD-fence-witness-'))await fs.rm(dir,{recursive:true,force:true,maxRetries:4});await fs.writeFile(out,JSON.stringify(report,null,2))}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.ok(report.cases.every(x=>x.pass),'fence selection witness failure')
