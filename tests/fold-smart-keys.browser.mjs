// Isolated native keyboard fixture. Linux uses test-only paths, not Windows launcher config.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-fold-keys-')),notes=path.join(dir,'notes')
const mark=String.fromCharCode(96)+'lmd:toggle'+String.fromCharCode(96)
const raw=['BEFORE','','- Lead','- '+mark+' Parent','  - AChild','  - '+mark+' Inner','    - SECRET','  - TailChild','- Next','','AFTER',''].join('\n')
const scenarios=[
 ['hidden-type','Parent','drag-hidden','X',true],['hidden-cut','Parent','drag-hidden','Control+x',true],['hidden-paste','Parent','drag-hidden','Control+v',true],
 ['drag-tab','Parent','drag-child','Tab',false],['drag-outdent','Parent','drag-reverse','Shift+Tab',false],['drag-soft','Parent','drag-child','Shift+Enter',false],
 ['drag-subtree','Parent','drag-child','Delete',false],['drag-fence','Parent','drag-code','Delete',false],['drag-reverse','Parent','drag-reverse','Enter',false],
 ['plain-range','AChild','selmid','X',false],['title-range','Parent','selmid','X',false],['leaf-pair','AChild','drag-leaves','X',false],
 ['guard-style','Par','drag-format','Enter',false],
 ['typing-tail-forward','Parent','tailForward','Enter',false],['typing-tail-back','Parent','tailBack','Enter',false],
 ['typing-start-forward','Parent','startForward','Enter',false],['typing-start-back','Parent','startBack','Enter',false],
 ['typing-enter','Parent','end','Enter',false],['typing-select','Parent','seltype','Enter',false],['type-break-fast','Parent','end','Shift+Enter',false],
 ['sel-enter','Parent','selmid','Enter',false],['sel-whole','Parent','selall','Delete',true],
 ['child-back','AChild','start','Backspace',false],['sole-del','Parent','end','Delete',false],['sole-back','AChild','start','Backspace',false],['nested-seam','Parent','end','Delete','inner'],
 ['headed','Parent','end','Enter',false],['headed-del','Parent','end','Delete',true],
 ['arrow-type-left','Parent','start','ArrowLeft',true],['arrow-type-up','Next','start','ArrowUp',true],['home-type','Parent','mid','Home',false],
 ['link-mid','Parent','mid','Enter',false],['deep-style','Parent','mid','Enter',false],['soft-mid','Parent','mid','Shift+Enter',false],
 ['rich-end','Parent','end','Enter',false],['rich-mid','Parent','mid','Enter',false],['rich-del','Parent','end','Delete',true],
 ['mixed-end','Parent','end','Enter',false],['mixed-del','Parent','end','Delete',true],['open-soft-title','Parent','end','Shift+Enter',false],
 ['title-mid','Parent','mid','Enter',false],['title-start','Parent','start','Enter',false],
 ['unfold','Parent','start','Backspace',false],['cross','Parent','cross','Delete',true],['held','Parent','end','Delete',true],
 ['close-enter','Parent','end','Enter',true],['close-delete','Parent','end','Delete',true],
 ['close-back','Parent','start','Backspace',true],['open-enter','Parent','end','Enter',false],
 ['open-soft','AChild','end','Shift+Enter',false],['indent','TailChild','end','Tab',false],['outdent','TailChild','end','Shift+Tab',false],
 ['left','Parent','start','ArrowLeft',true],['right','Parent','end','ArrowRight',true],['up','Next','start','ArrowUp',true],['down','Parent','end','ArrowDown',true],
 ['body-back','AChild','mid','Backspace',false],['body-delete','AChild','mid','Delete',false],
 ['open-right-delete','Parent','end','Delete',false],['open-next-back','Next','start','Backspace',false],['open-lead-delete','Lead','end','Delete',false],['next-back','Next','start','Backspace',true],['lead-delete','Lead','end','Delete',true],['inner','Inner','end','Enter','inner'],['selected','AChild','range','Delete',false],
]
const fixtures=['wysiwyg','ir'].flatMap(mode=>scenarios.map(([id,needle,side,key,close])=>({id:id+'-'+mode,mode,needle,side,key,close})))
const allow=new Set(process.argv.slice(2));const cases=fixtures.filter(c=>!allow.size||allow.has(c.id))
function fixture(c){
 if(c.id.startsWith('guard-style-'))return raw.replace(mark+' Parent',mark+' Par**ent**')
 if(c.id.startsWith('drag-'))return raw.replace('  - AChild','\n  ```js\n  const codeBoundary = 5;\n  ```\n\n  - AChild')
 if(c.id.startsWith('leaf-pair-'))return raw.replace('  - AChild','  - AChild\n  - Second')
 if(c.id.startsWith('sole-'))return raw.split('  - '+mark+' Inner')[0]+'- Next\n\nAFTER\n'
 if(c.id.startsWith('nested-seam'))return raw.replace('  - AChild\n','')
 if(c.id.startsWith('headed'))return raw.replace('- '+mark+' Parent\n', '- ## '+mark+' Parent\n\n')
 if(c.id.startsWith('link-mid'))return raw.replace(mark+' Parent',mark+' [Parent](#dest)')
 if(c.id.startsWith('deep-style'))return raw.replace(mark+' Parent',mark+' **_Parent_**')
 if(c.id.startsWith('rich-'))return raw.replace(mark+' Parent',mark+' **Parent**')
 if(c.id.startsWith('mixed-'))return raw.replace('  - AChild','\n  > mixed quote\n  >\n  > second\n  >\n\n  - AChild')
 return raw
}
// Verify Markdown bytes only after the exact document's content PUT has
// completed. Windows atomic replacement can briefly lock/remove the path;
// polling the file during that interval is not a save receipt.
async function requireReceipt(receipt,deadline){
 while(!receipt()&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,40))
 const response=receipt()
 assert.ok(response,'expected document content PUT did not respond')
 return response
}
function verify(c,r){
 const id=c.id.slice(0,-(c.mode.length+1)),raw=r.initial
 const pre=(r.before.text||'').slice(0,r.before.off).replace(/^[\s\u200b]+/u,'')
 const k=pre.length,head='Parent',left=head.slice(0,k),right=head.slice(k)
 let expected=raw
 switch(id){
  case 'plain-range':expected=raw.replace('AChild','AChXd');break
  case 'title-range':expected=raw.replace('Parent','ParXt');break
  case 'leaf-pair':expected=raw.replace('AChild\n  - Second','AXd');break
  case 'drag-fence':assert.ok(r.before.inFence,'one real drag endpoint is inside the rendered fence');break
  case 'drag-subtree':case 'drag-reverse':case 'drag-tab':case 'drag-outdent':case 'drag-soft':assert.match(r.before.selected,/codeBoundary/);break
  case 'hidden-type':case 'hidden-cut':case 'hidden-paste':assert.match(r.before.selected,/Next/);assert.ok(!r.before.selected.includes('SECRET'));assert.equal(r.titleState,'open');break
  case 'typing-enter':expected=raw.replace('Parent','Parent987\n  - NEWITEM');break
  case 'guard-style':assert.match(r.before.selected,/ar/);assert.match(r.before.selected,/en/);assert.equal(r.puts,0);break
  case 'typing-start-forward':case 'typing-start-back':
   assert.equal(r.before.selected,'Pa');expected=raw.replace('- '+mark+' Parent','- NEWITEM\n- '+mark+' rent987');break
  case 'typing-tail-forward':case 'typing-tail-back':assert.equal(r.before.selected,'87');expected=raw.replace('Parent','Parent9\n  - NEWITEM');break
  case 'typing-select':expected=raw.replace('Parent','Parent9\n  - NEWITEM');break
  case 'type-break-fast':expected=raw.replace('Parent','Parent987\n  NEWLINE');break
  case 'sel-enter':expected=raw.replace('Parent','Par\n  - NEWITEMt');break
  case 'title-start':expected=raw.replace('- '+mark+' Parent','- NEWITEM\n- '+mark+' Parent');break
  case 'title-mid':expected=raw.replace('Parent',left+'\n  - NEWITEM'+right);break
  case 'rich-mid':expected=raw.replace('**Parent**','**'+left+'**\n  - **NEWITEM'+right+'**');break
  case 'deep-style':expected=raw.replace('**_Parent_**','**_'+left+'_**\n  - **_NEWITEM'+right+'_**');break
  case 'link-mid':{
    const original='[Parent](#dest)',label='['+right+'](#dest)'
    const start='['+left+'](#dest)\n  - '
    const alternatives=[raw.replace(original,start+'NEWITEM'+label),raw.replace(original,start+'[NEWITEM'+right+'](#dest)')]
    assert.ok(alternatives.includes(r.source),'both link halves keep the original target and all label text');expected=r.source;break
  }
  case 'rich-end':case 'open-enter':case 'headed':expected=raw.replace('  - AChild','  - NEWITEM\n  - AChild');break
  case 'mixed-end':expected=raw.replace('  > mixed quote','  NEWITEM\n\n  > mixed quote');break
  case 'inner':expected=raw.replace('  - TailChild','  - NEWITEM\n  - TailChild');break
  case 'close-enter':expected=raw.replace('- Next','- NEWITEM\n- Next');break
  case 'open-soft-title':expected=raw.replace('Parent','Parent\n  NEWLINE');break
  case 'soft-mid':expected=raw.replace('Parent',left+'\n  NEWLINE'+right);break
  case 'open-soft':expected=raw.replace('AChild','AChild\n    NEWLINE');break
  case 'unfold':expected=raw.replace(mark+' Parent','Parent');assert.equal(r.undoFolds,2);assert.equal(r.redoFolds,1);break
  case 'indent':expected=raw.replace('  - TailChild','    - TailChild');break
  case 'outdent':expected=raw.replace('  - TailChild','- TailChild');break
  case 'arrow-type-left':expected=raw.replace('Lead','LeadZ');break
  case 'arrow-type-up':case 'home-type':expected=raw.replace('Parent','ZParent');break
  case 'open-next-back':expected=raw.replace('TailChild\n- Next','TailChildNext');break
  case 'body-back':case 'body-delete':{
    const pos=k-(id==='body-back'?1:0);expected=raw.replace('AChild','AChild'.slice(0,pos)+'AChild'.slice(pos+1));break
  }
  case 'selected':expected=raw.replace('AChild','AChil');break
 }
 assert.equal(r.source,expected,'split source')
 assert.equal(r.saved,expected,'saved Markdown on disk')
 if(r.reopened!==undefined)assert.equal(r.reopened,expected,'source survives reload')
 if(['close-delete','next-back','lead-delete','close-back','held','cross','rich-del','mixed-del','headed-del'].includes(id)){
   assert.equal(r.titleState,'open');assert.equal(r.puts,0,'revealing hidden content is view-only')
 }
 if(id==='open-enter')assert.equal(r.undoLis,7,'undo typing + undo Enter restores original items')
 if(/^(hidden-|drag-)/.test(id))assert.equal(r.puts,0,'guard does not create any writes')
 assert.ok(r.keys.some(([key,t])=>key===c.key.split('+').at(-1)&&t),'trusted editor input')
 assert.ok(r.after.inVisibleText,'visible caret')
}
const report={cases:[],errors:[],external:[],platform:process.platform};let browser,ctx,svc
try{
 await fs.mkdir(notes);for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),fixture(c))
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
 cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual'
 const srv=net.createServer();await new Promise((r,j)=>srv.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=srv.address().port;await new Promise(r=>srv.close(r))
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE,headless:true}:{channel:'chrome',headless:true})
 report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1400,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else {window.qaTrusted=[];window.addEventListener('keydown',e=>window.qaTrusted.push([e.key,e.isTrusted]),true)}})
 if(cases.some(c=>c.id.startsWith('hidden-paste-')))await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin});
 const p=await ctx.newPage();let writes=0;p.on('request',r=>{if(r.method()==='PUT')writes++});p.setDefaultTimeout(20000);p.on('pageerror',e=>report.errors.push(e.message));await p.goto(svc.ticket());await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const catalog=await p.evaluate(async()=>{const response=await fetch('/api/catalog');if(!response.ok)throw new Error('catalog '+response.status);return response.json()})
 for(const c of cases){
  const file=path.join(notes,c.id+'.md'),r={id:c.id,initial:fixture(c),contentPuts:0,draftPuts:0};report.cases.push(r)
  const doc=catalog.docs.find(d=>d.path===c.id+'.md');assert(doc,'catalog fixture')
  const target=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content'
  const draftPrefix=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/drafts/'
  const isContentPut=req=>req.method()==='PUT'&&req.url()===target
  const initialStat=await fs.stat(file,{bigint:true});let receipt
  const request=req=>{
   if(isContentPut(req))r.contentPuts++
   if(req.method()==='PUT'&&req.url().startsWith(draftPrefix))r.draftPuts++
  }
  const response=res=>{if(isContentPut(res.request())&&!receipt)receipt=res}
  p.on('request',request);p.on('response',response)
  const f=p.frameLocator('iframe.lmd-editor'),pane=f.locator('.vditor-'+c.mode+' > .vditor-reset:visible')
  const fr=()=>p.frames().find(f=>f.url().includes('/editor.html'))
  const state=()=>fr().evaluate(()=>{const s=getSelection(),n=s.anchorNode,e=n?.parentElement;return {n:n?.nodeName,text:n?.textContent?.slice(0,150),off:s.anchorOffset,selected:s.toString(),inFence:[s.focusNode,s.anchorNode].some(n=>!!n?.parentElement?.closest('pre code')),inVisibleText:!!e?.getClientRects().length,active:document.activeElement?.className}})
  try{

   await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md');await p.getByRole('option',{name:new RegExp('^'+c.id+'\\.md ')}).click()
   await p.waitForFunction(id=>document.title===id,c.id);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   await p.getByRole('button',{name:c.mode==='ir'?'即时渲染':'所见即所得',exact:true}).click();await pane.waitFor()
   const parent=f.getByRole('button',{name:'折叠：Parent',exact:true}),inner=f.getByRole('button',{name:'折叠：Inner',exact:true});await parent.waitFor()
   if(c.id.startsWith('hidden-paste-'))await p.evaluate(()=>navigator.clipboard.writeText('PASTEREPL'));
   if(c.close)await (c.close==='inner'?inner:parent).click()
   const rect=await pane.evaluate((el,[text,side])=>{let w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),n;while(n=w.nextNode()){const i=n.data.indexOf(text);if(i<0)continue;let r=document.createRange();r.setStart(n,i);r.setEnd(n,i+text.length);let v=r.getBoundingClientRect();if(!v.width||!v.height)continue;return [side==='start'?v.left+.1:side==='end'||side==='range'||side==='selmid'||side==='selall'?v.right-.1:v.x+v.width/2,v.top+v.height/2]}throw Error('missing '+text)},[c.needle,c.side])
   const host=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(host.x+rect[0],host.y+rect[1]);if(c.side==='range')await p.keyboard.press('Shift+ArrowLeft')
   if(c.id.startsWith('typing')||c.id.startsWith('type-break-fast')){
     await p.keyboard.press('End');await p.keyboard.type('987')
     if(/^(?:tail|start)(?:Forward|Back)$/.test(c.side)){
       const fromStart=c.side.startsWith('start'),forward=c.side.endsWith('Forward')
       await p.keyboard.press(fromStart?'Home':'End')
       const moves=fromStart&&!forward?['ArrowRight','ArrowRight']:!fromStart&&forward?['ArrowLeft','ArrowLeft']:[]
       for(const key of moves)await p.keyboard.press(key)
       const extend=forward?'Shift+ArrowRight':'Shift+ArrowLeft'
       await p.keyboard.press(extend)
       // Deliberately let the ordinary 90 ms pending history timer land
       // between two real shift-arrow presses, not before a test assertion.
       await p.waitForTimeout(125)
       await p.keyboard.press(extend)
     }
     if(c.side==='seltype'){await p.keyboard.press('Shift+ArrowLeft');await p.keyboard.press('Shift+ArrowLeft')}
   }
   if(c.side==='selmid'){await p.keyboard.press('ArrowLeft');await p.keyboard.press('Shift+ArrowLeft');await p.keyboard.press('Shift+ArrowLeft')}
   if(c.side==='selall')for(let i=0;i<c.needle.length;i++)await p.keyboard.press('Shift+ArrowLeft')
   if(c.side==='cross'){await p.keyboard.press('Home');await p.keyboard.press('Shift+ArrowDown');await p.keyboard.press('Shift+End')}
   if(c.side.startsWith('drag-')){
     const glyph=async(label,index,right)=>{const [x,y]=await pane.evaluate((el,[text,at,right])=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n
       while(n=w.nextNode()){const i=n.data.indexOf(text);if(i<0)continue;const r=document.createRange();r.setStart(n,i+at);r.setEnd(n,i+at+1);const b=r.getBoundingClientRect(),x=b.x+b.width*(right ? .86 : .14),y=b.y+b.height*.5
         if(b.width&&b.height&&n.parentElement?.contains(document.elementFromPoint(x,y)))return [x,y]
       }throw Error('unhittable glyph '+text)},[label,index,right]);return [host.x+x,host.y+y]}
     const leaves=c.side==='drag-leaves',hidden=c.side==='drag-hidden',partial=c.side==='drag-code'
     const style=c.side==='drag-format'
     const a=await glyph(style?'Par':leaves?'AChild':'Parent',style?1:0,leaves),label=style?'ent':leaves?'Second':hidden?'Next':partial?'codeBoundary':'AChild'
     const b=await glyph(label,style?1:leaves?4:partial?5:label.length-1,true),[from,to]=c.side==='drag-reverse'?[b,a]:[a,b]
     await p.mouse.move(...from);await p.mouse.down();try{await p.mouse.move(...to,{steps:16})}finally{await p.mouse.up()}
   }
   r.before=await state();const keyStart=await fr().evaluate(()=>window.qaTrusted.length),writeStart=writes,keyTime=performance.now();if(c.id.startsWith('held-')){await p.keyboard.down(c.key);await p.keyboard.down(c.key);await p.keyboard.up(c.key)}else await p.keyboard.press(c.key)
   r.keyDispatchMs=Math.round(performance.now()-keyTime);await p.waitForTimeout(110);r.after=await state()
   if(c.id.startsWith('arrow-type')||c.id.startsWith('home-type'))await p.keyboard.insertText('Z')
   if(c.key==='Enter'&&!c.side.startsWith('drag-'))await p.keyboard.insertText('NEWITEM')
   if(c.key==='Shift+Enter'&&!c.side.startsWith('drag-'))await p.keyboard.insertText('NEWLINE')
   await p.waitForTimeout(140)
   r.structure=await pane.evaluate(e=>Array.from(e.querySelectorAll('li')).map(li=>({t:li.childNodes[0]?.textContent?.slice(0,35),parents:[...function*(n){while(n=n.parentElement?.closest('li'))yield n.textContent.slice(0,27)}(li)],fold:li.dataset.lmdFold})))
   const saveStarted=performance.now()
   await p.keyboard.press('Control+s');r.keys=await fr().evaluate(i=>window.qaTrusted.slice(i),keyStart)
   r.titleState=await pane.locator('li[data-lmd-fold]').first().getAttribute('data-lmd-fold',{timeout:400}).catch(()=>null);
   if(/^typing-(?:start|tail)-(?:forward|back)-/.test(c.id)){
     await p.keyboard.press('Control+z');await p.keyboard.press('Control+z');
     await f.getByRole('button',{name:'折叠：Parent987',exact:true}).waitFor();
     assert.equal(await pane.locator('li').count(),7,'undo restores the unsplit title and whole subtree');
     await p.keyboard.press('Control+y');await p.keyboard.press('Control+y');
   }
   if(c.id.startsWith('unfold-')||c.id.startsWith('open-enter-')){
    await p.keyboard.press('Control+z');await p.waitForTimeout(150);r.undoText=await pane.innerText()
    r.undoFolds=await pane.locator('li[data-lmd-fold]').count()
    if(c.id.startsWith('open-enter-')){await p.keyboard.press('Control+z');await p.waitForTimeout(160);r.undoLis=await pane.locator('li').count();await p.keyboard.press('Control+y');await p.waitForTimeout(160)}
    await p.keyboard.press('Control+y');await p.waitForTimeout(150);r.redoText=await pane.innerText();r.redoFolds=await pane.locator('li[data-lmd-fold]').count()
   }
    await p.getByRole('button',{name:'分屏预览',exact:true}).click();const sv=f.locator('textarea.vditor-sv:visible');await sv.waitFor();r.source=await sv.inputValue()
   if(r.source!==r.initial){
    r.save={expected:'write'}
    const res=await requireReceipt(()=>receipt,saveStarted+15000);r.save.status=res.status();r.save.ms=Math.round(performance.now()-saveStarted)
    assert.ok(res.ok(),'content PUT returned '+res.status())
    assert.equal(await res.finished(),null,'incomplete content PUT')
    assert.equal(res.request().postDataJSON()?.text,r.source,'content PUT payload differs from split source')
    assert.equal(r.contentPuts,1,'one content PUT')
   }else{
    // A refused edit or view-only action must not trigger any content/draft PUT.
    // Existing semantic assertions below still decide whether no change was correct.
    r.save={expected:'no-write'}
    await p.waitForTimeout(cfg.save.draftDelayMs+100)
    assert.equal(r.contentPuts,0,'no-change content PUT')
    assert.equal(r.draftPuts,0,'no-change draft PUT')
    assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,initialStat.mtimeNs,'no-change original rewritten')
   }
   r.saved=await fs.readFile(file,'utf8')
   if(c.id.startsWith('open-enter-')||c.id.startsWith('unfold-')){
    await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await p.getByRole('button',{name:'分屏预览',exact:true}).click();r.reopened=await sv.inputValue()
   }
   r.puts=writes-writeStart;verify(c,r);r.observed=true
  }catch(e){r.err=String(e.message).slice(0,1000)}
  finally{p.off('request',request);p.off('response',response);console.log(c.id,r.observed?'observed':r.err);if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(report,null,2))}
 }
}finally{
 await ctx?.close();await browser?.close();await svc?.close();if(path.dirname(dir)===os.tmpdir()&&path.basename(dir).startsWith('localmd-fold-keys-'))await fs.rm(dir,{recursive:true,force:true})
}
assert.ok(report.cases.every(c=>c.observed));assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
