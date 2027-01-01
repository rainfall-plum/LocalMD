// Isolated regression for native WYS alignment shortcuts. Do not edit the
// historical table-keyboard suite: this additionally tests all three keys,
// selected cells, unsafe cross-cell selection, and undo.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const host='http://127.0.0.1:17681',html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'))
const md='| Key | Text | Tail |\n| :---: | ---: | :---: |\n| A | **Bravo** | C |\n'
const b=await chromium.launch({channel:'chrome'}),page=await b.newPage(),errors=[]
page.on('pageerror',e=>errors.push(String(e)));page.setDefaultTimeout(5000)
await page.route('**/*',r=>r.request().url()===host+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0}</style>'}):r.request().url()===host+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
let seq=0
async function mount(){
 await page.evaluate(({md,seq})=>{
   window.F?.port.close();document.querySelector('iframe')?.remove()
   const e=document.createElement('iframe');e.src='/editor.html';e.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel();const F=window.F={value:md,writes:[],port:port1,ready:false}
   port1.onmessage=({data})=>{
     if(data.type==='hello'){port1.postMessage({type:'appearance',toolbar:'full',theme:'light'});port1.postMessage({type:'state',mode:'wysiwyg',value:md,allowMarkdownConversion:true,readOnly:false,history:{domain:'table-align-'+seq,editable:true,requestFloor:0,seq:1}})}
     if(data.type==='ready'){port1.postMessage({type:'autoContextPanel',enabled:true});port1.postMessage({type:'selectionToolbar',enabled:false});F.ready=true}
     if(data.type==='change'){F.value=data.value;F.writes.push(data.value)}
   }
   e.onload=()=>e.contentWindow.postMessage({type:'connect',challenge:'align-'+seq},'*',[port2]);document.body.append(e)
 },{md,seq:++seq})
 await page.waitForFunction(()=>F.ready)
 const f=page.frames()[1],pane=f.locator('.vditor-wysiwyg>.vditor-reset:visible'),panel=f.locator('.vditor-wysiwyg>.vditor-panel--none[data-top]')
 await pane.waitFor();return {f,pane,panel}
}
const columns=pane=>pane.locator('thead th').evaluateAll(els=>els.map(e=>e.getAttribute('align')))
try{
 await page.goto(host)
 const cases=[['l','left'],['c','center'],['r','right']]
 for(const [key,alignment] of cases){
   const {pane,panel}=await mount()
   // Last-column right is the initial target state; switch the middle to a
   // different initial state when testing Ctrl+Shift+R so it is not a no-op.
   const target=pane.locator('tbody td').nth(1).locator('strong')
   await target.click()
   await panel.locator('button[data-type='+alignment+']').waitFor()
   if(alignment==='right'){
     await panel.locator('button[data-type=left]').click()
     await page.waitForTimeout(250)
     await target.click();await panel.locator('button[data-type=right]').waitFor()
     assert.deepEqual(await columns(pane),['center','left','center'])
   }
   await page.keyboard.press('Control+Shift+'+key);await page.waitForTimeout(270)
   assert.deepEqual(await columns(pane),['center',alignment,'center'])
   assert.equal(await target.innerText(),'Bravo')
   await page.keyboard.press('Control+z');await page.waitForTimeout(270)
   assert.deepEqual(await columns(pane),['center',alignment==='right'?'left':'right','center'])
   console.log('PASS WYS single-cell keyboard alignment + undo '+alignment)
 }
 for(const back of [false,true]){
   const {pane,panel}=await mount()
   await pane.locator('tbody td').nth(1).locator('strong').click()
   const retained=await panel.locator('button[data-type=left]').elementHandle()
   await pane.evaluate((el,back)=>{
     const cells=el.querySelectorAll('tbody td'),a=cells[0].firstChild,z=cells[1].querySelector('strong').firstChild
     getSelection().setBaseAndExtent(back?z:a,0,back?a:z,back?a.length:z.length)
   },back)
   await retained.evaluate(b=>b.click())
   for(const [key] of cases)await page.keyboard.press('Control+Shift+'+key)
   await page.waitForTimeout(270)
   assert.deepEqual(await columns(pane),['center','right','center'])
   assert.deepEqual(await page.evaluate(()=>F.writes),[])
   assert.equal(await panel.isVisible(),false)
   console.log('PASS cross-cell alignment shortcuts and stale button refused, backward='+back)
 }
 assert.deepEqual(errors,[])
}finally{await b.close()}
