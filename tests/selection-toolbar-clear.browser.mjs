import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'

const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const origin='http://127.0.0.1:17680'
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const results=[]
try{
 const p=await browser.newPage({viewport:{width:1040,height:680}})
 const errors=[];p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0}</style>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
 await p.goto(origin+'/')
 async function mount(mode,md){
  await p.evaluate(({mode,md})=>{window.fx?.port.close();document.querySelector('iframe')?.remove()
   const frame=document.createElement('iframe'),channel=new MessageChannel();frame.src='/editor.html';frame.setAttribute('sandbox','allow-scripts')
   const fx=window.fx={port:channel.port1,md,ready:false};fx.port.onmessage=({data})=>{
    if(data.type==='hello')fx.port.postMessage({type:'state',value:md,mode,readOnly:false,history:{domain:'clear-'+mode,seq:1,editable:true,requestFloor:0}})
    if(data.type==='change')fx.md=data.value;if(data.type==='ready')fx.ready=true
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
  ['existing code','> Learn `beta` here','blockquote p'],
  ['existing duplicate','> first **beta**\n\n> second **beta**','blockquote p','beta',2],
  ['CN','我们关注这里的格式细节。','p','这里'],
  ['large', 'Learn beta here\n\n'+Array.from({length:520},(_,i)=>'Paragraph '+i).join('\n\n'),'p'],
 ]
 for(const mode of ['wysiwyg','ir','sv'])for(const [name,md,selector,target='beta',nth=1] of cases){
  try{
   const {pane,bar}=await mount(mode,md)
   if(mode==='sv'){
    await pane.focus();await p.keyboard.press('Control+Home')
    const at=nth===1?md.indexOf(target):md.indexOf(target,md.indexOf(target)+target.length)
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
    if(mode==='ir'&&name==='existing link'){
     // Focusing the link exposes the IR syntax and moves its label. Measure
     // the visible word again, then double-click it as a reader would.
     await p.mouse.click((xy[0].x+xy[1].x)/2,xy[0].y);xy=await points()
     await p.mouse.dblclick((xy[0].x+xy[1].x)/2,xy[0].y)
    }else{await p.mouse.move(xy[0].x,xy[0].y);await p.mouse.down();await p.mouse.move(xy[1].x,xy[1].y,{steps:5});await p.mouse.up()}
   }
   await bar.waitFor({timeout:3500});await bar.locator("xpath=self::*[not(@aria-busy='true')]").waitFor({state:'visible'})
   const bold=bar.locator('[data-format=bold]'),italic=bar.locator('[data-format=italic]'),clear=bar.locator('[data-quick-convert=clear]')
   const before=await p.evaluate(()=>fx.md)
   if(name.startsWith('existing')){
    const expect=name==='existing heading'?before.replace('***beta***','beta'):name==='existing link'?before.replace('[beta](https://example.com)','beta'):name==='existing code'?before.replace('`beta`','beta'):before.replace('second **beta**','second beta')
    assert.ok(await clear.isEnabled(),'clear disabled for existing markup');await clear.click();await wait(expect,'clear existing format')
    await p.keyboard.press('Control+z');await wait(before,'undo existing');await p.keyboard.press('Control+y');await wait(expect,'redo existing')
    results.push({mode,name,ok:true});console.log('PASS',mode,name);continue
   }
   if(name==='heading'&&mode==='wysiwyg'){
    // Headings inherit bold CSS; Chromium's native bold may emit only a
    // normal-weight span. An actual emphasis operation must still clear.
    await italic.click();await wait(before.replace(target,'*'+target+'*'),'heading italic')
    assert.ok(await clear.isEnabled(),'clear disabled after italic');await clear.click();await wait(before,'clear heading')
    results.push({mode,name,ok:true});console.log('PASS',mode,name);continue
   }
   assert.ok(await bold.isEnabled(),'bold disabled');await bold.click()
   const withBold=before.replace(target,'**'+target+'**');await wait(withBold,'bold')
   assert.ok(await clear.isEnabled(),'clear disabled after bold');await clear.click();await wait(before,'clear or redo')
   assert.ok(await bar.isVisible(),'toolbar lost selection after clear')
   await italic.click();const withItalic=before.replace(target,'*'+target+'*');await wait(withItalic,'italic')
   await bold.click();await wait(before.replace(target,'***'+target+'***'),'layered bold or undo')
   assert.ok(await clear.isEnabled(),'clear disabled after layered marks');await clear.click();await wait(before,'clear or redo')
   await p.keyboard.press('Control+z');await wait(before.replace(target,'***'+target+'***'),'layered bold or undo');await p.keyboard.press('Control+y');await wait(before,'clear or redo')
   results.push({mode,name,ok:true});console.log('PASS',mode,name)
  }catch(e){results.push({mode,name,ok:false,reason:e.message.split('\n')[0]});console.log('FAIL',mode,name,e.message.split('\n')[0])}
 }
 assert.deepEqual(errors,[]);assert.ok(results.every(r=>r.ok),JSON.stringify(results.filter(r=>!r.ok)))
}finally{await browser.close()}

