// N13: real Chrome grip drag and native history against a built opaque editor.
// Geometry advertises only a destination; a visible line is never proof of
// a safe numbering transaction. Do not dispatch synthetic drag/drop events.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
const require=createRequire(process.env.LOCALMD_TEST_PACKAGE||new URL('../package.json',import.meta.url))
const {chromium}=require('playwright')
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17680',results=[],failures=[],errors=[]
let current='',mountId=0
try{
 const page=await browser.newPage({viewport:{width:1230,height:820}})
 page.setDefaultTimeout(6500)
 page.on('pageerror',e=>errors.push({case:current,message:e.message}))
 // Observe the trusted native release before application's window-capture
 // handler consumes it: sandbox.ts forwards it to blockControls.drop(),
 // which calls stopImmediatePropagation before a document observer runs.
 // Passive listeners registered at frame initialization cannot change the
 // drop, browser selection, data transfer, command owner or edit history.
 await page.addInitScript(()=>{
  if(window===parent)return
  window.addEventListener('drop',e=>{
   const r=window.__numberingDrag
   if(!r||!e.isTrusted)return
   r.drop++
   r.dropTargetMatched=!!r.expectedTarget&&e.target instanceof Node&&
    (e.target===r.expectedTarget||r.expectedTarget.contains(e.target))
   r.blockTransfer=Array.from(e.dataTransfer?.types??[]).includes('application/x-localmd-block')
  },{capture:true,passive:true})
  window.addEventListener('dragend',e=>{
   const r=window.__numberingDrag
   if(r&&e.isTrusted)r.end++
  },{capture:true,passive:true})
 })
 await page.route('**/*',route=>{
  const url=route.request().url()
  return url===origin+'/'?route.fulfill({contentType:'text/html',body:'<!doctype html>'}):
   url===origin+'/editor.html'?route.fulfill({contentType:'text/html;charset=utf-8',body:html}):route.abort()
 })
 await page.goto(origin)
 const frame=page.frameLocator('iframe'),grip=frame.locator('.lmd-block-grip'),
  ghost=frame.locator('.lmd-block-drag-ghost'),line=frame.locator('.lmd-block-drop'),launch=frame.locator('.lmd-block-launch')
 const changes=()=>page.evaluate(()=>({value:window.fixture.latest,changes:window.fixture.changes}))
 const match=value=>page.waitForFunction(s=>window.fixture.latest===s,value,{timeout:5000})
 async function mount(mode,md,allow){
  await page.evaluate(({mode,md,allow,id})=>{
   window.fixture?.port.close();document.querySelector('iframe')?.remove()
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
   el.style.cssText='width:98vw;height:90vh;border:none'
   const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,ready:false,latest:md,changes:0}
   port1.onmessage=({data})=>{
    if(data.type==='hello'){
     port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
     port1.postMessage({type:'autoContextPanel',enabled:false})
     port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:allow,value:md,
      history:{domain:'qa-numbering-'+id,seq:1,editable:true,requestFloor:0}})
    }
    if(data.type==='ready'){f.ready=true;port1.postMessage({type:'blockOptions',enabled:true})}
    if(data.type==='change'){f.latest=data.value;f.changes++}
   }
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'numbering'},'*',[port2])
   document.body.append(el)
  },{mode,md,allow,id:++mountId})
  await page.waitForFunction(()=>window.fixture.ready)
  const pane=frame.locator('.vditor-'+mode+' > .vditor-reset:visible'),list=pane.locator(':scope > ol')
  await list.waitFor()
  assert.equal(await list.locator(':scope > li').count(),3)
  return {pane,list,rows:list.locator(':scope > li')}
 }
 async function protectedOpening(mode,raw,allow){
  await mount(mode,raw,allow)
  await frame.locator('#guard').waitFor({state:'visible'})
  assert.equal(await launch.isVisible(),false,'conversion guard must not expose a mutation grip')
  assert.deepEqual(await changes(),{value:raw,changes:0})
  return {status:'opening-protected',nativeDrag:false,changes:0}
 }
 async function observe(){
  await frame.locator('body').evaluate(()=>{
   const rec=window.__numberingDrag={start:0,over:0,drop:0,end:0,target:null,expectedTarget:null,dropTargetMatched:false,blockTransfer:false}
   document.addEventListener('dragstart',e=>{if(e.isTrusted)rec.start++},true)
   document.addEventListener('dragover',e=>{if(e.isTrusted){rec.over++;rec.target=e.target}},true)
  })
 }
 async function start(row){
  const r=await row.boundingBox();assert.ok(r,'source row is not visible')
  await page.mouse.move(r.x+26,r.y+5);await grip.waitFor({state:'visible'})
  const g=await grip.boundingBox();assert.ok(g,'grip is not visible')
  const x=g.x+g.width/2,y=g.y+g.height/2
  await page.mouse.move(x,y,{steps:10});await page.mouse.down()
  await page.mouse.move(x+9,y+1,{steps:3});await page.mouse.move(x+29,y+1,{steps:4})
  await ghost.waitFor({state:'visible'})
  assert.ok(await frame.locator('body').evaluate(()=>window.__numberingDrag.start>0),'missing trusted dragstart')
 }
 async function pointAfter(list,row){
  const n=await frame.locator('body').evaluate(()=>window.__numberingDrag.over)
  const r=await row.boundingBox();assert.ok(r,'target row is not visible')
  const x=r.x+Math.min(28,r.width/2),y=r.y+r.height-3
  await page.mouse.move(x,y,{steps:12});await page.mouse.move(x+1,y)
  await line.waitFor({state:'visible'})
  assert.ok(await row.evaluate((el,prior)=>{
   const rec=window.__numberingDrag
   const reached=rec.over>prior&&(rec.target===el||el.contains(rec.target))
   if(reached)rec.expectedTarget=el
   return reached
  },n),'trusted dragover never reached the requested target row')
  const [a,b,c]=await Promise.all([line.boundingBox(),list.boundingBox(),row.boundingBox()])
  assert.ok(a&&b&&c,'insertion geometry unavailable')
  assert.ok(Math.abs(a.x-b.x)<=1&&Math.abs(a.x+a.width-b.x-b.width)<=1,
   'insertion must span the actual sibling lane '+JSON.stringify({a,b}))
  assert.ok(Math.abs(a.y-(c.y+c.height))<=1,'insertion must be below the actual target '+JSON.stringify({a,c}))
 }
 async function release(){
  await page.mouse.up();await ghost.waitFor({state:'hidden'});await line.waitFor({state:'hidden'})
  const witness=await frame.locator('body').evaluate(()=>{
   const r=window.__numberingDrag
   return {drop:r.drop,dragend:r.end,targetMatched:r.dropTargetMatched,blockTransfer:r.blockTransfer}
  })
  assert.equal(witness.drop,1,'exactly one trusted native release required '+JSON.stringify(witness))
  assert.ok(witness.targetMatched&&witness.blockTransfer,'native drop must reach the requested row and transfer the real grip payload '+JSON.stringify(witness))
 }
 async function refusalText(){
  return (await frame.locator('.vditor-tip').allTextContents()).filter(Boolean).join(' ')
 }
 async function actualMove(mode,raw,allow,target,expected){
  const {list,rows}=await mount(mode,raw,allow)
  await launch.waitFor({state:'visible'})
  assert.deepEqual(await changes(),{value:raw,changes:0})
  await observe()
  await start(rows.first());await pointAfter(list,rows.nth(target));await release()
  if(expected===null){
   await frame.getByText('此列表项的原文边界不能安全调整，未修改内容。',{exact:true}).waitFor({state:'visible'})
   assert.deepEqual(await changes(),{value:raw,changes:0})
   assert.deepEqual(await rows.allTextContents(),['A','B','C'],'rejected move must not rearrange displayed items')
   return {status:'native-drop-refused',nativeDrag:true,changes:0}
  }
  const outcome=await Promise.race([
   page.waitForFunction(()=>window.fixture.changes>0,undefined,{timeout:5000}).then(()=>({kind:'changed'}),()=>({kind:'timeout'})),
   frame.getByText(/此列表项的原文边界不能安全调整|当前视图不能保存此列表调整/).waitFor({state:'visible',timeout:5000})
    .then(()=>({kind:'refused'}),()=>({kind:'timeout'})),
  ])
  if(outcome.kind!=='changed'){
   const state=await changes(),tip=await refusalText()
   assert.deepEqual(state,{value:raw,changes:0},'failed command must leave original source untouched')
   throw Error('Native drop executed, but the candidate did not commit: '+outcome.kind+' '+tip)
  }
  assert.deepEqual(await changes(),{value:expected,changes:1},'exact one native move, including untouched marker bytes')
  await page.keyboard.press('Control+z');await match(raw)
  assert.deepEqual(await changes(),{value:raw,changes:2},'single undo restores exact numbering bytes')
  await page.keyboard.press('Control+y');await match(expected)
  assert.deepEqual(await changes(),{value:expected,changes:3},'single redo restores exact numbering bytes')
  return {status:'native-move-exact-history',nativeDrag:true,changes:3}
 }
 const canonical='1. A\n2. B\n3. C',jump='1. A\n2. B\n9. C',repeated='1. A\n1. B\n1. C'
 async function run(mode,allow,label,task){
  current=mode+' allow='+allow+' '+label
  try{
   const result=await task()
   results.push({case:current,...result})
   console.log(result.status==='opening-protected'?'PROTECTED (no drag dispatched)':'PASS',current,JSON.stringify(result))
  }catch(e){
   await page.mouse.up().catch(()=>{})
   const state=await changes().catch(()=>null),tip=await refusalText().catch(()=>''),
    guard=await frame.locator('#guard').innerText().catch(()=>'')
   const gesture=await frame.locator('body').evaluate(()=>window.__numberingDrag?
    {start:window.__numberingDrag.start,over:window.__numberingDrag.over,drop:window.__numberingDrag.drop,
     end:window.__numberingDrag.end,targetMatched:window.__numberingDrag.dropTargetMatched,blockTransfer:window.__numberingDrag.blockTransfer}:null).catch(()=>null)
   const failure={case:current,message:String(e),state,tip,guard,gesture}
   failures.push(failure);console.error('FAIL',JSON.stringify(failure))
  }
 }
 for(const mode of ['wysiwyg','ir']){
  for(const allow of [false,true]){
   await run(mode,allow,'consecutive',()=>actualMove(mode,canonical,allow,1,'1. B\n2. A\n3. C'))
   if(!allow){
    await run(mode,allow,'custom jump preserved at opening',()=>protectedOpening(mode,jump,allow))
    await run(mode,allow,'repeated markers preserved at opening',()=>protectedOpening(mode,repeated,allow))
    continue
   }
   await run(mode,allow,'unselected custom marker 9.',()=>actualMove(mode,jump,allow,1,'1. B\n2. A\n9. C'))
   await run(mode,allow,'all repeated markers 1.',()=>actualMove(mode,repeated,allow,1,'1. B\n1. A\n1. C'))
   await run(mode,allow,'crossing custom jump is refused',()=>actualMove(mode,jump,allow,2,null))
  }
 }
 console.log('N13 real Chrome results',JSON.stringify({results,failures,pageErrors:errors}))
 assert.deepEqual(errors,[],'editor page errors')
 assert.equal(failures.length,0,JSON.stringify(failures))
}finally{await browser.close()}
