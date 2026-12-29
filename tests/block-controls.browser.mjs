// Local fixture host; gestures, drag, clipboard, undo and redo run through
// native Chromium and the production, opaque sandboxed editor iframe.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680',initial='Alpha\n\nBravo\n\nCharlie',errors=[]
let inspected
const browser=await chromium.launch({...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
try{
  const page=await browser.newPage({viewport:{width:1230,height:780}});inspected=page;page.setDefaultTimeout(6000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{const url=route.request().url();if(url===origin+'/')return route.fulfill({contentType:'text/html',body:'<textarea aria-label="Clipboard witness"></textarea>'});if(url===origin+'/editor.html')return route.fulfill({contentType:'text/html;charset=utf-8',body:html});return route.abort()})
  await page.goto(origin);const frame=page.frameLocator('iframe'),send=data=>page.evaluate(x=>window.fixture.port.postMessage(x),data)
  const value=()=>page.evaluate(()=>window.fixture.latest)
  async function match(wanted){await page.waitForFunction(str=>window.fixture.latest===str,wanted,{timeout:4500})}
  async function mount(mode,md=initial){
    await page.evaluate(({mode,md})=>{
      window.fixture?.port.close();document.querySelector('iframe')?.remove()
      const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts');el.style.cssText='width:98vw;height:86vh;border:none'
      const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,events:[],latest:md}
      port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
        port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
        port1.postMessage({type:'state',mode,readOnly:false,value:md,history:{domain:'qa-block-'+mode,seq:1,editable:true,requestFloor:0}})
      }if(data.type==='change')f.latest=data.value}
      el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'blocks'},'*',[port2]);document.body.append(el)
    },{mode,md})
    await page.waitForFunction(()=>window.fixture.events.includes('ready'))
  }
  for(const mode of ['wysiwyg','ir','sv']){
    await mount(mode)
    const launch=frame.getByRole('button',{name:'块操作',exact:true}),list=frame.getByRole('listbox',{name:'文档块'}),rows=list.getByRole('option')
    assert.equal(await launch.count(),0)
    await send({type:'blockOptions',enabled:true});await launch.click()
    assert.equal(await rows.count(),3)
    await rows.nth(0).click();await rows.nth(1).click({modifiers:['Shift']})
    assert.equal(await rows.nth(0).getAttribute('aria-selected'),'true');assert.equal(await rows.nth(1).getAttribute('aria-selected'),'true')
    // Background disk verification suspends transactions without changing
    // the editing lease, source or selection. A hard revoke is tested below.
    const hist=editable=>({type:'state',mode,readOnly:false,history:{domain:'qa-block-'+mode,seq:1,editable,requestFloor:0}})
    await send(hist(false));const dlg=frame.getByRole('dialog',{name:'块操作',exact:true})
    await frame.locator('.lmd-block-panel[aria-busy=true]').waitFor()
    assert.equal(await rows.nth(1).evaluate(el=>el===el.ownerDocument.activeElement),true)
    for(const control of await dlg.locator('.lmd-block-actions > *').all())assert.equal(await control.isDisabled(),true)
    assert.equal(await rows.evaluateAll(els=>els.some(el=>el.draggable)),false)
    await page.keyboard.press('Delete');await page.keyboard.press('Alt+ArrowDown')
    assert.equal(await value(),initial)
    await send(hist(true));await frame.locator('.lmd-block-panel[aria-busy=false]').waitFor()
    assert.equal(await frame.locator('.lmd-block-option[aria-selected=true]').count(),2)
    await page.keyboard.press('Control+c');const sink=page.getByRole('textbox',{name:'Clipboard witness'});await sink.fill('');await sink.press('Control+v')
    assert.equal(await sink.inputValue(),'Alpha\n\nBravo')
    await launch.click();await rows.nth(1).click();await frame.getByRole('button',{name:'下移选中的块'}).click()
    await match('Alpha\n\nCharlie\n\nBravo')
    await page.keyboard.press('Control+z');await match(initial);await page.keyboard.press('Control+y');await match('Alpha\n\nCharlie\n\nBravo')
    await launch.click();await rows.nth(0).click();await frame.getByLabel('转换块类型').selectOption('3');await match('## Alpha\n\nCharlie\n\nBravo')
    await launch.click();await rows.nth(1).click();await frame.getByRole('button',{name:'创建副本'}).click();await match('## Alpha\n\nCharlie\n\nCharlie\n\nBravo')
    await launch.click();await rows.nth(1).click();await rows.nth(2).click({modifiers:['Shift']});await page.keyboard.press('Delete')
    await match('## Alpha\n\nBravo')
    await launch.click();await rows.nth(0).dragTo(rows.nth(1),{targetPosition:{x:50,y:22}})
    await match('Bravo\n\n## Alpha')
    const changes=await page.evaluate(()=>window.fixture.events.filter(t=>t==='change').length)
    await send({type:'blockOptions',enabled:false});await launch.waitFor({state:'hidden'});await send({type:'blockOptions',enabled:true});await launch.waitFor({state:'visible'})
    assert.equal(changes,await page.evaluate(()=>window.fixture.events.filter(t=>t==='change').length))
    await launch.click();await send({type:'state',mode,readOnly:true,history:{domain:'qa-block-'+mode,seq:2,editable:false,requestFloor:0}})
    await launch.waitFor({state:'hidden'});assert.equal(await list.count(),0)
    assert.equal(await value(),'Bravo\n\n## Alpha')
    console.log('PASS '+mode+' range/copy/move/undo/redo/convert/duplicate/delete/drag/toggle/lease')
  }
  // Every accepted block transaction adds exactly one source-changing undo
  // stop, even when the two commands target different offsets in identical
  // adjacent blocks. Ordinary interleaved typing keeps its own native stop.
  for(const mode of ['wysiwyg','ir','sv']){
    await mount(mode)
    await send({type:'blockOptions',enabled:true})
    const launch=frame.getByRole('button',{name:'块操作',exact:true}),rows=frame.getByRole('option')
    const pane=frame.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
    const dup=async n=>{await launch.click();await rows.nth(n).click();await frame.getByRole('button',{name:'创建副本'}).click()}
    const states=[initial,initial+'\n\nCharlie',initial+'\n\nCharlie\n\nCharlie']
    await dup(2);await match(states[1]);await dup(3);await match(states[2])
    for(const expected of [states[1],states[0]]){await page.keyboard.press('Control+z');await match(expected)}
    for(const expected of states.slice(1)){await page.keyboard.press('Control+y');await match(expected)}
    // Append via the real typing owner, then immediately move a different
    // block (no artificial host source changed behind the editor).
    await pane.press('Control+End');await page.keyboard.type('X')
    const typed=states[2]+'X';await match(typed)
    await launch.click();await rows.first().click();await frame.getByRole('button',{name:'下移选中的块'}).click()
    const moved=typed.replace('Alpha\n\nBravo','Bravo\n\nAlpha');await match(moved)
    for(const expected of [typed,states[2]]){await page.keyboard.press('Control+z');await match(expected)}
    for(const expected of [typed,moved]){await page.keyboard.press('Control+y');await match(expected)}
    assert.equal(await pane.evaluate(el=>el===el.ownerDocument.activeElement),true)
    console.log('PASS '+mode+' repeated duplicate and native text interleave, exact undo/redo')
  }
  // Hold the physical drag over the live rich editor (not just panel rows).
  for(const mode of ['wysiwyg','ir']){
    await mount(mode);await send({type:'blockOptions',enabled:true})
    const pane=frame.locator(mode==='ir'?'.vditor-ir > .vditor-reset':'.vditor-wysiwyg > .vditor-reset')
    const box=pane.locator(':scope > p');await box.nth(0).hover()
    const grip=frame.getByRole('button',{name:'选择或拖动此块'});await grip.waitFor({state:'visible'})
    await grip.dragTo(box.nth(2),{targetPosition:{x:30,y:22}});await match('Bravo\n\nCharlie\n\nAlpha')
    await box.nth(0).hover();await grip.click()
    await box.nth(2).click({modifiers:['Shift'],position:{x:12,y:8}})
    assert.equal(await frame.locator('.lmd-block-option[aria-selected=true]').count(),3)
    assert.equal(await box.first().evaluate(el=>el.ownerDocument.defaultView.CSS.highlights.has('lmd-selected-blocks')),true)
    assert.equal(await frame.locator('.lmd-block-option[tabindex="0"]').evaluate(el=>el===el.ownerDocument.activeElement),true)
    await page.keyboard.press('Escape')
    await frame.getByRole('dialog',{name:'块操作',exact:true}).waitFor({state:'hidden'})
    assert.equal(await box.first().evaluate(el=>el.ownerDocument.defaultView.CSS.highlights.has('lmd-selected-blocks')),false)
    assert.equal(await value(),'Bravo\n\nCharlie\n\nAlpha')

    // Refusal (managed TOC region) does not replace content or create a
    // native undo step on a fresh editor.
    const guarded='<!-- localmd:toc:start -->\n\nAlpha\n\n<!-- localmd:toc:end -->\n\nTail'
    await mount(mode,guarded);await send({type:'blockOptions',enabled:true})
    const launcher=frame.getByRole('button',{name:'块操作',exact:true})
    await Promise.race([launcher.waitFor({state:'visible'}),frame.locator('#guard').waitFor({state:'visible'})])
    if(await launcher.isVisible()){
      await launcher.click();const li=frame.getByRole('listbox',{name:'文档块'});await li.getByRole('option').nth(1).click()
      assert.equal(await frame.getByRole('button',{name:'删除选中的块'}).isDisabled(),true)
    }
    assert.equal(await value(),guarded)
    console.log('PASS '+mode+' in-document grip drag and protected document')
  }
  assert.deepEqual(errors,[])
 }catch(e){
   const frm=inspected?.frames()[1];if(frm)console.error('UI',await frm.evaluate(()=>({panel:document.querySelector('.lmd-block-panel')?.outerHTML.slice(0,450),tip:document.querySelector('.vditor-tip')?.textContent,guard:document.querySelector('#guard')?.textContent,active:document.activeElement?.outerHTML.slice(0,160),controls:document.querySelectorAll('.lmd-block-option').length})).catch(()=>null),'errors',errors)
   throw e
}finally{await browser.close()}
