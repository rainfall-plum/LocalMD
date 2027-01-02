import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
const baseline=await readFile(resolve(process.env.QA_BASELINE,'editor.html'),'utf8')
const candidate=await readFile(resolve(process.env.QA_CANDIDATE,'editor.html'),'utf8')
const report=resolve(process.env.QA_REPORT)
const pairs=Number(process.env.QA_PAIRS||5)
assert.ok(Number.isSafeInteger(pairs)&&pairs>0&&pairs<=20)
const html={A:baseline,B:candidate}
const sha=s=>createHash('sha256').update(s).digest('hex')
const out={version:1,hash:{A:sha(baseline),B:sha(candidate)},rows:[],errors:[],external:[],definition:'Actual Chrome trusted native panel clicks and cross-root drag/keyboard selections in a production opaque iframe fixture. Timings from trusted pointerup/keyup to mutation-observed shell and first rAF after shell/ready; no compositor timestamp. Exact RenderJSON inputs counted separately; no writes.'}
const b=await chromium.launch({channel:'chrome',headless:true})
out.chrome=b.version()
const p=await b.newPage({viewport:{width:1250,height:850}})
p.setDefaultTimeout(12000);p.on('pageerror',e=>out.errors.push(e.message))
const host='http://127.0.0.1:17681'
await p.route('**/*',r=>{
 const u=new URL(r.request().url())
 if(u.origin===host&&u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'})
 if(u.origin===host&&u.pathname==='/editor.html'&&u.searchParams.has('artifact'))return r.fulfill({contentType:'text/html;charset=utf-8',body:html[u.searchParams.get('artifact')]})
 out.external.push(u.origin);return r.abort()
})
await p.addInitScript(()=>{
 if(window===parent)return
 let current,factory
 const seen=new WeakSet()
 Object.defineProperty(window,'localLute',{configurable:true,get(){return factory},set(v){factory=(...a)=>{
  const l=v(...a)
  if(!seen.has(l)){seen.add(l);for(const key of ['RenderJSON','VditorDOM2Md','VditorIRDOM2Md','Md2VditorDOM','Md2VditorIRDOM']){
   const fn=l[key]
   if(typeof fn==='function')l[key]=function(s,...a){
    const t=current,start=performance.now()
    try{return fn.call(this,s,...a)}finally{if(t)t.calls.push({key,at:start,ms:performance.now()-start,n:typeof s==='string'?s.length:0,exact:s===t.source,sentinel:typeof s==='string'&&s.includes('LOCALMDBLOCKBOUNDARY')})}
   }
  }}
  return l
 }}})
 for(const name of ['pointerup','keyup'])document.addEventListener(name,e=>{
  if(!e.isTrusted||!current||current.start!==null)return
  if(name==='keyup'&&!(e.shiftKey&&e.key.startsWith('Arrow')))return
  current.start=performance.now()
 },true)
 const visible=x=>!!x&&!x.hidden&&x.offsetWidth>0&&getComputedStyle(x).visibility==='visible'
 window.beginMeasure=(kind,source)=>{
  const el=document.querySelector(kind==='panel'?'.lmd-block-panel':'.lmd-selection-toolbar')
  const data=current={kind,source,calls:[],start:null,observed:null,first:null,ready:null,buttons:null}
  const inspect=()=>{if(data!==current||data.start===null||!visible(el))return
    data.observed??=performance.now()}
  const ob=new MutationObserver(inspect);ob.observe(el,{attributes:true,childList:true,subtree:true})
  function tick(){
   if(data!==current){ob.disconnect();return}
   if(data.start!==null&&visible(el)){data.first??=performance.now();if(el.getAttribute('aria-busy')!=='true'){data.ready??=performance.now();data.buttons=Array.from(el.querySelectorAll('button')).map(b=>[b.dataset.format??b.dataset.quickConvert??b.dataset.convert??b.dataset.clipboard??b.getAttribute('role')??b.textContent,b.disabled,b.getAttribute('aria-pressed')])}}
   requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
 }
 window.measureReady=()=>current?.ready!==null&&!!current?.ready
 window.endMeasure=()=>{const old=current;current=null;return old}
})
await p.goto(host)
const md='## Header\n\nAlpha\n\nBravo\n\n- Parent\n  - Child\n- End\n\n'+Array.from({length:64},(_,i)=>'Ordinary paragraph '+i+' holds more regular words for the long independent fixture for measured parse latency.').join('\n\n')+'\n\nAfter'
let domain=0
async function mount(variant,mode){
 await p.evaluate(({variant,mode,md,domain})=>{
  window.F?.port.close();document.querySelector('iframe')?.remove()
  const el=document.createElement('iframe');el.src='/editor.html?artifact='+variant+'&id='+domain;el.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel(),f=window.F={port:port1,events:[],latest:md,changes:[]}
  port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
    port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:true,value:md,history:{domain:'cache-'+domain,seq:1,editable:true,requestFloor:0}})
  }if(data.type==='change'){f.latest=data.value;f.changes.push(data.value)}
  if(data.type==='ready'){port1.postMessage({type:'blockOptions',enabled:true});port1.postMessage({type:'selectionToolbar',enabled:true})}}
  el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'cache-'+domain},'*',[port2]);document.body.append(el)
 },{variant,mode,md,domain:++domain})
 await p.waitForFunction(()=>F.events.includes('ready'))
 const f=p.frames()[1],pane=f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible')
 await pane.waitFor();await f.locator('.lmd-block-launch').waitFor()
 await f.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))))
 return {f,pane}
}
async function pick(pane,mode,back){
 if(mode==='sv'){
  await pane.focus()
  await pane.evaluate((e,back)=>{const a=e.value.indexOf('Alpha'),z=e.value.indexOf('Bravo')+5;e.setSelectionRange(back?a+1:a,back?z:z-1,back?'backward':'forward')},back)
  await p.keyboard.press(back?'Shift+ArrowLeft':'Shift+ArrowRight')
 } else {
  const pts=await pane.evaluate(e=>{
   function get(word,right){
    const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
    for(let t;t=w.nextNode();){const i=t.data.indexOf(word);if(i<0||t.parentElement.closest('.vditor-ir__marker,[contenteditable=false]'))continue
     const r=new Range();r.setStart(t,i+(right?word.length-1:0));r.setEnd(t,i+(right?word.length:1));const b=r.getBoundingClientRect();if(b.width>0)return [right?b.right-.5:b.left+.5,b.top+b.height/2]}
    throw Error('missing '+word)
   }return [get('Alpha',false),get('Bravo',true)]
  })
  await p.mouse.move(...pts[back?1:0]);await p.mouse.down();await p.mouse.move(...pts[back?0:1],{steps:6});await p.mouse.up()
 }
}
function summarize(m){
 assert.ok(m.start!==null&&m.first!==null&&m.ready!==null)
 const json=m.calls.filter(x=>x.key==='RenderJSON')
 return {first:m.first-m.start,observed:m.observed===null?null:m.observed-m.start,ready:m.ready-m.start,
  exact:json.filter(x=>x.exact).length,sentinel:json.filter(x=>x.sentinel).length,
  count:json.length,parseMs:json.reduce((s,x)=>s+x.ms,0),
  exactMs:json.filter(x=>x.exact).reduce((s,x)=>s+x.ms,0),
  beforeFirst:json.filter(x=>x.at<m.first).length,buttons:m.buttons,calls:m.calls}
}
async function step(f,pane,mode,kind,back){
 await f.evaluate(({kind,md})=>beginMeasure(kind,md),{kind,md})
 if(kind==='panel'){
  await f.locator('.lmd-block-launch').click()
  await f.locator('.lmd-block-panel:visible').waitFor()
  assert.equal(await f.locator('.lmd-block-option').count(),69)
 }else{
  await pick(pane,mode,back)
  await f.locator('.lmd-selection-toolbar:visible:not([aria-busy=true])').waitFor()
  const sel=await pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.value.slice(e.selectionStart,e.selectionEnd):getSelection().toString())
  assert.ok(sel.includes('Alpha')&&sel.includes('Bravo'),sel)
 }
 await f.waitForFunction(()=>measureReady())
 const m=await f.evaluate(()=>endMeasure())
 await p.keyboard.press('Escape')
 if(kind==='panel')await f.locator('.lmd-block-panel').waitFor({state:'hidden'})
 else await f.locator('.lmd-selection-toolbar').waitFor({state:'hidden'})
 assert.equal(await p.evaluate(()=>F.latest),md)
 assert.equal(await p.evaluate(()=>F.changes.length),0)
 return summarize(m)
}
try{
 const modes=(process.env.QA_MODES||'wysiwyg,ir,sv').split(',')
 for(const mode of modes)for(const first of ['panel','selection'])for(let i=0;i<pairs;i++){
  const record={mode,first,i,order:i%2===0?'AB':'BA'}
  for(const variant of record.order){
   const {f,pane}=await mount(variant,mode)
   record[variant]=[await step(f,pane,mode,first,i%2!==0),await step(f,pane,mode,first==='panel'?'selection':'panel',i%2!==0)]
  }
  // Geometry may differ over time, but all observed control labels and states
  // must be equivalent and no Markdown change occurred in either variant.
  for(let j=0;j<2;j++)assert.deepEqual(record.A[j].buttons,record.B[j].buttons)
  out.rows.push(record)
  await writeFile(report,JSON.stringify(out,null,1))
  console.log(mode,first,i,record.order,'second exact',record.A[1].exact,record.B[1].exact,'ready',record.A[1].ready.toFixed(1),record.B[1].ready.toFixed(1))
 }
 assert.deepEqual(out.errors,[]);assert.deepEqual(out.external,[])
}finally{await b.close();await writeFile(report,JSON.stringify(out,null,1))}
