// Separate forced-GC diagnostic; timings are not taken during these samples.
// Runtime.getHeapUsage is V8 isolate usage, not OS RSS.
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
const html=Object.fromEntries(await Promise.all(['A','B'].map(async(v)=>[v,await readFile(resolve(process.env[v==='A'?'QA_BASELINE':'QA_CANDIDATE'],'editor.html'),'utf8')])))
const report=resolve(process.env.QA_REPORT)
const size=256,blocks=Array.from({length:size},(_,i)=>'Paragraph '+i+' '+('regular word '.repeat(22))+'tail'),initial=blocks.join('\n\n')
const out={hash:Object.fromEntries(Object.entries(html).map(([v,s])=>[v,createHash('sha256').update(s).digest('hex')])),sourceUnits:initial.length,errors:[],rows:[]}
const b=await chromium.launch({headless:true,channel:'chrome'})
out.chrome=b.version()
const p=await b.newPage({viewport:{width:1250,height:850}}),host='http://127.0.0.1:17681'
p.setDefaultTimeout(16000);p.on('pageerror',e=>out.errors.push(e.message))
await p.route('**/*',r=>{
 const u=new URL(r.request().url())
 if(u.origin===host&&u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'})
 if(u.origin===host&&u.pathname==='/editor.html')return r.fulfill({contentType:'text/html;charset=utf-8',body:html[u.searchParams.get('artifact')]})
 return r.abort()
})
await p.goto(host)
let id=0
async function mount(variant,md){
 await p.evaluate(({variant,md,id})=>{
  window.F?.port.close();document.querySelector('iframe')?.remove()
  const el=document.createElement('iframe');el.src='/editor.html?artifact='+variant+'&id='+id;el.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel(),f=window.F={port:port1,events:[],latest:md,changes:[]}
  port1.onmessage=({data})=>{f.events.push(data.type)
   if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
    port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,allowMarkdownConversion:false,value:md,history:{domain:'promotion-heap-'+id,seq:1,editable:true,requestFloor:0}})
   }
   if(data.type==='change'){f.latest=data.value;f.changes.push(data.value)}
   if(data.type==='ready')port1.postMessage({type:'blockOptions',enabled:true})
  }
  el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'promotion-heap-'+id},'*',[port2]);document.body.append(el)
 },{variant,md,id:++id})
 await p.waitForFunction(()=>F.events.includes('ready'))
 const f=p.frames()[1];await f.locator('.lmd-block-launch').waitFor()
 return f
}
async function heap(f){
 let c,scope
 try{c=await p.context().newCDPSession(f);scope='frame target'}catch{c=await p.context().newCDPSession(p);scope='page isolate fallback'}
 try{
  await c.send('HeapProfiler.collectGarbage')
  const usage=await c.send('Runtime.getHeapUsage')
  const u=await c.send('Runtime.evaluate',{expression:'location.href',returnByValue:true})
  return {scope,context:u.result.value,...usage}
 }finally{await c.detach()}
}
const match=md=>p.waitForFunction(s=>F.latest===s,md)
try{
 for(const [i,variant] of [...'ABBAABBA'].entries()){
  const beforeSmall=await heap(await mount(variant,'Alpha\n\nBravo'))
  const f=await mount(variant,initial),before=await heap(f),rows=[...blocks],measure={}
  for(let n=0;n<10;n++){
   await f.locator('.lmd-block-launch').click();await f.locator('.lmd-block-panel:visible').waitFor()
   assert.equal(await f.locator('.lmd-block-option').count(),size)
   await f.locator('.lmd-block-option').first().click()
   const down=f.locator('.lmd-block-actions button').nth(4)
   await down.click();[rows[0],rows[1]]=[rows[1],rows[0]];await match(rows.join('\n\n'))
   await f.locator('.lmd-block-panel').waitFor({state:'hidden'})
   if(n===0||n===9)measure['pending'+(n+1)]=await heap(f)
  }
  await f.locator('.lmd-block-launch').click();await f.locator('.lmd-block-panel:visible').waitFor()
  const open=await heap(f);await p.keyboard.press('Escape');await f.locator('.lmd-block-panel').waitFor({state:'hidden'})
  const consumed=await heap(f)
  assert.equal(await p.evaluate(()=>F.changes.length),10)
  // Actual native typing invalidation followed by new observed source.
  const pane=f.locator('.vditor-wysiwyg>.vditor-reset:visible')
  await pane.press('Control+End');await p.keyboard.type('X')
  await match(initial+'X')
  assert.equal(await p.evaluate(()=>F.changes.length),11)
  const dirty=await heap(f)
  const afterSmall=await heap(await mount(variant,'Alpha\n\nBravo'));assert.equal(f.isDetached(),true)
  out.rows.push({i,variant,beforeSmall,before,...measure,open,consumed,dirty,afterSmall})
  await writeFile(report,JSON.stringify(out,null,1))
  console.log(variant,i,'heap MiB',...[beforeSmall,before,measure.pending1,measure.pending10,open,consumed,dirty,afterSmall].map(x=>(x.usedSize/1048576).toFixed(3)))
 }
 assert.deepEqual(out.errors,[])
}finally{await b.close();await writeFile(report,JSON.stringify(out,null,1))}

