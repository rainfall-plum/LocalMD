// Native Chromium pointer/drag events; observe their exact iframe client Y.
// The frozen replica must preserve the source grab offset through movement,
// viewport edges, long scrolled content and cancellation.
import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680',errors=[]
const text='Alpha leading line with a measured visual position. '+('Keep the layout exactly as it was before dragging. '.repeat(18)).trim()
const source=text+'\n\nBravo\n\nCharlie',moved='Bravo\n\n'+text+'\n\nCharlie'
const long='Long original paragraph has several visible wrapped lines. '.repeat(55).trim()+'\n\nTail'
const evidence=process.env.LOCALMD_DRAG_VERTICAL_EVIDENCE
if(evidence)await mkdir(evidence,{recursive:true})
const browser=await chromium.launch({...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
try{
 const p=await browser.newPage({viewport:{width:1230,height:820}});p.setDefaultTimeout(8500);p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/*',r=>{const url=r.request().url();if(url===origin+'/')return r.fulfill({contentType:'text/html',body:'<!DOCTYPE html>'});if(url===origin+'/editor.html')return r.fulfill({contentType:'text/html;charset=utf-8',body:html});return r.abort()})
 await p.goto(origin)
 const frame=p.frameLocator('iframe'),send=x=>p.evaluate(d=>window.fixture.port.postMessage(d),x)
 const snapshot=()=>p.evaluate(()=>({value:window.fixture.latest,changes:window.fixture.events.filter(t=>t==='change').length}))
 const grip=frame.getByRole('button',{name:'选择或拖动此块'}),ghost=frame.locator('.lmd-block-drag-ghost'),scene=ghost.locator('.lmd-block-drag-scene'),drop=frame.locator('.lmd-block-drop')
 const rect=async loc=>{const b=await loc.boundingBox();assert.ok(b);return b}
 const near=(actual,want,label)=>assert.ok(Math.abs(actual-want)<=1.1,label+': '+actual+' != '+want)
 async function mount(mode,md,theme){
  await p.evaluate(({mode,md,theme})=>{
   window.fixture?.port.close();document.querySelector('iframe')?.remove()
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts');el.style.cssText='width:98vw;height:90vh;border:none'
   const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,events:[],latest:md}
   port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme,toolbar:'compact'})
    port1.postMessage({type:'autoContextPanel',enabled:false})
    port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:md,history:{domain:'qa-vertical-'+mode,seq:1,editable:true,requestFloor:0}})
   }if(data.type==='change')f.latest=data.value}
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'vertical'},'*',[port2]);document.body.append(el)
  },{mode,md,theme})
  await p.waitForFunction(()=>window.fixture.events.includes('ready'))
  await send({type:'blockOptions',enabled:true});await frame.getByRole('button',{name:'块操作',exact:true}).waitFor()
  // Passive, read-only evidence instrumentation in the isolated fixture.
  await frame.locator('body').evaluate(e=>{
   const witness=window.__verticalDrag={startY:NaN,lastY:NaN,lastX:NaN,count:0}
   document.addEventListener('dragstart',event=>{witness.startY=event.clientY;witness.lastY=event.clientY;witness.lastX=event.clientX;witness.count=0},true)
   document.addEventListener('dragover',event=>{witness.lastY=event.clientY;witness.lastX=event.clientX;witness.count++},true)
  })
 }
 async function measure(){
  return ghost.evaluate(g=>{
   const s=g.querySelector('.lmd-block-drag-scene'),b=g.getBoundingClientRect(),r=s.getBoundingClientRect()
   return {startY:window.__verticalDrag.startY,lastY:window.__verticalDrag.lastY,count:window.__verticalDrag.count,scene:{top:r.top,width:r.width,height:r.height},crop:{top:b.top,bottom:b.bottom,height:b.height},innerHeight,visible:!g.hidden,pointer:getComputedStyle(g).pointerEvents}
  })
 }
 function assertPosition(g,offset,label){
  assert.ok(g.visible,label+' ghost visible')
  near(g.scene.top+offset,g.lastY,label+' frozen grab line')
  const top=Math.max(0,g.scene.top-5),bottom=Math.min(g.innerHeight,g.scene.top+g.scene.height+5)
  near(g.crop.top,top,label+' crop top');near(g.crop.bottom,bottom,label+' crop bottom')
  assert.equal(g.pointer,'none')
 }
 async function start(node,pane,fraction=.5,scrolled=false){
  const b=await rect(node),v=await rect(pane)
  await p.mouse.move(b.x+40,scrolled?v.y+42:b.y+12);await grip.waitFor()
  const g=await rect(grip),x=g.x+g.width/2,y=g.y+g.height*fraction
  await p.mouse.move(x,y,{steps:12})
  const original=await node.evaluate(e=>{const r=e.getBoundingClientRect();return {top:r.top,width:r.width,height:r.height,lineHeight:parseFloat(getComputedStyle(e).lineHeight)}})
  await p.mouse.down();await p.mouse.move(x+9,y,{steps:5});await p.mouse.move(x+35,y+1,{steps:12});await ghost.waitFor()
  const current=await measure(),offset=current.startY-original.top
  assertPosition(current,offset,'initial native drag')
  near(current.scene.width,original.width,'frozen source width');near(current.scene.height,original.height,'frozen source height')
  if(scrolled)assert.ok(offset>100,'source grip actually anchored deep in a partially scrolled block')
  return {offset,original}
 }
 async function moveTo(clientY,clientX=180){
  const i=await rect(p.locator('iframe')),prior=(await measure()).count
  await p.mouse.move(i.x+clientX,i.y+clientY,{steps:12});await p.mouse.move(i.x+clientX+1,i.y+clientY)
  const result=await measure()
  assert.ok(result.count>prior,'native dragover observed')
  near(result.lastY,clientY,'real cursor Y reached')
  return result
 }
 async function cancel(md){
  const bar=await rect(frame.locator('.vditor-toolbar'))
  await p.mouse.move(bar.x+6,bar.y+6,{steps:10});await p.mouse.up()
  await ghost.waitFor({state:'hidden'});await drop.waitFor({state:'hidden'})
  assert.deepEqual(await snapshot(),{value:md,changes:0})
 }
 for(const width of [1230,430])for(const mode of ['wysiwyg','ir']){
  const theme=mode==='ir'?'dark':'light',label=mode+' '+width+' '+theme
  if(process.argv[2]&&!label.includes(process.argv[2]))continue
  await p.setViewportSize({width,height:820});await mount(mode,source,theme)
  const pane=frame.locator('.vditor-'+mode+' > .vditor-reset:visible'),nodes=pane.locator(':scope > p'),first=nodes.first()
  const anchored=await start(first,pane,mode==='ir'?.75:.25)
  let g=await moveTo(220);assertPosition(g,anchored.offset,'middle move')
  if(evidence)await p.screenshot({path:resolve(evidence,mode+'-'+width+'-aligned.png')})
  g=await moveTo(2);assertPosition(g,anchored.offset,'top edge')
  assert.ok(g.scene.top<g.crop.top,'top content clipped instead of shifting')
  g=await moveTo(g.innerHeight-2);assertPosition(g,anchored.offset,'bottom edge')
  assert.ok(g.scene.top+g.scene.height>g.crop.bottom,'bottom content clipped instead of shifting')
  if(evidence)await p.screenshot({path:resolve(evidence,mode+'-'+width+'-bottom-crop.png')})
  assert.deepEqual(await snapshot(),{value:source,changes:0})
  await cancel(source)
  // A second real drag after cancellation lands at an actual insertion line.
  await pane.evaluate(e=>{e.scrollTop=0})
  const again=await start(first,pane)
  const b=await rect(nodes.nth(1)),i=await rect(p.locator('iframe'))
  g=await moveTo(b.y+b.height-3-i.y,b.x+32-i.x);assertPosition(g,again.offset,'actual drop')
  await drop.waitFor();assert.deepEqual(await snapshot(),{value:source,changes:0})
  await p.mouse.up();await p.waitForFunction(v=>window.fixture.latest===v,moved)
  await ghost.waitFor({state:'hidden'});await p.keyboard.press('Control+z');await p.waitForFunction(v=>window.fixture.latest===v,source)
  console.log('PASS',label,'grab position, pointer motion, both edge crops, cancel/re-drag/drop/undo')
 }
 // A very long block should remain anchored at the same visible line when
 // the grip's Y had been clipped to the top of the real editing viewport.
 if(!process.argv[2]||process.argv[2]==='scrolled')for(const mode of ['wysiwyg','ir']){
  await p.setViewportSize({width:430,height:820});await mount(mode,long,'dark')
  const pane=frame.locator('.vditor-'+mode+' > .vditor-reset:visible'),first=pane.locator(':scope > p').first()
  const firstRect=await rect(first);await p.mouse.move(firstRect.x+35,firstRect.y+45);await p.mouse.wheel(0,440)
  const scrolled=await first.evaluate(e=>new Promise(r=>{let attempts=0;const probe=()=>{if(e.getBoundingClientRect().top<e.closest('.vditor-reset').getBoundingClientRect().top-130)r(true);else if(++attempts>90)r(false);else requestAnimationFrame(probe)};probe()}));assert.ok(scrolled,'editor actually scrolled')
  const anchored=await start(first,pane,.5,true),g=await moveTo(240)
  assertPosition(g,anchored.offset,'scrolled long source')
  await cancel(long);console.log('PASS',mode,'deep scrolled paragraph retains its exact grab line and dimensions')
 }
 // Row drags in the source-mode block panel lack a grip in the actual
 // document column; their source-text fallback is anchored to line one.
 if(!process.argv[2]||process.argv[2]==='row'){
  await p.setViewportSize({width:1230,height:820});await mount('sv','Alpha\n\nBravo','light')
  await frame.getByRole('button',{name:'块操作',exact:true}).click()
  const row=frame.getByRole('option').first(),r=await rect(row),x=r.x+20,y=r.y+r.height/2
  await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+9,y,{steps:5});await p.mouse.move(x+28,y+3,{steps:12});await ghost.waitFor()
  const g=await measure()
  assertPosition(g,Math.min(g.scene.height/2,13),'block row fallback')
  await cancel('Alpha\n\nBravo');console.log('PASS source-mode block panel first-line anchor fallback')
 }
 assert.deepEqual(errors,[])
}finally{await browser.close()}
