// Real Chrome key events in the bundled editor. Routing only serves the isolated
// fixture; no production notes, system clipboard, or user settings are touched.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'

const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17680',source='Alpha Beta Gamma'
const modes=['wysiwyg','ir','sv'],widths=[1230,390]
let checks=0,disabledFallbacks=0
try{
 for(const width of widths){
  const context=await browser.newContext({viewport:{width,height:760},hasTouch:width===390})
  const page=await context.newPage(),errors=[]
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
   const url=route.request().url()
   if(url===origin+'/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><style>*{margin:0}iframe{width:100vw;height:94vh;border:0}</style><title>Grid QA</title>'})
   if(url===origin+'/editor.html')return route.fulfill({contentType:'text/html;charset=utf-8',body:html})
   return route.abort()
  })
  await page.goto(origin)
  for(const mode of modes){
   const mount=async source=>{
   await page.evaluate(({mode,source})=>{
    window.qa?.port.close();document.querySelector('iframe')?.remove()
    const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
    const {port1,port2}=new MessageChannel(),qa=window.qa={port:port1,ready:false,changes:0}
    port1.onmessage=({data})=>{
     if(data.type==='hello'){port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'});port1.postMessage({type:'state',mode,readOnly:false,value:source,history:{domain:'grid',seq:1,editable:true,requestFloor:0}})}
     if(data.type==='change')qa.changes++
     if(data.type==='ready')qa.ready=true
    }
    el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'grid'},'*',[port2]);document.body.append(el)
   },{mode,source})
   await page.waitForFunction(()=>window.qa.ready)
   }
   await mount(source)
   const frame=page.frameLocator('iframe'),pane=frame.locator(mode==='sv'?'.vditor-sv textarea:visible,textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
   const toolbar=frame.locator('.lmd-selection-actions'),type=frame.locator('.lmd-selection-type-button')
   const resizeFrame=async height=>{
    // setViewportSize resolves before the iframe's resize listener necessarily
    // runs. That listener correctly closes any old palette. Wait for it before
    // starting the next independent keyboard selection.
    await frame.locator('html').evaluate(()=>{window.qaResize=new Promise(resolve=>addEventListener('resize',()=>requestAnimationFrame(()=>resolve(true)),{once:true}))})
    await page.setViewportSize({width,height})
    await frame.locator('html').evaluate(()=>window.qaResize)
   }
   const index=()=>toolbar.evaluate(el=>Array.from(el.children).indexOf(document.activeElement))
   const focus=async i=>{
    await page.keyboard.press('Alt+Shift+F')
    assert.ok(await type.evaluate(el=>el===document.activeElement))
    // Left wraps from the type button to the last enabled action.
    for(let step=0;step<11&&await index()!==i;step++)await page.keyboard.press('ArrowLeft')
    assert.equal(await index(),i)
   }
   const checkGrid=async(label,requiresDisabled=false)=>{
    await toolbar.waitFor({state:'visible'});await frame.locator('.lmd-selection-toolbar:visible:not([aria-busy=true])').waitFor({state:'visible'})
    const items=await toolbar.locator('button').evaluateAll(bs=>bs.map(b=>({disabled:b.disabled,x:b.offsetLeft,y:b.offsetTop})))
    assert.equal(items.length,10)
    if(requiresDisabled)assert.ok(items.some(b=>b.disabled),label+' must cover a genuinely disabled action')
    assert.ok(items.slice(0,5).every((b,i)=>b.y===items[0].y&&items[i+5].y> b.y&&items[i+5].x===b.x))
    for(let i=0;i<10;i++){
     if(items[i].disabled)continue
     const col=i%5,other=i<5?5:0
     // Retain the column, else choose the closest enabled column (left on ties).
     const targets=[0,1,2,3,4].filter(c=>!items[other+c].disabled).sort((a,b)=>Math.abs(a-col)-Math.abs(b-col)||a-b)
     const expected=targets.length?other+targets[0]:-1
     await focus(i);await page.keyboard.press(i<5?'ArrowDown':'ArrowUp')
     assert.equal(await index(),expected,`${mode}/${width} ${label} vertical from ${i}`)
     if(expected>=0&&expected%5!==col)disabledFallbacks++
     await focus(i);await page.keyboard.press(i<5?'ArrowUp':'ArrowDown')
     assert.ok(await type.evaluate(el=>el===document.activeElement),'outer edge returns to type control')
     checks+=2
    }
    await page.keyboard.press('Escape');await toolbar.waitFor({state:'hidden'})
   }
   for(const partial of [false,true]){
    await pane.focus();await page.keyboard.press('Control+Home')
    if(partial)await page.keyboard.press('Shift+ArrowRight');else await page.keyboard.press('Control+a')
    await checkGrid('partial='+partial)
   }
   // A keyboard user must see the focused item even if the type submenu overflows.
   await resizeFrame(345)
   await pane.focus();await page.keyboard.press('Control+a');await toolbar.waitFor({state:'visible'});await frame.locator('.lmd-selection-toolbar:visible:not([aria-busy=true])').waitFor({state:'visible'})
   await page.keyboard.press('Alt+Shift+F');await page.keyboard.press('ArrowDown')
   const menu=frame.locator('.lmd-selection-types')
   await menu.waitFor({state:'visible'})
   assert.ok(await menu.evaluate(el=>el.scrollHeight>el.clientHeight),'fixture requires an overflowing list')
   const yBefore=await pane.evaluate(el=>el.scrollTop)
   for(const key of ['End','Home','ArrowDown','ArrowUp','End']){
    await page.keyboard.press(key)
    const bounds=await menu.evaluate(el=>{
     const button=document.activeElement,r=button?.getBoundingClientRect(),box=el.getBoundingClientRect()
     return {enabled:el.contains(button)&&!button.disabled,visible:r.top>=box.top-1&&r.bottom<=box.bottom+1,cmd:button?.dataset.convert}
    })
    assert.ok(bounds.enabled&&bounds.visible,`${mode}/${width} ${key} must reveal focused menu item ${bounds.cmd}`)
    checks++
   }
   assert.equal(await pane.evaluate(el=>el.scrollTop),yBefore,'only the submenu can scroll')
   await page.keyboard.press('Escape');assert.ok(await type.evaluate(el=>el===document.activeElement))
   await page.keyboard.press('Escape');await toolbar.waitFor({state:'hidden'})
   await resizeFrame(760)
   assert.equal(await page.evaluate(()=>window.qa.changes),0,'navigation must not edit the document')
   console.log('PASS toolbar keyboard',mode,width)
   // Independent fixture: partial ordinary rows legitimately permit list
   // and fold conversions now. A heading deliberately cannot be folded
   // or converted via quick row actions; use trusted keys on its label.
   await mount('## Alpha Beta Gamma')
   await pane.focus();await page.keyboard.press('Control+Home')
   if(mode!=='wysiwyg')for(let i=0;i<3;i++)await page.keyboard.press('ArrowRight')
   for(let i=0;i<5;i++)await page.keyboard.press('Shift+ArrowRight')
   const headingSelection=await pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.value.slice(e.selectionStart,e.selectionEnd):
    (getSelection()?.toString()??'').replace(/[\u200b\r\n]/g,''))
   assert.equal(headingSelection,'Alpha','fixture must really select the heading label')
   await checkGrid('heading with genuinely disabled structural actions',true)
   assert.equal(await page.evaluate(()=>window.qa.changes),0,'heading keyboard navigation must not edit the document')
   console.log('PASS toolbar heading keyboard',mode,width)
  }
  assert.deepEqual(errors,[]);await context.close()
 }
 assert.ok(disabledFallbacks>0,'fixture covers genuinely disabled destination columns')
 console.log('PASS',checks,'keyboard moves;',disabledFallbacks,'disabled-column fallbacks')
}finally{await browser.close()}
