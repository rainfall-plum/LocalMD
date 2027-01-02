// Native Chrome input against the production editor in an isolated iframe.
// No edits to user notes/settings or drag/drop event injection.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17680',baseline=process.env.QA_DRAG_BASELINE==='1'
// Use the same real native-gesture fixture on the frozen old build and the
// candidate. No-op drops never change content in either; only the old build
// advertises these impossible positions by painting an accepting blue line.
const noopWitness=process.env.LOCALMD_NOOP_WITNESS,oldNoop=noopWitness==='baseline'
try{
 const p=await browser.newPage({viewport:{width:1230,height:820}})
 const errors=[];p.setDefaultTimeout(6500);p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/*',route=>{const u=route.request().url();return u===origin+'/'?route.fulfill({contentType:'text/html',body:'<!doctype html>'}):u===origin+'/editor.html'?route.fulfill({contentType:'text/html;charset=utf-8',body:html}):route.abort()})
 await p.goto(origin)
 const frame=p.frameLocator('iframe'),grip=frame.locator('.lmd-block-grip'),ghost=frame.locator('.lmd-block-drag-ghost'),line=frame.locator('.lmd-block-drop')
 async function mount(mode,md){
  await p.evaluate(({mode,md})=>{
   window.fixture?.port.close();document.querySelector('iframe')?.remove()
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts');el.style.cssText='width:98vw;height:90vh;border:none'
   const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,ready:false,latest:md,changes:0}
   port1.onmessage=({data})=>{
    if(data.type==='hello'){
     port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
     port1.postMessage({type:'autoContextPanel',enabled:false})
     port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:md,history:{domain:'qa-transfer-'+mode,seq:1,editable:true,requestFloor:0}})
    }
    if(data.type==='ready'){f.ready=true;port1.postMessage({type:'blockOptions',enabled:true})}
    if(data.type==='change'){f.latest=data.value;f.changes++}
   }
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'transfer'},'*',[port2]);document.body.append(el)
  },{mode,md})
  await p.waitForFunction(()=>window.fixture.ready);await frame.locator('.lmd-block-launch').waitFor()
  return frame.locator('.vditor-'+mode+' > .vditor-reset:visible')
 }
 async function start(from){
  const r=await from.boundingBox();assert.ok(r)
  await p.mouse.move(r.x+26,r.y+5);await grip.waitFor()
  const g=await grip.boundingBox();assert.ok(g)
  const x=g.x+g.width/2,y=g.y+g.height/2
  await p.mouse.move(x,y,{steps:10});await p.mouse.down()
  await p.mouse.move(x+9,y+1,{steps:3});await p.mouse.move(x+29,y+1,{steps:4});await ghost.waitFor()
 }
 const match=wanted=>p.waitForFunction(s=>window.fixture.latest===s,wanted,{timeout:5000})
 async function transfer(mode,from,to,expect,targetRow=1){
  const raw=from+'\n\nMiddle\n\n'+to,pane=await mount(mode,raw)
  const roots=pane.locator(':scope > :is(ul,ol)')
  const source=roots.first().locator(':scope > li').nth(1),target=roots.last().locator(':scope > li').nth(targetRow)
  await start(source)
  const d=await target.boundingBox();assert.ok(d)
  await p.mouse.move(d.x+35,d.y+3,{steps:15});await p.mouse.move(d.x+36,d.y+3)
  if(expect)await line.waitFor();else await line.waitFor({state:'hidden'})
  await p.mouse.up();await ghost.waitFor({state:'hidden'})
  if(expect){
   await match(expect);await p.keyboard.press('Control+z');await match(raw)
   await p.keyboard.press('Control+y');await match(expect)
  }else assert.equal(await p.evaluate(()=>window.fixture.latest),raw)
 }
 // Assert both the indicator's level and the committed insertion, not just
 // visibility. Native drags; geometry snapshots are read-only observations.
 async function expectLane(level,edge,after,label){
  const [a,b,c]=await Promise.all([line.boundingBox(),level.boundingBox(),edge.boundingBox()])
  assert.ok(a&&b&&c,label)
  assert.ok(Math.abs(a.x-b.x)<=1&&Math.abs(a.x+a.width-b.x-b.width)<=1,label+' line must span actual sibling lane '+JSON.stringify({a,b}))
  assert.ok(Math.abs(a.y-(after?c.y+c.height:c.y))<=1,label+' wrong insertion edge '+JSON.stringify({a,c}))
 }
 async function pointAt(row,after=false,visible=true){
  const d=await row.boundingBox();assert.ok(d)
  const x=d.x+Math.min(28,d.width/2),y=after?d.y+d.height-3:d.y+3
  await p.mouse.move(x,y,{steps:12});await p.mouse.move(x+1,y)
  await line.waitFor({state:visible?'visible':'hidden'})
 }
 async function indicatorCases(mode,width){
  await p.setViewportSize({width,height:820})
  const table='| A | B |\n| --- | --- |\n| x | y |'
  let raw=table+'\n\nAnchor\n\nMover',pane=await mount(mode,raw)
  const roots=pane.locator(':scope > *'),first=roots.first(),anchor=roots.nth(1)
  await start(roots.nth(2));await pointAt(first)
  await expectLane(anchor,first,false,mode+' root table '+width)
  const tableBox=await first.boundingBox(),bodyBox=await anchor.boundingBox()
  if(tableBox.width+42<bodyBox.width){
   // Releasing to the right of a shrink-to-fit table but inside the
   // displayed line is the very same top-level insertion, not a neighbor.
   const x=tableBox.x+tableBox.width+32,y=tableBox.y+3
   await p.mouse.move(x,y,{steps:8});await p.mouse.move(x+1,y)
   await line.waitFor();await expectLane(anchor,first,false,mode+' beside narrow table '+width)
  }
  await p.mouse.up();await match('Mover\n\n'+table+'\n\nAnchor');await p.keyboard.press('Control+z');await match(raw)
  raw='- Parent\n  - One\n    - Grandchild\n  - Two\n- Tail'
  pane=await mount(mode,raw)
  const outer=pane.locator(':scope > ul'),top=outer.locator(':scope > li'),nested=top.first().locator(':scope > ul'),kids=nested.locator(':scope > li')
  await start(kids.nth(1));await pointAt(kids.first())
  await expectLane(nested,kids.first(),false,mode+' nested '+width)
  const outerBox=await outer.boundingBox(),childBox=await line.boundingBox()
  assert.ok(childBox.x>outerBox.x+5,'nested lane must exclude its parent gutter')
  await p.mouse.up();await match('- Parent\n  - Two\n  - One\n    - Grandchild\n- Tail');await p.keyboard.press('Control+z');await match(raw)
  // Pointer on a grandchild: same-parent drag resolves to the ancestor row.
  // Before/after edge is computed for that subtree, not the hit child.
  await start(top.nth(1));const descendant=kids.first().locator(':scope > ul > li'),d=await descendant.boundingBox(),a=await top.first().boundingBox()
  const before=d.y+3<=a.y+a.height/2
  await pointAt(descendant,false,before)
  if(before)await expectLane(outer,top.first(),false,mode+' ancestor '+width)
  // After Parent is the existing position of Tail. There is no accepting lane.
  await p.mouse.up();await match(before?'- Tail\n- Parent\n  - One\n    - Grandchild\n  - Two':raw)
  console.log('PASS',mode,width,'root over narrow table; nested and ancestor list lanes match actual move')
 }
 // The passive witness checks that the physical mouse actually delivered
 // dragover to the intended row; a hidden marker with no event is not a pass.
 async function observeNoop(){
  await frame.locator('body').evaluate(()=>{
   const probe=window.__noopDrag={count:0,target:null}
   document.addEventListener('dragover',e=>{
    if(e.isTrusted){probe.count++;probe.target=e.target}
   },true)
  })
 }
 const changes=()=>p.evaluate(()=>({value:window.fixture.latest,changes:window.fixture.changes}))
 async function hit(row,after,visible){
  const count=await frame.locator('body').evaluate(()=>window.__noopDrag.count)
  await pointAt(row,after,visible)
  const reached=await row.evaluate((e,prior)=>window.__noopDrag.count>prior&&
   (window.__noopDrag.target===e||e.contains(window.__noopDrag.target)),count)
  assert.ok(reached,'native dragover must reach the specified row')
  assert.ok(await ghost.isVisible(),'no-op position must not end the drag')
 }
 async function cancelNoop(raw){
  await p.mouse.up();await ghost.waitFor({state:'hidden'});await line.waitFor({state:'hidden'})
  assert.deepEqual(await changes(),{value:raw,changes:0})
 }
 async function finishMove(raw,next){
  await p.mouse.up();await ghost.waitFor({state:'hidden'});await line.waitFor({state:'hidden'});await match(next)
  assert.deepEqual(await changes(),{value:next,changes:1})
  await p.keyboard.press('Control+z');await match(raw)
  assert.deepEqual(await changes(),{value:raw,changes:2})
  await p.keyboard.press('Control+y');await match(next)
  assert.deepEqual(await changes(),{value:next,changes:3})
 }
 async function selfAndNeighbours(rows){
  const b=rows.nth(1)
  await hit(b,false,oldNoop);await hit(b,true,oldNoop)
  await hit(rows.nth(0),true,oldNoop)
  // Valid edge to invalid edge must hide any previous marker immediately.
  await hit(rows.nth(0),false,true)
  await hit(rows.nth(2),false,oldNoop)
 }
 async function noOpRich(mode,raw,rowsOf,next,label){
  const pane=await mount(mode,raw),rows=rowsOf(pane)
  await observeNoop()
  await start(rows.nth(1));await selfAndNeighbours(rows);await cancelNoop(raw)
  await start(rows.nth(1));await hit(rows.nth(2),true,true);await finishMove(raw,next)
  console.log('PASS no-op',oldNoop?'baseline false indicator':'candidate rejects indicator',mode,label,'4 no-op edges, valid edge, cancel, re-drag and exact undo/redo')
 }
 async function startPanel(row){
  const b=await row.boundingBox();assert.ok(b)
  const x=b.x+b.width*.4,y=b.y+b.height/2
  await p.mouse.move(x,y,{steps:6});await p.mouse.down()
  await p.mouse.move(x+9,y,{steps:3});await p.mouse.move(x+28,y,{steps:6});await ghost.waitFor()
 }
 async function noOpPanel(mode){
  const raw='Alpha\n\nBravo\n\nCharlie\n\nDelta\n\nEcho',next='Alpha\n\nDelta\n\nEcho\n\nBravo\n\nCharlie'
  await mount(mode,raw);await observeNoop()
  await frame.locator('.lmd-block-launch').click()
  const rows=frame.locator('.lmd-block-option')
  await rows.nth(1).click();await rows.nth(2).click({modifiers:['Shift']})
  assert.equal(await frame.locator('.lmd-block-option[aria-selected=true]').count(),2)
  await startPanel(rows.nth(1))
  // All internal source edges and both neighbouring insert boundaries.
  for(const [i,after] of [[0,true],[1,false],[1,true],[2,false],[2,true],[3,false]])await hit(rows.nth(i),after,oldNoop)
  // Rich panel-to-body drops share the same contiguous source identity.
  if(mode!=='sv'){
   const roots=frame.locator('.vditor-'+mode+' > .vditor-reset:visible > p')
   await hit(roots.nth(1),false,oldNoop);await hit(roots.nth(3),false,oldNoop)
  }
  await hit(rows.nth(4),true,true);await hit(rows.nth(3),false,oldNoop)
  await cancelNoop(raw)
  assert.equal(await frame.locator('.lmd-block-option[aria-selected=true]').count(),2)
  await startPanel(rows.nth(2));await hit(rows.nth(4),true,true);await finishMove(raw,next)
  console.log('PASS no-op',oldNoop?'baseline false indicator':'candidate rejects indicator',mode,'contiguous multi-block panel/roots, cancel, redrag, exact undo/redo')
 }
 if(!baseline){
  for(const mode of ['wysiwyg','ir']){
   const paragraphs='Alpha\n\nBravo\n\nCharlie\n\nDelta'
   await noOpRich(mode,paragraphs,p=>p.locator(':scope > p'),'Alpha\n\nCharlie\n\nBravo\n\nDelta','root paragraphs')
   await noOpRich(mode,'- Alpha\n- Bravo\n- Charlie\n- Delta',p=>p.locator(':scope > ul > li'),'- Alpha\n- Charlie\n- Bravo\n- Delta','list items')
   await noOpRich(mode,'- Parent\n  - Alpha\n  - Bravo\n  - Charlie\n  - Delta\n- Tail',p=>p.locator(':scope > ul > li:first-child > ul > li'),'- Parent\n  - Alpha\n  - Charlie\n  - Bravo\n  - Delta\n- Tail','nested siblings')
  }
  for(const mode of ['wysiwyg','ir','sv'])await noOpPanel(mode)
 }
 if(!noopWitness)for(const mode of ['wysiwyg','ir']){
  if(!baseline){
   for(const width of [900,390])await indicatorCases(mode,width)
   await p.setViewportSize({width:1230,height:820})
  }
  if(!baseline){
   await transfer(mode,'- Alpha\n- Bravo','- One\n- Two','- Alpha\n\nMiddle\n\n- One\n- Bravo\n- Two')
   await transfer(mode,'1. Alpha\n2. Bravo','1. One\n2. Two','1. Alpha\n\nMiddle\n\n1. One\n2. Bravo\n3. Two')
   await transfer(mode,'- [ ] Alpha\n- [X] Bravo','- [ ] One\n- [ ] Two','- [ ] Alpha\n\nMiddle\n\n- [ ] One\n- [X] Bravo\n- [ ] Two')
   await transfer(mode,'- Alpha\n- Bravo','1. One\n2. Two',null)
   await transfer(mode,'- [ ] Alpha\n- [X] Bravo','- One\n- Two',null)
   console.log('PASS',mode,'three cross-list transfers with undo/redo; two incompatible targets refused')
  }
  const raw=Array.from({length:160},(_,i)=>'- Entry '+i).join('\n')+'\n\nEnd'
  const pane=await mount(mode,raw),list=pane.locator(':scope > ul')
  const point=await list.evaluate(root=>{
   const li=root.children[3],r=li.getBoundingClientRect(),y=r.top+r.height/2
   for(let x=Math.ceil(root.getBoundingClientRect().left);x<r.left;x++){
    if(document.elementFromPoint(x,y)===root&&document.elementFromPoint(x+1,y)===root)return {x,y}
   }
  })
  assert.ok(point,'real list gutter must hit list rather than LI')
  await start(list.locator(':scope > li').first())
  await list.evaluate(root=>{
   // Count layout calls only for the native drag over the real UL surface.
   const orig=Element.prototype.getBoundingClientRect,readings=window.__gapReadings=[]
   let active
   window.addEventListener('dragover',e=>{active=e.target===root?{count:0}:null;if(active)readings.push(active)},true)
   Element.prototype.getBoundingClientRect=function(...args){if(active&&this.parentElement===root)active.count++;return orig.apply(this,args)}
  })
  const box=await p.locator('iframe').boundingBox();assert.ok(box)
  for(let n=0;n<8;n++)await p.mouse.move(box.x+point.x+(n%2),box.y+point.y)
  await line.waitFor()
  const counts=await list.evaluate(()=>window.__gapReadings.map(x=>x.count))
  assert.ok(counts.length>=2,JSON.stringify(counts))
  const peak=Math.max(...counts)
  if(baseline)assert.ok(peak>=160,'baseline must scan each row: '+counts)
  else assert.ok(peak<=14,'160 rows should need at most logarithmic probes: '+counts)
  if(!baseline){
   // Perturb only the viewport during the real drag. Do not move the
   // pointer or dispatch a synthetic dragover to force a geometry refresh.
   const followed=await list.evaluate(async root=>{
    const pane=root.closest('.vditor-reset'),li=root.children[3],marker=document.querySelector('.lmd-block-drop')
    const r=li.getBoundingClientRect(),before=pane.scrollTop
    pane.scrollTop+=Math.min(7,Math.floor(r.height/4))
    for(let i=0;i<30;i++){
     await new Promise(requestAnimationFrame)
     const edge=li.getBoundingClientRect().bottom
     if(pane.scrollTop>before+2&&!marker.hidden&&Math.abs(marker.getBoundingClientRect().top-edge)<=1)return true
    }
    return false
   })
   assert.ok(followed,mode+' stationary drag insertion edge must follow scroll')
  }
  const bar=await frame.locator('.vditor-toolbar').boundingBox();await p.mouse.move(bar.x+6,bar.y+6,{steps:5});await p.mouse.up()
  await ghost.waitFor({state:'hidden'});assert.equal(await p.evaluate(()=>window.fixture.latest),raw)
  console.log('PASS',mode,'160-row gap: maximum sibling layout reads per dragover =',peak,'('+counts.length+' native observations); source unchanged on cancel')
 }
 assert.deepEqual(errors,[])
}finally{await browser.close()}
