// Independent executable acceptance oracle. Synthetic fixtures only. One Chrome
// instance, sequential tests; no production notes or service. No DOM mutation
// or direct command injection: use mouse drags and trusted keyboard extension.
// For IR/SV when syntax glyphs shift, set the exact caret one character short
// then use an actual Shift+Arrow to complete it, and verify endpoints.
// Run after building: node tests/selection-rules-acceptance.browser.mjs
// Optional filters: LOCALMD_SELECTION_RULE_MODE, LOCALMD_SELECTION_RULE_CASE.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdtemp,mkdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import net from 'node:net'
import {chromium} from 'playwright'
const req=createRequire(resolve('package.json'))
const host='http://127.0.0.1:17681'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR??'dist/web','editor.html'))
const browser=await chromium.launch({channel:'chrome',headless:true})
const page=await browser.newPage({viewport:{width:1350,height:900}})
page.setDefaultTimeout(4000)
const report={build:createHash('sha256').update(html).digest('hex'),chrome:browser.version(),cases:[],errors:[]}
page.on('pageerror',e=>report.errors.push(e.message))
await page.route('**/*',r=>r.request().url()===host+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><style>*{margin:0}iframe{display:block;border:none;width:100vw;height:100vh}</style>'}):r.request().url()===host+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
await page.addInitScript(()=>{if(window===parent)return;let factory
 Object.defineProperty(window,'localLute',{configurable:true,get(){return factory},set(fn){factory=(...a)=>{const engine=fn(...a);window.testLute=engine;return engine}}})
})
await page.goto(host)
const modes=['wysiwyg','ir','sv']
const bar='.lmd-selection-toolbar'
const selector=k=>k==='clear'||['fold','ordered','bullet'].includes(k)?'[data-quick-convert='+k+']':k==='inline-code'?'[data-convert=inline]':'[data-format='+k+']'
const keys={bold:'Control+b',italic:'Control+i',strike:'Control+d'}
const top=k=>'.vditor-toolbar [data-type="'+k+'"]'
const button=(env,k,via='float')=>env.f.locator(via==='top'?top(k):bar+' '+selector(k)).first()
const state=()=>page.evaluate(()=>({md:F.md,changes:[...F.changes]}))
const waitMd=md=>page.waitForFunction(expected=>F.md===expected,md,{timeout:3500})
const withBounds=src=>'Before\n\n'+src+'\n\nAfter'
const table='| A | B |\n| --- | --- |\n'
let id=0
async function mount(mode,md,{allow=true}={}){
 await page.evaluate(({mode,md,allow,id})=>{
  window.F?.port.close();document.querySelector('iframe')?.remove()
  const iframe=document.createElement('iframe');iframe.src='/editor.html';iframe.sandbox='allow-scripts'
  const {port1,port2}=new MessageChannel(),f=window.F={port:port1,md,changes:[],ready:false}
  port1.onmessage=({data})=>{
   if(data.type==='hello'){port1.postMessage({type:'appearance',toolbar:'full',theme:'light'});port1.postMessage({type:'state',mode,value:md,allowMarkdownConversion:allow,readOnly:false,history:{domain:'acceptance-'+id,seq:1,editable:true,requestFloor:0}})}
   else if(data.type==='ready'){port1.postMessage({type:'autoContextPanel',enabled:true});port1.postMessage({type:'selectionToolbar',enabled:true});f.ready=true}
   else if(data.type==='change'){f.md=data.value;f.changes.push(data.value)}
  }
  iframe.onload=()=>iframe.contentWindow.postMessage({type:'connect',challenge:'acceptance-'+id},'*',[port2])
  document.body.append(iframe)
 },{mode,md,allow,id:++id})
 await page.waitForFunction(()=>F.ready)
 const f=page.frames()[1],pane=f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible')
 await pane.waitFor()
 await f.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
 return {f,pane,mode,page}
}
function readSelection(el){
 if(el instanceof HTMLTextAreaElement)return {text:el.value.slice(el.selectionStart,el.selectionEnd),back:el.selectionDirection==='backward',collapsed:el.selectionStart===el.selectionEnd}
 const s=getSelection();if(!s?.rangeCount)return {text:'',back:false,collapsed:true}
 const r=s.getRangeAt(0),c=r.cloneContents()
 c.querySelectorAll('span[data-type="backslash"] > span:first-child').forEach(n=>{if(n.textContent===String.fromCharCode(92))n.remove()})
 c.querySelectorAll('.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type=html-inline],[contenteditable=false]').forEach(n=>n.remove())
 return {text:(c.textContent??'').replace(/[\u200b\r\n]/g,''),back:!s.isCollapsed&&s.anchorNode===r.endContainer&&s.anchorOffset===r.endOffset,collapsed:s.isCollapsed}
}
async function select(env,c){
 const {pane,mode,page:p}=env
 const {first='Alpha',last=first,a=1,z=4,back=false,selected}=c
 const wanted=selected??(first===last?first.slice(a,z):first.slice(a)+last.slice(0,z))
 // Mount the observer before the gesture. Only first-frame smoke checks use it.
 if(c.nativeSmoke)await pane.evaluate(el=>{window.acceptanceFrames=[];el.addEventListener('pointerup',()=>{
   let n=0;const tick=()=>{const e=document.querySelector('.lmd-selection-toolbar');window.acceptanceFrames.push({visible:!!e&&e.getBoundingClientRect().width>0&&getComputedStyle(e).visibility==='visible'&&!e.hidden});if(++n<10)requestAnimationFrame(tick)};requestAnimationFrame(tick)
 },{once:true,capture:true})})
 if(mode!=='sv'){
  const points=()=>pane.evaluate((el,{first,last,a,z})=>{
   const find=(word,offset,end)=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let found
    for(let n;n=w.nextNode();){if(n.parentElement.closest('.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[contenteditable=false]'))continue
     const index=n.data.indexOf(word);if(index<0)continue
     const range=new Range();range.setStart(n,index+offset-(end?1:0));range.setEnd(n,index+offset+(end?0:1));const r=range.getBoundingClientRect()
     if(r.width){found=[end?r.right-.15:r.left+.15,(r.top+r.bottom)/2];if(!end)break}}
    if(!found)throw Error('missing visible endpoint: '+word);return found}
   return [find(first,a,false),find(last,z,true)]
  },{first,last,a,z})
  const xy=await points()
  const frameBox=await p.locator('iframe').first().boundingBox()
  const abs=q=>[q[0]+frameBox.x,q[1]+frameBox.y]
  await p.mouse.move(...abs(xy[back?1:0]));await p.mouse.down()
  const xy2=mode==='ir'?await points():xy
  await p.mouse.move(...abs(xy2[back?0:1]),{steps:6});await p.mouse.up()
 }
 const good=s=>!s.collapsed&&s.back===back&&(mode==='sv'?(first===last?s.text===wanted:s.text.startsWith(first.slice(a))&&s.text.endsWith(last.slice(0,z))):s.text===wanted||mode==='wysiwyg'&&wanted.includes('CODEONLY')&&s.text===wanted.replace('CODEONLY','CODEONLYCODEONLY')||mode==='ir'&&wanted.includes('CODEONLY')&&s.text===wanted.replace('CODEONLY','~~~CODEONLY~~~'))
 let s=await pane.evaluate(readSelection),gesture='mouse'
 if(mode==='sv'||!good(s)){
  gesture='keyboard-extension'
  await pane.focus()
  await pane.evaluate((el,{first,last,a,z,back})=>{
   if(el instanceof HTMLTextAreaElement){
    const left=el.value.indexOf(first)+a,right=el.value.lastIndexOf(last)+z
    el.setSelectionRange(left+(back?1:0),right-(back?0:1),back?'backward':'forward')
   }else{
    const find=(word,end)=>{const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let found
     for(let n;n=walk.nextNode();){if(n.parentElement.closest('.vditor-ir__marker,[contenteditable=false],[data-lmd-fold-token],[data-lmd-fold-view-id]'))continue
      const i=n.data.indexOf(word);if(i>=0){found=[n,i];if(!end)break}}
     if(!found)throw Error('missing keyboard endpoint: '+word);return found}
    const [left,i]=find(first,false),[right,j]=find(last,true),sel=getSelection()
    if(back)sel.setBaseAndExtent(right,j+z,left,i+a+1);else sel.setBaseAndExtent(left,i+a,right,j+z-1)
   }
  },{first,last,a,z,back})
  await p.keyboard.press(back?'Shift+ArrowLeft':'Shift+ArrowRight')
  s=await pane.evaluate(readSelection)
 }
 assert.ok(good(s),'trusted range mismatch '+JSON.stringify({wanted,received:s,mode,gesture}))
 return {s,gesture}
}
async function enabled(e){
 if(!await e.count()||!await e.isVisible())return false
 return e.evaluate(e=>{
  if(e.disabled||e.getAttribute('aria-disabled')==='true'||e.dataset.lmdRangeMark==='disabled')return false
  if(e.dataset.lmdRangeMark==='enabled'){
   const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)
   return e.getAttribute('aria-disabled')==='false'&&getComputedStyle(e).pointerEvents!=='none'&&!!hit&&(hit===e||e.contains(hit))
  }
  return !e.classList.contains('vditor-menu--disabled')&&getComputedStyle(e).pointerEvents!=='none'
 })
}
const snapshot=env=>env.pane.evaluate((e,mode)=>{
 if(mode==='sv')return e.value
 const lute=window.testLute;return lute[mode==='ir'?'VditorIRDOM2Md':'VditorDOM2Md'](e.innerHTML)
},env.mode)
async function invoke(env,k,via){
 if(via==='key'){assert.ok(keys[k]);await env.page.keyboard.press(keys[k])}
 else await button(env,k,via).click()
}
const partial=(id,src,expected,more={})=>({id,src,expected,...more})
const strikeSample="写出 `$name`、`${name}` 和 `$(printf 'ok')`。确认代码内容准确。",strikeVisible="写出 $name、${name} 和 $(printf 'ok')。确认代码内容准确。",strikeLast="确认代码内容准确。"
const wholeCodeMark=marker=>marker+'写出'+marker+' '+marker+'`$name`、`${name}`'+marker+' '+marker+'和'+marker+' '+marker+"`$(printf 'ok')`。确认代码内容准确。"+marker
const escapeSlash=String.fromCharCode(92),escapeTick=String.fromCharCode(96)
const escapedInline=escapeTick+'today='+escapeSlash+escapeTick+'date +%F'+escapeSlash+escapeTick+' tail'
const escapedVisible='today='+escapeSlash+'date +%F'+escapeTick+' tail'
const escapeRows=['Alpha',escapedInline,'Bravo']
const cases=[
 partial('proof-open-managed-outside-word','<!-- localmd:toc:start -->\n\nAlpha\n\n<!-- localmd:toc:end -->\n\nBravo','<!-- localmd:toc:start -->\n\nAlpha\n\n<!-- localmd:toc:end -->\n\n**Bravo**',{first:'Bravo',a:0,z:5,via:'key'}),

 partial('proof-open-literal-fold-word','Alpha `lmd:toggle` Bravo','**Alpha** `lmd:toggle` Bravo',{first:'Alpha',a:0,z:5,via:'key'}),

 partial('proof-open-soft-paragraph-bold','Alpha\nBeta\n\nBravo','A**lpha**\n**Beta**\n\n**Brav**o',{last:'Bravo',selected:'lphaBetaBrav',back:true,repeat:true}),
 partial('proof-open-soft-quote-italic','> Alpha\n> Beta\n\nBravo','> A*lpha*\n> *Beta*\n\n*Brav*o',{cmd:'italic',last:'Bravo',selected:'lphaBetaBrav',via:'top',repeat:true}),
 partial('proof-open-soft-paragraph-strike','Alpha\nBeta\n\nBravo','A~~lpha~~\n~~Beta~~\n\n~~Brav~~o',{cmd:'strike',last:'Bravo',selected:'lphaBetaBrav',via:'key',back:true,repeat:true}),

 partial('proof-open-partial-clear-continuation','- **Alpha**\n  Beta\n- Bravo','- **A**lpha\n  Beta\n- Bravo',{cmd:'clear',first:'Alpha',last:'Beta',a:1,z:2,selected:'lphaBe',back:true}),
 partial('proof-open-partial-clear-escape','- **Alpha** \\*\n- Bravo','- **A**lpha \\*\n- Bravo',{cmd:'clear',last:'Bravo',a:1,z:4,selected:'lpha *Brav',back:true}),

 partial('proof-open-task-clear','- [ ] Alpha','Alpha',{cmd:'clear',a:0,z:5,back:true,checkSelection:'Alpha'}),
 partial('proof-open-task-clear-checked','- [X] Alpha','Alpha',{cmd:'clear',a:0,z:5,checkSelection:'Alpha'}),
 partial('proof-open-task-clear-marked','- [ ] **Alpha**','Alpha',{cmd:'clear',a:0,z:5,back:true,checkSelection:'Alpha'}),
 partial('proof-open-task-clear-parent','- [ ] Alpha\n  - Beta\n- [ ] Tail','Alpha\n\n- Beta\n\n- [ ] Tail',{cmd:'clear',a:0,z:5,checkSelection:'Alpha'}),
 partial('proof-open-task-mixed-parent-unproved','- [ ] Alpha\n  - Beta\n- Tail',null,{cmd:'clear',a:0,z:5,invalid:true,via:'float'}),
 partial('proof-open-task-partial-clear','- [ ] Alpha','- [ ] Alpha',{cmd:'clear',a:1,z:4,noop:true}),

 // AST proof-opening regressions (synthetic; exact Markdown + undo).
 partial('proof-open-list-title-sibling','- [Keep](note.md "title")\n- Alpha\n- Bravo','- [Keep](note.md "title")\n- **Alpha**\n- **Bravo**',{last:'Bravo',a:0,z:5,selected:'AlphaBravo',back:true,repeat:true}),
 partial('proof-open-list-title-sibling-italic','- Alpha\n- Bravo\n- [Keep](note.md "title")','- *Alpha*\n- *Bravo*\n- [Keep](note.md "title")',{cmd:'italic',last:'Bravo',a:0,z:5,selected:'AlphaBravo',via:'top',repeat:true}),
 partial('proof-open-table-code-sibling','| `Keep` | H |\n| --- | --- |\n| Alpha | Bravo |','| `Keep` | H |\n| --- | --- |\n| **Alpha** | **Bravo** |',{last:'Bravo',a:0,z:5,selected:'AlphaBravo',back:true,repeat:true}),
 partial('proof-open-continuation-table','- Alpha\n  Beta\n\n| H |\n|---|\n| Bravo |','- **Alpha**\n  **Beta**\n\n| **H** |\n|---|\n| **Bravo** |',{last:'Bravo',a:0,z:5,selected:'AlphaBetaHBravo',back:true,repeat:true}),
 partial('proof-open-managed-word-protection','<!-- localmd:toc:start -->\n\nAlpha\n\n<!-- localmd:toc:end -->\n\nTail',null,{first:'Alpha',a:0,z:5,invalid:true,via:'key'}),

 ...['bold','italic','strike'].map((cmd,i)=>{
  const marker=['**','*','~~'][i]
  return partial('escaped-inline-'+cmd,escapeRows.map(x=>'- '+x).join('\n'),
   escapeRows.map(x=>'- '+marker+x+marker).join('\n'),
   {cmd,first:'Alpha',last:'Bravo',a:0,z:5,selected:'Alpha'+escapedVisible+'Bravo',via:['float','top','key'][i],back:i===1,repeat:true})
 }),
 partial('strike-code-follow-bold',strikeSample,'~~'+strikeSample+'~~',{cmd:'strike',first:'写出',last:strikeLast,a:0,z:strikeLast.length,selected:strikeVisible,followMark:'bold',followPlain:wholeCodeMark("__"),strikeVisual:true}),
 partial('strike-code-follow-italic',strikeSample,'~~'+strikeSample+'~~',{cmd:'strike',first:'写出',last:strikeLast,a:0,z:strikeLast.length,selected:strikeVisible,back:true,followMark:'italic',followPlain:wholeCodeMark("_"),strikeVisual:true}),
 partial('strike-code-sentence',strikeSample,'~~'+strikeSample+'~~',{cmd:'strike',first:'写出',last:strikeLast,a:0,z:strikeLast.length,selected:strikeVisible,repeat:true,strikeVisual:true}),
 partial('strike-code-sentence-reverse',strikeSample,'~~'+strikeSample+'~~',{cmd:'strike',first:'写出',last:strikeLast,a:0,z:strikeLast.length,selected:strikeVisible,back:true,via:'top',repeat:true,strikeVisual:true}),
 partial('strike-whole-code','Alpha `CODEONLY` Bravo','Alpha ~~`CODEONLY`~~ Bravo',{cmd:'strike',first:'CODEONLY',a:0,z:8,repeat:true,via:'key',strikeVisual:true}),
 partial('strike-part-code','Alpha `CODEONLY` Bravo','Alpha `CODEONLY` ~~Brav~~o',{cmd:'strike',first:'CODEONLY',last:'Bravo',a:3,z:4,selected:'EONLY Brav',back:true}),
 partial('strike-code-heading-skip','## Alpha\n\nText `CODEONLY` Bravo','## Alpha\n\n~~Text `CODEONLY` Brav~~o',{cmd:'strike',last:'Bravo',a:1,z:4,selected:'lphaText CODEONLY Brav'}),
 partial('strike-code-clear','~~'+strikeSample+'~~',strikeSample,{cmd:'clear',first:'写出',last:strikeLast,a:0,z:strikeLast.length,selected:strikeVisible}),
 partial('bold-whole-code','Alpha `CODEONLY` Bravo','Alpha **`CODEONLY`** Bravo',{cmd:'bold',first:'CODEONLY',a:0,z:8,repeat:true}),
 partial('italic-whole-code','Alpha `CODEONLY` Bravo','Alpha *`CODEONLY`* Bravo',{cmd:'italic',first:'CODEONLY',a:0,z:8,repeat:true,via:'key',back:true}),
 partial('bold-cross-code','Alpha `CODEONLY`\n\nBravo','A**lpha `CODEONLY`**\n\n**Brav**o',{cmd:'bold',last:'Bravo',selected:'lpha CODEONLYBrav',via:'top'}),
 partial('italic-part-code','Alpha `CODEONLY` Bravo','Alpha `CODEONLY` *Brav*o',{cmd:'italic',first:'CODEONLY',last:'Bravo',a:3,z:4,selected:'EONLY Brav',back:true}),
 partial('bold-part-code-only','Alpha `CODEONLY` Bravo',null,{cmd:'bold',first:'CODEONLY',a:1,z:5,invalid:true,via:'key'}),
 partial('italic-part-code-only','Alpha `CODEONLY` Bravo',null,{cmd:'italic',first:'CODEONLY',a:1,z:5,invalid:true,via:'key'}),
 partial('clear-bold-code','Alpha **`CODEONLY`** Bravo','Alpha `CODEONLY` Bravo',{cmd:'clear',first:'CODEONLY',a:0,z:8}),
 partial('strike-part-code-only','Alpha `CODEONLY` Bravo',null,{cmd:'strike',first:'CODEONLY',a:1,z:5,invalid:true,via:'key'}),
 partial('plain-native','Alpha and Bravo','A**lph**a and Bravo',{nativeSmoke:true}),
 partial('nbsp-local','Alpha\u00a0and Bravo','A**lph**a\u00a0and Bravo'),
 partial('nbsp-unrelated','Alpha and Bravo\n\nUnrelated\u00a0words','A**lph**a and Bravo\n\nUnrelated\u00a0words'),
 partial('nbsp-gap','Alpha\u00a0and Bravo\n\n\nUntouched','A**lph**a\u00a0and Bravo\n\n\nUntouched'),
 partial('gap-cross','Alpha\n\n\nBravo','A**lpha**\n\n\n**Brav**o',{last:'Bravo',selected:'lphaBrav',back:true,via:'top'}),
 partial('partial-bold','**Alpha** and Bravo','**A**lph**a** and Bravo'),
 partial('partial-italic','*Alpha* and Bravo','*A*lph*a* and Bravo',{cmd:'italic',via:'key'}),
 partial('partial-strike','~~Alpha~~ and Bravo','~~A~~lph~~a~~ and Bravo',{cmd:'strike'}),
 partial('mixed-bold','**Alpha** and Bravo','**Alpha and Brav**o',{last:'Bravo',selected:'lpha and Brav'}),
 partial('same-cell',table+'| Alpha and Bravo | End |',table+'| A**lph**a and Bravo | End |'),
 partial('cross-heading','## Alpha\n\nBravo','## Alpha\n\n**Brav**o',{last:'Bravo',selected:'lphaBrav',via:'top'}),
 partial('cross-fence-skip','Alpha\n\n~~~txt\nCODEONLY\n~~~\n\nBravo','A**lpha**\n\n~~~txt\nCODEONLY\n~~~\n\n**Brav**o',{last:'Bravo',selected:'lphaCODEONLYBrav'}),
 partial('cross-fence-clear','**Alpha**\n\n~~~txt\nCODEONLY\n~~~\n\n*Bravo*','**A**lpha\n\n~~~txt\nCODEONLY\n~~~\n\nBrav*o*',{cmd:'clear',last:'Bravo',selected:'lphaCODEONLYBrav'}),
 partial('cross-fence-clear-noop','Alpha\n\n~~~txt\nCODEONLY\n~~~\n\nBravo','Alpha\n\n~~~txt\nCODEONLY\n~~~\n\nBravo',{cmd:'clear',last:'Bravo',selected:'lphaCODEONLYBrav',noop:true}),
 partial('cross-code-skip','Alpha `CODEONLY` Bravo','A**lpha `CODEONLY` Brav**o',{last:'Bravo',selected:'lpha CODEONLY Brav'}),
 partial('cross-link-label','Alpha [Middle](note.md) Bravo','A**lpha** [**Middle**](note.md) **Brav**o',{last:'Bravo',selected:'lpha Middle Brav'}),
 partial('clear-partial','**Alpha** and Bravo','**A**lph**a** and Bravo',{cmd:'clear'}),
 partial('clear-plain-noop','Alpha and Bravo','Alpha and Bravo',{cmd:'clear',noop:true}),
 partial('clear-mixed','**Alpha** and *Bravo*','**A**lpha and Brav*o*',{cmd:'clear',last:'Bravo',selected:'lpha and Brav'}),
 partial('clear-link','[Alpha](note.md) and Bravo','[A](note.md)lph[a](note.md) and Bravo',{cmd:'clear'}),
 partial('clear-whole-link','[Alpha](note.md) and Bravo','Alpha and Bravo',{cmd:'clear',a:0,z:5}),
 partial('clear-full-row','- Alpha\n- Bravo','Alpha\n\n- Bravo',{cmd:'clear',a:0,z:5}),
 partial('clear-parent-promote','- Alpha\n  - Beta\n  - Gamma\n- Tail','Alpha\n\n- Beta\n- Gamma\n- Tail',{cmd:'clear',a:0,z:5}),
 partial('ordered-partial-row','- Alpha\n- Bravo','1. Alpha\n\n- Bravo',{cmd:'ordered'}),
 partial('bullet-partial-paragraph','Alpha and Bravo','- Alpha and Bravo',{cmd:'bullet'}),
 partial('ordered-parent','- Alpha\n  - Beta\n  - Gamma\n- Tail','1. Alpha\n   - Beta\n   - Gamma\n\n- Tail',{cmd:'ordered'}),
 partial('list-skip-heading','Alpha\n\n## KEEPHEAD\n\nBravo','- Alpha\n\n## KEEPHEAD\n\n- Bravo',{cmd:'bullet',last:'Bravo',selected:'lphaKEEPHEADBrav'}),
 partial('list-skip-table','Alpha\n\n'+table+'| Keep | Row |\n\nBravo','- Alpha\n\n'+table+'| Keep | Row |\n\n- Bravo',{cmd:'bullet',last:'Bravo',selected:'lphaABKeepRowBrav'}),
 partial('list-skip-fence','Alpha\n\n~~~txt\nCODEONLY\n~~~\n\nBravo','- Alpha\n\n~~~txt\nCODEONLY\n~~~\n\n- Bravo',{cmd:'bullet',last:'Bravo',selected:'lphaCODEONLYBrav'}),
 partial('fold-partial-rows','- Alpha\n- Bravo\n- Tail','- `lmd:toggle` \u6298\u53e0\u6807\u9898\n  - Alpha\n  - Bravo\n- Tail',{cmd:'fold',last:'Bravo',selected:'lphaBrav'}),
 partial('fold-parent','- Alpha\n  - Beta\n  - Gamma\n- Tail','- `lmd:toggle` \u6298\u53e0\u6807\u9898\n  - Alpha\n    - Beta\n    - Gamma\n- Tail',{cmd:'fold'}),
 partial('invalid-code-only','Alpha\n\n```txt\nCODEONLY\n```\n\nBravo',null,{first:'CODEONLY',a:1,z:5,invalid:true,via:'key'}),
]
async function run(mode,c){
 const md=withBounds(c.src),expected=c.expected===null?null:withBounds(c.expected),cmd=c.cmd??'bold',via=c.via??'float'
 const env=await mount(mode,md)
 const obs={mode,id:c.id,cmd,via};report.cases.push(obs)
 try{
  const selection=await select(env,c);obs.selection=selection.s;obs.gesture=selection.gesture
  const menu=env.f.locator(bar+':visible:not([aria-busy=true])')
  if(!c.invalid){
   await menu.waitFor()
   const actions=await menu.evaluate(e=>[...e.querySelectorAll('button[data-format],button[data-quick-convert],button[data-convert],button[data-clipboard]')].map(b=>b.dataset.format?'format:'+b.dataset.format:b.dataset.quickConvert?'quick:'+b.dataset.quickConvert:b.dataset.convert?'convert:'+b.dataset.convert:'clipboard:'+b.dataset.clipboard))
   obs.actionIdentities=actions
   assert.equal(actions.length,10,'settled action grid must contain exactly ten controls')
   assert.equal(new Set(actions).size,10,'settled action grid contains duplicate controls')
  }
  else await env.f.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
  const original=await snapshot(env)
  assert.deepEqual(await state(),{md,changes:[]},'selection must not publish')
  obs.availability={}
  for(const k of ['bold','italic','strike','clear','link','inline-code','fold','ordered','bullet'])obs.availability[k]=await enabled(button(env,k))
  obs.topMarks={};for(const k of ['bold','italic','strike'])obs.topMarks[k]=await enabled(button(env,k,'top'))
  if(c.nativeSmoke&&mode==='wysiwyg'&&selection.gesture==='mouse'){
   await env.f.waitForFunction(()=>window.acceptanceFrames?.length===10)
   obs.firstPaint=await env.f.evaluate(()=>window.acceptanceFrames.findIndex(x=>x.visible))
   assert.ok(obs.firstPaint>=0,'native selection toolbar never appeared during first ten samples') // exact comparison uses established selection-first-paint.browser.mjs oracle
  }
  if(c.invalid){
   assert.equal(obs.availability[cmd],false,'unsafe command advertised')
   if(via==='float'){const box=await button(env,cmd,via).boundingBox();assert.ok(box,'disabled button has no hit target');await page.mouse.click(box.x+box.width/2,box.y+box.height/2)}
   else await invoke(env,cmd,via)
   await page.waitForTimeout(300)
   assert.deepEqual(await state(),{md,changes:[]},'invalid write')
   assert.equal(await snapshot(env),original,'invalid command changed view')
   obs.result='rejected';return
  }
  assert.ok(obs.availability[cmd],'required command unavailable')
  if(via==='top')assert.ok(await enabled(button(env,cmd,via)),'top/range command disagrees')
  await invoke(env,cmd,via)
  if(c.noop){
   await page.waitForTimeout(300);assert.deepEqual(await state(),{md,changes:[]},'no-op created write')
   await page.keyboard.press('Control+z');await page.waitForTimeout(300)
   assert.deepEqual(await state(),{md,changes:[]},'no-op created history')
   obs.result='noop';return
  }
  await waitMd(expected)
  obs.resultMd=(await state()).md
  assert.equal(obs.resultMd,expected,'exact source golden')
  const afterSelection=await env.pane.evaluate(readSelection)
  obs.afterSelection=afterSelection
  if(keys[cmd])assert.equal(afterSelection.back,selection.s.back,'direction drift')
   if(c.checkSelection){assert.equal(afterSelection.text,c.checkSelection,'restored visible task label');assert.equal(afterSelection.back,selection.s.back,'restored task direction')}
  if(mode!=='sv'&&['bold-whole-code','italic-whole-code','bold-cross-code','cross-code-skip'].includes(c.id)){
   const style=await env.pane.evaluate(e=>{const code=[...e.querySelectorAll('code')].find(n=>n.textContent?.includes('CODEONLY'));if(!code)return null;const css=getComputedStyle(code);return {weight:css.fontWeight,style:css.fontStyle,literal:code.textContent.replace(/\u200b/g,'')}})
   assert.ok(style,'missing rendered inline code');assert.equal(style.literal,'CODEONLY');assert.ok(cmd==='bold'?Number(style.weight)>=600:style.style==='italic'||style.style==='oblique','actual code glyphs must inherit the chosen outer mark: '+JSON.stringify(style));obs.codeStyle=style
  }
  if(c.strikeVisual&&mode!=='sv'){
   const visual=await env.pane.evaluate(el=>[...el.querySelectorAll('code')].filter(n=>n.textContent?.includes('CODEONLY')||n.textContent?.includes('$name')||n.textContent?.includes('${name}')||n.textContent?.includes('printf')).map(n=>{
    const mark=n.closest('del,s,strike')
    return {literal:n.textContent,marked:!!mark,decoration:mark&&getComputedStyle(mark).textDecorationLine,display:getComputedStyle(n).display}
   }))
   obs.strikeVisual=visual
   assert.equal(visual.length,c.id.includes('sentence')||c.followMark?3:1,'missing code atom in rendered result')
   assert.ok(visual.every(v=>v.marked&&v.decoration.includes('line-through')),'code must be rendered inside outer visual strike')
   if(mode==='wysiwyg'&&c.id==='strike-code-sentence'&&process.env.LOCALMD_STRIKE_SCREENSHOT){await menu.waitFor();assert.ok(await enabled(button(env,'bold'))&&await enabled(button(env,'italic')),'B/I must remain enabled after strike');await env.pane.screenshot({path:process.env.LOCALMD_STRIKE_SCREENSHOT})}
  }
  if(c.followMark){
   const mark=c.followMark,combined=withBounds('~~'+c.followPlain+'~~'),unstruck=withBounds(c.followPlain)
   // The exact SAME selection must allow the next mark once capability
   // analysis is settled; no manual deselect/reselect before the first click.
   await menu.waitFor()
   assert.ok(await enabled(button(env,mark)),mark+' unavailable after outer strike')
   assert.ok(await enabled(button(env,mark,'top')),mark+' upper entry disagrees after strike')
   await invoke(env,mark,'float');await waitMd(combined)
   assert.equal((await env.pane.evaluate(readSelection)).back,selection.s.back)
   if(mode!=='sv'){
    const codes=await env.pane.evaluate(e=>[...e.querySelectorAll('code')].filter(n=>n.textContent?.includes('$name')||n.textContent?.includes('${name}')||n.textContent?.includes('printf')).map(n=>({struck:!!n.closest('del,s,strike'),ordinaryMarked:!!n.closest('b,strong,i,em')})))
    assert.equal(codes.length,3);assert.ok(codes.every(x=>x.struck&&x.ordinaryMarked),'code atom should retain strike and gain outer emphasis')
   }
   await menu.waitFor()
   assert.equal(await button(env,mark).getAttribute('aria-pressed'),'true',mark+' active state missing')
   await invoke(env,mark,'float');await waitMd(expected)
   await page.keyboard.press('Control+z');await waitMd(combined)
   await page.keyboard.press('Control+z');await waitMd(expected)
   await page.keyboard.press('Control+y');await waitMd(combined)
   await page.keyboard.press('Control+y');await waitMd(expected)
   // Undo the repeat, then remove only strike from the B/I result.
   await page.keyboard.press('Control+z');await waitMd(combined)
   await select(env,c);await menu.waitFor()
   assert.ok(await enabled(button(env,'strike')),'outer strike removal unavailable')
   await invoke(env,'strike','float');await waitMd(unstruck)
   await page.keyboard.press('Control+z');await waitMd(combined)
   await page.keyboard.press('Control+y');await waitMd(unstruck)
   obs.followMark=mark;obs.followHistory='exact mark toggle and strike removal';obs.followResult=unstruck
  }else if(c.repeat){
   await menu.waitFor();assert.equal(await button(env,cmd).getAttribute('aria-pressed'),'true','whole code atom should count as active')
   await invoke(env,cmd,via);await waitMd(md)
   assert.equal((await env.pane.evaluate(readSelection)).back,selection.s.back,'repeat direction drift')
   await page.keyboard.press('Control+z');await waitMd(expected)
   await page.keyboard.press('Control+z');await waitMd(md)
   await page.keyboard.press('Control+y');await waitMd(expected)
   await page.keyboard.press('Control+y');await waitMd(md)
   obs.repeatHistory='exact twice'
  }else{
   await page.keyboard.press('Control+z');await waitMd(md)
   await page.keyboard.press('Control+y');await waitMd(expected)
   obs.history='exact'
  }
  const reopened=await mount(mode,expected)
  assert.ok(!await reopened.f.locator('#guard').isVisible(),'reopening result blocked')
  assert.deepEqual(await state(),{md:expected,changes:[]},'reopening wrote source')
  obs.result='exact'
 }catch(e){obs.error=String(e);obs.state=await state()}
 finally{console.log(JSON.stringify(obs))}
}
// True on-disk persistence, separately from the opaque fixture. Real app,
// loopback ephemeral port, temporary configuration and BOM/CRLF document.
async function persist(mode){
 const obs={mode,id:'disk-nbsp-gap'};report.cases.push(obs)
 let service,ctx
 const bytes=md=>Buffer.from('\ufeff'+md.replaceAll('\n','\r\n'),'utf8')
 const md='Alpha\u00a0and Bravo\n\n\nUnrelated\u00a0words\n',want='A**lph**a\u00a0and Bravo\n\n\nUnrelated\u00a0words\n'
 try{
  const {parse,stringify}=req('yaml')
  const {createServer}=await import(pathToFileURL(resolve('dist/server/server.js')))
  const {loadConfig}=await import(pathToFileURL(resolve('dist/server/config.js')))
  const base=await mkdtemp(join(process.env.TEMP,'localmd-selection-rules-')),notes=join(base,'docs')
  await mkdir(notes);const entry=join(notes,'isolated.md');await writeFile(entry,bytes(md))
  const cfg=parse(await readFile(resolve('localmd.example.yaml'),'utf8'))
  cfg.roots=[{id:'qatest',path:notes,access:'edit'}];cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode=mode
  Object.assign(cfg.storage,{stateDir:join(base,'state'),imageDir:join(base,'images')});cfg.lan.sharesFile=join(base,'shares.yaml');cfg.logging.enabled=false
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
  const conf=join(base,'qa.yaml');await writeFile(conf,stringify(cfg));process.env.LOCALMD_CONFIG=conf
  service=await createServer(loadConfig(conf))
  await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  ctx=await browser.newContext({viewport:{width:1350,height:900}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  await ctx.addInitScript(()=>{if(window===top)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')})
  const p=await ctx.newPage();p.setDefaultTimeout(5000)
  p.on('pageerror',e=>report.errors.push(e.message))
  await p.goto(service.ticket())
  async function ready(){
   await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   const f=p.frameLocator('iframe.lmd-editor'),pane=f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible')
   await pane.waitFor();assert.ok(!await f.locator('#guard').isVisible(),'opening protected synthetic aliases')
   return {f,pane,mode,page:p}
  }
  const env=await ready(),s=await select(env,{first:'Alpha',a:1,z:4})
  obs.gesture=s.gesture;obs.selection=s.s
  await env.f.locator(bar+':visible:not([aria-busy=true])').waitFor()
  assert.ok(await enabled(button(env,'bold')),'mark unavailable in disk case')
  await invoke(env,'bold','float')
  await p.waitForTimeout(450)
  assert.deepEqual(await readFile(entry),bytes(md),'editing wrote original prematurely')
  async function save(expected){
   const response=p.waitForResponse(r=>r.url().endsWith('/content')&&r.request().method()==='PUT'&&r.ok(),{timeout:5000})
   await p.keyboard.press('Control+s');await response;await p.waitForTimeout(200)
   assert.deepEqual(await readFile(entry),bytes(expected),'disk BOM, CRLF, NBSP or extra blank line changed')
  }
  await save(want)
  await p.keyboard.press('Control+z');await p.waitForTimeout(400);await save(md)
  await p.keyboard.press('Control+y');await p.waitForTimeout(400);await save(want)
  await p.reload();await ready();assert.deepEqual(await readFile(entry),bytes(want),'reopen wrote content')
  obs.result='persisted-exact'
 }catch(e){obs.error=String(e)}
 finally{await ctx?.close();await service?.close();console.log(JSON.stringify(obs))}
}
const selectedModes=modes.filter(m=>!process.env.LOCALMD_SELECTION_RULE_MODE||process.env.LOCALMD_SELECTION_RULE_MODE.split(',').includes(m))
const selectedCases=cases.filter(c=>!process.env.LOCALMD_SELECTION_RULE_CASE||process.env.LOCALMD_SELECTION_RULE_CASE.split(',').includes(c.id))
try{
 for(const mode of selectedModes)for(const c of selectedCases)await run(mode,c)
 if(!process.env.LOCALMD_SELECTION_RULE_CASE||process.env.LOCALMD_SELECTION_RULE_CASE.split(',').includes('disk-nbsp-gap'))for(const mode of selectedModes)await persist(mode)
}finally{
 await browser.close()
 if(process.env.LOCALMD_SELECTION_RULE_REPORT)await writeFile(process.env.LOCALMD_SELECTION_RULE_REPORT,JSON.stringify(report,null,2))
 console.log(JSON.stringify({chrome:report.chrome,build:report.build,total:report.cases.length,passed:report.cases.filter(c=>!c.error).length,failed:report.cases.filter(c=>c.error).length,pageErrors:report.errors}))
}
assert.equal(report.errors.length,0,'page errors')
assert.equal(report.cases.filter(c=>c.error).length,0,'acceptance failures (see case results)')
