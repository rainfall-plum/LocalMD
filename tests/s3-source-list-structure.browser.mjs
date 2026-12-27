// Source-only S3 list structure: actual Chrome keys, exact saved bytes, and
// explicit boundaries that must not create a draft/original write.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const req=createRequire(import.meta.url);req('../node_modules/vditor/dist/js/lute/lute.min.js')
const lute=globalThis.Lute.New()
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const pos=(s,t)=>t==='END'?s.length:s.lastIndexOf(t)+t.length
const one=(id,raw,token,want,options={})=>({id,raw,token,steps:[{key:options.outdent?'Shift+Tab':'Tab',want}],...options})
const cases=[
 one('root-empty-ul','-','END','-'),one('root-empty-ol','1.','END','1.'),
 one('indent-empty-ul','- A\n-','END','- A\n\n  -',{undo:true,protect:true}),
 one('indent-empty-ul-space','- A\n- ','END','- A\n\n  - '),
 one('indent-empty-ol','1. A\n2.','END','1. A\n\n   1.',{undo:true}),
 one('empty-after-child','- A\n  - B\n-','END','- A\n  - B\n  -'),
 one('adjacent-empty-parent','-\n- B','B','-\n  - B'),
 one('adjacent-empty-parent-ol','1.\n2. B','B','1.\n   1. B'),
 one('authored-blank-parent','05.\n\n6. B','B','05.\n\n6. B'),
 one('empty-outdent-loose','- A\n\n  -','END','- A\n\n-',{outdent:true,undo:true}),
 one('task-open-space','- [ ] First\n- [ ] ','END','- [ ] First\n  - [ ] '),
 one('task-checked-space','- [x] First\n- [x] ','END','- [x] First\n  - [x] '),
 one('quote-list','PRE\n\n> - A\n> - B\n\nTAIL','B','PRE\n\n> - A\n>   - B\n\nTAIL',{undo:true}),
 one('quote-empty','> - A\n> -','END','> - A\n>\n>   -'),
 one('quote-nested','> > - A\n> > - B','B','> > - A\n> >   - B'),
 one('preserve-unselected-seq','1. A\n2. B\n3. C','B','1. A\n   1. B\n3. C'),
 one('preserve-selected-jump','1. A\n5. B\n9. C','B','1. A\n\n   5. B\n9. C',{undo:true}),
 one('preserve-repeat-range','1. A\n1. B\n1. C','B','1. A\n   1. B\n   1. C',{endToken:'C',back:true}),
 one('preserve-jump-range','1. A\n5. B\n6. C\n9. D','B','1. A\n\n   5. B\n   6. C\n9. D',{endToken:'C',back:true}),
 one('adopt-tail-number','1. A\n   1. B\n   2. C','B','1. A\n2. B\n\n   2. C',{outdent:true}),
 one('adopt-tail-empty','- A\n  - B\n  -','B','- A\n- B\n\n  -',{outdent:true}),
 one('setext-native','- A\n  -','END','- A\n  -\t'),
 one('softline-native','1. A\n   2.','END','1. A\n   2.\t'),
 one('fenced-native','~~~md\n\n- A\n- B\n\n~~~','B','~~~md\n\n- A\n- B\t\n\n~~~'),
 {id:'deep-ul',raw:'- A\n  - B\n- C',token:'C',steps:[{key:'Tab',want:'- A\n  - B\n  - C'},{key:'Tab',want:'- A\n  - B\n    - C'},{key:'Tab',want:'- A\n  - B\n    - C'}]},
 {id:'deep-ol',raw:'1. A\n   1. B\n2. C',token:'C',steps:[{key:'Tab',want:'1. A\n   1. B\n   2. C'},{key:'Tab',want:'1. A\n   1. B\n      1. C'},{key:'Tab',want:'1. A\n   1. B\n      1. C'}]}
]
const large=n=>Array.from({length:n},(_,i)=>'- Item'+i+' '+ 'x'.repeat(91)).join('\n')
const small=large(600),big=large(700)
const target='Item300'
cases.push(one('list-budget-60k',small,target,small.replace('\n- '+target,'\n  - '+target)),one('list-budget-70k',big,target,big),one('fence-budget-native','~~~md\n\n'+big+'\n\n~~~',target,'~~~md\n\n'+big.replace(target,target+'\t')+'\n\n~~~'))
// Source-offset and parser-budget regressions. The existing fence-budget-native
// above covers the same early 70k fenced negative; do not count it twice.
const farProse='Plain prose.\n\n'.repeat(11000),largeTail='plain prose\n\n'.repeat(11000)
const farList=farProse+'- Parent\n- '+('Alpha row\n- ').repeat(6000)+'Target\n'
const closedHead='\x60\x60\x60js\nx\n\x60\x60\x60\n\n- A\n- BETA\n\n',closedLarge=closedHead+largeTail
const literalLarge='~~~md\n\n- A\n- BETA\n\n~~~\n\n'+largeTail
const plainLate=farProse+'Ordinary words.',shortLate=farProse+'- A\n- BETA'
const unresolved='~~~md\n\n'+farProse+'- A\n- BETA\n\n~~~'
const nearWitness=closedHead+largeTail.slice(0,131071-closedHead.length)
const indentedCode=big.split('\n').map(x=>'    '+x).join('\n')
cases.push(
 one('far-list-budget-protected',farList,'Tar',farList),
 one('closed-fence-large-tail-list',closedLarge,'BE',closedLarge.replace('\n- BETA\n','\n  - BETA\n')),
 one('open-fence-large-tail-native',literalLarge,'BE',literalLarge.replace('BETA','BE\tTA'),{native:true}),
 one('far-ordinary-text-native',plainLate,'Ord',plainLate.replace('Ordinary','Ord\tinary'),{native:true}),
 one('far-short-list-unmodified',shortLate,'BE',shortLate.replace('\n- BETA','\n  - BETA')),
 one('late-unknown-listlike-protected',unresolved,'BE',unresolved),
 one('near-witness-budget-list',nearWitness,'BE',nearWitness.replace('\n- BETA\n','\n  - BETA\n')),
 one('early-indented-code-native',indentedCode,'Item300',indentedCode.replace('Item300','Item300\t'),{native:true})
)
// Keep independently selected test runs reproducible while full default runs
// every displayed case. No test edits alter the actual application.
const selected=cases.filter(c=>process.argv.length<3||process.argv.slice(2).includes(c.id))
assert.ok(selected.length)
const root=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-s3-source-')),notes=path.join(root,'notes'),out=process.env.QA_EVIDENCE
const report={cases:[],pageErrors:[],external:[],editorCsp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim()}
let service,browser,ctx
try{
  await fs.mkdir(notes)
  for(const c of selected)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.raw))
  await fs.writeFile(path.join(notes,'000-start.md'),bytes('Bootstrap.'))
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')});cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.save.mode='manual';cfg.ui.mode='sv'
  const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,channel:'chrome',args:['--disable-background-networking','--disable-sync']})
  report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1366,height:900}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{report.external.push(r.request().url());return r.abort()})
  await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','false');else{window.s3Keys=[];addEventListener('keydown',e=>window.s3Keys.push({key:e.key,trusted:e.isTrusted,shift:e.shiftKey}),true)}})
  const boot=await ctx.newPage();await boot.goto(service.ticket());await boot.locator('.sidebar').waitFor()
  const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return (await r.json()).docs});await boot.close()
  for(const c of selected){
    const p=await ctx.newPage(),r={id:c.id,stages:[],contentPuts:0,draftPuts:0};report.cases.push(r)
    p.setDefaultTimeout(18000);p.on('pageerror',e=>report.pageErrors.push({id:c.id,error:e.message}))
    const file=path.join(notes,c.id+'.md'),f=p.frameLocator('iframe.lmd-editor'),area=f.locator('textarea.vditor-sv:visible')
    const frame=()=>p.frames().find(x=>x.url().includes('/editor.html'))
    const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    const snapshot=()=>area.evaluate(e=>({text:e.value,start:e.selectionStart,end:e.selectionEnd,direction:e.selectionDirection,focused:document.activeElement===e}))
    try{
      r.stage='open';const id=docs.find(d=>d.path===c.id+'.md')?.docId;assert.ok(id)
      const url=new URL(service.origin);url.searchParams.set('doc',id);const targetUrl=service.origin+'/api/docs/'+encodeURIComponent(id)+'/content',draftPrefix=service.origin+'/api/docs/'+encodeURIComponent(id)+'/drafts/'
      await p.goto(url.href);await p.waitForFunction(t=>document.title===t,c.id);await ready()
      if(!await area.isVisible()){await p.getByRole('button',{name:'分屏预览',exact:true}).click();await ready()}
      assert.equal(await area.inputValue(),c.raw)
      p.on('request',q=>{if(q.method()==='PUT'&&q.url()===targetUrl)r.contentPuts++;if(q.method()==='PUT'&&q.url().startsWith(draftPrefix))r.draftPuts++})
      await area.click();const a=pos(c.raw,c.token),b=c.endToken?pos(c.raw,c.endToken):a
      await area.evaluate((e,v)=>e.setSelectionRange(v.a,v.b,v.back?'backward':'forward'),{a,b,back:!!c.back})
      const original=await snapshot();assert.ok(original.focused);assert.deepEqual([original.start,original.end],[a,b])
      r.stage='keys'
      for(const step of c.steps){
        const before=await snapshot(),started=performance.now();await p.keyboard.press(step.key)
        const actual=await snapshot()
        assert.equal(actual.text,step.want,'source exact bytes')
        let wantStart=pos(step.want,c.token),wantEnd=c.endToken?pos(step.want,c.endToken):wantStart
        if(c.native||c.id==='fenced-native'||c.id==='fence-budget-native')wantStart=wantEnd=pos(step.want,c.token)+1
        assert.ok(actual.focused,'source focus must stay in textarea')
        assert.deepEqual([actual.start,actual.end],[wantStart,wantEnd],'caret follows exact source token/current empty row')
        if(c.back)assert.equal(actual.direction,'backward')
        if(before.text===step.want)assert.deepEqual(actual,before,'no-op must preserve exact source/focus/selection')
        r.stages.push({key:step.key,inputToSnapshotMs:Math.round(performance.now()-started),start:actual.start,end:actual.end,direction:actual.direction,changed:before.text!==actual.text})
      }
      const expected=c.steps.at(-1).want,keys=await frame().evaluate(()=>window.s3Keys.filter(x=>x.key==='Tab'))
      assert.equal(keys.length,c.steps.length);assert.ok(keys.every(k=>k.trusted),'native browser trusted key events')
      if(expected!==c.raw){
        if(c.undo){
          await p.waitForTimeout(180);await p.keyboard.press('Control+z');await area.evaluate(e=>e.value);assert.equal(await area.inputValue(),c.raw,'single undo')
          await p.keyboard.press('Control+y');await area.evaluate(e=>e.value);assert.equal(await area.inputValue(),expected,'single redo');r.undoRedo=true
        }
        r.stage='save'
        const [res]=await Promise.all([p.waitForResponse(q=>q.request().method()==='PUT'&&q.url()===targetUrl,{timeout:20000}),p.keyboard.press('Control+s')])
        r.saveStatus=res.status();assert.ok(res.ok(),'save status '+r.saveStatus);assert.equal(await res.finished(),null)
        assert.equal(res.request().postDataJSON()?.text,expected,'saved payload exact')
        assert.deepEqual(await fs.readFile(file),bytes(expected));assert.equal(r.contentPuts,1)
        r.stage='reopen';await p.reload();await ready()
        if(!await area.isVisible()){await p.getByRole('button',{name:'分屏预览',exact:true}).click();await ready()}
        assert.equal(await area.inputValue(),expected);assert.deepEqual(await fs.readFile(file),bytes(expected))
        if(c.protect){
          r.stage='format protection';await p.getByRole('button',{name:'所见即所得',exact:true}).click();await ready()
          r.conversionProtected=await f.locator('#guard').isVisible()
          assert.ok(r.conversionProtected,'empty child normalization must be protected')
          assert.deepEqual(await fs.readFile(file),bytes(expected));assert.equal(r.contentPuts,1)
        }
      }else{
        r.stage='no-op';await p.keyboard.press('Control+s');await p.waitForTimeout(cfg.save.draftDelayMs+150)
        assert.deepEqual(await fs.readFile(file),bytes(c.raw));assert.equal(r.contentPuts,0);assert.equal(r.draftPuts,0)
      }
      r.astBefore=JSON.parse(lute.RenderJSON(c.raw)).Type;r.pass=true
    }catch(e){r.error=e.message.slice(0,600);r.after=await snapshot().then(x=>({...x,textLength:x.text.length,sha256:createHash('sha256').update(x.text).digest('hex'),nearCaret:x.text.slice(Math.max(0,x.start-40),x.end+40),text:x.text.slice(0,350)})).catch(()=>null);r.pass=false}
    finally{await p.close();if(out)await fs.writeFile(out,JSON.stringify(report,null,2));console.log(JSON.stringify({id:c.id,pass:r.pass,error:r.error,stage:r.stage}))}
  }
}finally{
  await ctx?.close();await browser?.close();await service?.close()
  if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
  if(path.dirname(root)===os.tmpdir()&&path.basename(root).startsWith('LocalMD-s3-source-'))await fs.rm(root,{recursive:true,force:true,maxRetries:2})
}
assert.equal(report.cases.length,selected.length);assert.ok(report.cases.every(r=>r.pass));assert.deepEqual(report.pageErrors,[]);assert.deepEqual(report.external,[])
