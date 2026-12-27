// Real Chrome contract for S4's explicit AST renderer. Uses only temporary synthetic
// note roots. Run on both a frozen pre-cache baseline (QA_EXPECT_AST_CACHE=0)
// and the candidate (default=1). Counts parser calls, not timing speedups.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const tmpParent=await fs.realpath(os.tmpdir())
const explicitOut=process.env.QA_EVIDENCE, cached=process.env.QA_EXPECT_AST_CACHE!=='0'
assert.ok(explicitOut===undefined||explicitOut,'set QA_EVIDENCE to a new JSON result path')
const defaultEvidenceDir=explicitOut===undefined?await fs.mkdtemp(path.join(tmpParent,'LocalMD-ast-native-evidence-')):undefined
const out=explicitOut??path.join(defaultEvidenceDir,'result.json')
let tmp
async function removeOwnedTemp(dir,prefix){
  const proof=await fs.realpath(dir)
  assert.equal(path.dirname(proof).toLowerCase(),tmpParent.toLowerCase())
  assert.ok(path.basename(proof).startsWith(prefix))
  await fs.rm(proof,{recursive:true,force:true,maxRetries:4,retryDelay:150})
}
try{
await (await fs.open(out,'wx')).close()
tmp=await fs.mkdtemp(path.join(tmpParent,'LocalMD-ast-native-contract-'))
const root=path.join(tmp,'notes'),cfg=loadConfig('localmd.example.yaml')
const base='# One\n\nMIDPOINT body\n\n# Two\n\nTail sentinel.\n'
const changed=base.replace('MIDPOINT','MIDPOINTx')
const external=base.replace('Tail sentinel.','External sentinel.')
const demoted=external.replace(/^# /gm,'## ')
const modes=(process.env.QA_MODES||'wysiwyg,ir,sv').split(',')
assert.ok(modes.every(m=>['wysiwyg','ir','sv'].includes(m)))
const labels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const bytes=(m,text)=>m==='ir'?Buffer.from(text):Buffer.from('\ufeff'+text.replaceAll('\n','\r\n'))
const report={version:1,expectedCache:cached,commit:process.env.QA_COMMIT||'unlabelled',
  editorDigest:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),
  editorSha256:crypto.createHash('sha256').update(await fs.readFile('dist/web/editor.html')).digest('hex'),
  os:os.release(),node:process.version,modes,cases:[],errors:[],externalRequests:[],
  definition:'Read-only localLute RenderJSON wrapper logs actual parser calls and exact input. Phases are wall-observed separate interactions; no latency or P95 claim. Native keyboard/click events are trusted. No raw state/selection mutation except caret placement in fixtures.'}
const publish=()=>fs.writeFile(out,JSON.stringify(report,null,2))
let svc,browser,ctx,p
const readyFrame=page=>page.frameLocator('iframe.lmd-editor')
const frameObject=async page=>await (await page.locator('iframe.lmd-editor').elementHandle()).contentFrame()
const area=(page,m)=>readyFrame(page).locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible')
async function ready(page,m) {
  await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  await readyFrame(page).locator('html[data-mode="'+m+'"]').waitFor({state:'attached'})
  await area(page,m).waitFor()
  await readyFrame(page).locator('#editor:not(.locked)').waitFor()
  assert.ok(await area(page,m).evaluate(e=>e instanceof HTMLTextAreaElement?!e.readOnly&&!e.disabled:e.isContentEditable))
}
async function choose(page,m){
  const actual=await (await frameObject(page)).evaluate(()=>document.documentElement.dataset.mode)
  if(actual!==m)await page.getByRole('button',{name:labels[m],exact:true}).click()
  await ready(page,m)
}
async function open(page,name,m){
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox').first().fill(name+'.md')
  await page.getByRole('option').filter({hasText:name+'.md'}).first().click()
  await page.waitForFunction(n=>document.title===n,name)
  await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  await choose(page,m)
}
async function place(page,m,word){
  await area(page,m).evaluate((e,word)=>{
    e.focus()
    if(e instanceof HTMLTextAreaElement){
      const i=e.value.indexOf(word);if(i<0)throw Error('missing source marker')
      e.setSelectionRange(i+word.length,i+word.length);return
    }
    const walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
    for(let n=walk.nextNode();n;n=walk.nextNode()){
      const i=n.data.indexOf(word);if(i<0)continue
      const range=document.createRange();range.setStart(n,i+word.length);range.collapse(true)
      const s=getSelection();s.removeAllRanges();s.addRange(range);return
    }
    throw Error('missing rich marker '+word)
  },word)
}
async function headings(page,m){
  if(m==='sv')return [...(await area(page,m).inputValue()).matchAll(/^(#{1,6}) (One|Two)$/gm)].map(x=>x[1].length)
  return area(page,m).locator('h1,h2,h3,h4,h5,h6').evaluateAll(es=>es.map(e=>Number(e.tagName.slice(1))))
}
async function expectBody(page,m,word){
  await area(page,m).evaluate(e=>e.focus())
  const fr=await frameObject(page)
  await fr.waitForFunction(([sel,w])=>{
    const e=document.querySelector(sel);return (e?.value??e?.textContent??'').includes(w)
  },[m==='sv'?'textarea.vditor-sv':'.vditor-'+m+' > .vditor-reset',word])
}
async function action(page,m,name){
  // Actual pointer-click of the heading toolbar control and its menu item.
  await place(page,m,'MIDPOINT')
  const button=readyFrame(page).locator('.lmd-heading-expand')
  await button.waitFor();assert.ok(await button.isEnabled())
  await button.click()
  const menu=readyFrame(page).locator('#lmd-heading-levels')
  await menu.waitFor()
  await menu.locator('button[data-lmd-heading-action="'+name+'"]').click()
  await menu.waitFor({state:'hidden'})
}
function spy(){
  if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');return}
  const s=window.qaAst={frame:crypto.randomUUID(),instances:0,calls:[],keys:[],inputs:0}
  window.addEventListener('keydown',e=>{if(e.isTrusted)s.keys.push(e.key)},true)
  window.addEventListener('input',e=>{if(e.isTrusted)s.inputs++},true)
  const seen=new WeakSet()
  let bridge
  Object.defineProperty(window,'localLute',{configurable:true,get(){return bridge},set(decorate){
    bridge=(...args)=>{
      const instance=decorate(...args)
      if(seen.has(instance))return instance
      seen.add(instance)
      const id=++s.instances, original=instance.RenderJSON
      instance.RenderJSON=function(text,...other){
        const r={id,text,ok:false};s.calls.push(r)
        try{const result=original.call(this,text,...other);r.ok=true;return result}
        catch(e){r.error=String(e);throw e}
      }
      return instance
    }
  }})
}
async function stats(page){
  return (await frameObject(page)).evaluate(()=>window.qaAst)
}
try {
  await fs.mkdir(root)
  for(const m of modes){
    await fs.writeFile(path.join(root,m+'-main.md'),bytes(m,base))
    await fs.writeFile(path.join(root,m+'-twin.md'),bytes(m,base))
  }
  await fs.writeFile(path.join(root,'000-start.md'),'# Bootstrap\n')
  cfg.roots=[{id:'ast-native',path:root,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false
  cfg.ui.mode='wysiwyg';cfg.save={...cfg.save,mode:'manual',draftDelayMs:200,draftMaxWaitMs:500}
  const sock=net.createServer()
  await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r))
  cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
  svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({channel:'chrome',headless:true});report.chrome=browser.version()
  for(const m of modes){
    const name=m+'-main',twin=m+'-twin',file=path.join(root,name+'.md'),twinFile=path.join(root,twin+'.md')
    const row={mode:m,pass:false,phases:[],requests:[]};report.cases.push(row)
    const originalMtime=(await fs.stat(file,{bigint:true})).mtimeNs
    ctx=await browser.newContext({viewport:{width:1366,height:860}})
    await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.externalRequests.push(r.request().url());return r.abort()})
    await ctx.addInitScript(spy);p=await ctx.newPage();p.setDefaultTimeout(12000)
    p.on('pageerror',e=>report.errors.push({mode:m,message:e.message}))
    p.on('request',q=>{if(q.method()==='PUT'){const u=new URL(q.url());if(u.pathname.endsWith('/content')||u.pathname.includes('/drafts/'))row.requests.push({path:u.pathname,method:q.method()})}})
    try{
      await p.goto(svc.ticket())
      await p.getByRole('button',{name:'设置',exact:true}).first().waitFor()
      await open(p,name,m)
      assert.deepEqual(await headings(p,m),[1,1])
      assert.equal(await area(p,m).isVisible(),true)
      async function phase(label,prior,fn,{exact,all,none=false,level=[1,1],pause=600}={}){
        const before=await stats(p), start=row.requests.length
        assert.ok(before.instances>0,'Lute spy was not installed '+label)
        const segment={label,frame:before.frame,instances:before.instances};row.phases.push(segment)
        try{
          await fn();await p.waitForTimeout(pause)
          const after=await stats(p);assert.equal(after.frame,before.frame,'unexpected document remount in phase')
          segment.calls=after.calls.slice(before.calls.length)
          segment.exactPrior=segment.calls.filter(v=>v.text===prior).length
          segment.inputCount=after.inputs-before.inputs
          segment.keys=after.keys.slice(before.keys.length)
          segment.requests=row.requests.slice(start)
          segment.levels=await headings(p,await (await frameObject(p)).evaluate(()=>document.documentElement.dataset.mode))
          assert.ok(segment.calls.every(x=>x.ok),'RenderJSON failed')
          if(exact!==undefined)assert.equal(segment.exactPrior,exact,label+' exact RenderJSON prior count')
          if(all!==undefined)assert.equal(segment.calls.length,all,label+' total RenderJSON count')
          if(none)assert.equal(segment.requests.length,0,label+' unexpected draft/content PUT')
          assert.deepEqual(segment.levels,level,label+' heading levels')
          segment.pass=true
        }catch(e){segment.error=String(e.stack||e);throw e}
        finally{await publish()}
      }
      const noOp=(label,mode,prior,reused=false)=>phase(label,prior,()=>action(p,mode,'promote'),{exact:reused&&cached?0:1,all:reused&&cached?1:2,none:true})
      await noOp('initial max heading',m,base)
      await noOp('same revision repeated max',m,base,true)
      await phase('reset already accepted baseline',base,()=>action(p,m,'reset'),{all:0,none:true})
      await place(p,m,'MIDPOINT')
      await phase('ordinary navigation',base,async()=>{
        for(const key of ['ArrowRight','ArrowLeft','Shift+ArrowRight','ArrowLeft','End','Home'])await p.keyboard.press(key)
      },{all:0,none:true})
      await place(p,m,'MIDPOINT')
      await phase('ordinary trusted typing',base,async()=>{
        await p.keyboard.type('x',{delay:10});await expectBody(p,m,'MIDPOINTx')
      },{all:0})
      assert.ok(row.phases.at(-1).inputCount>=1,'ordinary typing did not emit trusted input')
      assert.equal(row.requests.filter(v=>v.path.endsWith('/content')).length,0)
      await noOp('edited source new revision must parse',m,changed)
      await noOp('edited revision warm max',m,changed,true)
      await place(p,m,'MIDPOINTx')
      await phase('undo ordinary input',changed,async()=>{
        await p.keyboard.press('Control+z');await expectBody(p,m,'MIDPOINT body')
      })
      await noOp('undo to same source but new revision parses',m,base)
      // Mode change preserves exact source but replaces the live parser/editor
      // projection. Returning to the old mode must not reuse its previous AST.
      const other=m==='sv'?'wysiwyg':'sv'
      await choose(p,other);await noOp('mode switch first prior',other,base)
      await noOp('mode switch same revision warm',other,base,true)
      await choose(p,m);await noOp('returned mode first prior',m,base)
      // Identical text in a different document must not share this AST cache.
      const mainFrame=(await stats(p)).frame
      await open(p,twin,m);assert.notEqual((await stats(p)).frame,mainFrame)
      await noOp('different document identical source must parse',m,base)
      await noOp('different document warm',m,base,true)
      await open(p,name,m);assert.notEqual((await stats(p)).frame,mainFrame)
      await noOp('reopened original document first prior',m,base)
      // Until this point, no original-file PUT and no write to the twin.
      assert.equal(row.requests.filter(v=>v.path.endsWith('/content')).length,0)
      assert.deepEqual(await fs.readFile(file),bytes(m,base))
      assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,originalMtime)
      assert.deepEqual(await fs.readFile(twinFile),bytes(m,base))
      // A real, clean external revision (not a mocked state event).
      await fs.writeFile(file,bytes(m,external));await expectBody(p,m,'External sentinel.')
      await p.waitForTimeout(350)
      await noOp('external revision must parse',m,external)
      await noOp('external revision warm',m,external,true)
      await phase('real heading mutation',external,()=>action(p,m,'demote'),{level:[2,2]})
      // The sole original PUT is an explicit save of the new heading structure.
      assert.equal(row.requests.filter(v=>v.path.endsWith('/content')).length,0)
      await place(p,m,'MIDPOINT')
      const id=new URL(p.url()).searchParams.get('doc')
      assert.ok(id,'missing selected document id')
      const target=svc.origin+'/api/docs/'+encodeURIComponent(id)+'/content'
      const [saved]=await Promise.all([p.waitForResponse(r=>r.url()===target&&r.request().method()==='PUT'),p.keyboard.press('Control+s')])
      assert.equal(saved.status(),200);assert.equal(await saved.finished(),null)
      assert.equal(saved.request().postDataJSON().text,demoted)
      assert.deepEqual(await fs.readFile(file),bytes(m,demoted))
      assert.equal(row.requests.filter(v=>v.path.endsWith('/content')).length,1)
      row.saved={status:saved.status(),exact:demoted,sha256:crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex')}
      await p.reload();await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await choose(p,'sv')
      assert.equal(await area(p,'sv').inputValue(),demoted)
      assert.deepEqual(await headings(p,'sv'),[2,2])
      assert.equal(row.requests.filter(v=>v.path.endsWith('/content')).length,1)
      assert.deepEqual(await fs.readFile(twinFile),bytes(m,base))
      row.reopened=true;row.pass=true
    }catch(e){row.error=String(e.stack||e);row.finalState=await stats(p).catch(()=>null)}
    finally{await p.close();p=null;await ctx.close();ctx=null;await publish();console.log(JSON.stringify({mode:m,pass:row.pass,phases:row.phases.length,error:row.error}))}
  }
  assert.ok(report.cases.every(c=>c.pass),'one or more mode contracts failed')
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.externalRequests,[])
}finally{
  await p?.close().catch(()=>{});await ctx?.close().catch(()=>{});await browser?.close().catch(()=>{});await svc?.close().catch(()=>{})
  await removeOwnedTemp(tmp,'LocalMD-ast-native-contract-')
  tmp=undefined
  report.cleaned=true;await publish()
  // A standalone release invocation still emits actual results even though
  // the automatically allocated evidence is disposable. Explicit output
  // keeps the complete original JSON, including every parser input.
  if(defaultEvidenceDir)console.log(JSON.stringify({automaticAstEvidence:{
    run:path.basename(defaultEvidenceDir),reportSha256:crypto.createHash('sha256').update(await fs.readFile(out)).digest('hex'),
    editorSha256:report.editorSha256,cases:report.cases.map(c=>({
      mode:c.mode,pass:c.pass,reopened:c.reopened,error:c.error,saved:c.saved,
      phases:c.phases.map(p=>({label:p.label,pass:p.pass,exactPrior:p.exactPrior,calls:p.calls?.length,levels:p.levels,requests:p.requests?.length})),
      contentWrites:c.requests.filter(v=>v.path.endsWith('/content')).length
    })),errors:report.errors,externalRequests:report.externalRequests,fixtureCleaned:report.cleaned
  }}))
}
}finally{
  // Also cover setup failures before the existing browser/server try block.
  try{if(tmp)await removeOwnedTemp(tmp,'LocalMD-ast-native-contract-')}
  finally{if(defaultEvidenceDir){
    await removeOwnedTemp(defaultEvidenceDir,'LocalMD-ast-native-evidence-')
    assert.equal(await fs.stat(defaultEvidenceDir).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e}),false)
    console.log(JSON.stringify({automaticAstEvidenceRemoved:true,run:path.basename(defaultEvidenceDir)}))
  }}
}
