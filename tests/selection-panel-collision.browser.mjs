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
 await page.evaluate(md=>{
  const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel();window.qa={port:port1,events:[]}
  port1.onmessage=({data})=>{window.qa.events.push(data.type);if(data.type==='hello'){
   port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'});port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,value:md,history:{domain:'dual-toolbar',seq:1,editable:true,requestFloor:0}})
  }}
  el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'dual'},'*',[port2]);document.body.append(el)
 },md)
 await page.waitForFunction(()=>window.qa.events.includes('ready'))
 const frame=page.frameLocator('iframe'),pane=frame.locator('.vditor-wysiwyg > .vditor-reset:visible'),toolbar=frame.locator('.lmd-selection-toolbar')
 const panel=frame.locator('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]:visible')
 let n=0,tableOverlaps=0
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
    return {a,b,d,sel:getSelection().toString(),table:!!n.querySelector(':scope>.lmd-table-dimensions'),outside:n.hasAttribute('data-lmd-outside'),compact:n.hasAttribute('data-lmd-action-strip'),overlap:a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y}
   })
   assert.equal(g.sel.trim(),word);if(g.outside)throw Error('property panel not in view')
   if(!g.table){
    assert.ok(g.compact);assert.equal(g.overlap,false,JSON.stringify({width,height,word,...g}))
    // Prove the native button is still reachable, not merely painted.
    const reached=await panel.evaluate(p=>[...p.querySelectorAll(':scope > button')].every(btn=>{
     const r=btn.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
     return btn.contains(hit)
    }))
    assert.ok(reached,'compact move controls must remain hittable')
   }else{
    if(g.overlap)tableOverlaps++
    assert.ok(g.d.up&&g.d.down)
    const hit=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y
    if(width===390||width===550)assert.ok(!hit(g.a,g.d.up)&&!hit(g.a,g.d.down),'nearby table move controls remain clear when feasible')
   }
   n++
  }
 }
 assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>window.qa.events.filter(e=>e==='change').length),0)
 assert.ok(tableOverlaps>0,'the extensive table form need not displace the palette entirely')
 console.log('PASS',n,'real mouse selections: compact strip reachable, extended form may overlap; no Markdown changes')
}finally{await browser.close()}
