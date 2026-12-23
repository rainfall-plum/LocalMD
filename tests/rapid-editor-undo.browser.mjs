// Windows/Linux Chromium regression for rapid undo and redo through the real isolated LocalMD server.
// Run from project root after the build: node tests/rapid-editor-undo.browser.mjs [all|rich|controls|edges|toolbar-rapid] [case IDs...]
// LOCALMD_STAGED_ROOT: optional dir with candidate editor.html and editor.sha256; other assets use dist/web.
// LOCALMD_QA_KEEP_EVIDENCE=1 leaves the disposable result.ndjson. No user documents or services are accessed.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import net from 'node:net';import {createRequire} from 'node:module';import {pathToFileURL} from 'node:url';
const repo=process.cwd(),req=createRequire(path.join(repo,'package.json')),{chromium}=req('playwright');
const rmTemp=async dir=>{if(path.resolve(path.dirname(dir))===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('LocalMD-fastUndo-QA-'))await fs.rm(dir,{recursive:true,force:true,maxRetries:5});};
const {createServer}=await import(pathToFileURL(path.join(repo,'dist/server/server.js'))),{loadConfig}=await import(pathToFileURL(path.join(repo,'dist/server/config.js')));
const work=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-fastUndo-QA-')),result=path.join(work,'result.ndjson');
const staged=process.env.LOCALMD_STAGED_ROOT;
if(staged){const candidate=path.resolve(staged);const dest=path.join(work,'dist/web');await fs.cp(path.join(repo,'dist/web'),dest,{recursive:true});for(const file of ['editor.html','editor.sha256'])await fs.copyFile(path.join(candidate,file),path.join(dest,file));process.chdir(work);}
const delay=ms=>new Promise(r=>setTimeout(r,ms));const emit=async r=>{console.log(JSON.stringify(r));await fs.appendFile(result,JSON.stringify(r)+'\n')};
const table=[],kind=process.argv[2]||'all';if(!['all','rich','controls','edges','toolbar-rapid'].includes(kind))throw Error('Unknown test group: '+kind);const add=(mode,reloaded,wait,folded,width,op='keyboard')=>table.push({id:'Q'+String(table.length+1).padStart(2,'0'),mode,reloaded,wait,folded,width,op});
if(kind==='all'||kind==='rich'){for(const mode of ['wysiwyg','ir'])for(const reloaded of [false,true])for(const wait of [0,45,150])for(const folded of [false,true])add(mode,reloaded,wait,folded,1440);for(const mode of ['wysiwyg','ir'])for(const folded of [false,true])add(mode,false,0,folded,390);}
if(kind==='all'||kind==='controls'){for(const wait of [0,45,150])for(const folded of [false,true])add('sv',false,wait,folded,1440);for(const mode of ['wysiwyg','ir','sv'])for(const folded of [false,true])add(mode,false,150,folded,1440,'toolbar');}
if(kind==='all'||kind==='edges'){for(const mode of ['wysiwyg','ir','sv']){add(mode,false,0,true,1440,'new-edit');add(mode,true,0,true,1440,'no-edits');add(mode,false,0,true,1440,'read-only');}add('wysiwyg',false,0,false,1440,'non-editor-input');}
if(kind==='toolbar-rapid')for(const mode of ['wysiwyg','ir','sv'])for(const folded of [false,true])add(mode,false,0,folded,1440,'toolbar-rapid');
const ch=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE,headless:true}:{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true});
const selected=process.argv.slice(3),queue=table.filter(p=>!selected.length||selected.includes(p.id)),rows=[];
await emit({work,chrome:ch.version(),kind,count:queue.length,staged:!!staged});
assert.equal(queue.length,selected.length||table.length,'unknown or repeated test case IDs');
const wf=async(p,expected)=>{let got;for(let i=0;i<120;i++){try{got=await fs.readFile(p,'utf8')}catch(e){if(!['EAGAIN','EBUSY','EACCES','EPERM','ENOENT'].includes(e.code))throw e;}if(got===expected)return true;await delay(90);}return false;};
async function sweep(){while(queue.length){const p=queue.shift(),r={...p},mark=String.fromCharCode(96)+'lmd:toggle'+String.fromCharCode(96);
const src='# '+p.id+'\n\n'+(p.folded?'- '+mark+' ParentBlob\n  - '+mark+' InnerBlob\n    - EditToken\n    - NestedNeighbor\n':'- ParentBlob\n  - InnerBlob\n    - EditToken\n    - NestedNeighbor\n')+'\nOutsideSibling.\n'+(p.op==='non-editor-input'?'\n'+String.fromCharCode(96).repeat(3)+'text\nKEEP BODY\n'+String.fromCharCode(96).repeat(3)+'\n':''), modified=src.replace('EditToken','EditTokenQ');
let svc,ctx;try{const notes=path.join(work,p.id),file=path.join(notes,p.id+'.md');await fs.mkdir(notes);await fs.writeFile(file,src);const cfg=loadConfig(path.join(repo,'localmd.example.yaml'));cfg.roots=[{id:'isolated',path:notes,access:p.op==='read-only'?'read':'edit'}];cfg.storage.stateDir=path.join(work,'state-'+p.id);cfg.storage.imageDir=path.join(work,'images-'+p.id);cfg.save.mode='manual';cfg.plantuml.enabled=false;
const s=net.createServer();await new Promise(ok=>s.listen(0,'127.0.0.1',ok));cfg.server.port=s.address().port;await new Promise(ok=>s.close(ok));svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port});
ctx=await ch.newContext({viewport:{width:p.width,height:p.width===390?844:900}});
await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,route=>route.abort());
const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(12000);page.setDefaultNavigationTimeout(22000);
await page.goto(svc.ticket());const f=page.frameLocator('iframe.lmd-editor'),ready=async()=>{await page.waitForFunction(title=>document.title===title,p.id);await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor();};const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'};
const mode=async m=>{if(!await f.locator('html[data-mode='+m+']').count())await page.getByRole('button',{name:names[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor();await ready();};
await ready();await mode(p.mode);if(p.reloaded){await page.reload();await ready();await mode(p.mode);}
const area=f.locator('textarea.vditor-sv:visible'),plane=f.locator('.vditor-'+p.mode+' > .vditor-reset:visible'),target=plane.getByText('EditToken',{exact:true}).last();
const sourceMode=p.mode==='sv';let base;
if(sourceMode){await area.waitFor();base=await area.inputValue();if(p.op!=='read-only')await area.evaluate(e=>{const i=e.value.indexOf('EditToken')+'EditToken'.length;e.focus();e.setSelectionRange(i,i);});}
else{await target.waitFor();if(p.folded){await f.getByRole('button',{name:'折叠：InnerBlob',exact:true}).click();assert.equal(await target.isVisible(),false);await f.getByRole('button',{name:'展开：InnerBlob',exact:true}).click();await target.waitFor();}
await target.click();await page.keyboard.press('End');base=await plane.innerText();}
const content=async()=>sourceMode?area.inputValue():plane.innerText(), tool=command=>f.locator('.vditor-toolbar [data-type='+command+']').first();
const rapidToolbar=p.op==='toolbar-rapid', mouseBox={};if(rapidToolbar)for(const command of ['undo','redo']){mouseBox[command]=await tool(command).boundingBox();assert.ok(mouseBox[command]);}
const hit=async command=>{const b=mouseBox[command];await page.mouse.click(b.x+b.width/2,b.y+b.height/2);};
await delay(175);
if(p.op==='read-only'){
 if(sourceMode)assert.ok(await area.isDisabled()||await area.getAttribute('readonly')!=null);
 else assert.equal(await plane.getAttribute('contenteditable'),'false');
 await page.keyboard.press('Q');await page.keyboard.press('Control+z');await page.keyboard.press('Control+y');await delay(250);
 assert.equal(await content(),base);assert.equal(await fs.readFile(file,'utf8'),src);r.pass=true;
}else if(p.op==='no-edits'){
 await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowRight');await page.keyboard.press('Control+z');await page.keyboard.press('Control+y');await delay(250);
 assert.equal(await content(),base);assert.equal(await fs.readFile(file,'utf8'),src);r.pass=true;
}else if(p.op==='new-edit'){
 const restored=async(expected,message)=>{
  let observed;for(let i=0;i<15;i++){observed=await content();if(observed===expected)return;await delay(20);}
  assert.equal(observed,expected,message);
 };
 const withQ=base.replace('EditToken','EditTokenQ'),withR=base.replace('EditToken','EditTokenR');
 await page.keyboard.press('Q');
 await page.keyboard.press('Control+z');await restored(base,'first rapid undo');await delay(120);
 await page.keyboard.press('Control+z');await delay(120);assert.equal(await content(),base,'no duplicate entry for the same edit');
 await page.keyboard.press('Control+y');await restored(withQ,'immediate redo');await delay(120);
 await page.keyboard.press('Control+z');await restored(base,'undo again before the new edit');await delay(120);
 await page.keyboard.press('R');
 await page.keyboard.press('Control+y');await delay(170);
 assert.equal(await content(),withR,'redo after a new pending edit must not restore the old branch');
 // Persist the actual replacement branch, then undo it and persist the original.
 // A keydown outside the editable surface is not proof of input into the target.
 const replacement=src.replace('EditToken','EditTokenR');
 await page.keyboard.press('Control+s');assert.ok(await wf(file,replacement),'new R branch was not saved to its exact Markdown position');r.branchSaved=true;
 await page.keyboard.press('Control+z');await restored(base,'new edit must be undoable');
 await page.keyboard.press('Control+s');assert.ok(await wf(file,src),'undo after branch save changed unrelated Markdown');
 await page.reload();await ready();await mode('sv');assert.equal(await area.inputValue(),src);r.branchReopened=true;r.pass=true;
}else if(p.op==='non-editor-input'){
 await f.locator('.vditor-wysiwyg__preview code').first().click();
 await f.getByRole('button',{name:'代码语言',exact:true}).click();
 await f.getByRole('button',{name:'手动输入标签…',exact:true}).click();
 const manual=f.getByRole('textbox',{name:'手动输入代码语言',exact:true});await manual.waitFor();
 const init=await manual.inputValue();await manual.press('End');await page.keyboard.press('Q');assert.equal(await manual.inputValue(),init+'Q');
 await page.keyboard.press('Control+z');assert.equal(await manual.inputValue(),init,'the input field must own its native undo');
 assert.equal(await fs.readFile(file,'utf8'),src);r.pass=true;
}else{
await page.keyboard.press('Q');if(p.wait)await delay(p.wait);
if(rapidToolbar)await hit('undo');else if(p.op==='toolbar')await tool('undo').click();else await page.keyboard.press('Control+z');
await delay(250);const undone=await content();r.undo=undone===base;r.originalUnaffected=await fs.readFile(file,'utf8')===src;
if(rapidToolbar)await hit('redo');else if(p.op==='toolbar')await tool('redo').click();else await page.keyboard.press('Control+y');
await delay(250);const afterRedo=await content();r.redo=afterRedo===base.replace('EditToken','EditTokenQ');
if(r.undo&&r.redo){await page.keyboard.press('Control+s');r.saved=await wf(file,modified);await page.reload();await ready();await mode('sv');r.reopened=await area.inputValue()===modified;}
r.errors=errors;r.pass=r.undo&&r.redo&&r.originalUnaffected&&r.saved&&r.reopened&&!errors.length;
if(!r.pass){r.undoExcerpt=undone.slice(0,175);r.redoExcerpt=afterRedo.slice(0,175);}}
assert.deepEqual(errors,[]);
}catch(e){r.error=e.message.replace(/#[-_a-zA-Z0-9]{27,}/g,'#[local]').slice(0,500);r.pass=false;}finally{await ctx?.close();await svc?.close();}rows.push(r);await emit(r);}}
try{await Promise.all(Array.from({length:Number(process.env.DEEP_FOLD_WORKERS||2)},sweep));}finally{await ch.close();process.chdir(repo);}
const by={};for(const row of rows){const key=[row.mode,row.op,row.wait].join(':');(by[key]??={total:0,undo:0,redo:0,pass:0}).total++;by[key].undo+=Number(!!row.undo);by[key].redo+=Number(!!row.redo);by[key].pass+=Number(!!row.pass);}
await emit({summary:{total:rows.length,passed:rows.filter(r=>r.pass).length,by}});
if(!process.env.LOCALMD_QA_KEEP_EVIDENCE)await rmTemp(work);
if(!process.env.LOCALMD_QA_ALLOW_FAILURE&&rows.some(r=>!r.pass))process.exitCode=1;
