// Actual wheel events and production editor; compare geometry work for the same
// visible list when the number of offscreen siblings increases. Keep wall times
// diagnostic; assertions are about bounded reads, stable writes and source.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(path.resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'))
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const b=await chromium.launch(bin?{executablePath:bin}:{channel:'chrome'}),origin='http://127.0.0.1:17681',reports=[]
try{
 for(const n of [80,1600]){
  const source='# Performance fixture\n\n'+Array.from({length:n},(_,i)=>'- Row '+i+' verified signal.').join('\n')+'\n'
  const p=await b.newPage({viewport:{width:1143,height:700}}),errors=[];p.on('pageerror',e=>errors.push(e.message))
  await p.addInitScript(()=>{
   if(parent===window)return
   const m=window.listStripProbe={enabled:false,element:0,range:0,frames:[],scrolls:0,parse:0,hooks:0}
   for(const [proto,key,k] of [[Element.prototype,'getBoundingClientRect','element'],[Element.prototype,'getClientRects','element'],[Range.prototype,'getBoundingClientRect','range'],[Range.prototype,'getClientRects','range']]){
    const f=proto[key];proto[key]=function(...args){if(m.enabled)m[k]++;return f.apply(this,args)}
   }
   const wrapped=new WeakSet();let adapter
   Object.defineProperty(window,'localLute',{configurable:true,get:()=>adapter,set(v){adapter=(...args)=>{
    const inst=v(...args);if(!wrapped.has(inst)&&typeof inst.RenderJSON==='function'){
     const f=inst.RenderJSON;inst.RenderJSON=function(...a){if(m.enabled)m.parse++;return f.apply(this,a)};m.hooks++;wrapped.add(inst)
    }return inst
   }}})
   addEventListener('scroll',()=>{if(m.enabled){m.scrolls++;const t=performance.now();requestAnimationFrame(()=>requestAnimationFrame(()=>m.frames.push(performance.now()-t)))}},{capture:true,passive:true})
  })
  try{
   await p.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
   await p.goto(origin+'/');await p.evaluate(source=>{
    const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
    const {port1,port2}=new MessageChannel();window.events=[];port1.onmessage=({data})=>{
     events.push(data.type)
     if(data.type==='hello'){port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'});port1.postMessage({type:'state',mode:'wysiwyg',value:source,allowMarkdownConversion:true,readOnly:false,history:{domain:'list-budget',seq:1,editable:true,requestFloor:0}})}
    };el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'list-budget'},'*',[port2]);document.body.append(el)
   },source);await p.waitForFunction(()=>window.events.includes('ready'))
   const f=p.frames()[1],li=f.locator('.vditor-wysiwyg>.vditor-reset li').nth(40)
   await li.scrollIntoViewIfNeeded();const xy=await li.evaluate(e=>{const r=new Range();r.selectNodeContents(e.firstChild);const q=r.getClientRects()[0];return [q.left+10,(q.top+q.bottom)/2]});await p.mouse.click(...xy)
   const strip=f.locator('.vditor-wysiwyg>[data-lmd-action-strip]:visible');await strip.waitFor();await p.waitForTimeout(250);const validWheel=await f.evaluate(()=>{const area=document.querySelector('.vditor-wysiwyg>.vditor-reset');for(const [x,y] of [[220,470],[240,530],[180,260],[300,170]]){if(area.contains(document.elementFromPoint(x,y)))return [x,y]}throw Error('no exposed wheel target')});await p.mouse.move(...validWheel)
   await f.evaluate(()=>{listStripProbe.enabled=true})
   for(let i=0;i<12;i++){const pos=await f.evaluate(()=>document.querySelector('.vditor-wysiwyg>.vditor-reset').scrollTop);await p.mouse.wheel(0,i%2?-24:24);await f.waitForFunction(y=>document.querySelector('.vditor-wysiwyg>.vditor-reset').scrollTop!==y,pos,{timeout:1500});await f.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))}
   const a=await f.evaluate(()=>{listStripProbe.enabled=false;return {...listStripProbe}})
   const stableWrites=await strip.evaluate(async e=>{let count=0;const ob=new MutationObserver(rs=>count+=rs.length);ob.observe(e,{attributes:true,attributeFilter:['style','data-lmd-outside','data-lmd-pair-deferred']});for(let i=0;i<8;i++)await new Promise(requestAnimationFrame);ob.disconnect();return count})
   assert.ok(a.scrolls>=10&&a.hooks>0&&a.element>0&&a.range>0,'probe actually observed trusted scroll and layout '+JSON.stringify(a))
   assert.equal(a.parse,0,'repositioning on wheel must not parse Markdown');assert.equal(stableWrites,0,'settled position continuously wrote coordinates')
   assert.deepEqual(errors,[]);assert.ok(!await p.evaluate(()=>events.includes('change')))
   reports.push({rows:n,scrolls:a.scrolls,readsPerScroll:(a.element+a.range)/a.scrolls,element:a.element,range:a.range,parses:a.parse,stableWrites,medianTwoFramesMs:a.frames.sort((x,y)=>x-y)[Math.floor(a.frames.length/2)]})
  }finally{await p.close()}
 }
 assert.ok(reports[1].readsPerScroll<reports[0].readsPerScroll*2+50,'offscreen siblings caused geometry work to scale with document size')
}finally{await b.close();if(process.env.LOCALMD_LIST_BUDGET_REPORT)await writeFile(process.env.LOCALMD_LIST_BUDGET_REPORT,JSON.stringify(reports,null,2));console.log(JSON.stringify(reports))}
