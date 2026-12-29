// Real Chrome clipboard + CDP Blink IME. This does not simulate a physical
// Windows IME candidate window. Do not dispatch synthetic paste/keydown events.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const pre='BEFORE_KEEP\n\n',post='\n\nAFTER_KEEP\n',bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),decode=b=>b.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n')
const CAND='\u5019\u9009',EARLY='EARLYPASTE',LATE='LATEPASTE',tick=String.fromCharCode(96),fence=tick.repeat(3)
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const samples={plain:{body:'ALPHABRAVO',token:'ALPHABRAVO',offset:5},fence:{body:fence+'text\nALPHABRAVO\nCODE_NEIGHBOR\n'+fence,token:'ALPHABRAVO',offset:5},fold:{body:'- '+tick+'lmd:toggle'+tick+' ALPHABRAVO\n  - SECRET_CHILD\n- NEXT_ITEM',token:'ALPHABRAVO',offset:5},image:{body:'IMAGEPOINT',token:'IMAGEPOINT',offset:10}}
const all=Object.keys(labels).flatMap(mode=>Object.entries(samples).flatMap(([kind,c])=>[false,true].map(cancel=>({id:mode+'-'+kind+'-'+(cancel?'cancel':'commit'),mode,kind,cancel,...c}))))
all.push(...[false,true].map(cancel=>({id:'wysiwyg-native-field-'+(cancel?'cancel':'commit'),mode:'wysiwyg',kind:'native-field',cancel,body:fence+'powershell\nALPHABRAVO\n'+fence})),{id:'wysiwyg-native-field-image',mode:'wysiwyg',kind:'native-field',cancel:true,imageField:true,body:fence+'powershell\nALPHABRAVO\n'+fence})
all.push(...Object.keys(labels).flatMap(mode=>['plain','fence'].map(kind=>({id:mode+'-'+kind+'-immediate',mode,kind,immediate:true,...samples[kind]}))))
// Exercise the permitted browser task order where a real Ctrl+V is dispatched
// after compositionend but before its zero-delay settling callbacks.
all.push(...Object.keys(labels).map(mode=>({id:mode+'-fence-postend-before-settle',mode,kind:'fence',immediate:true,holdSettle:true,...samples.fence})))
const cases=all.filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(cases.length)
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-ime-paste-')),notes=path.join(tmp,'notes'),out=process.env.QA_EVIDENCE,report={cases:[],errors:[],external:[]};let svc,browser,ctx
try{
 await fs.mkdir(notes);for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(pre+c.body+post))
 const pngs=await Promise.all(['#b23445','#257392'].map(background=>sharp({create:{width:32,height:24,channels:3,background}}).png().toBuffer()))
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r));assert.notEqual(cfg.server.port,17680);svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1366,height:900}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}window.qaPasteTrace=[];window.qaPasteActive=false;for(const type of ['keydown','beforeinput','input','paste','compositionstart','compositionupdate','compositionend'])window.addEventListener(type,e=>{if(type==='compositionstart')window.qaPasteActive=true;const target=e.target;const rec={type,key:e.key,inputType:e.inputType,data:e.data,trusted:e.isTrusted,composing:!!e.isComposing,active:window.qaPasteActive,prevented:e.defaultPrevented,target:target?.tagName,targetClass:typeof target?.className==='string'?target.className:'',clipboard:type==='paste'?{text:e.clipboardData?.getData('text/plain'),files:e.clipboardData?.files.length,types:Array.from(e.clipboardData?.types??[])}:undefined};window.qaPasteTrace.push(rec);if(type==='paste')window.qaScheduleSettleRelease?.(e);if(type==='compositionend'){window.qaPasteActive=false;window.qaCurrentCompositionEnd=e}if(type==='keydown'||type==='beforeinput'||type==='paste')setTimeout(()=>rec.prevented=e.defaultPrevented,0)},true)})
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor();const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return (await r.json()).docs});await boot.close()
 for(const c of cases){
  const row={id:c.id,stage:'open',puts:0,drafts:0,uploads:[],checks:[]};report.cases.push(row);const p=await ctx.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  try{
   const doc=docs.find(d=>d.path===c.id+'.md');assert(doc);const file=path.join(notes,doc.path),target=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content',draft=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/drafts/'
   const original=await fs.readFile(file),stat=await fs.stat(file,{bigint:true}),put=q=>q.method()==='PUT'&&q.url()===target
   p.on('request',q=>{if(put(q))row.puts++;if(q.method()==='PUT'&&q.url().startsWith(draft))row.drafts++;if(q.method()==='POST'&&q.url().endsWith('/images'))row.uploads.push({phase:row.stage})})
   const uploadPaths=[];p.on('response',async r=>{if(r.request().method()==='POST'&&r.url().endsWith('/images')){try{uploadPaths.push({status:r.status(),path:(await r.json()).path})}catch(e){row.checks.push('image response unreadable')}}})
   await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(id=>document.title===id,c.id);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();if(c.mode!=='wysiwyg')await p.getByRole('button',{name:labels[c.mode],exact:true}).click()
   const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(fr=>fr.url().includes('/editor.html')),pane=f.locator(c.mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+c.mode+' > .vditor-reset:visible');await pane.waitFor();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const writeClipboard=async(image,late=false)=>{if(image)await p.evaluate(raw=>navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([new Uint8Array(raw)],{type:'image/png'})})]),[...pngs[late?1:0]]);else await p.evaluate(t=>navigator.clipboard.writeText(t),late?LATE:EARLY)}
   let field
   const image=c.kind==='image'||c.imageField
   await writeClipboard(image,c.immediate)
   if(c.kind==='native-field'){
     await f.locator('.vditor-wysiwyg__preview code').first().click();await f.getByRole('button',{name:'\u4ee3\u7801\u8bed\u8a00',exact:true}).click();field=f.getByRole('combobox',{name:'\u641c\u7d22\u4ee3\u7801\u8bed\u8a00'});await field.waitFor();await field.click();await p.keyboard.press('Control+a');await p.keyboard.press('Backspace')
   }else if(c.mode==='sv'){
     await pane.click();await pane.evaluate((e,[t,o])=>{const i=e.value.indexOf(t);if(i<0)throw Error('source token');e.setSelectionRange(i+o,i+o)},[c.token,c.offset])
   }else{
     let scope=pane
     if(c.kind==='fence'){
       const block=pane.locator('[data-type=code-block]').first(),code=block.locator(c.mode==='wysiwyg'?'.vditor-wysiwyg__pre > code':'pre:not([data-render]) code:visible').first()
       if(!await code.isVisible())await block.getByText(c.token,{exact:false}).filter({visible:true}).last().click();await code.waitFor();scope=code
     }
     const xy=await scope.evaluate((el,[t,o])=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){
       let i=n.data.indexOf(t);if(i<0)continue;const j=i+o,left=o<t.length,r=document.createRange();r.setStart(n,left?j:j-1);r.setEnd(n,left?j+1:j);const b=r.getBoundingClientRect();if(b.width&&b.height)return [left?b.left+.1:b.right-.1,b.y+b.height/2]
     }throw Error('visible token '+t)},[c.token,c.offset]);const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+xy[0],box.y+xy[1])
   }
   const snap=()=>pane.evaluate(e=>{const a=document.activeElement,s=getSelection(),n=s?.anchorNode;return {activeTag:a?.tagName,activeClass:a?.className,activeField:a instanceof HTMLInputElement||a instanceof HTMLTextAreaElement?a.value:null,value:e instanceof HTMLTextAreaElement?e.value:null,text:e instanceof HTMLTextAreaElement?null:e.innerText,focus:a===e,selected:e instanceof HTMLTextAreaElement?e.value.slice(e.selectionStart,e.selectionEnd):s?.toString(),anchor:n?.textContent,offset:e instanceof HTMLTextAreaElement?e.selectionStart:s?.anchorOffset,focusOffset:e instanceof HTMLTextAreaElement?e.selectionEnd:s?.focusOffset,li:[...e.querySelectorAll('li')].map(x=>x.textContent),images:e.querySelectorAll('img').length}})
   row.before=await snap();assert(c.kind==='native-field'?row.before.activeTag==='INPUT':row.before.focus,'expected editable target')
   await fr().evaluate(()=>{window.qaPasteTrace=[];window.qaPasteActive=false})
   if(c.holdSettle)await fr().evaluate(()=>{
     const nativeTimer=window.setTimeout.bind(window), pending=new Map()
     const gate=window.qaImeSettleGate={held:0,pasteWhileHeld:false,released:0}
     window.setTimeout=(fn,delay,...args)=>{
       if(typeof fn!=='function'||delay!==0||!window.qaCurrentCompositionEnd?.eventPhase)return nativeTimer(fn,delay,...args)
       // Only timers scheduled within this event dispatch. No DOM edit, synthetic
       // clipboard event or change to product controls, assertions or saved bytes.
       const job=()=>{pending.delete(id);gate.released++;fn(...args)}
       const id=nativeTimer(job,2000);pending.set(id,job);gate.held++;return id
     }
     window.qaScheduleSettleRelease=e=>{
       if(!e.isTrusted||!pending.size)return
       gate.pasteWhileHeld=true
       nativeTimer(()=>{for(const [id,job] of [...pending]){clearTimeout(id);job()}},0)
     }
   })
   const session=await ctx.newCDPSession(p)
   try{
    row.stage='live composing paste';await session.send('Input.imeSetComposition',{text:'\u5019',selectionStart:1,selectionEnd:1});await session.send('Input.imeSetComposition',{text:CAND,selectionStart:2,selectionEnd:2});row.tentative=await snap()
    if(c.immediate){
      // A normal paste immediately after real compositionend must not be
      // mistaken for live candidate input by the deferred save lock. The
      // next operation after CDP commit is the actual Ctrl+V, no sleep.
      row.stage='immediate post-end paste';assert.equal(row.puts+row.drafts,0);assert.deepEqual(await fs.readFile(file),original)
      await session.send('Input.insertText',{text:CAND});await p.keyboard.press('Control+v');await p.waitForTimeout(180);row.final=await snap();row.finalTrace=await fr().evaluate(()=>window.qaPasteTrace)
      const end=row.finalTrace.findIndex(e=>e.type==='compositionend'&&e.data===CAND),paste=row.finalTrace.findIndex(e=>e.type==='paste'&&e.trusted&&e.clipboard.text===LATE)
      assert(row.finalTrace.some(e=>e.type==='compositionstart'&&e.trusted));assert(row.finalTrace.some(e=>e.type==='compositionupdate'&&e.data===CAND&&e.trusted));assert(end>=0&&paste>end&&!row.finalTrace[paste].active,'normal paste must follow compositionend')
      if(c.holdSettle){
        row.settleGate=await fr().evaluate(()=>window.qaImeSettleGate)
        assert(row.settleGate.held>0&&row.settleGate.pasteWhileHeld&&row.settleGate.released===row.settleGate.held,'Ctrl+V must fall between compositionend and its settling tasks')
      }
      row.stage='strict immediate save';const [res]=await Promise.all([p.waitForResponse(r=>put(r.request()),{timeout:10000}),p.keyboard.press('Control+s')]);assert.ok(res.ok());assert.equal(await res.finished(),null);row.saved=res.request().postDataJSON()?.text;assert.deepEqual(await fs.readFile(file),bytes(row.saved));assert.equal(row.puts,1)
      row.expected=pre+c.body.replace(c.token,c.token.slice(0,c.offset)+CAND+LATE+c.token.slice(c.offset))+post;assert.equal(row.saved,row.expected);row.pass=true;continue
    }
    await p.keyboard.press('Control+v');await p.waitForTimeout(120);row.early=await snap();row.trace=await fr().evaluate(()=>window.qaPasteTrace)
    assert(row.trace.some(e=>e.type==='compositionstart'&&e.trusted));assert(row.trace.some(e=>e.type==='compositionupdate'&&e.data===CAND&&e.trusted));assert(row.trace.some(e=>e.type==='keydown'&&e.key.toLowerCase()==='v'&&e.trusted))
    const paste=row.trace.find(e=>e.type==='paste');assert(paste?.trusted,'no real paste event');assert(image?paste.clipboard.files===1:paste.clipboard.text===EARLY,'real clipboard data');row.pasteActive=paste.active;row.earlyUploads=row.uploads.length
    if(paste.active&&c.kind!=='native-field'){
      if(!paste.prevented)row.checks.push('live candidate paste was not owned')
      if(row.early.value!==row.tentative.value||row.early.text!==row.tentative.text||row.early.offset!==row.tentative.offset||row.early.focusOffset!==row.tentative.focusOffset||row.early.images!==row.tentative.images)row.checks.push('live candidate or selection changed by paste')
      if(row.earlyUploads)row.checks.push('image upload during live composition')
    }
    if(c.kind==='native-field'&&paste.prevented)row.checks.push('native field paste was intercepted')
    if(paste.active&&c.kind!=='native-field'&&!row.trace.some(e=>e.type==='compositionend')){
      await p.waitForTimeout(cfg.save.draftDelayMs+100);row.beforeExplicitEnd={contentPuts:row.puts,draftPuts:row.drafts,uploads:row.uploads.length}
      if(row.puts||row.drafts||row.uploads.length)row.checks.push('unauthorized write or upload before completing candidate')
      assert.deepEqual(await fs.readFile(file),original);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stat.mtimeNs)
    }
    const endBefore=row.trace.find(e=>e.type==='compositionend');row.endedBeforeExplicit=!!endBefore
    const activeNow=await fr().evaluate(()=>window.qaPasteActive)
    if(activeNow){if(c.cancel)await session.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});else await session.send('Input.insertText',{text:CAND})}
    await p.waitForTimeout(250);row.afterEnd=await snap();row.endTrace=await fr().evaluate(()=>window.qaPasteTrace)
    const end=row.endTrace.filter(e=>e.type==='compositionend').at(-1);row.endData=end?.data;row.contentBeforeEnd=row.puts;row.draftsBeforeNormal=row.drafts
    if(row.puts)row.checks.push('original content PUT before explicit save')
    assert.deepEqual(await fs.readFile(file),original)
    if(!end)row.checks.push('compositionend absent after explicit candidate finish')
    // When Chrome completed the composition before dispatching paste, it owns
    // that completion and the paste is a normal command, not an IME rejection.
    const accepted=!!end&&end.data===CAND?CAND:''
    const earlyAccepted=!paste.active
    if(c.kind==='native-field'){
      row.stage='normal native-field paste';await writeClipboard(false,true);await p.keyboard.press('Control+v');await p.waitForTimeout(cfg.save.draftDelayMs+100);row.final=await snap();row.finalTrace=await fr().evaluate(()=>window.qaPasteTrace)
      if(!row.final.activeField?.includes(LATE))row.checks.push('normal native field paste failed')
      if(row.puts||row.drafts||row.uploads.length)row.checks.push('native field paste wrote document or uploaded asset')
      assert.deepEqual(await fs.readFile(file),original);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stat.mtimeNs)
    }else{
      if(paste.active&&!endBefore&&c.cancel){await p.waitForTimeout(cfg.save.draftDelayMs+100);if(row.drafts)row.checks.push('cancelled live candidate caused draft PUT')}
      row.stage='normal paste after composition';await writeClipboard(c.kind==='image',true);await p.keyboard.press('Control+v');if(c.kind==='image'){
        // A real normal PNG paste must get an upload response. Bounded wait;
        // preserve evidence even if broken composition prevents the upload.
        const deadline=performance.now()+7000;while(!uploadPaths.length&&performance.now()<deadline)await p.waitForTimeout(50)
        await p.waitForTimeout(500)
      }else await p.waitForTimeout(160)
      row.final=await snap();row.finalTrace=await fr().evaluate(()=>window.qaPasteTrace);row.uploadPaths=uploadPaths
      const pasteEvents=row.finalTrace.filter(e=>e.type==='paste'),normalPaste=pasteEvents.at(-1);if(pasteEvents.length!==2||!normalPaste?.trusted||normalPaste.active||!(c.kind==='image'?normalPaste.clipboard.files===1:normalPaste.clipboard.text===LATE))row.checks.push('normal paste did not arrive outside composition')
      row.stage='strict save';const [res]=await Promise.all([p.waitForResponse(r=>put(r.request()),{timeout:10000}),p.keyboard.press('Control+s')]);assert.ok(res.ok());assert.equal(await res.finished(),null);row.saved=res.request().postDataJSON()?.text;assert.deepEqual(await fs.readFile(file),bytes(row.saved));assert.equal(row.puts,1)
      let expected
      if(c.kind==='image'){
        const expectedUploads=earlyAccepted?2:1
        if(row.uploads.length!==expectedUploads||uploadPaths.length!==expectedUploads||uploadPaths.some(x=>x.status!==200||!x.path))row.checks.push('unexpected image upload count or failure')
        for(const [i,u] of uploadPaths.entries())if(u.path){const actual=await fs.readFile(path.join(notes,u.path));assert.equal(await sharp(actual).metadata().then(x=>x.width),32);const raster=await sharp(actual).raw().toBuffer(),wanted=await sharp(pngs[earlyAccepted?i:1]).raw().toBuffer();assert.deepEqual(raster,wanted)}
        // Source mode intentionally inserts Markdown at the current raw
        // line offset; rich modes use an independent image block.
        const separator=c.mode==='sv'?'':'\n\n'
        expected=pre+c.body+accepted+separator+uploadPaths.map(x=>'![image]('+x.path+'#localmd-scale=85)').join(separator)+post
      }else expected=pre+c.body.replace(c.token,c.token.slice(0,c.offset)+accepted+(earlyAccepted?EARLY:'')+LATE+c.token.slice(c.offset))+post
      row.expected=expected;if(row.saved!==expected)row.checks.push('saved Markdown lost/duplicated candidate, paste, or surrounding structure')
    }
    assert.deepEqual(row.checks,[])
   }finally{await session.detach()}
   row.pass=true
  }catch(e){row.error=String(e.message).slice(0,1400);row.currentBytes=await fs.readFile(path.join(notes,c.id+'.md')).then(decode).catch(()=>null)}finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));console.log(c.id,row.pass?'PASS':'FAIL '+row.stage+' '+row.error)}
 }
}finally{
 await ctx?.close();await browser?.close();await svc?.close();const resolved=await fs.realpath(tmp);if(path.dirname(resolved)===await fs.realpath(os.tmpdir())&&path.basename(resolved).startsWith('localmd-ime-paste-'))await fs.rm(resolved,{recursive:true,force:true});if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.ok(report.cases.every(c=>c.pass),'IME paste contract')