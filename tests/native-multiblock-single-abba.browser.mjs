import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
// Actual native mouse selection, grip drag and keyboard undo/redo.
// The fixture host uses a production opaque iframe and temporary synthetic
// Markdown only. Range geometry and selection are read, never set by JS.
const candidate=await readFile(resolve('dist/web','editor.html'),'utf8')
const baseline=await readFile(process.env.QA_BASELINE_EDITOR,'utf8')
let html=candidate
const browser=await chromium.launch({channel:'chrome',headless:true})
const report={baselineSha:createHash('sha256').update(baseline).digest('hex'),candidateSha:createHash('sha256').update(candidate).digest('hex'),chrome:browser.version(),cases:[],errors:[]}
const page=await browser.newPage({viewport:{width:1250,height:850}})
page.setDefaultTimeout(10000);page.on('pageerror',e=>report.errors.push(e.message))
const origin='http://127.0.0.1:17681'
let generation=0
await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
await page.addInitScript(()=>{
 const p=window.qaDrag={calls:[],phases:{},instances:0};const seen=new WeakSet();let bridge
 Object.defineProperty(window,'localLute',{configurable:true,get(){return bridge},set(decorate){
  bridge=(...args)=>{
   const instance=decorate(...args);if(seen.has(instance))return instance;seen.add(instance);p.instances++
   const original=instance.RenderJSON;instance.RenderJSON=function(md,...other){p.calls.push({length:md.length,time:performance.now()});return original.call(this,md,...other)}
   return instance
  }
 }})
 const now=()=>performance.now()
 window.addEventListener('pointerdown',e=>{if(e.target?.classList?.contains('lmd-block-grip'))p.phases.press=now()},true)
 window.addEventListener('dragstart',e=>{if(e.target?.classList?.contains('lmd-block-grip')){p.phases.start=now();requestAnimationFrame(()=>{p.phases.startPaint=now()})}},true)
 window.addEventListener('drop',()=>{p.phases.drop=now();requestAnimationFrame(()=>{p.phases.dropPaint=now()})},true)
 });await page.goto(origin)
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
  assert.equal(clones,typeof accept==='number'?accept:2,'drag ghost must contain each original selected paragraph')
 }else assert.equal(await ghost.isVisible(),false,'an invalid group must not degrade into a single block drag')
 await page.mouse.up();await ghost.waitFor({state:'hidden'})
}
const value=()=>page.evaluate(()=>F.latest)
const match=async text=>page.waitForFunction(text=>F.latest===text,text)

try{
 const source=Array.from({length:44},(_,i)=>'Block '+String(i).padStart(2,'0')+' ordinary paragraph '+('word '.repeat(4)).trim()).join('\n\n')
 const pieces=source.split('\n\n'),expected=[pieces[0],...pieces.slice(2,7),pieces[1],...pieces.slice(7)].join('\n\n')
 for(const mode of ['wysiwyg','ir'])for(const selectedRange of [false,true])for(let pair=0;pair<6;pair++){
  const order=pair%2===0?['baseline','candidate']:['candidate','baseline']
  for(const variant of order){
   html=variant==='baseline'?baseline:candidate
   const {f,pane,roots}=await mount(mode,source)
   // Single-root native text selection remains a single-block operation.
   if(selectedRange)await select(pane,1,1,false,true)
   else await roots.nth(1).click({position:{x:30,y:6}})
   await page.waitForTimeout(300)
   await f.evaluate(()=>{qaDrag.calls=[];qaDrag.phases={}})
   await drag(f,roots,1,6,true,1);await match(expected)
   await f.waitForFunction(()=>Number.isFinite(qaDrag.phases.dropPaint))
   const {calls,phases,instances}=await f.evaluate(()=>qaDrag)
   assert.ok(instances>0&&phases.press&&phases.start&&phases.drop&&phases.startPaint&&phases.dropPaint)
   report.cases.push({variant,mode,selectedRange,pair,calls:calls.length,prePress:calls.filter(c=>c.time<phases.press).length,pressure:calls.filter(c=>c.time>=phases.press&&c.time<phases.start).length,
    startFrame:phases.startPaint-phases.start,dropFrame:phases.dropPaint-phases.drop})
   console.log('PASS',variant,mode,selectedRange?'single-range':'caret',pair)
  }
 }
 assert.deepEqual(report.errors,[])
 const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)]
 const p95=values=>values.sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1]
 report.groups=[]
 for(const mode of ['wysiwyg','ir'])for(const selectedRange of [false,true]){
  const group=report.cases.filter(c=>c.mode===mode&&c.selectedRange===selectedRange)
  const a=group.filter(c=>c.variant==='baseline'),b=group.filter(c=>c.variant==='candidate')
  for(const before of a){const after=b.find(c=>c.pair===before.pair);assert.equal(after.calls,before.calls);assert.equal(after.prePress,0);assert.equal(after.pressure,0)}
  const count=(rows,key)=>rows.reduce((n,r)=>n+r[key],0)
  const metric=(rows,key)=>({p50:median(rows.map(r=>r[key])),p95:p95(rows.map(r=>r[key]))})
  report.groups.push({mode,selectedRange,baseline:{calls:count(a,'calls'),prePress:count(a,'prePress'),pressure:count(a,'pressure'),startFrame:metric(a,'startFrame'),dropFrame:metric(a,'dropFrame')},candidate:{calls:count(b,'calls'),prePress:count(b,'prePress'),pressure:count(b,'pressure'),startFrame:metric(b,'startFrame'),dropFrame:metric(b,'dropFrame')}})
 }
 console.log(JSON.stringify(report.groups))
}finally{
 await browser.close()
 if(process.env.QA_GROUP_REPORT)await writeFile(resolve(process.env.QA_GROUP_REPORT),JSON.stringify(report,null,2))
}
