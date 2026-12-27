// Independent S5 structured selection witness. This test injects only the
// read-only helper into the frozen editor for observations/fixture caret
// placement. Product history-selection.ts and sandbox.ts remain unchanged:
// native same-mode Undo/Redo is real; cross-mode semantic history is
// deliberately NOT claimed until the helper is integrated.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import crypto from 'node:crypto'
import {createRequire} from 'node:module'
import {build} from 'esbuild'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const require=createRequire(import.meta.url)
require('../node_modules/vditor/dist/js/lute/lute.min.js')
const lute=globalThis.Lute.New();lute.SetHeadingID(true)
const out=process.env.QA_EVIDENCE
if(out)await (await fs.open(out,'wx')).close()
// Full native Chrome acceptance is the default. Old-build diagnostic
// sampling must explicitly disable strict native caret assertions (=0).
const strictNative=process.env.QA_STRICT_NATIVE_CARET!=='0'
const usePointer=process.env.QA_POINTER!=='0'
const includeOutdent=process.env.QA_INCLUDE_OUTDENT!=='0'
const fixtureOnly=process.env.QA_FIXTURE_ONLY==='1'
const modes=(process.env.QA_MODES||'wysiwyg,ir,sv').split(',')
const menu={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const bundle=(await build({entryPoints:['editor/history-selection-structured.ts'],bundle:true,write:false,
  format:'iife',globalName:'LocalMDStructuredQA',platform:'browser',target:'chrome130'})).outputFiles[0].text
const report={commit:process.env.QA_COMMIT||'unlabelled',editorDigest:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),
  editorSha:crypto.createHash('sha256').update(await fs.readFile('dist/web/editor.html')).digest('hex'),
  options:{strictNative,usePointer,includeOutdent,fixtureOnly},fixture:[],actual:[],errors:[],external:[],note:'Real Tab/native Undo/Redo content on frozen product, read-only injected mapping plus explicitly identified proof-based test caret placements; native caret exactness recorded separately, no cross-mode ledger claim.'}
