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
    if(url===origin+'/')return route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><title>Selection conversion QA</title>'})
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
 const menu=frame.getByRole('menu',{name:'转换选中内容'})
 const getPane=mode=>frame.locator(mode==='sv'?'.vditor-sv textarea:visible,textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
 async function textPoint(loc,end,offset){
  const r=await loc.evaluate((e,{end,offset})=>{
   const iter=document.createTreeWalker(e,NodeFilter.SHOW_TEXT),leaves=[]
   let node;while(node=iter.nextNode()){
    if(!node.data.replace(/[\u200b\s]/g,'')||node.parentElement?.closest('.vditor-ir__marker,[data-type="html-inline"]'))continue
    if(e.matches('li')&&node.parentElement?.closest('li')!==e)continue
    const range=document.createRange();range.selectNodeContents(node)
    if(range.getBoundingClientRect().width>0)leaves.push(node)
   }
   const text=offset===undefined&&end?leaves.at(-1):leaves[0]
   if(!text)throw Error('No text')
   const range=document.createRange();range.selectNodeContents(text)
   if(offset!==undefined){range.setStart(text,offset);range.collapse(true)}
   const a=range.getBoundingClientRect();return {x:offset!==undefined?a.left:end?a.right-0.1:a.left+0.1,y:a.y+a.height/2}
  },{end,offset})
  const iframe=await page.locator('iframe').boundingBox()
  return {x:iframe.x+r.x,y:iframe.y+r.y}
 }
 async function openSelection(first,last,start,end,where='glyph',backward=false,requireSelection=true){
  const a=await textPoint(first,false,start),b=await textPoint(last,true,end)
  const p=backward?b:a,q=backward?a:b
  await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(q.x,q.y,{steps:12});await page.mouse.up()
  const f=page.frames()[1]
  if(requireSelection)assert.ok((await f.evaluate(()=>getSelection().toString())).trim(),'fixture must have a real selected range before right click')
  const box=await first.boundingBox()
  const x=where==='marker'?a.x-12:where==='blank'?box.x+box.width-8:where==='middle'?box.x+30:a.x+2
  await page.mouse.click(x,where==='middle'?(a.y+b.y)/2:a.y,{button:'right'})
 }
 async function choose(first,last,cmd,start,end,where='glyph',backward=false){
  await openSelection(first,last,start,end,where,backward)
  await menu.waitFor({state:'visible'})
  await menu.locator('[data-convert="'+cmd+'"]').click()
 }
 async function checkUndo(before,after){
  await match(after);await page.keyboard.press('Control+z');await match(before);await page.keyboard.press('Control+y');await match(after)
 }
 let count=0
 for(const mode of ['wysiwyg','ir']){
  const pane=getPane(mode)
  const cases=[
   ['root','Prefix\n\n- Alpha\n- Beta\n  - Child\n- Gamma\n- Delta\n\nTail','Prefix\n\n- `lmd:toggle` 折叠标题\n  - Alpha\n  - Beta\n    - Child\n  - Gamma\n  - Delta\n\nTail',0,4],
   ['four independent list roots','- Alpha\n\n* Beta\n\n+ Gamma\n\n- Delta','- `lmd:toggle` 折叠标题\n\n  - Alpha\n\n  * Beta\n\n  + Gamma\n\n  - Delta',0,3],
   ['nested middle siblings','- Parent\n  - Preserve\n  - Alpha\n  - Beta\n    - Grandchild\n  - Gamma\n  - Delta\n  - Keep\n- Tail','- Parent\n  - Preserve\n  - `lmd:toggle` 折叠标题\n    - Alpha\n    - Beta\n      - Grandchild\n    - Gamma\n    - Delta\n  - Keep\n- Tail',2,6],
   ['repeated labels','- A\n- A\n- A\n- A','- A\n- `lmd:toggle` 折叠标题\n  - A\n  - A\n- A',1,2]
  ]
  for(const [name,md,after,i,j] of cases){
   await mount(mode,md);const list=pane.locator('li');await list.first().waitFor()
   await choose(list.nth(i),list.nth(j),'fold')
   await checkUndo(md,after)
   await frame.getByRole('button',{name:'折叠：折叠标题'}).click()
   await frame.getByRole('button',{name:'展开：折叠标题'}).click()
   console.log('PASS',++count,mode,name,'fold, undo redo, collapse/expand')
  }
  for(const [cmd,after] of [['heading','### Hello'],['inline','`Hello`'],['fence','```txt\nHello\n```']]){
   await mount(mode,'Top\n\nHello\n\nTail');const p=pane.locator('p').nth(1);await choose(p,p,cmd)
   await checkUndo('Top\n\nHello\n\nTail','Top\n\n'+after+'\n\nTail')
   console.log('PASS',++count,mode,cmd,'exact edit and single undo/redo')
  }
  await mount(mode,'First\n\nSecond\n\nThird');await choose(pane.locator('p').first(),pane.locator('p').nth(1),'fence')
  await checkUndo('First\n\nSecond\n\nThird','```txt\nFirst\n\nSecond\n```\n\nThird')
  console.log('PASS',++count,mode,'multi-paragraph txt fence')
 }
 for(const mode of ['wysiwyg','ir']){
  const pane=getPane(mode)
  let md='Top\n\nAlpha Beta Gamma\n\nTail'
  await mount(mode,md);let row=pane.locator('p').nth(1)
  await choose(row,row,'heading',6,10)
  await checkUndo(md,md.replace('Alpha Beta','### Alpha Beta'))
  console.log('PASS',++count,mode,'partial label → explicitly named whole paragraph H3, rest kept')
  md='- Parent\n  - Alpha Beta Gamma\n    - Child\n  - Keep'
  await mount(mode,md);row=pane.locator('li').nth(1)
  await choose(row,row,'inline',6,10)
  await checkUndo(md,md.replace('Beta','`Beta`'))
  console.log('PASS',++count,mode,'partial nested list inline code, descendants kept')
  md='| A |  B |\n| --- | --- |\n| X | Y |\n\n- First\n- Second'
  await mount(mode,md);await choose(pane.locator('li').first(),pane.locator('li').last(),'fold')
  await checkUndo(md,md.replace('- First\n- Second','- `lmd:toggle` 折叠标题\n  - First\n  - Second'))
  console.log('PASS',++count,mode,'wrap list with unrelated noncanonical GFM table, byte-exact undo/redo')
  md='- Parent\n  - Child\n- Outside'
  await mount(mode,md);await openSelection(pane.locator('li').nth(1),pane.locator('li').last())
  await menu.waitFor({state:'visible'});assert.equal(await menu.locator('[data-convert="fold"]').count(),0);assert.equal(await value(),md)
  await page.keyboard.press('Escape')
  console.log('PASS',++count,mode,'unselected parent not absorbed in cross-branch fold')
  md='Alpha Beta'
  await mount(mode,md);row=pane.locator('p').first()
  await openSelection(row,row);await menu.waitFor({state:'visible'})
  await send({type:'state',mode,readOnly:true,history:{domain:'qa-block-'+mode,seq:2,editable:false,requestFloor:0}})
  await menu.waitFor({state:'hidden'});await openSelection(row,row,undefined,undefined,'glyph',false,false);assert.equal(await menu.isVisible(),false);assert.equal(await value(),md)
  console.log('PASS',++count,mode,'lost authority closes open menu; read-only text cannot be transformed')
 }
 for(const mode of ['wysiwyg','ir']){
  const pane=getPane(mode)
  const cases=[
   ['partial OL backward and marker','1. Keep\n2. Alpha\n3. Beta\n4. Tail','1. Keep\n\n- `lmd:toggle` 折叠标题\n\n  2. Alpha\n  3. Beta\n\n4. Tail',1,2,1,3,'marker',true],
   ['nested formatted Chinese UL, blank row right click','- 核心\n  - `变量` 定义\n  - **表达式** 解释\n  - `函数` 调用\n- 未选','- 核心\n  - `lmd:toggle` 折叠标题\n    - `变量` 定义\n    - **表达式** 解释\n    - `函数` 调用\n- 未选',1,3,undefined,undefined,'blank',true],
   ['nested styled OL, backward marker','- 核心\n  1. `变量` 定义 <!-- localmd:ol:a -->\n  2. **表达式** 解释\n  3. `函数` 调用\n- 未选','- 核心\n  - `lmd:toggle` 折叠标题\n    1. `变量` 定义 <!-- localmd:ol:a -->\n    2. **表达式** 解释\n    3. `函数` 调用\n- 未选',1,3,undefined,undefined,'marker',true],
   ['forward selection across formatted list labels','- Parent\n  - Alpha `code`\n  - **Beta** note\n  - Gamma **tail**\n- Outside','- Parent\n  - `lmd:toggle` 折叠标题\n    - Alpha `code`\n    - **Beta** note\n    - Gamma **tail**\n- Outside',1,3,1,undefined,'glyph',false],
   ['nested partial OL, preserve style and loose parent','Top\n\n- Parent\n  1. Keep <!-- localmd:ol:a -->\n  2. Alpha\n  3. Beta\n  4. Tail\n- Outside\n\nBottom','Top\n\n- Parent\n\n  1. Keep <!-- localmd:ol:a -->\n\n  - `lmd:toggle` 折叠标题\n\n    2. Alpha <!-- localmd:ol:a -->\n    3. Beta\n\n  4. Tail <!-- localmd:ol:a -->\n- Outside\n\nBottom',2,3,undefined,undefined,'marker',false],
   ['mixed partial top lists, blank row right click','- Before\n- Alpha\n- Beta\n\n1. Gamma\n2. Delta\n3. Tail','- Before\n\n+ `lmd:toggle` 折叠标题\n\n  - Alpha\n  - Beta\n\n  1. Gamma\n  2. Delta\n\n3. Tail',1,4,2,2,'blank',false],
   ['mixed adjacent nested groups','- Parent\n\n  - Keep\n  - Alpha\n\n  1. Beta\n  2. Gamma\n  3. Tail','- Parent\n\n  - Keep\n\n  + `lmd:toggle` 折叠标题\n\n    - Alpha\n\n    1. Beta\n    2. Gamma\n\n  3. Tail',2,4,undefined,undefined,'glyph',false]
  ]
  for(const [name,md,after,i,j,a,b,where,backward] of cases){
   await mount(mode,md);await choose(pane.locator('li').nth(i),pane.locator('li').nth(j),'fold',a,b,where,backward)
   await checkUndo(md,after)
   await mount(mode,after)
   assert.equal(await pane.getAttribute('contenteditable'),'true','reopened source must still be editable')
   assert.equal(await value(),after)
   console.log('PASS',++count,mode,name,'real range, exact undo/redo, reopened saved Markdown')
  }
  const md='- Keep\n- Alpha\n- Beta\n- Tail'
  await mount(mode,md)
  // Drag from the END of an unselected row to the START of another
  // unselected row. Only the two interior list rows should be wrapped.
  await openSelection(pane.locator('li').nth(0),pane.locator('li').nth(3),4,0,'middle')
  await menu.waitFor({state:'visible'});await menu.locator('[data-convert="fold"]').click()
  await checkUndo(md,'- Keep\n- `lmd:toggle` 折叠标题\n  - Alpha\n  - Beta\n- Tail')
  console.log('PASS',++count,mode,'selection touching boundary rows does not consume their labels')
 }
 for(const mode of ['wysiwyg','ir']){
  const pane=getPane(mode),md='| A | B |\n| --- | --- |\n| Alpha | Beta |'
  await mount(mode,md);const cell=pane.locator('td').first()
  await openSelection(cell,cell)
  await menu.waitFor({state:'visible'});assert.equal(await menu.locator('[data-convert]').count(),0)
  await menu.locator('[data-clipboard="copy"]').click()
  await page.evaluate(()=>{let el=document.querySelector('textarea#qa-clipboard');if(!el){el=document.createElement('textarea');el.id='qa-clipboard';document.body.append(el)}el.value='';el.focus()})
  await page.keyboard.press('Control+v')
  assert.match(await page.locator('#qa-clipboard').inputValue(),/Alpha/)
  await page.locator('#qa-clipboard').evaluate(el=>el.remove())
  console.log('PASS',++count,mode,'unsupported structural selection still offers real clipboard copy')
  await mount(mode,'Alpha Beta Gamma')
  const p=pane.locator('p').first()
  await openSelection(p,p,6,10);await menu.locator('[data-clipboard="cut"]').click()
  assert.equal(await value(),'Alpha Beta Gamma') // the helper must not delete before native cut
  await page.keyboard.press('Control+x');await match('Alpha  Gamma')
  await page.keyboard.press('Control+z');await match('Alpha Beta Gamma')
  // Paste continues via the browser/native editor, not a fabricated event.
  await openSelection(p,p,0,5);await menu.locator('[data-clipboard="paste"]').click()
  await page.keyboard.press('Control+v');await match('Beta Beta Gamma')
  console.log('PASS',++count,mode,'real native cut/undo and paste shortcuts from retained range')
 }
 for(const mode of ['wysiwyg','ir']){
  const pane=getPane(mode),md='Alpha Beta\n\nOther row'
  await mount(mode,md)
  const a=await textPoint(pane.locator('p').first(),false,0),b=await textPoint(pane.locator('p').first(),true,5)
  await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:10});await page.mouse.up()
  await page.keyboard.down('Shift');await page.mouse.click(a.x+2,a.y,{button:'right'});await page.keyboard.up('Shift')
  assert.equal(await menu.isVisible(),false);await page.keyboard.press('Escape')
  await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:10});await page.mouse.up()
  const other=await textPoint(pane.locator('p').last(),false)
  await page.mouse.click(other.x+5,other.y,{button:'right'})
  assert.equal(await menu.isVisible(),false);assert.equal(await value(),md)
  console.log('PASS',++count,mode,'Shift-right native override and unrelated row stay native')
 }
 for(const mode of ['wysiwyg','ir']){
  // Explicitly authorized rich normalization displayed successive numbers,
  // but the authored repeated 1. markers must survive in the source and
  // native undo / redo. No display-only marker text is used as authority.
  const pane=getPane(mode),md='1. Before\n1. Alpha\n1. Beta\n1. Tail'
  const after='1. Before\n\n- `lmd:toggle` 折叠标题\n\n  1. Alpha\n  1. Beta\n\n1. Tail'
  await mount(mode,md,true)
  await choose(pane.locator('li').nth(1),pane.locator('li').nth(2),'fold')
  await checkUndo(md,after)
  await mount(mode,after,true);assert.equal(await pane.getAttribute('contenteditable'),'true');assert.equal(await value(),after)
  console.log('PASS',++count,mode,'opted-in repeated authored ordinal projection with exact source history')
 }
 for(const [md,after,cmd] of [['Hello','### Hello','heading'],['Hello','`Hello`','inline'],['A\n\nB','```txt\nA\n\nB\n```','fence'],['- A\n- B\n  - Child\n- C\n- D','- `lmd:toggle` 折叠标题\n  - A\n  - B\n    - Child\n  - C\n  - D','fold']]){
  await mount('sv',md);const area=getPane('sv');await area.focus();await page.keyboard.press('Control+a');await page.keyboard.press('Shift+F10');await menu.waitFor({state:'visible'});await menu.locator('[data-convert="'+cmd+'"]').click()
  await checkUndo(md,after);console.log('PASS',++count,'SV',cmd,'keyboard context menu and undo/redo')
 }
 assert.deepEqual(errors,[])
}finally{await browser.close()}
