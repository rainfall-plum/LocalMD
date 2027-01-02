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
 const settled=()=>frame.locator('.lmd-selection-toolbar:visible:not([aria-busy=true])').waitFor({state:'visible'})
 const toolbar=frame.getByRole('toolbar',{name:'选区编辑工具栏'}),menu=frame.getByRole('menu',{name:'转换选中内容'})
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
  if(requireSelection)assert.ok((await f.evaluate(()=>getSelection().toString())).trim(),'fixture must have a real selected range before the toolbar opens')

 }
 async function choose(first,last,cmd,start,end,where='glyph',backward=false){
  await openSelection(first,last,start,end,where,backward)
  await execute(cmd)
 }
 async function execute(cmd){
  await toolbar.waitFor({state:'visible'});await settled()
  if(cmd==='inline')await toolbar.locator('[data-convert="inline"]').click()
  else{
   await toolbar.getByRole('button',{name:'转换块类型'}).click()
   await menu.waitFor({state:'visible'});await menu.locator('[data-convert="'+cmd+'"]').click()
  }
 }
 async function checkUndo(before,after){
  await match(after);await page.keyboard.press('Control+z');await match(before);await page.keyboard.press('Control+y');await match(after)
 }
 let count=0
 const rowsOnly=process.argv.includes('--rows-only'),geometryOnly=process.argv.includes('--geometry-only')
 const nestedStyledCase=['nested styled OL, backward','- 核心\n  1. `变量` 定义 <!-- localmd:ol:a -->\n  2. **表达式** 解释\n  3. `函数` 调用\n- 未选','- 核心\n  - `lmd:toggle` 折叠标题\n    1. `变量` 定义 <!-- localmd:ol:a -->\n    2. **表达式** 解释\n    3. `函数` 调用\n- 未选',1,3,undefined,undefined,'marker',true]
 if(process.argv.includes('--nested-styled-only')){
  const [name,md,after,i,j,a,b,where,backward]=nestedStyledCase,failures=[]
  for(const mode of ['wysiwyg','ir'])try{
   const pane=getPane(mode)
   await mount(mode,md);await openSelection(pane.locator('li').nth(i),pane.locator('li').nth(j),a,b,where,backward)
   await toolbar.waitFor({state:'visible'});await settled()
   const observation=await page.frames()[1].evaluate(()=>{
    const sel=getSelection(),r=sel?.getRangeAt(0)
    return {text:sel?.toString(),backward:!!r&&sel.anchorNode===r.endContainer&&sel.anchorOffset===r.endOffset,
     start:r?.startOffset,end:r?.endOffset}
   })
   assert.ok(observation.backward&&observation.text?.trim(),'expected a real backward styled-list selection')
   await toolbar.getByRole('button',{name:'转换块类型'}).click();await menu.waitFor({state:'visible'})
   const fold=menu.locator('[data-convert="fold"]'),disabled=await fold.isDisabled()
   if(disabled){
    // A denied legacy scenario must preserve source, including its style
    // marker. A physical attempt does not count as a successful conversion.
    await fold.scrollIntoViewIfNeeded();const box=await fold.boundingBox();assert.ok(box)
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);await page.waitForTimeout(200)
    const actual=await snapshot();assert.equal(actual.latest,md);assert.equal(actual.events.filter(v=>v==='change').length,0)
    throw Error('styled fold unavailable; unchanged exact source: '+JSON.stringify({mode,observation,disabled,changes:0}))
   }
   await fold.click();await checkUndo(md,after);await mount(mode,after)
   assert.equal(await pane.getAttribute('contenteditable'),'true');assert.equal(await value(),after)
   console.log('PASS',++count,mode,name,'real range, exact undo/redo, reopened saved Markdown')
  }catch(e){const result={mode,reason:e.message};failures.push(result);console.log('FAIL',JSON.stringify(result))}
  assert.deepEqual(failures,[],'isolated nested styled OL conversion expectation')
 }else{
 if(!rowsOnly&&!geometryOnly){
 // All ten actions fit exactly two rows; the four direct conversion shortcuts
 // use the same revision-checked editing transaction (and one undo step).
 for(const mode of ['wysiwyg','ir','sv']){
  const pane=getPane(mode)
  for(const [id,md,expected] of [['clear','**Hello**','Hello'],['fold','Hello','- `lmd:toggle` 折叠标题\n\n  Hello'],['ordered','Hello','1. Hello'],['bullet','Hello','- Hello']]){
   await mount(mode,md);await pane.waitFor()
   if(mode==='sv'){await pane.focus();await page.keyboard.press('Control+a')}
   else if(id==='clear'&&mode==='ir'){await pane.locator('p').first().click();await page.keyboard.press('Home');await page.keyboard.press('Shift+End')}
   else await openSelection(pane.locator('p').first(),pane.locator('p').first())
   await toolbar.waitFor({state:'visible'});await settled()
   const layout=await toolbar.locator('.lmd-selection-actions button').evaluateAll(bs=>bs.map(b=>{const r=b.getBoundingClientRect();return [r.x,r.y,r.width,r.height]}))
   assert.equal(layout.length,10)
   assert.ok(layout.slice(0,5).every(x=>x[1]===layout[0][1])&&layout.slice(5).every(x=>x[1]===layout[5][1])&&layout[5][1]>layout[0][1])
   assert.equal(new Set(layout.slice(0,5).map(x=>x[0])).size,5)
   await toolbar.locator('[data-quick-convert="'+id+'"]').click()
   await checkUndo(md,expected)
   console.log('PASS',++count,mode,'direct shortcut',id,'2x5, exact edit and undo/redo')
  }
 }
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
  await toolbar.waitFor({state:'visible'});await settled();await toolbar.getByRole('button',{name:'转换块类型'}).click();await menu.waitFor({state:'visible'});assert.ok(await menu.locator('[data-convert="fold"]').isDisabled());assert.equal(await value(),md)
  await page.keyboard.press('Escape')
  console.log('PASS',++count,mode,'unselected parent not absorbed in cross-branch fold')
  md='Alpha Beta'
  await mount(mode,md);row=pane.locator('p').first()
  await openSelection(row,row);await toolbar.waitFor({state:'visible'});await settled()
  await send({type:'state',mode,readOnly:true,history:{domain:'qa-block-'+mode,seq:2,editable:false,requestFloor:0}})
  await toolbar.waitFor({state:'hidden'});await openSelection(row,row,undefined,undefined,'glyph',false,false);await page.waitForTimeout(180);assert.equal(await toolbar.isVisible(),false);assert.equal(await value(),md)
  console.log('PASS',++count,mode,'lost authority closes open menu; read-only text cannot be transformed')
 }
 for(const mode of ['wysiwyg','ir']){
  const pane=getPane(mode)
  const cases=[
   ['partial OL backward','1. Keep\n2. Alpha\n3. Beta\n4. Tail','1. Keep\n\n- `lmd:toggle` 折叠标题\n\n  2. Alpha\n  3. Beta\n\n4. Tail',1,2,1,3,'marker',true],
   ['nested formatted Chinese UL','- 核心\n  - `变量` 定义\n  - **表达式** 解释\n  - `函数` 调用\n- 未选','- 核心\n  - `lmd:toggle` 折叠标题\n    - `变量` 定义\n    - **表达式** 解释\n    - `函数` 调用\n- 未选',1,3,undefined,undefined,'blank',true],
   nestedStyledCase,
   ['forward selection across formatted list labels','- Parent\n  - Alpha `code`\n  - **Beta** note\n  - Gamma **tail**\n- Outside','- Parent\n  - `lmd:toggle` 折叠标题\n    - Alpha `code`\n    - **Beta** note\n    - Gamma **tail**\n- Outside',1,3,1,undefined,'glyph',false],
   ['nested partial OL, preserve style and loose parent','Top\n\n- Parent\n  1. Keep <!-- localmd:ol:a -->\n  2. Alpha\n  3. Beta\n  4. Tail\n- Outside\n\nBottom','Top\n\n- Parent\n\n  1. Keep <!-- localmd:ol:a -->\n\n  - `lmd:toggle` 折叠标题\n\n    2. Alpha <!-- localmd:ol:a -->\n    3. Beta\n\n  4. Tail <!-- localmd:ol:a -->\n- Outside\n\nBottom',2,3,undefined,undefined,'marker',false],
   ['mixed partial top lists','- Before\n- Alpha\n- Beta\n\n1. Gamma\n2. Delta\n3. Tail','- Before\n\n+ `lmd:toggle` 折叠标题\n\n  - Alpha\n  - Beta\n\n  1. Gamma\n  2. Delta\n\n3. Tail',1,4,2,2,'blank',false],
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
  await execute('fold')
  await checkUndo(md,'- Keep\n- `lmd:toggle` 折叠标题\n  - Alpha\n  - Beta\n- Tail')
  console.log('PASS',++count,mode,'selection touching boundary rows does not consume their labels')
 }
 for(const mode of ['wysiwyg','ir']){
  const pane=getPane(mode),md='| A | B |\n| --- | --- |\n| Alpha | Beta |'
  await mount(mode,md);const cell=pane.locator('td').first()
  await openSelection(cell,cell)
  await toolbar.waitFor({state:'visible'});await settled();await toolbar.getByRole('button',{name:'转换块类型'}).click();await menu.waitFor({state:'visible'});assert.equal(await menu.locator('button:not(:disabled)').count(),0)
  await toolbar.getByRole('button',{name:'转换块类型'}).click()
  await toolbar.locator('[data-clipboard="copy"]').click()
  await page.evaluate(()=>{let el=document.querySelector('textarea#qa-clipboard');if(!el){el=document.createElement('textarea');el.id='qa-clipboard';document.body.append(el)}el.value='';el.focus()})
  await page.keyboard.press('Control+v')
  assert.match(await page.locator('#qa-clipboard').inputValue(),/Alpha/)
  await page.locator('#qa-clipboard').evaluate(el=>el.remove())
  console.log('PASS',++count,mode,'single table-cell text offers native formatting/copy but no unsafe block transformation')
  await mount(mode,'Alpha Beta Gamma')
  const p=pane.locator('p').first()
  await openSelection(p,p,6,10);await toolbar.waitFor({state:'visible'});await settled()
  assert.equal(await value(),'Alpha Beta Gamma')
  await page.keyboard.press('Control+x');await match('Alpha  Gamma')
  await page.keyboard.press('Control+z');await match('Alpha Beta Gamma')
  // Paste continues via the browser/native editor, not a fabricated event.
  await openSelection(p,p,0,5);await toolbar.waitFor({state:'visible'});await settled()
  await page.keyboard.press('Control+v');await match('Beta Beta Gamma')
  console.log('PASS',++count,mode,'native cut/undo and paste shortcuts while selection toolbar is open')
 }
 for(const mode of ['wysiwyg','ir']){
  const pane=getPane(mode),md='Alpha Beta\n\nOther row'
  await mount(mode,md)
  const a=await textPoint(pane.locator('p').first(),false,0),b=await textPoint(pane.locator('p').first(),true,5)
  await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:10});await page.mouse.up()
  await toolbar.waitFor({state:'visible'});await settled()
  const inner=page.frames()[1]
  await inner.evaluate(()=>{window.qaContextPrevented=[];document.addEventListener('contextmenu',e=>window.qaContextPrevented.push(e.defaultPrevented))})
  await page.mouse.click(a.x+2,a.y,{button:'right'})
  await toolbar.waitFor({state:'hidden'});assert.deepEqual(await inner.evaluate(()=>window.qaContextPrevented),[false]);await page.keyboard.press('Escape')
  await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:10});await page.mouse.up()
  const other=await textPoint(pane.locator('p').last(),false)
  await page.mouse.click(other.x+5,other.y,{button:'right'})
  assert.equal(await toolbar.isVisible(),false);assert.equal(await value(),md)
  console.log('PASS',++count,mode,'ordinary right-click and unrelated row both stay native')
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
  await mount('sv',md);const area=getPane('sv');await area.focus();await page.keyboard.press('Control+a');await execute(cmd)
  await checkUndo(md,after);console.log('PASS',++count,'SV',cmd,'keyboard selection toolbar and undo/redo')
 }
 // Actual basic formatting is available independently of type conversion.
 for(const mode of ['wysiwyg','ir','sv']){
  const pane=getPane(mode)
  const select=async(md,start,end)=>{
   await mount(mode,md)
   if(mode==='sv'){
    await pane.focus();await page.keyboard.press('Control+Home')
    for(let i=0;i<start;i++)await page.keyboard.press('ArrowRight')
    await page.keyboard.down('Shift');for(let i=start;i<end;i++)await page.keyboard.press('ArrowRight');await page.keyboard.up('Shift')
   }else await openSelection(pane.locator('p').first(),pane.locator('p').first(),start,end)
   await toolbar.waitFor({state:'visible'});await settled()
   assert.equal(await pane.evaluate(el=>document.activeElement===el),true,'automatic toolbar must not steal focus')
  }
  for(const [cmd,marker] of [['bold','**'],['italic','*'],['strike','~~']]){
   await select('Alpha Beta Gamma',6,10)
   await toolbar.locator('[data-format="'+cmd+'"]').click()
   await checkUndo('Alpha Beta Gamma','Alpha '+marker+'Beta'+marker+' Gamma')
   console.log('PASS',++count,mode,'native',cmd,'within a selected word')
  }
  const mixed='Alpha **strong** Beta'
  await mount(mode,mixed)
  if(mode==='sv'){
   await pane.focus();await page.keyboard.press('Control+End');await page.keyboard.press('Shift+Home')
   // Select only the trailing ordinary word, using the real caret.
   await page.keyboard.press('Control+End');await page.keyboard.down('Shift');for(let i=0;i<4;i++)await page.keyboard.press('ArrowLeft');await page.keyboard.up('Shift')
  }else{
   // Existing formatted inline siblings make the strict whole-root inline
   // plan inapplicable. Use the existing native code command for plain Beta.
   const loc=pane.locator('p').first()
   const point=await loc.evaluate(el=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode()){if(n.data.endsWith('Beta')){const r=document.createRange();r.setStart(n,n.length-4);r.setEnd(n,n.length);const b=r.getBoundingClientRect();return {x:b.left+.2,y:b.top+b.height/2,right:b.right-.2}}}throw Error('No Beta leaf')})
   const ib=await page.locator('iframe').boundingBox()
   await page.mouse.move(ib.x+point.x,ib.y+point.y);await page.mouse.down();await page.mouse.move(ib.x+point.right,ib.y+point.y,{steps:8});await page.mouse.up()
  }
  await toolbar.waitFor({state:'visible'});await settled();await toolbar.locator('[data-convert="inline"]').click()
  await checkUndo(mixed,'Alpha **strong** '+String.fromCharCode(96)+'Beta'+String.fromCharCode(96))
  console.log('PASS',++count,mode,'native inline code preserves adjacent bold text')
  const md='Alpha Beta\n\nGamma Delta'
  for(const [cmd,marker] of [['bold','**'],['italic','*']]){
   if(mode==='sv'){
    await mount(mode,md);await pane.focus();await page.keyboard.press('Control+Home')
    for(let i=0;i<6;i++)await page.keyboard.press('ArrowRight')
    await page.keyboard.down('Shift');for(let i=0;i<11;i++)await page.keyboard.press('ArrowRight');await page.keyboard.up('Shift')
   }else{await mount(mode,md);await openSelection(pane.locator('p').first(),pane.locator('p').last(),6,5)}
   await toolbar.waitFor({state:'visible'});await settled();await toolbar.locator('[data-format="'+cmd+'"]').click()
   await checkUndo(md,'Alpha '+marker+'Beta'+marker+'\n\n'+marker+'Gamma'+marker+' Delta')
   console.log('PASS',++count,mode,'native',cmd,'partial cross-paragraph selection')
  }
  await select('Alpha Beta Gamma',6,10)
  await toolbar.getByRole('button',{name:'转换块类型'}).click();await menu.waitFor({state:'visible'})
  for(const id of ['h1','h2','heading','h4','h5','h6'])assert.ok(await menu.locator('[data-convert="'+id+'"]').isEnabled())
  assert.ok(await menu.locator('[data-convert="paragraph"]').isDisabled());assert.equal(await menu.locator('[data-convert="paragraph"]').getAttribute('aria-current'),'true')
  const current=await menu.locator('[data-convert="paragraph"]').boundingBox()
  await page.mouse.click(current.x+current.width/2,current.y+current.height/2)
  assert.equal(await value(),'Alpha Beta Gamma');assert.equal(await menu.isVisible(),true)
  await menu.locator('[data-convert="h2"]').click();await checkUndo('Alpha Beta Gamma','## Alpha Beta Gamma')
  console.log('PASS',++count,mode,'all six proven headings and actual H2 conversion')
  // Native link tool uses the same existing source/IR editor and WYS field.
  await select('Alpha Beta Gamma',6,10);await toolbar.locator('[data-format="link"]').click()
  if(mode==='wysiwyg'){
   const url=frame.getByRole('textbox',{name:'链接地址'});await url.waitFor()
   await url.fill('https://example.invalid/qa');await page.keyboard.press('Enter')
  }else if(mode==='ir'){
   // Native IR link starts with https:// and puts the caret after the prefix.
   await page.keyboard.insertText('example.invalid/qa')
  }else{
   // Source toolbar retains the selected label between Markdown delimiters.
   for(let i=0;i<11;i++)await page.keyboard.press('ArrowRight');await page.keyboard.insertText('example.invalid/qa')
  }
  await match('Alpha [Beta](https://example.invalid/qa) Gamma')
  console.log('PASS',++count,mode,'native Link entry from floating toolbar')
 }
 for(const mode of ['wysiwyg','ir']){
  const pane=getPane(mode),md='Alpha Beta\n\nGamma Delta'
  await mount(mode,md);await openSelection(pane.locator('p').first(),pane.locator('p').last(),6,5)
  await toolbar.waitFor({state:'visible'});await settled()
  assert.ok(await toolbar.locator('[data-convert="inline"]').isDisabled())
  assert.ok(await toolbar.locator('[data-format="link"]').isDisabled())
  const disabled=await toolbar.locator('[data-convert="inline"]').boundingBox()
  await page.mouse.click(disabled.x+disabled.width/2,disabled.y+disabled.height/2)
  await page.waitForTimeout(100);assert.equal(await toolbar.isVisible(),true)
  // One inline code span must not merge two independent paragraph nodes.
  assert.equal(await value(),md)
  console.log('PASS',++count,mode,'unsafe cross-block inline-code and link are disabled, basic toolbar still available')
 }

 }
 // A whole-row gesture may terminate on the list container or at the start
 // of the next item. The inline command must target visible labels only.
 if(!geometryOnly)for(const mode of ['wysiwyg','ir','sv']){
  const pane=getPane(mode)
  for(const family of ['bullet','ordered']){
   console.log('RUN row actions',mode,family)
   const tokens=family==='ordered'?['1. ','2. ','3. ']:['- ','- ','- ']
   const make=rows=>rows.map((r,i)=>tokens[i]+r).join('\n')
   const selectRows=async(first,last,md,from=0,to)=>{
    if(mode==='sv'){
     await pane.focus();await page.keyboard.press('Control+Home')
     for(let i=0;i<first;i++)await page.keyboard.press('ArrowDown')
     await page.keyboard.press('Home')
     for(let i=0;i<tokens[first].length+from;i++)await page.keyboard.press('ArrowRight')
     for(let i=first;i<last;i++)await page.keyboard.press('Shift+ArrowDown')
     if(to===undefined)await page.keyboard.press('Shift+End')
     else {const end=md.split('\n').slice(0,last).reduce((v,r)=>v+r.length+1,0)+tokens[last].length+to
      for(let k=0;k<md.length&&await pane.evaluate(p=>p.selectionEnd)<end;k++)await page.keyboard.press('Shift+ArrowRight')
      assert.equal(await pane.evaluate(p=>p.selectionEnd),end)}
    }else{
     await openSelection(pane.locator('li').nth(first),pane.locator('li').nth(last),from,to)
    }
    await toolbar.waitFor({state:'visible'});await settled()
   }
   for(const [name,marker] of [['bold','**'],['italic','*'],['strike','~~']]){
    const md=make(['Alpha','Beta','Tail']);await mount(mode,md)
    await selectRows(0,1,md,1,3)
    const button=toolbar.locator('[data-format="'+name+'"]');assert.ok(await button.isEnabled(),mode+' '+family+' '+name)
    await button.click();await checkUndo(md,make(['A'+marker+'lpha'+marker,marker+'Bet'+marker+'a','Tail']))
    count++
   }
   const marked=make(['Before','**Marked**','After'])
   await mount(mode,marked)
   if(mode==='ir'){
    // Entering an IR emphasis node reveals its source markers and changes the
    // old coordinate. Select the now-settled rendered line using real keys.
    await pane.locator('li').nth(1).click();await page.keyboard.press('Home');await page.keyboard.press('Shift+End')
    await toolbar.waitFor({state:'visible'});await settled()
   }else await selectRows(1,1,marked)
   const clear=toolbar.locator('[data-quick-convert="clear"]');assert.ok(await clear.isEnabled(),mode+' '+family+' marked row clear')
   await clear.click();await checkUndo(marked,make(['Before','Marked','After']));count++
   const plain=make(['Before','Middle','After'])
   await mount(mode,plain)
   if(mode==='sv'){
    await pane.focus();await page.keyboard.press('Control+Home');await page.keyboard.press('ArrowDown');await page.keyboard.press('Home')
    await page.keyboard.press('Shift+ArrowDown');await toolbar.waitFor({state:'visible'});await settled()
    assert.equal(await pane.evaluate(p=>p.value.slice(p.selectionStart,p.selectionEnd)),tokens[1]+'Middle\n')
   }else{
    const point=await textPoint(pane.locator('li').nth(1),false,2)
    await page.mouse.click(point.x,point.y,{clickCount:3})
    await toolbar.waitFor({state:'visible'});await settled()
    assert.equal((await pane.evaluate(()=>getSelection().toString())).trim(),'Middle','native full-row selection')
   }
   assert.ok(await toolbar.locator('[data-format="link"]').isEnabled(),mode+' '+family+' row link')
   await toolbar.locator('[data-format="link"]').click()
   if(mode==='wysiwyg'){const dest=frame.getByRole('textbox',{name:'\u94fe\u63a5\u5730\u5740'});await dest.waitFor();await dest.fill('https://example.invalid/row');await dest.press('Enter')}
   else if(mode==='ir')await page.keyboard.insertText('example.invalid/row')
   else{await page.keyboard.press('End');await page.keyboard.press('ArrowLeft');await page.keyboard.insertText('example.invalid/row')}
   await match(make(['Before','[Middle](https://example.invalid/row)','After']));count++
   await mount(mode,plain);await selectRows(1,1,plain)
   assert.ok(await clear.isEnabled(),mode+' '+family+' plain full row can exit the list')
   await clear.click();await checkUndo(plain,tokens[0]+'Before\n\nMiddle\n\n'+tokens[2]+'After');count++
  }
  console.log('PASS',mode,'ordered/unordered row links, per-item marks and scoped clearing')
 }
 if(!rowsOnly){
 // Pointer selection opens only upon completion, settings take effect
 // immediately, keyboard commands preserve selection, and viewport fits.
 for(const mode of ['wysiwyg','ir','sv']){
  const pane=getPane(mode),md='Alpha Beta Gamma'
  await mount(mode,md)
  if(mode==='sv'){
   await pane.focus();await page.keyboard.press('Control+Home')
  }else{
   const a=await textPoint(pane.locator('p').first(),false,0)
   await page.mouse.click(a.x,a.y)
  }
  await page.waitForTimeout(140);assert.equal(await toolbar.isVisible(),false)
  if(mode!=='sv'){
   const a=await textPoint(pane.locator('p').first(),false,0),b=await textPoint(pane.locator('p').first(),true,5)
   await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:8})
   await page.waitForTimeout(150);assert.equal(await toolbar.isVisible(),false)
   await page.mouse.up()
  }else{
   await page.keyboard.down('Shift');for(let i=0;i<5;i++)await page.keyboard.press('ArrowRight');await page.keyboard.up('Shift')
  }
  await toolbar.waitFor({state:'visible'});await settled()
  assert.equal(await pane.evaluate(el=>document.activeElement===el),true)
  await page.keyboard.press('Alt+Shift+F')
  assert.equal(await toolbar.evaluate(el=>el.contains(document.activeElement)),true)
  await page.keyboard.press('Escape');await toolbar.waitFor({state:'hidden'})
  assert.equal(await pane.evaluate(el=>document.activeElement===el),true)
  await send({type:'selectionToolbar',enabled:false})
  if(mode==='sv'){await pane.focus();await page.keyboard.press('Control+a')}
  else await openSelection(pane.locator('p').first(),pane.locator('p').first())
  await page.waitForTimeout(170);assert.equal(await toolbar.isVisible(),false)
  await send({type:'selectionToolbar',enabled:true})
  await page.keyboard.press('Control+a');await toolbar.waitFor({state:'visible'});await settled()
  // Resizing now repositions a retained visible selection instead of closing it.
  const chosen=()=>pane.evaluate(el=>el instanceof HTMLTextAreaElement?el.value.slice(el.selectionStart,el.selectionEnd):getSelection().toString())
  const original=await chosen()
  const fits=el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth+.5&&r.bottom<=innerHeight+.5}
  await page.setViewportSize({width:320,height:520});await toolbar.waitFor({state:'visible'});await settled()
  await page.frames()[1].evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  assert.equal(await toolbar.evaluate(fits),true);assert.equal(await chosen(),original);assert.equal(await value(),md)
  await page.keyboard.press('Control+Home');await page.keyboard.press('Control+a');await toolbar.waitFor({state:'visible'});await settled()
  assert.equal(await toolbar.evaluate(fits),true)
  await toolbar.getByRole('button',{name:'转换块类型'}).click();await menu.waitFor({state:'visible'})
  assert.equal(await menu.evaluate(fits),true)
  await page.keyboard.press('Escape');await page.setViewportSize({width:1230,height:780})
  assert.equal(await value(),md)
  console.log('PASS',++count,mode,'completed mouse/keyboard selection, no focus steal, settings off/on, Escape, narrow geometry, unchanged source')
 }
 // The Notion-like palette is a real two-row grid; the type submenu
 // follows its right-hand edge when possible and never leaves the viewport.
 for(const mode of ['wysiwyg','ir','sv']){
  const pane=getPane(mode),md='Alpha Beta Gamma'
  await mount(mode,md)
  if(mode==='sv'){
   await pane.focus();await page.keyboard.press('Control+Home')
   await page.keyboard.down('Shift');for(let i=0;i<5;i++)await page.keyboard.press('ArrowRight');await page.keyboard.up('Shift')
  }else await openSelection(pane.locator('p').first(),pane.locator('p').first(),6,10)
  await toolbar.waitFor({state:'visible'});await settled()
  const layout=await toolbar.evaluate(el=>{
   const r=el.getBoundingClientRect(),row=el.querySelector('.lmd-selection-type-button').getBoundingClientRect()
   const buttons=[...el.querySelectorAll('.lmd-selection-actions button')].map(b=>{const q=b.getBoundingClientRect();return {x:q.left,y:q.top,w:q.width,h:q.height}})
   return {width:r.width,row:{width:row.width,bottom:row.bottom},buttons,focus:document.activeElement===document.querySelector('.vditor-reset:focus'),typeLabel:el.querySelector('.lmd-selection-type-label').textContent}
  })
  assert.equal(layout.width,185)
  assert.ok(layout.row.width>=layout.width-16)
  assert.equal(layout.buttons.length,10)
  assert.ok(layout.buttons.slice(0,5).every(b=>b.y===layout.buttons[0].y))
  assert.ok(layout.buttons.slice(5).every(b=>b.y===layout.buttons[5].y))
  assert.ok(layout.buttons[5].y>=layout.buttons[0].y+layout.buttons[0].h)
  assert.ok(layout.buttons.every(b=>b.w===31&&b.h===29))
  const icons=await toolbar.locator('.lmd-selection-actions button').evaluateAll(buttons=>buttons.map(b=>{
   const svg=b.querySelector('svg.lmd-selection-glyph'),r=svg?.getBoundingClientRect()
   return {size:r&&[r.width,r.height],hidden:svg?.getAttribute('aria-hidden'),stroke:svg?.getAttribute('stroke'),path:svg ? Array.from(svg.querySelectorAll('path'),p=>p.getAttribute('d')).join('|') : undefined}
  }))
  assert.ok(icons.every(i=>i.size?.[0]===16.5&&i.size?.[1]===16.5&&i.hidden==='true'&&i.stroke==='currentColor'&&i.path))
  assert.equal(new Set(icons.map(i=>i.path)).size,10)

  assert.equal(layout.focus,true);assert.equal(layout.typeLabel,'普通文本')
  await toolbar.getByRole('button',{name:'转换块类型'}).click();await menu.waitFor({state:'visible'})
  const side=await menu.getAttribute('data-side'),pbox=await toolbar.boundingBox(),mbox=await menu.boundingBox()
  assert.equal(side,'right');assert.ok(mbox.x>=pbox.x+pbox.width+4,'adjacent submenu must not cover the palette')
  assert.ok(await menu.locator('[data-convert="paragraph"]').isDisabled())
  assert.equal(await menu.locator('[data-convert="paragraph"]').getAttribute('aria-current'),'true')
  await menu.locator('[data-convert="h2"]').click();await checkUndo(md,'## Alpha Beta Gamma')
  await mount(mode,md);await page.setViewportSize({width:320,height:520})
  if(mode==='sv'){await pane.focus();await page.keyboard.press('Control+a')}
  else await openSelection(pane.locator('p').first(),pane.locator('p').first(),0,5)
  await toolbar.waitFor({state:'visible'});await settled()
  // Observe the two actual rendered boxes together; independently reading
  // boundingBox() can mix a pre-resize layout with a later frame.
  await toolbar.evaluate(t=>{
   const frames=[],m=document.querySelector('.lmd-selection-types');let active=true
   const capture=()=>{
    if(!active)return
    if(!t.hidden&&!m.hidden&&getComputedStyle(t).visibility==='visible'&&getComputedStyle(m).visibility==='visible'){
     const a=t.getBoundingClientRect(),b=m.getBoundingClientRect()
     const hit=el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}
     const type=t.querySelector('.lmd-selection-type-button'),button=[...m.querySelectorAll('button:not(:disabled)')].find(e=>{const r=e.getBoundingClientRect();return r.top>=b.top&&r.bottom<=b.bottom})
     frames.push({side:m.dataset.side,gap:Math.max(b.top-a.bottom,a.top-b.bottom),inView:[a,b].every(r=>r.left>=0&&r.top>=0&&r.right<=innerWidth+.5&&r.bottom<=innerHeight+.5),type:hit(type),menu:!!button&&hit(button)})
    }
    requestAnimationFrame(capture)
   }
   requestAnimationFrame(capture)
   window.qaMenuFrames=async()=>{for(let i=0;i<5;i++)await new Promise(requestAnimationFrame);active=false;return frames}
  })
  await toolbar.getByRole('button',{name:'转换块类型'}).click();await menu.waitFor({state:'visible'})
  const frames=await toolbar.evaluate(()=>window.qaMenuFrames())
  assert.ok(frames.length>=4,'actual painted frames of both visible windows')
  assert.ok(frames.every(f=>['above','below'].includes(f.side)&&f.gap>=3&&f.inView&&f.type&&f.menu),JSON.stringify(frames))
  await page.keyboard.press('Escape');await page.setViewportSize({width:1230,height:780})
  assert.equal(await value(),md)
  console.log('PASS',++count,mode,'vertical type row + two compact icon rows, right-adjacent menu, narrow vertical fallback')
 }
 }
 if(!rowsOnly){
 // Compare geometric anchors for real forward/reverse short selection and
 // a full multiline selection, without editing the document.
 for(const mode of ['wysiwyg','ir']){
  const md='Alpha Beta Gamma\n\nSecond paragraph for a wide selection'
  await mount(mode,md)
  const pane=getPane(mode),first=pane.locator('p').first(),last=pane.locator('p').nth(1)
  const measure=()=>toolbar.evaluate(el=>{
   const r=getSelection().getRangeAt(0).getBoundingClientRect(),b=el.getBoundingClientRect()
   return {side:el.dataset.side,x:b.left,y:b.top,dx:b.left-r.right,dy:b.top-r.bottom,topDelta:b.top-r.top}
  })
  await openSelection(first,first,0,5);await toolbar.waitFor({state:'visible'});await settled()
  const forward=await measure()
  assert.equal(forward.side,'below');assert.ok(Math.abs(forward.dx-16)<=1&&Math.abs(forward.dy-14)<=1)
  await page.keyboard.press('Escape');await page.mouse.click(...Object.values(await textPoint(last,false,0)))
  await openSelection(first,first,0,5,'glyph',true);await toolbar.waitFor({state:'visible'});await settled()
  const backward=await measure()
  assert.ok(Math.abs(backward.x-forward.x)<=1&&Math.abs(backward.y-forward.y)<=1)
  await page.keyboard.press('Escape');await page.mouse.click(...Object.values(await textPoint(last,false,0)))
  await openSelection(first,last,0,20);await toolbar.waitFor({state:'visible'});await settled()
  const multi=await measure()
  assert.equal(multi.side,'right');assert.ok(multi.dx>=15&&multi.topDelta<=1,mode+' '+JSON.stringify(multi))
  assert.equal(await value(),md)
  console.log('PASS',++count,mode,'short right-bottom, reversed selection and multi-line side anchor')
 }
 // A selection close to the right edge must open the type menu to the left.
 await page.setViewportSize({width:640,height:600})
 await mount('wysiwyg','Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu')
 const pane=getPane('wysiwyg'),row=pane.locator('p').first()
 await openSelection(row,row,48,54);await toolbar.waitFor({state:'visible'});await settled()
 await toolbar.getByRole('button',{name:'转换块类型'}).click();await menu.waitFor({state:'visible'})
 const pbox=await toolbar.boundingBox(),mbox=await menu.boundingBox(),side=await menu.getAttribute('data-side')
 assert.equal(side,'left');assert.ok(mbox.x+mbox.width<=pbox.x-4)
 assert.ok(await menu.evaluate(el=>{const b=el.getBoundingClientRect();return b.left>=0&&b.right<=innerWidth+.5&&b.top>=0&&b.bottom<=innerHeight+.5}))
 console.log('PASS',++count,'near-edge menu fits with side',side)
 await page.setViewportSize({width:1230,height:780})
 await mount('wysiwyg','Alpha **Beta** Gamma')
 await send({type:'appearance',theme:'dark',toolbar:'compact'})
 await openSelection(getPane('wysiwyg').locator('strong'),getPane('wysiwyg').locator('strong'))
 await toolbar.waitFor({state:'visible'});await settled()
 const bold=toolbar.locator('[data-format="bold"]')
 assert.equal(await bold.getAttribute('aria-pressed'),'true')
 assert.equal(await bold.evaluate(el=>getComputedStyle(el).color),'rgb(125, 186, 255)')
 assert.equal(await toolbar.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(41, 41, 39)')
 await page.keyboard.press('Escape');assert.equal(await toolbar.isVisible(),false)
 assert.equal(await value(),'Alpha **Beta** Gamma')
 console.log('PASS',++count,'dark palette, real bold state, blue active icon, unchanged source')
 }
 }
 assert.deepEqual(errors,[])
 console.log('PASS',count,'selection groups')
}finally{await browser.close()}
