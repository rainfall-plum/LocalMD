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
async function drag(f,roots,grab,target,after,accept){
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
  const clones=await ghost.locator('.lmd-block-drag-scene > p').count()
  assert.equal(clones,2,'drag ghost must contain both original paragraphs')
 }else assert.equal(await ghost.isVisible(),false,'an invalid group must not degrade into a single block drag')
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
  for(const kind of ['partial','structured','not-gripped']){
   const source=(kind==='structured'?['Start','Alpha','## Heading','Tail','End']:['Start','Alpha','Bravo','Tail','End']).join('\n\n')
   const {f,pane,roots}=await mount(mode,source)
   await select(pane,1,2,false,kind==='partial')
   if(kind!=='structured')await matchSelection(pane,1,2,false,5,5,kind==='partial')
   else assert.equal((await selected(pane)).collapsed,false)
   await drag(f,roots,kind==='not-gripped'?0:1,4,true,false)
   await page.waitForTimeout(250)
   assert.equal(await value(),source);assert.deepEqual(await page.evaluate(()=>F.changes),[])
   report.cases.push({mode,case:kind+' refused without single-block fallback',pass:true})
   console.log('PASS',mode,kind,'refused')
  }
 }
 assert.deepEqual(report.errors,[])
}finally{
 await browser.close()
 if(process.env.QA_GROUP_REPORT)await writeFile(resolve(process.env.QA_GROUP_REPORT),JSON.stringify(report,null,2))
}
