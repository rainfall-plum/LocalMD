// Serial Chrome input in the built sandbox. Only the read-only timer observes
// the event, selected word and DOM marks; all edits are toolbar/pointer input.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const host='http://127.0.0.1:17680'
const browser=await chromium.launch({channel:'chrome'})
try{
 for(const kind of (process.env.QA_PAINT_CASES||'plain,mixed').split(',')){
 const page=await browser.newPage({viewport:{width:1250,height:850}});page.setDefaultTimeout(8000)
 const errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.addInitScript(()=>{
  if(window===parent)return
  const f=window.paintFixture={records:[],renders:0,whole:0,serial:0}
  let decorate
  Object.defineProperty(window,'localLute',{configurable:true,get(){return decorate},set(fn){decorate=(...args)=>{
   const lute=fn(...args)
   if(lute.paintWrapped)return lute
   lute.paintWrapped=true
   for(const key of ['RenderJSON','VditorDOM2Md','VditorIRDOM2Md']){
    const r=lute[key];if(!r)continue
    lute[key]=function(s,...rest){if(key==='RenderJSON'){f.renders++;if(s.includes('STARTNOTE')&&s.includes('ENDNOTE'))f.whole++}else if(s.includes('STARTNOTE')&&s.includes('ENDNOTE'))f.serial++;return r.call(this,s,...rest)}
   }return lute
  }}})
  const label=()=>document.getSelection()?.toString().trim()
  // Event Timing, when Chrome emits an entry, is the click's duration to
  // next paint (quantized to 8 ms, entries below the minimum may be absent).
  new PerformanceObserver(list=>{for(const e of list.getEntries()){if(e.name!=='click')continue
   const rec=f.records.find(r=>Math.abs(r.start-e.startTime)<1)
   if(rec)rec.eventToPaint=e.duration
  }}).observe({type:'event',buffered:true,durationThreshold:16})
  document.addEventListener('click',e=>{
   const el=e.target.closest?.('.lmd-selection-toolbar button[data-format]')
   if(!el||!e.isTrusted)return
   const format=el.dataset.format,tag={bold:'strong,b',italic:'em,i',strike:'s,del,strike'}[format]
   if(!tag)return
   const start=e.timeStamp,parses=f.renders,whole=f.whole,serial=f.serial
   const record={format,start};f.records.push(record)
   const observe=()=>{const sel=getSelection(),r=sel?.rangeCount&&sel.getRangeAt(0),a=r?.startContainer
    const node=a?.nodeType===3?a.parentElement:a
    return {selected:label(),marked:!!node?.closest?.(tag),button:document.querySelector('.lmd-selection-toolbar button[data-format='+format+']')?.getAttribute('aria-pressed')}
   }
   const onEnd=event=>{
    if(event!==e)return // Vditor also receives its own nested synthetic toolbar click.
    window.removeEventListener('click',onEnd)
    record.handlerMs=+(performance.now()-start).toFixed(1);record.dispatch={renders:f.renders-parses,whole:f.whole-whole,serial:f.serial-serial};record.immediate=observe()
   }
   window.addEventListener('click',onEnd)
   requestAnimationFrame(()=>{record.beforePaintMs=+(performance.now()-start).toFixed(1);record.frame=observe();record.sameButton=el.isConnected
    record.beforePaint={renders:f.renders-parses,whole:f.whole-whole,serial:f.serial-serial}
   })
  },true)
 })
 await page.route('**/*',r=>r.request().url()===host+'/'?r.fulfill({contentType:'text/html',body:'<style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'}):r.request().url()===host+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
 const source=Array.from({length:160},(_,i)=>i===0?'STARTNOTE':i===159?'ENDNOTE':i===4?'Select Needle here now.':kind==='mixed'&&i%9===0?'## Section '+i:kind==='mixed'&&i%9===1?'A [linked][topic] paragraph.':kind==='mixed'&&i===3?'[topic]: https://example.org/':'Paragraph '+i+' normal learning material and carefully written detailed notes.'.repeat(2)).join('\n\n')
 await page.goto(host)
 await page.evaluate(source=>{const iframe=document.createElement('iframe');iframe.src='/editor.html';iframe.setAttribute('sandbox','allow-scripts');const {port1,port2}=new MessageChannel();const f=window.appFixture={port:port1,source,ready:false}
  port1.onmessage=({data})=>{if(data.type==='change')f.source=data.value;if(data.type==='ready')f.ready=true;if(data.type==='hello'){port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'});port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,allowMarkdownConversion:true,value:source,history:{domain:'paint',seq:1,editable:true,requestFloor:0}})}}
  iframe.onload=()=>iframe.contentWindow.postMessage({type:'connect',challenge:'paint'},'*',[port2]);document.body.append(iframe)},source)
 await page.waitForFunction(()=>appFixture.ready)
 const frame=page.frames()[1],pane=frame.locator('.vditor-wysiwyg > .vditor-reset:visible'),bar=frame.locator('.lmd-selection-toolbar')
 const para=pane.locator('p').filter({hasText:'Select Needle here now.'});await para.waitFor()
 const point=await para.evaluate(p=>{const r=new Range();r.setStart(p.firstChild,7);r.setEnd(p.firstChild,13);const box=r.getBoundingClientRect();return [box.x+box.width/2,box.y+box.height/2]})
 await page.mouse.dblclick(...point);await bar.waitFor()
 for(const name of ['bold','italic','strike']){
  const button=bar.locator('[data-format='+name+']');await button.click()
  await frame.waitForFunction(name=>paintFixture.records.some(r=>r.format===name&&r.frame),name)
  assert.equal(await frame.evaluate(()=>getSelection().toString().trim()),'Needle')
 }
 const actual=await page.evaluate(()=>appFixture.source);assert.match(actual,/Needle/);assert.notEqual(actual,source)
 // Read after the browser completed the following frame; this also lets
 // Event Timing deliver the last click. A sub-16ms click may not appear.
 await frame.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,0)))))
 const records=await frame.evaluate(()=>paintFixture.records)
 for(const r of records){assert.equal(r.immediate?.marked,true,JSON.stringify(r));assert.equal(r.immediate?.button,'true',JSON.stringify(r));assert.equal(r.frame.marked,true,JSON.stringify(r));assert.equal(r.frame.button,'true',JSON.stringify(r));if(!process.env.QA_PAINT_BASELINE){assert.equal(r.sameButton,true,'Do not discard the button under the pointer');assert.equal(r.beforePaint.whole,0,'Do not parse hypothetical whole documents before showing the result')}}
 // The next real click may arrive before the optional deferred refresh.
 // Precompute coordinates (no Playwright stability waits between clicks).
 const coords=async selector=>{const b=await bar.locator(selector).boundingBox();assert.ok(b);return [b.x+b.width/2,b.y+b.height/2]}
 // Return to the original exact text before checking a rapid B → I pair.
 await pane.focus();await page.keyboard.press('Escape')
 for(let i=0;i<3;i++)await page.keyboard.press('Control+z')
 await page.waitForFunction(()=>appFixture.source.includes('Select Needle here now.'))
 await page.mouse.dblclick(...point);await bar.waitFor()
 const xy1=await coords('[data-format=bold]'),xy2=await coords('[data-format=italic]')
 await page.mouse.click(...xy1);await page.mouse.click(...xy2)
 await page.waitForFunction(()=>appFixture.source.includes('Select ***Needle*** here now.'))
 await page.mouse.click(2,2);await bar.waitFor({state:'hidden'})
 // A pending refresh never reopens after leaving the selection.
 await frame.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,0)))))
 assert.ok(!await bar.isVisible(),'late refresh reopened a dismissed palette')
 console.log(JSON.stringify({kind,chars:source.length,records,errors,rapidMarks:true}))
 assert.deepEqual(errors,[])
 await page.close()
 }
}finally{await browser.close()}

