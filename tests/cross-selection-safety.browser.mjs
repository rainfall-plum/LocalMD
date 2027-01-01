// Trusted browser gestures against the built, opaque editor; all documents are synthetic.
//   node tests/cross-selection-safety.browser.mjs [smoke|safety|switches|history|closed|toggle|special|task-markers|boundaries|oversize-controls|matrix] [template]
// "matrix" runs 216 mark + 24 clear cases per template (a missing/disabled required action FAILS).
// LOCALMD_CROSS_REPORT: optional JSON evidence. LOCALMD_EDITOR_OUT_DIR: compiled editor directory.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'

const modes=['wysiwyg','ir','sv'],marks={bold:'**',italic:'*',strike:'~~'},keys={bold:'Control+b',italic:'Control+i',strike:'Control+d',link:'Control+k','inline-code':'Control+g',up:'Control+Shift+u',down:'Control+Shift+d',remove:'Control+Shift+x'}
const host='http://127.0.0.1:17681', test=process.argv[2]??'smoke',filter=process.argv[3],out=process.env.LOCALMD_CROSS_REPORT
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR??'dist/web','editor.html'))
const b=await chromium.launch({...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),headless:true})
const p=await b.newPage({viewport:{width:1260,height:820},deviceScaleFactor:1})
p.setDefaultTimeout(3500)
const report={build:createHash('sha256').update(html).digest('hex'),chrome:b.version(),suite:test,fastClick:process.env.LOCALMD_CROSS_FAST_CLICK==='1',reuse:process.env.LOCALMD_CROSS_REUSE==='1',started:new Date().toISOString(),checks:[],pageErrors:[]}
p.on('pageerror',e=>report.pageErrors.push(e.message))
await p.route('**/*',r=>r.request().url()===host+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><style>*{margin:0}iframe{display:block;border:none;width:100vw;height:100vh}</style>'}):r.request().url()===host+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
await p.addInitScript(()=>{if(window===parent)return;window.fixtureClicks=[];window.addEventListener('click',e=>{const b=e.target instanceof Element?e.target.closest('button'):null;if(e.isTrusted&&b)window.fixtureClicks.push({via:b.closest('.lmd-selection-toolbar')?'float':b.closest('.vditor-toolbar')?'top':'other',cmd:b.dataset.format??b.dataset.type??b.dataset.quickConvert??(b.dataset.convert==='inline'?'inline-code':b.dataset.convert)})},true);let factory;Object.defineProperty(window,'localLute',{configurable:true,get(){return factory},set(fn){factory=(...a)=>{const engine=fn(...a);window.fixtureLute=engine;return engine}}})})
await p.goto(host)
let seq=0,gestureFallbacks=0
const state=()=>p.evaluate(()=>({value:F.md,events:[...F.changes]}))
async function expectMd(md){try{await p.waitForFunction(expected=>F.md===expected,md,{timeout:2700})}catch(e){const got=await state();assert.equal(got.value,md,'editor source after operation ('+got.events.length+' change events)');throw e}}
const bar='.lmd-selection-toolbar',native='.vditor-wysiwyg>.vditor-panel--none',floatcmd=k=>bar+' '+(k==='clear'?'[data-quick-convert=clear]':k==='inline-code'?'[data-convert=inline]':'[data-format='+k+']')
const topcmd=k=>'.vditor-toolbar [data-type="'+k+'"]'
const mdBody=src=>'Before\n\n'+src+'\n\nAfter'
const headers='| First | Last |\n| --- | --- |\n'
const templates={
 paragraph:'Alpha\n\nBravo',heading:'### Alpha\n\nBravo',tailheading:'Alpha\n\n## Bravo',
 unordered:'- Alpha\n- Bravo\n- Next',ordered:'1. Alpha\n2. Bravo\n3. Next',
 mixedlist:'- Alpha\n\nBravo',task:'- [ ] Alpha\n- [X] Bravo',nested:'- Parent\n  - Alpha\n  - Bravo\n- Tail',
 tablerows:headers+'| Alpha | Middle |\n| Center | Bravo |',tablecols:headers+'| Alpha | Bravo |\n| Center | Last |',
 tablehead:'| Alpha | Middle |\n| --- | --- |\n| Center | Bravo |', tableend:headers+'| Alpha | Middle |\n\nBravo',
 midheading:'Alpha\n\n#### Middle\n\nBravo',tablemiddle:'Alpha\n\n| Middle | Center |\n| :--- | ---: |\n| Middle | Center |\n\nBravo',
 ...Object.fromEntries([1,2,4,5,6].map(n=>['h'+n,'#'.repeat(n)+' Alpha\n\nBravo'])),
}
async function mount(mode,md,{auto=true,toolbar=true,allow=true,expectGuard=false}={}){
 await p.evaluate(({mode,md,auto,toolbar,allow,id})=>{
  window.F?.port.close();document.querySelector('iframe')?.remove()
  const e=document.createElement('iframe');e.src='/editor.html';e.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel(),f=window.F={port:port1,md,changes:[],ready:false}
  port1.onmessage=({data})=>{if(data.type==='hello'){
   port1.postMessage({type:'appearance',toolbar:'full',theme:'light'})
   port1.postMessage({type:'state',mode,value:md,allowMarkdownConversion:allow,readOnly:false,history:{domain:'cross-'+id,seq:1,editable:true,requestFloor:0}})
  }else if(data.type==='ready'){
   port1.postMessage({type:'autoContextPanel',enabled:auto});port1.postMessage({type:'selectionToolbar',enabled:toolbar});f.ready=true
  }else if(data.type==='change'){f.md=data.value;f.changes.push(data.value)}}
  e.onload=()=>e.contentWindow.postMessage({type:'connect',challenge:'qa-cross-'+id},'*',[port2]);document.body.append(e)
 },{mode,md,auto,toolbar,allow,id:++seq})
 await p.waitForFunction(()=>F.ready)
 const f=p.frames()[1],pane=f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible')
 if(expectGuard)await f.locator('#guard:visible').waitFor();else await pane.waitFor({state:'visible'});await f.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
 return {f,pane,mode}
}
function selected(e){
 const s=getSelection();if(e instanceof HTMLTextAreaElement)return {text:e.value.slice(e.selectionStart,e.selectionEnd),back:e.selectionDirection==='backward',collapsed:e.selectionStart===e.selectionEnd}
 if(!s?.rangeCount)return {text:'',back:false,collapsed:true}
 const r=s.getRangeAt(0),c=r.cloneContents()
 c.querySelectorAll('.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type=html-inline],[contenteditable=false]').forEach(n=>n.remove())
 return {text:(c.textContent??'').replace(/[\u200b\r\n]/g,''),back:!s.isCollapsed&&s.anchorNode===r.endContainer&&s.anchorOffset===r.endOffset,collapsed:s.isCollapsed}
}
async function pick({pane,mode},a,z,back,{all=false,first='Alpha',last='Bravo'}={}){
 if(all){await pane.focus();await p.keyboard.press('Control+a')}
 else if(mode==='sv'){
  await pane.focus();await pane.evaluate((el,{a,z,back,first,last})=>{
   const i=el.value.indexOf(first),j=el.value.lastIndexOf(last);if(i<0||j<0)throw Error('missing source witnesses')
   el.setSelectionRange(i+a+(back?1:0),j+z-(back?0:1),back?'backward':'forward')
  },{a,z,back,first,last});await p.keyboard.press(back?'Shift+ArrowLeft':'Shift+ArrowRight')
 }else{
  const coords=()=>pane.evaluate((el,{a,z,first,last})=>{
   const point=(w,off,end)=>{const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let found
    for(let t;t=walk.nextNode();){if(t.parentElement.closest('.vditor-ir__marker,[contenteditable=false]'))continue
     const i=t.data.indexOf(w);if(i<0)continue;const r=new Range();r.setStart(t,i+off-(end?1:0));r.setEnd(t,i+off+(end?0:1));const q=r.getBoundingClientRect()
     if(q.width){found=[end?q.right-.15:q.left+.15,(q.top+q.bottom)/2];if(!end)break}}
    if(!found)throw Error('missing visible witness '+w);return found}
   return [point(first,a,false),point(last,z,true)]
  },{a,z,first,last})
  const pts=await coords();await p.mouse.move(...pts[back?1:0]);await p.mouse.down();const now=mode==='ir'?await coords():pts;await p.mouse.move(...now[back?0:1],{steps:5});await p.mouse.up()
 }
 let s=await pane.evaluate(selected)
 const good=v=>v.back===back&&v.text.includes(first.slice(a))&&v.text.includes(last.slice(0,z))&&(mode==='sv'||v.text.startsWith(first.slice(a))&&v.text.endsWith(last.slice(0,z)))
 if(!all&&mode!=='sv'&&!good(s)){
  // IR expands delimiter glyphs as the pointer enters marked text. A first
  // drag can move the target under the cursor. Register the unsuccessful
  // drag, then use an exact DOM caret + a real keyboard extension across
  // the final glyph (same human interaction protocol as SV source offsets).
  gestureFallbacks++;await pane.focus();await pane.evaluate((el,{a,z,first,last,back})=>{
   const find=(word,end)=>{const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let found
    for(let n;n=walk.nextNode();){if(n.parentElement.closest('.vditor-ir__marker,[contenteditable=false]'))continue
     const i=n.data.indexOf(word);if(i>=0){found=[n,i];if(!end)break}}
    if(!found)throw Error('missing exact visible label '+word);return found}
   const [left,i]=find(first,false),[right,j]=find(last,true),sel=getSelection()
   if(back)sel.setBaseAndExtent(right,j+z,left,i+a+1);else sel.setBaseAndExtent(left,i+a,right,j+z-1)
  },{a,z,first,last,back})
  await p.keyboard.press(back?'Shift+ArrowLeft':'Shift+ArrowRight');s=await pane.evaluate(selected)
 }
 if(!all){assert.equal(s.back,back,'actual gesture direction');assert.ok(s.text.includes(first.slice(a))&&s.text.includes(last.slice(0,z)),'actual selected witnesses: '+s.text.slice(0,140))
  if(mode!=='sv'){assert.ok(s.text.startsWith(first.slice(a))&&s.text.endsWith(last.slice(0,z)),'one unselected neighbour was swept into the gesture: '+s.text)}}
 return s
}
const frames=(f,n)=>f.evaluate(n=>new Promise(ok=>{const next=()=>--n>0?requestAnimationFrame(next):ok();requestAnimationFrame(next)}),n)
async function settle(env){await env.f.locator(bar+':visible:not([aria-busy="true"])').waitFor()}
async function isEnabled(el){return await el.count()>0&&await el.isVisible()&&await el.evaluate(e=>{
 const scoped=e.dataset.lmdRangeMark,aria=e.getAttribute('aria-disabled')
 if(e.disabled||aria==='true'||scoped==='disabled')return false
 if(scoped==='enabled'){
  const r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)
  return aria==='false'&&getComputedStyle(e).pointerEvents!=='none'&&!!hit&&(hit===e||e.contains(hit))
 }
 return !e.classList.contains('vditor-menu--disabled')
})}
async function command(env,cmd,via,positive){
 if(via==='key'){await p.keyboard.press(keys[cmd]);return 'trusted-key'}
 const el=env.f.locator(via==='float'?floatcmd(cmd):topcmd(cmd)).first()
 assert.ok(await el.isVisible(),'real requested button must exist and be visible: '+via+'/'+cmd)
 const on=await isEnabled(el)
 assert.equal(on,positive,'button availability must agree with bounded decision ('+via+' '+cmd+')')
 if(on){
  const previous=await env.f.evaluate(()=>window.fixtureClicks.length)
  if(process.env.LOCALMD_CROSS_FAST_CLICK==='1'){
   // The same physical button must be the hit target. Use real Chromium mouse
   // events rather than a DOM click; the test still checks source and history.
   const click=await el.evaluate(e=>{const b=e.getBoundingClientRect(),x=b.left+b.width/2,y=b.top+b.height/2,h=document.elementFromPoint(x,y);return h&&(h===e||e.contains(h))?[x,y]:null})
   if(!click)await el.click();else{await p.mouse.move(...click);await p.mouse.down();await p.mouse.up()}
  }else await el.click()
  const actual=await env.f.evaluate(i=>window.fixtureClicks.slice(i),previous);assert.ok(actual.length===1&&actual[0].via===via&&actual[0].cmd===cmd,'physical click did not hit the intended control: '+JSON.stringify(actual))
 }
 return on?'trusted-click':'disabled'
}
async function ast(f,md){
 return f.evaluate(src=>{const root=JSON.parse(window.fixtureLute.RenderJSON(src));const walk=n=>n&&typeof n==='object'?[[n.Type,n.Data??null],...(n.Children??[]).flatMap(walk)]:[];return walk(root)},md)
}
function headingAt(source,i){return /^#{1,6}[ \t]/.test(source.slice(source.lastIndexOf('\n',i-1)+1,i))}
function eligibleGoldenWords(source,includeHeading=false){return [...source.matchAll(/Alpha|Bravo|Middle|Center/g)].filter(m=>m.index>=source.indexOf('Alpha')&&m.index<=source.lastIndexOf('Bravo')&&(includeHeading||!headingAt(source,m.index)))}
function oracle(source,cmd,a,z,includeHeading=false){
 const marker=marks[cmd],pair=(s,i,j)=>s.slice(0,i)+marker+s.slice(i,j)+marker+s.slice(j)
 return source.replace(/Alpha|Bravo|Middle|Center/g,(w,i)=>i<source.indexOf('Alpha')||i>source.lastIndexOf('Bravo')||!includeHeading&&headingAt(source,i)?w:pair(w,w==='Alpha'?a:0,w==='Bravo'?z:w.length))
}
function removeExpected(source,a,z){
 const partial=(word,i,j)=>(i?'**'+word.slice(0,i)+'**':'')+word.slice(i,j)+(j<word.length?'**'+word.slice(j)+'**':'')
 return source.replace(/\*\*(Alpha|Bravo|Middle|Center)\*\*/g,(_,w)=>partial(w,w==='Alpha'?a:0,w==='Bravo'?z:w.length))
}
// The new clear rule removes list structure ONLY when both selected logical
// labels are fully covered. Independent literal goldens retain every unselected
// sibling and its authored marker. Nested children remain under their parent.
const completeClearGoldens={
 unordered:mdBody('Alpha\n\nBravo\n\n- Next'),
 ordered:mdBody('Alpha\n\nBravo\n\n3. Next'),
 mixedlist:mdBody('Alpha\n\nBravo'),
 task:mdBody('Alpha\n\nBravo'),
 nested:mdBody('- Parent\n\n  Alpha\n\n  Bravo\n- Tail'),
}
async function liveProjection({pane,mode}){return pane.evaluate((e,mode)=>{
 if(mode==='sv')return e.value
 const lute=window.fixtureLute; const view=mode==='ir'?'VditorIRDOM2Md':'VditorDOM2Md'
 return lute[view](e.innerHTML)
},mode)}
async function noWrite(md,env,view){
 await p.waitForTimeout(275)
 assert.deepEqual(await state(),{value:md,events:[]},'a denied command or idle selection published a write')
 if(env)assert.equal(await liveProjection(env),view,'a denied command damaged editable DOM without publishing change')
}
let previouslyAccepted
// Optional matrix accelerator. Every case still uses a new trusted selection, real operation,
// exact undo and exact redo; every eighth case uses a fresh frame even for identical sources.
// An additional real Ctrl+Z returns to the byte-checked original. Never assign the document.
async function legalEnv(mode,md){
 const prior=previouslyAccepted;previouslyAccepted=undefined
 if(process.env.LOCALMD_CROSS_REUSE==='1'&&prior?.mode===mode&&prior.md===md&&prior.round<8){
  const env=prior.env;await p.keyboard.press('Control+z');await expectMd(md)
  await p.keyboard.press('Escape');await env.f.locator(bar+':visible').waitFor({state:'hidden'})
  await p.evaluate(()=>{F.changes=[]}) // reset observation window, not source or history
  return {env,round:prior.round+1}
 }
 return {env:await mount(mode,md),round:1}
}
async function legal(cfg){
 const {mode,k,cmd,via,back,a,z}=cfg,src=mdBody(templates[k]),md=cmd==='clear'?oracle(src,'bold',0,5,true):src
 const fullClear=cmd==='clear'&&a===0&&z===5&&Object.hasOwn(completeClearGoldens,k)
 const want=fullClear?completeClearGoldens[k]:cmd==='clear'?removeExpected(md,a,z):oracle(md,cmd,a,z)
 const {env,round}=await legalEnv(mode,md);const before=await pick(env,a,z,back);await settle(env)
 // Preview is read only. Re-parsing the exact fixed expected text is independent of the implementation's source planner.
 assert.deepEqual(await state(),{value:md,events:[]},'selection emitted content')
 const expectedTree=await ast(env.f,want),baseTree=await ast(env.f,md)
 const structural=/^Node(?:Document|Heading|Paragraph|List|ListItem|TaskListItemMarker|Table|TableHead|TableRow|TableCell|Blockquote)$/
 const skeleton=tree=>tree.filter(([t])=>structural.test(t)).map(([t])=>t)
 if(fullClear){
  const count=(tree,t)=>tree.filter(([name])=>name===t).length
  assert.equal(count(expectedTree,'NodeListItem'),count(baseTree,'NodeListItem')-(k==='mixedlist'?1:2),'only explicitly selected list structure may be removed')
  assert.equal(count(expectedTree,'NodeTaskListItemMarker'),count(baseTree,'NodeTaskListItemMarker')-(k==='task'?2:0),'only explicitly selected task states may be removed')
  assert.equal(count(expectedTree,'NodeParagraph'),count(baseTree,'NodeParagraph'),'structural clear must preserve selected and unselected paragraphs')
 }else assert.deepEqual(skeleton(expectedTree),skeleton(baseTree),'golden output itself must preserve block/list/table topology')
 const values=tree=>tree.filter(([t])=>t==='NodeText').map(([,v])=>v).join('')
 assert.equal(values(expectedTree),values(baseTree),'golden output itself must preserve all visible characters')
 const typ={bold:'NodeStrong',italic:'NodeEmphasis',strike:'NodeStrikethrough'}[cmd]
 if(typ){
  const count=eligibleGoldenWords(src).length
  assert.ok(count>=1,'at least one nonheading mark target is required')
  assert.equal(expectedTree.filter(([t])=>t===typ).length,count,'each independently eligible leaf is marked, headings skipped')
 }
 const path=await command(env,cmd,via,true);await expectMd(want)
 const result=(await state()).value;assert.equal(result,want);assert.deepEqual(await ast(env.f,result),expectedTree)
 const after=await env.pane.evaluate(selected);assert.equal(after.back,back,'selection direction lost');assert.equal(after.collapsed,false,'selection collapsed after formatting')
 // SV offsets include syntactic delimiters. Compare its first/last selected *letters*; rich text must match the original visible text.
 if(mode!=='sv')assert.equal(after.text,before.text,'visible selection text changed')
 else assert.ok(after.text.includes('Alpha'.slice(a))&&after.text.includes('Bravo'.slice(0,z)),'source selection lost witnesses')
 if(cmd!=='clear'){assert.equal(await env.f.locator(floatcmd(cmd)).getAttribute('aria-pressed'),'true','published content and visible pressed state disagree immediately');await settle(env);await env.f.locator(floatcmd(cmd)+'[aria-pressed=true]').waitFor({timeout:650})}
 await p.keyboard.press('Control+z');await expectMd(md);await p.keyboard.press('Control+y');await expectMd(want)
 previouslyAccepted={env,md,mode,round};return path
}
async function safety({mode,k,src,cmd='bold',via='key',back=false,all=false,bothOff=false,mayProve=false,mustProve=false}){
 const md=all?src:mdBody(src);const env=await mount(mode,md,{auto:!bothOff,toolbar:!bothOff})
 await pick(env,1,4,back,{all})
 if(!bothOff)await settle(env);else await frames(env.f,3)
 const oldView=await liveProjection(env)
 if(keys[cmd]?.includes('Shift')){
   assert.equal(await env.f.locator(native+':visible').count(),0,'ambiguous native window')
   await p.keyboard.press(keys[cmd]);await noWrite(md,env,oldView);return 'blocked'
 }
 if(mustProve){
  // Formerly rejected cases now have a declared exact positive oracle.
  // Require a real enabled command rather than silently accepting refusal.
  const want=oracle(md,cmd,1,4),before=await env.pane.evaluate(selected)
  assert.deepEqual(await state(),{value:md,events:[]})
  await command(env,cmd,via,true);await expectMd(want)
  assert.deepEqual(await ast(env.f,(await state()).value),await ast(env.f,want))
  const after=await env.pane.evaluate(selected);assert.equal(after.back,back)
  if(mode!=='sv')assert.equal(after.text,before.text)
  await p.keyboard.press('Control+z');await expectMd(md);await p.keyboard.press('Control+y');await expectMd(want)
  return 'exact required supported scope'
 }
 if(!mayProve){await command(env,cmd,via,false);await noWrite(md,env,oldView);return 'blocked'}
 let on=via==='key'||await isEnabled(env.f.locator(via==='top'?topcmd(cmd):floatcmd(cmd)).first())
 if(on)await command(env,cmd,via,true)
 await p.waitForTimeout(275);const {value,events}=await state()
 if(value===md){assert.equal(await liveProjection(env),oldView,'DOM-only mutation on rejected edit');assert.deepEqual(events,[]);assert.ok(via==='key'||!on,'an enabled action silently did nothing');return 'blocked'}
 const want=all?md.replace(/(First|Last|Alpha|Middle|Center|Bravo)/g,w=>marks[cmd]+w+marks[cmd]):oracle(md,cmd,1,4);assert.equal(value,want,'structure/source/selected marks must all match a predeclared golden result')
 await p.keyboard.press('Control+z');await expectMd(md);await p.keyboard.press('Control+y');await expectMd(want);return 'exact'
}
async function switching({k,src,expected,auto,toolbar,back}){
 const md=mdBody(src),env=await mount('wysiwyg',md,{auto,toolbar})
 // Sample every rendered frame after trusted pointerup. A toolbar that flashes then goes away is not a pass.
 await env.f.evaluate(()=>{window.panelSamples=[];window.addEventListener('pointerup',function sample(){let n=0
  const tick=()=>{const el=document.querySelector('.vditor-wysiwyg>.vditor-panel--none'),s=!!el&&!el.hidden&&el.offsetWidth>0&&getComputedStyle(el).visibility==='visible';window.panelSamples.push(s);if(++n<24)requestAnimationFrame(tick)};requestAnimationFrame(tick)
 },{once:true,capture:true})})
 await pick(env,1,4,back);if(k==='wrapped')assert.ok(await env.pane.evaluate(()=>new Set(Array.from(getSelection().getRangeAt(0).getClientRects(),r=>Math.round(r.top))).size>1),'fixture did not wrap visually');if(toolbar)await settle(env);await env.f.waitForFunction(()=>window.panelSamples?.length===24)
 const panel=await env.f.locator(native+':visible').count()>0, fbar=await env.f.locator(bar+':visible').count()>0
 assert.equal(panel,expected&&auto);assert.equal(fbar,toolbar)
 if(!panel||!fbar){const pair=await env.f.evaluate(({bar,native})=>({marker:document.querySelector(bar)?.dataset.lmdPair??'',translation:document.querySelector(native)?.style.getPropertyValue('--lmd-pair-shift')??''}),{bar,native});assert.deepEqual(pair,{marker:'',translation:''},'one window must have no paired-layout markers')}
 if(!expected||!auto){const samples=await env.f.evaluate(()=>window.panelSamples);assert.equal(samples.length,24);assert.ok(samples.every(x=>x===false),'automatic native panel flashed after pointerup')}
 assert.deepEqual(await state(),{value:md,events:[]})
}
const list=[]
const add=(kind,args)=>list.push({kind,...args})
if(test==='matrix'||test==='smoke'){
 const kk=filter?filter.split(',').filter(Boolean):test==='smoke'?['paragraph','heading','unordered','tablerows']:Object.keys(templates)
 for(const k of kk){assert.ok(Object.hasOwn(templates,k),'unknown template '+k)
  for(const mode of modes)for(const cmd of ['bold','italic','strike','clear'])
  for(const via of cmd==='clear'?['float']:['float','top','key'])for(const back of [false,true])for(const [a,z] of [[0,5],[1,5],[0,4],[1,4]]){
   if(test==='smoke'&&(cmd!=='bold'||a!==1||z!==4||back!==true))continue
   add('legal',{mode,k,cmd,via,back,a,z})}}
}else if(test==='safety'){
 for(const [k,src] of Object.entries({para:templates.paragraph,items:templates.unordered,head:templates.heading,rows:templates.tablerows,acrossCells:templates.tablecols,headBody:templates.tablehead,parentChild:'- Alpha\n  - Bravo\n- End',twoInItem:'- Alpha\n\n  Bravo\n- End',twoInQuote:'> Alpha\n>\n> Bravo'})){
  for(const cmd of ['up','down','remove'])for(const back of [false,true])for(const bothOff of [false,true])add('safety',{mode:'wysiwyg',k,src,cmd,via:'key',back,bothOff})
 }
 for(const mode of modes)for(const via of ['float','top','key'])for(const back of [false,true]){
  for(const [k,src] of Object.entries({partialLink:'- [Alpha](note.md)\n- Bravo',middleFence:'Alpha\n\n~~~txt\nmiddle\n~~~\n\nBravo',middleLink:'Alpha\n\n[Middle](note.md)\n\nBravo',middleCode:'Alpha\n\n`code`\n\nBravo',middleRule:'Alpha\n\n---\n\nBravo',middleHtml:'Alpha\n\n<section>Middle</section>\n\nBravo',middleImage:'Alpha\n\n![asset](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==)\n\nBravo',middleFold:'Alpha\n\n- `lmd:toggle` Fold\n  - Hidden\n\nBravo',middleMath:'Alpha\n\n$$\nx^2\n$$\n\nBravo'}))add('safety',{mode,k,src,via,cmd:'bold',back,mustProve:['partialLink','middleLink','middleCode','middleFence'].includes(k)})
  for(const [k,src] of Object.entries({rows:templates.tablerows,cells:templates.tablecols,head:templates.tablehead,heading:templates.heading,items:templates.unordered,overflow:templates.tablerows+'\n\n'+Array.from({length:515},(_,i)=>'Budget '+i).join('\n\n')}))add('safety',{mode,k,src,via,back,cmd:via==='key'?'strike':'bold',mayProve:true})
 }
 add('safety',{mode:'sv',k:'E019-full-table',src:templates.tablerows,via:'key',back:false,all:true,mayProve:true})
}else if(test==='switches'){
 const fixtures={single:['Alpha also Bravo',true],wrapped:['Alpha '+('word '.repeat(30))+'Bravo',true],cross:[templates.paragraph,false],title:[templates.heading,false],items:[templates.unordered,false],col:[templates.tablecols,false],row:[templates.tablerows,false],samecell:[headers+'| Alpha and Bravo | end |',true]}
 for(const [k,[src,expected]] of Object.entries(fixtures))for(const auto of [false,true])for(const toolbar of [false,true])for(const back of [false,true])add('switch',{k,src,expected,auto,toolbar,back})
}else if(test!=='oversize-controls'&&test!=='task-markers'&&test!=='special'&&test!=='toggle'&&test!=='closed'&&test!=='history'&&test!=='boundaries')throw Error('unknown suite: '+test)
async function taskMarkers({mode,allow,k,via,back,cmd}){
 const src=k==='outside'?'Alpha\n\nBravo\n\n- [x] Untouched':'- [ ] Alpha\n- [x] Bravo',md=mdBody(src),guard=mode!=='sv'&&!allow
 const env=await mount(mode,md,{allow,expectGuard:guard})
 if(guard){await p.waitForTimeout(275);assert.deepEqual(await state(),{value:md,events:[]});return 'original strict opening guard intact'}
 await pick(env,1,4,back);await settle(env)
 if(mode!=='sv'){const view=await liveProjection(env);await command(env,cmd,via,false);await noWrite(md,env,view);return 'lowercase original alias preserved; refused'}
 const want=oracle(md,cmd,1,4);await command(env,cmd,via,true);await expectMd(want);assert.equal((await env.pane.evaluate(selected)).back,back)
 await p.keyboard.press('Control+z');await expectMd(md);await p.keyboard.press('Control+y');await expectMd(want);return 'lowercase source exact'
}
if(test==='task-markers')for(const mode of modes)for(const k of ['outside','inside'])for(const allow of [false,true])for(const via of ['float','top','key'])for(const back of [false,true])add('taskMarkers',{mode,k,allow,via,back,cmd:via==='key'?'strike':'bold'})
async function closed({mode,k,via,auto,back,cmd}){
 const md=mdBody(templates[k]),want=oracle(md,cmd,1,4);const env=await mount(mode,md,{toolbar:false,auto})
 const before=await pick(env,1,4,back);if(via==='top')await env.f.locator(topcmd(cmd)+'[data-lmd-range-mark=enabled]').waitFor()
 assert.equal(await env.f.locator(bar+':visible').count(),0)
 await command(env,cmd,via,true);await expectMd(want)
 const after=await env.pane.evaluate(selected);assert.equal(after.back,back);if(mode!=='sv')assert.equal(after.text,before.text)
 assert.equal(await env.f.locator(bar+':visible').count(),0);await p.keyboard.press('Control+z');await expectMd(md);await p.keyboard.press('Control+y');await expectMd(want)
 return 'closed palette; same exact source and one history step'
}
async function toggle({mode,via,back}){
 const before=mdBody('### **Alpha**\n\nBravo'),mixed=mdBody('### **Alpha**\n\n**Bravo**'),plain=mdBody('### **Alpha**\n\nBravo')
 const env=await mount(mode,before);await pick(env,0,5,back);await settle(env)
 assert.equal(await env.f.locator(floatcmd('bold')).getAttribute('aria-pressed'),'false')
 await command(env,'bold',via,true);await expectMd(mixed);await settle(env)
 assert.equal(await env.f.locator(floatcmd('bold')).getAttribute('aria-pressed'),'true')
 await command(env,'bold',via,true);await expectMd(plain);assert.equal((await env.pane.evaluate(selected)).back,back)
 for(const val of [mixed,before]){await p.keyboard.press('Control+z');await expectMd(val)}
 for(const val of [mixed,plain]){await p.keyboard.press('Control+y');await expectMd(val)}
 return 'no duplicate markers; exact fill then exact removal'
}
// Native rich table-cell auxiliary writes are intentionally rejected. Every opened auxiliary path remains byte-exact outside selected content.
async function exactSpecialStructure(env,source,actual,k){assert.equal(actual,source,'only the chosen inline content may change')}
async function special({mode,k,src,via,cmd,back,need}){
 const md=mdBody(src),env=await mount(mode,md)
 const whole=need==='allow'&&cmd==='inline-code',before=await pick(env,whole?0:1,whole?5:4,back);await settle(env);const view=await liveProjection(env)
 const el=env.f.locator(via==='float'?floatcmd(cmd):topcmd(cmd)).first()
 if(need==='deny'){
  await command(env,cmd,via,false);await noWrite(md,env,view)
  assert.equal(await env.f.locator('.vditor-panel--none[data-lmd-title="链接属性"]:visible').count(),0,'denied selection must not open prior link property')
  return 'blocked'
 }
 if(need==='legacy-refusal'){await command(env,cmd,via,true);await noWrite(md,env,view);return 'baseline-confirmed midword inline-code refusal; not a successful edit'}
 await command(env,cmd,via,true)
 if(cmd==='inline-code'){
  const want=md.replace('Alpha and Bravo','`Alpha and Bravo`')
  if(k==='oneCell'&&mode!=='sv'){
   await p.waitForFunction(old=>F.md!==old,md);const after=(await state()).value,mark='`Alpha and Bravo`'
   assert.equal(after.split(mark).length,2);await exactSpecialStructure(env,md,after.replace(mark,'Alpha and Bravo'),k)
   await p.keyboard.press('Control+z');await expectMd(md);await p.keyboard.press('Control+y');await expectMd(after)
  }else{await expectMd(want);await p.keyboard.press('Control+z');await expectMd(md);await p.keyboard.press('Control+y');await expectMd(want)}
 }else{
  // Native link insertion offers either a focus-owned property form or a new
  // empty Markdown link. Verify no unrelated text or block has been touched.
  const field=env.f.locator('.vditor-panel--none:visible input[data-lmd-link-commit=yes]')
  if(mode==='wysiwyg'){await field.waitFor();assert.equal(await field.evaluate(e=>e===document.activeElement),true);await field.fill('https://example.invalid/qa');await field.press('Tab');await p.waitForFunction(()=>F.md.includes('https://example.invalid/qa'))}
  else await p.waitForTimeout(150)
   const want=(await state()).value,result=await ast(env.f,want),original=await ast(env.f,md)
  const links=want.match(/\[lpha and Brav\]\([^\r\n)]*\)/g)
  assert.equal(links?.length,1,'link must wrap exactly the selected characters')
  await exactSpecialStructure(env,md,want.replace(links[0],'lpha and Brav'),k)
  assert.ok(result.some(([t])=>t==='NodeLink')||mode==='ir'&&(await env.f.locator('[data-type="a"]').count()>0),'linked inline selection missing')
  const signature=tree=>tree.filter(([t])=>['NodeDocument','NodeParagraph','NodeList','NodeListItem','NodeTable','NodeTableRow','NodeTableHead','NodeTableCell'].includes(t)).map(([t])=>t)
  assert.deepEqual(signature(result),signature(original),'single-unit link operation must not change block structure')
 }
 return 'single-unit supported'
}
if(test==='special'){
 add('special',{mode:'wysiwyg',k:'midword',src:'Alpha and Bravo',via:'float',cmd:'inline-code',back:false,need:'legacy-refusal'})
 for(const mode of modes)for(const via of ['float','top','key'])for(const cmd of ['link','inline-code'])for(const back of [false,true]){
  for(const k of ['heading','unordered','tablerows','tablecols'])add('special',{mode,k,src:templates[k],via,cmd,back,need:'deny'})
  for(const [k,src] of Object.entries({plain:'Alpha and Bravo',sameItem:'- Alpha and Bravo\n- Other',oneCell:headers+'| Alpha and Bravo | Other |'}))add('special',{mode,k,src,via,cmd,back,need:k==='oneCell'&&mode!=='sv'?'deny':'allow'})
 }
}
if(test==='toggle')for(const mode of modes)for(const via of ['float','top','key'])for(const back of [true,false])add('toggle',{mode,via,back})
if(test==='closed')for(const mode of modes)for(const k of ['heading','tablerows'])for(const [via,cmd] of [['key','strike'],['top','bold']])for(const auto of [true,false])for(const back of [true,false])add('closed',{mode,k,via,cmd,auto,back})
async function chain(mode){
 const original=mdBody(templates.unordered),typed=original+'Z',bold=oracle(typed,'bold',1,4)
 const {f,pane}=await mount(mode,original);await pane.focus();await p.keyboard.press('Control+End');await p.keyboard.type('Z');await expectMd(typed)
 const env={f,pane,mode};await pick(env,1,4,true);await settle(env);await command(env,'bold','float',true);await expectMd(bold)
 await settle(env);await command(env,'italic','float',true);await p.waitForFunction(last=>F.md!==last,bold)
 const combined=(await state()).value;assert.equal(combined,bold.replace(/\*\*(lpha|Brav)\*\*/g,(_,x)=>'***'+x+'***'),'both marks must affect precisely the chosen characters, preserving every neighbour')
 const tree=await ast(f,combined);assert.ok(tree.some(([t])=>t==='NodeEmphasis')&&tree.some(([t])=>t==='NodeStrong'),'combined transaction must add real marks')
 assert.equal((await pane.evaluate(selected)).back,true)
 for(const value of [bold,typed,original]){await p.keyboard.press('Control+z');await expectMd(value)}
 for(const value of [typed,bold,combined]){await p.keyboard.press('Control+y');await expectMd(value)}
 return '3 exact undo/redo steps'
}
async function linkHistory(mode){
 const src=mdBody('- [Alpha](note.md)\n- Bravo'),typed=src+'Z',want=oracle(typed,'strike',1,4)
 const env=await mount(mode,src);await env.pane.focus();await p.keyboard.press('Control+End');await p.keyboard.type('Z');await expectMd(typed)
 await pick(env,1,4,true);await settle(env)
 await p.keyboard.press('Control+d');await expectMd(want)
 assert.equal((await env.pane.evaluate(selected)).back,true)
 for(const value of [typed,src]){await p.keyboard.press('Control+z');await expectMd(value)}
 for(const value of [typed,want]){await p.keyboard.press('Control+y');await expectMd(value)}
 return 'partial link now supported; exact history and untouched destination'
}
async function clearNoopHistory(mode){
 // A real enabled Clear click over plain partial text must not manufacture
 // a document event, DOM rewrite, draft, or undo step.
 const src=mdBody('Alpha\n\nBravo'),typed=src+'Z',env=await mount(mode,src)
 await env.pane.focus();await p.keyboard.press('Control+End');await p.keyboard.type('Z');await expectMd(typed)
 await pick(env,1,4,true);await settle(env)
 const before=await state(),view=await liveProjection(env)
 await command(env,'clear','float',true);await p.waitForTimeout(275)
 assert.deepEqual(await state(),before,'enabled plain clear created a history/write event')
 assert.equal(await liveProjection(env),view)
 await p.keyboard.press('Control+z');await expectMd(src);await p.keyboard.press('Control+y');await expectMd(typed)
 return 'enabled clear no-op consumed no history'
}
async function refusedHistory(mode){
 // Still genuinely unsupported: this noneditable semantic separator must
 // not disappear, and denial must consume no prior typing history.
 const src=mdBody('Alpha\n\n---\n\nBravo'),typed=src+'Z'
 const env=await mount(mode,src);await env.pane.focus();await p.keyboard.press('Control+End');await p.keyboard.type('Z');await expectMd(typed)
 await pick(env,1,4,true);await settle(env);const before=await state(),view=await liveProjection(env)
 await p.keyboard.press('Control+d');await frames(env.f,6);assert.deepEqual(await state(),before,'blocked action changed history/value');assert.equal(await liveProjection(env),view)
 await p.keyboard.press('Control+z');await expectMd(src);await p.keyboard.press('Control+y');await expectMd(typed);return 'refusal consumed no history'
}
async function staleNative({kind,k,cmd='remove',detached=false}){
 const md=mdBody(templates.unordered),env=await mount('wysiwyg',md)
 await env.pane.locator('li').filter({hasText:'Bravo'}).first().click()
 const btn=env.f.locator(native+' button[data-type='+cmd+']:visible').first();await btn.waitFor();assert.ok(await btn.isEnabled())
 await env.f.evaluate(({cmd,native})=>{window.oldAction=document.querySelector(native+' button[data-type='+cmd+']')},{cmd,native})
 const view=await liveProjection(env)
 if(detached){await pick(env,1,4,false);await settle(env);await frames(env.f,3);await env.f.evaluate(()=>window.oldAction.click())}
 else{
 // Simulate a retained upstream closure called before the normal delayed panel rebuild. Not a physical click.
 await env.pane.evaluate(el=>{const rows=el.querySelectorAll('li');const txt=n=>document.createTreeWalker(n,NodeFilter.SHOW_TEXT).nextNode()
   const a=txt(rows[0]),b=txt(rows[1]);el.focus();getSelection().setBaseAndExtent(a,1,b,4);window.oldAction.click()})
 }
 await noWrite(md,env,view);return 'stale command rejected'
}
// Source offsets make a true half-open zero-character next block and parser-limit boundaries reproducible.
async function overflowWindow({mode,via}){
 const md=Array.from({length:513},(_,i)=>i===0?'Alpha':i===1?'Bravo':'tail'+i).join('\n\n'),want=oracle(md,'bold',1,4)
 const env=await mount(mode,md);await pick(env,1,4,true);await settle(env)
 await command(env,'bold',via,true);await expectMd(want);assert.equal((await env.pane.evaluate(selected)).back,true)
 await p.keyboard.press('Control+z');await expectMd(md);await p.keyboard.press('Control+y');await expectMd(want);return 'proven >512 pure paragraphs preserved'
}
// Additional over-budget command test. The original boundaries suite and
// its stricter visible-toolbar assertion remain unchanged; the recorded
// old/new geometry failure is not counted as a passing float command.
async function oversizeControls({via}){
 const md='# Alpha\n\nBravo\n\n'+Array.from({length:130},(_,i)=>'t'+i+'x'.repeat(1024)).join('\n\n')
 const env=await mount('sv',md)
 await pick(env,0,5,false)
 assert.equal((await env.pane.evaluate(selected)).text,'Alpha\n\nBravo')
 await frames(env.f,24)
 assert.deepEqual(await state(),{value:md,events:[]})
 const view=await liveProjection(env)
 assert.ok(await env.f.locator(topcmd('bold')).first().isVisible())
 if(via==='key'){await command(env,'bold','key',false);await noWrite(md,env,view);return 'actual Ctrl+B safely rejected despite geometry budget'}
 assert.equal(await isEnabled(env.f.locator(topcmd('bold')).first()),false,'over-budget command must not be advertised')
 await noWrite(md,env,view);return 'visible top command disabled, no edit'
}
if(test==='oversize-controls')for(const via of ['key','top'])add('oversizeControls',{mode:'sv',k:'long-source-independent',via})
async function sourceBoundary({k,md,want,anchors,via='key'}){
 const env=await mount('sv',md),{pane}=env;const from=md.indexOf(anchors[0]),to=md.indexOf(anchors[1])
 assert.ok(from>=0&&to>from);await pane.focus();await pane.evaluate((e,[a,b])=>e.setSelectionRange(a,b-1,'forward'),[from,to]);await p.keyboard.press('Shift+ArrowRight')
 assert.deepEqual(await pane.evaluate(e=>[e.selectionStart,e.selectionEnd]),[from,to])
 await settle(env);const view=await liveProjection(env)
 if(want===null){await command(env,'bold',via,false);await noWrite(md,env,view);return 'rejected'}
 // At a budget edge, it is acceptable to refuse, but never approve a partial edit.
 const on=via==='key'||await isEnabled(env.f.locator(via==='float'?floatcmd('bold'):topcmd('bold')).first())
 if(on)await command(env,'bold',via,true)
 await frames(env.f,6);const result=await state()
 if(result.value===md){assert.deepEqual(result.events,[]);assert.equal(await liveProjection(env),view);assert.ok(via==='key'||!on);return 'rejected'}
 assert.equal(result.value,want);await p.keyboard.press('Control+z');await expectMd(md);await p.keyboard.press('Control+y');await expectMd(want);return 'exact'
}
if(test==='boundaries')for(const via of ['key','float','top']){
 for(const mode of modes)add('overflowWindow',{mode,via,k:'E014-compatible-513'})
 for(const n of [127,128,129]){const rows=Array.from({length:n},(_,i)=>'r'+i+'x');const md=rows.map(v=>'- '+v).join('\n')+'\n\nAfter';
  add('sourceBoundary',{mode:'sv',k:'parts'+n,md,want:n>128?null:rows.map(v=>'- **'+v+'**').join('\n')+'\n\nAfter',anchors:['r0x','\n\nAfter'],via})}
 for(const n of [511,512,513]){const tail=Array.from({length:n-2},(_,i)=>'tail'+i).join('\n\n');const md='# Alpha\n\nBravo\n\n'+tail;
  add('sourceBoundary',{mode:'sv',k:'roots'+n,md,want:n>512?null:md.replace('Bravo','**Bravo**'),anchors:['Alpha','\n\ntail'],via})}
 add('sourceBoundary',{mode:'sv',k:'zero-character-next-heading',md:'Alpha\n\n# Next\n\nAfter',want:'**Alpha**\n\n# Next\n\nAfter',anchors:['Alpha','# Next'],via})
 add('sourceBoundary',{mode:'sv',k:'long-line',md:'# Alpha\n\nBravo'+'x'.repeat(4097)+'\n\nAfter',want:null,anchors:['Alpha','\n\nAfter'],via})
 add('sourceBoundary',{mode:'sv',k:'long-source',md:'# Alpha\n\nBravo\n\n'+Array.from({length:130},(_,i)=>'t'+i+'x'.repeat(1024)).join('\n\n'),want:null,anchors:['Alpha','\n\nt0'],via})
}
if(test==='history')for(const mode of modes){add('chain',{mode});add('linkHistory',{mode});add('refusedHistory',{mode});add('clearNoopHistory',{mode})}
if(test==='safety')for(const cmd of ['up','down','remove'])for(const detached of [false,true])add('staleNative',{mode:'wysiwyg',k:'old-button',cmd,detached})
try{
 if(process.env.LOCALMD_CROSS_MATCH){const wanted=new RegExp(process.env.LOCALMD_CROSS_MATCH);for(let i=list.length-1;i>=0;i--){const {src,...label}=list[i];if(!wanted.test(JSON.stringify(label)))list.splice(i,1)}assert.ok(list.length,'no matching case')}
 if(process.env.LOCALMD_CROSS_OFFSET){const n=Number(process.env.LOCALMD_CROSS_OFFSET);assert.ok(Number.isInteger(n)&&n>=0);list.splice(0,n);report.offset=n}
 if(process.env.LOCALMD_CROSS_LIMIT){const n=Number(process.env.LOCALMD_CROSS_LIMIT);assert.ok(Number.isInteger(n)&&n>0);list.splice(n);report.limit=n}
 report.casesSelected=list.length;report.filter=filter??null;report.match=process.env.LOCALMD_CROSS_MATCH??null;assert.ok(list.length,'no actual cases after filters and offset');
 for(const [i,c] of list.entries()){
  const {src,md,want,...label}=c,record={...label},start=performance.now(),fallbackBefore=gestureFallbacks;try{record.result=await ({legal,safety,switch:switching,chain:({mode})=>chain(mode),linkHistory:({mode})=>linkHistory(mode),refusedHistory:({mode})=>refusedHistory(mode),clearNoopHistory:({mode})=>clearNoopHistory(mode),staleNative,sourceBoundary,closed,toggle,special,taskMarkers,overflowWindow,oversizeControls})[c.kind](c)??'pass'}
  catch(e){record.error=String(e?.message??e).slice(0,1400);try{record.failureState=await state();record.failureDom=await p.frames()[1]?.evaluate(()=>({selection:getSelection()?.toString(),active:document.activeElement?.outerHTML.slice(0,420),pane:[...document.querySelectorAll('.vditor-reset')].map(n=>n.innerHTML.slice(0,1400)),panels:[...document.querySelectorAll('.vditor-panel--none')].filter(e=>e.offsetWidth).map(n=>n.outerHTML.slice(0,1600))}))}catch{};console.error('FAIL',JSON.stringify(label),record.error,JSON.stringify(record.failureState))}
  record.ms=Math.round(performance.now()-start);if(gestureFallbacks!==fallbackBefore)record.caretKeyFallbacks=gestureFallbacks-fallbackBefore;report.gestureFallbacks=gestureFallbacks;report.freshFrames=seq;report.completedAt=new Date().toISOString();report.checks.push(record);if((i+1)%24===0||record.error){if(out)await writeFile(out,JSON.stringify(report,null,2));console.log(i+1+'/'+list.length,'failures',report.checks.filter(x=>x.error).length)}
  if(record.error&&process.env.LOCALMD_CROSS_FAIL_FAST==='1')break
 }
 const failed=report.checks.filter(x=>x.error)
 console.log(JSON.stringify({suite:test,n:report.checks.length,failed:failed.length,errors:report.pageErrors}))
 assert.deepEqual(report.pageErrors,[]);assert.equal(failed.length,0,failed.slice(0,2).map(r=>r.error).join('\n'));assert.equal(report.checks.length,list.length)
}finally{if(out)await writeFile(out,JSON.stringify(report,null,2));await b.close()}