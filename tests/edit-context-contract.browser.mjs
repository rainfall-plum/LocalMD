// S2 context-resolution compatibility contract. Browser/OS clipboard and physical IME
// are separate: the CDP case drives Blink's trusted composition events.
// Baseline and candidate must run against independent temporary fixtures, not real notes.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const quoteInList='- ListParent\n\n  > QuoteInside\n  >\n  > QuoteKeep\n\n- ListTail'
const listInQuote='> - FirstInside\n> - SecondInside\n>   - DeepChild\n>\n> QuoteKeep'
const tableCode='| Left | Right |\n| --- | --- |\n| `CellCode` | OtherCell |\n| BottomA | BottomB |'
const fold='- Lead\n- `lmd:toggle` FoldParent\n  - HIDDEN_SENTINEL\n  - FoldChild\n- NextPeer'
const cross='- CrossLeft\n- CrossRight\n\n> CrossQuote\n>\n> QuoteKeep'
const image='BeforeImage\n\n![solo](sample.png "Title")\n\nAfterImage'
const plain='OnePlain\n\nAnotherPlain'
const long=plain+'\n\n'+Array.from({length:165},(_,i)=>'## Section '+i+'\n\n'+('Ordinary navigation text. '.repeat(30)).trimEnd()).join('\n\n')
const link='[FocusLink](#target "Focus title")\n\n- AnchorList\n- AnchorPeer'
const cases=[], rich=['wysiwyg','ir'], modes=[...rich,'sv']
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const add=(kind,body,ms=modes,extra={})=>ms.forEach(mode=>cases.push({kind,body,mode,id:kind+'-'+mode,...extra}))
add('list-quote',quoteInList)
add('quote-list',listInQuote)
add('table-inline',tableCode)
add('fold-hidden',fold,rich)
add('cross-forward',cross,rich);add('cross-backward',cross,rich)
add('image-selected',image,['wysiwyg'])
add('image-seam',image,rich)
add('input-native',link,['wysiwyg'])
add('input-host',link)
add('switch-pane',plain)
add('readonly',quoteInList,modes,{readonly:true})
add('ime',quoteInList)
add('direction',long)
const wrap=body=>'# Context contract\n\nKEEP_TOP\n\n'+body+'\n\nKEEP_TAIL\n'
const byte=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yfLkAAAAASUVORK5CYII=','base64')
const filter=process.argv.slice(2), selected=cases.filter(c=>!filter.length||filter.some(v=>new RegExp(v).test(c.id)))
assert.ok(selected.length)
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-context-contract-')),notes=path.join(root,'notes'),readonly=path.join(root,'readonly'), out=process.env.QA_EVIDENCE
const report={hash:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),cases:[],errors:[],external:[],cleanup:{}}
const wait=(ms)=>new Promise(r=>setTimeout(r,ms))
const until=async(fn,label,ms=4500)=>{const end=Date.now()+ms;do{const x=await fn();if(x)return x;await wait(60)}while(Date.now()<end);throw Error('timeout: '+label)}
let svc,browser,ctx
try{
  await fs.mkdir(notes);await fs.mkdir(readonly);await fs.writeFile(path.join(notes,'sample.png'),png)
  for(const c of selected)await fs.writeFile(path.join(c.readonly?readonly:notes,c.id+'.md'),byte(wrap(c.body)))
  const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
  cfg.roots=[{id:'qa',path:notes,access:'edit'},{id:'read',path:readonly,access:'read'}]
  Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
  Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450})
  cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.ui.mode='wysiwyg'
  const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
  svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-component-update','--disable-sync']});report.chromium=browser.version()
  ctx=await browser.newContext({viewport:{width:1360,height:860}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
  await ctx.addInitScript(()=>{
    if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
    window.qaContext={keys:[],input:0,large:0,composition:[],keyTargets:[]}
    const s=window.qaContext
    window.addEventListener('input',()=>s.input++,true)
    window.addEventListener('keydown',e=>{if(e.isTrusted)s.keys.push(e.key);s.keyTargets.push({key:e.key,tag:e.target?.nodeName,inside:!!e.target?.closest?.('.vditor-reset,.vditor-sv'),trusted:e.isTrusted})},true)
    for(const name of ['compositionstart','compositionupdate','compositionend'])window.addEventListener(name,e=>s.composition.push({name,data:e.data,trusted:e.isTrusted}),true)
    let adapter
    Object.defineProperty(window,'localLute',{configurable:true,get(){return adapter},set(prepare){adapter=(...args)=>{const l=prepare(...args);for(const n of ['VditorDOM2Md','VditorIRDOM2Md']){if(typeof l[n]!=='function')continue;const old=l[n].bind(l);l[n]=(...a)=>{if(typeof a[0]==='string'&&a[0].length>=100000)s.large++;return old(...a)}}return l}}})
  })
  for(const c of selected){
    const p=await ctx.newPage(), file=path.join(c.readonly?readonly:notes,c.id+'.md'),original=await fs.readFile(file)
    const r={id:c.id,requestedMode:c.mode,stage:'open',puts:[],status:[]};report.cases.push(r)
    let id,actualMode=c.mode
    p.setDefaultTimeout(9500)
    p.on('pageerror',e=>report.errors.push({id:c.id,message:e.message}))
    p.on('request',q=>{const u=new URL(q.url());if(q.method()==='PUT'&&/\/(content$|drafts\/)/.test(u.pathname))r.puts.push(u.pathname.endsWith('/content')?'content':'draft')})
    p.on('response',q=>{const u=new URL(q.url());if(q.request().method()==='PUT'&&/\/(content$|drafts\/)/.test(u.pathname))r.status.push([u.pathname.endsWith('/content')?'content':'draft',q.status()])})
    const fr=()=>p.frames().find(f=>f.url().includes('/editor.html')), f=p.frameLocator('iframe.lmd-editor'), ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    const mode=async m=>{const b=p.getByRole('button',{name:labels[m],exact:true});if(!await b.isVisible()||!await b.isEnabled()){assert.ok(c.readonly);return fr().evaluate(()=>document.documentElement.dataset.mode)}
      await b.click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();return m}
    const pane=()=>f.locator(actualMode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+actualMode+' > .vditor-reset:visible')
    const clickWord=async(word,end=false)=>{
      const el=pane()
      if(actualMode==='sv'){await el.click();await el.evaluate((e,[word,end])=>{const i=e.value.indexOf(word);if(i<0)throw Error('missing '+word);e.setSelectionRange(i+(end?word.length:0),i+(end?word.length:0))},[word,end]);return}
      // Pointer at an actual painted character. DOM is used only to calculate coordinates.
      await el.evaluate((e,word)=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode())if(n.data.includes(word)&&n.parentElement?.getClientRects().length){n.parentElement.scrollIntoView({block:'center'});return}throw Error('no visible '+word)},word)
      const pt=await el.evaluate((e,[word,end])=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){const at=n.data.indexOf(word);if(at<0)continue;const r=document.createRange();const i=at+(end?word.length-1:0);r.setStart(n,i);r.setEnd(n,i+1);const b=r.getBoundingClientRect();if(b.width&&b.height&&n.parentElement?.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))return [b.x+b.width*(end?.8:.2),b.y+b.height/2]}throw Error('no glyph '+word)},[word,end])
      const box=await p.locator('iframe.lmd-editor').boundingBox();await p.mouse.click(box.x+pt[0],box.y+pt[1])
    }
    const snapshot=()=>pane().evaluate(e=>{
      if(e instanceof HTMLTextAreaElement)return {focused:e===document.activeElement,start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection,selected:e.value.slice(e.selectionStart,e.selectionEnd),before:e.value.slice(Math.max(e.selectionStart-28,0),e.selectionStart),after:e.value.slice(e.selectionEnd,e.selectionEnd+28)}
      const s=getSelection(),r=s.rangeCount?s.getRangeAt(0):null;
      const ep=n=>{if(!e.contains(n))return null;const el=n instanceof Element?n:n.parentElement;return {owner:el?.closest('td,th,pre,blockquote,li,p,h1,h2,h3')?.tagName,context:[...function*(x){while(x&&x!==e){if(/^(LI|OL|UL|BLOCKQUOTE|TABLE|TD|TH|PRE|CODE|P)$/.test(x.tagName))yield x.tagName;x=x.parentElement}}(el)],text:n.textContent?.replace(/\u200b/g,'').slice(0,120)}}
      return {focused:e===document.activeElement,anchor:ep(s.anchorNode),focus:ep(s.focusNode),a:s.anchorOffset,b:s.focusOffset,active:document.activeElement?.tagName,forward:r? s.anchorNode===r.startContainer&&s.anchorOffset===r.startOffset:null,selected:s.toString().replace(/\u200b/g,''),collapsed:s.isCollapsed}
    })
    const key=k=>p.keyboard.press(k)
    async function selectBoundary(reverse,hidden=false){
      // Programmatic setup of two exact source text endpoints; the subsequent
      // structural key is a trusted Chrome event. Not claimed as mouse drag.
      await clickWord(hidden?'FoldParent':'CrossLeft')
      await pane().evaluate((e,[reverse,hidden])=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT),find=t=>{const ww=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=ww.nextNode();n;n=ww.nextNode()){const i=n.data.indexOf(t);if(i>=0&&n.parentElement?.getClientRects().length)return [n,i+2]}throw Error('missing '+t)},a=find(hidden?'FoldParent':'CrossLeft'),b=find(hidden?'NextPeer':'CrossQuote');getSelection().setBaseAndExtent(...(reverse?b:a),...(reverse?a:b))},[reverse,hidden])
    }
    const apiDoc=async()=>{const q=await p.request.get(svc.origin+'/api/docs/'+id);assert.equal(q.status(),200);return q.json()}
    try{
      await p.goto(svc.ticket());await ready();await key('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md');await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click();await p.waitForFunction(n=>document.title===n,c.id);await ready()
      id=new URL(p.url()).searchParams.get('doc');assert.ok(id);actualMode=await mode(c.mode);r.actualMode=actualMode
      await pane().waitFor();await wait(200);r.puts=[];r.status=[]
      r.stage='action'
      if(c.kind==='list-quote'){await clickWord('QuoteInside',true);await key('End');r.before=await snapshot();await key('Enter');await p.keyboard.type('QNEW')}
      if(c.kind==='quote-list'){await clickWord('SecondInside',true);r.before=await snapshot();await key('Tab');await p.keyboard.type('QNEW')}
      if(c.kind==='table-inline'){await clickWord('CellCode',true);r.before=await snapshot();await key('Tab');r.afterTab=await snapshot();await p.keyboard.type('TNEW')}
      if(c.kind==='fold-hidden'){const button=f.getByRole('button',{name:'\u6298\u53e0 FoldParent',exact:false});if(await button.count())await button.click();else await f.getByRole('button',{name:/FoldParent/}).first().click();await pane().locator('li[data-lmd-fold=closed]').waitFor();await selectBoundary(false,true);r.before=await snapshot();assert.ok(r.before.selected.endsWith('Ne')&&!r.before.selected.includes('HIDDEN_SENTINEL'));await key('Delete')}
      if(c.kind.startsWith('cross-')){await selectBoundary(c.kind.endsWith('backward'));r.before=await snapshot();assert.ok(r.before.selected.includes('CrossRight'));assert.equal(r.before.forward,c.kind.endsWith('forward'));await key('Tab')}
      if(c.kind==='image-selected'){await pane().locator('img[alt=solo]').click();await f.locator('#lmd-image-selection:visible').waitFor();r.before=await snapshot();await key('Delete')}
      if(c.kind==='image-seam'){await clickWord('AfterImage');await key('Home');r.before=await snapshot();await key('Backspace')}
      if(c.kind==='input-native'){await pane().getByText('FocusLink',{exact:true}).click();const group=f.getByRole('group',{name:'\u94fe\u63a5\u5c5e\u6027',exact:true});if(!await group.isVisible()){await wait(200);if(!await group.isVisible())await key('ArrowRight')}await group.waitFor();const input=group.locator('input').first();await input.click();r.before=await snapshot();for(const k of ['Home','ArrowRight','End','ArrowLeft'])await key(k);r.inputValue=await input.inputValue();assert.equal(r.inputValue,'FocusLink');await key('Escape')}
      if(c.kind==='input-host'){await clickWord('AnchorPeer',true);r.before=await snapshot();await key('Control+k');const field=p.getByRole('combobox').first();await field.fill('ZZZ');r.hostFocused=await field.evaluate(e=>document.activeElement===e);r.lingering=await snapshot();assert.ok(r.hostFocused&&!r.lingering.focused);assert.ok(actualMode==='sv'?r.lingering.start>=0:r.lingering.focus?.context.includes('LI'),'old editor selection remains while host field owns focus');await key('Home');await key('Delete');await key('End');await key('Backspace');r.inputValue=await field.inputValue();assert.equal(r.inputValue,'Z');await key('Escape')}
      if(c.kind==='switch-pane'){await clickWord('OnePlain',true);r.before=await snapshot();const oldPane=await pane().elementHandle();actualMode=await mode(c.mode==='sv'?'ir':'sv');r.oldPaneDisconnected=await oldPane.evaluate(e=>!e.isConnected).catch(()=>true);assert.ok(r.oldPaneDisconnected);await oldPane.dispose();await clickWord('AnotherPlain',true);await key('End');await p.keyboard.type('SNEW');r.switchedMode=actualMode}
      if(c.kind==='readonly'){const editable=await pane().evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly:e.isContentEditable);assert.equal(editable,false);await clickWord('QuoteInside');r.before=await snapshot();for(const k of ['ArrowRight','Shift+ArrowRight','ArrowDown','Backspace','Delete','Tab','Enter','x','Control+s'])await key(k)}
      if(c.kind==='ime'){await clickWord('QuoteInside',true);await key('End');r.before=await snapshot();const session=await ctx.newCDPSession(p);try{await session.send('Input.imeSetComposition',{text:'\u62fc',selectionStart:1,selectionEnd:1});await session.send('Input.imeSetComposition',{text:'\u62fc\u97f3',selectionStart:2,selectionEnd:2});await key('Control+s');await wait(300);r.tentativePuts=r.puts.slice();assert.deepEqual(r.tentativePuts,[]);assert.deepEqual(await fs.readFile(file),original);await session.send('Input.insertText',{text:'\u62fc\u97f3'})}finally{await session.detach()}}
      if(c.kind==='direction'){await clickWord('OnePlain');r.before=await snapshot();await wait(350);await fr().evaluate(()=>{Object.assign(window.qaContext,{keys:[],input:0,large:0,composition:[],keyTargets:[]})});for(let i=0;i<3;i++)for(const k of ['ArrowRight','Shift+ArrowRight','ArrowLeft','End','ArrowDown','ArrowUp','Home'])await key(k)}
      await wait(680);r.after=await snapshot().catch(()=>null);r.stats=await fr().evaluate(()=>window.qaContext);r.actionPuts=r.puts.slice()
      assert.deepEqual(await fs.readFile(file),original,'manual editing silently wrote original')
      let source
      if(!c.readonly){actualMode=await mode('sv');source=await pane().inputValue()}else source=(await apiDoc()).text
      r.source=source
      assert.ok(source.includes('KEEP_TOP')&&source.includes('KEEP_TAIL'),'outer sentinel removed')
      const nochange=['input-native','input-host','readonly','direction'].includes(c.kind)
      if(nochange){assert.equal(source,wrap(c.body));assert.deepEqual(r.actionPuts,[])}
      if(c.kind==='direction'){assert.equal(r.stats.input,0);assert.equal(r.stats.large,0);assert.ok(r.stats.keys.length>=21)}
      if(c.kind==='ime'){assert.ok(r.stats.composition.some(v=>v.name==='compositionstart'&&v.trusted));assert.ok(r.stats.composition.some(v=>v.name==='compositionend'&&v.data==='\u62fc\u97f3'));assert.match(source,/\u62fc\u97f3/)}
      if(c.kind==='fold-hidden')assert.ok(source.includes('HIDDEN_SENTINEL'),'hidden content lost')
      if(c.kind==='image-selected')assert.ok(!source.includes('![solo]')&&source.includes('BeforeImage')&&source.includes('AfterImage'))
      if(c.kind==='switch-pane')assert.ok(source.includes('AnotherPlainSNEW')&&source.includes('OnePlain'))
      const changed=source!==wrap(c.body)
      r.changed=changed
      if(changed&&!c.readonly){
        r.stage='verify durable draft';const durable=await until(async()=>{const d=await apiDoc();return d.drafts.some(x=>x.text===source)},'durable draft');assert.ok(durable)
        r.stage='commit';await pane().focus()
        // The physical file is written before the save receipt can arrive.
        // Await the exact document response, not just a matching disk read.
        const [receipt]=await Promise.all([p.waitForResponse(q=>q.request().method()==='PUT'&&new URL(q.url()).pathname==='/api/docs/'+encodeURIComponent(id)+'/content'),key('Control+s')])
        assert.ok(receipt.ok(),'actual content save response '+receipt.status())
        assert.equal(await receipt.finished(),null,'actual content receipt did not finish')
        assert.equal(receipt.request().postDataJSON().text,source,'content PUT payload differs from source')
        r.commitReceipt={status:receipt.status(),finished:true,payloadExact:true}
        await until(async()=> (await fs.readFile(file)).equals(byte(source)),'exact disk bytes',9000)
        r.diskSha=createHash('sha256').update(await fs.readFile(file)).digest('hex')
        r.stage='reopen';await p.reload();await ready();actualMode=await mode('sv');assert.equal(await pane().inputValue(),source)
      }else{assert.deepEqual(await fs.readFile(file),original);r.diskSha=createHash('sha256').update(original).digest('hex')}
      r.ok=true;r.stage='done'
    }catch(e){r.error=String(e.message).slice(0,500);r.disk=(await fs.readFile(file,'utf8').catch(()=>''));r.debug=await fr()?.evaluate(()=>({text:document.body.innerText.slice(0,700),active:document.activeElement?.tagName,mode:document.documentElement.dataset.mode})).catch(()=>null)}
    finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));console.log(JSON.stringify({id:c.id,ok:r.ok,stage:r.stage,error:r.error,changed:r.changed,actionPuts:r.actionPuts,source:r.source?.slice(0,250),before:r.before?.focus?.context,after:r.after?.focus?.context}))}
  }
}finally{
  report.cleanup.pagesBeforeClose=ctx?.pages().length??0
  await ctx?.close();await browser?.close();await svc?.close()
  if(svc){const port=new URL(svc.origin).port;const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(Number(port),'127.0.0.1',r));await new Promise(r=>s.close(r));report.cleanup.portReleased=true}
  const proof=await fs.realpath(root);if(path.dirname(proof).toLowerCase()===(await fs.realpath(os.tmpdir())).toLowerCase()&&path.basename(proof).startsWith('localmd-context-contract-')){await fs.rm(proof,{recursive:true,force:true,maxRetries:4,retryDelay:100});report.cleanup.fixtureRemoved=true}
  if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
}
assert.ok(report.cases.every(c=>c.ok),JSON.stringify(report.cases.filter(c=>!c.ok).map(c=>[c.id,c.stage,c.error])))
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
if(process.env.QA_BASELINE){
  const base=JSON.parse(await fs.readFile(process.env.QA_BASELINE,'utf8'))
  const old=new Map(base.cases.map(c=>[c.id,c]))
  for(const c of report.cases){
    const b=old.get(c.id);assert.ok(b?.ok,'missing validated baseline '+c.id)
    for(const key of ['actualMode','source','changed','diskSha','inputValue','switchedMode','tentativePuts','hostFocused','oldPaneDisconnected']){
      assert.deepEqual(c[key],b[key],c.id+' diverged: '+key)
    }
    const n=(v,t)=>v.filter(x=>x===t).length
    assert.equal(n(c.puts,'content'),n(b.puts,'content'),c.id+' changed original write count')
    // Draft debounce can vary in scheduling, but no extra draft for a no-op.
    if(!b.actionPuts?.includes('draft'))assert.ok(!c.actionPuts?.includes('draft'),c.id+' new action draft')
    const context=s=>s&&({focused:s.focused,collapsed:s.collapsed,forward:s.forward,selected:s.selected,anchor:s.anchor?.context,focus:s.focus?.context})
    assert.deepEqual(context(c.after),context(b.after),c.id+' changed the observed caret context or selection direction')
  }
}
