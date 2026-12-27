// Exercise the actual owner host and editor. Only disposable synthetic notes are read or written.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,open} from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import sharp from 'sharp'
import {sha256,fixtureConfig,observeSourceRequests,readFixtureFiles,confirmClosed} from './frontend-release-evidence.mjs'
import {createServer} from '../dist/server/server.js'

const temp=await mkdtemp(path.join(os.tmpdir(),'LocalMD-four-ui-')),notes=path.join(temp,'notes')
let service,browser,ctx
const groups=[], errors=[], external=[],writes=[]
const output=process.env.LOCALMD_FOUR_UI_REPORT
if(output){assert(path.isAbsolute(output),'new absolute LOCALMD_FOUR_UI_REPORT required');await(await open(output,'wx')).close()}
const rep={editor:sha256(await readFile('dist/web/editor.html')),groups,errors,external,writes,syntheticDirectory:temp}
const fence=String.fromCharCode(96).repeat(3)
const gap=Array.from({length:25},(_,i)=>'Row '+i+' middle.').join('\n\n')
const text=['# QA Alpha','word QANeedle','[Ordinary](#target)','[Unknown](#absent)','[Heading collision](#footnotes-def-1)',
 'First[^alpha].',gap,'Other[^beta].','- '+String.fromCharCode(96)+'lmd:toggle'+String.fromCharCode(96)+' Fold\n\n  Repeated[^alpha].',
 '## Target','### Heading collision target {#footnotes-def-1}',fence+'mermaid\nflowchart LR\n  A --> B\n'+fence,fence+'js\nconst x = 1;\n'+fence,gap,
 '[^beta]: Second definition.','[^alpha]: First definition.'].join('\n\n')+'\n'