const publish=async()=>{if(out)await fs.writeFile(out,JSON.stringify(report,null,2))}
const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-s5-structured-'))
const root=path.join(tmp,'notes')
const byte=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const fixtureCases=[
 {id:'duplicate-nested',source:'# Anchor\n\nPrefix\n\n- Same\n- Same\n  - Same\n  - Same\n- Tail\n\nLast\n',yes:true},
 {id:'author-number',source:'05. Same\n07. Same\n    1. Child\n    2. Child\n08. Tail\n',yes:true},
 {id:'paren-order',source:'1) Repeat\n2) Repeat\n   1) Child\n',yes:true},
 {id:'bullet-dialect',source:'* Parent\n  + Child\n  + Child\n* Tail\n',yes:true},
 {id:'tasks',source:'- [ ] Task\n- [X] Task\n  - [ ] 子任务 😀\n  - [x] Task\n\nTail\n',yes:true},
 {id:'ordered-task',source:'1. [ ] Task\n2. [X] Task\n',yes:true},
 {id:'task-separator',source:'- [ ]   Task\n- [x] Done\n',yes:true},
 {id:'mixed-groups',source:'- First\n- [ ] Task\n- Last\n\nTail\n',yes:true},
 {id:'loose',source:'- Same\n\n- Same\n',yes:true},
 {id:'empty-item',source:'- First\n-\n',yes:true},
 {id:'loose-empty-child',source:'- First\n\n  -\n',yes:true},
 {id:'inline-opaque',source:'- First\n- **Second**\n',yes:false},
 {id:'inline-code-opaque',source:'- First\n- `Second`\n',yes:false},
 {id:'fold-opaque',source:'- `lmd:toggle` Fold\n  - Child\n',yes:false},
 {id:'bare-task-literal',source:'- First\n- [ ]\n',yes:false},
 {id:'empty-task-without-real-checkbox',source:'- [ ] First\n- [ ] \n',yes:false},
 {id:'empty-task-meta-exact',source:'- [ ] First\n- [ ]  \n',yes:true,markup:'<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-" class="vditor-task"><input type="checkbox"> First</li><li data-marker="-" class="vditor-task" data-localmd-empty-task-source=" :ss"><input type="checkbox"> </li></ul>'},
 {id:'empty-task-meta-mismatch',source:'- [ ] \n',yes:false,markup:'<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-" class="vditor-task" data-localmd-empty-task-source=" :ss"><input type="checkbox"> </li></ul>'},
 {id:'wrong-checkbox',source:'- [X] Task\n',yes:false,markup:'<ul data-tight="true" data-marker="-" data-block="0"><li data-marker="-" class="vditor-task"><input type="checkbox"> Task</li></ul>'},
 {id:'hidden-fold',source:'- Parent\n  - Child\n',yes:false,alter:'fold'},
 {id:'painted-preview',source:'- First\n- Child\n',yes:false,alter:'preview'},
 {id:'wrong-marker',source:'- First\n- Child\n',yes:false,alter:'marker'},
 {id:'wrong-indent',source:'- Parent\n    - Child\n',yes:false,projectSource:'- Parent\n  - Child\n'},
 {id:'structure-mismatch',source:'- Same\n  - Child\n- Same\n',yes:false,alter:'reorder'}
]
const actualCases=[
 {id:'ul-repeat',body:'- Same\n- Same',after:'- Same\n  - Same',target:'Same',row:1,offset:2},
 {id:'ol',body:'1. Parent\n2. Target',after:'1. Parent\n   1. Target',target:'Target',row:1,offset:2},
 {id:'task',body:'- [ ] First\n- [X] SECOND',after:'- [ ] First\n  - [X] SECOND',target:'SECOND',row:1,offset:2},
 {id:'empty-task',body:'- [ ] First\n- [ ] ',after:'- [ ] First\n  - [ ] ',target:'',row:1,offset:0},
 {id:'boundary',body:'- Parent\n  - Child',after:'- Parent\n  - Child',target:'Child',row:1,offset:2,noop:true}
]
if(includeOutdent)actualCases.push(
 {id:'ul-outdent',body:'- Parent\n  - Child',after:'- Parent\n- Child',target:'Child',row:1,offset:2,key:'Shift+Tab'},
 {id:'ol-outdent',body:'1. Parent\n   1. Child',after:'1. Parent\n2. Child',target:'Child',row:1,offset:2,key:'Shift+Tab'},
 {id:'task-outdent',body:'- [ ] Parent\n  - [X] Child',after:'- [ ] Parent\n- [X] Child',target:'Child',row:1,offset:2,key:'Shift+Tab'},
 {id:'empty-task-outdent',body:'- [ ] Parent\n  - [ ] ',after:'- [ ] Parent\n- [ ] ',target:'',row:1,offset:0,key:'Shift+Tab'}
)
const wrap=body=>'# Anchor\n\nPrefix\n\n'+body+'\n\nTail.\n'
function sourcePos(body,c){const row=body.split('\n')[c.row],offset=c.target?row.lastIndexOf(c.target)+c.offset:row.length
 return wrap(body).indexOf(body)+body.split('\n').slice(0,c.row).reduce((a,l)=>a+l.length+1,0)+offset}
