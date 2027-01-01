// Real pointer acceptance for the WYS list action-strip / native task checkbox.
// QA_TASK_STRIP_BASELINE=1 reproduces the old destructive click ONLY on the
// synthetic fixture. Default acceptance never dismisses the strip or forces click.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const baseline=process.env.QA_TASK_STRIP_BASELINE==='1',out=process.env.QA_EVIDENCE
if(out)await (await fs.open(out,'wx')).close()
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const wrap=s=>'# Task lifecycle\n\nBEFORE_KEEP\n\n'+s+'\n\nAFTER_KEEP\n'
const pad=Array.from({length:85},(_,i)=>'Paragraph '+i+' keep.\n\n').join('')
const all=[
 {id:'default-wys',mode:'wysiwyg',w:1360,h:850,body:'- [ ] Existing'},
 {id:'default-ir',mode:'ir',w:1360,h:850,body:'- [ ] Existing'},
 {id:'body-full',mode:'wysiwyg',w:1280,h:850,full:true,body:'- [ ] Existing'},
 {id:'body-100',mode:'wysiwyg',w:1440,h:900,width:100,body:'- [ ] Existing'},
 {id:'body-40',mode:'wysiwyg',w:1280,h:850,width:40,body:'- [ ] Existing'},
 {id:'plain-phone',mode:'wysiwyg',w:390,h:760,full:true,body:'- [ ] Existing'},
 {id:'nested',mode:'wysiwyg',w:1024,h:720,full:true,body:'- Parent\n  - Child\n    - [ ] Existing',indent:'    '},
 {id:'nested-narrow',mode:'wysiwyg',w:390,h:760,full:true,body:'- Parent\n  - Child\n    - [ ] Existing',indent:'    '},
 {id:'checked',mode:'wysiwyg',w:1360,h:850,body:'- [X] Existing',toggleExisting:true},
 {id:'adjacent',mode:'wysiwyg',w:1360,h:850,body:'- [ ] Peer before\n- [ ] Existing\n- [X] Peer after',existingIndex:1},
 {id:'dense-seven',mode:'wysiwyg',w:410,h:490,full:true,body:'- [ ] A\n- [X] B\n- [ ] C\n- [X] Existing\n- [ ] D\n- [X] E\n- [ ] F',existingIndex:3,toggleExisting:true,checkPeers:true},
 {id:'deep-neighbours',mode:'wysiwyg',w:620,h:530,full:true,body:'- parent\n  - child\n    - third\n      - fourth\n        - fifth\n          - [ ] near A\n          - [ ] near B\n          - [X] Existing\n          - [ ] near C\n          - [ ] near D',existingIndex:2,toggleExisting:true,checkPeers:true},
 {id:'scroll',mode:'wysiwyg',w:1360,h:850,body:'- [ ] Existing',scroll:true},
 {id:'resize',mode:'wysiwyg',w:1360,h:850,body:'- [ ] Existing',resize:true},
 {id:'roomless',mode:'wysiwyg',w:1360,h:850,body:'- [ ] Existing',roomless:true},
 {id:'short-high',mode:'wysiwyg',w:800,h:310,full:true,body:'- [ ] Existing',short:true},
 {id:'short-narrow',mode:'wysiwyg',w:390,h:340,full:true,body:'- [ ] Existing',short:true}
]
const cases=baseline?all.slice(0,2):all.filter(c=>!process.env.QA_TASK_STRIP_CASES||process.env.QA_TASK_STRIP_CASES.split(',').includes(c.id))
assert.ok(cases.length)
const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-task-strip-')),notes=path.join(root,'notes')
let svc,browser,ctx,p
const report={baseline,commit:process.env.QA_COMMIT||'unlabelled',editorSha:createHash('sha256').update(await fs.readFile('dist/web/editor.html')).digest('hex'),editorDigest:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),cases:[],errors:[],external:[],cleanup:{}}
const publish=async()=>{if(out)await fs.writeFile(out,JSON.stringify(report,null,2))}
const bytes=(s,c)=>Buffer.from((c.mode==='wysiwyg'?'\ufeff':'')+(c.mode==='wysiwyg'?s.replaceAll('\n','\r\n'):s))
const source=c=>c.scroll||c.roomless?pad+wrap(c.body)+pad:wrap(c.body)
const stageStates=async pane=>pane.evaluate(e=>[...e.querySelectorAll('li.vditor-task')].map(li=>({own:[...li.childNodes].filter(n=>!(n instanceof Element&&n.matches('ul,ol'))).map(n=>n.textContent).join(''),boxes:[...li.querySelectorAll('input[type=checkbox]')].filter(cb=>cb.closest('li')===li).map(cb=>({live:cb.checked,attr:cb.hasAttribute('checked')}))})))
const boxStates=async pane=>(await stageStates(pane)).flatMap(n=>n.boxes.map(b=>b.live))
const fitStates=(actual,expected)=>assert.deepEqual(actual,expected,'native task states; no lost/duplicated item')
const measure=async cb=>cb.evaluate(e=>{
 const b=e.getBoundingClientRect(),li=e.closest('li'),pane=e.closest('.vditor-reset'),p=pane.getBoundingClientRect()
 const rect=r=>({left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height})
 const points=[]
 for(const x of [.2,.5,.8])for(const y of [.2,.5,.8]){
   const hit=document.elementFromPoint(b.left+b.width*x,b.top+b.height*y)
   points.push({self:hit===e,type:hit?.closest('button')?.dataset.type??null,tag:hit?.tagName??null})
 }
 const panel=document.querySelector('.vditor-wysiwyg > .vditor-panel--none[data-lmd-action-strip]')
 const visible=!!panel&&panel.style.display==='block'&&getComputedStyle(panel).visibility!=='hidden'&&panel.getBoundingClientRect().height>0
 const pb=panel?.getBoundingClientRect(),rail=document.querySelector('#lmd-outline-rail'),rb=rail?.getBoundingClientRect()
 const railVisible=!!rail&&!!rail.offsetWidth&&!!rail.offsetHeight&&getComputedStyle(rail).visibility!=='hidden'
 const overlap=(a,b)=>a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top
 const buttons=visible?[...panel.querySelectorAll(':scope > button.vditor-icon')].map(n=>{const r=n.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return{type:n.dataset.type,hit:!!h&&n.contains(h),rect:rect(r)}}):[]
 const otherBoxes=visible?[...pane.querySelectorAll('input[type=checkbox]')].map(n=>n.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0&&overlap(r,pb)).length:0
 return {checkbox:rect(b),clickedItem:rect(li.getBoundingClientRect()),pane:rect(p),width:innerWidth,height:innerHeight,points,
   panel:pb?rect(pb):null,visible,hidden:panel?.hasAttribute('data-lmd-outside')??false,place:panel?.dataset.lmdPropertyPlace??null,buttons,
   overlaps:visible&&overlap(b,pb),otherBoxes,rail:railVisible?rect(rb):null,
   inBounds:!visible||pb.left>=Math.max(0,p.left)+6-.5&&pb.right<=Math.min(innerWidth,p.right,railVisible?rb.left:Infinity)-6+.5&&pb.top>=Math.max(0,p.top)+6-.5&&pb.bottom<=Math.min(innerHeight,p.bottom)-6+.5,
   scrollTop:pane.scrollTop,checkboxVisible:b.left>=0&&b.right<=innerWidth&&b.top>=Math.max(0,p.top)&&b.bottom<=Math.min(innerHeight,p.bottom)}
})
const good=(m,{allowHidden=false,mode='wysiwyg'}={})=>{
 assert.equal(m.checkboxVisible,true,'entire real checkbox must be visible')
 assert.ok(m.points.every(x=>x.self),'checkbox hit grid '+JSON.stringify(m))
 assert.equal(m.overlaps,false,'strip must not overlap checkbox')
 assert.equal(m.otherBoxes,0,'strip must not overlap a neighboring task checkbox')
 assert.ok(m.inBounds,'strip must remain inside pane/rail edges')
 if(mode==='ir')assert.equal(m.visible,false,'IR has no WYS action strip')
 else if(!allowHidden)assert.ok(m.visible,'safe compact actions should remain visible')
 if(m.visible){assert.ok(m.buttons.length,'missing action glyphs');assert.ok(m.buttons.every(x=>x.hit),'visible action glyphs must be hit targets')}
}
async function clickCenter(cb,frame){
 const b=await cb.evaluate(e=>{const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})
 const f=await frame.boundingBox();assert.ok(f)
 await p.mouse.click(f.x+b.x,f.y+b.y)
}
try{
 await fs.mkdir(notes);await fs.writeFile(path.join(notes,'000-start.md'),'# Start\n')
 for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(source(c),c))
 const cfg=loadConfig('localmd.example.yaml')
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')});cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.save.draftDelayMs=160;cfg.save.draftMaxWaitMs=440;cfg.ui.mode='wysiwyg'
 const socket=net.createServer();await new Promise((r,j)=>socket.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=socket.address().port;await new Promise(r=>socket.close(r));svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.chrome=browser.version()
 for(const c of cases){
   const rec={id:c.id,mode:c.mode,viewport:[c.w,c.h],pass:false,measurements:[],writes:[]};report.cases.push(rec)
   ctx=await browser.newContext({viewport:{width:c.w,height:c.h}})
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
   await ctx.addInitScript(({full,width})=>{if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','false');localStorage.setItem('localmd.ui.startup',JSON.stringify('blank'));if(full)localStorage.setItem('localmd.ui.fullWidth','true');if(width)localStorage.setItem('localmd.ui.documentWidthPercent',String(width))}},c)
   p=await ctx.newPage();p.setDefaultTimeout(13000)
   p.on('pageerror',e=>report.errors.push({id:c.id,error:String(e.message)}))
   p.on('request',q=>{if(q.method()==='PUT'&&/\/(?:content$|drafts\/)/.test(new URL(q.url()).pathname))rec.writes.push({path:new URL(q.url()).pathname,text:q.postDataJSON()?.text})})
   const frame=p.locator('iframe.lmd-editor'),f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),pane=()=>f.locator('.vditor-'+c.mode+' > .vditor-reset:visible')
   const choose=async m=>{await p.getByRole('button',{name:labels[m],exact:true}).click();await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready()}
   const original=source(c),file=path.join(notes,c.id+'.md')
   try{
    await p.goto(svc.ticket());await p.locator('.workspace-shell').waitFor();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(c.id+'.md');await p.getByRole('option').filter({hasText:c.id+'.md'}).first().click();await p.waitForFunction(v=>document.title===v,c.id);await ready();await choose(c.mode);await f.locator('#editor:not(.locked)').waitFor();await p.waitForTimeout(250)
    assert.deepEqual(await fs.readFile(file),bytes(original,c));assert.equal(rec.writes.length,0)
    const label=pane().getByText('Existing',{exact:false}).filter({visible:true}).last()
    await label.scrollIntoViewIfNeeded()
    const point=await label.evaluate(e=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=w.nextNode();n;n=w.nextNode()){const i=n.data.indexOf('Existing');if(i<0)continue;const r=document.createRange();r.setStart(n,i+7);r.setEnd(n,i+8);const b=r.getBoundingClientRect();if(b.width&&b.height)return{x:b.x+b.width*.8,y:b.y+b.height/2}}throw Error('fixture label glyph missing')})
    const fb=await frame.boundingBox();await p.mouse.click(fb.x+point.x,fb.y+point.y);await p.keyboard.press('End')
    const initial=await boxStates(pane());rec.initial=initial
    const selected=c.existingIndex??0,newIndex=c.toggleExisting?selected:selected+1
    if(!c.toggleExisting){await p.keyboard.press('Enter');await p.waitForTimeout(260)}else await p.waitForTimeout(260)
    const pending=initial.slice();if(!c.toggleExisting)pending.splice(newIndex,0,false)
    fitStates(await boxStates(pane()),pending)
    const checkbox=pane().locator('li.vditor-task input[type=checkbox]').nth(newIndex)
    if(c.short)await checkbox.scrollIntoViewIfNeeded()
    const first=await measure(checkbox);rec.measurements.push({stage:'after-enter-or-focus',...first})
    if(baseline&&c.mode==='wysiwyg'){
      assert.equal(first.points.filter(x=>x.self).length,0,'old expected 0/9 checkbox hits')
      assert.equal(first.points[4].type,'remove','old center is actual delete control');assert.ok(first.overlaps,'all nine misses are under the real overlapping strip')
      await clickCenter(checkbox,frame);await p.waitForTimeout(260)
      const after=await boxStates(pane());rec.misoperation={before:pending,after,deleted:after.length===pending.length-1}
      assert.equal(rec.misoperation.deleted,true,'old physical click must demonstrate unintended deletion')
      assert.deepEqual(await fs.readFile(file),bytes(original,c));assert.equal(rec.writes.filter(w=>w.path.endsWith('/content')).length,0)
      rec.pass=true;continue
    }
    good(first,{allowHidden:!!c.short,mode:c.mode})
    if(c.checkPeers){
     const peerHits=await pane().evaluate(e=>[...e.querySelectorAll('li.vditor-task input[type=checkbox]')].flatMap((cb,index)=>{
      const r=cb.getBoundingClientRect(),p=e.getBoundingClientRect(),y=r.top+r.height/2,x=r.left+r.width/2
      if(y<=Math.max(0,p.top)||y>=Math.min(innerHeight,p.bottom)||x<=Math.max(0,p.left)||x>=Math.min(innerWidth,p.right))return []
      return [{index,hit:document.elementFromPoint(x,y)===cb}]
     }))
     rec.peerHits=peerHits;assert(peerHits.length>=3&&peerHits.every(x=>x.hit),'visible neighbour checkbox centers must remain real hit targets')
    }
    if(c.scroll){
      const pos=await frame.boundingBox(),before=first.scrollTop
      await p.mouse.move(pos.x+Math.min(pos.width/2,250),pos.y+Math.max(80,pos.height/2));await p.mouse.wheel(0,1200);await p.waitForTimeout(320)
      const away=await measure(checkbox);rec.measurements.push({stage:'scroll-away',...away});assert.ok(!away.checkboxVisible,'wheel actually moved task out of pane');assert.equal(away.visible,false,'offscreen strip should hide')
      await p.mouse.wheel(0,-1200);await p.waitForTimeout(320)
      const back=await measure(checkbox);rec.measurements.push({stage:'scroll-back',...back});assert.ok(Math.abs(back.scrollTop-before)<8,'wheel restored scroll');good(back,{mode:c.mode})
    }
    if(c.resize||c.short||c.roomless){
      await p.setViewportSize(c.roomless?{width:390,height:220}:c.resize?{width:390,height:540}:{width:1360,height:850});await p.waitForTimeout(320)
      await checkbox.scrollIntoViewIfNeeded();await p.waitForTimeout(120)
      const middle=await measure(checkbox);rec.measurements.push({stage:'resize',...middle});good(middle,{allowHidden:!!c.roomless,mode:c.mode})
      if(c.roomless){
        // 390×220 was once considered roomless because the full LI width was
        // mistaken for ink. The new text-tail position genuinely fits there.
        good(middle,{mode:c.mode})
        // The mobile shell can scroll its toolbar vertically on ultrashort
        // screens. Shrink the actual viewport WIDTH below one complete
        // button row instead; keep ample height for the checkbox hit grid.
        await p.setViewportSize({width:76,height:540});await p.waitForTimeout(240)
        await checkbox.scrollIntoViewIfNeeded();await p.waitForTimeout(120)
        const impossible=await measure(checkbox);rec.measurements.push({stage:'genuinely-roomless',...impossible})
        good(impossible,{allowHidden:true,mode:c.mode})
        assert.ok(Math.min(impossible.width,impossible.pane.right)-Math.max(0,impossible.pane.left)-12<middle.panel.width,'narrow pane really cannot fit the uncut strip')
        assert.equal(impossible.visible,false,'short writing pane has no complete safe strip lane')
        assert.equal(impossible.hidden,true,'only this task strip is explicitly hidden')
      }
      if(c.resize||c.roomless){await p.setViewportSize({width:c.w,height:c.h});await p.waitForTimeout(320);await checkbox.scrollIntoViewIfNeeded();await p.waitForTimeout(120);const recovered=await measure(checkbox);rec.measurements.push({stage:'resize-back',...recovered});good(recovered,{mode:c.mode})}
    }
    await clickCenter(checkbox,frame);await p.waitForTimeout(260)
    const expectedStates=pending.slice();expectedStates[newIndex]=!expectedStates[newIndex];fitStates(await boxStates(pane()),expectedStates)
    rec.after=await stageStates(pane())
    const expected=c.toggleExisting?original.replace('- [X] Existing','- [ ] Existing'):original.replace('Existing','Existing\n'+(c.indent??'')+'- [X] ')
    assert.deepEqual(await fs.readFile(file),bytes(original,c));assert.equal(rec.writes.filter(w=>w.path.endsWith('/content')).length,0)
    const id=new URL(p.url()).searchParams.get('doc'),target=svc.origin+'/api/docs/'+encodeURIComponent(id)+'/content'
    const [q,res]=await Promise.all([p.waitForRequest(q=>q.method()==='PUT'&&q.url()===target),p.waitForResponse(r=>r.request().method()==='PUT'&&r.url()===target),p.keyboard.press('Control+s')])
    assert.equal(res.request(),q);assert.equal(res.status(),200);assert.equal(await res.finished(),null);assert.equal(q.postDataJSON().text,expected);assert.deepEqual(await fs.readFile(file),bytes(expected,c))
    assert.equal(rec.writes.filter(w=>w.path.endsWith('/content')).length,1);rec.savedSha=createHash('sha256').update(await fs.readFile(file)).digest('hex')
    await p.reload();await ready();await choose(c.mode);fitStates(await boxStates(pane()),expectedStates)
    await choose('sv');assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),expected)
    rec.pass=true
   }catch(e){rec.error=String(e.stack||e).slice(0,1500);rec.body=await p.locator('body').innerText().catch(()=>null)}
   finally{await p.close();p=null;await ctx.close();ctx=null;await publish();console.log(JSON.stringify({id:c.id,pass:rec.pass,error:rec.error?.slice(0,350),oldMisclick:rec.misoperation,measurements:rec.measurements.map(x=>({stage:x.stage,hit:x.points.filter(p=>p.self).length,visible:x.visible,place:x.place}))}))}
 }
 assert.ok(report.cases.every(r=>r.pass),'task action strip case failed');assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
}finally{
 await p?.close();await ctx?.close();await browser?.close();await svc?.close()
 const safe=await fs.realpath(root);assert.equal(path.dirname(safe).toLowerCase(),(await fs.realpath(os.tmpdir())).toLowerCase());assert.ok(path.basename(safe).startsWith('LocalMD-task-strip-'))
 await fs.rm(safe,{recursive:true,force:true,maxRetries:4,retryDelay:150});report.cleanup={closed:true,removed:true};await publish()
}
