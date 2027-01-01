// Real browser editing/appearance messages in the production sandboxed iframe.
// Layout is read with computed styles only. No editable DOM/source injection.
import assert from 'node:assert/strict'
import {readFile,mkdir} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17681',evidence=process.env.LOCALMD_DENSITY_EVIDENCE
const basicMarkdown='# Density `id`\n\nAlpha plain paragraph.\n\nSecond line with `cmd`.\n\n- Parent\n  - Child\n- Sibling\n\n1. Ordered\n2. Numbered\n\n> Quoted paragraph\n\n| City | Name |\n| --- | --- |\n| Toronto | Boston |\n\n```txt\nhello there\n```'
// Independent reference measurements (CSS px), not imported from implementation.
const metrics={
 compact:[15,22,6,1,.93,27,20],docs:[16,24,16,4,.85,32,24],relaxed:[18,32,24,8,16/18,40,28],
 book:[18,34.2,0,3,.89,32,23],draft:[17,28.9,13,3,1,25,20],kai:[20,35,14,4,.8,34,22],
}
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
  const markdown=basicMarkdown+'\n\n## Subheading'+(readOnly?'\n\n![Isolated](image.png)\n\n$$\n\\frac{a}{b}\n$$\n\n- `lmd:toggle` Density Fold\n  - Hidden body':'')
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
    return {family:s.fontFamily,align:s.textAlign,indent:parseFloat(s.textIndent),borderBottom:parseFloat(s.borderBottomWidth),borderStart:parseFloat(s.borderInlineStartWidth),font:parseFloat(s.fontSize),leading:s.lineHeight,margin:parseFloat(s.marginTop),bottom:parseFloat(s.marginBottom),padX:parseFloat(s.paddingLeft),padY:parseFloat(s.paddingTop),width:b.width,weight:s.fontWeight}}
   return {root:get('p'),paragraph:get(':scope>p:nth-of-type(2)'),ul:get(':scope>ul'),ol:get(':scope>ol'),li:get('li'),
    nested:get('li>ul'),quote:get(':scope>blockquote'),table:get(':scope>table'),
    sibling:get(':scope>ul>li+li'),td:get('td'),quoteP:get('blockquote p'),h2:get('h2'),inline:get('p code'),heading:get('h1'),headingCode:get('h1 code'),fence:get('pre>code'),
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
  let fold=null
  if(readOnly){
   fold=rich.locator('li[data-lmd-fold]').filter({hasText:'Density Fold'}).first()
   await fold.waitFor({state:'attached'});await fold.scrollIntoViewIfNeeded()
   await frame.getByRole('button',{name:'折叠：Density Fold',exact:true}).click()
   await rich.locator('li[data-lmd-fold="closed"]').waitFor({state:'attached'})
   await rich.locator('math mfrac').first().waitFor({state:'attached'})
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

  for(const [id,[size,line,margin,li,code,h1,h2]] of Object.entries(metrics)){
   await set(id)
   const m=await rendered(), close=(a,b,key)=>near(a,b,id+' '+key)
   close(m.root.font,size,'font');close(parseFloat(m.root.leading),line,'leading')
   close(m.paragraph.margin,margin,'paragraph spacing');close(m.paragraph.bottom,margin,'paragraph spacing after')
   for(const key of ['ul','ol','quote','table'])close(m[key].margin,id==='book'?14:margin,key+' outer gap')
   close(m.sibling.margin,li,'adjacent list item gap');close(m.li.margin,id==='docs'?0:li,'first item gap');close(m.nested.margin,id==='docs'?0:li,'nested gap')
   close(m.inline.font,size*code,'inline code');close(m.heading.font,h1,'first H1');close(m.h2.font,h2,'H2')
   close(m.headingCode.font,h1,'heading code');assert.equal(m.headingCode.leading,m.heading.leading)
   close(m.fence.font,base.fence.font,'fence size');assert.equal(m.fence.leading,base.fence.leading);assert.equal(m.fence.family,base.fence.family)
   close(m.fence.padX,base.fence.padX,'fence padding');close(m.column,base.column,'unchanged writing width')
   if(id==='compact')close(m.nested.borderStart,1,'outline guide')
   if(id==='docs'){close(m.heading.borderBottom,1,'H1 border');close(m.h2.borderBottom,1,'H2 border');close(m.td.padX,13,'cell horizontal padding')}
   if(id==='book'){
    close(m.paragraph.indent,2*size,'two-character indent');assert.equal(m.paragraph.align,'justify');assert.equal(m.heading.align,'center')
    assert.match(m.root.family,/SimSun/i);assert.match(m.quote.family,/KaiTi/i)
    for(const key of ['li','quoteP','td','fence'])close(m[key].indent,0,'no indent on '+key)
    if(readOnly){
     const special=await rich.locator('p:has(img[alt=Isolated])').first().evaluate(e=>getComputedStyle(e).textIndent)
     close(parseFloat(special),0,'standalone image paragraph')
    }
   }
   if(id==='draft')assert.match(m.root.family,/Consolas.*DengXian/i)
   if(id==='kai'){assert.match(m.root.family,/KaiTi/i);assert.notEqual(m.h2.family,m.root.family);assert.notEqual(m.td.family,m.root.family);close(m.paragraph.indent,0,'flush left')}
   if(fold){
    assert.equal(await fold.getAttribute('data-lmd-fold'),'closed','density preserved closed fold')
    assert.equal(await fold.locator('[data-lmd-fold-body]').first().isVisible(),false)
    assert.equal(await rich.locator('math mfrac').count(),1,'display formula retains rendered tree')
   }
   assert.deepEqual(await sourceStyle(),sourceBefore,'source font, spacing and value invariant: '+id)
   assert.ok(await rich.evaluate((el,before)=>el===before,node),'editor root retained: '+id)
   assert.deepEqual(await events(),startEvents,'no source/draft/table mutation: '+id)
   assert.equal(await page.evaluate(()=>window.fixture.latest),markdown)
  }

  // Repeat appearance updates and an unknown future preference. Restore
  // original computed styles and source; full handshake must apply too.
  await set('notion');await set('unexpected','default')
  assert.deepEqual(await rendered(),base,'unknown values resolve to default')
  await set('notion','notion',true);await set('default')
  assert.deepEqual(await rendered(),base,'toggle reversibly restores every measured style')
  assert.deepEqual(await events(),startEvents)
  if(!readOnly&&mode==='wysiwyg'){
   // A separate API governs the document width. Density changes must neither
   // reset a custom 50%/80% column nor silently shrink the full-width view.
   for(const [percent,fullWidth] of [[50,false],[80,false],[null,true]]){
    await send({type:'appearance',theme,reading,toolbar:'compact',documentDensity:'default',documentWidthPercent:percent,fullWidth})
    await child.waitForFunction(({percent,fullWidth})=>document.documentElement.dataset.width===(fullWidth?'full':'normal')&&
     (percent===null?!document.documentElement.style.getPropertyValue('--body-max'):document.documentElement.style.getPropertyValue('--body-max').includes(percent+'%')),{percent,fullWidth})
    const column=(await rendered()).column
    if(percent)assert.ok(Math.abs(column-width*percent/100)<=18,'actual '+percent+'% writing column')
    else assert.ok(column>width*.8,'actual full width')
    for(const id of Object.keys(metrics)){await set(id);near((await rendered()).column,column,id+' retained explicit width')}
   }
   await send({type:'appearance',theme,reading,toolbar:'compact',documentDensity:'default',documentWidthPercent:null,fullWidth:false})
   await child.waitForFunction(()=>document.documentElement.dataset.width==='normal'&&document.documentElement.dataset.documentDensity==='default')
  }
  if(!reading&&!readOnly&&mode!=='sv'){
   // Real native selection and formatting after the layout switch; change
   // only "Alpha" using the actual keyboard undo/redo path.
   const p=rich.locator('p').filter({hasText:'Alpha plain paragraph'})
   const pt=await p.evaluate(el=>{const range=document.createRange();range.setStart(el.firstChild,0);range.setEnd(el.firstChild,5);const r=range.getBoundingClientRect();return {x:r.left+.5,right:r.right-.5,y:(r.top+r.bottom)/2}})
   await page.mouse.move(pt.x,pt.y);await page.mouse.down();await page.mouse.move(pt.right,pt.y,{steps:5});await page.mouse.up()
   await frame.locator('.lmd-selection-toolbar').waitFor()
   const beforeText=await p.evaluate(()=>getSelection().toString());assert.equal(beforeText,'Alpha')
   for(const id of ['notion',...Object.keys(metrics)]){
    await set(id);assert.equal(await p.evaluate(()=>getSelection().toString()),beforeText,'live '+id+' change retains selection')
   }
   const button=frame.locator('.lmd-selection-toolbar [data-format=bold]')
   await button.click()
   const edited=markdown.replace('Alpha','**Alpha**')
   await page.waitForFunction(s=>window.fixture.latest.trimEnd()===s,edited)
   await set('default')
   assert.equal(await page.evaluate(()=>window.fixture.latest.trimEnd()),edited,'dirty edit survives density toggle')
   await page.keyboard.press('Control+z');await page.waitForFunction(s=>window.fixture.latest.trimEnd()===s,markdown)
   assert.ok(await rich.evaluate((el,before)=>el===before,node),'undo does not remount editor')
   await page.keyboard.press('Control+y');await page.waitForFunction(s=>window.fixture.latest.trimEnd()===s,edited)
  }
  assert.deepEqual(errors,[]);await page.close()
  console.log('PASS',mode,theme,reading?'reading':readOnly?'locked':'editing','density metrics, source/selection preservation, fallback and reversible styles')
 }
}finally{await browser.close()}
