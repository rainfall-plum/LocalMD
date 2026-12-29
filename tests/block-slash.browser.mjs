// Production opaque editor iframe with an isolated host fixture. All menu
// interaction is native browser keyboard/mouse; host messages are fixture
// setup, not replacements for editing. No real user's document is read.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680', initial='Alpha\n\nBravo', errors=[]
const browser=await chromium.launch({...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true})
const page=await browser.newPage({viewport:{width:1200,height:780}})
page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message))
let checks=0
try{
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(url===origin+'/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'})
    if(url===origin+'/editor.html')return route.fulfill({contentType:'text/html;charset=utf-8',body:html})
    return route.abort()
  })
  await page.goto(origin)
  const frame=page.frameLocator('iframe'),menu=frame.locator('.lmd-slash'),query=frame.getByLabel('搜索块类型'),panel=frame.getByRole('dialog',{name:'块操作'})
  const typeFilter=async text=>{
    assert.ok(await query.evaluate(el=>el===document.activeElement))
    await page.keyboard.insertText(text)
    assert.equal(await query.inputValue(),text)
  }
  const command=menu.getByRole('option',{name:'管理已有块',exact:true})
  const send=data=>page.evaluate(data=>window.fixture.port.postMessage(data),data)
  const snapshot=()=>page.evaluate(()=>({text:window.fixture.latest,changeCount:window.fixture.changes.length}))
  async function mount(mode,md=initial){
    await page.evaluate(({mode,md})=>{
      window.fixture?.port.close();document.querySelector('iframe')?.remove()
      const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts');el.style.cssText='width:98vw;height:95vh;border:none'
      const {port1,port2}=new MessageChannel(),f=window.fixture={port:port1,events:[],changes:[],latest:md}
      port1.onmessage=({data})=>{
        f.events.push(data.type)
        if(data.type==='hello'){
          port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
          port1.postMessage({type:'state',mode,readOnly:false,value:md,history:{domain:'qa-slash-'+mode,seq:1,editable:true,requestFloor:0}})
        }
        if(data.type==='change'){f.latest=data.value;f.changes.push(data.value)}
      }
      el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'slash-block'},'*',[port2]);document.body.append(el)
    },{mode,md})
    await page.waitForFunction(()=>window.fixture.events.includes('ready'))
  }
  const pane=mode=>frame.locator(mode==='ir'?'.vditor-ir > .vditor-reset[contenteditable=true]':'.vditor-wysiwyg > .vditor-reset[contenteditable=true]')
  async function atBlank(mode){
    await pane(mode).getByText('Bravo',{exact:true}).click()
    await page.keyboard.press('End');await page.keyboard.press('Enter')
    // Let the preceding genuine Enter settle before sampling the slash
    // action's source/change count.
    await page.waitForTimeout(800)
    await page.keyboard.press('/')
    await menu.waitFor({state:'visible'})
  }
  for(const mode of ['wysiwyg','ir']){
    await mount(mode);await atBlank(mode)
    assert.equal(await command.count(),0)
    await page.keyboard.press('Tab');await menu.waitFor({state:'hidden'})
    checks++
    await mount(mode);await send({type:'blockOptions',enabled:true})
    await frame.getByRole('button',{name:'块操作',exact:true}).waitFor()
    await atBlank(mode)
    await command.waitFor({state:'visible'})
    const before=await snapshot()
    if(mode==='wysiwyg')await command.click()
    else {await typeFilter('块操作');await page.keyboard.press('Enter')}
    await menu.waitFor({state:'hidden'});await panel.waitFor({state:'visible'})
    assert.equal(await panel.getByRole('listbox',{name:'文档块'}).getByRole('option').count(),2)
    await page.waitForTimeout(800)
    assert.deepEqual(await snapshot(),before,'opening the block panel writes no source and creates no host edit')
    await panel.getByRole('button',{name:'关闭块操作'}).click()
    checks++
    // Existing slash insert still uses its original owner; filter and
    // select a heading using the real keyboard.
    await atBlank(mode);await typeFilter('h2');await page.keyboard.press('Enter')
    await menu.waitFor({state:'hidden'});await pane(mode).locator('h2').waitFor()
    assert.equal(await panel.isVisible(),false)
    checks++
  }
  // Slash in a code fence and table cell remains literal input. The new
  // action isn't offered even with the block preference enabled.
  for(const [markdown,selector] of [
    ['```text\nx\n```','pre.vditor-wysiwyg__pre > code'],
    ['| A | B |\n| --- | --- |\n| x | y |','tbody td']
  ]){
    await mount('wysiwyg',markdown);await send({type:'blockOptions',enabled:true})
    await frame.getByRole('button',{name:'块操作',exact:true}).waitFor()
    const p=pane('wysiwyg'),target=p.locator(selector).first()
    if(selector.startsWith('pre')&&!await target.isVisible())await p.locator('pre.vditor-wysiwyg__preview').first().click()
    await target.click();await page.keyboard.press('End');await page.keyboard.press('/')
    assert.equal(await panel.isVisible(),false)
    assert.equal(await menu.isVisible(),false)
    assert.ok((await target.textContent()).includes('/'),'slash remains literal in its existing editing owner')
    checks++
  }
  // Read-only cannot activate a management command: permission update while
  // slash is open must not allow a stale option to open the block panel.
  await mount('wysiwyg');await send({type:'blockOptions',enabled:true});await frame.getByRole('button',{name:'块操作',exact:true}).waitFor()
  await atBlank('wysiwyg');await typeFilter('块操作')
  await send({type:'state',mode:'wysiwyg',readOnly:true,history:{domain:'qa-slash-wysiwyg',seq:2,editable:false,requestFloor:0}})
  await frame.getByRole('button',{name:'块操作',exact:true}).waitFor({state:'hidden'})
  await page.keyboard.press('Enter');assert.equal(await panel.isVisible(),false)
  checks++
  assert.deepEqual(errors,[])
  console.log('PASS production editor iframe slash/block interop, '+checks+' scenario groups; '+browser.version())
}finally{await browser.close()}
