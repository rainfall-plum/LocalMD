// Independent P0 high-risk controls not covered by the matrix: detached
// closures, pre-selectionchange races, direct table keys and valid single
// actions. All content and MessageChannel state are disposable.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html')),host='http://127.0.0.1:17681'
const browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})
const page=await browser.newPage({viewport:{width:1120,height:850}}),errors=[],passes=[]
page.setDefaultTimeout(4000);page.on('pageerror',e=>errors.push(String(e)))
const shell='<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0}</style>'
await page.route('**/*',r=>r.request().url()===host+'/'?r.fulfill({contentType:'text/html',body:shell}):r.request().url()===host+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
const doc='Before\n\nAlpha\n\nBravo\n\n| First | Last |\n| --- | --- |\n| One | Two |\n| Three | Four |\n\nAfter\n'
let seq=0
async function mount(md=doc,auto=true,mode='wysiwyg'){
 await page.evaluate(({md,auto,mode,seq})=>{
   window.F?.port.close();document.querySelector('iframe')?.remove()
   const e=document.createElement('iframe');e.src='/editor.html';e.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel();const F=window.F={value:md,writes:[],port:port1,ready:false}
   port1.onmessage=({data})=>{
     if(data.type==='hello'){port1.postMessage({type:'appearance',toolbar:'full',theme:'light'});port1.postMessage({type:'state',mode,value:md,allowMarkdownConversion:true,readOnly:false,history:{domain:'native-'+seq,editable:true,requestFloor:0,seq:1}})}
     if(data.type==='ready'){port1.postMessage({type:'autoContextPanel',enabled:auto});port1.postMessage({type:'selectionToolbar',enabled:false});F.ready=true}
     if(data.type==='change'){F.value=data.value;F.writes.push(data.value)}
   }
   e.onload=()=>e.contentWindow.postMessage({type:'connect',challenge:'native-'+seq},'*',[port2]);document.body.append(e)
 },{md,auto,mode,seq:++seq})
 await page.waitForFunction(()=>F.ready)
 const f=page.frames()[1],pane=f.locator('.vditor-'+mode+'>.vditor-reset:visible'),panel=f.locator('.vditor-wysiwyg>.vditor-panel--none[data-top]')
 await pane.waitFor();return {f,pane,panel}
}
async function unchanged(md){
 await page.waitForTimeout(260)
 assert.deepEqual(await page.evaluate(()=>[F.value,F.writes]),[md,[]],'refusal changed Markdown or published an input')
}
async function match(md){try{await page.waitForFunction(md=>F.value===md,md)}catch(error){
 const actual=await page.evaluate(()=>({source:F.value,writes:F.writes.length}))
 const f=page.frames()[1],state=await f.evaluate(()=>({text:document.querySelector('.vditor-wysiwyg>.vditor-reset')?.innerText,sel:getSelection()?.toString(),p:document.querySelector('.vditor-wysiwyg>.vditor-panel--none[data-top]')?.outerHTML.slice(0,250)}))
 throw Error(JSON.stringify({expected:md,actual,state,passes}),{cause:error})
}}
const btn=(panel,id)=>panel.locator('button[data-type='+id+']')
try{
 await page.goto(host)
 // Without waiting for an asynchronous selectionchange, retarget the actual
 // editor selection then invoke Vditor's already-created, mutable closure.
 for(const action of ['remove','up','down']){
   const {f,pane,panel}=await mount()
   await pane.getByText('Bravo',{exact:true}).click();await btn(panel,action).waitFor()
   const stale=await btn(panel,action).elementHandle()
   await pane.evaluate(el=>{
     const p=[...el.children].filter(n=>n.tagName==='P')
     getSelection().setBaseAndExtent(p[1].firstChild,1,p[2].firstChild,3)
   })
   await stale.evaluate(b=>b.click())
   await unchanged(doc)
   assert.equal(await panel.isVisible(),false)
   // Following a real click the old button is detached, but still retains
   // its original onclick. Programmatic activation must not call that body.
   await pane.getByText('After',{exact:true}).click();await panel.waitFor()
   await f.waitForFunction(b=>!b.isConnected,stale)
   await stale.evaluate(b=>b.click());await unchanged(doc)
   passes.push('pre-refresh & detached '+action)
 }
 for(const mode of ['wysiwyg','ir']){
   const {pane}=await mount(doc,false,mode)
   const old=await pane.evaluate(el=>el.querySelector('table').outerHTML)
   await pane.locator('tbody td').first().click()
   await pane.evaluate(el=>{
     const w=t=>{const it=document.createTreeWalker(t,NodeFilter.SHOW_TEXT);let n;while((n=it.nextNode()))if(n.data.includes('One')||n.data.includes('Four'))return n;throw Error('missing cell witness')}
     const cells=el.querySelectorAll('tbody td'),a=w(cells[0]),z=w(cells[3])
     getSelection().setBaseAndExtent(z,z.length,a,0)
   })
   for(const key of ['Control+-','Control+Shift+=','Control+Shift+f'])await page.keyboard.press(key)
   await unchanged(doc)
   assert.equal(await pane.evaluate(el=>el.querySelector('table').rows.length),3)
   assert.equal(await pane.evaluate(el=>el.querySelectorAll('table tr')[1].cells.length),2)
   assert.ok(old.includes('Four'));passes.push(mode+' direct table mutation keys')
 }
 for(const auto of [true,false]){
   const {pane,panel}=await mount(doc,auto)
   await pane.getByText('Bravo',{exact:true}).click();await page.waitForTimeout(270)
   assert.equal(await panel.isVisible(),auto)
   await page.keyboard.press('Control+Shift+u');await match(doc.replace('Alpha\n\nBravo','Bravo\n\nAlpha'))
   await page.keyboard.press('Control+z');await match(doc)
   passes.push('single paragraph move and undo, auto='+auto)
 }
 {
   const {pane,panel}=await mount()
   const b=pane.getByText('Bravo',{exact:true})
   await b.click();await btn(panel,'remove').waitFor()
   const stale=await btn(panel,'remove').elementHandle()
   // End touches next block with no selected character. Vditor inserts its
   // wbr at the ordered raw start, so the reverse range cannot authorize a
   // stale action from the *other* paragraph.
   await pane.evaluate(el=>{const p=[...el.children].filter(n=>n.tagName==='P')
      getSelection().setBaseAndExtent(p[2].firstChild,0,p[1].firstChild,1)})
   await stale.evaluate(b=>b.click());await unchanged(doc)
   passes.push('half-open empty-touch selection never authorizes stale neighbor')
 }
 {
   const {f,pane,panel}=await mount()
   const p=pane.getByText('Bravo',{exact:true})
   await p.click({clickCount:3});await f.waitForFunction(()=>getSelection()?.toString().trim()==='Bravo')
   await btn(panel,'up').waitFor();await unchanged(doc)
   await p.click();await page.keyboard.press('Home');await page.keyboard.press('Shift+End')
   assert.equal(await f.evaluate(()=>getSelection().toString()),'Bravo')
   await btn(panel,'up').waitFor();await unchanged(doc)
   await page.keyboard.press('Control+a')
   await f.waitForFunction(()=>getSelection().toString().includes('After'))
   await panel.waitFor({state:'hidden'})
   await page.keyboard.press('Control+Shift+x');await unchanged(doc)
   passes.push('triple-click / Shift+End single owner; Ctrl+A refuses structural delete')
 }
 {
   const {pane,panel}=await mount()
   const cell=pane.locator('tbody>tr').first().locator('td').first()
   await cell.click();await btn(panel,'down').waitFor()
   assert.equal(await btn(panel,'up').isDisabled(),true)
   assert.equal(await btn(panel,'down').isEnabled(),true)
   await btn(panel,'down').click()
   assert.equal(await pane.locator('tbody>tr').nth(1).locator('td').first().innerText(),'One')
   await page.keyboard.press('Control+z')
   await pane.locator('tbody>tr').first().getByText('One',{exact:true}).waitFor()
   // A previous table-number closure could delete cells, even after the
   // range had crossed them. Dispatch prior to selectionchange delivery.
   await cell.click();const field=panel.locator('input[type=number]').last()
   await field.waitFor()
   await field.evaluate(f=>{
     const cells=document.querySelectorAll('.vditor-wysiwyg>.vditor-reset tbody td')
     getSelection().setBaseAndExtent(cells[0].firstChild,0,cells[1].firstChild,1)
     f.value='1';f.dispatchEvent(new Event('input',{bubbles:true}))
   })
   assert.equal(await pane.locator('tbody>tr').first().locator('td').count(),2)
   passes.push('single-cell row neighbors + stale table dimensions refused')
 }
 {
   const md='Before\n\n- '+String.fromCharCode(96)+'lmd:toggle'+String.fromCharCode(96)+' Label\n  - Inner row\n\nAfter\n'
   const {pane,panel}=await mount(md)
   await pane.getByText('Before',{exact:true}).click();await btn(panel,'remove').waitFor()
   const old=await btn(panel,'remove').elementHandle()
   const token=pane.locator('[data-lmd-fold-token]').first()
   await token.waitFor({state:'attached'})
   await token.evaluate((el,b)=>{
     const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),node=walker.nextNode()
     if(!node||!node.length||getComputedStyle(el).display!=='none')throw Error('missing actual hidden fold marker')
     getSelection().setBaseAndExtent(node,0,node,node.length)
     if(getSelection().getRangeAt(0).startContainer!==node)throw Error('selection fixture not inside hidden token')
     b.click()
   },old)
   await page.keyboard.press('Shift');await page.waitForTimeout(240)
   assert.equal(await panel.isVisible(),false)
   await page.keyboard.press('Control+Shift+x');await unchanged(md)
   passes.push('hidden fold token: stale remove and explicit keyboard refuse')
 }
 assert.deepEqual(errors,[]);console.log('PASS native structural P0 controls '+passes.length+'/'+passes.length,passes)
}finally{await browser.close()}
