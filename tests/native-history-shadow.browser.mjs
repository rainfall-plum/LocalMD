// Real Windows Chrome native history shadow contract. All input/undo/redo uses
// actual keyboard and toolbar events; only fixture caret and shadow observers
// are injected. No document replay, source serialization, or new native timer.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
const repo=path.resolve(process.env.LOCALMD_QA_BUILD||process.cwd());process.chdir(repo)
const req=createRequire(path.join(repo,'package.json')),{chromium}=req('playwright')
const {loadConfig}=await import(pathToFileURL(path.join(repo,'dist/server/config.js'))),{createServer}=await import(pathToFileURL(path.join(repo,'dist/server/server.js')))
const candidate=process.env.QA_EXPECT_NATIVE!=='0',out=process.env.QA_EVIDENCE
assert(out,'new evidence path required');await (await fs.open(out,'wx')).close()
const modes=['wysiwyg','ir','sv'],labels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const base='START_KEEP.\n\nMIDPOINT\n\nEND_KEEP.\n',fieldBase=base+'\n```text\nKEEP CODE\n```\n'
const source=s=>base.replace('MIDPOINT','MIDPOINT'+s),bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const all=modes.flatMap(mode=>['fast','slow','pending',...(candidate?['guard','readonly','ime']:[])].map(kind=>({id:mode+'-'+kind,mode,kind})))
if(candidate)all.push({id:'wysiwyg-native-field',mode:'wysiwyg',kind:'field'},{id:'mode-seeds',mode:'wysiwyg',kind:'modes'})
const cases=all.filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id));assert(cases.length)
const temp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-native-history-shadow-')),notes=path.join(temp,'notes'),readonly=path.join(temp,'readonly')
const report={candidate,digest:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),cases:[],errors:[],external:[]}
let server,browser
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2))
function spy(){
  if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
  const qa=window.qaNative={receipts:[],allows:[],boundaries:[],issues:[],inputs:[],keys:[],composition:[],composing:false,deny:false,extra:false,calls:{}}
  let owner,activeToken
  const now=()=>Math.round(performance.now()*10)/10
  const actual=v=>v.currentMode==='sv'?v.sv.element.value:v[v.currentMode].element.textContent
  addEventListener('compositionstart',e=>{qa.composing=true;qa.composition.push(['start',now(),e.isTrusted])},true)
  addEventListener('compositionend',e=>{qa.composing=false;qa.composition.push(['end',now(),e.isTrusted])},true)
  addEventListener('keydown',e=>{if(e.isTrusted)qa.keys.push({key:e.key,t:now(),composing:qa.composing,isComposing:e.isComposing,target:e.target?.nodeName})},true)
  addEventListener('input',e=>{if(e.isTrusted)qa.inputs.push({data:e.data,t:now(),type:e.inputType,isComposing:e.isComposing})},true)
  window.localNativeHistory={
    receipt(v,r){
      owner=v
      const s=v.undo.localHistoryState(v.currentMode)
      if(r.kind==='snapshot'&&(r.step!==r.after.current||r.after.current!==s.current))qa.issues.push('snapshot identity not actual current step')
      if(r.kind==='apply'){
        if(r.phase==='before'){if(activeToken)qa.issues.push('overlapping native apply');activeToken=r.token;if(r.before.current!==s.current)qa.issues.push('before after pop')}
        else {if(activeToken!==r.token)qa.issues.push('apply token changed');activeToken=undefined;if(r.after.current!==s.current)qa.issues.push('after not actual current step')}
      }
      qa.receipts.push({...r,t:now(),actual:actual(v),composing:qa.composing})
    },
    allow(v,d,s){
      const pane=v[v.currentMode].element,editable=v.currentMode==='sv'?!pane.readOnly&&!pane.disabled:pane.isContentEditable
      const allowed=editable&&!qa.composing&&!qa.deny
      qa.allows.push({direction:d,state:s,allowed,t:now()});return allowed
    },
    boundary(v,d,s){qa.boundaries.push({direction:d,state:s,t:now(),actual:actual(v)});if(d==='undo'?s.canUndo:s.canRedo)qa.issues.push('boundary with native history available')},
    availability(){return qa.extra?{undo:true,redo:true}:undefined},
  }
  window.qaNativeState=()=>owner?.undo.localHistoryState(owner.currentMode)
  window.qaNativeRefresh=()=>owner?.undo.localHistoryRefresh(owner)
  const methods=['RenderJSON','Md2HTML','Md2VditorDOM','Md2VditorIRDOM','VditorDOM2Md','VditorIRDOM2Md','SpinVditorDOM','SpinVditorIRDOM']
  const seen=new WeakSet();let bridge
  Object.defineProperty(window,'localLute',{configurable:true,get(){return bridge},set(decorate){bridge=(...args)=>{
    const instance=decorate(...args);if(seen.has(instance))return instance;seen.add(instance)
    for(const method of methods){const original=instance[method];if(typeof original!=='function')continue
      instance[method]=function(...args){qa.calls[method]=(qa.calls[method]||0)+1;return original.apply(this,args)}
    }return instance
  }}})
}
try{
  await fs.mkdir(notes);await fs.mkdir(readonly)
  for(const c of cases)await fs.writeFile(path.join(c.kind==='readonly'?readonly:notes,c.id+'.md'),bytes(c.kind==='field'?fieldBase:base))
  // Keep an ordinary editing root even for a filtered read-only run.
  await fs.writeFile(path.join(notes,'Lobby.md'),'Lobby.')
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'edit',path:notes,access:'edit'},{id:'read',path:readonly,access:'read'}]
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});cfg.lan.sharesFile=path.join(temp,'shares.yaml');cfg.save.mode='manual';cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg'
  const tcp=net.createServer();cfg.server.port=await new Promise((ok,no)=>tcp.once('error',no).listen(0,'127.0.0.1',()=>ok(tcp.address().port)));await new Promise(ok=>tcp.close(ok));assert.notEqual(cfg.server.port,17680)
  server=await createServer(cfg);await server.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version()
  const boot=await browser.newContext(),bp=await boot.newPage();await bp.goto(server.ticket());await bp.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const docs=await bp.evaluate(async()=>(await(await fetch('/api/catalog')).json()).docs);await boot.close()
  for(const c of cases){
    const row={id:c.id,phases:[],saves:[],puts:0,drafts:0,stage:'open'},doc=docs.find(d=>d.path===c.id+'.md');report.cases.push(row);assert(doc)
    const file=path.join(c.kind==='readonly'?readonly:notes,c.id+'.md'),original=await fs.readFile(file),ctx=await browser.newContext({viewport:{width:1366,height:900}})
    await ctx.addInitScript(spy);await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==server.origin,r=>{report.external.push(r.request().url());return r.abort()})
    const p=await ctx.newPage();p.setDefaultTimeout(15000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message));p.on('console',m=>{if(m.type()==='error'&&m.text().includes('LocalMD native history hook failed'))report.errors.push(c.id+': '+m.text())})
    const target=server.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content',draftPrefix=server.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/drafts/'
    p.on('request',r=>{if(r.method()==='PUT'&&r.url()===target)row.puts++;if(r.method()==='PUT'&&r.url().startsWith(draftPrefix))row.drafts++})
    const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(x=>x.url().includes('/editor.html'))
    let mode=c.mode
    const area=()=>f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible')
    const tool=d=>f.locator('.vditor-toolbar [data-type='+d+']').first()
    const ready=async()=>{await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await f.locator('html[data-mode='+mode+']').waitFor();await area().waitFor();if(c.kind!=='readonly')await f.locator('#editor:not(.locked)').waitFor()}
    const choose=async m=>{mode=m;if(!await f.locator('html[data-mode='+m+']').count())await p.getByRole('button',{name:labels[m],exact:true}).click();await ready();await p.waitForTimeout(200)}
    const read=()=>area().evaluate(e=>e instanceof HTMLTextAreaElement?e.value:[...e.querySelectorAll(':scope > p')].map(x=>x.textContent.replaceAll('\u200b','').replace(/\n$/,'')).join('\n\n')+'\n')
    const place=async()=>await area().evaluate(e=>{e.focus();if(e instanceof HTMLTextAreaElement){const at=e.value.indexOf('MIDPOINT')+8;e.setSelectionRange(at,at);return}const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){const at=n.data.indexOf('MIDPOINT');if(at>=0){getSelection().collapse(n,at+8);return}}throw Error('missing MIDPOINT')})
    const stats=()=>fr().evaluate(()=>({qa:window.qaNative,state:window.qaNativeState()}))
    const changeFlag=(name,value)=>fr().evaluate(([k,v])=>{window.qaNative[k]=v},[name,value])
    const settle=()=>p.waitForTimeout(240)
    const phase=async(name,action,expected)=>{row.stage=name;const before=(await stats()).qa.calls;await action();await settle();const got=await read();assert.equal(got,expected,name+' exact plain projection');const after=(await stats()).qa.calls;row.phases.push({name,calls:Object.fromEntries(Object.keys({...before,...after}).map(k=>[k,(after[k]||0)-(before[k]||0)]))})}
    const save=async(expected)=>{const before=row.puts;const pending=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===target,{timeout:15000});const [r]=await Promise.all([pending,p.keyboard.press('Control+s')]);assert.equal(r.status(),200);assert.equal(r.request().postDataJSON().text,expected);assert.equal(await r.finished(),null);assert.deepEqual(await fs.readFile(file),bytes(expected));assert.equal(row.puts,before+1);row.saves.push({text:expected,status:r.status()})}
    let seed,instance
    const ownReceipts=async()=>{const a=await stats();return a.qa.receipts.filter(r=>(r.kind==='snapshot'?r.after.instance:r.before.instance)===instance)}
    try{
      await p.goto(server.ticket());await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await p.goto(server.origin+'/?doc='+encodeURIComponent(doc.docId));await p.waitForFunction(id=>document.title===id,c.id);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await choose(mode)
      const initial=await stats();if(candidate){seed=initial.state.current;instance=initial.state.instance;assert(seed);assert.equal(initial.state.undoDepth,0);assert.equal((await ownReceipts()).filter(r=>r.kind==='snapshot'&&r.classification==='seed').length,1)}
      if(c.kind==='readonly'){
        assert(await area().evaluate(e=>e instanceof HTMLTextAreaElement?e.readOnly:!e.isContentEditable));await changeFlag('extra',true);await fr().evaluate(()=>window.qaNativeRefresh());await area().focus();await p.keyboard.press('Control+z');await p.keyboard.press('Control+y');await settle();assert.equal(await read(),base);assert.equal((await ownReceipts()).filter(r=>r.kind==='apply').length,0);assert.equal(row.puts,0);assert.equal(row.drafts,0);assert.deepEqual(await fs.readFile(file),original)
      }else if(c.kind==='modes'){
        const states=[initial.state];for(const m of ['ir','sv','wysiwyg']){await choose(m);states.push((await stats()).state)}
        assert.equal(new Set(states.map(x=>x.instance)).size,4);assert(states.every(x=>x.undoDepth===0&&x.redoDepth===0));row.seeds=states;assert.deepEqual(await fs.readFile(file),original);assert.equal(row.puts,0);assert.equal(row.drafts,0)
      }else if(c.kind==='field'){
        const before=(await ownReceipts()).length;await f.locator('.vditor-wysiwyg__preview code').first().click();await f.getByRole('button',{name:'代码语言',exact:true}).click();await f.getByRole('button',{name:'手动输入标签…',exact:true}).click()
        const manual=f.getByRole('textbox',{name:'手动输入代码语言',exact:true});await manual.waitFor();const init=await manual.inputValue();await manual.press('End');await p.keyboard.press('Q');assert.equal(await manual.inputValue(),init+'Q');await p.keyboard.press('Control+z');assert.equal(await manual.inputValue(),init);assert.equal((await ownReceipts()).length,before);assert.deepEqual(await fs.readFile(file),original);assert.equal(row.puts,0);assert.equal(row.drafts,0)
      }else{
        await place();await p.keyboard.press('ArrowLeft');await p.keyboard.press('ArrowRight');await settle();if(candidate)assert.equal((await ownReceipts()).length,1,'caret activity is not a new snapshot')
        if(c.kind==='guard'){
          await p.keyboard.press('Control+z');await p.keyboard.press('Control+y');await settle();assert.equal((await stats()).qa.boundaries.length,2);assert.equal((await ownReceipts()).length,1)
          // Exercise only the optional icon interface, not the history engine.
          await changeFlag('extra',true);await fr().evaluate(()=>window.qaNativeRefresh());assert.equal(await tool('undo').evaluate(e=>e.classList.contains('vditor-menu--disabled')),false);await tool('undo').click();await settle();assert.equal((await stats()).qa.boundaries.length,3)
          await changeFlag('extra',false);await fr().evaluate(()=>window.qaNativeRefresh());assert.equal(await tool('undo').evaluate(e=>e.classList.contains('vditor-menu--disabled')),true)
          await place();await changeFlag('deny',true);await p.keyboard.press('Q');await p.keyboard.press('Control+z');await settle();assert.equal(await read(),source('Q'))
          const a=await stats();assert(a.qa.allows.some(r=>r.direction==='undo'&&!r.allowed));assert.equal((await ownReceipts()).filter(r=>r.kind==='apply').length,0)
          await changeFlag('deny',false);await p.keyboard.press('Control+z');await settle();assert.equal(await read(),base);assert.equal((await ownReceipts()).filter(r=>r.kind==='apply'&&r.phase==='after').length,1);assert.equal(row.puts,0);assert.deepEqual(await fs.readFile(file),original)
        }else if(c.kind==='ime'){
          await p.keyboard.press('Q');await settle();const cdp=await ctx.newCDPSession(p)
          try{await cdp.send('Input.imeSetComposition',{text:'候选',selectionStart:2,selectionEnd:2});assert((await stats()).qa.composing);await p.keyboard.press('Control+z');await p.waitForTimeout(70);if((await stats()).qa.composing)await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0})}finally{await cdp.detach()}
          await settle();const a=await stats();assert(a.qa.composition.some(x=>x[0]==='start'&&x[2]));assert(a.qa.keys.some(x=>x.key.toLowerCase()==='z'&&x.composing));assert.equal((await ownReceipts()).filter(r=>r.kind==='apply'&&r.phase==='before'&&r.composing).length,0,'native undo during live candidate');assert(!a.qa.composing);row.afterIME=await read();assert.equal(row.puts,0);assert.deepEqual(await fs.readFile(file),original)
        }else if(c.kind==='pending'){
          row.stage='rapid pending';await p.keyboard.press('Q');await p.keyboard.press('Control+z');await settle();assert.equal(await read(),base)
          if(candidate){const a=await stats(),receipts=await ownReceipts();assert(a.qa.allows.some(x=>x.direction==='undo'&&x.state.pending),'must observe truly pending Undo');assert.equal(receipts.filter(r=>r.kind==='snapshot'&&r.classification!=='seed').length,1);assert.equal(receipts.find(r=>r.kind==='snapshot'&&r.classification!=='seed').origin,'pending');assert.equal(receipts.filter(r=>r.kind==='apply'&&r.phase==='after').length,1)}
          await phase('redo',()=>p.keyboard.press('Control+y'),source('Q'));assert.equal(row.puts,0);await save(source('Q'))
        }else{
          const slow=c.kind==='slow',before=(await stats()).qa.inputs.length
          await phase('typing',async()=>{if(slow){await p.keyboard.type('NEWLIN');await p.waitForTimeout(110);await p.keyboard.type('E')}else await p.keyboard.type('NEWLINE')},source('NEWLINE'))
          const a=await stats(),keys=a.qa.inputs.slice(before).filter(x=>x.type==='insertText');assert.equal(keys.map(x=>x.data).join(''),'NEWLINE');const gaps=keys.slice(1).map((x,i)=>x.t-keys[i].t);row.gaps=gaps
          if(slow)assert(gaps.at(-1)>90,'slow gap was not over 90 ms');else assert(Math.max(...gaps)<90,'fast batch was not fast')
          if(candidate){const r=(await ownReceipts()).filter(x=>x.kind==='snapshot'&&x.classification!=='seed');assert.equal(r.length,slow?2:1,'native batch count');assert(r.every(x=>x.origin==='scheduled'))}
          assert.equal(row.puts,0);await save(source('NEWLINE'))
          await phase('undo1',()=>p.keyboard.press('Control+z'),slow?source('NEWLIN'):base);await save(slow?source('NEWLIN'):base)
          if(slow){await phase('undo2',()=>tool('undo').click(),base);await save(base)}
          await phase('redo1',()=>p.keyboard.press('Control+y'),slow?source('NEWLIN'):source('NEWLINE'));await save(slow?source('NEWLIN'):source('NEWLINE'))
          if(slow){await phase('redo2',()=>tool('redo').click(),source('NEWLINE'));await save(source('NEWLINE'))}
          if(candidate){const r=await ownReceipts(),applies=r.filter(x=>x.kind==='apply'&&x.phase==='after');assert.equal(applies.length,slow?4:2);assert.equal(applies.at(-1).after.current.id,r.filter(x=>x.kind==='snapshot'&&x.classification!=='seed').at(-1).step.id)}
        }
      }
      const final=await stats();row.observation=final;assert.deepEqual(final.qa.issues,[]);row.pass=true
    }catch(e){row.error=String(e.message).slice(0,800);row.observation=await stats().catch(()=>null)}finally{await ctx.close();console.log(c.id,row.pass?'PASS':row.stage+' FAIL '+row.error);await publish()}
  }
}finally{await browser?.close();await server?.close();const dir=await fs.realpath(temp);if(path.dirname(dir)===await fs.realpath(os.tmpdir())&&path.basename(dir).startsWith('LocalMD-native-history-shadow-'))await fs.rm(dir,{recursive:true,force:true,maxRetries:4});await publish()}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[]);assert.ok(report.cases.every(x=>x.pass),'native history shadow failure')
