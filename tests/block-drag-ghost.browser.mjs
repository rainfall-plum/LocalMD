// Real drag gestures in the product's opaque iframe; independent synthetic notes.
import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680',errors=[]
const source='Top\n\n- [ ] Parent task\n  - [ ] Alpha child\n    - Grandchild detail\n  - [x] Bravo child\n- [ ] Tail task\n\nEnd'
const childMoved=source.replace('  - [ ] Alpha child\n    - Grandchild detail\n  - [x] Bravo child','  - [x] Bravo child\n  - [ ] Alpha child\n    - Grandchild detail')
const parentMoved=source.replace('- [ ] Parent task\n  - [ ] Alpha child\n    - Grandchild detail\n  - [x] Bravo child\n- [ ] Tail task','- [ ] Tail task\n- [ ] Parent task\n  - [ ] Alpha child\n    - Grandchild detail\n  - [x] Bravo child')
const evidence=process.env.LOCALMD_DRAG_GHOST_EVIDENCE,theme=process.env.LOCALMD_DRAG_GHOST_DARK?'dark':'light'
if(evidence)await mkdir(evidence,{recursive:true})
const browser=await chromium.launch({...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
try{
 const page=await browser.newPage({viewport:{width:1230,height:780}});page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/*',r=>{const url=r.request().url();if(url===origin+'/')return r.fulfill({contentType:'text/html',body:'<!DOCTYPE html>'});if(url===origin+'/editor.html')return r.fulfill({contentType:'text/html;charset=utf-8',body:html});return r.abort()})
 await page.goto(origin)
 const frame=page.frameLocator('iframe'),send=x=>page.evaluate(d=>window.fixture.port.postMessage(d),x)
 const snapshot=()=>page.evaluate(()=>({value:window.fixture.latest,changes:window.fixture.events.filter(t=>t==='change').length}))
 async function match(wanted){await page.waitForFunction(v=>window.fixture.latest===v,wanted,{timeout:6000})}
 async function mount(mode,md,automatic){
  await page.evaluate(({mode,md,automatic,theme})=>{
   window.fixture?.port.close();document.querySelector('iframe')?.remove()
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts');el.style.cssText='width:98vw;height:86vh;border:none'
   const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,events:[],latest:md}
   port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme,toolbar:'compact'})
    port1.postMessage({type:'autoContextPanel',enabled:automatic})
    port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:md,history:{domain:'qa-ghost-'+mode,seq:1,editable:true,requestFloor:0}})
   }if(data.type==='change')f.latest=data.value}
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'ghost'},'*',[port2]);document.body.append(el)
  },{mode,md,automatic,theme})
  await page.waitForFunction(()=>window.fixture.events.includes('ready'))
  await send({type:'blockOptions',enabled:true});await frame.getByRole('button',{name:'块操作',exact:true}).waitFor()
 }
 const grip=frame.getByRole('button',{name:'选择或拖动此块'}),ghost=frame.locator('.lmd-block-drag-ghost'),marker=frame.locator('.lmd-block-drop')
 const rect=async x=>{const b=await x.boundingBox();assert.ok(b);return b}
 const center=r=>({x:r.x+r.width/2,y:r.y+r.height/2})
 async function point(item){
  const local=await item.evaluate(e=>{const n=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let text;while(text=n.nextNode()){if(text.data.trim()&&!text.parentElement?.closest('.vditor-ir__marker'))break}const r=document.createRange();r.selectNodeContents(text);const a=r.getBoundingClientRect();return {x:a.left+5,y:a.top+a.height/2}})
  const iframe=await rect(page.locator('iframe'));return {x:local.x+iframe.x,y:local.y+iframe.y}
 }
 async function approach(item,outer){
  const p=await point(item);await page.mouse.move(p.x,p.y);await grip.waitFor()
  const g=await rect(grip),r=await rect(outer),row=await rect(item)
  assert.ok(g.x+g.width<r.x-.5,'grip must remain outside every list marker gutter '+JSON.stringify({g,r}))
  assert.ok(g.y>=row.y-.5&&g.y<row.y+row.height,'grip aligned with actual item')
  assert.equal(await frame.locator('.lmd-block-grip:visible').count(),1)
  const box=item.locator(':scope > input[type=checkbox],:scope > p:first-child > input[type=checkbox]').first()
  if(await box.count()){
   const c=await rect(box);assert.ok(c.x>=g.x+g.width,'checkbox does not overlap')
   assert.ok(await box.evaluate(e=>{const r=e.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===e}),'native checkbox hit target must survive')
  }
  const target=center(g)
  await page.mouse.move(p.x,target.y)
  for(let x=p.x;x>=target.x;x-=3){await page.mouse.move(x,target.y);assert.ok(await grip.isVisible(),'gutter continuity')}
  await page.mouse.move(target.x,target.y)
  assert.deepEqual(await rect(grip),g,'indentation crossing must not retarget ancestor or move handle')
  return target
 }
 async function begin(item,outer){
  const p=await approach(item,outer)
  await page.mouse.down();await page.mouse.move(p.x+8,p.y+1,{steps:8})
  await ghost.waitFor({state:'visible'})
  const info=await ghost.evaluate(e=>({text:e.textContent,opacity:Number(getComputedStyle(e).opacity),pointer:getComputedStyle(e).pointerEvents,editable:e.isContentEditable,inputs:e.querySelectorAll('input,button,textarea,[id],[contenteditable]').length}))
  assert.ok(info.opacity>0&&info.opacity<1&&info.pointer==='none'&&!info.editable&&info.inputs===0)
  return info
 }
 async function land(target,below){
  const r=await rect(target),y=r.y+(below?r.height-3:3)
  await page.mouse.move(r.x+34,y,{steps:15});await page.mouse.move(r.x+35,y)
  await marker.waitFor();assert.ok(await ghost.isVisible())
 }
 for(const width of [1230,430,320])for(const mode of ['wysiwyg','ir'])for(const automatic of [false,true]){
  const scenario=mode+' '+width+' auto='+automatic
  if(process.argv[2]&&!scenario.includes(process.argv[2]))continue
  await page.setViewportSize({width,height:780});await mount(mode,source,automatic)
  const pane=frame.locator('.vditor-'+mode+' > .vditor-reset:visible'),outer=pane.locator(':scope > ul'),top=outer.locator(':scope > li'),children=top.first().locator(':scope > ul > li')
  if(automatic){const p=await point(children.nth(1));await page.mouse.click(p.x,p.y);await page.waitForTimeout(240)}
  await approach(top.first(),outer);await approach(children.first(),outer);await approach(children.nth(1),outer)
  // A real cancel should not leave a stale ghost, marker or source change.
  let info=await begin(children.first(),outer)
  assert.match(info.text,/Alpha child/);assert.match(info.text,/Grandchild detail/);assert.doesNotMatch(info.text,/Bravo child|Tail task|Parent task/)
  await land(children.nth(1),true)
  assert.deepEqual(await snapshot(),{value:source,changes:0})
  if(evidence&&width===1230&&!automatic)await page.screenshot({path:resolve(evidence,mode+'-child-ghost.png')})
  const bar=await rect(frame.locator('.vditor-toolbar'))
  await page.mouse.move(bar.x+8,bar.y+8,{steps:12});await page.mouse.up()
  await ghost.waitFor({state:'hidden'});await marker.waitFor({state:'hidden'})
  assert.deepEqual(await snapshot(),{value:source,changes:0})
  // Following cancel, a new real drag reorders only same-parent siblings.
  info=await begin(children.nth(1),outer);assert.match(info.text,/Bravo child/);assert.doesNotMatch(info.text,/Alpha child|Grandchild/)
  await land(children.first(),false);await page.mouse.up();await match(childMoved)
  await ghost.waitFor({state:'hidden'});assert.equal((await snapshot()).changes,1)
  await page.keyboard.press('Control+z');await match(source)
  // Move the actual parent/subtree independently and preserve all children.
  info=await begin(top.first(),outer)
  for(const label of ['Parent task','Alpha child','Bravo child','Grandchild detail'])assert.ok(info.text.includes(label))
  assert.doesNotMatch(info.text,/Tail task/)
  await land(top.nth(1),true)
  if(evidence&&width===430&&!automatic)await page.screenshot({path:resolve(evidence,mode+'-parent-ghost-narrow.png')})
  await page.mouse.up();await match(parentMoved);await page.keyboard.press('Control+z');await match(source)
  // Checkbox remains clickable despite hovering its row.
  const row=children.first(),p=await point(row);await page.mouse.move(p.x,p.y);await grip.waitFor()
  if(evidence&&width===1230&&!automatic)await page.screenshot({path:resolve(evidence,mode+'-gutter-checkbox.png')})
  const checkbox=row.locator(':scope > input[type=checkbox],:scope > p:first-child > input[type=checkbox]').first()
  await checkbox.click();assert.ok(await checkbox.isChecked())
  // Vditor's own task-edit path canonicalizes the checked marker's x/X,
  // apart from which this checkbox action must touch only Alpha.
  await page.waitForFunction(expected=>window.fixture.latest.replaceAll('[x]','[X]')===expected,source.replace('[ ] Alpha','[X] Alpha').replaceAll('[x]','[X]'),{timeout:6000})
  await page.keyboard.press('Control+z')
  await page.waitForFunction(expected=>window.fixture.latest.replaceAll('[x]','[X]')===expected,source.replaceAll('[x]','[X]'),{timeout:6000})
  assert.equal(await checkbox.isChecked(),false)
  console.log('PASS',scenario,theme,'parent/child same gutter, native checkbox, ghost subtree, drop line, cancel, re-drag, undo')
 }
 assert.deepEqual(errors,[])
}finally{await browser.close()}
