// Real browser editing/appearance messages in the production sandboxed iframe.
// Layout is read with computed styles only. No editable DOM/source injection.
import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17680',evidence=process.env.LOCALMD_DENSITY_EVIDENCE
const markdown='# Density `id`\n\nAlpha plain paragraph.\n\nSecond line with `cmd`.\n\n- Parent\n  - Child\n- Sibling\n\n1. Ordered\n2. Numbered\n\n> Quoted paragraph\n\n| City | Name |\n| --- | --- |\n| Toronto | Boston |\n\n```txt\nhello there\n```'
const near=(x,y,label)=>assert.ok(Math.abs(x-y)<.11,label+': '+x+' != '+y)
try{
 if(evidence)await mkdir(evidence,{recursive:true})
 for(const {mode,theme,readOnly,reading,width,height} of [
  {mode:'wysiwyg',theme:'light',width:1200,height:1000},
  {mode:'ir',theme:'dark',width:760,height:850},
  {mode:'sv',theme:'light',width:1220,height:900},
  {mode:'wysiwyg',theme:'dark',reading:true,readOnly:true,width:500,height:1000},
  {mode:'wysiwyg',theme:'light',readOnly:true,width:1000,height:950}
 ]){
  const page=await browser.newPage({viewport:{width,height}})
  page.setDefaultTimeout(6000)
  const errors=[];page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{display:block;width:100vw;height:100vh;border:0}</style>'}):
    r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
  await page.goto(origin+'/')
  await page.evaluate(({markdown,mode,theme,reading,readOnly})=>{
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel(),q=window.fixture={port:port1,events:[],latest:markdown}
   port1.onmessage=({data})=>{
    q.events.push(data.type)
    if(data.type==='change')q.latest=data.value
    if(data.type==='hello'){
     port1.postMessage({type:'appearance',theme,reading,toolbar:'compact',documentDensity:'default'})
     port1.postMessage({type:'state',mode,readOnly:!!readOnly,value:markdown,history:{domain:'density',seq:1,editable:!readOnly,requestFloor:0}})
    }
   }
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'density'},'*',[port2]);document.body.append(el)
  },{markdown,mode,theme,reading,readOnly})
  await page.waitForFunction(()=>window.fixture.events.includes('ready'))
  const frame=page.frameLocator('iframe'),child=page.frames()[1]
  const rich=frame.locator(reading||mode==='sv'?'.vditor-preview>.vditor-reset:visible':'.vditor-'+mode+' > .vditor-reset:visible').first()
  await rich.locator('table').waitFor()
  const node=await rich.elementHandle()
  const rendered=()=>rich.evaluate(el=>{
   const get=(q,root=el)=>{const x=root.querySelector(q);if(!x)throw Error('missing '+q+' in '+el.className)
    const s=getComputedStyle(x),b=x.getBoundingClientRect()
    return {font:parseFloat(s.fontSize),leading:s.lineHeight,margin:parseFloat(s.marginTop),bottom:parseFloat(s.marginBottom),padX:parseFloat(s.paddingLeft),padY:parseFloat(s.paddingTop),width:b.width,weight:s.fontWeight}}
   return {root:get('p'),paragraph:get(':scope>p:nth-of-type(2)'),ul:get(':scope>ul'),ol:get(':scope>ol'),li:get('li'),
    nested:get('li>ul'),quote:get(':scope>blockquote'),table:get(':scope>table'),
    inline:get('p code'),heading:get('h1'),headingCode:get('h1 code'),fence:get('pre>code'),
    sourceWidth:el.clientWidth,column:el.clientWidth-parseFloat(getComputedStyle(el).paddingLeft)-parseFloat(getComputedStyle(el).paddingRight)}
  })
  const source=frame.locator('textarea.vditor-sv:visible,.vditor-sv textarea:visible')
  const sourceStyle=()=>source.count().then(n=>n?source.evaluate(el=>{const s=getComputedStyle(el);return {leading:s.lineHeight,font:s.fontSize,padding:s.paddingLeft,value:el.value}}):null)
  const base=await rendered(),sourceBefore=await sourceStyle()
  near(base.root.font,16,'default text font');near(parseFloat(base.root.leading),26,'default text leading')
  near(base.paragraph.margin,10.4,'default margin');near(base.li.margin,2,'default li margin')
  const events=()=>page.evaluate(()=>window.fixture.events.filter(e=>e==='change'||e==='save'||e==='tableWidthsSave'))
  const send=data=>page.evaluate(data=>window.fixture.port.postMessage(data),data)
  const set=async(value,expected=value,full=false)=>{
   await send(full?{type:'appearance',documentDensity:value,theme,reading,toolbar:'compact'}:
     {type:'appearance',documentDensityOnly:true,documentDensity:value})
   await child.waitForFunction(v=>document.documentElement.dataset.documentDensity===v,expected)
   await child.evaluate(async()=>{for(let i=0;i<3;i++)await new Promise(requestAnimationFrame)})
  }
  const startEvents=await events()
  await set('notion')
  const after=await rendered()
  near(after.root.font,16,'Notion text font');near(parseFloat(after.root.leading),24,'Notion text leading')
  for(const k of ['paragraph','ul','ol','quote','table'])near(after[k].margin,16,k+' Notion margin')
  for(const k of ['li','nested'])near(after[k].margin,6,k+' Notion margin')
  near(after.inline.font,13.6,'Notion inline code font');assert.equal(after.inline.leading,'normal')
  near(after.inline.padY,2.72,'inline vertical padding');near(after.inline.padX,5.44,'inline horizontal padding')
  near(after.heading.font,base.heading.font,'unchanged heading font');assert.equal(after.heading.leading,base.heading.leading)
  near(after.headingCode.font,after.heading.font,'heading code inherits font');assert.equal(after.headingCode.leading,after.heading.leading)
  near(after.fence.font,base.fence.font,'unchanged fence font');assert.equal(after.fence.leading,base.fence.leading)
  near(after.fence.padX,base.fence.padX,'unchanged fence padding');near(after.column,base.column,'unchanged writing width')
  assert.deepEqual(await sourceStyle(),sourceBefore,'split source typography/value must remain unchanged')
  assert.deepEqual(await events(),startEvents,'appearance cannot emit content/save/width mutations')
  assert.equal(await page.evaluate(()=>window.fixture.latest),markdown)
  assert.equal(await rich.evaluate((el,before)=>el===before,node),true,'density cannot replace the editor/preview root')
  if(evidence)await page.screenshot({path:resolve(evidence,mode+'-'+theme+(reading?'-reading':readOnly?'-locked':'')+'-notion.png')})

  // Repeat appearance updates and an unknown future preference. Restore
  // original computed styles and source; full handshake must apply too.
  await set('notion');await set('unexpected','default')
  assert.deepEqual(await rendered(),base,'unknown values resolve to default')
  await set('notion','notion',true);await set('default')
  assert.deepEqual(await rendered(),base,'toggle reversibly restores every measured style')
  assert.deepEqual(await events(),startEvents)
  if(!reading&&!readOnly&&mode!=='sv'){
   // Real native selection and formatting after the layout switch; change
   // only "Alpha" using the actual keyboard undo/redo path.
   const p=rich.locator('p').filter({hasText:'Alpha plain paragraph'})
   const pt=await p.evaluate(el=>{const range=document.createRange();range.setStart(el.firstChild,0);range.setEnd(el.firstChild,5);const r=range.getBoundingClientRect();return {x:r.left+.5,right:r.right-.5,y:(r.top+r.bottom)/2}})
   await page.mouse.move(pt.x,pt.y);await page.mouse.down();await page.mouse.move(pt.right,pt.y,{steps:5});await page.mouse.up()
   await frame.locator('.lmd-selection-toolbar').waitFor()
   const beforeText=await p.evaluate(()=>getSelection().toString());assert.equal(beforeText,'Alpha')
   await set('notion')
   assert.equal(await p.evaluate(()=>getSelection().toString()),beforeText,'live density change retains selection')
   const button=frame.locator('.lmd-selection-toolbar [data-format=bold]')
   await button.click()
   const edited=markdown.replace('Alpha','**Alpha**')
   await page.waitForFunction(s=>window.fixture.latest.trimEnd()===s,edited)
   await set('default')
   assert.equal(await page.evaluate(()=>window.fixture.latest.trimEnd()),edited,'dirty edit survives density toggle')
   await page.keyboard.press('Control+z');await page.waitForFunction(s=>window.fixture.latest.trimEnd()===s,markdown)
   assert.ok(await rich.evaluate((el,before)=>el===before,node),'undo does not remount editor')
  }
  assert.deepEqual(errors,[]);await page.close()
  console.log('PASS',mode,theme,reading?'reading':readOnly?'locked':'editing','density metrics, source/selection preservation, fallback and reversible styles')
 }
}finally{await browser.close()}