const diagramNote=fence+'mermaid\nflowchart LR\n  NodeA --> NodeB\n'+fence+'\n'
const second='# QA Beta\n\nDelta[^extra].\n\n[^extra]: Distinct definition.\n'
const check=(condition,label,detail)=>{groups.push({label,ok:!!condition,detail});if(!condition)console.error('FAIL',label,JSON.stringify(detail))}
const port=await new Promise((yes,no)=>{const s=net.createServer().once('error',no).listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>yes(p))})})
async function group(label,fn){try{await fn()}catch(e){check(false,label,String(e.stack).split('\n').slice(0,10).join('\n'))}}
try {
  await mkdir(notes);await writeFile(path.join(notes,'Alpha.md'),text);await writeFile(path.join(notes,'Beta.md'),second);await writeFile(path.join(notes,'RoundTrip.md'),diagramNote)
  const cfg=await fixtureConfig(temp,notes,port)
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome',args:['--disable-extensions','--disable-background-networking','--disable-sync']})
  rep.chrome=browser.version();rep.port=port
  ctx=await browser.newContext({colorScheme:'light',viewport:{width:1280,height:750},serviceWorkers:'block'});observeSourceRequests(ctx,writes)
  // Only the isolated fixture server may be reached. No clipboard permissions are requested.
  await ctx.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
  await ctx.addInitScript(()=>{
    if(self!==top)return
    localStorage.setItem('localmd.theme',sessionStorage.getItem('qaTheme')||'dark')
    localStorage.setItem('localmd.ui.searchAsYouType','false')
    // Pause host initialization messages, not iframe creation, layout, CSS or the app's ready signal.
    // This makes its real pre-handshake paint reproducible without relying on CPU load.
    const send=MessagePort.prototype.postMessage,seen=new WeakSet();let pause=true,held=[],newPorts=new WeakSet()
    // Existing frames still need checkpoint/lease/close traffic. Only the
    // newly mounted frame's handshake is paused. Holding every old port can
    // create a close deadlock when that frame has obtained its write lease.
    window.qaPause=()=>{pause=true;newPorts=new WeakSet()}
    window.qaResume=()=>{pause=false;for(const [p,args] of held.splice(0))send.apply(p,args);newPorts=new WeakSet()}
    window.qaPending=()=>held.length
    MessagePort.prototype.postMessage=function(...args){
      if(args[0]?.type==='appearance'&&!args[0]?.widthOnly&&!seen.has(this)){
        seen.add(this);if(pause)newPorts.add(this)
      }
      if(pause&&newPorts.has(this)){held.push([this,args]);return}
      return send.apply(this,args)
    }
  })
  const p=await ctx.newPage();p.setDefaultTimeout(6500);p.on('pageerror',e=>errors.push(e.message))
  const frame=p.frameLocator('iframe.lmd-editor'),ifr=p.locator('iframe.lmd-editor')
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const crumb=n=>p.waitForFunction(n=>document.querySelector('.breadcrumb')?.title==='qa/'+n,n)
  async function open(n){
    if(await p.locator('.breadcrumb').getAttribute('title')==='qa/'+n)return
    await p.keyboard.press('Control+k');const combo=p.getByRole('combobox',{name:'搜索文件'});await combo.fill(n)
    await p.getByRole('option').filter({hasText:n}).first().click();await crumb(n)
  }
  async function paint(label,dark=true){
    try{
      await p.waitForFunction(()=>window.qaPending()>=2)
      await ifr.waitFor({state:'attached'})
      const b=await ifr.boundingBox()
      const pixels=await sharp(await p.screenshot({clip:{x:Math.floor(b.x+b.width*.61),y:Math.floor(b.y+b.height*.54),width:3,height:3}})).removeAlpha().raw().toBuffer()
      const rgb=[...pixels.subarray(0,3)]
      check(await ifr.evaluate(el=>el.inert),'003 '+label+' unfinished frame cannot capture focus')
      check(dark?Math.max(...rgb)<75:Math.min(...rgb)>225,'003 '+label+' pending frame paint',rgb)
    }finally{await p.evaluate(()=>window.qaResume())}
    await ready()
    check(await frame.locator('html').getAttribute('data-theme')===(dark?'dark':'light'),'003 '+label+' final theme')
  }
  await p.goto(service.ticket());await p.locator('.breadcrumb [aria-current="page"]').waitFor()
  const startupPath=await p.locator('.breadcrumb').getAttribute('title')
  console.log('QA_STARTUP_DOCUMENT '+startupPath)
  await group('003 first dark',()=>paint('dark initial'))
  // Catalog/startup ordering can vary. Establish Alpha as the actual active
  // first document; otherwise an initial Beta makes open(Beta) a no-op and
  // there is no second tab/close button to sample.
  await p.evaluate(()=>window.qaResume());await open('Alpha.md');await ready();await crumb('Alpha.md')
  await group('003 switch dark',async()=>{await p.evaluate(()=>window.qaPause());await open('Beta.md');await paint('dark switch');await frame.getByText(/Distinct definition/).first().waitFor({state:'attached'})})
  await group('003 close switch dark',async()=>{
    const inspectClose=()=>p.evaluate(()=>({breadcrumb:document.querySelector('.breadcrumb')?.title,
      tabs:Array.from(document.querySelectorAll('.tab-name'),n=>({name:n.textContent,current:n.getAttribute('aria-current'),description:n.getAttribute('aria-description')})),
      dialogs:Array.from(document.querySelectorAll('dialog[open]'),n=>n.innerText),active:document.activeElement?.outerHTML?.slice(0,240),
      pending:window.qaPending(),status:Array.from(document.querySelectorAll('[role=status]'),n=>n.innerText).slice(0,8)}))
    const prior=await inspectClose()
    await p.evaluate(()=>window.qaPause())
    try{
      await p.locator('.tab.current').getByRole('button',{name:'关闭 Beta.md',exact:true}).click()
      await crumb('Alpha.md')
    }catch(e){console.error('CLOSE_DIAGNOSTIC '+JSON.stringify({prior,after:await inspectClose()}));throw e}
    await paint('dark close')
  })
  await p.evaluate(()=>window.qaResume());await open('Alpha.md');await ready()
  await group('007 global search',async()=>{
    await p.keyboard.press('Control+Shift+f');const dlg=p.getByRole('dialog',{name:'全文搜索'}), input=dlg.getByRole('textbox',{name:'搜索正文'})
    await dlg.getByRole('button',{name:'正则表达式',exact:true}).click()
    for(const [q,kind] of [['[','syntax'],['(','syntax'],['(x+)+','complex'],['QA.*Needle','valid'],[')middle(?:end','wholeSyntax']]){
      if(kind==='wholeSyntax')await dlg.getByRole('button',{name:'全词匹配',exact:true}).click()
      await input.fill(q)
      const returned=p.waitForResponse(r=>r.url()===service.origin+'/api/library/search'&&r.request().postDataJSON().q===q)
      await input.press('Enter');const response=await returned,body=await response.json()
      if(kind==='valid'){await dlg.locator('[data-hit]').first().waitFor();check(response.status()===200&&body.hits.length>0,'007 valid recovery',{status:response.status(),hits:body.hits.length})}
      else {const message=body.message||body.error?.message||body.error;check(response.status()===400&&(kind==='complex'?/复杂/:/无效|语法/).test(message),'007 '+q+' '+kind,{status:response.status(),message});if(typeof message==='string')await dlg.getByText(message,{exact:true}).first().waitFor()}
    }
    await p.keyboard.press('Escape')
  })
  await p.keyboard.press('Escape')
  const preview=frame.locator('.vditor-preview > .vditor-reset:visible')
  const read=async()=>{await p.getByRole('button',{name:'更多',exact:true}).click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()}
  const mode=(name)=>p.getByRole('button',{name,exact:true}).click()
  const surfaces={wysiwyg:'.vditor-wysiwyg__preview',ir:'.vditor-ir__preview',sv:'.vditor-preview',reader:'.vditor-preview'}
  async function mermaid(m){
    const surface=frame.locator(surfaces[m]+':visible .language-mermaid:visible').first()
    await surface.waitFor()
    const values=await surface.evaluate(e=>({label:getComputedStyle(e,'::before').content,source:e.textContent,display:getComputedStyle(e,'::before').display,rendered:!!e.querySelector('img,canvas,svg')}))
    check(/离线.*未渲染|未渲染.*离线/.test(values.label)&&values.display!=='none'&&!values.rendered&&values.source.trim()==='flowchart LR\n  A --> B','009 '+m+' notice and unmodified source',values)
    const plain=frame.locator((m==='sv'||m==='reader'?'.vditor-preview':m==='ir'?'.vditor-ir':'.vditor-wysiwyg')+' code.language-js').first()
    check(!/Mermaid|离线/.test(await plain.evaluate(el=>getComputedStyle(el,'::before').content)),'009 '+m+' ordinary code unaffected')
  }
  await group('009 wysiwyg',async()=>{await mode('所见即所得');await mermaid('wysiwyg')})
  await group('009 ir',async()=>{await mode('即时渲染');await mermaid('ir')})
  await mode('分屏预览')
  await group('009 sv',()=>mermaid('sv'))
  async function foot(m){
    const refs=preview.locator('sup.footnotes-ref > a[href]'),defs=preview.locator('ol.footnotes-defs-ol > li')
    await defs.first().waitFor({state:'attached'});const first=refs.nth(0),other=refs.nth(1),repeat=refs.nth(2)
    const d1=defs.filter({hasText:'First definition'}),d2=defs.filter({hasText:'Second definition'})
    // Observe actual reveal dispatch and final geometry; a success toast alone cannot satisfy this test.
    await preview.evaluate(el=>{window.qaRevealed=null;el.addEventListener('lmd-reveal',e=>window.qaRevealed=e.target)})
    async function jump(origin,target,label){
      await preview.evaluate(()=>window.qaRevealed=null);await origin.click()
      const result=await target.evaluate(e=>{const t=window.qaRevealed,b=e.getBoundingClientRect();return {identical:!!t&&(t===e||t.contains(e)||e.contains(t)),visible:b.height>0&&b.top>=-1&&b.top<innerHeight,href:location.hash}})
      check(result.identical&&result.visible&&!result.href,'008 '+m+' '+label,result)
    }
    check(await preview.locator('sup.footnotes-ref[id],ol.footnotes-defs-ol li[id]').count()===0,'008 '+m+' no author id restored')
    await jump(first,d1,'first→definition');await jump(other,d2,'different→definition');await jump(repeat,d1,'repetition→definition')
    await jump(d1.locator('.vditor-footnotes__goto-ref').nth(0),first,'definition→first')
    const toggle=frame.getByRole('button',{name:'折叠：Fold',exact:true})
    await repeat.evaluate(e=>e.closest('li').scrollIntoView({block:'center'}));await toggle.click();await repeat.waitFor({state:'hidden'})
    await jump(d1.locator('.vditor-footnotes__goto-ref').nth(1),repeat,'definition→second inside fold')
    await jump(d2.locator('.vditor-footnotes__goto-ref').first(),other,'other→matching reference')
    if(m==='reader')check(!(await first.evaluate(el=>el.isContentEditable)),'008 reader links do not grant editing')
    await jump(preview.getByRole('link',{name:'Heading collision'}),preview.locator('h3'),'non-footnote link still resolves explicit heading with same fragment')
    await jump(preview.getByRole('link',{name:'Ordinary'}),preview.locator('h2'),'ordinary heading')
    await preview.getByRole('link',{name:'Unknown'}).click();check(await frame.getByRole('status').filter({hasText:'未找到对应标题'}).isVisible(),'008 '+m+' unknown ordinary heading')
  }
  await group('008 split',()=>foot('split'))
  check(await frame.locator('textarea.vditor-sv').inputValue()===text,'008+009 split source unchanged')
  await read()
  await group('009 reader',()=>mermaid('reader'));await group('008 reader',()=>foot('reader'))
  await read();await open('Beta.md');await mode('分屏预览')
  await group('008 second document',async()=>{
    const link=preview.locator('sup.footnotes-ref a'),def=preview.locator('ol.footnotes-defs-ol>li')
    await def.waitFor({state:'attached'})
    await preview.evaluate(el=>{window.qaRevealed=null;el.addEventListener('lmd-reveal',e=>window.qaRevealed=e.target)})
    await link.click();check(await def.evaluate(e=>e===window.qaRevealed&&e.textContent.includes('Distinct')),'008 new document uses its local targets')
  })
  await group('003 light reload',async()=>{
    await p.evaluate(()=>sessionStorage.setItem('qaTheme','light'));await p.reload();await paint('light reload',false)
  })
  let next
  await group('009 edit-save-reload',async()=>{
    await open('RoundTrip.md');await mode('分屏预览');const sv=frame.locator('textarea.vditor-sv:visible')
    next=diagramNote.replace('NodeB','NodeC')
    assert.equal(await sv.inputValue(),diagramNote)
    assert.deepEqual(writes,[],'earlier read-only and display controls must not commit');await sv.fill(next);await sv.press('Control+s')
    const until=Date.now()+7000;let saved
    do{saved=await readFile(path.join(notes,'RoundTrip.md'),'utf8');if(saved===next&&writes.some(w=>w.status===200))break;await new Promise(r=>setTimeout(r,60))}while(Date.now()<until)
    assert.equal(saved,next)
    await p.reload();await p.evaluate(()=>window.qaResume());await p.locator('.breadcrumb [aria-current="page"]').waitFor();await open('RoundTrip.md');await mode('分屏预览')
    await sv.waitFor();const reopened=await sv.inputValue();assert.equal(reopened,next)
    assert.equal(writes.length,1);assert.equal(writes[0].text,next);assert.equal(writes[0].status,200);rep.saveProof={want:next,disk:saved,reopened}
    const block=preview.locator('.language-mermaid:visible');await block.waitFor()
    check((await block.textContent()).includes('NodeC')&&/离线/.test(await block.evaluate(el=>getComputedStyle(el,'::before').content)),'009 source edits survive save and reload without persisting the label')
  })
  check((await readFile(path.join(notes,'Alpha.md'),'utf8'))===text&&(await readFile(path.join(notes,'Beta.md'),'utf8'))===second,'fixture on-disk notes unchanged')
  check(!errors.length&&!external.length,'offline, no page error',{errors,external})
  rep.fixtureFiles=await readFixtureFiles(notes,[['Alpha.md',text],['Beta.md',second],['RoundTrip.md',next]])
  assert.ok(groups.every(x=>x.ok),'one or more UI groups failed')
}catch(e){rep.failure=String(e.stack||e)}finally{
  try{rep.cleanup=await confirmClosed(ctx,browser,service,port)}catch(e){rep.failure??=String(e.stack||e)}
  const json=JSON.stringify(rep,null,2);if(output)await writeFile(output,json+'\n');console.log(json)
}
if(rep.failure||groups.some(g=>!g.ok)||errors.length||external.length)process.exitCode=1
