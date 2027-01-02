import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'

const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680'
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const results=[],onlyCase=process.env.QA_CLEAR_CASE,skipRapid=process.env.QA_CLEAR_SKIP_RAPID==='1'
try{
 const p=await browser.newPage({viewport:{width:1040,height:680}})
 const errors=[];p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0}</style>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
 await p.goto(origin+'/')
 async function mount(mode,md){
  await p.evaluate(({mode,md})=>{window.fx?.port.close();document.querySelector('iframe')?.remove()
   const frame=document.createElement('iframe'),channel=new MessageChannel();frame.src='/editor.html';frame.setAttribute('sandbox','allow-scripts')
   const fx=window.fx={port:channel.port1,md,ready:false,changes:0,values:[]};fx.port.onmessage=({data})=>{
    if(data.type==='hello')fx.port.postMessage({type:'state',value:md,mode,readOnly:false,history:{domain:'clear-'+mode,seq:1,editable:true,requestFloor:0}})
    if(data.type==='change'){fx.md=data.value;fx.changes++;fx.values.push(data.value)}if(data.type==='ready')fx.ready=true
   }
   frame.onload=()=>frame.contentWindow.postMessage({type:'connect',challenge:'clear'},'*',[channel.port2]);document.body.append(frame)
  },{mode,md})
  await p.waitForFunction(()=>fx.ready);const f=p.frames()[1],pane=f.locator(mode==='sv'?'textarea:visible':'.vditor-'+mode+' > .vditor-reset:visible')
  await pane.waitFor();return {pane,bar:f.locator('.lmd-selection-toolbar')}
 }
 const wait=(md,phase)=>p.waitForFunction(md=>{
  const norm=s=>s.startsWith('|')?s.split('\n').map((x,i)=>x.split('|').map(c=>i===1?c.trim().replace(/-+/g,'-'):c.trim()).join('|')).join('\n'):s
  return norm(fx.md)===norm(md)
 },md,{timeout:2500}).catch(async()=>{throw Error(phase+': unexpected markdown: '+JSON.stringify((await p.evaluate(()=>fx.md)).slice(0,140)))})
 const cases=[
  ['heading','## Learn beta here','h2'],
  ['quote','> Learn beta here','blockquote p'],
  ['table','| Topic | Detail |\n| --- | --- |\n| one | Learn beta here |','td'],
  ['other markup','Learn beta here ![a](image.png)','p'],
  ['existing heading','## Learn ***beta*** here','h2'],
  ['existing link','> Learn [beta](https://example.com) here','blockquote p'],
  ['existing code','Prior mark text\n\n> Learn `beta` here','blockquote p'],
  ['existing duplicate','> first **beta**\n\n> second **beta**','blockquote p','beta',2],
  ['CN','我们关注这里的格式细节。','p','这里'],
  ['large', 'Learn beta here\n\n'+Array.from({length:520},(_,i)=>'Paragraph '+i).join('\n\n'),'p'],
 ]
 for(const mode of ['wysiwyg','ir','sv'])for(const [name,md,selector,target='beta',nth=1] of cases){
  if(onlyCase&&onlyCase!==name)continue
  try{
   const {pane,bar}=await mount(mode,md)
   const ready=()=>bar.locator("xpath=self::*[not(@aria-busy='true')]").waitFor({state:'visible'})
   const choose=async(target,nth,selector,source)=>{
   if(mode==='sv'){
    await pane.focus();await p.keyboard.press('Control+Home')
    const at=nth===1?source.indexOf(target):source.indexOf(target,source.indexOf(target)+target.length)
    for(let i=0;i<at;i++)await p.keyboard.press('ArrowRight')
    for(let i=0;i<target.length;i++)await p.keyboard.press('Shift+ArrowRight')
   }else{
    const points=()=>pane.evaluate((el,{selector,target,nth})=>{
     for(const row of el.querySelectorAll(selector)){
      const it=document.createTreeWalker(row,NodeFilter.SHOW_TEXT)
      for(let n=it.nextNode();n;n=it.nextNode()){
       const i=n.data.indexOf(target);if(i<0||n.parentElement.closest('.vditor-ir__marker'))continue
       if(--nth>0)continue
       const box=at=>{let r=document.createRange();r.setStart(n,at);r.collapse(true);let b=r.getBoundingClientRect();return {x:b.x,y:b.top+b.height/2}}
       return [box(i),box(i+target.length)]
      }
     }throw Error('missing selection')
    },{selector,target,nth})
    let xy=await points()
    if(mode==='ir'&&name==='existing link'||name==='existing code'&&target==='beta'){
     // Focusing a rich link/code can expose its syntax or reposition its
     // label. Measure the visible word again, then double-click it.
     await p.mouse.click((xy[0].x+xy[1].x)/2,xy[0].y);xy=await points()
     await p.mouse.dblclick((xy[0].x+xy[1].x)/2,xy[0].y)
    }else{await p.mouse.move(xy[0].x,xy[0].y);await p.mouse.down();await p.mouse.move(xy[1].x,xy[1].y,{steps:5});await p.mouse.up()}
   }
   await bar.waitFor({timeout:3500});await ready()
   }
   const bold=bar.locator('[data-format=bold]'),italic=bar.locator('[data-format=italic]'),clear=bar.locator('[data-quick-convert=clear]')
   if(name==='existing code'){
    // Clear removes ordinary marks, never a plain code span. Establish a
    // previous real edit so the next Ctrl+Z proves the no-op added no history step.
    await choose('Prior',1,'p',md);assert.ok(await bold.isEnabled())
    await bold.click();const marked=md.replace('Prior','**Prior**');await wait(marked,'seed previous real mark');await ready()
    // The retained previous toolbar can cover the next paragraph. Escape
    // explicitly dismisses it; this new gesture must select the code itself.
    await p.keyboard.press('Escape');await bar.waitFor({state:'hidden'})
    await choose(target,nth,selector,marked)
    const projected=()=>pane.evaluate(e=>{
     if(e instanceof HTMLTextAreaElement)return {text:e.value.slice(e.selectionStart,e.selectionEnd),start:e.selectionStart,end:e.selectionEnd}
     const sel=getSelection(),r=sel?.rangeCount===1?sel.getRangeAt(0):null
     if(!r)return {text:'',missing:true}
     const copy=r.cloneContents(),html=document.createElement('div');html.append(copy.cloneNode(true))
     copy.querySelectorAll('.vditor-ir__marker,[data-lmd-fold-token],[data-lmd-fold-view-id],[data-type="html-inline"],[contenteditable="false"]').forEach(n=>n.remove())
     return {text:(copy.textContent??'').replace(/[\u200b\r\n]/g,''),fragment:html.innerHTML,
      start:r.startOffset,end:r.endOffset,startParent:r.startContainer.parentElement?.outerHTML.slice(0,240),endParent:r.endContainer.parentElement?.outerHTML.slice(0,240)}
    })
    const selectionBefore=await projected(),prior=await p.evaluate(()=>({raw:fx.md,changes:fx.changes,values:fx.values.slice()}))
    if(prior.raw!==marked||selectionBefore.text!==target)throw Error('inline-code setup mismatch: '+JSON.stringify({expected:marked,prior,selectionBefore}))
    assert.ok(await clear.isEnabled(),'code-only clear must remain an allowed no-op')
    await clear.click();await ready();await p.waitForTimeout(350)
    const after=await p.evaluate(()=>({raw:fx.md,changes:fx.changes,values:fx.values.slice()})),selectionAfter=await projected()
    if(after.raw!==marked||after.changes!==prior.changes||selectionAfter.text!==target)
     throw Error('inline-code no-op mismatch: '+JSON.stringify({expected:marked,prior,after,selectionBefore,selectionAfter}))
    await p.keyboard.press('Control+z');await wait(md,'undo previous real mark, not no-op clear')
    await p.keyboard.press('Control+y');await wait(marked,'redo previous real mark, preserving code')
    results.push({mode,name,ok:true});console.log('PASS',mode,name);continue
   }
   await choose(target,nth,selector,md)
   const before=await p.evaluate(()=>fx.md)
   if(name.startsWith('existing')){
    const expect=name==='existing heading'?before.replace('***beta***','beta'):name==='existing link'?before.replace('[beta](https://example.com)','beta'):before.replace('second **beta**','second beta')
    assert.ok(await clear.isEnabled(),'clear disabled for existing markup');await clear.click();await wait(expect,'clear existing format')
    await p.keyboard.press('Control+z');await wait(before,'undo existing');await p.keyboard.press('Control+y');await wait(expect,'redo existing')
    results.push({mode,name,ok:true});console.log('PASS',mode,name);continue
   }
   if(name==='heading'&&mode==='wysiwyg'){
    // Headings inherit bold CSS; Chromium's native bold may emit only a
    // normal-weight span. An actual emphasis operation must still clear.
    await italic.click();await wait(before.replace(target,'*'+target+'*'),'heading italic');await ready()
    assert.ok(await clear.isEnabled(),'clear disabled after italic');await clear.click();await wait(before,'clear heading')
    results.push({mode,name,ok:true});console.log('PASS',mode,name);continue
   }
   assert.ok(await bold.isEnabled(),'bold disabled');await bold.click()
   const withBold=before.replace(target,'**'+target+'**');await wait(withBold,'bold');await ready()
   assert.ok(await clear.isEnabled(),'clear disabled after bold');await clear.click();await wait(before,'clear or redo')
   assert.ok(await bar.isVisible(),'toolbar lost selection after clear');await ready()
   await italic.click();const withItalic=before.replace(target,'*'+target+'*');await wait(withItalic,'italic');await ready()
   await bold.click();await wait(before.replace(target,'***'+target+'***'),'layered bold or undo');await ready()
   assert.ok(await clear.isEnabled(),'clear disabled after layered marks');await clear.click();await wait(before,'clear or redo')
   await p.keyboard.press('Control+z');await wait(before.replace(target,'***'+target+'***'),'layered bold or undo');await p.keyboard.press('Control+y');await wait(before,'clear or redo')
   results.push({mode,name,ok:true});console.log('PASS',mode,name)
  }catch(e){results.push({mode,name,ok:false,reason:e.message.split('\n')[0]});console.log('FAIL',mode,name,e.message.split('\n')[0])}
 }
 // A supported partial ordinary paragraph has a proved enabled no-op
 // Clear before the mark. Two physical clicks without locator waits must
 // perform the two intended explicit edits, even if readiness is pending.
 if(!skipRapid&&(!onlyCase||onlyCase==='rapid proved clear'))try{
  const md='Alpha Needle here',marked='Alpha **Needle** here',{pane,bar}=await mount('wysiwyg',md)
  const xy=await pane.locator('p').first().evaluate(e=>{const t=e.firstChild,r=new Range();r.setStart(t,6);r.setEnd(t,12);const q=r.getBoundingClientRect();return [q.x+q.width/2,q.y+q.height/2]})
  await p.mouse.dblclick(...xy);await bar.locator("xpath=self::*[not(@aria-busy='true')]").waitFor({state:'visible'})
  const bold=bar.locator('[data-format=bold]'),clear=bar.locator('[data-quick-convert=clear]')
  assert.ok(await bold.isEnabled()&&await clear.isEnabled(),'fixture must begin with the proved ordinary clear capability')
  const center=async button=>{const q=await button.boundingBox();assert.ok(q);return [q.x+q.width/2,q.y+q.height/2]}
  const bxy=await center(bold),cxy=await center(clear),prior=await p.evaluate(()=>fx.values.length)
  await p.mouse.click(...bxy);await p.mouse.click(...cxy)
  await p.waitForFunction(({prior,md,marked})=>fx.values.length>=prior+2&&fx.md===md&&fx.values[prior]===marked,{prior,md,marked})
  assert.deepEqual(await p.evaluate(prior=>fx.values.slice(prior),prior),[marked,md],'rapid clear did not execute exactly the two intended transactions')
  assert.ok(await bar.isVisible());await p.keyboard.press('Control+z');await wait(marked,'undo rapid clear');await p.keyboard.press('Control+y');await wait(md,'redo rapid clear')
  results.push({mode:'wysiwyg',name:'rapid proved clear',ok:true});console.log('PASS wysiwyg rapid proved clear')
 }catch(e){results.push({mode:'wysiwyg',name:'rapid proved clear',ok:false,reason:e.message.split('\n')[0]});console.log('FAIL wysiwyg rapid proved clear',e.message.split('\n')[0])}
 assert.ok(results.length>0,'unknown QA_CLEAR_CASE');console.log('Clear cases',results.length,'passed',results.filter(r=>r.ok).length)
 assert.deepEqual(errors,[]);assert.ok(results.every(r=>r.ok),JSON.stringify(results.filter(r=>!r.ok)))
}finally{await browser.close()}

