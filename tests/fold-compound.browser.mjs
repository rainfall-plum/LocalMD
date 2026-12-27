// Real LocalMD+Chrome fold regression. All writes are to a disposable test root.
// From repository root, after npm run build: node tests/fold-compound.browser.mjs [all|matrix|ui]
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const repo=process.cwd();
const require=createRequire(path.join(repo,'package.json'));
const {chromium}=require('playwright');
const {loadConfig}=await import(pathToFileURL(path.join(repo,'dist/server/config.js')));
const {createServer}=await import(pathToFileURL(path.join(repo,'dist/server/server.js')));
const args=process.argv.slice(2), run=args[0]||'all';
if(!['all','matrix','ui'].includes(run))throw Error('Usage: node tests/fold-compound.browser.mjs [all|matrix|ui]');
const work=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-fold-matrix-'));
const dir=path.join(work,'fixtures'); await fs.mkdir(dir);
const Q=String.fromCharCode(96).repeat(3), M=String.fromCharCode(96)+'lmd:toggle'+String.fromCharCode(96), tail='尾标：不可混进折叠内容。';
const indent=(depth,s)=>s.split('\n').map(line=>line?'  '.repeat(depth)+line:'').join('\n');
const make=(id,depth,category)=> {
 const ui=category.startsWith('ui');
 const title='折叠矩阵 '+id;
 const headings=Array.from({length:depth},(_,i)=>indent(i,'- '+M+' '+id+' 层 '+(i+1)));
 const code=Q+'c\n// '+id+' 注释\nint count = 18;\n'+Q;
 const quote='> '+id+' 引用'+(category==='canonical'?'\n>':'\n>\n> '+id+' 引用下一段');
 const temp=category==='mixed'?'| 地点 | 数量 |\n| --- | ---: |\n| 北门 | 18 |\n\n- [X] 已核对\n- [ ] 未核对\n\n- 普通同级子项':'';
 const leaf=ui?'仅供转换的代码段\n\n仅供转换的引用段\n\n仍需保留的后段':(category==='quote-first'?[quote,code]:[code,quote]).concat(temp||[]).concat(id+' 可编辑段末尾').join('\n\n');
 const source=['# '+title,'',headings.join(category==='canonical'?'\n\n':'\n'),'',indent(depth,leaf),'','- 平级观察项','  - 此行不应隐藏','',''+tail,'','折叠外对照：普通引用文本',''].join('\n');
 return {id,depth,category,title,file:id+'.md',source};
};
const matrix=[['A01',1,'plain'],['A02',2,'plain'],['A03',3,'plain'],['A04',1,'mixed'],['A05',2,'mixed'],['A06',3,'mixed'],['A07',2,'quote-first'],['A08',3,'quote-first'],['B01',1,'canonical'],['B02',2,'canonical'],['B03',3,'canonical']].map(x=>make(...x));
const controls=[make('U12',1,'ui-code-first'),make('U22',2,'ui-code-first'),make('U32',3,'ui-code-first')];
const cases=run==='matrix'?matrix:run==='ui'?controls:[...matrix,...controls];
const records=[],errors=[],network=[],pageWrites=[];
const emit=(obj)=>console.log(JSON.stringify(obj));
// A transiently visible Markdown file is not the save's acknowledgement.
// Resolve the intended synthetic doc from the authenticated catalogue, then
// require the exact successful response before the FIRST disk read. No ENOENT
// retry, fallback or extra sleep; a missing or unequal saved file still fails.
async function saveExact(page,origin,file,expected){
  const catalog=await page.request.get(origin+'/api/catalog')
  let target
  try{
    assert.equal(catalog.status(),200)
    const matches=(await catalog.json()).docs.filter(d=>d.rootId==='fold-fixture'&&d.path===path.basename(file))
    assert.equal(matches.length,1,'one exact fold fixture document in live catalog')
    target='/api/docs/'+encodeURIComponent(matches[0].docId)+'/content'
  }finally{await catalog.dispose()}
  const requests=[]
  const watch=req=>{
    if(req.method()==='PUT'&&new URL(req.url()).pathname.endsWith('/content'))requests.push(req)
  }
  page.on('request',watch)
  try{
    const [res]=await Promise.all([
      page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===target),
      page.keyboard.press('Control+s')
    ])
    assert.equal(res.status(),200,'successful target save acknowledgement required')
    const payload=res.request().postDataJSON()
    assert.equal(payload.text,expected,'the requested original Markdown must match the intended source')
    assert.ok(typeof payload.requestId==='string'&&payload.requestId.length>0,'explicit save request ID')
    assert.equal(await res.finished(),null,'the acknowledged response body must finish')
    const result=await res.json()
    assert.ok(result.baseRev&&!result.pending,'confirmed disk revision; not pending or uncertain')
    assert.equal(requests.length,1,'exactly one original-content PUT')
    assert.equal(new URL(requests[0].url()).pathname,target)
    assert.equal(requests[0].postDataJSON().requestId,payload.requestId)
    const physical=await fs.readFile(file)
    assert.deepEqual(physical,Buffer.from(expected,'utf8'),'first acknowledged disk read must match exact original bytes')
    emit({saveReceipt:path.basename(file),target,requestId:payload.requestId,status:res.status(),baseRev:result.baseRev,bytes:physical.length,exact:true})
    return {exact:true}
  }finally{page.off('request',watch)}
}
let browser,service;
try{
 for(const c of cases)await fs.writeFile(path.join(dir,c.file),c.source);
 const stage=path.resolve(process.env.LOCALMD_STAGED_ROOT||repo);
 await fs.cp(path.join(stage,'dist/web'),path.join(work,'dist/web'),{recursive:true});
 const cfg=loadConfig(path.join(repo,'localmd.example.yaml'));
 cfg.roots=[{id:'fold-fixture',path:dir,access:'edit'}];cfg.storage.stateDir=path.join(work,'state');cfg.storage.imageDir=path.join(work,'images');cfg.save.mode='manual';cfg.plantuml.enabled=false;
 const tester=net.createServer();await new Promise((ok,bad)=>tester.once('error',bad).listen(0,'127.0.0.1',ok));cfg.server.port=tester.address().port;await new Promise(ok=>tester.close(ok));
 process.chdir(work);service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port});
 browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE,headless:true}:{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true});
 const desktop={width:1280,height:800},narrow={width:390,height:844};
 const context=await browser.newContext({viewport:desktop,permissions:['clipboard-read','clipboard-write']});
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{network.push(r.request().url());return r.abort()});
 const page=await context.newPage();page.setDefaultTimeout(4500);page.on('pageerror',x=>errors.push(x.message));
 page.on('request',r=>{if(r.method()!=='GET'&&/draft|save/.test(r.url())||r.method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'))pageWrites.push([r.method(),new URL(r.url()).pathname]);});
 await page.goto(service.ticket());const f=page.frameLocator('iframe.lmd-editor');
 const btn=(n)=>f.getByRole('button',{name:n,exact:true});
 const area=f.locator('textarea.vditor-sv'); const plane={
  wysiwyg:'.vditor-wysiwyg > .vditor-reset',ir:'.vditor-ir > .vditor-reset',sv:'.vditor-preview > .vditor-reset',reader:'.vditor-preview > .vditor-reset'
 };
 const names={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'};
 const rich=()=>f.locator(plane.wysiwyg);
 async function change(mode) {
  if(mode==='reader'){await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await f.locator('html[data-reading=yes]').waitFor();}
  else{const exit=page.getByRole('button',{name:'退出阅读模式',exact:true});if(await exit.isVisible())await exit.click();await page.getByRole('button',{name:names[mode],exact:true}).click();await f.locator('html[data-mode='+mode+']').waitFor();}
  await f.locator(plane[mode]+':visible').waitFor();
  await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor();
 }
 async function choose(c){
  await page.keyboard.press('Control+k');
  const search=page.getByRole('combobox',{name:'搜索文件'});await search.fill(c.file);await page.getByRole('option').filter({hasText:c.file}).first().click();
  await f.getByRole('heading',{name:c.title,exact:true}).first().waitFor({state:'attached'});
  await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor();
 }
 async function place(target,needle, select=false) {
  await target.evaluate((e,[needle,select])=>{
    const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let n;
    while(n=w.nextNode()){const i=n.data.indexOf(needle);if(i<0)continue;
      (n.parentElement.closest('[contenteditable=true]')||e.closest('[contenteditable=true]'))?.focus();
      const r=document.createRange();r.setStart(n,select?i:i+needle.length);r.setEnd(n,i+needle.length);const s=getSelection();s.removeAllRanges();s.addRange(r);return;
    }throw Error('Missing text '+needle);
  },[needle,select]);
 }
 async function operation(name, fn, record){
  try{const value=await fn();record[name]=value===undefined?true:value;}catch(e){record[name]={fail:e.message.slice(0,360),stack:String(e.stack)};}
  return record[name];
 }
 async function inspect(c,mode,view){
   const p=f.locator(plane[mode]+':visible');
   const outer=btn('折叠：'+c.id+' 层 1'),collapsed=btn('展开：'+c.id+' 层 1');
   if(await collapsed.isVisible())await collapsed.click();await outer.waitFor();
   await p.getByText(tail,{exact:true}).first().waitFor({state:'visible'});
   const leaf=p.locator('li[data-lmd-fold]').last();
   const m=await leaf.evaluate((e,id)=>{
     const direct=(s)=>Array.from(e.children).filter(a=>a.matches(s));
     const code=direct('pre,div[data-type=code-block]');const quote=direct('blockquote'); const tables=direct('table');
     const x=(el)=>Math.round(el.getBoundingClientRect().x*100)/100;
     const body=direct('p,h1,h2,h3,h4,h5,h6')[0]||null;
     return {actualCode:code.length,actualQuote:quote.length,tables:tables.length,taskRows:e.querySelectorAll('[data-type=task-list-item],input[type=checkbox]').length, align:body?[x(body),...code.map(x),...quote.map(x),...tables.map(x)]:[],bodyHorizontalScroll:document.documentElement.scrollWidth>innerWidth+2};
   },c.id);
   if(m.actualCode!==1||m.actualQuote!==1)throw Error('Unexpected direct children '+JSON.stringify(m));
   if(c.category==='mixed'){assert.equal(m.tables,1);assert.equal(m.taskRows,2);}
   assert.ok(m.align.every(x=>Math.abs(x-m.align[0])<=1),'compound body misalignment '+JSON.stringify(m.align));
   assert.equal(m.bodyHorizontalScroll,false);
   const guard=await f.locator('#guard').isVisible();
   if(guard) m.guard=(await f.locator('#guard pre').textContent())?.slice(0,330);
   if(await outer.isVisible()){await outer.press('Enter');await collapsed.waitFor();assert.equal(await leaf.locator('blockquote').first().isVisible(),false);assert(await p.getByText(tail,{exact:true}).first().isVisible());await collapsed.press('Space');await outer.waitFor();}
   if(mode==='wysiwyg'||mode==='ir')assert.equal(guard,c.category!=='canonical','source protection must distinguish canonical and noncanonical forms');
   m.width=(await outer.boundingBox())?.width;
   assert.equal(m.width,28,'disclosure has a 28 CSS px target');
   if(mode==='sv'){m.exactSource=await area.inputValue()===c.source;assert.equal(m.exactSource,true);}
   return m;
 }
 for(const [i,c] of cases.entries()){
  const item={case:c.id,depth:c.depth,category:c.category,chrome:browser.version(),results:{}};const a=item.results;records.push(item);
  await page.setViewportSize(desktop);
  await change('wysiwyg');await choose(c);
  if(!c.category.startsWith('ui')){
   const beforeWrites=pageWrites.length;
   for(const [view,viewport] of [['desktop',desktop],['narrow',narrow]]) {
    await page.setViewportSize(viewport);
    for(const mode of ['wysiwyg','ir','sv','reader'])await operation(view+'_'+mode,async()=>{await change(mode);return inspect(c,mode,view);},a);
   }
   assert.equal(pageWrites.length,beforeWrites,'view-only scenario must not write or draft');
   assert.equal(await fs.readFile(path.join(dir,c.file),'utf8'),c.source);

  } else {
   const toolCode=f.locator('.vditor-toolbar [data-type=code]'), toolQuote=f.locator('.vditor-toolbar [data-type=quote]');


   const scope=rich().locator('li[data-lmd-fold]').last();
   const needle='仅供转换的引用段';
   const codetext='仅供转换的代码段';
   const snapshot=async()=>({
     foldHTML:(await scope.evaluate(e=>e.outerHTML)).slice(0,2800),
     quoteClicked:await toolQuote.getAttribute('class'),
     visibleCodes:await scope.locator('pre:visible').count(),
     visibleQuotes:await scope.locator('blockquote:visible').count()
   });
   const placeUI=async(p,select=false)=>{await p.click();if(select){await page.keyboard.press('Home');await page.keyboard.press('Shift+End');}await page.waitForTimeout(220);};
   const codeUI=async()=>{await placeUI(scope.getByText(codetext,{exact:true}),true);await toolCode.click();await page.waitForTimeout(450);return snapshot()};
   const quoteUI=async()=>{await placeUI(scope.getByText(needle,{exact:true}));a.quoteBeforeClass=await toolQuote.getAttribute('class');await toolQuote.click();await page.waitForTimeout(450);return snapshot()};
   await operation('code_first_real_pointer',codeUI,a);
   await operation('quote_after_code_real_pointer',quoteUI,a);
   await operation('top_level_control',async()=>{
      await placeUI(rich().getByText('折叠外对照：普通引用文本',{exact:true}));
      const beforeClass=await toolQuote.getAttribute('class');await toolQuote.click();await page.waitForTimeout(350);return {beforeClass,afterClass:await toolQuote.getAttribute('class'),quoteCount:await rich().locator('blockquote').count()};
   },a);
   const file=path.join(dir,c.file);
   const indentBy='  '.repeat(c.depth);
   const expected=c.source.replace(indentBy+needle,[indentBy+'> '+needle,indentBy+'>'].join('\n'))
     .replace(indentBy+codetext,[indentBy+Q,indentBy+codetext,indentBy+Q].join('\n'))
     .replace('折叠外对照：普通引用文本','> 折叠外对照：普通引用文本');
   await operation('wysiwyg_save',async()=>{
      const disk=await saveExact(page,service.origin,file,expected);
      await change('sv');const actual=await area.inputValue();
      const part=actual.split('\n').find(x=>x.includes(needle));
      const saved=await fs.readFile(file,'utf8');
      return {disk,actual,matchSavedToActual:saved===actual,insideQuote:part===indentBy+'> '+needle,insideCode:actual.includes(indentBy+Q+'\n'+indentBy+codetext+'\n'+indentBy+Q),controlSource:actual.includes('\n> 折叠外对照'),unchangedTail:actual.includes(tail)};
   },a);
   await operation('reopen_persisted',async()=>{
      const exact=await fs.readFile(file,'utf8');await page.reload();await change('sv');await choose(c);
      return {exact:(await area.inputValue())===exact,codeCount:await f.locator(plane.sv+' li[data-lmd-fold] > pre').count(),quoteCount:await f.locator(plane.sv+' li[data-lmd-fold] > blockquote').count()};
   },a);
   await operation('split_source_edit_undo_save_reopen',async()=>{
      await change('sv');const actual=await area.inputValue();
      const exact=actual.replace(indentBy+Q+'\n'+indentBy+codetext,[indentBy+Q+'c',indentBy+'int n = 18;'].join('\n')).replace(indentBy+'> '+needle,indentBy+'> 编辑过的引用');
      assert.notEqual(actual,exact);
      await area.fill(exact);
      const preview=f.locator(plane.sv+':visible');
      const quote=preview.locator('li[data-lmd-fold] > blockquote').filter({hasText:'编辑过的引用'});await quote.waitFor();
      const code=preview.locator('li[data-lmd-fold] > pre').filter({hasText:'int n = 18;'});await code.waitFor();
      await area.evaluate(e=>{e.focus();e.setSelectionRange(e.value.length,e.value.length)});await page.keyboard.insertText('应被撤销');
      await page.waitForTimeout(250);await page.keyboard.press('Control+z');
      assert.equal(await area.inputValue(),exact,'Ctrl+Z in source mode');
      assert.equal(await fs.readFile(file,'utf8'),actual,'manual save preserves original before Ctrl+S');
      await area.focus();
      assert.equal((await saveExact(page,service.origin,file,exact)).exact,true,'saved Markdown is byte-identical to source');
      await page.reload();await change('sv');await choose(c);
      assert.equal(await area.inputValue(),exact);assert.equal(await quote.count(),1);assert.equal(await code.count(),1);
      return true;
   },a);
   assert.equal(a.code_first_real_pointer.visibleCodes,1);
   assert.equal(a.quote_after_code_real_pointer.visibleQuotes,1);
   assert.equal(a.top_level_control.quoteCount,2);
   assert.ok(a.wysiwyg_save.disk.exact&&a.wysiwyg_save.insideCode&&a.wysiwyg_save.insideQuote&&a.wysiwyg_save.controlSource&&a.wysiwyg_save.unchangedTail);
   assert.deepEqual(a.reopen_persisted,{exact:true,codeCount:1,quoteCount:1});
  }
  const problems=Object.entries(a).filter(([,v])=>v?.fail);if(problems.length){emit(item);assert.deepEqual(problems,[]);}
  emit({case:c.id,category:c.category,depth:c.depth,viewportModeChecks:Object.values(a).filter(v=>v?.actualCode===1).length,richSaveReopen:a.reopen_persisted?.exact,splitUndoSaveReopen:a.split_source_edit_undo_save_reopen});
 }
 assert.deepEqual(errors,[]);assert.deepEqual(network,[]);
 emit({case:'completion',tested:cases.length,pageErrors:errors,externalRequests:network,totalWriteRequests:pageWrites.length});
} finally{await browser?.close();await service?.close();process.chdir(repo);if(path.dirname(work)===os.tmpdir()&&path.basename(work).startsWith('LocalMD-fold-matrix-'))await fs.rm(work,{recursive:true,force:true,maxRetries:4});}
