// Native mouse selections in the isolated production editor. DOM reads measure
// geometry only. No property popup, selection range or document is injected.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17680'
try{
 const page=await browser.newPage({viewport:{width:550,height:430}});page.setDefaultTimeout(4000)
 const errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style>'}):
  r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
 await page.goto(origin+'/')
 const md='- Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliet\n- Next item\n\n1. Mercury Venus Earth Mars Jupiter Saturn Uranus Neptune\n2. Another item\n\n| City | Name |\n| --- | --- |\n| Toronto | Boston |\n| Paris | Oslo |'
 const mount=async source=>{
 await page.evaluate(md=>{
  window.qa?.port.close();document.querySelector('iframe')?.remove()
  const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel();window.qa={port:port1,events:[]}
  port1.onmessage=({data})=>{window.qa.events.push(data.type);if(data.type==='hello'){
   port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'});port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,value:md,history:{domain:'dual-toolbar',seq:1,editable:true,requestFloor:0}})
  }}
  el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'dual'},'*',[port2]);document.body.append(el)
 },source)
 await page.waitForFunction(()=>window.qa.events.includes('ready'))
 }
 await mount(md)
 const frame=page.frameLocator('iframe'),pane=frame.locator('.vditor-wysiwyg > .vditor-reset:visible'),toolbar=frame.locator('.lmd-selection-toolbar')
 const panel=frame.locator('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]:visible')
 let n=0,tableOverlaps=0,pairedChecks=0,unpairedChecks=0
 for(const [width,height] of [[550,430],[390,700],[780,400]]){
  await page.setViewportSize({width,height});await pane.waitFor()
  for(const [selector,word] of [['ul>li','Alpha'],['ul>li','Echo'],['ul>li','India'],['ol>li','Jupiter'],['tbody td','Toronto']]){
   const target=pane.locator(selector).first()
   await target.scrollIntoViewIfNeeded()
   await page.keyboard.press('Escape');await page.mouse.click(2,2)
   const {x,y}=await target.evaluate((el,word)=>{
    const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
    for(let t;t=walk.nextNode();){const i=t.data.indexOf(word);if(i<0)continue
     const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+word.length);const b=r.getBoundingClientRect()
     return {x:(b.left+b.right)/2,y:(b.top+b.bottom)/2}
    }
    throw Error('word not found')
   },word)
   await page.mouse.dblclick(x,y);await toolbar.waitFor()
   await panel.waitFor();await page.waitForTimeout(290)
   const g=await toolbar.evaluate(p=>{
    const n=document.querySelector('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]')
    const reading=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}}
    const a=reading(p),b=reading(n)
    const d=Object.fromEntries([...n.querySelectorAll(':scope > button')].map(x=>[x.dataset.type,reading(x)]))
    return {a,b,d,paired:n.hasAttribute('data-lmd-selection-paired'),sel:getSelection().toString(),table:!!n.querySelector(':scope>.lmd-table-dimensions'),outside:n.hasAttribute('data-lmd-outside'),compact:n.hasAttribute('data-lmd-action-strip'),overlap:a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y}
   })
   assert.equal(g.sel.trim(),word);if(g.outside)throw Error('property panel not in view')
   if(!g.table){
    assert.ok(g.compact);assert.equal(g.overlap,false,JSON.stringify({width,height,word,...g}))
    const shouldPair=width===550&&word==='Echo'||width===390&&['Alpha','Echo','India'].includes(word)
    assert.equal(g.paired,shouldPair,JSON.stringify({width,height,word,...g}))
    if(g.paired){
     assert.ok(Math.abs(g.a.y-g.b.y)<=.5&&Math.abs(g.a.h-g.b.h)<=.5,'paired panel must have the exact palette top/height')
     pairedChecks++
    }else{assert.ok(g.b.h<g.a.h,'distant or vertically stacked strip retains its compact height');unpairedChecks++}
    // Prove the native button is still reachable, not merely painted.
    const reached=await panel.evaluate(p=>[...p.querySelectorAll(':scope > button')].every(btn=>{
     const r=btn.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
     return btn.contains(hit)
    }))
    assert.ok(reached,'compact move controls must remain hittable')
    if(g.paired){
     // Clear selection normally; the next collapsed-click panel must keep
     // its original height, proving the pairing override does not linger.
     await page.keyboard.press('Escape');await toolbar.waitFor({state:'hidden'})
     await page.mouse.click(x,y);await panel.waitFor()
     await frame.locator('html').evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
     const original=await panel.evaluate(p=>({height:p.getBoundingClientRect().height,paired:p.hasAttribute('data-lmd-selection-paired'),style:p.style.getPropertyValue('--lmd-selection-pair-height')}))
     assert.ok(!original.paired&&!original.style&&Math.abs(original.height-(width===390?43:39))<=.5,JSON.stringify(original))
    }
   }else{
    assert.equal(g.paired,false,'never force a table form to the selection palette height')
    if(g.overlap)tableOverlaps++
    assert.ok(g.d.up&&g.d.down)
    const hit=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y
    if(width===390||width===550)assert.ok(!hit(g.a,g.d.up)&&!hit(g.a,g.d.down),'nearby table move controls remain clear when feasible')
   }
   n++
  }
 }
 assert.equal(await page.evaluate(()=>window.qa.events.filter(e=>e==='change').length),0)
 // A long writing pane exercises actual viewport movement, not synthetic
 // Range adjustment or programmatically mutating the pane scrollTop.
 await page.setViewportSize({width:550,height:430})
 await mount(md+'\n\n'+Array.from({length:32},(_,i)=>'Review note '+i).join('\n\n'))
 const row=pane.locator('ul>li').first(),point=await row.evaluate(el=>{
  const t=el.firstChild,i=t.textContent.indexOf('Echo'),r=document.createRange()
  r.setStart(t,i);r.setEnd(t,i+4);const b=r.getBoundingClientRect()
  return {x:(b.left+b.right)/2,y:(b.top+b.bottom)/2}
 })
 await page.mouse.dblclick(point.x,point.y);await toolbar.waitFor();await panel.waitFor()
 const inside=page.frames()[1],paired=()=>panel.evaluate(el=>{
  const p=document.querySelector('.lmd-selection-toolbar'),a=p.getBoundingClientRect(),b=el.getBoundingClientRect()
  return el.hasAttribute('data-lmd-selection-paired')&&Math.abs(a.y-b.y)<.5&&Math.abs(a.height-b.height)<.5
 })
 await inside.waitForFunction(()=>document.querySelector('[data-lmd-selection-paired]'))
 assert.ok(await paired())
 await toolbar.locator('.lmd-selection-type-button').click()
 const menu=frame.locator('.lmd-selection-types');await menu.waitFor()
 const a=await panel.boundingBox(),b=await menu.boundingBox()
 assert.ok(a.x+a.width<=b.x||b.x+b.width<=a.x||a.y+a.height<=b.y||b.y+b.height<=a.y,'subtype menu must respect the expanded strip')
 await toolbar.locator('.lmd-selection-type-button').click();await menu.waitFor({state:'hidden'})
 const y=(await toolbar.boundingBox()).y
 await page.mouse.move(8,305);await page.mouse.wheel(0,18)
 await inside.waitForFunction(y=>Math.abs(document.querySelector('.lmd-selection-toolbar').getBoundingClientRect().y-y)>15,y)
 await inside.waitForFunction(()=>{const a=document.querySelector('.lmd-selection-toolbar')?.getBoundingClientRect(),el=document.querySelector('[data-lmd-selection-paired]'),b=el?.getBoundingClientRect();return a&&b&&Math.abs(a.y-b.y)<.5&&Math.abs(a.height-b.height)<.5})
 assert.ok(await paired());assert.equal((await pane.evaluate(()=>getSelection().toString())).trim(),'Echo')
 // Native placement may update on the next frame after scroll; ensure
 // once it settles the observers do not repeatedly write pair variables.
 await page.waitForTimeout(120)
 const mutations=await panel.evaluate(el=>new Promise(resolve=>{
  let n=0;const m=new MutationObserver(records=>{n+=records.length})
  m.observe(el,{attributes:true,attributeFilter:['style','data-lmd-selection-paired']})
  setTimeout(()=>{m.disconnect();resolve(n)},180)
 }))
 assert.ok(mutations<=1,'settled pair must not schedule repeated layout writes: '+mutations)
 await page.mouse.wheel(0,800);await toolbar.waitFor({state:'hidden'})
 assert.equal(await frame.locator('[data-lmd-selection-paired]').count(),0)
 await page.mouse.wheel(0,-818);await toolbar.waitFor()
 await inside.waitForFunction(()=>document.querySelector('[data-lmd-selection-paired]'))
 assert.ok(await paired());assert.equal((await pane.evaluate(()=>getSelection().toString())).trim(),'Echo')
 assert.equal(await page.evaluate(()=>window.qa.events.filter(e=>e==='change').length),0)
 console.log('PASS paired strip and menu avoid one another; wheel follows, offscreen restores intrinsic height, return re-pairs; stable writes:',mutations)
 // Crossing the compact-button media-query breakpoint must discard the
 // desktop intrinsic size, not reuse it when the mobile pane is resized.
 await page.setViewportSize({width:390,height:700});await toolbar.waitFor({state:'hidden'})
 await inside.waitForFunction(()=>!document.querySelector('[data-lmd-selection-paired]'))
 const mobilePoint=await row.evaluate(el=>{
  const t=el.firstChild,i=t.textContent.indexOf('Echo'),r=document.createRange()
  r.setStart(t,i);r.setEnd(t,i+4);const b=r.getBoundingClientRect()
  return {x:(b.left+b.right)/2,y:(b.top+b.bottom)/2}
 })
 await page.mouse.click(mobilePoint.x,mobilePoint.y);await panel.waitFor()
 const intrinsic=await panel.evaluate(el=>{const b=el.getBoundingClientRect();return {w:b.width,h:b.height,var:el.style.getPropertyValue('--lmd-selection-pair-width')}})
 assert.deepEqual(intrinsic,{w:79,h:43,var:''})
 await page.mouse.dblclick(mobilePoint.x,mobilePoint.y);await toolbar.waitFor()
 await inside.waitForFunction(()=>document.querySelector('[data-lmd-selection-paired]'));assert.ok(await paired())
 assert.equal((await panel.boundingBox()).width,79,'paired width reflects larger mobile controls')
 assert.equal(await page.evaluate(()=>window.qa.events.filter(e=>e==='change').length),0)
 console.log('PASS desktop→mobile resize closes pair; native 79×43 strip and refreshed width after selection')
 assert.deepEqual(errors,[])
 assert.ok(tableOverlaps>0,'the extensive table form need not displace the palette entirely')
 assert.equal(pairedChecks,4);assert.equal(unpairedChecks,8)
 console.log('PASS',n,'real mouse selections:',pairedChecks,'paired + restored,',unpairedChecks,'unpaired short strips, 3 independent tables; no Markdown changes')
}finally{await browser.close()}
