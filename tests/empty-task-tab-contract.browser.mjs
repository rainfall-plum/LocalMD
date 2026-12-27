// S4 list Tab contract: corrected explicit task projection, historical literals unchanged.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
import {createHash} from 'node:crypto'
const rich=['wysiwyg','ir'], modes=[...rich,'sv'],labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const cases=[]
const add=(kind,body,target,expected,ms=modes,opt={})=>ms.forEach(mode=>cases.push({kind,body,target,expected,mode,id:kind+'-'+mode,...opt}))
add('mid-task','- [ ] First\n- [X] SECOND','SECOND','- [ ] First\n  - [X] SECOND',modes,{index:1})
add('mid-normal','- First\n- SECOND','SECOND','- First\n  - SECOND',modes,{index:1})
add('first-child','- Parent\n  - CHILD','CHILD','- Parent\n  - CHILD',modes,{index:1,noop:true})
add('dynamic-task','- [ ] First','First','- [ ] First\n  - [ ] Filled',rich,{index:0,dynamic:true,task:true})
add('dynamic-list','- First','First','- First\n  - Filled',rich,{index:0,dynamic:true})
add('literal-empty','- First\n- [ ]','[ ]','- First\n  - [ ]',['sv'],{index:1})
add('literal-text','- First\n- [ ]Literal','[ ]Literal','- First\n  - [ ]Literal',rich,{index:1})
add('literal-protected','- First\n- [ ]','[ ]','- First\n- [ ]',rich,{index:1,blocked:true,noop:true})
add('tail-opened','- [ ] First\n- [ ] ','','- [ ] First\n  - [ ] ',rich,{index:1,opened:true})
add('source-tail','- [ ] First\n- [ ] ','[ ] ','- [ ] First\n  - [ ] ',['sv'],{index:1})
add('source-first-tail','- [ ] \n- [X] Peer','[ ] ','- [ ] \n- [X] Peer',['sv'],{index:0,noop:true})
add('source-nested-tail','- Parent\n  - [ ] \n  - Peer','[ ] ','- Parent\n- [ ] \n  - Peer',['sv'],{index:1,outdent:true})
add('source-ordered-tail','1. First\n2. [X] ','[X] ','1. First\n   1. [X] ',['sv'],{index:1})
const wrap=s=>'# S3 Tab\n\nKEEP_TOP\n\n'+s+'\n\nKEEP_TAIL\n'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const chosen=cases.filter(c=>process.argv.length<=2||process.argv.slice(2).some(v=>new RegExp(v).test(c.id)))
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s3-empty-tab-')),notes=path.join(root,'notes'),out=process.env.QA_EVIDENCE
const result={editorHash:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),cases:[],errors:[],external:[],cleanup:{}}
let svc,browser,ctx
const wait=t=>new Promise(r=>setTimeout(r,t))
try{
 await fs.mkdir(notes);for(const c of chosen)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(wrap(c.body)))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
 cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.save.mode='manual';cfg.save.draftDelayMs=180;cfg.save.draftMaxWaitMs=450;cfg.ui.mode='wysiwyg'
 const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=s.address().port;await new Promise(r=>s.close(r))
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});result.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1360,height:850}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{result.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false');else{window.qaTabKeys=[];window.addEventListener('keydown',e=>{if(e.isTrusted)window.qaTabKeys.push(e.key)},true)}})
 for(const c of chosen){
  const p=await ctx.newPage(),file=path.join(notes,c.id+'.md'),orig=bytes(wrap(c.body)),r={id:c.id,stage:'open',puts:[],status:[]};result.cases.push(r)
  p.setDefaultTimeout(14000);p.on('pageerror',e=>result.errors.push({id:c.id,msg:e.message}))
  p.on('request',q=>{const pathname=new URL(q.url()).pathname;if(q.method()==='PUT'&&/\/(content$|drafts\/)/.test(pathname))r.puts.push(pathname.endsWith('/content')?'content':'draft')})
  p.on('response',q=>{const pathname=new URL(q.url()).pathname;if(q.request().method()==='PUT'&&/\/(content$|drafts\/)/.test(pathname))r.status.push([pathname.endsWith('/content')?'content':'draft',q.status()])})
  const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(f=>f.url().includes('/editor.html')),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),raw=()=>f.locator('textarea.vditor-sv:visible'),pane=()=>f.locator('.vditor-'+c.mode+' > .vditor-reset:visible')
  const mode=async m=>{await p.getByRole('button',{name:labels[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
  const snap=()=>c.mode==='sv'?raw().evaluate(e=>({source:e.value,start:e.selectionStart,end:e.selectionEnd,dir:e.selectionDirection,focused:document.activeElement===e})):pane().evaluate(e=>{
    const li=[...e.querySelectorAll('li')],s=getSelection(),el=s.focusNode instanceof Element?s.focusNode:s.focusNode?.parentElement
    return{focusIndex:li.indexOf(el?.closest('li')),focusText:s.focusNode?.textContent,focusOffset:s.focusOffset,anchorOffset:s.anchorOffset,selection:s.toString(),focused:document.activeElement===e,rows:li.map(n=>({parent:li.indexOf(n.parentElement?.parentElement?.closest('li')),own:[...n.childNodes].filter(x=>!(x instanceof Element&&x.matches('ul,ol'))).map(x=>x.textContent).join(''),checkbox:[...n.querySelectorAll('input[type=checkbox]')].filter(x=>x.closest('li')===n).map(x=>x.checked),marker:n.dataset.marker}))}
  })
  try{
   await p.goto(svc.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md');await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click();await p.waitForFunction(t=>document.title===t,c.id);await ready();await mode(c.mode);await wait(200)
   const guard=f.getByRole('button',{name:'\u5141\u8bb8\u8f6c\u6362',exact:true});r.guard=await guard.isVisible()
   if(c.blocked)assert.ok(r.guard,'existing normalization is guarded')
   else assert.equal(r.guard,false,'unexpected opening conversion: fixture must not authorize it silently')
   if(c.mode==='sv'){
     await raw().click();await raw().evaluate((e,[body,index,word])=>{const base=e.value.indexOf(body),lines=body.split('\n'),line=lines[index],i=line.indexOf(word);if(base<0||i<0)throw Error('source target missing');const at=base+lines.slice(0,index).reduce((n,s)=>n+s.length+1,0)+i+(word==='SECOND'||word==='CHILD'?2:word.length);e.setSelectionRange(at,at)},[c.body,c.index,c.target])
   }else{
     const li=pane().locator('li').nth(c.index);await li.scrollIntoViewIfNeeded()
     const xy=await li.evaluate((el,[w,opened])=>{if(opened){const cb=[...el.querySelectorAll('input[type=checkbox]')].find(x=>x.closest('li')===el);if(!cb)throw Error('missing actual empty task checkbox');const b=cb.getBoundingClientRect();return [b.right+8,b.y+b.height/2]}const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=walker.nextNode();n;n=walker.nextNode()){if(n.parentElement?.closest('li')!==el)continue;const i=n.data.indexOf(w);if(i<0)continue;const pos=i+(w==='SECOND'||w==='CHILD'?2:Math.max(0,w.length-1));const rr=document.createRange();rr.setStart(n,pos);rr.setEnd(n,pos+1);const b=rr.getBoundingClientRect();if(b.width&&b.height)return [b.x+b.width*.65,b.y+b.height/2]}throw Error('target glyph unavailable')},[c.target,c.opened===true])
     const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+xy[0],box.y+xy[1]);if(c.dynamic||c.opened)await p.keyboard.press('End')
   }
   r.before=await snap();if(c.mode!=='sv'&&!c.blocked)assert.equal(r.before.focusIndex,c.index)
   if(c.opened){assert.deepEqual(r.before.rows.map(x=>[x.parent,x.checkbox]),[[-1,[false]],[-1,[false]]]);assert.deepEqual(r.puts,[]);assert.deepEqual(await fs.readFile(file),orig)}
   if(c.dynamic){await p.keyboard.press('Enter');await wait(250);r.generated=await snap();assert.equal(r.generated.rows.length,2);if(c.task)assert.deepEqual(r.generated.rows[1].checkbox,[false])}
   r.stage='Tab';await p.keyboard.press(c.outdent?'Shift+Tab':'Tab');await wait(250);r.afterTab=await snap()
   if(c.dynamic){assert.equal(r.afterTab.rows[1].parent,0);if(c.task)assert.deepEqual(r.afterTab.rows[1].checkbox,[false]);await p.keyboard.type('Filled');await wait(450)}
   if(c.opened)assert.deepEqual(r.afterTab.rows.map(x=>[x.parent,x.checkbox]),[[-1,[false]],[0,[false]]])
   if(c.kind==='mid-task'&&c.mode!=='sv'){assert.deepEqual(r.afterTab.rows[1].checkbox,[true]);assert.equal(r.afterTab.rows[1].parent,0)}
   if(c.kind==='literal-text'&&c.mode!=='sv'){assert.deepEqual(r.afterTab.rows[1].checkbox,[]);assert.equal(r.afterTab.rows[1].parent,0)}
   await wait(500);r.actionPuts=r.puts.slice();assert.deepEqual(await fs.readFile(file),orig)
   r.keys=await fr().evaluate(()=>window.qaTabKeys)
   r.stage='source';await mode('sv');r.source=await raw().inputValue();r.expected=wrap(c.expected)
   assert.equal(r.source,r.expected)
   if(c.noop){assert.deepEqual(r.actionPuts,[]);assert.deepEqual(await fs.readFile(file),orig)}
   else{
      r.stage='commit';await raw().focus();const got=p.waitForResponse(q=>q.request().method()==='PUT'&&q.url().endsWith('/content'));await p.keyboard.press('Control+s');const res=await got;assert.equal(res.status(),200);assert.equal(await res.finished(),null);assert.equal(res.request().postDataJSON()?.text,r.expected);assert.deepEqual(await fs.readFile(file),bytes(r.expected));r.sha=createHash('sha256').update(await fs.readFile(file)).digest('hex')
      r.stage='reopen';await p.reload();await ready();await mode('sv');assert.equal(await raw().inputValue(),r.expected);if(c.dynamic&&c.task||c.opened){await mode(c.mode);const a=await snap();assert.deepEqual(a.rows.map(x=>[x.parent,x.checkbox]),[[-1,[false]],[0,[false]]])}
   }
   r.pass=true;r.stage='done'
  }catch(e){r.error=e.message.slice(0,700);r.disk=await fs.readFile(file,'utf8').catch(()=>null)}
  finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(result,null,2));console.log(JSON.stringify({id:c.id,pass:r.pass,stage:r.stage,error:r.error,source:r.source,actionPuts:r.actionPuts,afterTab:r.afterTab?.rows?.map(x=>[x.parent,x.checkbox])}))}
 }
}finally{
 result.cleanup.pages=ctx?.pages().length;await ctx?.close();await browser?.close();await svc?.close()
 if(svc){const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(Number(new URL(svc.origin).port),'127.0.0.1',r));await new Promise(r=>s.close(r));result.cleanup.portReleased=true}
 const rp=await fs.realpath(root);if(path.dirname(rp).toLowerCase()===(await fs.realpath(os.tmpdir())).toLowerCase()&&path.basename(rp).startsWith('localmd-s3-empty-tab-')){await fs.rm(rp,{recursive:true,force:true,maxRetries:4,retryDelay:200});result.cleanup.removed=true}
 if(out)await fs.writeFile(out,JSON.stringify(result,null,2))
}
assert.deepEqual(result.errors,[]);assert.deepEqual(result.external,[])

