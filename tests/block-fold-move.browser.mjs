// Native Chromium actions on the production opaque editor in an isolated
// fixture. No modification to user files or live LocalMD.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680',errors=[]
const browser=await chromium.launch({...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
try{
  const page=await browser.newPage({viewport:{width:1230,height:780}});page.setDefaultTimeout(6000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(url===origin+'/')return route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><title>Fold movement QA</title>'})
    if(url===origin+'/editor.html')return route.fulfill({contentType:'text/html;charset=utf-8',body:html})
    return route.abort()
  })
  await page.goto(origin)
  const frame=page.frameLocator('iframe'),send=data=>page.evaluate(x=>window.fixture.port.postMessage(x),data)
  const value=()=>page.evaluate(()=>window.fixture.latest)
  const snapshot=()=>page.evaluate(()=>({...window.fixture,port:undefined}))
  async function match(wanted){await page.waitForFunction(str=>window.fixture.latest===str,wanted,{timeout:4500})}
  async function mount(mode,md,allow=false){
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
  const fold='- `lmd:toggle` Notes\n  - first\n    - `lmd:toggle` Nested\n      - second'
  const table='| A |  B |\n| --- | --- |\n| X | Y |'
  const initialBlocks=['Alpha',table,'Bravo',fold,'Tail']
  const initial=initialBlocks.join('\n\n'),after=[table,'Bravo',fold,'Alpha','Tail'].join('\n\n')
  const grip=frame.getByRole('button',{name:'选择或拖动此块'}),close=frame.getByRole('button',{name:'折叠：Notes',exact:true})
  for(const mode of ['wysiwyg','ir'])for(const collapsed of [false,true]){
    await mount(mode,initial);await send({type:'blockOptions',enabled:true})
    await launch.waitFor({state:'visible'});if(collapsed)await close.click()
    const pane=frame.locator('.vditor-'+mode+' > .vditor-reset:visible'),nodes=pane.locator(':scope > *')
    async function drag(from,to,up=false){
      const r=await nodes.nth(from).boundingBox();assert.ok(r)
      await page.mouse.move(r.x+30,r.y+12);await grip.waitFor({state:'visible'})
      const g=await grip.boundingBox(),t=await nodes.nth(to).boundingBox();assert.ok(g&&t)
      const x=g.x+g.width/2,y=g.y+g.height/2,tx=t.x+35,ty=t.y+(up?2:t.height-2)
      await page.mouse.move(x,y,{steps:18});await page.mouse.down()
      await page.mouse.move(x+8,y+2,{steps:5});await page.mouse.move(tx,ty,{steps:14});await page.mouse.move(tx+1,ty);await page.mouse.up()
    }
    try {
      await drag(0,3);await match(after)
      await page.keyboard.press('Control+z');await match(initial)
      await page.keyboard.press('Control+y');await match(after)
      console.log('PASS',mode,collapsed?'closed':'open','drag paragraph across full fold and table; exact undo/redo')
      // Title and all child blocks move together.
      // After undo/redo the target table has been recreated. This also
      // checks its noncanonical original spelling can still identify it.
      await drag(2,0,true);const foldedFirst=[fold,table,'Bravo','Alpha','Tail'].join('\n\n')
      await match(foldedFirst);await page.keyboard.press('Control+z');await match(after)
      await page.keyboard.press('Control+y');await match(foldedFirst)
      console.log('PASS',mode,collapsed?'closed':'open','drag complete fold across table and paragraphs; nested fold intact')
      await launch.click();await rows.first().click()
      assert.equal(await frame.getByRole('button',{name:'删除选中的块'}).isDisabled(),true)
      assert.equal(await frame.getByRole('button',{name:'创建副本'}).isDisabled(),true)
      assert.equal(await frame.getByLabel('转换块类型').isDisabled(),true)
      assert.equal(await frame.getByRole('button',{name:'下移选中的块'}).isDisabled(),false)
    }catch(e){console.error('FAIL',mode,collapsed,JSON.stringify(await snapshot()),await frame.locator('#guard').innerText(),await frame.locator('.vditor-tip').allTextContents());throw e}
  }
  await mount('sv',initial);await send({type:'blockOptions',enabled:true})
  await launch.click();await rows.nth(3).click();await frame.getByRole('button',{name:'上移选中的块'}).click()
  await match(['Alpha',table,fold,'Bravo','Tail'].join('\n\n'));await page.keyboard.press('Control+z');await match(initial)
  console.log('PASS SV whole fold move, exact native undo')
  for(const mode of ['wysiwyg','ir','sv']){
    const unsafe='# A\n\n- # `lmd:toggle` A\n  - child\n\n[Go](#a-1)'
    await mount(mode,unsafe,true);await send({type:'blockOptions',enabled:true});await launch.click();await rows.nth(1).click()
    await frame.getByRole('button',{name:'上移选中的块'}).click()
    await frame.getByText('此操作会改变现有标题链接的目标，原文未修改。').waitFor()
    assert.equal(await value(),unsafe);assert.equal((await snapshot()).events.filter(t=>t==='change').length,0)
    console.log('PASS',mode,'unproved folded heading alias retarget denied')
  }
  assert.deepEqual(errors,[])
}finally{await browser.close()}
