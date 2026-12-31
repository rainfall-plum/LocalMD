// Natural pointer selections, no synthetic DOM content/selection mutation.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17680'
const md=['# Heading alpha beta gamma','\nOpening paragraph alpha beta gamma delta epsilon zeta eta theta.','\nSecond paragraph orange yellow purple blue.','\n- Bullet forest pine cedar birch\n- Bullet river water delta','\n1. Ordered mercury venus earth mars\n2. Ordered jupiter saturn','\n- Parent nesting overview\n  - Nested leaves maple fern\n  - Nested roots oak ash\n- Parent tail','\n- [ ] Task shopping apples oranges bananas\n- [x] Task review completed','\n- `lmd:toggle` Fold lesson summary\n  - Fold child contents text\n- Fold tail','\n| Row | Name |\n| --- | --- |\n| Toronto | Boston |\n| Paris | Oslo |','\n'+Array.from({length:15},(_,i)=>'Review '+i+' paragraph.').join('\n\n')].join('\n')
const probe=process.env.LOCALMD_ALIGN_PROBE==='1'
const scenarios=[
 ['heading','h1','Heading'],
 ['paragraph','p','Opening'],
 ['paragraph tail','p','theta'],
 ['unordered','li','forest'],
 ['ordered','li','mercury'],
 ['nested ul','li','maple'],
 ['task','li','shopping'],
 ['checked task','li','completed'],
 ['fold title','li','lesson'],
 ['fold child','li','contents'],
 ['multiline','p','Opening','p','orange'],
 ['nested siblings','li','leaves','li','roots'],
 ['table','td','Toronto'],
]
try{
 const page=await browser.newPage({viewport:{width:1280,height:720}});page.setDefaultTimeout(4500)
 const errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style>'}):
  r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
 await page.goto(origin+'/')
 const mount=async width=>{
  await page.setViewportSize(width)
  await page.evaluate(md=>{
   window.qa?.port.close();document.querySelector('iframe')?.remove()
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel();window.qa={port:port1,events:[],latest:md}
   port1.onmessage=({data})=>{window.qa.events.push(data.type);if(data.type==='change')window.qa.latest=data.value;if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'});
    port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,allowMarkdownConversion:true,value:md,history:{domain:'dual-natural',seq:1,editable:true,requestFloor:0}})
   }}
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'dual'},'*',[port2]);document.body.append(el)
  },md)
  await page.waitForFunction(()=>window.qa.events.includes('ready'))
 }
 const frame=page.frameLocator('iframe'),pane=frame.locator('.vditor-wysiwyg > .vditor-reset:visible'),toolbar=frame.locator('.lmd-selection-toolbar'),panel=frame.locator('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]:visible')
 const point=async(selector,word,edge='middle')=>{
  const target=pane.locator(selector).filter({hasText:word}).last()
  await target.scrollIntoViewIfNeeded()
  return await target.evaluate((el,{word,edge})=>{
   const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
   for(let t;t=walk.nextNode();){const i=t.data.indexOf(word);if(i<0)continue
    const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+word.length);const b=r.getBoundingClientRect()
    if(b.width>0&&b.height>0)return {x:edge==='start'?b.left+.1:edge==='end'?b.right-.1:(b.left+b.right)/2,y:(b.top+b.bottom)/2}
   }
   throw Error('word not found '+word)
  },{word,edge})
 }
 let simultaneous=0,aligned=0,table=0,absent=0,failures=[]
 for(const size of [{width:1280,height:720},{width:1440,height:900},{width:820,height:600},{width:390,height:700}]){
  await mount(size);await pane.waitFor();await page.frames()[1].waitForFunction(()=>document.querySelector('.vditor-wysiwyg > .vditor-reset')?.isContentEditable)
  for(const [label,selector,word,lastSelector,lastWord] of scenarios){
   await page.keyboard.press('Escape');await page.mouse.click(2,2)
   // The fold child may be hidden by default; expand from the real toggle.
   if(label==='fold title'){
    const title=pane.locator('li').filter({hasText:'Fold lesson summary'}).last(),toggle=title.locator(':scope button').first()
    if(await toggle.count()&&await toggle.isVisible()&&await toggle.getAttribute('aria-expanded')==='false')await toggle.click()
   }
   try{
    if(lastWord){
     await point(lastSelector,lastWord);const a=await point(selector,word,'start'),b=await point(lastSelector,lastWord,'end')
     await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:10});await page.mouse.up()
    }else{
     const p=await point(selector,word);await page.mouse.dblclick(p.x,p.y)
    }
    await toolbar.waitFor();await page.waitForTimeout(250)
    const g=await toolbar.evaluate(el=>{
     const node=document.querySelector('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]')
     const rect=n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}}
     const a=rect(el),sel=getSelection(),selection=sel?.rangeCount?rect(sel.getRangeAt(0)):null
     const visible=node&&node.getClientRects().length>0&&!node.hasAttribute('data-lmd-outside')&&getComputedStyle(node).visibility!=='hidden'
     const b=visible?rect(node):null
     const reached=visible?[...node.querySelectorAll(':scope > button,input')].every(btn=>{const r=btn.getBoundingClientRect();return btn.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}):null
     return {a,b,selection,text:sel?.toString(),kind:visible?(node.hasAttribute('data-lmd-action-strip')?'strip':node.querySelector('.lmd-table-dimensions')?'table':'form'):'absent',title:node?.dataset.lmdTitle,paired:node?.hasAttribute('data-lmd-selection-paired'),reachable:reached,edge:node?.dataset.lmdPropertyPlace,viewport:[innerWidth,innerHeight]}
    })
    assert.ok(g.text?.trim(),'real selection required')
    const ok=g.b&&Math.abs(g.a.y-g.b.y)<.6
    if(g.kind==='strip'){simultaneous++;if(ok)aligned++;else failures.push({size,label,...g})}
    else if(g.kind==='table')table++;else if(g.kind==='absent')absent++
    console.log(size.width,label,g.kind,'paired='+g.paired,'topEqual='+!!ok,JSON.stringify(g))
    if(!probe&&g.kind==='strip'||!probe&&g.kind==='form'&&size.width>=820){
     assert.ok(ok&&g.paired,JSON.stringify({size,label,...g}))
     assert.ok(Math.abs(g.a.h-g.b.h)<.6&&g.reachable,'aligned panels remain complete and clickable')
     assert.ok(g.a.x+g.a.w<=g.b.x||g.b.x+g.b.w<=g.a.x,'paired windows must not overlap')
     assert.ok(g.b.x>=0&&g.b.y>=0&&g.b.x+g.b.w<=size.width+.5&&g.b.y+g.b.h<=size.height+.5)
     if(size.width===1440&&label==='paragraph'&&process.env.LOCALMD_ALIGN_SCREENSHOT_DIR)await page.screenshot({path:resolve(process.env.LOCALMD_ALIGN_SCREENSHOT_DIR,'selection-aligned-desktop.png')})
     if(size.width===390&&label==='task'&&process.env.LOCALMD_ALIGN_SCREENSHOT_DIR)await page.screenshot({path:resolve(process.env.LOCALMD_ALIGN_SCREENSHOT_DIR,'selection-aligned-mobile.png')})
    }else if(!probe&&g.kind==='table')assert.equal(g.paired,false)
    else if(!probe&&g.kind==='form'&&size.width===390)assert.equal(g.paired,false,'full heading form and palette cannot fit side by side')
   }catch(e){console.log('ERROR',size.width,label,String(e).slice(0,300));if(!probe)throw e}
  }
  assert.equal(await page.evaluate(()=>window.qa.events.filter(e=>e==='change').length),0)
 }
 assert.deepEqual(errors,[]);console.log({simultaneous,aligned,table,absent,failed:failures.length})
 if(!probe){
  assert.equal(simultaneous,44);assert.equal(aligned,44)
  // A real button press used to dismiss the palette at pointerdown, moving
  // the paired native button away before mouseup. Hold then release at the
  // original physical coordinates and verify both edits reach Markdown.
  await mount({width:1280,height:720});await pane.waitFor()
  for(const [dir,expected] of [['up','- Bullet river water delta\n- Bullet forest pine cedar birch'],['down','- Bullet forest pine cedar birch\n- Bullet river water delta']]){
   await page.keyboard.press('Escape');await page.mouse.click(2,2)
   const p=await point('li','river');await page.mouse.dblclick(p.x,p.y);await toolbar.waitFor();await panel.waitFor()
   await page.frames()[1].waitForFunction(()=>document.querySelector('[data-lmd-selection-paired]'))
   const btn=panel.locator('button[data-type="'+dir+'"]');await btn.waitFor();const box=await btn.boundingBox()
   await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.waitForTimeout(120)
   const pressed=await btn.boundingBox()
   assert.ok(Math.abs(pressed.x-box.x)<.5&&Math.abs(pressed.y-box.y)<.5,'button moved underneath pointer during release')
   await page.mouse.up()
   await page.waitForFunction(expected=>window.qa.latest.includes(expected),expected)
   await toolbar.waitFor({state:'hidden'})
   assert.equal(await frame.locator('[data-lmd-selection-paired]').count(),0)
   console.log('PASS actual native '+dir+' button, held/released, exact list reordered in Markdown')
  }
 }
}finally{await browser.close()}
