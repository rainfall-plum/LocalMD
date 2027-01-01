// Exercise the built sandbox through native pointer input; use DOM ranges only to
// read actual glyph ink. A separate baseline build can be recorded without ever
// treating known baseline violations as passes.
import assert from 'node:assert/strict'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
const out=process.env.LOCALMD_LIST_STRIP_EVIDENCE,baseline=process.env.LOCALMD_RECORD_BASELINE==='1'
if(out)await mkdir(out,{recursive:true})
const html=await readFile(path.resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'))
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17681',report={baseline,chrome:browser.version(),editorSha:createHash('sha256').update(html).digest('hex'),cases:[],errors:[]}
const source=[
 '# 周报整理','本次只整理进度、核对记录，不改变原始笔记。',
 '- 核对当前文档 Plainfirst。\n- 请核对本周记录 Plainmid。\n- 保留原文 Plainlast。',
 '1. 核对计划 Orderfirst。\n2. 对照周报 Ordermid。\n3. 复核日期 Orderlast。',
 '- Parent 父级清单\n  - Childfirst 检查输入。\n  - Childmid 阅读 `localmd.yaml`，核对 **标题** 和[配置](https://example.test/)。\n  - Childlast 记录修改前的状态。',
 '- `lmd:toggle` 折叠标题\n  - Foldfirst 确认目录。\n  - Foldchild 核对折叠内的项目。\n  - Foldlast 记录结果。',
 '- [ ] 对照两周的数据 Taskopen。\n- [x] 核对现有索引 Taskdone。\n- [ ] 注明日期 Tasklast。',
 '- 父列表 Parenttask\n  - [ ] 核对项目 Nestedtask\n    - [x] 已整理 Subtask\n  - [ ] 记录观察 Sistertask',
 '- Longstart '+('逐段核对文字排版与前后边界，'.repeat(7))+'Longmid `options.width` '+('保留说明与编号，'.repeat(12))+'Longend。\n- 下一项 Neighbor。',
 '## 验收笔记',...Array.from({length:12},(_,i)=>'记录第 '+(i+1)+' 项测试观察。')
].join('\n\n')+'\n'
const profiles=[
 [1920,1080,'default','light',null,false],[1440,900,'notion','dark',70,false],[1366,768,'compact','light',null,true],
 [1280,770,'docs','dark',null,false],[1143,760,'relaxed','light',null,false],[780,470,'book','dark',null,true],
 [550,430,'draft','light',null,true],[390,700,'kai','dark',null,true]
]
function glyph(key){
 const root=document.querySelector('.vditor-wysiwyg > .vditor-reset')
 const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
 for(let n=walk.nextNode();n;n=walk.nextNode()){
  const i=n.data.indexOf(key);if(i<0)continue
  const r=document.createRange();r.setStart(n,i+1);r.setEnd(n,i+2)
  const q=r.getBoundingClientRect()
  if(q.width&&q.height)return {x:q.left+q.width*.5,y:q.top+q.height*.5}
 }
 throw Error('missing glyph '+key)
}
function observe(){
 const s=getSelection(),n=s?.focusNode,li=(n?.nodeType===1?n:n?.parentElement)?.closest('li')
 if(!li)return {error:'no real LI caret'}
 const area=li.closest('.vditor-reset'),el=document.querySelector('.vditor-wysiwyg>.vditor-panel--none[data-lmd-action-strip]'),bar=document.querySelector('.lmd-selection-toolbar:not([hidden])')
 const rect=r=>({left:r.left,right:r.right,top:r.top,bottom:r.bottom})
 const range=s.getRangeAt(0).cloneRange();range.collapse(false);const caret=range.getBoundingClientRect(),cy=(caret.top+caret.bottom)/2
 const walker=document.createTreeWalker(area,NodeFilter.SHOW_TEXT),row=[],others=[]
 for(let t=walker.nextNode();t;t=walker.nextNode()){
  if(!t.data.trim()||t.parentElement.closest('[contenteditable=false],[aria-hidden=true]'))continue
  const r=document.createRange();r.selectNodeContents(t)
  for(const b of r.getClientRects()){
   if(!b.width||!b.height)continue
   const obj=rect(b);others.push(obj)
   if(t.parentElement.closest('li')===li&&b.top<=cy+1&&b.bottom>=cy-1)row.push(obj)
  }
 }
 const visible=e=>e&&e.offsetWidth>0&&e.offsetHeight>0&&getComputedStyle(e).visibility==='visible'&&getComputedStyle(e).display!=='none'
 const panel=visible(el)?rect(el.getBoundingClientRect()):null,palette=visible(bar)?rect(bar.getBoundingClientRect()):null
 const coll=(a,b)=>Math.min(a.right,b.right)-Math.max(a.left,b.left)>.3&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>.3
 const controls=[...area.querySelectorAll('input[type=checkbox],button[aria-expanded]'),...document.querySelectorAll('#lmd-fold-controls .lmd-disclosure')].filter(visible).map(e=>rect(e.getBoundingClientRect()))
 const buttonRects=panel?[...el.querySelectorAll(':scope>button')].filter(visible).map(e=>{const r=e.getBoundingClientRect(),p=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);return {hit:e.contains(p),...rect(r)}}):[]
 const line=row.length?{left:Math.min(...row.map(x=>x.left)),right:Math.max(...row.map(x=>x.right)),top:Math.min(...row.map(x=>x.top)),bottom:Math.max(...row.map(x=>x.bottom))}:null
  const width=panel?panel.right-panel.left:0,height=panel?panel.bottom-panel.top:0
 const preferred=line?{left:line.right+12,right:line.right+12+width,top:cy-height/2,bottom:cy+height/2}:null
 const idealClear=preferred&&[...others,...controls].every(o=>!coll(preferred,{left:o.left-6,right:o.right+6,top:o.top-6,bottom:o.bottom+6}))
 const rail=document.querySelector('#lmd-outline-rail'),viewport=area.getBoundingClientRect()
 // Independent feasibility oracle for this small synthetic document only.
 // A hidden native element still has intrinsic geometry. Enumerate obstacle
 // boundary transitions (not arbitrary points) and report the nearest safe
 // FULL row anywhere on the visible right-hand side, never the left gutter.
 let hiddenWitness=null
 if(!panel&&el&&line){
  const ns=el.getBoundingClientRect(),w=ns.width,h=ns.height
  const left=Math.max(6,viewport.left+6,line.left),right=Math.min(innerWidth,viewport.right,visible(rail)?rail.getBoundingClientRect().left:Infinity)-6
  const top=Math.max(6,viewport.top+6),bottom=Math.min(innerHeight,viewport.bottom)-6
  const marks=[...area.querySelectorAll('li')].flatMap(i=>{
   const b=i.getBoundingClientRect(),list=i.parentElement?.getBoundingClientRect()
   return list&&list.left<b.left&&b.height?[{left:list.left,right:b.left,top:b.top,bottom:Math.min(b.bottom,b.top+parseFloat(getComputedStyle(i).lineHeight)||b.top+26)}]:[]
  })
  const obs=[...others,...controls,...marks]
  const xs=[...new Set([left,right-w,line.right+12,...obs.flatMap(r=>[r.right+6,r.left-w-6])])].filter(x=>x>=left&&x+w<=right)
  const ys=[...new Set([top,bottom-h,cy-h/2,...obs.flatMap(r=>[r.bottom+6,r.top-h-6])])].filter(y=>y>=top&&y+h<=bottom)
  const orderedYs=ys.sort((a,b)=>Math.abs(a+h/2-cy)-Math.abs(b+h/2-cy))
  for(const y of orderedYs){
   for(const x of xs.sort((a,b)=>b-a)){
    const b={left:x,right:x+w,top:y,bottom:y+h}
    if(obs.every(r=>!coll(b,{left:r.left-6,right:r.right+6,top:r.top-6,bottom:r.bottom+6}))){hiddenWitness={...b,verticalDistance:Math.abs(y+h/2-cy)};break}
   }
   if(hiddenWitness)break
  }
 }
 return {hiddenWitness,panel,palette,idealClear,place:el?.dataset.lmdPropertyPlace,kind:bar?.dataset.lmdPair,buttonRects,line,overs:panel?others.filter(b=>coll(panel,b)):[],controlHits:panel?controls.filter(b=>coll(panel,b)).length:0,li:rect(li.getBoundingClientRect()),selected:s.toString(),width:innerWidth,height:innerHeight,limit:Math.min(viewport.right,innerWidth,visible(rail)?rail.getBoundingClientRect().left:Infinity)-6,scroll:area.scrollTop,viewport:rect(viewport)}
}
const gaps=(a,b)=>({x:Math.max(a.left-b.right,b.left-a.right),y:Math.max(a.top-b.bottom,b.top-a.bottom)})
let pair=0,solo=0
try{
 for(const [width,height,density,theme,documentWidthPercent,fullWidth] of profiles){
  const p=await browser.newPage({viewport:{width,height}});p.setDefaultTimeout(3500)
  try{
   p.on('pageerror',e=>report.errors.push(String(e)))
   await p.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
   await p.goto(origin+'/')
   await p.evaluate(({source,appearance})=>{
    const iframe=document.createElement('iframe');iframe.setAttribute('sandbox','allow-scripts');iframe.src='/editor.html'
    const {port1,port2}=new MessageChannel(),q=window.Q={events:[],port:port1}
    port1.onmessage=({data})=>{q.events.push(data.type);if(data.type==='hello'){port1.postMessage(appearance);port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,allowMarkdownConversion:true,value:source,history:{domain:'strip',seq:1,editable:true,requestFloor:0}})}}
    iframe.onload=()=>iframe.contentWindow.postMessage({type:'connect',challenge:'strip'},'*',[port2])
    document.body.append(iframe)
   },{source,appearance:{type:'appearance',toolbar:'compact',theme,documentDensity:density,fullWidth,documentWidthPercent}})
   await p.waitForFunction(()=>window.Q.events.includes('ready'));const f=p.frames()[1],pane=f.locator('.vditor-wysiwyg>.vditor-reset:visible')
   await f.waitForFunction(d=>document.documentElement.dataset.documentDensity===d||d==='default'&&!document.documentElement.dataset.documentDensity,density)
   // On each theme/scale use a representative subset; the dense reference fixture
   // adds the full set of row positions and inline/nested structures.
   const keys=width===1143?['Plainfirst','Plainmid','Plainlast','Orderfirst','Ordermid','Orderlast','Childmid','Foldchild','Taskopen','Taskdone','Tasklast','Nestedtask','Subtask','Sistertask','Longstart','Longmid','Longend']:['Plainmid','Childlast','Taskdone','Longmid','Longend']
   const scenarios=[...keys.map(key=>({key,select:false})),...['Plainmid','Taskdone'].map(key=>({key,select:true}))]
   for(const {key,select} of scenarios){
    const tag=[width,density,key,select?'select':'caret'].join('-'),entry={tag,width,height,density,theme,key,select,problems:[]};report.cases.push(entry)
    try{
     await p.keyboard.press('Escape');await p.mouse.click(3,3)
     if(key==='Foldchild'){
      const fold=pane.locator('li[data-lmd-fold]').first(),btn=fold.locator('button[aria-expanded=false]').first()
      if(await btn.isVisible())await btn.click()
     }
     const target=pane.locator('li').filter({hasText:key}).last()
     await target.scrollIntoViewIfNeeded()
     const {x,y}=await f.evaluate(glyph,key)
     if(select)await p.mouse.dblclick(x,y);else await p.mouse.click(x,y)
     await p.waitForTimeout(270);const m=await f.evaluate(observe);Object.assign(entry,m)
     assert.ok(!m.error,m.error);assert.ok(m.line,'missing visible text line');assert.ok(m.panel,'no complete list strip; independently measured safe full rectangle: '+JSON.stringify(m.hiddenWitness))
     const b=m.panel,l=m.line
     assert.ok(b.left>=Math.max(0,m.viewport.left)+5.6&&b.right<=m.limit+.4&&b.top>=Math.max(0,m.viewport.top)+5.6&&b.bottom<=Math.min(m.height,m.viewport.bottom)-5.6,'outside pane/rail')
     assert.ok(m.buttonRects.length>=(key==='Subtask'?1:2)&&m.buttonRects.every(x=>x.hit),'unreachable native buttons')
     assert.ok(Math.max(...m.buttonRects.map(x=>x.top))-Math.min(...m.buttonRects.map(x=>x.top))<1,'wrapped native button row')
     assert.equal(m.controlHits,0,'overlaps a real checkbox/fold control')
     if(select){
      assert.equal(m.selected.trim(),key);assert.ok(m.palette,'no selection palette');const d=gaps(b,m.palette);assert.ok(d.x>=7.92||d.y>=7.92,'pair gap less than 8px');pair++
      if(m.kind==='row')assert.ok(Math.abs(b.top-m.palette.top)<.1,'visible top edges differ')
      if(m.kind==='stack')assert.ok(Math.abs(b.right-m.palette.right)<.1,'visible right edges differ')
     }else{
      assert.equal(m.selected,'');assert.equal(m.overs.length,0,'whole strip covers current/neighbor glyphs');solo++
      if(m.place==='beside')assert.ok(b.left>=l.right+5.9,'left-side fallback or coverage')
      if(m.idealClear&&!key.startsWith('Long')&&m.limit-l.right>=b.right-b.left+12.5){
       assert.equal(m.place,'beside','actual short row can fit complete strip to its right')
       assert.ok(b.left-l.right>=11.4&&b.left-l.right<=13,'follow actual text tail by ~12px, not whole LI')
      }
     }
    }catch(e){entry.problems.push(String(e.message).slice(0,420));console.log('CHECK',tag,entry.problems[0].split('\n')[0])}
    if(out&&(!select&&['above','below'].includes(entry.place)&&entry.panel||width===1143&&['Plainmid','Childmid','Foldchild','Taskdone','Longstart','Longmid','Longend'].includes(key)||width===550&&select||width===390&&key==='Longend'))await p.screenshot({path:path.join(out,tag+'.png'),animations:'disabled'})
   }
   assert.equal(await p.evaluate(()=>window.Q.events.filter(e=>e==='change').length),0,'positioning changed Markdown')
   if(width===1143&&!baseline){
    // The fold arrow is a real control in a separate overlay (not a child
    // of the editable LI). Check it through hit testing and a round trip.
    const child=pane.locator('li').filter({hasText:'Foldchild'}).last(),disclosure=f.locator('#lmd-fold-controls .lmd-disclosure').first()
    await child.scrollIntoViewIfNeeded();const point=await f.evaluate(glyph,'Foldchild');await p.mouse.dblclick(point.x,point.y)
    await f.locator('.lmd-selection-toolbar:not([hidden])').waitFor();await disclosure.waitFor()
    assert.equal(await disclosure.getAttribute('aria-expanded'),'true')
    const hit=await disclosure.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})
    assert.equal(hit,true,'fold disclosure must receive the click when both toolbars are open')
    await disclosure.click();await f.waitForFunction(()=>document.querySelector('#lmd-fold-controls .lmd-disclosure').getAttribute('aria-expanded')==='false');await child.waitFor({state:'hidden'})
    await disclosure.click();await child.waitFor({state:'visible'});assert.equal(await disclosure.getAttribute('aria-expanded'),'true')
    assert.equal(await p.evaluate(()=>window.Q.events.filter(e=>e==='change').length),0,'fold view change rewrote Markdown')
    report.foldRoundTrip={hit,collapsed:true,reopened:true,unchanged:true}
   }
   // Exercise the real translated controls on the temporary document, after
   // verifying that placement alone left the Markdown unchanged. The same
   // selected middle item is moved up, restored down, then removed.
   if(width===1143&&!baseline){
    const original=await pane.locator(':scope>ul').first().locator(':scope>li').allInnerTexts()
    assert.equal(original.length,3);assert.ok(original[1].includes('Plainmid'))
    report.nativeCommands=[]
    const actions=[['up',[original[1],original[0],original[2]]],['down',original],['remove',[original[0],original[2]]]]
    for(const [action,ordered] of actions){
     await p.keyboard.press('Escape');await p.mouse.click(3,3)
     await pane.locator('li').filter({hasText:'Plainmid'}).first().scrollIntoViewIfNeeded()
     const {x,y}=await f.evaluate(glyph,'Plainmid');await p.mouse.dblclick(x,y)
     const bar=f.locator('.lmd-selection-toolbar:not([hidden])');await bar.waitFor()
     const row=f.locator('.vditor-wysiwyg>[data-lmd-action-strip]:visible');const btn=row.locator('button[data-type='+action+']');await btn.waitFor()
     await p.waitForTimeout(270)
     const shift=await row.evaluate(el=>el.style.getPropertyValue('--lmd-pair-shift')),pairKind=await bar.getAttribute('data-lmd-pair')
     assert.ok(shift.trim().split(/\s+/).some(n=>Math.abs(parseFloat(n))>=.1),action+' fixture must actually apply joint translation ('+shift+')')
     await btn.click();await f.waitForFunction(expected=>{
      const first=document.querySelector('.vditor-wysiwyg>.vditor-reset>ul');return first&&JSON.stringify([...first.children].map(li=>li.innerText))===JSON.stringify(expected)
     },ordered,{timeout:2000})
     report.nativeCommands.push({action,shift,pairKind,exactOrder:true})
    }
   }
  }finally{await p.close()}
 }
}finally{
 await browser.close();report.summary={cases:report.cases.length,passed:report.cases.filter(x=>!x.problems.length).length,pair,solo,failed:report.cases.filter(x=>x.problems.length).map(x=>[x.tag,x.problems[0]])}
 if(out)await writeFile(path.join(out,'list-strip.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify(report.summary));assert.deepEqual(report.errors,[])
}
if(!baseline)assert.deepEqual(report.summary.failed,[])