let browser,ctx,p,svc
async function runFixture(){
 ctx=await browser.newContext({viewport:{width:1280,height:850}})
 p=await ctx.newPage();p.on('pageerror',e=>report.errors.push(String(e.message)))
 await p.setContent('<main></main>');await p.addScriptTag({content:bundle})
 for(const mode of ['wysiwyg','ir'])for(const c of fixtureCases){
   const row={mode,id:c.id,pass:false};report.fixture.push(row)
   try{
    const markup=c.markup??(mode==='ir'?lute.Md2VditorIRDOM(c.projectSource??c.source):lute.Md2VditorDOM(c.projectSource??c.source))
    row.result=await p.evaluate(({source,markup,mode,alter})=>{
      const api=window.LocalMDStructuredQA,t=document.createElement('template');t.innerHTML=markup
      if(alter==='fold')t.content.querySelector('li').setAttribute('data-lmd-fold','closed')
      if(alter==='preview'){const el=document.createElement('span');el.className='vditor-ir__preview';el.textContent='Painted';t.content.querySelector('li:last-child').append(el)}
      if(alter==='marker')t.content.querySelector('li:last-child').setAttribute('data-marker','+')
      if(alter==='reorder'){const ul=t.content.querySelector('ul');ul.append(ul.firstElementChild)}
      const map=api.structuredSelectionMap(t.content,source,mode,false)
      if(!map)return {mapped:false,markup:t.innerHTML}
      const failure=[],mapped=map.labels.map(b=>({kind:b.kind,start:b.start,text:b.text,display:b.display,skip:b.skip}))
      for(const b of map.labels){
       if(b.kind==='heading'){if(api.structuredSourcePoint(map,b.start))failure.push('heading caret exposed');continue}
       let points=0
       for(let n=0;n<=b.text.length;n++){
        const at=b.start+n
        const split=at>0&&at<source.length&&/[\ud800-\udbff]/.test(source[at-1])&&/[\udc00-\udfff]/.test(source[at])
        const q=api.structuredSourcePoint(map,at)
        if(split){if(q)failure.push('split surrogate');continue}
        if(!q||api.structuredPointOffset(map,q.node,q.offset)!==at)failure.push('non-roundtrip '+b.text+'@'+n)
        else points++
       }
       if(!api.structuredSelectionAllowed(map,b.start+b.text.length,b.start))failure.push('backwards direct label')
       if(api.structuredListSelectionAllowed(map,b.start+b.text.length,b.start)!==(b.kind==='list'))failure.push('list-only selection predicate')
       if(b.control){
        if(api.structuredPointOffset(map,b.control.input,0)!==undefined||api.structuredPointOffset(map,b.host,0)!==undefined)failure.push('checkbox/marker selected')
        if(b.skip&&b.start>0&&api.structuredSourcePoint(map,b.start-1))failure.push('source separator selected')
       }
       if(!points)failure.push('no caret point')
      }
      const lists=map.labels.filter(b=>b.kind==='list')
      if(lists.length>1&&api.structuredSelectionAllowed(map,lists[0].start,lists.at(-1).start))failure.push('cross-label range accepted')
      const first=lists.find(b=>b.parts.length&&b.text.length)
      if(first){const before=api.structuredSourcePoint(map,first.start);first.parts[0].node.data+='X'
       if(before&&api.structuredPointOffset(map,before.node,before.offset)!==undefined)failure.push('stale text witness accepted')}
      return {mapped:true,labels:mapped,failure}
    },{source:c.source,markup,mode,alter:c.alter})
    assert.equal(row.result.mapped,c.yes,c.id+' mapped status')
    if(c.yes)assert.deepEqual(row.result.failure,[])
    row.pass=true
   }catch(e){row.error=String(e.stack||e)}
   await publish()
 }
 for(const mode of ['wysiwyg','ir'])for(const variant of ['live-final','detached','extra-attr','not-final','extra-source']){
   const row={mode,id:'editor-tail-'+variant,pass:false};report.fixture.push(row)
   try{
     const source='- First\n- Second\n',markup=mode==='ir'?lute.Md2VditorIRDOM(source):lute.Md2VditorDOM(source)
     row.result=await p.evaluate(({source,markup,mode,variant})=>{
       const api=window.LocalMDStructuredQA,root=document.createElement('pre')
       root.contentEditable='true';root.innerHTML=markup
       const ph=document.createElement('p');ph.setAttribute('data-block','0');ph.textContent='\u200b'
       if(variant==='extra-attr')ph.className='other'
       if(variant==='not-final')root.prepend(ph);else root.append(ph)
       if(variant!=='detached')document.querySelector('main').append(root)
       const s=variant==='extra-source'?source+'\nOther\n':source
       const map=api.structuredSelectionMap(root,s,mode,true)
       const mappedPlaceholder=!!map&&(api.structuredPointOffset(map,ph.firstChild,1)!==undefined||api.structuredPointOffset(map,ph,1)!==undefined)
       const expected=source.indexOf('Second'),point=map&&api.structuredSourcePoint(map,expected)
       const exact=!!point&&api.structuredPointOffset(map,point.node,point.offset)===expected
       root.remove();return {mapped:!!map,mappedPlaceholder,exact}
     },{source,markup,mode,variant})
     assert.equal(row.result.mapped,variant==='live-final')
     assert.equal(row.result.mappedPlaceholder,false)
     if(variant==='live-final')assert.equal(row.result.exact,true)
     row.pass=true
   }catch(e){row.error=String(e.stack||e)}
   await publish()
 }
 await p.close();p=null;await ctx.close();ctx=null
}
const frame=p=>p.frameLocator('iframe.lmd-editor')
const fr=async p=>(await p.locator('iframe.lmd-editor').elementHandle()).contentFrame()
const area=(p,m)=>frame(p).locator(m==='sv'?'textarea.vditor-sv:visible':'.vditor-'+m+' > .vditor-reset:visible')
async function choose(p,m){
 const current=await (await fr(p)).evaluate(()=>document.documentElement.dataset.mode)
 if(current!==m)await p.getByRole('button',{name:menu[m],exact:true}).click()
 await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 await frame(p).locator('html[data-mode="'+m+'"]').waitFor({state:'attached'});await area(p,m).waitFor()
 await frame(p).locator('#editor:not(.locked)').waitFor()
}
async function open(p,name,m){
 await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(name+'.md')
 await p.getByRole('option').filter({hasText:name+'.md'}).first().click()
 await p.waitForFunction(n=>document.title===n,name);await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await choose(p,m)
}
async function observe(p,mode,source,offset,place=false){
 return area(p,mode).evaluate((e,{mode,source,offset,place})=>{
   if(mode==='sv'){
     if(e.value!==source)return {mapped:false,actual:e.value}
     if(place){e.focus();e.setSelectionRange(offset,offset)}
     return {mapped:true,anchor:e.selectionStart,focus:e.selectionEnd}
   }
   const api=window.LocalMDStructuredQA,map=api.structuredSelectionMap(e,source,mode,true)
   if(!map)return {mapped:false,dom:e.innerHTML}
   const point=api.structuredSourcePoint(map,offset)
   if(!point)return {mapped:false,dom:e.innerHTML,at:offset,labels:map.labels.map(b=>[b.start,b.text])}
   if(place){e.focus();const s=getSelection();s.setBaseAndExtent(point.node,point.offset,point.node,point.offset)}
   const s=getSelection(),anchor=api.structuredPointOffset(map,s.anchorNode,s.anchorOffset),focus=api.structuredPointOffset(map,s.focusNode,s.focusOffset)
   return {mapped:true,anchor,focus,round:api.structuredPointOffset(map,point.node,point.offset),allowed:anchor!==undefined&&focus!==undefined&&api.structuredSelectionAllowed(map,anchor,focus),
     labels:map.labels.map(b=>({start:b.start,text:b.text,display:b.display,skip:b.skip})),
     native:{active:document.activeElement?.outerHTML?.slice(0,140),anchor:s.anchorNode?.nodeName,
       anchorText:s.anchorNode?.textContent?.slice(0,120),anchorParent:s.anchorNode?.parentElement?.outerHTML?.slice(0,220),
       anchorOffset:s.anchorOffset,focus:s.focusNode?.nodeName,focusOffset:s.focusOffset,inPane:!!s.anchorNode&&e.contains(s.anchorNode)},dom:e.innerHTML}
 },{mode,source,offset,place})
}
async function placePointer(p,mode,source,offset){
 const coords=await area(p,mode).evaluate((e,{source,mode,offset})=>{
   const map=window.LocalMDStructuredQA.structuredSelectionMap(e,source,mode,true),point=map&&window.LocalMDStructuredQA.structuredSourcePoint(map,offset)
   if(!point)throw Error('cannot place physical selection')
   const {node,offset:n}=point
   if(node instanceof Text&&node.length&&node.data.trim()){
     const r=document.createRange(),left=n===0
     r.setStart(node,left?0:n-1);r.setEnd(node,left?1:n)
     const b=r.getBoundingClientRect()
     if(b.width>0&&b.height>0)return {x:left?b.left+.15:b.right-.15,y:b.y+b.height/2,end:false}
   }
   const li=(node instanceof HTMLElement?node:node.parentElement)?.closest('li')
   const cb=li?.querySelector('input[type=checkbox]')
   if(cb){const b=cb.getBoundingClientRect();return {x:b.right+7,y:b.top+b.height/2,end:true}}
   throw Error('no clickable glyph/checkbox')
 },{source,mode,offset})
 const f=await p.locator('iframe.lmd-editor').boundingBox()
 await p.mouse.click(f.x+coords.x,f.y+coords.y)
 if(coords.end)await p.keyboard.press('End')
}
async function runActual(){
 await fs.mkdir(root)
 const cfg=loadConfig('localmd.example.yaml')
 cfg.roots=[{id:'structured',path:root,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg';cfg.save.mode='manual';cfg.save.draftDelayMs=180;cfg.save.draftMaxWaitMs=400
 const chosen=process.env.QA_CASES?process.env.QA_CASES.split(','):actualCases.map(c=>c.id)
 for(const m of modes)for(const c of actualCases.filter(c=>chosen.includes(c.id)))await fs.writeFile(path.join(root,m+'-'+c.id+'.md'),byte(wrap(c.body)))
 await fs.writeFile(path.join(root,'bootstrap.md'),'# Bootstrap\n')
 const sock=net.createServer();await new Promise((r,j)=>sock.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 ctx=await browser.newContext({viewport:{width:1366,height:860}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript({content:bundle+';window.LocalMDStructuredQA=LocalMDStructuredQA;'})
 await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true');else{window.qaStructuredKeys=[];addEventListener('keydown',e=>window.qaStructuredKeys.push({key:e.key,shift:e.shiftKey,trusted:e.isTrusted}),true)}})
 for(const m of modes)for(const c of actualCases.filter(c=>chosen.includes(c.id))){
   // Existing source owner emits authored numbers in SV, while the rich
   // projection keeps the first child marker. Preserve each exact source
   // rather than pretending visual auto-numbering equals Markdown spelling.
   const targetBody=c.id==='ol-outdent'&&m!=='sv'?'1. Parent\n1. Child':c.after
   const name=m+'-'+c.id,file=path.join(root,name+'.md'),before=wrap(c.body),after=wrap(targetBody),at=sourcePos(c.body,c),nextAt=sourcePos(targetBody,c)
   const row={id:c.id,mode:m,pass:false,puts:[],stages:{}};report.actual.push(row)
   p=await ctx.newPage();p.setDefaultTimeout(12000);p.on('pageerror',e=>report.errors.push(String(e.message)))
   p.on('request',q=>{if(q.method()==='PUT'&&/\/content$|\/drafts\//.test(new URL(q.url()).pathname))row.puts.push(new URL(q.url()).pathname)})
   try{
    await p.goto(svc.ticket());await p.getByRole('button',{name:'设置',exact:true}).first().waitFor();await open(p,name,m)
    const check=async(label,s,o,place=false,requireCaret=true)=>{
      const z=await observe(p,m,s,o,place);row.stages[label]=z
      assert.ok(z.mapped,label+' unmapped '+JSON.stringify(z).slice(0,700))
      if(m!=='sv')assert.equal(z.round,o)
      if(requireCaret){assert.equal(z.anchor,o,label+' anchor');assert.equal(z.focus,o,label+' focus');if(m!=='sv')assert.ok(z.allowed,label+' crossed label')}
      return z
    }
    if(m!=='sv'&&usePointer){await placePointer(p,m,before,at);await check('before',before,at)}
    else await check('before',before,at,true)
    await p.waitForTimeout(300)
    await p.keyboard.press(c.key??'Tab');await p.waitForTimeout(700)
    await check('tab',after,nextAt)
    if(!c.noop){
     row.nativeCaret=[]
     for(const [key,label,s,o] of [['Control+z','undo',before,at],['Control+y','redo',after,nextAt]]){
       await p.keyboard.press(key);await p.waitForTimeout(550)
       const z=await check(label,s,o,false,false)
       const exact=z.anchor===o&&z.focus===o&&(m==='sv'||z.allowed)
       row.nativeCaret.push({stage:label,exact,expected:o,anchor:z.anchor,focus:z.focus,observed:z.native})
       if(!exact&&strictNative)assert.fail(label+' native caret does not match proven target: '+JSON.stringify(z))
       // Native history content/projection is verified above. Never
       // interpret unknown root selection as the desired selection. A
       // separate test-only explicit restoration from the proven point
       // verifies the helper and permits continuing the subsequent receipt.
       if(!exact)await check(label+'-proved-reposition',s,o,true)
     }
    }else assert.equal(row.puts.length,0,'structural boundary wrote draft')
    assert.deepEqual(await fs.readFile(file),byte(before));assert.equal(row.puts.filter(x=>x.endsWith('/content')).length,0)
    row.keys=await (await fr(p)).evaluate(()=>window.qaStructuredKeys)
    assert.ok(row.keys.some(x=>x.key==='Tab'&&x.trusted&&x.shift===(c.key==='Shift+Tab')))
    if(!c.noop){
      const id=new URL(p.url()).searchParams.get('doc'),target=svc.origin+'/api/docs/'+encodeURIComponent(id)+'/content'
      const [res]=await Promise.all([p.waitForResponse(r=>r.url()===target&&r.request().method()==='PUT'),p.keyboard.press('Control+s')])
      assert.equal(res.status(),200);assert.equal(await res.finished(),null)
      assert.equal(res.request().postDataJSON().text,after);assert.deepEqual(await fs.readFile(file),byte(after))
      assert.equal(row.puts.filter(x=>x.endsWith('/content')).length,1)
    }
    const targetMode=m==='wysiwyg'?'ir':m==='ir'?'sv':'wysiwyg'
    await choose(p,targetMode);const projected=await observe(p,targetMode,after,nextAt,true);row.stages.target=projected
    assert.ok(projected.mapped,'target projection no exact selection')
    assert.equal(projected.anchor,nextAt);assert.equal(projected.focus,nextAt)
    if(targetMode!=='sv')assert.equal(projected.round,nextAt)
    await choose(p,'sv');assert.equal(await area(p,'sv').inputValue(),after)
    row.pass=true
   }catch(e){row.error=String(e.stack||e);row.body=await p.locator('body').innerText().catch(()=>null)}
   finally{await p.close();p=null;await publish();console.log(JSON.stringify({mode:m,id:c.id,pass:row.pass,error:row.error?.slice(0,300)}))}
 }
 await ctx.close();ctx=null
}
try{
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version()
 await runFixture()
 if(!fixtureOnly)await runActual()
 assert.ok(report.fixture.every(r=>r.pass),'structured fixture failed')
 assert.ok(report.actual.every(r=>r.pass),'actual editor case failed')
 const nativeCarets=report.actual.flatMap(r=>r.nativeCaret??[])
 if(strictNative)assert.ok(nativeCarets.every(r=>r.exact),'native caret mismatch')
 if(!fixtureOnly&&!process.env.QA_MODES&&!process.env.QA_CASES){
   assert.equal(report.actual.length,includeOutdent?27:15,'incomplete default actual cases')
   assert.equal(nativeCarets.length,includeOutdent?48:24,'incomplete default native caret checks')
 }
 assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}finally{
 await p?.close();await ctx?.close();await browser?.close();await svc?.close()
 const safe=await fs.realpath(tmp);assert.equal(path.dirname(safe).toLowerCase(),(await fs.realpath(os.tmpdir())).toLowerCase());assert.ok(path.basename(safe).startsWith('LocalMD-s5-structured-'))
 await fs.rm(safe,{recursive:true,force:true,maxRetries:4,retryDelay:150})
 report.cleaned=true;await publish()
 const nativeCarets=report.actual.flatMap(r=>r.nativeCaret??[])
 console.log(JSON.stringify({fixturePassed:report.fixture.filter(r=>r.pass).length,fixtureTotal:report.fixture.length,
   fixtureFailures:report.fixture.filter(r=>!r.pass).map(({mode,id,error})=>({mode,id,error})),
   actualPassed:report.actual.filter(r=>r.pass).length,actualTotal:report.actual.length,
   nativeCaretPassed:nativeCarets.filter(r=>r.exact).length,nativeCaretTotal:nativeCarets.length,
   testRepositions:report.actual.flatMap(r=>Object.keys(r.stages??{})).filter(s=>s.endsWith('-proved-reposition')).length,
   strictNative,usePointer,includeOutdent,fixtureOnly,errors:report.errors.length,external:report.external.length,cleaned:report.cleaned}))
}
