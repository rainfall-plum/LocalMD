// Actual Chrome key and pointer operations in WYS/IR. The fixture asserts
// both editor focus/caret identity and committed original bytes for list Tab.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const modes={wysiwyg:'所见即所得',ir:'即时渲染'}
const pre='BEFORE\n\n',post='\n\nAFTER\n'
const bytes=text=>Buffer.from('\ufeff'+(pre+text+post).replaceAll('\n','\r\n'))
const cases=[]
function root(kind,text,withTarget=true){
 if(kind==='ol')return withTarget?'1. Parent\n2. '+text+'\n3. Tail':'1. Parent\n2. Tail'
 if(kind==='task')return withTarget?'- [ ] Parent\n- [X] '+text+'\n- [X] Tail':'- [ ] Parent\n- [X] Tail'
 return withTarget?'- Parent\n- '+text+'\n- Tail':'- Parent\n- Tail'
}
function nested(kind,text,empty=false){
 if(kind==='ol')return '1. Parent\n   1. '+text+'\n'+(empty?'2.':'3.')+' Tail'
 if(kind==='task')return '- [ ] Parent\n  - ['+(empty?' ':'X')+'] '+text+'\n- [X] Tail'
 return '- Parent\n  - '+text+'\n- Tail'
}
function promoted(kind,text,empty=false){return kind==='ol'?'1. Parent\n1. '+text+'\n'+(empty?'2.':'3.')+' Tail':kind==='task'&&empty?'- [ ] Parent\n- [ ] '+text+'\n- [X] Tail':root(kind,text)}
for(const mode of Object.keys(modes)){
 for(const kind of ['ul','ol','task']){
  for(const pos of ['head','mid','tail'])cases.push({id:mode+'-'+kind+'-'+pos,mode,kind,pos,test:'positions',initial:root(kind,'TARGET'),nested:nested(kind,'TARGET'),final:promoted(kind,'TARGET')})
  cases.push({id:mode+'-'+kind+'-empty',mode,kind,test:'empty',initial:root(kind,'',false),nested:nested(kind,'EMPTY',true),final:promoted(kind,'EMPTY',true)})
 }
 for(const kind of ['ul','ol']){
  const initial=kind==='ol'?'1. Parent\n   1. Existing\n2. TARGET\n3. Tail':'- Parent\n  - Existing\n- TARGET\n- Tail'
  cases.push({id:mode+'-'+kind+'-depth',mode,kind,test:'depth',initial,
   nested:kind==='ol'?'1. Parent\n   1. Existing\n   2. TARGET\n3. Tail':'- Parent\n  - Existing\n  - TARGET\n- Tail',
   deep:kind==='ol'?'1. Parent\n   1. Existing\n      1. TARGET\n3. Tail':'- Parent\n  - Existing\n    - TARGET\n- Tail'})
  cases.push({id:mode+'-'+kind+'-boundary',mode,kind,test:'boundary',initial:root(kind,'TARGET')})
  cases.push({id:mode+'-'+kind+'-reverse',mode,kind,test:'reverse',initial:root(kind,'TARGET'),nested:nested(kind,'TARGET')})
 }
 cases.push({id:mode+'-ul-multi-reverse',mode,kind:'ul',test:'multi',initial:'- Parent\n- TARGET\n- SECOND\n- Tail',nested:'- Parent\n  - TARGET\n  - SECOND\n- Tail'})
}
const filter=new RegExp(process.argv[2]||'.'),selected=cases.filter(c=>filter.test(c.id));assert(selected.length)
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-rich-tab-')),notes=path.join(tmp,'notes'),out=process.env.QA_EVIDENCE
const report={cases:[],errors:[],external:[]};let browser,ctx,svc
try{
 await fs.mkdir(notes);for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.initial))
 const cfg=loadConfig('localmd.example.yaml')
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680);svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1366,height:900}});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else{window.qaKeys=[];window.addEventListener('keydown',e=>window.qaKeys.push([e.key,e.isTrusted]),true)}})
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return (await r.json()).docs});await boot.close()
 for(const c of selected){
  const row={id:c.id,test:c.test,stage:'open',checks:[],contentPuts:0,draftPuts:0};report.cases.push(row)
  const p=await ctx.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  try{
   const doc=docs.find(d=>d.path===c.id+'.md');assert(doc)
   const file=path.join(notes,doc.path),target=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content',draftPrefix=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/drafts/'
   const put=req=>req.method()==='PUT'&&req.url()===target
   p.on('request',req=>{if(put(req))row.contentPuts++;if(req.method()==='PUT'&&req.url().startsWith(draftPrefix))row.draftPuts++})
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(id=>document.title===id,c.id);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   if(c.mode==='ir')await p.getByRole('button',{name:modes.ir,exact:true}).click()
   const f=p.frameLocator('iframe.lmd-editor'),frame=()=>p.frames().find(fr=>fr.url().includes('/editor.html')),pane=f.locator('.vditor-'+c.mode+' > .vditor-reset:visible');await pane.waitFor();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const place=async token=>{
    const xy=await pane.evaluate((el,t)=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){
      const i=n.data.indexOf(t);if(i<0)continue;const range=document.createRange();range.setStart(n,i);range.setEnd(n,i+t.length);const b=range.getBoundingClientRect();if(b.width&&b.height)return [b.x+b.width/2,b.y+b.height/2]
    }throw Error('missing token '+t)},token)
    const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+xy[0],box.y+xy[1])
   }
   const snap=()=>pane.evaluate(el=>{
    const s=getSelection(),r=s?.rangeCount?s.getRangeAt(0):null
    function point(n,offset){
     const e=n instanceof Element?n:n?.parentElement,li=e?.closest('li')
     if(!li||!el.contains(li))return {label:null,depth:0,offset:null}
     let depth=0;for(let a=li;a;a=a.parentElement?.closest('li'))depth++
     const label=Array.from(li.childNodes).filter(n=>!(n instanceof Element&&n.matches('ol,ul'))).map(n=>n.textContent||'').join('').replaceAll('\u200b','').trim()
     const before=document.createRange();before.selectNodeContents(li);before.setEnd(n,offset)
     return {label,depth,offset:before.toString().replaceAll('\u200b','').length}
    }
     const anchor=point(s?.anchorNode,s?.anchorOffset),focus=point(s?.focusNode,s?.focusOffset),text=s?.toString()??''
    const rawDirection=r?.collapsed?'none':r?.startContainer===s?.anchorNode&&r?.startOffset===s?.anchorOffset?'forward':'backward'
    // A history WBR can split one zero-length logical caret into adjacent DOM
    // points. Keep that evidence but compare real ranges by direction and
    // zero-length logical carets by their identical item offsets.
    const direction=!text&&!r?.collapsed&&anchor.label===focus.label&&anchor.depth===focus.depth&&anchor.offset===focus.offset?'none':rawDirection
    return {active:document.activeElement===el,anchor,focus,selected:text,direction,rawDirection,keys:window.qaKeys?.slice(-8)}
   })
   const tab=async(key,depth,token,verifySelection=true)=>{
    row.stage=key+' depth '+depth
    const before=await snap();await p.keyboard.press(key);await p.waitForTimeout(110)
    const after=await snap();row.checks.push({key,depth,before,after})
    assert(after.active,'Tab must keep editor focus');assert.equal(after.anchor.depth,depth,'anchor list depth');assert.equal(after.focus.depth,depth,'focus list depth')
    assert(after.anchor.label?.includes(token),'same list item anchor')
    if(verifySelection){assert.equal(after.selected,before.selected,'selected text preserved');assert.equal(after.direction,before.direction,'direction preserved');assert.equal(after.anchor.offset,before.anchor.offset,'anchor caret offset');assert.equal(after.focus.offset,before.focus.offset,'focus caret offset')}
    assert(after.keys?.some(([k,trusted])=>k==='Tab'&&trusted),'trusted Tab delivered')
   }
   const save=async(expected,stage)=>{
    row.stage=stage;const prior=row.contentPuts
    const [res]=await Promise.all([p.waitForResponse(r=>put(r.request()),{timeout:15000}),p.keyboard.press('Control+s')])
    assert.ok(res.ok(),stage+': content PUT '+res.status());assert.equal(await res.finished(),null);assert.equal(res.request().postDataJSON()?.text,pre+expected+post)
    assert.deepEqual(await fs.readFile(file),bytes(expected));assert.equal(row.contentPuts,prior+1)
   }
   const clean=async(expected,action)=>{
    const prior=[row.contentPuts,row.draftPuts],stat=await fs.stat(file,{bigint:true});await action()
    await p.keyboard.press('Control+s');await p.getByText('原文件已是最新版本',{exact:true}).waitFor({timeout:10000})
    await p.waitForTimeout(cfg.save.draftDelayMs+100);assert.deepEqual([row.contentPuts,row.draftPuts],prior,'boundary navigation must make no PUT')
    assert.deepEqual(await fs.readFile(file),bytes(expected));assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stat.mtimeNs,'boundary rewrote file')
   }
   if(c.test==='positions'){
    await place('TARGET');await p.keyboard.press(c.pos==='tail'?'End':'Home');if(c.pos==='mid')for(let i=0;i<3;i++)await p.keyboard.press('ArrowRight')
    await tab('Tab',2,'TARGET');await save(c.nested,'indent '+c.pos)
    await tab('Shift+Tab',1,'TARGET');await save(c.final,'outdent '+c.pos)
   }else if(c.test==='empty'){
    await place('Parent');await p.keyboard.press('End');await p.keyboard.press('Enter')
    const empty=await snap();assert.equal(empty.anchor.label,'','new empty item')
    await tab('Tab',2,'',false);await p.keyboard.insertText('EMPTY');await p.waitForTimeout(120);await save(c.nested,'empty indent')
    await tab('Shift+Tab',1,'EMPTY');await save(c.final,'empty outdent')
   }else if(c.test==='depth'){
    await place('TARGET');await p.keyboard.press('End')
    await tab('Tab',2,'TARGET');await save(c.nested,'first legal indent')
    await tab('Tab',3,'TARGET');await save(c.deep,'second legal indent')
    await p.waitForTimeout(cfg.save.draftDelayMs+100);await clean(c.deep,()=>tab('Tab',3,'TARGET'))
    await tab('Shift+Tab',2,'TARGET');await save(c.kind==='ol'?'1. Parent\n   1. Existing\n   1. TARGET\n3. Tail':c.nested,'first outdent')
    await tab('Shift+Tab',1,'TARGET');await save(c.kind==='ol'?'1. Parent\n   1. Existing\n1. TARGET\n3. Tail':c.initial,'second outdent')
   }else if(c.test==='boundary'){
    await place('Parent');await p.keyboard.press('End')
    await clean(c.initial,()=>tab('Tab',1,'Parent'));await clean(c.initial,()=>tab('Shift+Tab',1,'Parent'))
   }else if(c.test==='reverse'){
    await place('TARGET');await p.keyboard.press('End');await p.keyboard.press('Shift+ArrowLeft');await p.keyboard.press('Shift+ArrowLeft')
    const before=await snap();assert.equal(before.direction,'backward');assert.equal(before.selected,'ET')
    await tab('Tab',2,'TARGET');await save(c.nested,'reverse selection')
   }else{
    await place('SECOND');await p.keyboard.press('End');await p.keyboard.press('Shift+ArrowUp');await p.keyboard.press('Shift+Home')
    const before=await snap();assert.equal(before.direction,'backward');assert(before.selected.includes('TARGET')&&before.selected.includes('SECOND'),'multi-item selection')
    await tab('Tab',2,'SECOND');await save(c.nested,'reverse multi selection')
   }
   row.pass=true
  }catch(e){row.error=String(e.message).slice(0,1400)}
  finally{await p.close();console.log(c.id,row.pass?'PASS':row.stage+' '+row.error);if(out)await fs.writeFile(out,JSON.stringify(report,null,2))}
 }
}finally{
 await ctx?.close();await browser?.close();await svc?.close()
 const resolved=await fs.realpath(tmp);if(path.dirname(resolved)===await fs.realpath(os.tmpdir())&&path.basename(resolved).startsWith('localmd-rich-tab-'))await fs.rm(resolved,{recursive:true,force:true})
 if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.ok(report.cases.every(c=>c.pass),'rich list command checks')
