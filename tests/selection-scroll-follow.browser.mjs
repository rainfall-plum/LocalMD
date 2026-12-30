// Actual Chromium selection + wheel input in the production sandboxed iframe.
// Reading geometry is an observation; no synthetic selection/scroll or edits.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17680'
try{
 for(const mode of ['wysiwyg','ir','sv']){
  const page=await browser.newPage({viewport:{width:1270,height:850}})
  page.setDefaultTimeout(5000)
  const errors=[];page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>body{margin:0;overflow:hidden}iframe{width:100vw;height:100vh;border:0}</style>'}):
   r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
  await page.goto(origin+'/')
  const md=Array.from({length:65},(_,i)=>'Note '+i+': compare the displayed values.').join('\n\n')
  await page.evaluate(({mode,md})=>{
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel();window.fixture={port:port1,events:[]}
   port1.onmessage=({data})=>{
    window.fixture.events.push(data.type)
    if(data.type==='hello'){
     port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
     port1.postMessage({type:'state',mode,readOnly:false,value:md,history:{domain:'scroll-'+mode,seq:1,editable:true,requestFloor:0}})
    }
   }
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'scroll'},'*',[port2]);document.body.append(el)
  },{mode,md})
  await page.waitForFunction(()=>window.fixture.events.includes('ready'),undefined,{timeout:15000})
  const frame=page.frameLocator('iframe'),toolbar=frame.getByRole('toolbar',{name:'选区编辑工具栏'}),menu=frame.getByRole('menu',{name:'转换选中内容'})
  const pane=frame.locator(mode==='sv'?'textarea:visible':'.vditor-'+mode+' > .vditor-reset:visible')
  await pane.waitFor()
  if(mode==='sv'){
   await pane.focus();await page.keyboard.press('Control+Home')
   for(let n=0;n<12;n++)await page.keyboard.press('ArrowDown')
   await page.keyboard.press('Home');await page.keyboard.press('Control+Shift+ArrowRight')
  }else{
   const target=pane.locator('p').nth(6)
   const {x,y}=await target.evaluate(p=>{const r=document.createRange();r.setStart(p.firstChild,0);r.setEnd(p.firstChild,4);const b=r.getBoundingClientRect();return {x:(b.left+b.right)/2,y:(b.top+b.bottom)/2}})
   await page.mouse.dblclick(x,y)
  }
  await toolbar.waitFor()
  const selected=()=>pane.evaluate(p=>p instanceof HTMLTextAreaElement?p.value.slice(p.selectionStart,p.selectionEnd):getSelection().toString())
  const text=await selected();assert.equal(text.trim(),'Note')
  const changed=()=>page.evaluate(()=>window.fixture.events.filter(x=>x==='change').length)
  const before=await changed(),button=toolbar.getByRole('button',{name:'转换块类型'})
  await button.click();await menu.waitFor()
  const old=await toolbar.boundingBox(),content=await pane.boundingBox()
  const scroller=await pane.evaluateHandle(p=>{for(let el=p;el;el=el.parentElement)if(el.scrollHeight>el.clientHeight+2&&/auto|scroll/.test(getComputedStyle(el).overflowY))return el;throw Error('missing editor scrollport')})
  const initial=await scroller.evaluate(el=>el.scrollTop)
  await page.mouse.move(content.x+8,420)
  await page.mouse.wheel(0,68)
  const inFrame=page.frames()[1]
  await inFrame.waitForFunction(y=>Math.abs(document.querySelector('.lmd-selection-toolbar').getBoundingClientRect().y-y)>50,old.y)
  const moved=await toolbar.boundingBox()
  assert.ok(Math.abs(old.y-moved.y-68)<=2,`expected the menu to follow the text by 68px; got ${old.y-moved.y}`)
  assert.ok(await menu.isVisible());assert.equal(await selected(),text)
  await page.mouse.wheel(0,625);await toolbar.waitFor({state:'hidden'});await menu.waitFor({state:'hidden'})
  assert.equal(await selected(),text)
  await page.mouse.wheel(0,-693);await toolbar.waitFor();await menu.waitFor()
  assert.equal(await selected(),text);assert.ok(Math.abs((await toolbar.boundingBox()).y-old.y)<=2);assert.equal(await changed(),before)
  await page.mouse.wheel(0,700);await toolbar.waitFor({state:'hidden'})
  await page.evaluate(()=>window.fixture.port.postMessage({type:'selectionToolbar',enabled:false}))
  await page.mouse.wheel(0,-700)
  await inFrame.waitForFunction(({scroller,initial})=>Math.abs(scroller.scrollTop-initial)<2,{scroller,initial})
  assert.equal(await toolbar.count(),0);assert.equal(await changed(),before);assert.deepEqual(errors,[])
  console.log('PASS',mode,'scroll follows 68px, open submenu follows, leaves/returns at original anchor, unchanged selection/Markdown, disabled stays closed')
  await page.close()
 }
}finally{await browser.close()}
