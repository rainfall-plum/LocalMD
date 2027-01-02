import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
// HeapProfiler forced-GC diagnostics are separate from latency ABBA.
// Runtime.getHeapUsage reports Chromium/V8 isolate memory, not OS RSS,
// native allocation or a precise per-object size. Both variants use the same
// fixture and phases. No live user document or persistent service is touched.
const env=process.env,html={}
for(const key of ['A','B','C'])html[key]=await readFile(resolve(env['QA_HEAP_'+key],'editor.html'),'utf8')
const report=resolve(env.QA_HEAP_REPORT),sha=s=>createHash('sha256').update(s).digest('hex')
const large=Array.from({length:256},(_,i)=>'Paragraph '+i+' '+('word '.repeat(63))+'tail').join('\n\n')
const small='Alpha\n\nBravo'
const out={hash:Object.fromEntries(Object.entries(html).map(([k,v])=>[k,sha(v)])),sourceUnits:large.length,lineWork:large.split('\n').reduce((x,y)=>x+y.length*y.length,0),errors:[],rows:[]}
const b=await chromium.launch({channel:'chrome',headless:true})
out.chrome=b.version()
const p=await b.newPage({viewport:{width:1250,height:850}})
p.setDefaultTimeout(15000);p.on('pageerror',e=>out.errors.push(e.message))
const host='http://127.0.0.1:17681'
await p.route('**/*',r=>{
 const u=new URL(r.request().url())
 if(u.origin===host&&u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'})
 if(u.origin===host&&u.pathname==='/editor.html'&&u.searchParams.has('artifact'))return r.fulfill({contentType:'text/html;charset=utf-8',body:html[u.searchParams.get('artifact')]})
 return r.abort()
})
await p.goto(host)
let domain=0
async function mount(variant,md,mode='wysiwyg'){
 await p.evaluate(({variant,mode,md,domain})=>{
  window.F?.port.close();document.querySelector('iframe')?.remove()
  const el=document.createElement('iframe');el.src='/editor.html?artifact='+variant+'&id='+domain;el.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel(),f=window.F={port:port1,events:[],latest:md,changes:[],domain:'heap-'+domain}
  port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
    port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:md,history:{domain:f.domain,seq:1,editable:true,requestFloor:0}})
  }if(data.type==='change'){f.latest=data.value;f.changes.push(data.value)}
  if(data.type==='ready')port1.postMessage({type:'blockOptions',enabled:true})}
  el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'heap-'+domain},'*',[port2]);document.body.append(el)
 },{variant,mode,md,domain:++domain})
 await p.waitForFunction(()=>F.events.includes('ready'))
 const frame=p.frames()[1];await frame.locator('.lmd-block-launch').waitFor()
 await frame.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))))
 return frame
}
async function heap(frame){
 let c,scope
 try{c=await p.context().newCDPSession(frame);scope='frame target'}catch{c=await p.context().newCDPSession(p);scope='page isolate fallback'}
 try{
  await c.send('HeapProfiler.collectGarbage')
  const usage=await c.send('Runtime.getHeapUsage')
  const u=await c.send('Runtime.evaluate',{expression:'location.href',returnByValue:true})
  return {scope,context:u.result.value,...usage}
 }finally{await c.detach()}
}
try{
 for(const [i,variant] of Array.from('ABCCBA').entries()){
  const f0=await mount(variant,small),beforeSmall=await heap(f0)
  const f=await mount(variant,large),before=await heap(f)
  assert.equal(f0.isDetached(),true)
  await f.locator('.lmd-block-launch').click();await f.locator('.lmd-block-panel:visible').waitFor()
  assert.equal(await f.locator('.lmd-block-option').count(),256)
  const open=await heap(f)
  await p.keyboard.press('Escape');await f.locator('.lmd-block-panel').waitFor({state:'hidden'})
  const closed=await heap(f)
  assert.equal(await p.evaluate(()=>F.latest),large)
  assert.equal(await p.evaluate(()=>F.changes.length),0)
  await p.evaluate(()=>F.port.postMessage({type:'state',mode:'ir',readOnly:false,allowMarkdownConversion:true,value:F.latest,history:{domain:F.domain,seq:1,editable:true,requestFloor:0}}))
  await p.waitForFunction(()=>F.events.filter(x=>x==='ready').length>=2)
  await f.locator('.vditor-ir>.vditor-reset:visible').waitFor()
  const modeSwitch=await heap(f)
  const f1=await mount(variant,small),afterSmall=await heap(f1)
  assert.equal(f.isDetached(),true);assert.equal(await p.evaluate(()=>F.latest),small)
  const row={i,variant,beforeSmall,before,open,closed,modeSwitch,afterSmall}
  out.rows.push(row);await writeFile(report,JSON.stringify(out,null,1))
  console.log(variant,i,'heap MiB',...[beforeSmall,before,open,closed,modeSwitch,afterSmall].map(x=>(x.usedSize/1048576).toFixed(3)),closed.scope)
 }
 assert.deepEqual(out.errors,[])
}finally{await b.close();await writeFile(report,JSON.stringify(out,null,1))}
