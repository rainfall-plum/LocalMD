// One known opt-in reference-def projection; real Chrome input only.
// Run serially against built editor: node tests/reference-gap.browser.mjs
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR??'dist/web','editor.html'))
const host='http://127.0.0.1:17681',b=await chromium.launch({channel:'chrome'})
const p=await b.newPage({viewport:{width:1250,height:850}}),errors=[]
p.setDefaultTimeout(5000);p.on('pageerror',err=>errors.push(err.message))
await p.addInitScript(()=>{
 if(window===parent)return
 let decorate
 Object.defineProperty(window,'localLute',{configurable:true,get(){return decorate},set(fn){decorate=(...args)=>{const lute=fn(...args);window.referenceTestLute=lute;return lute}}})
})
await p.route('**/*',r=>r.request().url()===host+'/'?r.fulfill({contentType:'text/html',body:'<style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'}):r.request().url()===host+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
await p.goto(host+'/')
let serial=0
async function mount(md,allow=true){
 await p.evaluate(({md,id,allow})=>{
  window.Q?.port.close();document.querySelector('iframe')?.remove()
  const frame=document.createElement('iframe');frame.src='/editor.html';frame.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel(),q=window.Q={port:port1,md,changes:[],ready:false}
  port1.onmessage=({data})=>{
   if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
    port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,value:md,allowMarkdownConversion:allow,history:{domain:'ref-gap-'+id,seq:1,editable:true,requestFloor:0}})
   }else if(data.type==='ready')q.ready=true
   else if(data.type==='change'){q.md=data.value;q.changes.push(data.value)}
  }
  frame.onload=()=>frame.contentWindow.postMessage({type:'connect',challenge:'ref-gap-'+id},'*',[port2]);document.body.append(frame)
 },{md,id:++serial,allow})
 await p.waitForFunction(()=>Q.ready)
 const f=p.frames()[1],pane=f.locator('.vditor-wysiwyg>.vditor-reset:visible'),bar=f.locator('.lmd-selection-toolbar')
 await pane.waitFor();return {f,pane,bar}
}
async function pick(env){
 const target=env.pane.locator('p').filter({hasText:'Select Needle here now.'})
 const point=await target.evaluate(el=>{const r=new Range();r.setStart(el.firstChild,7);r.setEnd(el.firstChild,13);const box=r.getBoundingClientRect();return [box.x+box.width/2,box.y+box.height/2]})
 await p.mouse.dblclick(...point);await env.bar.waitFor();await env.bar.locator("xpath=self::*[not(@aria-busy='true')]").waitFor()
}
async function exact(env,expected){
 await p.waitForFunction(md=>Q.md===md,expected).catch(async err=>{throw Error(JSON.stringify({error:err.message,actual:(await p.evaluate(()=>Q.md)).slice(0,320),expected:expected.slice(0,320)}))})
 const actual=await p.evaluate(()=>Q.md)
 assert.equal(actual,expected)
 const [a,z]=await env.f.evaluate(([a,z])=>[window.referenceTestLute.RenderJSON(a),window.referenceTestLute.RenderJSON(z)],[actual,expected])
 assert.equal(a,z,'full exact source AST')
}
const def='[topic]: https://example.org/'
const original='STARTNOTE\n\nA [linked][topic] paragraph.\n\n'+def+'\n\nSelect Needle here now.\n\n## Section\n\nENDNOTE'
try{
 const env=await mount(original);await pick(env)
 const revisions=[original,original.replace('Needle','**Needle**'),original.replace('Needle','***Needle***'),original.replace('Needle','***~~Needle~~***')]
 for(const [i,mark] of ['bold','italic','strike'].entries()){
  await env.bar.locator('[data-format='+mark+']').click()
  await exact(env,revisions[i+1])
  assert.equal(await env.pane.evaluate(()=>getSelection().toString().trim()),'Needle')
 }
 await p.keyboard.press('Escape')
 for(const md of revisions.slice(0,-1).reverse()){await p.keyboard.press('Control+z');await exact(env,md)}
 for(const md of revisions.slice(1)){await p.keyboard.press('Control+y');await exact(env,md)}
 await p.keyboard.press('Control+End');await p.keyboard.type('Z')
 await exact(env,revisions[3]+'Z')
 console.log('PASS native B/I/D, 3 exact undo, 3 exact redo, input in unrelated paragraph, full AST and original separator')

 for(const md of [original+'\n\n- [x] unchanged',original.replace(def+'\n\n',def+'\n\n\n'),original+'\n\n'+def+'\n\nTail',original.replace('ENDNOTE','[second]: https://different.invalid/\n\nENDNOTE')]){
  const env=await mount(md);await pick(env)
  assert.ok(await env.bar.locator('[data-format=bold]').isDisabled(),'non-singleton alias must not authorize native format')
  await p.keyboard.press('Control+b');await env.f.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))))
  await exact(env,md);assert.deepEqual(await p.evaluate(()=>Q.changes),[])
 }
 console.log('PASS four unsafe aliases (checked marker, multiple gaps, duplicate definitions), zero source writes')
 assert.deepEqual(errors,[])
}finally{await b.close()}
