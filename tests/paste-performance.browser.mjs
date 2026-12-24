// Native clipboard regression across all three editor modes; optional --all stress matrix.
// Actual Chromium clipboard + Ctrl+V; no user files or system clipboard.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import net from 'node:net';import path from 'node:path';import {tmpdir} from 'node:os';import {createHash} from 'node:crypto';import {chromium} from 'playwright';import {parse} from 'yaml';import {loadConfig} from '../dist/server/config.js';import {createServer} from '../dist/server/server.js';
const root=await fs.mkdtemp(path.join(tmpdir(),'localmd-r07-')),notes=path.join(root,'notes'), out=process.env.LOCALMD_QA_EVIDENCE;
const tick=String.fromCharCode(96),fence=tick.repeat(3),sha=b=>createHash('sha256').update(b).digest('hex'),bom=s=>Buffer.from('\uFEFF'+s.replaceAll('\n','\r\n')),decode=b=>b.toString('utf8').replace(/^\uFEFF/,'').replaceAll('\r\n','\n');
const prefix='# Clipboard acceptance\n\nUPSTREAM_PROTECT stays exactly.\n\n',suffix='\n\n## Downstream protected\n\nDOWNSTREAM_PROTECT stays exactly.\n\nEND_OF_ORIGINAL\n',word='abcdefghijklmnopqrstuvwxyz0123456789 ';
const markers=Array.from({length:96},(_,i)=>'ROW_'+String(i).padStart(3,'0')),mdMarkers=Array.from({length:32},(_,i)=>'MDROW_'+String(i).padStart(2,'0'));
const largeDoc=Array.from({length:120},(_,i)=>'KEEP_PAGE_'+String(i).padStart(3,'0')+' '+word.repeat(20).trimEnd()).join('\n\n')+'\n\n';
const md=['# PASTE_HEADING','**PASTE_BOLD** and '+tick+'PASTE_INLINE'+tick+'.','- PASTE_LIST_A\n- PASTE_LIST_B','> PASTE_QUOTE',fence+'text\nPASTE_FENCE_LINE\n'+fence,'| PASTE_TAB_A | PASTE_TAB_B |\n| --- | --- |\n| CELL_A | CELL_B |','PASTE_END'].join('\n\n');
const defs=[
 {kind:'blank',text:'# PASTE_HEADING\n\n**PASTE_BOLD**\n\nPASTE_END',expect:['PASTE_HEADING','PASTE_BOLD','PASTE_END'],blank:true},
 {kind:'partial',text:'PASTE_BEGIN\nPASTE_MIDDLE\nPASTE_END',expect:['PASTE_BEGIN','PASTE_MIDDLE','PASTE_END','LEFT_KEEP','RIGHT_KEEP'],partial:true},
 {kind:'math-code',text:'# PASTE_HEADING\n\nInline $z^2$.\n\n$$\n\\frac{7}{3}\n$$\n\n'+fence+'js\nconst PASTE_JS = 17;\n'+fence+'\n\nPASTE_END',expect:['PASTE_HEADING','z^2','\\frac{7}{3}','PASTE_JS','PASTE_END'],math:true},

 {kind:'plain-single',text:'PASTE_BEGIN 中文 🧩 e\u0301 PASTE_END'},
 {kind:'plain-multi',text:'PASTE_BEGIN\nLine TWO 中文 🧩\n\nLine THREE\nPASTE_END',expect:['PASTE_BEGIN','Line TWO 中文 🧩','Line THREE','PASTE_END']},
 {kind:'markdown',text:md,expect:['PASTE_HEADING','PASTE_BOLD','PASTE_INLINE','PASTE_LIST_A','PASTE_LIST_B','PASTE_QUOTE','PASTE_FENCE_LINE','PASTE_TAB_A','PASTE_TAB_B','CELL_A','CELL_B','PASTE_END'],structures:true},
 {kind:'rich-html',text:'PASTE_RICH_START heavy emphasis and plain text.\nPASTE_END',html:'<p>PASTE_RICH_START <strong>heavy</strong> <em>emphasis</em> and plain text.</p><p>PASTE_END</p>',expect:['PASTE_RICH_START','heavy','emphasis','plain text','PASTE_END']},
 {kind:'sheet',text:'COLALPHA\tCOLBETA\nVALUEFIRST\tVALUESECOND',html:'<table><tr><td>COLALPHA</td><td>COLBETA</td></tr><tr><td>VALUEFIRST</td><td>VALUESECOND</td></tr></table>',expect:['COLALPHA','COLBETA','VALUEFIRST','VALUESECOND'],end:'VALUESECOND',table:true},
 {kind:'large-text',text:['PASTE_BEGIN',...markers.map(x=>x+' '+word.repeat(12).trimEnd()),'PASTE_END'].join('\n'),expect:['PASTE_BEGIN',...markers,'PASTE_END']},
 {kind:'large-md',text:['PASTE_BEGIN',...mdMarkers.map(x=>'### '+x+'\n\n'+word.repeat(10).trimEnd()),'PASTE_END'].join('\n\n'),expect:['PASTE_BEGIN',...mdMarkers,'PASTE_END'],largeStructure:true},
 {kind:'large-doc',text:'PASTE_BEGIN small ordinary edit PASTE_END',docTail:largeDoc},
];
const cases=[];for(const mode of ['wysiwyg','ir','sv'])for(const d of defs)if(mode!=='sv'||!(d.blank||d.partial||d.math))cases.push({...d,mode,id:mode+'-'+d.kind,source:prefix+(d.partial?'LEFT_KEEP PASTE_ANCHOR RIGHT_KEEP':'PASTE_ANCHOR')+'\n\n'+(d.docTail||'')+suffix.trimStart()});
const defaults=cases.filter(c=>['markdown','large-text','sheet','plain-single','blank','partial','math-code'].includes(c.kind)).map(c=>c.id),chosen=process.argv[2]==='--all'?[]:process.argv.length>2?process.argv.slice(2):defaults,run=cases.filter(c=>!chosen.length||chosen.includes(c.id));assert.equal(run.length,chosen.length||cases.length);
let service,browser,ctx;const report={commit:process.env.QA_COMMIT||null,editor:sha(await fs.readFile('dist/web/editor.html')),cases:[],external:[],errors:[],started:new Date().toISOString()};
const store=()=>out?fs.writeFile(out,JSON.stringify(report,null,2)):Promise.resolve(), count=(s,t)=>s.split(t).length-1;
try{
 await fs.mkdir(notes);for(const c of run)await fs.writeFile(path.join(notes,c.id+'.md'),bom(c.source));
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'));cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')});cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg';
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));report.port=cfg.server.port;
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port});
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),args:['--disable-background-networking','--disable-component-update','--disable-sync']});report.chrome=browser.version();
 const cdp=await browser.newBrowserCDPSession();assert.match((await cdp.send('Browser.getVersion')).userAgent,/HeadlessChrome/);await cdp.detach();
 ctx=await browser.newContext({viewport:{width:1440,height:900}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:service.origin});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.external.push(r.request().url());return r.abort()});
 for(const c of run){
  let p,stage='open';const rec={id:c.id,mode:c.mode,kind:c.kind,payloadBytes:Buffer.byteLength(c.text),sourceBytes:bom(c.source).length,puts:[]},file=path.join(notes,c.id+'.md');
  try{
   p=await ctx.newPage();p.setDefaultTimeout(9000);p.on('pageerror',e=>report.errors.push({id:c.id,msg:e.message}));p.on('response',r=>{if(r.request().method()==='PUT'&&r.url().endsWith('/content'))rec.puts.push(r.status())});
   await p.addInitScript(()=>{if(window===parent)return;addEventListener('paste',e=>{const q=window.QA;if(q){q.start=q.last=performance.now();q.trusted=e.isTrusted}},true);addEventListener('input',()=>{const q=window.QA;if(q&&q.start!==null&&q.input===null)q.input=performance.now()},true)});
   await p.goto(service.ticket());const f=()=>p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(x=>x.url().includes('/editor.html')),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),pane=m=>f().locator((m==='sv'?'.vditor-preview':'.vditor-'+m)+'>.vditor-reset:visible');
   const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'},mode=async m=>{await p.getByRole('button',{name:names[m],exact:true}).click();await f().locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()};
   await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md');await p.getByRole('option').filter({has:p.getByText(c.id+'.md',{exact:true})}).first().click();await p.waitForFunction(id=>document.title===id,c.id);await ready();await mode(c.mode);
   for(const scope of [p,f()]){const permit=scope.getByRole('button',{name:'允许转换',exact:true});if(await permit.isVisible())await permit.click()}
   stage='selection';
   if(c.mode==='sv'){const t=f().locator('textarea.vditor-sv:visible');await t.click();await t.press('Control+Home');for(let i=0;i<4;i++)await t.press('ArrowDown');await t.press('Home');await t.press('Shift+End');assert.equal(await t.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),'PASTE_ANCHOR')}
   else{
    const t=pane(c.mode).getByText('PASTE_ANCHOR',{exact:!c.partial}).first();await t.scrollIntoViewIfNeeded();const host=await p.locator('iframe.lmd-editor').boundingBox(),pts=await t.evaluate(e=>{const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let n;while(n=walker.nextNode()){const s=n.data.indexOf('PASTE_ANCHOR');if(s<0)continue;return [[s,.2],[s+11,.8]].map(([i,d])=>{const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);const b=r.getBoundingClientRect();return [b.x+b.width*d,b.y+b.height/2]})}throw Error('no visible glyph')});await p.mouse.move(host.x+pts[0][0],host.y+pts[0][1]);await p.mouse.down();try{await p.mouse.move(host.x+pts[1][0],host.y+pts[1][1],{steps:9})}finally{await p.mouse.up()}
    assert.equal(await frame().evaluate(()=>getSelection().toString()),'PASTE_ANCHOR')
   }
   let expectedUndo=bom(c.source)
   if(c.blank){
    await p.keyboard.press('Backspace');await p.waitForTimeout(300)
    await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok()),p.keyboard.press('Control+s')])
    expectedUndo=await fs.readFile(file)
    assert.ok(!decode(expectedUndo).includes('PASTE_ANCHOR'))
   }
   await frame().evaluate(m=>{
    const pane=document.querySelector(m==='sv'?'.vditor-preview>.vditor-reset':'.vditor-'+m+'>.vditor-reset');window.QA={start:null,input:null,last:null,mutations:0,tasks:[],trusted:false};
    addEventListener('paste',e=>{const q=window.QA;q.start=q.last=performance.now();q.trusted=e.isTrusted},true);addEventListener('input',()=>{const q=window.QA;if(q.start!==null&&q.input===null)q.input=performance.now()},true);
    new MutationObserver(list=>{const q=window.QA;if(q.start!==null){q.last=performance.now();q.mutations+=list.length}}).observe(pane,{childList:true,subtree:true,characterData:true});
    try{new PerformanceObserver(list=>{const q=window.QA;for(const t of list.getEntries())if(q.start!==null&&t.startTime+t.duration>=q.start)q.tasks.push(Math.round(t.duration))}).observe({type:'longtask',buffered:false})}catch{}
   },c.mode);
   if(c.html)await p.evaluate(async ({text,html})=>navigator.clipboard.write([new ClipboardItem({'text/plain':new Blob([text],{type:'text/plain'}),'text/html':new Blob([html],{type:'text/html'})})]),{text:c.text,html:c.html});else await p.evaluate(s=>navigator.clipboard.writeText(s),c.text);
   stage='paste';const start=performance.now();await p.keyboard.press('Control+v');rec.keyWallMs=Math.round(performance.now()-start);
   try{await frame().waitForFunction(({m,end})=>{const q=window.QA,el=document.querySelector(m==='sv'?'.vditor-preview>.vditor-reset':'.vditor-'+m+'>.vditor-reset');return q?.start!==null&&el?.textContent.includes(end)&&performance.now()-q.last>=180},{m:c.mode,end:c.end||'PASTE_END'},{timeout:14000,polling:100});rec.stable=true}catch(e){rec.renderTimeout=true}
   rec.stableWallMs=Math.round(performance.now()-start);rec.timing=await frame().evaluate(()=>{const q=window.QA;return {trusted:q.trusted,inputMs:q.input===null?null:Math.round(q.input-q.start),lastMutationMs:Math.round(q.last-q.start),mutations:q.mutations,longtasks:q.tasks}});assert.ok(rec.timing.trusted);
   rec.render=await pane(c.mode).evaluate(e=>({heading:[...e.querySelectorAll('h1,h2,h3')].some(n=>n.textContent.includes('PASTE_HEADING')),bold:[...e.querySelectorAll('strong,b')].some(n=>n.textContent.includes('PASTE_BOLD')),inline:[...e.querySelectorAll('code')].some(n=>n.textContent.includes('PASTE_INLINE')),list:[...e.querySelectorAll('li')].some(n=>n.textContent.includes('PASTE_LIST_A')),quote:[...e.querySelectorAll('blockquote')].some(n=>n.textContent.includes('PASTE_QUOTE')),fence:[...e.querySelectorAll('pre code')].some(n=>n.textContent.includes('PASTE_FENCE_LINE')),table:[...e.querySelectorAll('table')].some(n=>n.textContent.includes('PASTE_TAB_A')||n.textContent.includes('COLALPHA')),headingRows:[...e.querySelectorAll('h3')].filter(n=>n.textContent.includes('MDROW_')).length,tail:e.textContent.includes('END_OF_ORIGINAL'),before:e.textContent.includes('UPSTREAM_PROTECT'),length:e.textContent.length}));
   if(c.math){rec.math=await pane(c.mode).evaluate(e=>({frac:e.querySelectorAll('math mfrac').length,sup:e.querySelectorAll('math msup').length,code:!!Array.from(e.querySelectorAll('pre code')).find(n=>n.textContent.includes('PASTE_JS'))}));assert.ok(rec.math.frac&&rec.math.sup&&rec.math.code,'pasted math/code not rendered')};if(c.blank){assert.ok(rec.render.heading&&rec.render.bold,'blank paragraph failed Markdown render')};rec.structures=c.structures?Object.entries(rec.render).filter(([k])=>['heading','bold','inline','list','quote','fence','table'].includes(k)).every(([,v])=>v):null;rec.largeStructure=c.largeStructure?rec.render.headingRows===32:null;
   stage='save';const save=async()=>{await p.getByRole('button',{name:/^保存原文件/}).first().waitFor();await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok()),p.keyboard.press('Control+s')]);return fs.readFile(file)};
   const changed=await save(),v=decode(changed);rec.savedHead=v.slice(0,1500);rec.savedTail=v.slice(-500);rec.savedBytes=changed.length;rec.savedSHA=sha(changed);
   assert.ok(rec.stable,'render did not stabilize with final marker');assert.ok(rec.render.before&&rec.render.tail,'missing visible neighboring source');
   assert.deepEqual(changed.subarray(0,3),Buffer.from([239,187,191]));assert.ok(!/(^|[^\r])\n/.test(changed.toString('utf8')));assert.ok(v.startsWith(prefix)&&v.endsWith(suffix),'neighbor source changed');assert.equal(count(v,'PASTE_ANCHOR'),0);
   for(const s of c.expect||[c.text])assert.equal(count(v,s),1,'missing or duplicated '+s);
   // Pure text, canonical Markdown headings and formula/code must round trip
   // every authored byte, not merely their row markers. Table Markdown can
   // legitimately normalize separator alignment and is checked structurally.
   if(['plain-single','plain-multi','large-text','large-md','large-doc','math-code','blank'].includes(c.kind))
    assert.deepEqual(changed,bom(c.source.replace('PASTE_ANCHOR',()=>c.text)),'complete pasted source differs');
   if(c.docTail)assert.ok(v.includes(c.docTail));if(c.table)assert.ok(rec.render.table,'spreadsheet not rendered as table');
   stage='undo';await p.keyboard.press('Control+z');await p.waitForTimeout(240);assert.deepEqual(await save(),expectedUndo,'undo original bytes differ');
   stage='redo';await p.keyboard.press('Control+y');await p.waitForTimeout(240);assert.deepEqual(await save(),changed,'redo bytes differ');
   stage='reopen';await mode('sv');assert.equal(await f().locator('textarea.vditor-sv:visible').inputValue(),v);await p.reload();await ready();await mode('sv');assert.equal(await f().locator('textarea.vditor-sv:visible').inputValue(),v);assert.deepEqual(rec.puts,c.blank?[200,200,200,200]:[200,200,200]);{if(c.structures)assert.ok(rec.structures,'Markdown blocks were pasted as raw text');if(c.largeStructure)assert.ok(rec.largeStructure,'large Markdown headings not rendered')}rec.pass=true;
  }catch(e){rec.stage=stage;rec.error=e.message.slice(0,900);const b=await fs.readFile(file);rec.diskSHA=sha(b);rec.diskHead=decode(b).slice(0,1200);if(p)try{rec.last=await p.frames().find(f=>f.url().includes('/editor.html')).evaluate(()=>({body:document.body.innerText.slice(-500),q:window.QA,m:document.documentElement.dataset.mode,selected:getSelection()?.toString()}))}catch{}}
  finally{await p?.close().catch(()=>{});report.cases.push(rec);await store();console.log(JSON.stringify({id:rec.id,pass:rec.pass,stage:rec.stage,ms:rec.stableWallMs,rendered:rec.structures,large:rec.largeStructure,error:rec.error}))}
 }
}finally{await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await service?.close().catch(()=>{});report.finished=new Date().toISOString();await store();if(path.dirname(root)===tmpdir()&&path.basename(root).startsWith('localmd-r07-'))await fs.rm(root,{recursive:true,force:true})}
assert.equal(report.cases.length,run.length);assert.deepEqual(report.external,[]);assert.deepEqual(report.errors,[]);if(report.cases.some(c=>!c.pass))process.exitCode=1;
