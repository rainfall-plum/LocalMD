import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
// Actual native mouse selection, grip drag and keyboard undo/redo.
// The fixture host uses a production opaque iframe and temporary synthetic
// Markdown only. Range geometry and selection are read, never set by JS.
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const browser=await chromium.launch({channel:'chrome',headless:true})
const report={sha256:createHash('sha256').update(html).digest('hex'),chrome:browser.version(),cases:[],errors:[]}
const page=await browser.newPage({viewport:{width:1250,height:850}})
page.setDefaultTimeout(10000);page.on('pageerror',e=>report.errors.push(e.message))
const origin='http://127.0.0.1:17681'
let generation=0
await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
await page.goto(origin)
async function mount(mode,source){
 await page.evaluate(({mode,source,generation})=>{
  window.F?.port.close();document.querySelector('iframe')?.remove()
  const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel(),f=window.F={port:port1,events:[],latest:source,changes:[]}
  port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
    port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:source,history:{domain:'group-'+generation,seq:1,editable:true,requestFloor:0}})
  }if(data.type==='change'){f.latest=data.value;f.changes.push(data.value)}
  if(data.type==='ready'){port1.postMessage({type:'blockOptions',enabled:true});port1.postMessage({type:'selectionToolbar',enabled:true})}}
  el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'group-'+generation},'*',[port2]);document.body.append(el)
 },{mode,source,generation:++generation})
 await page.waitForFunction(()=>F.events.includes('ready'))
 const f=page.frames()[1],pane=f.locator('.vditor-'+mode+' > .vditor-reset:visible'),roots=pane.locator(':scope > *')
 await pane.waitFor();await f.locator('.lmd-block-launch').waitFor()
 return {f,pane,roots}
}
async function select(pane,first,last,back=false,partial=false){
 const coords=await pane.evaluate((el,{first,last,partial})=>{
  function edge(i,end,cut){
   const root=el.children[i],w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
   const texts=[];for(let t;t=w.nextNode();)if(t.textContent&&!t.parentElement.closest('.vditor-ir__marker,[contenteditable=false]'))texts.push(t)
   const node=end?texts.at(-1):texts[0],at=end?node.length-1:cut
   const r=new Range();r.setStart(node,at);r.setEnd(node,at+1)
   const b=r.getBoundingClientRect();if(b.height<=0||b.width<=0)throw Error('text edge unavailable')
   return [end?b.right-.25:b.left+.25,b.top+b.height/2]
  }
  return [edge(first,false,partial?1:0),edge(last,true,0)]
 },{first,last,partial})
 await page.mouse.move(...coords[back?1:0]);await page.mouse.down()
 await page.mouse.move(...coords[back?0:1],{steps:10});await page.mouse.up()
}
async function selected(pane){
 return pane.evaluate(el=>{
  const s=el.ownerDocument.getSelection()
  function endpoint(n,offset){
   if(!n)return null
   let root=n.nodeType===1?n:n.parentElement
   while(root&&root.parentElement!==el)root=root.parentElement
   if(!root)return null
   const range=new Range();range.setStart(root,0);range.setEnd(n,offset)
   return {index:Array.from(el.children).indexOf(root),offset:range.toString().length}
  }
  return {anchor:endpoint(s.anchorNode,s.anchorOffset),focus:endpoint(s.focusNode,s.focusOffset),text:s.toString(),collapsed:s.isCollapsed}
 })
}
async function matchSelection(pane,first,last,back,firstLength,lastLength,partial=false){
 const a={index:first,offset:partial?1:0},b={index:last,offset:lastLength}
 const actual=await selected(pane)
 assert.equal(actual.collapsed,false,JSON.stringify(actual));assert.deepEqual(actual.anchor,back?b:a);assert.deepEqual(actual.focus,back?a:b)
 assert.ok(firstLength>0&&lastLength>0)
 return actual
}
async function waitSelection(pane,first,last,back,firstLength,lastLength){
 for(let i=0;i<20;i++){try{return await matchSelection(pane,first,last,back,firstLength,lastLength)}catch(e){if(i===19)throw e;await page.waitForTimeout(20)}}
}
async function drag(f,roots,grab,target,after,accept,cancel=false){
 await roots.nth(grab).hover({position:{x:5,y:6}})
 const grip=f.locator('.lmd-block-grip');await grip.waitFor({state:'visible'})
 const a=await grip.boundingBox(),b=await roots.nth(target).boundingBox()
 assert.ok(a&&b)
 await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down()
 const x=b.x+Math.min(40,b.width/2),y=b.y+(after?b.height-2:2)
 await page.mouse.move(x,y,{steps:10});await page.mouse.move(x+1,y)
 const ghost=f.locator('.lmd-block-drag-ghost')
 if(accept){
  await ghost.waitFor({state:'visible'})
  if(accept!=='list'){const clones=await ghost.locator('.lmd-block-drag-scene > p').count()
   assert.equal(clones,typeof accept==='number'?accept:2,'drag ghost must contain each original selected paragraph')}
 }else assert.equal(await ghost.isVisible(),false,'an invalid group must not degrade into a single block drag')
 if(typeof cancel==='function')await cancel()
 else if(cancel)await page.keyboard.press('Escape')
 await page.mouse.up();await ghost.waitFor({state:'hidden'})
}
const value=()=>page.evaluate(()=>F.latest)
const match=async text=>page.waitForFunction(text=>F.latest===text,text)
try{
 for(const mode of ['wysiwyg','ir']){
  for(const backwards of [false,true]){
   const seq=['Start','Repeated','Repeated','Tail','End'],original=seq.join('\n\n'),{f,pane,roots}=await mount(mode,original)
   await select(pane,1,2,backwards);const before=await matchSelection(pane,1,2,backwards,8,8)
   const first=backwards?0:3,last=first+1,expected=(backwards?['Repeated','Repeated','Start','Tail','End']:['Start','Tail','End','Repeated','Repeated']).join('\n\n')
   await drag(f,roots,backwards?2:1,backwards?0:4,!backwards,true)
   await match(expected);const after=await waitSelection(pane,first,last,backwards,8,8)
   await page.keyboard.press('Control+z');await match(original);const undo=await waitSelection(pane,1,2,backwards,8,8)
   await page.keyboard.press('Control+y');await match(expected);const redo=await waitSelection(pane,first,last,backwards,8,8)
   assert.deepEqual(await page.evaluate(()=>F.changes),[expected,original,expected])
   report.cases.push({mode,backwards,case:'duplicate-label exact whole group move with one undo/redo',before,after,undo,redo,pass:true})
   console.log('PASS',mode,backwards?'backward':'forward','exact group move/undo/redo')
  }
  await page.setViewportSize({width:1250,height:1800})
  for(const n of [32,33]){
   const entries=Array.from({length:n},(_,i)=>'Block '+String(i+1).padStart(2,'0'))
   const original=['Start',...entries,'Tail','End'].join('\n\n'),{f,pane,roots}=await mount(mode,original)
   await select(pane,1,n,true);await matchSelection(pane,1,n,true,8,8)
   await drag(f,roots,1,n+2,true,n===32?n:false)
   if(n===32){
    const expected=['Start','Tail','End',...entries].join('\n\n')
    await match(expected);await waitSelection(pane,3,n+2,true,8,8)
    await page.keyboard.press('Control+z');await match(original);await waitSelection(pane,1,n,true,8,8)
    await page.keyboard.press('Control+y');await match(expected);await waitSelection(pane,3,n+2,true,8,8)
    assert.deepEqual(await page.evaluate(()=>F.changes),[expected,original,expected])
   }else {await page.waitForTimeout(250);assert.equal(await value(),original);assert.deepEqual(await page.evaluate(()=>F.changes),[])}
   report.cases.push({mode,case:n+' paragraph boundary',pass:true})
   console.log('PASS',mode,n+' paragraph boundary')
  }
  await page.setViewportSize({width:1250,height:850})
  for(const kind of ['partial','structured']){
   const source=(kind==='structured'?['Start','Alpha','## Heading','Tail','End']:['Start','Alpha','Bravo','Tail','End']).join('\n\n')
   const {f,pane,roots}=await mount(mode,source)
   await select(pane,1,2,false,kind==='partial')
   if(kind!=='structured')await matchSelection(pane,1,2,false,5,5,kind==='partial')
   else assert.equal((await selected(pane)).collapsed,false)
   const before=await selected(pane)
   await drag(f,roots,1,4,true,false)
   await page.waitForTimeout(250)
   assert.deepEqual(await selected(pane),before,'rejected selection must retain native direction and text')
   assert.equal(await value(),source);assert.deepEqual(await page.evaluate(()=>F.changes),[])
   report.cases.push({mode,case:kind+' refused without single-block fallback',pass:true})
   console.log('PASS',mode,kind,'refused')
  }
  for(const escape of [false,true]){
   const original=['Start','Alpha','Bravo','Tail','End'].join('\n\n'),{f,pane,roots}=await mount(mode,original)
   await select(pane,1,2,true);const before=await matchSelection(pane,1,2,true,5,5)
   await drag(f,roots,1,escape?4:2,true,2,escape)
   await page.waitForTimeout(250)
   assert.equal(await value(),original);assert.deepEqual(await page.evaluate(()=>F.changes),[])
   assert.deepEqual(await selected(pane),before,'cancelled group must retain exact backwards range')
   report.cases.push({mode,case:escape?'Escape cancel':'group self-drop',pass:true})
   console.log('PASS',mode,escape?'Escape cancel':'group self-drop')
  }
  {
   const original='Start\n\n- Alpha\n- Bravo\n- Tail\n\nEnd',{f,pane}=await mount(mode,original)
   const list=pane.locator(':scope > ul'),items=list.locator(':scope > li')
   await select(list,0,1,false);const before=await selected(list);assert.equal(before.collapsed,false)
   await drag(f,items,0,2,true,false)
   await page.waitForTimeout(250);assert.deepEqual(await page.evaluate(()=>F.changes),[]);assert.deepEqual(await selected(list),before)
   report.cases.push({mode,case:'cross-item same list no silent single move',pass:true})
   console.log('PASS',mode,'cross-item same list refused')
  }
  for(const kind of ['list-disjoint','list-single-partial']){
   const original='Start\n\n- Alpha\n- Bravo\n- Tail\n\nEnd',{f,pane}=await mount(mode,original)
   const list=pane.locator(':scope > ul'),items=list.locator(':scope > li'),disjoint=kind==='list-disjoint'
   await select(list,0,disjoint?1:0,false,!disjoint)
   await drag(f,items,disjoint?2:0,disjoint?0:2,!disjoint,'list')
   const expected=disjoint?'Start\n\n- Tail\n- Alpha\n- Bravo\n\nEnd':'Start\n\n- Bravo\n- Tail\n- Alpha\n\nEnd'
   await match(expected);await page.keyboard.press('Control+z');await match(original)
   assert.deepEqual(await page.evaluate(()=>F.changes),[expected,original])
   report.cases.push({mode,case:kind+' retains old independent LI and undo',pass:true})
   console.log('PASS',mode,kind,'independent LI move/undo')
  }
  {
   const original=['Start','Alpha','Bravo','Tail','End'].join('\n\n'),{f,pane,roots}=await mount(mode,original)
   await select(pane,1,2,true);const before=await selected(pane)
   await drag(f,roots,1,4,true,2,async()=>{
    await page.evaluate(({mode,original,generation})=>F.port.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:original,history:{domain:'group-'+generation,seq:2,editable:true,requestFloor:0}}),{mode,original,generation})
    await page.waitForTimeout(100)
   })
   await page.waitForTimeout(250);assert.deepEqual(await page.evaluate(()=>F.changes),[]);assert.deepEqual(await selected(pane),before)
   // The rejected old gesture does not disable a fresh gesture under the
   // same document's latest authority sequence, even with the AST cached.
   assert.ok(await f.evaluate(()=>document.hasFocus()))
   await drag(f,roots,1,4,true,2)
   const expected=['Start','Tail','End','Alpha','Bravo'].join('\n\n')
   await match(expected);await waitSelection(pane,3,4,true,5,5)
   await page.keyboard.press('Control+z');await match(original);await waitSelection(pane,1,2,true,5,5)
   assert.deepEqual(await page.evaluate(()=>F.changes),[expected,original])
   report.cases.push({mode,case:'old authority rejected; fresh gesture same frame works and undoes',pass:true})
   console.log('PASS',mode,'old group authority refused, fresh group retry passes')
  }
  {
   const original=['Start','Alpha','Bravo','Tail','End'].join('\n\n'),{f,pane,roots}=await mount(mode,original)
   await select(pane,1,2,true);const before=await selected(pane)
   // Explicit focus manipulation only prepares a stale native range. The
   // subsequent rejected physical drag itself uses trusted mouse events.
   await f.locator('.lmd-block-launch').focus()
   assert.ok(await f.evaluate(()=>document.activeElement?.classList.contains('lmd-block-launch')))
   assert.deepEqual(await selected(pane),before)
   await drag(f,roots,1,4,true,false)
   await page.waitForTimeout(250);assert.deepEqual(await page.evaluate(()=>F.changes),[])
   report.cases.push({mode,case:'toolbar-owned stale native range never upgrades to group',pass:true})
   console.log('PASS',mode,'toolbar focus cannot upgrade stale range')
  }
  for(const kind of ['disjoint','single-partial']){
   const original=['Start','Alpha','Bravo','Tail','End'].join('\n\n'),{f,pane,roots}=await mount(mode,original)
   const grab=kind==='disjoint'?0:1
   await select(pane,1,kind==='disjoint'?2:1,false,kind==='single-partial')
   await matchSelection(pane,1,kind==='disjoint'?2:1,false,5,5,kind==='single-partial')
   await drag(f,roots,grab,4,true,1)
   const values=original.split('\n\n');values.push(values.splice(grab,1)[0]);const expected=values.join('\n\n')
   await match(expected);await page.keyboard.press('Control+z');await match(original)
   assert.deepEqual(await page.evaluate(()=>F.changes),[expected,original])
   report.cases.push({mode,case:kind+' retains independent single-block move and undo',pass:true})
   console.log('PASS',mode,kind,'independent single-block move/undo')
  }
 }
 assert.deepEqual(report.errors,[])
}finally{
 await browser.close()
 if(process.env.QA_GROUP_REPORT)await writeFile(resolve(process.env.QA_GROUP_REPORT),JSON.stringify(report,null,2))
}
