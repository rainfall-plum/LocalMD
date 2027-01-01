// CSS wrapping contract: actual production editor/owner page, real layout
// geometry, native editing and resize gestures; no editable DOM injection.
// --baseline + LOCALMD_EDITOR_OUT_DIR records actual old task-word fracture.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdtemp,mkdir,rm,realpath,stat} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const baseline=process.argv.includes('--baseline')
if(baseline&&!process.env.LOCALMD_EDITOR_OUT_DIR)throw Error('Baseline requires explicit previous artifact directory')
const html=await readFile(path.join(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin,headless:true}:{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
const densities=['default','notion','compact','docs','relaxed','book','draft','kai']
const modes=['wysiwyg','ir','sv','reader']
const probe='AlphaBeta Synchronization extraordinary Development Documentation internationalization precise'
const mixed=tag=>tag+' 中文中英混排 '+probe+' 前段文字'+probe+'结束文字'+probe
const long='LongIdentifier'+'0123456789abcdef'.repeat(12)
const pathToken='project_directory_subsystem_'.repeat(10)+'file.txt'
const hash='0123456789abcdef'.repeat(15)
const url='https://example.org/'+('very-long-url-segment-'.repeat(12))+'end'
const fence=String.fromCharCode(96).repeat(3),tick=String.fromCharCode(96)
const fixture=[
 ...Array.from({length:6},(_,i)=>'#'.repeat(i+1)+' '+mixed('Heading'+(i+1))),
 mixed('Paragraph'),
 'English '+probe+' '+probe+' '+probe+' '+probe,
 '中文连续换行测试没有空白字符用于证明自然断行'.repeat(12),
 '混排无空格'+('Synchronization中文世界Development测试'.repeat(9)),
 '- '+mixed('Bullet')+'\n  - '+mixed('Nested')+'\n  - '+mixed('NestedSecond'),
 '1. '+mixed('Ordered')+'\n2. '+mixed('OrderedNext')+'\n   '+mixed('Continuation'),
 '- [ ] '+mixed('TodoOpen')+'\n- [x] '+mixed('TodoDone')+'\n  - [ ] '+mixed('NestedTask'),
 '> '+mixed('Quote'),
 '链接 [Link '+probe+' '+probe+'](https://example.org/valid)',
 '强调 **'+mixed('Strong')+'** 以及 *'+mixed('Italic')+'*',
 '行内代码 '+tick+'Inline '+probe+' '+probe+tick,
 '超长行内代码 '+tick+long+tick,
 'Longword '+long,
 'Path '+pathToken,
 'Hash '+hash,
 'URL ['+url+'](https://example.org/valid)',
 '- '+tick+'lmd:toggle'+tick+' FoldTitle\n  - '+mixed('FoldBody')+'\n  - [ ] '+mixed('FoldTask'),
 '公式 $\\frac{a}{b}$ 普通文本',
 '$$\n\\frac{a}{b} + c\n$$',
 fence+'txt\nFENCELONG_'+long+'\n'+fence,
 '<section>RawHTML marker '+probe+'</section>',
 '| AutoHead | '+long+' |\n| --- | --- |\n| AutoBody | '+hash+' |',
 'Closing marker.'
].join('\n\n')+'\n'
const failures=[],records=[],errors=[]
const near=(a,b,label,t=2)=>assert.ok(Math.abs(a-b)<=t,label+': '+a+' != '+b)
const assertResult=(passed,label,detail)=>{if(!passed)failures.push({label,detail})}
// The probe never changes styles, content, caret or selection. Text rect
// fragments on the same painted line are merged while a wrapped ASCII word
// is identified from its actual source Text node, not lineHeight estimates.
function inspect(root,{tables=false}={}){
 const bounds=e=>{
  const s=getComputedStyle(e),b=e.getBoundingClientRect(),n=v=>parseFloat(v)||0
  return {left:b.left+n(s.borderLeftWidth)+n(s.paddingLeft),right:b.right-n(s.borderRightWidth)-n(s.paddingRight),font:n(s.fontSize),indent:n(s.textIndent)}
 }
 const rects=r=>[...r.getClientRects()].filter(b=>b.width>.2&&b.height>.2)
 const range=document.createRange()
 const spans=(node,start,end)=>{range.setStart(node,start);range.setEnd(node,end);return rects(range)}
 const visible=e=>e.checkVisibility({checkVisibilityCSS:true})&&e.getClientRects().length>0
 const lineGroups=rs=>{
  const groups=[]
  for(const r of rs){let g=groups.find(x=>Math.abs(x.y-r.top)<1.5)
   if(!g)groups.push(g={y:r.top,left:r.left,right:r.right,width:0})
   g.left=Math.min(g.left,r.left);g.right=Math.max(g.right,r.right);g.width+=r.width
  }return groups.sort((a,b)=>a.y-b.y)
 }
 const ownerFor=e=>e.closest('td,th,p,h1,h2,h3,h4,h5,h6,li,blockquote')||root
 const classes=e=>{
  if(e.closest('th'))return 'header'
  if(e.closest('td'))return 'cell'
  if(e.closest('a,.vditor-ir__link'))return 'link'
  if(e.closest('code'))return 'inline-code'
  if(e.closest('li.vditor-task,li:has(>input[type=checkbox])'))return e.closest('li')?.closest('li[data-lmd-fold]')?'fold-task':'task'
  if(e.closest('li[data-lmd-fold]'))return 'fold'
  if(e.closest('li')&&e.closest('blockquote'))return 'quote-list'
  if(e.closest('li')){const li=e.closest('li');return (li.parentElement?.parentElement?.closest('li')?'nested-':'')+(li.parentElement?.tagName==='OL'?'ol':'ul')}
  if(e.closest('blockquote'))return 'quote'
  if(e.closest('h1,h2,h3,h4,h5,h6'))return e.closest('h1,h2,h3,h4,h5,h6').tagName.toLowerCase()
  return 'paragraph'
 }
 const score={},bad=[],longs={},outside=[]
 const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
 for(let n;(n=walk.nextNode());){
  const p=n.parentElement;if(!p||!n.textContent?.trim()||!visible(p))continue
  if(p.closest('[class*="vditor-ir__marker"],[data-lmd-fold-token],math,.katex,[data-type="math-block"],[data-type="math-inline"],[data-type="html-block"],[data-type="html-inline"],.vditor-wysiwyg__block[data-type="code-block"],.vditor-ir__node[data-type="code-block"]'))continue
  const pre=p.closest('pre');if(pre&&pre!==root&&root.contains(pre))continue
  const cell=p.closest('td,th');if(!!cell!==tables)continue
  if(cell&&getComputedStyle(cell).whiteSpace==='nowrap')continue
  const box=bounds(ownerFor(p)),wide=box.right-box.left,type=classes(p)
  const css=getComputedStyle(p)
  const s=score[type]??={words:0,wrappedWhole:0,brokenFit:0}
  const text=n.textContent
  // CJK/western adjacency needs the same ASCII-word invariant as words
  // separated by spaces. Regex deliberately does NOT treat Han as letters.
  for(const m of text.matchAll(/[A-Za-z0-9_]{5,}/g)){
   const lines=lineGroups(spans(n,m.index,m.index+m[0].length))
   if(!lines.length)continue
   const width=lines.reduce((a,b)=>a+b.width,0)
   if(m[0].length>=60){
    const k=type+'-'+m[0].slice(0,10)
    longs[k]={wide,width,lines:lines.length,overflow:lines.some(g=>g.left<box.left-3||g.right>box.right+3)}
   }
   // Require a small conservative margin for code decorations, task glyphs
   // and the book mode's first-line indent. Too-wide tokens are tested below.
   const fit=width<=wide-Math.max(10,parseFloat(css.fontSize)*.8)-Math.max(0,box.indent)
   if(!fit)continue
   s.words++
   if(lines.length>1){s.brokenFit++;if(bad.length<20)bad.push({type,word:m[0],width,wide,lines:lines.length,wordBreak:css.wordBreak,wrap:css.overflowWrap})}
   else if(m.index>0){
    const before=text.slice(0,m.index).match(/\S(?=\s*$)/)
    if(before){
     const prev=spans(n,before.index,before.index+1).at(-1)
     const g=lines[0]
     if(prev&&g.y-prev.top>parseFloat(css.fontSize)*.65&&box.right-prev.right<width-2)s.wrappedWhole++
    }
   }
   if(lines.some(g=>g.left<box.left-3||g.right>box.right+3)&&outside.length<15)outside.push({type,word:m[0].slice(0,24),wide,lines})
  }
  if(!tables&&/中文连续换行测试/.test(text)&&text.length>120){
   const groups=lineGroups(spans(n,0,text.length))
   longs.cjk={wide,width:groups.reduce((sum,g)=>sum+g.width,0),lines:groups.length,overflow:groups.some(g=>g.left<box.left-3||g.right>box.right+3)}
  }
 }
 const tablesInfo=(root.matches('table')?[root]:[...root.querySelectorAll('table')]).filter(visible).map(t=>({width:t.clientWidth,scroll:t.scrollWidth,header:[...t.querySelectorAll('th')].map(c=>getComputedStyle(c).whiteSpace),body:[...t.querySelectorAll('td')].map(c=>getComputedStyle(c).whiteSpace)}))
 const code=[...root.querySelectorAll('pre>code')].filter(c=>visible(c)&&c.textContent.includes('FENCELONG_')).map(c=>({width:c.clientWidth,scroll:c.scrollWidth,whiteSpace:getComputedStyle(c).whiteSpace,text:c.textContent.includes('FENCELONG_')}))
 return {score,bad,longs,outside,tables:tablesInfo,code,formula:root.querySelectorAll('math mfrac').length,
  fold:root.querySelectorAll('li[data-lmd-fold]').length,raw:root.textContent.includes('RawHTML marker'),
  outer:root.scrollWidth-root.clientWidth,document:document.documentElement.scrollWidth-innerWidth,
  column:root.clientWidth-parseFloat(getComputedStyle(root).paddingLeft)-parseFloat(getComputedStyle(root).paddingRight)}
}
function examine(result,id,{tables=false}={}){
 const all=Object.values(result.score)
 assertResult(all.reduce((sum,x)=>sum+x.words,0)>20,id+' actual painted western words',result.score)
 assertResult(all.some(x=>x.wrappedWhole>0),id+' boundary exercised (whole word on next line)',result.score)
 assertResult(result.bad.length===0,id+' no avoidable intra-word break',result.bad)
 // Owned cell text must remain bounded; auto-width tables and fences scroll
 // independently and are intentionally not included in prose bounds.
 assertResult(result.outside.length===0,id+' no fitted-letter overflow',result.outside)
 if(!tables){
  const oversized=Object.values(result.longs).filter(v=>v.width>v.wide+5)
  assertResult(oversized.length>=4,id+' real overlong/CJK fallback fixtures',result.longs)
  assertResult(oversized.every(v=>v.lines>1&&!v.overflow),id+' overlong/CJK fallback wraps within container',result.longs)
  assertResult(result.tables?.some(t=>t.scroll>t.width+5&&t.header.every(s=>s==='nowrap')&&t.body.every(s=>s==='nowrap')),id+' auto table keeps independent overflow',result.tables)
  assertResult(result.code.some(c=>c.scroll>c.width+5&&c.whiteSpace==='pre'),id+' fenced code remains independently scrollable',result.code)
  assertResult(result.fold===1&&result.formula>=2&&result.raw,id+' folds, formula and raw HTML still present',{fold:result.fold,math:result.formula,raw:result.raw})
  assertResult(result.outer<=3&&result.document<=3,id+' no page/document overflow',{outer:result.outer,document:result.document})
 }
}
const frameRoot=(f,mode)=>f.locator(mode==='sv'||mode==='reader'?'.vditor-preview > .vditor-reset:visible':'.vditor-'+mode+' > .vditor-reset:visible').first()
const tickFrame=async c=>await c.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
async function matrix(){
 const origin='http://127.0.0.1:17773'
 // Each view exercises all eight densities, both themes, and both listed widths;
 // no repeated application startups. Five viewport widths overall.
 const widths={wysiwyg:[[1366,768],[390,844]],ir:[[1440,900],[1024,768]],sv:[[1920,1080],[1024,768]],reader:[[1440,900],[390,844]]}
 for(const mode of modes){
  const [initial]=widths[mode]
  const page=await browser.newPage({viewport:{width:initial[0],height:initial[1]}})
  try{
   page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message))
   await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{display:block;width:100vw;height:100vh;border:0}</style>'}):
    r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
   await page.goto(origin+'/')
   await page.evaluate(({source,mode})=>{
    const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
    const {port1,port2}=new MessageChannel(),q=window.fixture={port:port1,events:[],latest:source}
    port1.onmessage=({data})=>{
     q.events.push(data.type);if(data.type==='change')q.latest=data.value
     if(data.type==='hello'){
      port1.postMessage({type:'appearance',theme:'light',reading:mode==='reader',toolbar:'hidden',documentDensity:'default'})
      port1.postMessage({type:'state',mode:mode==='reader'?'wysiwyg':mode,readOnly:mode==='reader',value:source,history:{domain:'wrap',seq:1,editable:mode!=='reader',requestFloor:0}})
     }
    }
    el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'wrap'},'*',[port2]);document.body.append(el)
   },{source:fixture,mode})
   await page.waitForFunction(()=>window.fixture.events.includes('ready'))
   const f=page.frameLocator('iframe'),child=page.frames()[1],root=frameRoot(f,mode)
   await root.locator('table').waitFor({state:'attached'});await root.locator('li[data-lmd-fold]').waitFor({state:'attached'})
   await root.locator('math mfrac').first().waitFor({state:'attached'})
   const source=mode==='sv'?await f.locator('textarea.vditor-sv:visible').inputValue():null
   const before=await page.evaluate(()=>window.fixture.events.filter(x=>['change','save','tableWidthsSave'].includes(x)))
   const node=await root.elementHandle()
   for(const [idx,[width,height]] of widths[mode].entries()){
    await page.setViewportSize({width,height})
    for(const density of densities){
     const theme=idx?'dark':'light',fullWidth=idx===1&&mode==='reader',documentWidthPercent=idx===1&&(mode==='wysiwyg'||mode==='ir')?65:null
     await page.evaluate(data=>window.fixture.port.postMessage(data),{type:'appearance',theme,reading:mode==='reader',toolbar:'hidden',documentDensity:density,fullWidth,documentWidthPercent})
     await child.waitForFunction(({density,theme})=>document.documentElement.dataset.documentDensity===density&&document.documentElement.dataset.theme===theme,{density,theme})
     await tickFrame(child)
     const id=[mode,density,theme,width].join('/')
     const result=await root.evaluate(inspect)
     examine(result,id)
     assert.equal(await page.evaluate(()=>window.fixture.latest),fixture)
     assert.deepEqual(await page.evaluate(()=>window.fixture.events.filter(x=>['change','save','tableWidthsSave'].includes(x))),before)
     assert.ok(await root.evaluate((el,b)=>el===b,node))
     if(source!==null)assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),source)
     records.push({id,...result})
    }
   }
   await node.dispose()
   console.log(mode,'geometry',records.filter(r=>r.id.startsWith(mode+'/')).length,'groups', 'fitting task breaks',records.filter(r=>r.id.startsWith(mode+'/')).reduce((sum,r)=>sum+(r.score.task?.brokenFit??0)+(r.score['fold-task']?.brokenFit??0),0))
  }finally{await page.close()}
 }
}
async function owner(){
 const base=await realpath(os.tmpdir()),tmp=await mkdtemp(path.join(base,'LocalMD-text-wrap-')),notes=path.join(tmp,'notes'),file=path.join(notes,'wrap.md')
 const first='EditProbe ordinary sentence.'
 const raw=[first,'', '- [ ] '+mixed('RealTask'),'','| Initial Documentation and more words | Side |','| --- | --- |',
 '| Another Synchronization and English words | Adjacent |','| '+long.slice(0,76)+' | Adjacent |','','| Wideauto | '+long+' |','| --- | --- |','| body | '+hash+' |',''].join('\n')
 let service
 const writes=[],widthWrites=[],local=[]
 try{
  await mkdir(notes);await writeFile(file,raw);const mtime=(await stat(file,{bigint:true})).mtimeNs
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'wrap',path:notes,access:'edit'}];cfg.save.mode='manual';cfg.plantuml.enabled=false;cfg.logging.enabled=false
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
  assert.notEqual(cfg.server.port,17680)
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  const ctx=await chromium.launchPersistentContext(path.join(tmp,'chrome'),{...(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),headless:true,locale:'en-US',viewport:{width:1440,height:900}})
  try{
   await ctx.route('**/*',r=>{const u=new URL(r.request().url());return u.origin===service.origin?r.continue():r.abort()})
   const p=await ctx.newPage();p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(e.message))
   p.on('request',r=>{const u=new URL(r.url()).pathname;if(r.method()==='PUT'&&u.endsWith('/table-widths'))widthWrites.push(r.postDataJSON())
    if(!['GET','HEAD'].includes(r.method())&&/\/(?:content|drafts?)(\/|$)/.test(u))writes.push(u)})
   const f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),btn=name=>p.getByRole('button',{name,exact:true})
   const table=(mode)=>frameRoot(f,mode).locator('table').first(),heads=()=>table('wysiwyg').locator('th')
   await p.goto(service.ticket());await ready()
   const wb=await heads().first().boundingBox();assert.ok(wb&&wb.width>180)
   const autoBefore=await frameRoot(f,'wysiwyg').locator('table').nth(1).evaluate(t=>({width:t.clientWidth,scroll:t.scrollWidth,white:getComputedStyle(t.querySelector('th')).whiteSpace}))
   assert.ok(autoBefore.scroll>autoBefore.width+5&&autoBefore.white==='nowrap')
   async function setZoom(scale){
    const pref=await ctx.newPage();try{
     await pref.goto('chrome://settings/appearance')
     await pref.locator('select').filter({has:pref.locator('option').filter({hasText:'125%'})}).first().selectOption({label:scale+'%'})
     await p.waitForFunction(z=>Math.abs(devicePixelRatio-z/100)<.02&&Math.abs(visualViewport.scale-1)<.02,scale)
    }finally{await pref.close()}
   }
   for(const scale of [100,125,150]){
    await setZoom(scale)
    await ready();const r=await frameRoot(f,'wysiwyg').evaluate(inspect)
    assert.equal(r.bad.length,0,'owner editor / real Chrome zoom '+scale+'% '+JSON.stringify(r.bad))
    assert.ok(r.outer<=3&&r.document<=3);local.push({chromeZoom:scale,measured:await p.evaluate(()=>({dpr:devicePixelRatio,width:innerWidth,scale:visualViewport.scale}))})
   }
   await setZoom(100)
   const splitter=p.getByRole('separator',{name:'调整侧栏宽度'})
   await splitter.waitFor();const initialSidebar=Number(await splitter.getAttribute('aria-valuenow'))
   await splitter.press('End');const wideSidebar=Number(await splitter.getAttribute('aria-valuenow'));assert.ok(wideSidebar>initialSidebar)
   assert.equal((await frameRoot(f,'wysiwyg').evaluate(inspect)).bad.length,0,'wider sidebar no forced break')
   await splitter.press('Home');const narrowSidebar=Number(await splitter.getAttribute('aria-valuenow'));assert.ok(narrowSidebar<wideSidebar)
   assert.equal((await frameRoot(f,'wysiwyg').evaluate(inspect)).bad.length,0,'narrower sidebar no forced break')
   local.push({wideSidebar,narrowSidebar})
   const collapse=btn('收起侧栏');if(await collapse.isVisible()){await collapse.click();await btn('展开侧栏').waitFor()}
   else throw Error('sidebar collapse control not reachable')
   await table('wysiwyg').scrollIntoViewIfNeeded()
   const cell=heads().first();await cell.scrollIntoViewIfNeeded()
   const grip=f.locator('.lmd-table-width-grip')
   const until=async(fn,msg)=>{const end=Date.now()+6000;do{if(await fn())return;await p.waitForTimeout(50)}while(Date.now()<end);throw Error(msg)}
   await until(async()=>{const r=await cell.boundingBox();const y=r.y+Math.min(r.height/2,30);await p.mouse.move(r.x+r.width-12,y);await p.mouse.move(r.x+r.width-2,y);return grip.isVisible()},'no table separator')
   const g=await grip.boundingBox(),origin=await cell.boundingBox(),target=170
   const at={x:g.x+g.width/2,y:g.y+g.height/2}
   await p.mouse.move(at.x,at.y);await p.mouse.down();await p.mouse.move(at.x+target-origin.width,at.y,{steps:8})
   await until(async()=>Math.abs((await cell.boundingBox()).width-target)<=2,'width drag to 170px')
   const live=await table('wysiwyg').evaluate(inspect,{tables:true})
   assert.equal(widthWrites.length,0,'metadata written during drag')
   const ack=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/table-widths'))
   await p.mouse.up();assert.equal((await ack).status(),200)
   for(const [label,result] of [['live',live],['released',await table('wysiwyg').evaluate(inspect,{tables:true})]]){
    assert.ok(result.score.header?.words>0&&result.score.cell?.words>0,'actual header and body paint '+label+' '+JSON.stringify(result))
    assert.ok(result.score.header?.wrappedWhole>0&&result.score.cell?.wrappedWhole>0,label+' both actual cell kinds need to move a whole word '+JSON.stringify(result.score))
    assert.equal(result.bad.length,0,label+' resized table '+JSON.stringify(result.bad))
    assert.equal(result.outside.length,0,label+' fitted table content')
    assert.ok(result.tables[0].header.every(x=>x==='normal')&&result.tables[0].body.every(x=>x==='normal'))
    assert.ok(Object.values(result.longs).some(x=>x.width>x.wide&&x.lines>1&&!x.overflow),label+' long cell fallback')
    local.push({label,score:result.score})
   }
   assert.equal(widthWrites.length,1);assert.deepEqual(writes,[],'layout must not save Markdown or draft')
   assert.equal(await readFile(file,'utf8'),raw);assert.equal((await stat(file,{bigint:true})).mtimeNs,mtime)
   await p.keyboard.press('Control+z')
   await until(async()=>await cell.evaluate(e=>getComputedStyle(e).whiteSpace)==='nowrap','undo resize')
   await p.keyboard.press('Control+y');await until(async()=>Math.abs((await cell.boundingBox()).width-target)<=2,'redo resize')
   for(const [mode,label] of [['ir','即时渲染'],['sv','分屏预览'],['reader','阅读模式'],['wysiwyg','所见即所得']]){
    if(mode==='reader'){await btn('更多').click();await p.getByRole('menuitemcheckbox',{name:label,exact:true}).click();await f.locator('html[data-reading=yes]').waitFor({state:'attached'})}
    else{if(await btn('退出阅读模式').isVisible())await btn('退出阅读模式').click();await btn(label).click();await f.locator('html[data-mode='+mode+']').waitFor({state:'attached'})}
    await ready()
    const t=table(mode)
    await until(async()=>Math.abs((await t.locator('th').first().boundingBox()).width-target)<=2,mode+' persisted column width')
    const sample=await t.evaluate(inspect,{tables:true})
    assert.equal(sample.bad.length,0,mode+' resized table '+JSON.stringify(sample.bad));assert.equal(sample.outside.length,0,mode+' fitted cell')
    assert.ok(sample.tables[0].header.every(x=>x==='normal')&&sample.tables[0].body.every(x=>x==='normal'))
    assert.ok(sample.score.header?.words>0&&sample.score.cell?.words>0,mode+' actual header and body paint')
    assert.equal(await readFile(file,'utf8'),raw);local.push({tableMode:mode,score:sample.score})
   }
   // Native edit then undo/redo and Ctrl+S, with byte-for-byte peer content
   // preserved. Rendered text wrapping must never enter the source.
   const body=frameRoot(f,'wysiwyg').locator('p').filter({hasText:first}).first()
   await body.click();await p.keyboard.press('Home');await p.keyboard.insertText('NewPrefix ')
   await p.keyboard.press('Control+z')
   await until(async()=>await body.textContent()===first,'undo content')
   await p.keyboard.press('Control+y');await until(async()=>await body.textContent()==='NewPrefix '+first,'redo content')
   await p.keyboard.press('Control+s');await until(async()=>(await readFile(file,'utf8'))==='NewPrefix '+raw,'saved original bytes except typed prefix')
   await p.reload();await ready();await frameRoot(f,'wysiwyg').locator('p').filter({hasText:'NewPrefix '+first}).first().waitFor()
   local.push({editSaveReopen:true})
   console.log('PASS owner real sidebar, actual Chrome 100/125/150% zoom, table live width+undo/redo, persisted file edit and source invariant',JSON.stringify(local))
  }finally{await ctx.close()}
 }finally{
  await service?.close();const checked=await realpath(tmp)
  assert.equal(path.dirname(checked).toLowerCase(),base.toLowerCase());assert.ok(path.basename(checked).startsWith('LocalMD-text-wrap-'))
  await rm(checked,{recursive:true,force:true,maxRetries:4})
 }
}
try{
 if(process.argv.includes('--owner-only')){
  await browser.close();await owner();assert.deepEqual(errors,[]);process.exitCode=0
 }else{
 await matrix()
 if(baseline){
  const fractured=records.filter(r=>(r.score.task?.brokenFit??0)+(r.score['fold-task']?.brokenFit??0)>0)
  assert.ok(fractured.length,'old task-word fracture was not reproduced')
  console.log('REPRODUCED baseline task fracture in',fractured.length,'of',records.length,'groups',JSON.stringify(fractured.slice(0,2).map(r=>({id:r.id,bad:r.bad}))))
 }else{
  // Aggregate witnesses ensure the test cannot "pass" by skipping a class of
  // nodes. On every view, ordinary tasks must actually cross whole-word
  // line boundaries at least once, with heading levels also observed.
  for(const mode of modes){
   const views=records.filter(r=>r.id.startsWith(mode+'/'))
   const categories=new Set(views.flatMap(r=>Object.keys(r.score)))
   const perClass=views.reduce((sum,r)=>sum+(r.score.task?.wrappedWhole??0)+(r.score['fold-task']?.wrappedWhole??0),0)
   assertResult(perClass>0,mode+' task exercised at genuine word boundary',perClass)
   for(const category of ['h1','h2','h3','h4','h5','h6','paragraph','ul','ol','nested-ul','task','quote','link','inline-code','fold'])assertResult(categories.has(category),mode+' actual '+category+' text coverage',[...categories])
  }
  if(failures.length)console.error(JSON.stringify(failures.slice(0,15),null,2))
  assert.deepEqual(failures,[],'real geometry defects; see recorded detail')
  await browser.close();await owner()
  console.log('PASS',records.length,'rendered wrapping configurations')
 }
 assert.deepEqual(errors,[])
 }
}finally{
 await browser.close()
 if(process.env.LOCALMD_TEXT_WRAP_EVIDENCE&&!process.argv.includes('--owner-only')){
  const out=process.env.LOCALMD_TEXT_WRAP_EVIDENCE;await mkdir(out,{recursive:true})
  await writeFile(path.join(out,baseline?'baseline.json':'candidate.json'),JSON.stringify({baseline,records,failures,errors},null,2))
 }
}
