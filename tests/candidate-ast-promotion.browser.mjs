// Real Chrome in an isolated iframe, two exact artifacts, no production data.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
const html=Object.fromEntries(await Promise.all(['A','B'].map(async(v)=>[v,await readFile(resolve(process.env[v==='A'?'QA_BASELINE':'QA_CANDIDATE'],'editor.html'),'utf8')])))
const report=resolve(process.env.QA_REPORT),pairs=Number(process.env.QA_PAIRS||1),moves=Number(process.env.QA_MOVES||5)
assert.ok(Number.isSafeInteger(pairs)&&pairs>0&&pairs<=20&&Number.isSafeInteger(moves)&&moves>1&&moves<=30)
const out={hash:Object.fromEntries(Object.entries(html).map(([v,s])=>[v,createHash('sha256').update(s).digest('hex')])),rows:[],errors:[],external:[]}
const b=await chromium.launch({headless:true,...((process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN)?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN}:{channel:'chrome'})})
out.chrome=b.version()
const p=await b.newPage({viewport:{width:1240,height:850}}),host='http://127.0.0.1:17681'
p.setDefaultTimeout(12000);p.on('pageerror',e=>out.errors.push(e.message))
await p.route('**/*',r=>{
 const u=new URL(r.request().url())
 if(u.origin===host&&u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'})
 if(u.origin===host&&u.pathname==='/editor.html')return r.fulfill({contentType:'text/html;charset=utf-8',body:html[u.searchParams.get('artifact')]})
 out.external.push(u.origin);return r.abort()
})
await p.addInitScript(()=>{
 if(window===parent)return
 let factory,current
 const seen=new WeakSet()
 Object.defineProperty(window,'localLute',{configurable:true,get(){return factory},set(v){factory=(...a)=>{
  const l=v(...a)
  if(!seen.has(l)){seen.add(l);const fn=l.RenderJSON
   if(typeof fn==='function')l.RenderJSON=function(s,...args){
    const m=current,start=performance.now()
    try{return fn.call(this,s,...args)}finally{if(m)m.calls.push({kind:s===m.prior?'base':s===m.next?'candidate':typeof s==='string'&&s.includes('LOCALMDBLOCKBOUNDARY')?'sentinel':'other',n:typeof s==='string'?s.length:0,ms:performance.now()-start})}
   }
  }
  return l
 }}})
 window.beginCapture=(prior,next)=>{current={prior,next,calls:[],opened:null,started:performance.now()}}
 window.captureOpened=()=>{if(current)current.opened=performance.now()-current.started}
 window.endCapture=()=>{const m=current;current=null;return {opened:m.opened,elapsed:performance.now()-m.started,calls:m.calls}}
})
await p.goto(host)
let id=0
async function mount(variant,mode,md){
 await p.evaluate(({variant,mode,md,id})=>{
  window.F?.port.close();document.querySelector('iframe')?.remove()
  const el=document.createElement('iframe');el.src='/editor.html?artifact='+variant+'&id='+id;el.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel(),f=window.F={port:port1,events:[],latest:md,changes:[]}
  port1.onmessage=({data})=>{f.events.push(data.type)
   if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
    port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:false,value:md,history:{domain:'promotion-'+id,seq:1,editable:true,requestFloor:0}})
   }
   if(data.type==='change'){f.latest=data.value;f.changes.push(data.value)}
   if(data.type==='ready')port1.postMessage({type:'blockOptions',enabled:true})
  }
  el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'promotion-'+id},'*',[port2]);document.body.append(el)
 },{variant,mode,md,id:++id})
 await p.waitForFunction(()=>F.events.includes('ready'))
 const f=p.frames()[1];await f.locator('.lmd-block-launch').waitFor()
 return f
}
const match=md=>p.waitForFunction(s=>F.latest===s,md)
async function open(f,prior,next,count){
 await f.evaluate(({prior,next})=>beginCapture(prior,next),{prior,next})
 await f.locator('.lmd-block-launch').click()
 await f.locator('.lmd-block-panel:visible').waitFor()
 const rows=f.locator('.lmd-block-option')
 assert.equal(await rows.count(),count)
 await f.evaluate(()=>captureOpened())
 return rows
}
const counted=rec=>Object.fromEntries(['base','candidate','sentinel','other'].map(k=>[k,rec.calls.filter(x=>x.kind===k).length]))
async function sample(variant,mode,count){
 const blocks=Array.from({length:count},(_,i)=>'Paragraph '+i+' ordinary words for the repeated root move candidate experiment')
 const initial=blocks.join('\n\n'),f=await mount(variant,mode,initial),records=[],states=[initial]
 for(let n=0;n<moves;n++){
  const before=states.at(-1),[a,d]=blocks;blocks[0]=d;blocks[1]=a
  const next=blocks.join('\n\n'),rows=await open(f,before,next,count)
  await rows.nth(0).click()
  // Existing toolbar button order: copy, raw-copy, duplicate, up, down, delete.
  const down=f.locator('.lmd-block-actions button').nth(4)
  assert.equal(await down.isEnabled(),true)
  await down.click();await match(next);await f.locator('.lmd-block-panel').waitFor({state:'hidden'})
  const rec=await f.evaluate(()=>endCapture());records.push({...rec,counts:counted(rec)});states.push(next)
 }
 // Last query observes the final published revision without changing it.
 await open(f,states.at(-1),null,count)
 const final=await f.evaluate(()=>endCapture());records.push({...final,counts:counted(final)})
 await p.keyboard.press('Escape');await f.locator('.lmd-block-panel').waitFor({state:'hidden'})
 assert.equal(await p.evaluate(()=>F.changes.length),moves)
 // Undo/redo do not authorize promotion; the exact committed source and one-step undo must stand.
 const prior=states.at(-2),next=states.at(-1)
 const pane=f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
 await pane.press('Control+z');await match(prior)
 // Deliberately open a real current model after undo; it must not use the promoted redo source.
 await open(f,prior,null,count)
 const undo=await f.evaluate(()=>endCapture())
 await p.keyboard.press('Escape');await f.locator('.lmd-block-panel').waitFor({state:'hidden'})
 await pane.press('Control+y');await match(next)
 await open(f,next,null,count)
 const redo=await f.evaluate(()=>endCapture())
 await p.keyboard.press('Escape');await f.locator('.lmd-block-panel').waitFor({state:'hidden'})
 return {records,undo:counted(undo),redo:counted(redo)}
}
try{
 const modes=(process.env.QA_MODES||'wysiwyg,ir,sv').split(','),counts=(process.env.QA_COUNTS||'8,64,160').split(',').map(Number)
 for(const mode of modes)for(const count of counts)for(let i=0;i<pairs;i++){
  const row={mode,count,i,order:i%2?'BA':'AB'}
  for(const v of row.order)row[v]=await sample(v,mode,count)
  for(let n=0;n<row.A.records.length;n++){
   const a=row.A.records[n].counts,d=row.B.records[n].counts
   assert.equal(a.base,1,'A: exact-base parse each new revision')
   assert.equal(d.base,n===0?1:0,'B: exact verified-candidate base hits')
   assert.equal(a.sentinel,d.sentinel,'boundary proof unaffected')
   assert.equal(a.candidate,d.candidate,'candidate proof unaffected')
   if(n<moves)assert.ok(a.candidate>=1,'real candidate validation must occur')
  }
  assert.equal(row.A.undo.base,row.B.undo.base);assert.equal(row.A.redo.base,row.B.redo.base)
  out.rows.push(row);await writeFile(report,JSON.stringify(out,null,1))
  console.log('PASS',mode,count,i,row.order,'saved full base parses',moves,'candidate/sentinel counts unchanged')
 }
 assert.deepEqual(out.errors,[]);assert.deepEqual(out.external,[])
}finally{await b.close();await writeFile(report,JSON.stringify(out,null,1))}
