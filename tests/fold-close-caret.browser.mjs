// Regression for closed-fold native range relocation. All editable operations use
// trusted browser clicks, keyboard and the normal iframe host protocol.
// No injected caret/range, DOM mutation or source mutation from the test host.
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
const artifact=resolve(process.env.QA_ARTIFACT||resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'))
const report=process.env.QA_REPORT?resolve(process.env.QA_REPORT):null,html=await readFile(artifact,'utf8')
const out={artifact,sha256:createHash('sha256').update(html).digest('hex'),rows:[],errors:[],external:[]}
const mark=String.fromCharCode(96)+'lmd:toggle'+String.fromCharCode(96)
const normal=['BeforeAnchor','','- '+mark+' OuterTitle','  - OuterChildAnchor','  - '+mark+' InnerTitle','    - DeepChildAlpha','    - DeepChildBeta','  - OuterTailAnchor','','AfterAnchor'].join('\n')
const browser=await chromium.launch({headless:true,...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:'chrome'})})
out.chrome=browser.version()
const page=await browser.newPage({viewport:{width:1280,height:900}})
page.setDefaultTimeout(10000);page.on('pageerror',e=>out.errors.push(e.message))
const host='http://127.0.0.1:17681'
await page.route('**/*',r=>{
 const u=new URL(r.request().url())
 if(u.origin===host&&u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'})
 if(u.origin===host&&u.pathname==='/editor.html')return r.fulfill({contentType:'text/html;charset=utf-8',body:html})
 out.external.push(u.origin);return r.abort()
})
await page.goto(host)
let id=0
async function mount(mode,md,{readOnly=false,reading=false}={}){
 await page.evaluate(({mode,md,readOnly,reading,id})=>{
  window.F?.port.close();document.querySelector('iframe')?.remove()
  const el=document.createElement('iframe');el.src='/editor.html?id='+id;el.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel(),f=window.F={port:port1,events:[],latest:md,changes:[]}
  port1.onmessage=({data})=>{f.events.push(data.type)
   if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact',reading})
    port1.postMessage({type:'state',mode,readOnly,allowMarkdownConversion:false,value:md,history:{domain:'fold-caret-'+id,seq:1,editable:!readOnly,requestFloor:0}})
   }
   if(data.type==='change'){f.latest=data.value;f.changes.push({value:data.value,revision:data.revision})}
  }
  el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'fold-caret-'+id},'*',[port2]);document.body.append(el)
 },{mode,md,readOnly,reading,id:++id})
 await page.waitForFunction(()=>F.events.includes('ready'))
 const f=page.frames()[1],pane=f.locator(reading?'.vditor-preview > .vditor-reset:visible':'.vditor-'+mode+' > .vditor-reset:visible')
 await pane.waitFor()
 const outer=f.locator('.lmd-disclosure[aria-label$="OuterTitle"]'),inner=f.locator('.lmd-disclosure[aria-label$="InnerTitle"]')
 await outer.waitFor({state:'visible'});await inner.waitFor({state:'visible'})
 assert.equal(await outer.getAttribute('aria-expanded'),'true')
 assert.equal(await inner.getAttribute('aria-expanded'),'true')
 return {f,pane,outer,inner}
}
async function settle(f){
 await f.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))))
 // The production input/history group settles asynchronously. No artificial
 // replacement or injected selection is used; events are sampled after settle.
 await page.waitForTimeout(170)
}
async function position(pane,word,edge='middle'){
 const xy=await pane.evaluate((el,{word,edge})=>{
  const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
  for(let n;n=walker.nextNode();){
   const i=n.data.indexOf(word)
   if(i<0||n.parentElement?.closest('.vditor-ir__marker,[data-lmd-fold-token],[contenteditable=false]'))continue
   const r=new Range();const at=i+(edge==='start'?0:edge==='end'?word.length-1:Math.floor(word.length/2))
   r.setStart(n,at);r.setEnd(n,at+1)
   const box=r.getBoundingClientRect()
   if(!box.width||!box.height)continue
   return [edge==='start'?box.left+.2:edge==='end'?box.right-.2:box.x+box.width/2,box.y+box.height/2]
  }
  throw Error('visible text not found: '+word)
 },{word,edge})
 const box=await page.locator('iframe').boundingBox();assert.ok(box)
 await page.mouse.click(box.x+xy[0],box.y+xy[1])
}
function current(){return page.evaluate(()=>({value:F.latest,changes:F.changes,events:F.events.filter(e=>e==='change'||e==='save')}))}
const prefix='FOLDPROBEQ'
async function snapshot(f,pane){
 const selection=await pane.evaluate(el=>{
  const s=getSelection(),describe=(n,o)=>{
   if(!n)return null
   let e=n instanceof Element?n:n.parentElement
   const hidden=e?.closest('li[data-lmd-fold=closed] > [data-lmd-fold-body]')
   const a=e?.closest('li[data-lmd-fold]')
   let box
   try{const r=new Range();r.setStart(n,o);r.collapse(true);const b=r.getBoundingClientRect();box={x:b.x,y:b.y,w:b.width,h:b.height}}catch{}
   return {text:n instanceof Text?n.data:e?.tagName,offset:o,inPane:el.contains(n),hidden:!!hidden,
    fold:a?.getAttribute('data-lmd-fold'),nodeConnected:n.isConnected,box}
  }
  const active=document.activeElement
  return {anchor:describe(s?.anchorNode,s?.anchorOffset),focus:describe(s?.focusNode,s?.focusOffset),
   collapsed:s?.isCollapsed,text:s?.toString(),rangeCount:s?.rangeCount,activeInPane:!!active&&el.contains(active),
   active:active?{tag:active.tagName,className:active.className,role:active.getAttribute('role'),label:active.getAttribute('aria-label')}:null,
   editable:el.isContentEditable,bodyHiddenCount:el.querySelectorAll('li[data-lmd-fold=closed] > [data-lmd-fold-body]').length}
 })
 return {...selection,host:await current(),guard:await f.locator('#guard').isVisible()}
}
const hiddenActive=s=>!!s.activeInPane&&!!(s.anchor?.hidden||s.focus?.hidden)
const hiddenRaw=(md,target)=>md.split('\n').slice(...(target==='outer'?[3,8]:[5,7])).join('\n')
async function focusReturn(mode,target,dir){
 const {f,pane,outer,inner}=await mount(mode,normal)
 const button=target==='outer'?outer:inner
 await position(pane,'DeepChildAlpha','middle')
 const before=await snapshot(f,pane)
 assert.equal(before.anchor?.inPane,true)
 await button.click();await settle(f)
 const afterClose=await snapshot(f,pane),steps=[]
 assert.equal(afterClose.host.value,normal)
 for(let n=0;n<30;n++){
  await page.keyboard.press(dir)
  await settle(f)
  const s=await snapshot(f,pane)
  steps.push({key:dir,...s})
  if(s.activeInPane)break
 }
 const active=steps.find(s=>s.activeInPane),risks=[]
 assert.ok(active,'Tab traversal must actually return to the editor')
 if(active&&hiddenActive(active))risks.push('keyboard-focus-return-activated-hidden-caret')
 let afterInput,afterUndo,afterRedo,undoExact
 // A normal focus return with a valid visible caret also may type: compare
 // the location of an actual marker against hidden-body source.
 if(active){await page.keyboard.type(prefix);await settle(f);afterInput=await snapshot(f,pane)
  if(afterInput.host.value!==normal){
   if(hiddenRaw(afterInput.host.value,target)!==hiddenRaw(normal,target))risks.push('focus-return-edited-hidden-body')
   await page.keyboard.press('Control+z');await settle(f);afterUndo=await snapshot(f,pane);undoExact=afterUndo.host.value===normal
   if(!undoExact)risks.push('undo-failed')
   await page.keyboard.press('Control+y');await settle(f);afterRedo=await snapshot(f,pane)
   assert.equal(afterRedo.host.value,afterInput.host.value,'redo restores the exact visible-title edit')
   assert.equal(hiddenActive(afterRedo),false)
   await page.keyboard.press('Control+z');await settle(f);assert.equal((await current()).value,normal)
  }
 }
 out.rows.push({mode,case:'focus-return',target,dir,before,afterClose,steps,afterInput,afterUndo,afterRedo,undoExact,risks})
 assert.equal(afterClose.active?.tag,'BUTTON','disclosure focus remains keyboard accessible')
 assert.equal(afterClose.anchor?.hidden,false,'fold close moves the saved selection to a visible title')
 assert.equal(active.anchor?.hidden,false,'focus return must not reactivate a hidden caret')
 assert.equal(afterInput.host.value,normal.replace(target==='outer'?'OuterTitle':'InnerTitle',target==='outer'?'OuterTitle'+prefix:'InnerTitle'+prefix),'typing is visible and exactly confined to the title')
 assert.equal(undoExact,true,'one undo restores source')
 assert.equal(hiddenActive(afterUndo),false,'undo must not activate hidden selection')
 assert.deepEqual(risks,[])
}
async function toolbarCase(mode,target,selection,action){
 const {f,pane,outer,inner}=await mount(mode,normal)
 const button=target==='outer'?outer:inner
 await position(pane,'DeepChildAlpha','middle')
 if(selection)for(let i=0;i<4;i++)await page.keyboard.press('Shift+ArrowRight')
 await settle(f)
 const before=await snapshot(f,pane)
 await button.click();await settle(f)
 const afterClose=await snapshot(f,pane)
 const control=f.locator('.vditor-toolbar button[data-type="'+action+'"]').first()
 let available=await control.isVisible()&&await control.isEnabled(),afterAction,undoExact,risks=[]
 if(available){
  await control.click();await settle(f);afterAction=await snapshot(f,pane)
  const changed=afterAction.host.value!==normal
  if(changed){
   if(hiddenRaw(afterAction.host.value,target)!==hiddenRaw(normal,target))risks.push('toolbar-modified-fold-body-while-closed')
   await page.keyboard.press('Control+z');await settle(f);undoExact=(await current()).value===normal
   if(!undoExact)risks.push('undo-failed')
  }
  if(hiddenActive(afterAction)){
   risks.push('toolbar-refocus-activated-hidden-caret')
   await page.keyboard.type(prefix);await settle(f)
   const typed=await snapshot(f,pane)
   if(typed.host.value!==normal)risks.push('post-toolbar-typing-modified-source')
   afterAction={...afterAction,typed}
  }
 }
 out.rows.push({mode,case:'toolbar',target,selection,action,available,before,afterClose,afterAction,undoExact,risks})
 assert.equal(afterClose.active?.tag,'BUTTON')
 assert.equal(afterClose.anchor?.hidden,false)
 assert.equal(afterClose.collapsed,true,'selection endpoints hidden by the close are safely collapsed')
 assert.ok(available,'exercise real toolbar')
 assert.equal(hiddenRaw(afterAction.host.value,target),hiddenRaw(normal,target),'hidden body stays exact')
 assert.equal(hiddenActive(afterAction),false,'toolbar cannot reactivate hidden caret')
 if(afterAction.host.value!==normal)assert.equal(undoExact,true)
 assert.deepEqual(risks,[])
}
try{
 for(const mode of (process.env.QA_MODES||'wysiwyg,ir').split(',')){
  for(const target of (process.env.QA_TARGETS||'outer,inner').split(',')){
   for(const dir of ['Shift+Tab','Tab']){
    await focusReturn(mode,target,dir)
    console.log(mode,target,dir,'risk',out.rows.at(-1).risks.join(',')||'none')
    if(report)await writeFile(report,JSON.stringify(out,null,1))
   }
   for(const action of (process.env.QA_ACTIONS||'bold,italic').split(',')){
    for(const selection of [true,false]){
     await toolbarCase(mode,target,selection,action)
     const r=out.rows.at(-1)
     console.log(mode,target,action,'range',selection,'available',r.available,'risk',r.risks.join(',')||'none')
     if(report)await writeFile(report,JSON.stringify(out,null,1))
    }
   }
  }
 }
 assert.deepEqual(out.errors,[]);assert.deepEqual(out.external,[])
}finally{await browser.close();if(report)await writeFile(report,JSON.stringify(out,null,1))}

