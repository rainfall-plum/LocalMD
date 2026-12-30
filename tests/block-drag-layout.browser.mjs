// Real Chromium pointer drags. Compare the snapshot with the actual painted
// editor text, rather than character counts or screenshot-only guesses.
import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680',errors=[]
const paragraph='LAYOUT plain paragraph begins. '+('Wide words need exactly the same wrapping and line spacing. '.repeat(5))+'**Bold section with its own measured weight and width.** *Italic passage bends around the surrounding words.* `inline_code_with_no_accidental_reflow()` Tail phrase continues across the remaining text width.'
const child='Nested task child '+('indented content must use its full source line length and retain wrapping. '.repeat(5))+'**Child emphasis** and more tail.'
const code='const veryLongLogMessage = "'+('keep this fenced code line intact without automatic wrapping '.repeat(5))+'";'
const source=['# Snapshot title',paragraph,'- [ ] Parent task\n  - [X] '+child+'\n    - Grandchild indented detail\n  - [ ] Another child\n- [ ] Tail task','```js\n'+code+'\nconst second = 42;\n```','End'].join('\n\n')
const evidence=process.env.LOCALMD_DRAG_LAYOUT_EVIDENCE
if(evidence)await mkdir(evidence,{recursive:true})
const browser=await chromium.launch({...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
try{
 const p=await browser.newPage({viewport:{width:1230,height:820}});p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/*',r=>{const url=r.request().url();if(url===origin+'/')return r.fulfill({contentType:'text/html',body:'<!DOCTYPE html>'});if(url===origin+'/editor.html')return r.fulfill({contentType:'text/html;charset=utf-8',body:html});return r.abort()})
 await p.goto(origin)
 const f=p.frameLocator('iframe'),send=x=>p.evaluate(d=>window.fixture.port.postMessage(d),x)
 const snapshot=()=>p.evaluate(()=>({value:window.fixture.latest,changes:window.fixture.events.filter(t=>t==='change').length}))
 async function mount(mode){
  await p.evaluate(({mode,source})=>{
   window.fixture?.port.close();document.querySelector('iframe')?.remove()
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts');el.style.cssText='width:98vw;height:90vh;border:none'
   const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,events:[],latest:source}
   port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
    port1.postMessage({type:'autoContextPanel',enabled:false})
    port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:source,history:{domain:'qa-layout-'+mode,seq:1,editable:true,requestFloor:0}})
   }if(data.type==='change')f.latest=data.value}
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'layout'},'*',[port2]);document.body.append(el)
  },{mode,source})
  await p.waitForFunction(()=>window.fixture.events.includes('ready'))
  await send({type:'blockOptions',enabled:true});await f.getByRole('button',{name:'块操作',exact:true}).waitFor()
 }
 async function measure(loc){
  return loc.evaluate(root=>{
   const box=root.getBoundingClientRect(),style=getComputedStyle(root)
   const iter=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
   const segments=[]
   let node
   while(node=iter.nextNode()){
    const owner=node.parentElement,css=getComputedStyle(owner),r=document.createRange()
    r.selectNodeContents(node)
    const lines=[...r.getClientRects()].filter(b=>b.height>0&&b.width>.1)
    if(!lines.length||!node.data.trim()||css.visibility==='hidden')continue
    segments.push({text:node.data,style:[css.fontSize,css.fontFamily,css.fontWeight,css.fontStyle,css.lineHeight,css.letterSpacing,css.whiteSpace,css.wordBreak,css.textDecorationLine,css.color,css.backgroundColor],lines:lines.map(b=>[b.x-box.x,b.y-box.y,b.width,b.height])})
   }
   return {width:box.width,height:box.height,style:[style.fontSize,style.fontFamily,style.lineHeight],segments}
  })
 }
 const near=(a,b,label)=>assert.ok(Math.abs(a-b)<=1.15,label+': '+a+' != '+b)
 function compare(a,b,label){
  near(a.width,b.width,label+' width');near(a.height,b.height,label+' height');assert.deepEqual(a.style,b.style,label+' root font')
  let from=0,matched=0
  for(const part of a.segments){
   // A replica can add visible generated language text; match actual source
   // text in sequence, not by searching arbitrary neighbouring paragraphs.
   const i=b.segments.findIndex((x,j)=>j>=from&&x.text===part.text)
   assert.ok(i>=0,label+' missing visible text '+part.text.slice(0,80))
   const next=b.segments[i];from=i+1;matched++
   assert.deepEqual(next.style,part.style,label+' inline style '+part.text.slice(0,40))
   assert.equal(next.lines.length,part.lines.length,label+' line-wrap count '+part.text.slice(0,40))
   for(let j=0;j<part.lines.length;j++)part.lines[j].forEach((v,k)=>near(v,next.lines[j][k],label+' line '+j+' dimension '+k+' '+part.text.slice(0,40)))
  }
  assert.ok(matched>0,label+' empty snapshot')
 }
 const grip=f.getByRole('button',{name:'选择或拖动此块'}),ghost=f.locator('.lmd-block-drag-ghost'),scene=ghost.locator('.lmd-block-drag-scene')
 const rect=async loc=>{const b=await loc.boundingBox();assert.ok(b);return b}
 async function begin(node){
  // Actual browser scroll only to expose the desired block's leading line.
  await node.evaluate(e=>{const pane=e.closest('.vditor-reset'),r=e.getBoundingClientRect(),view=pane.getBoundingClientRect();pane.scrollTop+=r.top-view.top-34})
  const b=await rect(node),iframe=await rect(p.locator('iframe'))
  const y=Math.max(iframe.y+60,b.y+8)
  await p.mouse.move(b.x+35,y);await grip.waitFor()
  const g=await rect(grip),x=g.x+g.width/2,gy=g.y+g.height/2
  await p.mouse.move(x,gy,{steps:12});await p.mouse.down();await p.mouse.move(x+8,gy+2,{steps:6});await p.mouse.move(x+31,gy+4,{steps:10})
  await ghost.waitFor()
 }
 async function cancel(){
  const bar=await rect(f.locator('.vditor-toolbar'))
  await p.mouse.move(bar.x+6,bar.y+6,{steps:12});await p.mouse.up()
  await ghost.waitFor({state:'hidden'});await f.locator('.lmd-block-drop').waitFor({state:'hidden'})
  assert.deepEqual(await snapshot(),{value:source,changes:0})
 }
 for(const width of [1230,430])for(const mode of ['wysiwyg','ir']){
  if(process.argv[2]==='extras')continue
  if(process.argv[2]&&!(mode+' '+width).includes(process.argv[2]))continue
  await p.setViewportSize({width,height:820});await mount(mode)
  const pane=f.locator('.vditor-'+mode+' > .vditor-reset:visible'),para=pane.locator(':scope > p').first()
  const pre=await measure(para)
  assert.ok(pre.segments.some(s=>s.lines.length>=2),'fixture requires actual line wrapping')
  await begin(para)
  const original=await measure(para),copy=await measure(scene.locator(':scope > p'))
  compare(pre,original,mode+' source unchanged');compare(original,copy,mode+' paragraph '+width)
  const dimensions=await scene.evaluate(e=>[e.offsetWidth,e.offsetHeight])
  assert.ok(dimensions[0]>Math.min(460,width*.68),'fixture exceeds old reflow width')
  assert.deepEqual(await snapshot(),{value:source,changes:0})
  if(evidence)await p.screenshot({path:resolve(evidence,mode+'-'+width+'-paragraph.png')})
  if(width===1230){
   // Shrink the actual viewport during the active drag. The inner snapshot
   // still lays out at the original measured width; the outer window clips.
   await p.setViewportSize({width:430,height:820})
   const before=await ghost.boundingBox()
   if(!before)await p.mouse.move(300,200)
   await ghost.waitFor()
   compare(copy,await measure(scene.locator(':scope > p')),mode+' frozen resize')
   assert.deepEqual(await scene.evaluate(e=>[e.offsetWidth,e.offsetHeight]),dimensions)
   assert.ok((await rect(ghost)).width<=430)
   if(evidence)await p.screenshot({path:resolve(evidence,mode+'-cropped-after-resize.png')})
  }
  await cancel()
  await p.setViewportSize({width,height:820});await mount(mode)
  const top=pane.locator(':scope > ul'),item=top.locator(':scope > li').first().locator(':scope > ul > li').first()
  const m=await measure(item),outer=await rect(top),r=await rect(item)
  await begin(item)
  const live=await measure(item),clone=scene.locator(':scope > ul > li')
  compare(m,live,mode+' task source unchanged');compare(live,await measure(clone),mode+' nested task '+width)
  near((await rect(clone)).x-(await rect(scene)).x,r.x-outer.x,mode+' original indentation')
  assert.ok(await clone.getByText('Grandchild indented detail',{exact:true}).isVisible())
  assert.equal(await clone.locator('.lmd-ghost-checkbox[data-checked]').count(),1)
  if(evidence)await p.screenshot({path:resolve(evidence,mode+'-'+width+'-nested.png')})
  await cancel()
  console.log('PASS',mode,width,'real line boxes, bold/italic/inline, fixed root size, nested indentation/markers, cancel'+(width===1230?', live viewport resize':''))
 }
 // Representative heading and fenced-code blocks retain their distinct
 // source fonts, code colors, language-label geometry and unwrapped rows.
 if(!process.argv[2]||process.argv[2]==='extras')for(const mode of ['wysiwyg','ir']){
  await p.setViewportSize({width:1230,height:820});await mount(mode)
  const pane=f.locator('.vditor-'+mode+' > .vditor-reset:visible')
  for(const [name,target,replica] of [
    ['heading',pane.locator(':scope > h1'),scene.locator(':scope > h1')],
    ['code',pane.locator(':scope > [data-type=code-block]'),scene.locator(':scope > div')],
  ]){
   const original=await measure(target)
   await begin(target);const copied=await measure(replica)
   compare(original,copied,mode+' '+name)
   if(name==='code')assert.ok(copied.segments.some(s=>s.text.includes('veryLongLogMessage')),'long source code kept')
   if(evidence)await p.screenshot({path:resolve(evidence,mode+'-'+name+'.png')})
   await cancel()
   console.log('PASS',mode,name,'exact original fonts/colors/line boxes, cancel')
  }
 }
 assert.deepEqual(errors,[])
}finally{await browser.close()}
