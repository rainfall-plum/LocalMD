// Local fixture host; gestures, drag, clipboard, undo and redo run through
// native Chromium and the production, opaque sandboxed editor iframe.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
const require=createRequire(process.env.LOCALMD_TEST_PACKAGE||new URL('../package.json',import.meta.url)),{chromium}=require('playwright')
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
  async function mount(mode,md,allow=true){
    await page.evaluate(({mode,md,allow})=>{
      window.fixture?.port.close();document.querySelector('iframe')?.remove()
      const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts');el.style.cssText='width:98vw;height:86vh;border:none'
      const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,events:[],latest:md}
      port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
        port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
        port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:allow,value:md,history:{domain:'qa-block-'+mode,seq:1,editable:true,requestFloor:0}})
      }if(data.type==='change')f.latest=data.value}
      el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'blocks'},'*',[port2]);document.body.append(el)
    },{mode,md,allow})
    await page.waitForFunction(()=>window.fixture.events.includes('ready'))
  }

  const launch=frame.getByRole('button',{name:'块操作',exact:true}),rows=frame.getByRole('listbox',{name:'文档块'}).getByRole('option')
  const snapshot=()=>page.evaluate(()=>({...window.fixture,port:undefined}))
  const raw='Alpha\n\n\nBravo\n\nTail',edited='Bravo\n\nAlpha\n\nTail'
  for(const mode of ['wysiwyg','ir']){
    await mount(mode,raw,true);await send({type:'blockOptions',enabled:true})
    await launch.click();await rows.nth(0).click();await frame.getByRole('button',{name:'下移选中的块'}).click()
    await match(edited)
    let s=await snapshot();assert.equal(s.events.filter(t=>t==='change').length,1)
    await page.keyboard.press('Control+z');await match(raw);await page.keyboard.press('Control+y');await match(edited)
    console.log('PASS '+mode+' explicit command only, bounded gap, no open write, exact native undo/redo')
    await mount(mode,raw,false);await send({type:'blockOptions',enabled:true})
    await frame.locator('#guard').waitFor({state:'visible'})
    assert.equal(await launch.isVisible(),false);s=await snapshot();assert.equal(s.latest,raw);assert.equal(s.events.filter(t=>t==='change').length,0)
    console.log('PASS '+mode+' disabled keeps guard and no changes')
    // The irregular first gap is not in the selected B/C movement.
    // Preserve it as exact source while the rich projection normalizes it.
    const outside='Start\n\n\nNext\n\nBravo\n\nCharlie'
    await mount(mode,outside,true);await send({type:'blockOptions',enabled:true});await launch.click()
    await rows.nth(2).click();await frame.getByRole('button',{name:'下移选中的块'}).click()
    const outsideMoved='Start\n\n\nNext\n\nCharlie\n\nBravo'
    await match(outsideMoved)
    s=await snapshot();assert.equal(s.events.filter(t=>t==='change').length,1)
    await page.keyboard.press('Control+z');await match(outside)
    await page.keyboard.press('Control+y');await match(outsideMoved)
    console.log('PASS '+mode+' unselected gap unchanged after move/undo/redo')
  }
  await mount('sv',raw,true);await send({type:'blockOptions',enabled:true});await launch.click()
  await rows.nth(0).click();await frame.getByRole('button',{name:'下移选中的块'}).click()
  await match('Bravo\n\n\nAlpha\n\nTail');await page.keyboard.press('Control+z');await match(raw)
  assert.deepEqual(errors,[]);console.log('PASS sv zero normalization and undo; 0 pageerrors')
}finally{await browser.close()}
