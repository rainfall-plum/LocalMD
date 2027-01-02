// Real mouse/keyboard test of consecutive edits on the same selection.
// Uses only synthetic documents and the shipped opaque editor iframe.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17680'
try{
 const p=await browser.newPage({viewport:{width:1100,height:700}});p.setDefaultTimeout(6000)
 const errors=[];p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!DOCTYPE html><style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
 await p.goto(origin+'/')
 const latest=()=>p.evaluate(()=>fixture.latest)
 const waitValue=async expected=>{await p.waitForFunction(s=>fixture.latest===s,expected,{timeout:5500}).catch(async e=>{throw Error(JSON.stringify({expected,actual:await latest(),error:e.message}))})}
 const mount=async(mode,md)=>{
  await p.evaluate(({mode,md})=>{window.fixture?.port.close();document.querySelector('iframe')?.remove()
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,events:[],latest:md}
   port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='change')f.latest=data.value;if(data.type==='hello'){port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'});port1.postMessage({type:'state',mode,readOnly:false,value:md,history:{domain:'qa-'+mode,seq:1,editable:true,requestFloor:0}})}}
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'persist'},'*',[port2]);document.body.append(el)
  },{mode,md})
  await p.waitForFunction(()=>fixture.events.includes('ready'))
  const frame=p.frames()[1],pane=frame.locator(mode==='sv'?'textarea:visible':'.vditor-'+mode+' > .vditor-reset:visible'),bar=frame.locator('.lmd-selection-toolbar')
  await pane.waitFor();return {pane,bar}
 }
 async function selectPart(mode,pane,selector,index,start,end,backward=false,sourceOffset=0){
  if(mode==='sv'){
   await pane.focus();await p.keyboard.press('Control+Home')
   for(let i=0;i<sourceOffset+(backward?end:start);i++)await p.keyboard.press('ArrowRight')
   for(let i=0;i<end-start;i++)await p.keyboard.press(backward?'Shift+ArrowLeft':'Shift+ArrowRight')
  }else{
   const points=await pane.locator(selector).nth(index).evaluate((e,{start,end})=>{
    const t=e.firstChild
    const point=at=>{const r=new Range();r.setStart(t,at);r.collapse(true);const b=r.getBoundingClientRect();return [b.x,b.y+b.height/2]}
    return [point(start),point(end)]
   },{start,end})
   const a=points[backward?1:0],b=points[backward?0:1]
   await p.mouse.move(...a);await p.mouse.down();await p.mouse.move(...b,{steps:8});await p.mouse.up()
  }
 }
 const selected=pane=>pane.evaluate(e=>{
  if(e instanceof HTMLTextAreaElement)return {text:e.value.slice(e.selectionStart,e.selectionEnd),backward:e.selectionDirection==='backward'}
  const sel=getSelection(),r=sel.getRangeAt(0),copy=r.cloneContents()
  copy.querySelectorAll('.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type="html-inline"],[contenteditable="false"]').forEach(n=>n.remove())
  return {text:(copy.textContent??'').replace(/[\u200b\r\n]/g,''),backward:sel.anchorNode===r.endContainer&&sel.anchorOffset===r.endOffset}
 })
 async function action(t,selector,expected,text,backward){
  const b=t.bar.locator(selector);assert.ok(await b.isEnabled(),selector+' disabled')
  await b.click();await waitValue(expected)
  assert.ok(await t.bar.isVisible(),selector+' closed the toolbar')
  const choice=await selected(t.pane);assert.equal(choice.text.trim(),text);assert.equal(choice.backward,backward)
 }
 let count=0
 for(const mode of ['wysiwyg','ir','sv']){
  const md='Alpha beta Gamma\n\nAlpha beta Gamma',t=await mount(mode,md)
  // Repeated label in a different paragraph is a negative control.
  await selectPart(mode,t.pane,'p',1,6,10,true,'Alpha beta Gamma\n\n'.length)
  await t.bar.waitFor();await t.bar.locator("xpath=self::*[not(@aria-busy='true')]").waitFor({state:'visible'});assert.equal((await selected(t.pane)).text,'beta')
  // Source-mode's exact native mark nesting differs from rich projection.
  // Assert the one observed baseline spelling for each mode, also on redo.
  const bold='Alpha beta Gamma\n\nAlpha **beta** Gamma',italic='Alpha beta Gamma\n\nAlpha ***beta*** Gamma',strike='Alpha beta Gamma\n\nAlpha '+(mode==='sv'?'~~***beta***~~':'***~~beta~~***')+' Gamma'
  await action(t,'[data-format=bold]',bold,'beta',true)
  await action(t,'[data-format=italic]',italic,'beta',true)
  await action(t,'[data-format=strike]',strike,'beta',true)
  // Normal Escape/keyboard undo remains a dismissal and a native undo.
  await p.mouse.click(2,2);await t.bar.waitFor({state:'hidden'})
  await t.pane.focus();await p.keyboard.press('Control+z');await waitValue(italic)
  await p.keyboard.press('Control+y');await waitValue(strike)
  count++;console.log('PASS',mode,'consecutive bold/italic/strike, repeated label, backwards selection, outside click, undo redo')
  const q=await mount(mode,'Alpha beta Gamma')
  await selectPart(mode,q.pane,'p',0,6,10,false);await q.bar.waitFor();await q.bar.locator("xpath=self::*[not(@aria-busy='true')]").waitFor({state:'visible'})
  await action(q,'[data-format=bold]','Alpha **beta** Gamma','beta',false)
  await action(q,'[data-quick-convert=clear]','Alpha beta Gamma','beta',false)
  await action(q,'[data-format=italic]','Alpha *beta* Gamma','beta',false)
  count++;console.log('PASS',mode,'clear-format remains open and permits another mark')
  const r=await mount(mode,'Hello')
  await selectPart(mode,r.pane,'p',0,0,5,false);await r.bar.waitFor();await r.bar.locator("xpath=self::*[not(@aria-busy='true')]").waitFor({state:'visible'})
  // The source proof may select literal Markdown syntax, but the command
  // must retain the exact original label and do no additional writes.
  await r.bar.locator('[data-quick-convert=bullet]').click();await waitValue('- Hello')
  assert.ok(await r.bar.isVisible(),mode+' list conversion closed toolbar')
  assert.equal((await selected(r.pane)).text.trim(),'Hello')
  await r.bar.locator('[data-format=bold]').click();await waitValue('- **Hello**')
  assert.ok(await r.bar.isVisible());count++;console.log('PASS',mode,'block conversion then bold on retained text')
 }
 for(const mode of ['wysiwyg','ir']){
  const t=await mount(mode,'- Alpha\n- Beta\n- Tail')
  const point=async(index,end)=>t.pane.locator('li').nth(index).evaluate((e,end)=>{
   const walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
   const node=walk.nextNode();const r=new Range();r.setStart(node,end?node.length:0);r.collapse(true)
   const b=r.getBoundingClientRect();return [b.x,b.y+b.height/2]
  },end)
  await p.mouse.move(...await point(0,false));await p.mouse.down();await p.mouse.move(...await point(1,true),{steps:8});await p.mouse.up()
  await t.bar.waitFor();await t.bar.locator("xpath=self::*[not(@aria-busy='true')]").waitFor({state:'visible'})
  await action(t,'[data-format=bold]','- **Alpha**\n- **Beta**\n- Tail','AlphaBeta',false)
  await action(t,'[data-format=italic]','- ***Alpha***\n- ***Beta***\n- Tail','AlphaBeta',false)
  count++;console.log('PASS',mode,'segmented list marks retain selection across source transaction')
 }
 assert.deepEqual(errors,[]);console.log('PASS',count,'consecutive-edit groups')
}finally{await browser.close()}
