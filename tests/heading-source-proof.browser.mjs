// Real app: reset duplicate titles only when source identity is provable.
// The edit is deliberately made through the actual split-source keyboard UI
// but reset, undo, redo and save are driven in each editor mode independently.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const L='L'.repeat(256),R='R'.repeat(256),labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const tail='\n\n### Keep {fixed}\n\n**Tail sentinel.**\n'
const ambiguous={before:L+'-old-left\n\n## Same\n\n'+R+'-old-right\n\nLeft B\n\n##### Same\n\nBody B'+tail,edited:L+'-new-left\n\n###### Same\n\n'+R+'-new-right\n\nLeft B\n\n# Same\n\nBody B'+tail,expected:[6,5,3],unmatched:1}
ambiguous.saved=ambiguous.edited.replace('\n# Same\n','\n##### Same\n')
const anchored={before:L+'-old-left\n\n## Same {unique}\n\n'+R+'-old-right\n\nLeft B\n\n##### Same\n\nBody B'+tail,edited:L+'-new-left\n\n###### Renamed {unique}\n\n'+R+'-new-right\n\nLeft B\n\n# Same\n\nBody B'+tail,expected:[2,5,3],unmatched:0}
anchored.saved=anchored.edited.replace('###### Renamed','## Renamed').replace('\n# Same\n','\n##### Same\n')
const cases=Object.keys(labels).flatMap(mode=>[{id:mode+'-ambiguous',mode,...ambiguous},{id:mode+'-anchored',mode,...anchored}]).filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(cases.length)
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-heading-proof-')),notes=path.join(tmp,'notes'),out=process.env.QA_EVIDENCE,report={cases:[],errors:[],external:[]};let svc,browser,ctx
try{
 await fs.mkdir(notes);for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.before))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680);svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1366,height:900}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else{window.qaHeadingProof=[];for(const type of ['keydown','paste','click'])window.addEventListener(type,e=>window.qaHeadingProof.push({type,key:e.key,trusted:e.isTrusted,target:e.target?.tagName}),true)}})
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return (await r.json()).docs});await boot.close()
 for(const c of cases){const row={id:c.id,stage:'open',puts:0,drafts:0,checks:[]};report.cases.push(row);const p=await ctx.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  try{
   const doc=docs.find(d=>d.path===c.id+'.md');assert(doc);const file=path.join(notes,doc.path),target=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content',draft=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/drafts/'
   const put=req=>req.method()==='PUT'&&req.url()===target;p.on('request',r=>{if(put(r))row.puts++;if(r.method()==='PUT'&&r.url().startsWith(draft))row.drafts++})
   const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(fr=>fr.url().includes('/editor.html')),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const pane=mode=>f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
   const mode=async m=>{await p.getByRole('button',{name:labels[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();await pane(m).waitFor()}
   const levels=async m=>m==='sv'?[...(await pane(m).inputValue()).matchAll(/^(#{1,6}) /gm)].map(x=>x[1].length):await pane(m).locator('h1,h2,h3,h4,h5,h6').evaluateAll(hs=>hs.map(h=>+h.tagName[1]))
   const until=async(fn,witness)=>{for(let i=0;i<100;i++){if(await fn())return;await p.waitForTimeout(50)}throw Error('timed out '+witness)}
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(id=>document.title===id,c.id);await ready();await mode('sv')
   row.stage='actual source edit';await p.evaluate(s=>navigator.clipboard.writeText(s),c.edited);await pane('sv').click();await p.keyboard.press('Control+a');assert.equal(await pane('sv').evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),c.before);await p.keyboard.press('Control+v');await until(async()=>await pane('sv').inputValue()===c.edited,'exact pasted source');assert.deepEqual(await fs.readFile(file),bytes(c.before));assert.equal(row.puts,0)
   row.beforeLevels=await levels('sv');assert.deepEqual(row.beforeLevels,[6,1,3]);if(c.mode!=='sv')await mode(c.mode)
   row.stage='heading reset';const surface=pane(c.mode)
   if(c.mode==='sv'){await surface.click();await surface.evaluate(e=>{const at=e.value.indexOf('# Same\n');if(at<0)throw Error('second heading');e.setSelectionRange(at+2,at+2)})}
   else await surface.locator('h1,h2,h3,h4,h5,h6').nth(1).click()
   await f.getByRole('button',{name:'\u5c55\u5f00\u6807\u9898\u7ea7\u522b\u83dc\u5355',exact:true}).click();const reset=f.locator('button[data-lmd-heading-action=reset]');await reset.waitFor();await reset.click()
   await until(async()=>((await levels(c.mode))[1]===5),'restore proved second title');row.afterLevels=await levels(c.mode)
   const tip='\u65e0\u6cd5\u786e\u8ba4\u539f\u7ea7\u522b\u7684\u6807\u9898\u4fdd\u7559\u73b0\u72b6';row.unmatchedShown=await f.getByText(new RegExp(tip)).first().isVisible();row.trace=await fr().evaluate(()=>window.qaHeadingProof)
   if(JSON.stringify(row.afterLevels)!==JSON.stringify(c.expected))row.checks.push('level of unproved title changed')
   if(row.unmatchedShown!==!!c.unmatched)row.checks.push('unconfirmed title warning missing or spurious')
   assert(row.trace.some(x=>x.type==='click'&&x.trusted),'actual heading toolbar click')
   row.stage='undo redo';await p.keyboard.press('Control+z');await until(async()=>JSON.stringify(await levels(c.mode))===JSON.stringify(row.beforeLevels),'undo reset levels');row.undo=await levels(c.mode)
   await p.keyboard.press('Control+y');await until(async()=>JSON.stringify(await levels(c.mode))===JSON.stringify(row.afterLevels),'redo reset levels');row.redo=await levels(c.mode)
   row.stage='strict original save';const [res]=await Promise.all([p.waitForResponse(r=>put(r.request()),{timeout:15000}),p.keyboard.press('Control+s')]);assert.ok(res.ok());assert.equal(await res.finished(),null);row.saved=res.request().postDataJSON()?.text;assert.deepEqual(await fs.readFile(file),bytes(row.saved));assert.equal(row.puts,1)
   if(row.saved!==c.saved)row.checks.push('original-file bytes differ from proven title-only reset');row.expected=c.saved
   row.stage='reopen';await p.reload();await ready();await mode('sv');row.reopened=await pane('sv').inputValue();assert.equal(row.reopened,row.saved);assert.deepEqual(await fs.readFile(file),bytes(row.saved));assert.equal(row.puts,1)
   assert.deepEqual(row.checks,[]);row.pass=true
  }catch(e){row.error=String(e.message).slice(0,1300)}finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));console.log(c.id,row.pass?'PASS':row.stage+' '+row.error)}
 }
}finally{await ctx?.close();await browser?.close();await svc?.close();const resolved=await fs.realpath(tmp);if(path.dirname(resolved)===await fs.realpath(os.tmpdir())&&path.basename(resolved).startsWith('localmd-heading-proof-'))await fs.rm(resolved,{recursive:true,force:true});if(out)await fs.writeFile(out,JSON.stringify(report,null,2))}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.ok(report.cases.every(c=>c.pass),'heading source proof browser')