assert.ok(result.cases.every(c=>c.pass),JSON.stringify(result.cases.filter(c=>!c.pass).map(c=>[c.id,c.stage,c.error])))
if(process.env.QA_TAB_BASELINE){
 const base=JSON.parse(await fs.readFile(process.env.QA_TAB_BASELINE,'utf8')), byId=new Map(base.cases.map(x=>[x.id,x]))
 for(const c of result.cases){
   if(c.id.startsWith('tail-opened-')){
     // Exactly the two previously blocked explicit-tail cases have a stronger
     // corrected contract now: native checkbox, real Tab, persisted source and
     // checked state on reopen. Do not compare them to historical failure.
     const old=byId.get(c.id.replace('tail-opened','tail-blocked'));assert.ok(old?.pass&&old.guard&&!old.actionPuts.length,c.id+' previous protected baseline missing')
     assert.equal(c.guard,false);assert.equal(c.puts.filter(x=>x==='content').length,1);continue
   }
   const old=byId.get(c.id);assert.ok(old?.pass,c.id+' validated baseline missing')
   for(const k of ['guard','source','sha','afterTab'])assert.deepEqual(c[k],old[k],c.id+' differs '+k)
   assert.equal(c.puts.filter(x=>x==='content').length,old.puts.filter(x=>x==='content').length,c.id+' content write count')
   if(!old.actionPuts.includes('draft'))assert.ok(!c.actionPuts.includes('draft'),c.id+' added an unexpected draft')
 }
}
