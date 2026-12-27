// S4 acceptance: real Chrome empty task/literal-marker semantics and exact persisted source.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const variants=[
 ['empty-open-tail','- [ ] ',0,'[ ]'],
 ['empty-open-none','- [ ]',0,'[ ]'],
 ['empty-checked-tail','- [x] ',0,'[x]'],
 ['empty-checked-none','- [x]',0,'[x]'],
 ['empty-upper-tail','- [X] ',0,'[X]'],
 ['empty-tab','- [ ]\t',0,'[ ]'],
 ['nested-tail','- Outer\n  - [ ] \n  - Sibling',1,'[ ]'],
 ['nested-child','- [ ] \n  - ChildKeep',0,'[ ]'],
 ['ordered-tail','1. [ ] ',0,'[ ]'],
 ['quote-tail','> - [ ] ',0,'[ ]'],
 ['literal-escaped','- \\[ ] ',0,'[ ]'],
 ['literal-no-separator','- [ ]Literal',0,'[ ]Literal'],
 ['normal-open','- [ ] Existing',0,'Existing'],
 ['normal-checked','- [x] Existing',0,'Existing'],
 ['generated-empty','- [ ] Existing',0,'Existing']
]
const explicit=new Set(['empty-open-tail','empty-checked-tail','empty-upper-tail','empty-tab','nested-tail','nested-child','ordered-tail','quote-tail'])
const checked=new Set(['empty-checked-tail','empty-upper-tail','normal-checked'])
const modes=['wysiwyg','ir','sv'],labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const selected=variants.flatMap(([name,body,index,word])=>modes.map(mode=>({name,body,index,word,mode,id:name+'-'+mode}))).filter(c=>process.argv.length<=2||process.argv.slice(2).some(v=>new RegExp(v).test(c.id)))
const wrapped=s=>'# Empty task contract\n\nOUTSIDE_TOP\n\n'+s+'\n\nOUTSIDE_TAIL\n'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s3-empty-task-')),notes=path.join(root,'notes')
const result={hash:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),cases:[],parser:[],errors:[],external:[],cleanup:{}},out=process.env.QA_EVIDENCE
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const until=async(q,what,ms=10000)=>{const end=Date.now()+ms;do{const r=await q();if(r)return r;await wait(60)}while(Date.now()<end);throw Error('timeout '+what)}
let svc,browser,ctx
try{
 await fs.mkdir(notes);await fs.writeFile(path.join(notes,'START.md'),'# Start\n')
 for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(wrapped(c.body)))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
 cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.save.draftDelayMs=180;cfg.save.draftMaxWaitMs=450;cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-component-update','--disable-sync']});result.chrome=browser.version()
 ctx=await browser.newContext({viewport:{width:1360,height:850}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{result.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{
   if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','false');return}
   let adapter
   Object.defineProperty(window,'localLute',{configurable:true,get(){return adapter},set(prepare){adapter=lute=>{
      const methods=['Md2HTML','Md2VditorDOM','Md2VditorIRDOM','VditorDOM2Md','VditorIRDOM2Md','RenderJSON']
      window.qaUpstream=Object.fromEntries(methods.filter(n=>typeof lute[n]==='function').map(n=>[n,lute[n].bind(lute)]))
      const adapted=prepare(lute);window.qaAdapted=adapted;return adapted
   }}})
 })
 // Observe actual Lute, pre-adapter and adapted methods in same browser, same options.
 const probe=await ctx.newPage();await probe.goto(svc.ticket());await probe.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const pf=probe.frames().find(f=>f.url().includes('/editor.html'))
 result.parser=await pf.evaluate(samples=>samples.map(([name,body])=>{
   const raw=window.qaUpstream,adapted=window.qaAdapted,describe=html=>{const t=document.createElement('template');t.innerHTML=html;return{html,boxes:[...t.content.querySelectorAll('input[type=checkbox]')].map(e=>e.hasAttribute('checked')),tasks:t.content.querySelectorAll('li.vditor-task').length}}
   if(!raw)return{name,error:'raw adapter absent'}
   const out={name,body};for(const [key,md,back] of [['wys','Md2VditorDOM','VditorDOM2Md'],['ir','Md2VditorIRDOM','VditorIRDOM2Md']]){
     const a=raw[md](body+'\n'),b=adapted[md](body+'\n');out[key]={raw:describe(a),adapted:describe(b),rawRound:raw[back](a),adaptedRound:adapted[back](b)}
   }
   out.html=describe(raw.Md2HTML(body+'\n'));return out
 }),variants);await probe.close()
 // The prior Lute projection already splits this unusual nesting into two
 // sublists. Only the explicit, user-authorized normalization is permitted.
 const nested=result.parser.find(x=>x.name==='nested-tail')
 for(const mode of ['wys','ir'])assert.equal(nested[mode].adaptedRound,'- Outer\n\n  - [ ] \n\n  - Sibling\n','exact normalized pre-edit task projection')
 for(const c of selected){
   const p=await ctx.newPage(),file=path.join(notes,c.id+'.md'),initial=wrapped(c.body),original=bytes(initial),r={id:c.id,mode:c.mode,name:c.name,body:c.body,stage:'open',puts:[],status:[]};result.cases.push(r)
   p.setDefaultTimeout(13000);p.on('pageerror',e=>result.errors.push({id:c.id,msg:e.message}))
   p.on('request',q=>{const u=new URL(q.url());if(q.method()==='PUT'&&/\/(content$|drafts\/)/.test(u.pathname))r.puts.push(u.pathname.endsWith('/content')?'content':'draft')})
   p.on('response',q=>{const u=new URL(q.url());if(q.request().method()==='PUT'&&/\/(content$|drafts\/)/.test(u.pathname))r.status.push([u.pathname.endsWith('/content')?'content':'draft',q.status()])})
   const f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),raw=()=>f.locator('textarea.vditor-sv:visible'),pane=()=>f.locator('.vditor-'+c.mode+' > .vditor-reset:visible')
   const switchMode=async m=>{await p.getByRole('button',{name:labels[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
   const button=()=>f.getByRole('button',{name:'\u5141\u8bb8\u8f6c\u6362',exact:true})
   const dom=()=>pane().evaluate(e=>[...e.querySelectorAll('li')].map(li=>({own:[...li.childNodes].filter(n=>!(n instanceof Element&&n.matches('ol,ul'))).map(n=>n.textContent).join(''),marker:li.dataset.marker,classes:li.className,checkbox:[...li.querySelectorAll('input[type=checkbox]')].filter(i=>i.closest('li')===li).map(i=>({checked:i.checked,attr:i.hasAttribute('checked')})),html:li.outerHTML.slice(0,700),parent:li.parentElement?.parentElement?.tagName,parentIndex:[...e.querySelectorAll('li')].indexOf(li.parentElement?.parentElement?.closest('li'))})))
   const put=async()=>{const res=p.waitForResponse(q=>q.request().method()==='PUT'&&q.url().endsWith('/content'));await p.keyboard.press('Control+s');const q=await res;r.saveStatus=q.status();r.saveFinished=await q.finished();assert.equal(r.saveStatus,200);assert.equal(r.saveFinished,null);return q.request().postDataJSON()?.text}
   try {
    await p.goto(svc.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md');await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click();await p.waitForFunction(n=>document.title===n,c.id);await ready()
    const id=new URL(p.url()).searchParams.get('doc');assert.ok(id);await switchMode(c.mode);await wait(240)
    const fr=()=>p.frames().find(f=>f.url().includes('/editor.html'))
    r.initialGuard=await button().isVisible()
    if(c.mode==='sv'){r.initialSource=await raw().inputValue();assert.equal(r.initialSource,initial)}else{
      r.initialDom=await dom();const initialBox=r.initialDom[c.index].checkbox
      if(explicit.has(c.name)||c.name.startsWith('normal-')||c.name==='generated-empty')assert.deepEqual(initialBox.map(x=>x.checked),[checked.has(c.name)],'initial real task state')
      else assert.deepEqual(initialBox,[],'historical/literal marker converted unexpectedly')
    }
    if(c.name==='nested-tail'&&c.mode!=='sv'){
      assert.equal(r.initialGuard,true,'nested normalization requires explicit permission');assert.deepEqual(r.initialDom.map(x=>x.parentIndex),[-1,0,0]);assert.equal(r.initialDom[2].own.trim(),'Sibling')
    }
    // Before confirming/converting, inspect untouched source via actual alternate mode and return.
    if(c.mode!=='sv'){await switchMode('sv');r.noEditSource=await raw().inputValue();await switchMode(c.mode);await wait(200)}
    else r.noEditSource=await raw().inputValue()
    assert.equal(r.noEditSource,initial,'opening/switching unexpectedly changed source')
    await wait(500);r.untouchedPuts=r.puts.slice();assert.deepEqual(r.untouchedPuts,[]);assert.deepEqual(await fs.readFile(file),original)
    r.stage='permit'
    if(c.name==='nested-tail'&&c.mode!=='sv')assert.equal(await button().isVisible(),true,'source switch without permission retains guard')
    if(await button().isVisible()){await button().click();r.explicitConversion=true;await wait(200)}
    if(c.name==='nested-tail'&&c.mode!=='sv'){assert.ok(r.explicitConversion);assert.deepEqual(await fs.readFile(file),original)}
    if(c.mode==='sv'){
      await raw().click();await raw().evaluate((e,[s,w])=>{const i=e.value.indexOf(s);if(i<0)throw Error('source line missing');const at=i+s.length;e.setSelectionRange(at,at)},[c.body.split('\n')[c.name.startsWith('nested-tail')?1:0],c.word])
    }else{
      const li=pane().locator('li').nth(c.index);await li.scrollIntoViewIfNeeded()
      const coords=await li.evaluate((e,[word,empty])=>{
       if(empty){const cb=[...e.querySelectorAll('input[type=checkbox]')].find(n=>n.closest('li')===e);if(!cb)throw Error('missing true checkbox');const b=cb.getBoundingClientRect();return [b.right+8,b.y+b.height/2]}
       const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
       for(let n=w.nextNode();n;n=w.nextNode()){
        if(n.parentElement?.closest('li')!==e||n.parentElement?.closest('input'))continue
        const i=n.data.indexOf(word);if(i<0)continue
        const r=document.createRange();r.setStart(n,i+word.length-1);r.setEnd(n,i+word.length);const b=r.getBoundingClientRect()
        if(b.width&&b.height)return [b.x+b.width*.8,b.y+b.height/2]
       }
       const b=e.getBoundingClientRect();return[b.x+Math.min(55,b.width-4),b.y+Math.min(12,b.height/2)]
      },[c.word,explicit.has(c.name)])
      const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+coords[0],box.y+coords[1]);await p.keyboard.press('End')
      r.beforeInput=await fr().evaluate(()=>{const s=getSelection(),a=s.anchorNode,e=a instanceof Element?a:a?.parentElement;return{text:a?.textContent,off:s.anchorOffset,li:[...e?.closest('.vditor-reset')?.querySelectorAll('li')??[]].indexOf(e?.closest('li')),active:document.activeElement?.className}})
      assert.equal(r.beforeInput.li,c.index,'input focus not target LI')
    }
    r.stage='edit'
    if(c.name==='generated-empty')await p.keyboard.press('Enter')
    else await p.keyboard.type('Filled')
    await wait(500)
    if(c.mode==='sv')r.editedSource=await raw().inputValue();else{
      r.editedDom=await dom()
      if(explicit.has(c.name)){assert.deepEqual(r.editedDom[c.index].checkbox.map(x=>x.checked),[checked.has(c.name)]);assert.ok(r.editedDom[c.index].own.includes('Filled'))}
      if(c.name==='generated-empty')assert.deepEqual(r.editedDom.map(li=>li.checkbox.map(x=>x.checked)),[[false],[false]])
    }
    assert.deepEqual(await fs.readFile(file),original,'manual action wrote file before explicit save')
    r.stage='save'
    const payload=await put();r.savePayload=payload
    await until(async()=> (await fs.readFile(file)).equals(bytes(payload)),'save bytes')
    r.saved=await fs.readFile(file,'utf8');r.sha=createHash('sha256').update(await fs.readFile(file)).digest('hex')
    assert.ok(payload.includes('OUTSIDE_TOP')&&payload.includes('OUTSIDE_TAIL'))
    assert.ok(!payload.includes('LMDEMPTYTASK'),'temporary witness leaked')
    if(c.mode==='sv'){
      const line=c.body.split('\n')[c.name==='nested-tail'?1:0]
      const body=c.name==='generated-empty'?c.body+'\n':c.body.replace(line,line+'Filled')
      assert.equal(payload,wrapped(body),'exact source-mode edit')
    }else if(explicit.has(c.name)){
      const line=c.body.split('\n')[c.name==='nested-tail'?1:0]
      const body=c.name==='nested-tail'?c.body.replace('Outer\n','Outer\n\n').replace(line+'\n',line+'Filled\n\n'):c.body.replace(line,line+'Filled')
      assert.equal(payload,wrapped(body),'empty-task prefix spelling plus label, unrelated bytes')
    }else if(c.name==='generated-empty')assert.equal(payload,wrapped(c.body+'\n- [ ] '),'real generated empty task must serialize with separator')
    else{
      const before=c.body.replace(/[ \t]+$/,'').replace(/^- \[x\] Existing/,'- [X] Existing')
      assert.equal(payload,wrapped(before+'Filled'),'existing nonempty and literal behavior unchanged')
    }
    r.stage='reload';await p.reload();await ready();await switchMode(c.mode);await wait(300)
    if(c.mode==='sv')r.reloadedSource=await raw().inputValue();else{
      r.reloadedDom=await dom();r.reloadedGuard=await button().isVisible()
      const reloadedBox=r.reloadedDom[c.index].checkbox
      if(explicit.has(c.name)||c.name.startsWith('normal-')||c.name==='generated-empty')assert.deepEqual(reloadedBox.map(x=>x.checked),[checked.has(c.name)],'reopened task state')
      else assert.deepEqual(reloadedBox,[],'reopened literal remains literal')
      if(c.name==='generated-empty')assert.deepEqual(r.reloadedDom.map(li=>li.checkbox.map(x=>x.checked)),[[false],[false]],'generated empty reopened')
      if(c.name==='nested-tail'){assert.deepEqual(r.reloadedDom.map(x=>x.parentIndex),[-1,0,0]);assert.equal(r.reloadedDom[2].own.trim(),'Sibling')}
      assert.ok(!r.reloadedDom.some(li=>li.html.includes('LMDEMPTYTASK')),'no transient marker in live DOM')
    }
    await switchMode('sv');r.reloadedSource=await raw().inputValue();assert.equal(r.reloadedSource,payload);assert.deepEqual(await fs.readFile(file),bytes(payload))
    assert.equal(r.puts.filter(x=>x==='content').length,1);assert.ok(r.status.every(x=>x[1]===200));r.pass=true;r.stage='done'
   }catch(e){r.error=e.message.slice(0,650);r.currentDisk=await fs.readFile(file,'utf8').catch(()=>null)}
   finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(result,null,2));console.log(JSON.stringify({id:c.id,pass:r.pass,stage:r.stage,error:r.error,guard:r.initialGuard,checkbox:r.initialDom?.[c.index]?.checkbox,own:r.initialDom?.[c.index]?.own,payload:r.savePayload,reopenBoxes:r.reloadedDom?.map(li=>li.checkbox),untouched:r.untouchedPuts}))}
 }
}finally{
 result.cleanup.pages=ctx?.pages().length;await ctx?.close();await browser?.close();await svc?.close()
 if(svc){const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(Number(new URL(svc.origin).port),'127.0.0.1',r));await new Promise(r=>sock.close(r));result.cleanup.portReleased=true}
 const rp=await fs.realpath(root);if(path.dirname(rp).toLowerCase()===(await fs.realpath(os.tmpdir())).toLowerCase()&&path.basename(rp).startsWith('localmd-s3-empty-task-')){await fs.rm(rp,{recursive:true,force:true,maxRetries:4,retryDelay:200});result.cleanup.removed=true}
 if(out)await fs.writeFile(out,JSON.stringify(result,null,2))
}
assert.deepEqual(result.errors,[]);assert.deepEqual(result.external,[])
assert.ok(result.cases.every(x=>x.pass),JSON.stringify(result.cases.filter(x=>!x.pass).map(x=>[x.id,x.stage,x.error])))
