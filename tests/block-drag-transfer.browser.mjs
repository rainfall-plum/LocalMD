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
   const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,ready:false,latest:md}
   port1.onmessage=({data})=>{
    if(data.type==='hello'){
     port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
     port1.postMessage({type:'autoContextPanel',enabled:false})
     port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:md,history:{domain:'qa-transfer-'+mode,seq:1,editable:true,requestFloor:0}})
    }
    if(data.type==='ready'){f.ready=true;port1.postMessage({type:'blockOptions',enabled:true})}
    if(data.type==='change')f.latest=data.value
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
 for(const mode of ['wysiwyg','ir']){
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
  const bar=await frame.locator('.vditor-toolbar').boundingBox();await p.mouse.move(bar.x+6,bar.y+6,{steps:5});await p.mouse.up()
  await ghost.waitFor({state:'hidden'});assert.equal(await p.evaluate(()=>window.fixture.latest),raw)
  console.log('PASS',mode,'160-row gap: maximum sibling layout reads per dragover =',peak,'('+counts.length+' native observations); source unchanged on cancel')
 }
 assert.deepEqual(errors,[])
}finally{await browser.close()}
