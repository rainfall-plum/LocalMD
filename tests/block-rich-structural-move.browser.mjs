// Local fixture host; gestures, drag, clipboard, undo and redo run through
// native Chromium and the production, opaque sandboxed editor iframe.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createRequire} from 'node:module'
const require=createRequire(process.env.LOCALMD_TEST_PACKAGE||new URL('../package.json',import.meta.url)),{chromium}=require('playwright')
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680',initial='Alpha\n\nBravo\n\nCharlie',errors=[]

const browser=await chromium.launch({...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
try{
  const page=await browser.newPage({viewport:{width:1230,height:780}});page.setDefaultTimeout(6000)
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

  const table='| A | B |\n| --- | --- |\n| X | Y |'
  const fold='- `lmd:toggle` Notes\n  - first\n  - second'
  const image='![diagram](diagram.png)',code='```js\nconsole.log(1)\n```'
  const cases=[
    ['table after moved neighbors',['Alpha','Bravo',table,'Charlie'],0],
    ['visually identical tables, unique neighbors',['Alpha','Bravo',table,'One',table.replaceAll(' |','  |'),'Two'],0],
    ['move table itself',['Alpha',table,'Bravo','Charlie'],1],
    ['fold + code + table + image',['Alpha','Bravo',fold,code,table,image,'Charlie'],0],
  ]
  for(const mode of ['wysiwyg','ir','sv'])for(const [label,blocks,i] of cases){
    const start=blocks.join('\n\n'),after=[...blocks];[after[i],after[i+1]]=[after[i+1],after[i]]
    await mount(mode,start,false);await send({type:'blockOptions',enabled:true})
    try{
      await launch.click();await rows.nth(i).click();await frame.getByRole('button',{name:'下移选中的块'}).click()
      await match(after.join('\n\n'));await page.keyboard.press('Control+z');await match(start)
      await page.keyboard.press('Control+y');await match(after.join('\n\n'))
      console.log('PASS',mode,label,'exact whole source, single undo/redo')
    }catch(e){
      console.error('FAIL',mode,label,JSON.stringify(await snapshot()),await frame.locator('#guard').innerText(),
        await frame.locator('.vditor-tip').allTextContents());throw e
    }
  }
  for(const mode of ['wysiwyg','ir']){
    const twins=table.replaceAll(' |','  |')
    const src=['Alpha','Bravo','Same',table,'Same','Same',twins,'Same'].join('\n\n')
    await mount(mode,src);await send({type:'blockOptions',enabled:true});await launch.click();await rows.first().click()
    await frame.getByRole('button',{name:'下移选中的块'}).click()
    await frame.getByText('当前视图不能无损执行此操作。请切换分屏预览后重试。').waitFor()
    assert.equal(await value(),src);assert.equal((await snapshot()).events.filter(t=>t==='change').length,0)
    console.log('PASS',mode,'ambiguous same-neighbor twin tables refused before any write')
  }
  // A rendered normalization elsewhere must not prevent a real grip drag;
  // unlike a visual match alone, both exact Markdown history endpoints are checked.
  const grip=frame.locator('.lmd-block-grip')
  for(const mode of ['wysiwyg','ir'])for(const [label,moved,extra] of [
    ['quote marker spacing','>Quoted text',[]],
    ['heading spacing with table and fold','##    Heading ####',[table,fold]],
  ]){
    const initial=[moved,'Bravo',...extra,'Tail'].join('\n\n')
    const expected=['Bravo',moved,...extra,'Tail'].join('\n\n')
    await mount(mode,initial,true);await send({type:'blockOptions',enabled:true})
    const pane=frame.locator('.vditor-'+mode+' > .vditor-reset:visible'),nodes=pane.locator(':scope > *')
    await nodes.nth(1).waitFor()
    try{
      const a=await nodes.first().boundingBox(),b=await nodes.nth(1).boundingBox();assert.ok(a&&b)
      await page.mouse.move(a.x+Math.min(35,a.width/2),a.y+Math.min(10,a.height/2))
      await grip.waitFor({state:'visible'});const g=await grip.boundingBox();assert.ok(g)
      const x=g.x+g.width/2,y=g.y+g.height/2,tx=b.x+35,ty=b.y+b.height-2
      await page.mouse.move(x,y,{steps:8});await page.mouse.down()
      await page.mouse.move(x+8,y+2,{steps:4});await page.mouse.move(tx,ty,{steps:12});await page.mouse.move(tx+1,ty);await page.mouse.up()
      await match(expected);await page.keyboard.press('Control+z');await match(initial)
      await page.keyboard.press('Control+y');await match(expected)
      console.log('PASS',mode,label,'grip move, source exact, single undo/redo')
    }catch(e){console.error('FAIL',mode,label,JSON.stringify(await snapshot()),await frame.locator('#guard').innerText(),await frame.locator('.vditor-tip').allTextContents());throw e}
  }
  assert.deepEqual(errors,[])
}finally{await browser.close()}
