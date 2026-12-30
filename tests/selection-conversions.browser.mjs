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
   const iter=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
   let text;while(text=iter.nextNode()){if(text.length&&text.data.trim()&&!text.parentElement?.closest('.vditor-ir__marker'))break}
   if(!text)throw Error('No text')
   const range=document.createRange();range.selectNodeContents(text)
   if(offset!==undefined){range.setStart(text,offset);range.collapse(true)}
   const a=range.getBoundingClientRect();return {x:offset!==undefined?a.left:end?a.right-0.1:a.left+0.1,y:a.y+a.height/2}
  },{end,offset})
  const iframe=await page.locator('iframe').boundingBox()
  return {x:iframe.x+r.x,y:iframe.y+r.y}
 }
 async function openSelection(first,last,start,end){
  const a=await textPoint(first,false,start),b=await textPoint(last,true,end)
  await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:12});await page.mouse.up()
  await page.mouse.click(a.x+2,a.y,{button:'right'})
 }
 async function choose(first,last,cmd,start,end){
  await openSelection(first,last,start,end)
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
  assert.equal(await menu.isVisible(),false);assert.equal(await value(),md)
  await page.keyboard.press('Escape')
  console.log('PASS',++count,mode,'unselected parent not absorbed in cross-branch fold')
  md='Alpha Beta'
  await mount(mode,md);row=pane.locator('p').first()
  await openSelection(row,row);await menu.waitFor({state:'visible'})
  await send({type:'state',mode,readOnly:true,history:{domain:'qa-block-'+mode,seq:2,editable:false,requestFloor:0}})
  await menu.waitFor({state:'hidden'});await openSelection(row,row);assert.equal(await menu.isVisible(),false);assert.equal(await value(),md)
  console.log('PASS',++count,mode,'lost authority closes open menu; read-only text cannot be transformed')
 }
 for(const [md,after,cmd] of [['Hello','### Hello','heading'],['Hello','`Hello`','inline'],['A\n\nB','```txt\nA\n\nB\n```','fence'],['- A\n- B\n  - Child\n- C\n- D','- `lmd:toggle` 折叠标题\n  - A\n  - B\n    - Child\n  - C\n  - D','fold']]){
  await mount('sv',md);const area=getPane('sv');await area.focus();await page.keyboard.press('Control+a');await page.keyboard.press('Shift+F10');await menu.waitFor({state:'visible'});await menu.locator('[data-convert="'+cmd+'"]').click()
  await checkUndo(md,after);console.log('PASS',++count,'SV',cmd,'keyboard context menu and undo/redo')
 }
 assert.deepEqual(errors,[])
}finally{await browser.close()}
