import fs from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {chromium} from 'playwright'
// Native Chrome trusted mouse gestures: separate first visible frame, next-frame
// paint observation, capability readiness and final stable pair. Baseline mode
// records identical gestures but does not pretend the old delays pass new gates.
const output=process.env.LOCALMD_LATENCY_REPORT,baseline=process.env.LOCALMD_LATENCY_BASELINE==='1'
const html=await fs.readFile(path.resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'))
const hash=createHash('sha256').update(html).digest('hex')
const executablePath=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const b=await chromium.launch({...(executablePath?{executablePath}:{channel:'chrome'}),headless:true}),origin='http://127.0.0.1:17681',reports=[],errorLog=[]
const section=['# Experiment','Start normal document content.', 'Targetpoint Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel.', '- First normal item.\n- Targetpoint Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel.\n- Third normal item.', '1. First numbered item.\n2. Targetpoint Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel.\n3. Third numbered item.', '- [ ] First task.\n- [x] Targetpoint Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel.\n- [ ] Third task.', 'End normal document content.']
function fixture(n){return [...section,...Array.from({length:n},(_,i)=>'Measured paragraph '+i+' has ordinary text, complete words, and a moderately long example that does not force any wrapping.'),'FINAL_PERF_MARKER.'].join('\n\n')+'\n'}
function attach(){
 if(window===parent)return
 let rec,loop=0,active=false,hooked=0,nativeObserver,shellObserver;const pending=new Map(),nativeSet=setTimeout,nativeClear=clearTimeout
 const now=()=>performance.now(),calls=[]
 const seen=new WeakSet();let factory
 Object.defineProperty(window,'localLute',{configurable:true,get(){return factory},set(v){factory=(...a)=>{const x=v(...a);if(!seen.has(x)){seen.add(x);for(const key of ['RenderJSON','VditorDOM2Md','VditorIRDOM2Md'])if(typeof x[key]==='function'){hooked++;const orig=x[key];x[key]=function(value,...args){const begin=now(),target=active?rec:null;try{return orig.call(this,value,...args)}finally{if(target)target.parsers.push({key,t:begin,ms:now()-begin,chars:typeof value==='string'?value.length:0,full:typeof value==='string'&&value.includes('Experiment')&&value.includes('FINAL_PERF_MARKER')})}}}}return x}}})
 window.setTimeout=function(fn,delay,...args){if(!active||delay!==200||typeof fn!=='function')return nativeSet.call(window,fn,delay,...args);const target=rec,item={scheduled:now(),actual:null,cancelled:null};target.timers.push(item);let id;id=nativeSet.call(window,function(...values){item.actual=now();pending.delete(id);return fn.apply(this,values)},delay,...args);pending.set(id,item);return id}
 window.clearTimeout=function(id){const item=pending.get(id);if(item){item.cancelled=now();pending.delete(id)}return nativeClear.call(window,id)}
 function boxes(){const read=el=>{
   if(!el||el.hidden||el.hasAttribute('data-lmd-outside')||el.hasAttribute('data-lmd-pair-deferred')||el.style.display==='none')return null
   const css=getComputedStyle(el);if(css.visibility!=='visible'||css.display==='none'||Number(css.opacity)===0)return null
   const q=el.getBoundingClientRect();if(q.width<1||q.height<1||q.bottom<=0||q.right<=0||q.top>=innerHeight||q.left>=innerWidth)return null
   return {x:q.left,y:q.top,w:q.width,h:q.height}
  };const n=document.querySelector('.vditor-wysiwyg>.vditor-panel--none[data-lmd-anchor]'),t=document.querySelector('.lmd-selection-toolbar');const s=read(t);return {n:read(n),s,pair:t?.dataset.lmdPair||'',shift:n?.style.getPropertyValue('--lmd-pair-shift')||'',busy:!!s&&t.getAttribute('aria-busy')==='true',actions:s?[...t.querySelectorAll('.lmd-selection-actions button')].map(v=>({id:v.dataset.format||v.dataset.quickConvert||v.dataset.convert||v.dataset.clipboard||'unknown',disabled:v.disabled,pressed:v.getAttribute('aria-pressed')})):[]}
 }
 function step(){if(!active)return;if(rec.down!=null){const sample={t:now(),...boxes()};rec.frames.push(sample)}loop=requestAnimationFrame(step)}
 for(const [type,key] of [['pointerdown','down'],['pointerup','up'],['mouseup','mouseUp']])document.addEventListener(type,e=>{if(active&&e.isTrusted){rec[key]??=now();rec[key+'EventStamp']??=e.timeStamp}},true)
 addEventListener('click',e=>{if(active&&e.isTrusted)rec.click??=now()},true)
 window.useProbe=()=>{cancelAnimationFrame(loop);active=true;rec={armed:now(),hooked,down:null,up:null,mouseUp:null,parsers:[],timers:[],frames:[],nativeRebuilds:[],initial:boxes()};nativeObserver?.disconnect();const n=document.querySelector('.vditor-wysiwyg>.vditor-panel--none');nativeObserver=new MutationObserver(changes=>{if(active)rec.nativeRebuilds.push({t:now(),changes:changes.length})});if(n)nativeObserver.observe(n,{childList:true});shellObserver?.disconnect();const shell=document.querySelector('.lmd-selection-toolbar');if(shell){shellObserver=new MutationObserver(()=>{if(!active||rec.shellMutation||shell.hidden)return;const q=boxes();if(!q.s)return;const target=rec;target.shellMutation={t:now(),...q};requestAnimationFrame(()=>{if(target===rec&&active){const painted=boxes();if(painted.s)target.shellFollowingFrame=now()}})});shellObserver.observe(shell,{attributes:true,attributeFilter:['hidden','aria-busy','style']})};loop=requestAnimationFrame(step);return rec.initial}
 window.finishProbe=()=>{active=false;nativeObserver?.disconnect();shellObserver?.disconnect();cancelAnimationFrame(loop);return rec}
 window.readBoxes=boxes
}
function extract(rec,kind){assert.ok(rec.up!=null&&rec.down!=null);const one=(key)=>{const i=rec.frames.findIndex(x=>x[key]);if(i<0)return null; const first=rec.frames[i],prior=rec.frames[i-1],next=rec.frames[i+1];return {prepaintFromDown:first.t-rec.down,prepaintFromUp:first.t-rec.up,paintConfirmedFromUp:next?next.t-rec.up:null,priorFrameFromUp:prior?prior.t-rec.up:null,firstRect:first[key]}}
  const f=rec.frames[rec.frames.findIndex(x=>x.s)],i=rec.frames.findIndex(x=>x.s),next=rec.frames[i+1],ready=rec.frames.findIndex(x=>x.s&&!x.busy)
 const before=when=>rec.parsers.filter(x=>x.key==='RenderJSON'&&x.t<=when).length
 const firstCapability=rec.shellMutation?.actions??f?.actions,finalCapability=rec.frames.findLast(x=>x.s&&!x.busy)?.actions
 const firstProof={busy:rec.shellMutation?.busy??f?.busy,shellVisibleMs:rec.shellMutation?rec.shellMutation.t-rec.up:null,followingFrameMs:rec.shellFollowingFrame!=null?rec.shellFollowingFrame-rec.up:null,actions:firstCapability,final:finalCapability,readyMs:ready>=0?rec.frames[ready].t-rec.up:null,jsonBeforeFirst:f?before(rec.shellMutation?.t??f.t):null,jsonBeforeConfirm:f&&rec.shellFollowingFrame!=null?before(rec.shellFollowingFrame):null,pendingFrames:rec.frames.filter(x=>x.s&&x.busy).length}
 const expected=kind==='dual'?['s','n']:kind==='selOnly'?['s']:['n'],r=rec.frames;const both=r.findIndex(x=>expected.every(k=>x[k]));const same=(a,b)=>expected.every(k=>a[k]&&b[k]&&Object.keys(a[k]).every(p=>Math.abs(a[k][p]-b[k][p])<0.1))&&a.pair===b.pair&&a.shift===b.shift&&!a.busy&&!b.busy
 let settled=null;for(let i=Math.max(0,both);both>=0&&i<r.length-2;i++)if(r[i].t>=rec.up&&same(r[i],r[i+1])&&same(r[i+1],r[i+2])&&r.slice(i).every(x=>same(r[i],x))){settled={fromUp:r[i].t-rec.up,confirmationFromUp:r[i+2].t-rec.up,pair:r[i].pair,shift:r[i].shift};break}
 const native=one('n'),lateNativeRebuilds=native?rec.nativeRebuilds.filter(x=>x.t-rec.up>Math.max(150,native.prepaintFromUp+45)):[];return {lateNativeRebuilds,firstProof,selection:one('s'),native,bothVisibleFromUp:both>=0?r[both].t-rec.up:null,settled,dragMs:rec.up-rec.down,inputDispatchUs:rec.up-rec.upEventStamp,fullJsonCalls:rec.parsers.filter(x=>x.key==='RenderJSON'&&x.full).length,jsonCalls:rec.parsers.filter(x=>x.key==='RenderJSON').length,jsonMs:rec.parsers.filter(x=>x.key==='RenderJSON').reduce((a,p)=>a+p.ms,0),domMs:rec.parsers.filter(x=>x.key!=='RenderJSON').reduce((a,p)=>a+p.ms,0),timers:rec.timers.filter(x=>x.actual!=null).map(x=>({scheduledFromUp:x.scheduled-rec.up,actualFromUp:x.actual-rec.up,wait:x.actual-x.scheduled})),cancelled200msTimers:rec.timers.filter(x=>x.cancelled!=null).length}
}
const profile=process.env.QA_LATENCY_QUICK==='1'?[[0,'dual','p',2],[0,'dual','ul',2],[0,'clickOnly','ul',2]]:[
 [0,'dual','p',8],[0,'dual','ul',8],[0,'dual','ol',8],[0,'dual','task',8],
 [0,'selOnly','ul',6],[0,'clickOnly','ul',6],
 [160,'dual','p',8],[160,'dual','ul',8],[160,'dual','task',6],[160,'clickOnly','ul',6],
 [520,'dual','ul',5]
]
try{
 for(const [n,kind,family,count] of profile){const source=fixture(n),p=await b.newPage({viewport:{width:1280,height:850}});p.setDefaultTimeout(15000)
  p.on('pageerror',e=>errorLog.push(e.message));await p.addInitScript(attach)
  try{await p.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort());await p.goto(origin+'/');await p.evaluate(({source,kind})=>{const el=document.createElement('iframe');el.setAttribute('sandbox','allow-scripts');el.src='/editor.html';const {port1,port2}=new MessageChannel();window.F={port:port1,events:[],latest:source};port1.onmessage=({data})=>{F.events.push(data.type);if(data.type==='change')F.latest=data.value;if(data.type==='hello'){port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'});port1.postMessage({type:'state',mode:'wysiwyg',value:source,readOnly:false,allowMarkdownConversion:true,history:{domain:'timing',seq:1,editable:true,requestFloor:0}})}};el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'timings'},'*',[port2]);document.body.append(el)}, {source,kind});await p.waitForFunction(()=>F.events.includes('ready'));await p.evaluate(kind=>{F.port.postMessage({type:'autoContextPanel',enabled:kind!=='selOnly'});F.port.postMessage({type:'selectionToolbar',enabled:kind!=='clickOnly'})},kind)
   const f=p.frames()[1],pane=f.locator('.vditor-wysiwyg>.vditor-reset'),selector={p:':scope>p',ul:':scope>ul>li:not(.vditor-task)',ol:':scope>ol>li',task:':scope>ul>li.vditor-task'}[family],item=pane.locator(selector).filter({hasText:'Targetpoint'}).first();await item.waitFor();await item.scrollIntoViewIfNeeded();await p.waitForTimeout(300)
   const rep={n,kind,family,chars:source.length,samples:[],errors:[]};reports.push(rep)
   for(let i=0;i<count;i++){
    await p.keyboard.press('Escape');await p.keyboard.press('Escape');await p.keyboard.press('ArrowRight');await p.waitForTimeout(250);if(await f.evaluate(()=>{const g=readBoxes();return g.n||g.s}))await p.keyboard.press('Escape');await p.waitForTimeout(40)
    // Choose actual different word boundaries across samples. No injected selection.
    const words=['Targetpoint','Alpha','Bravo','Charlie','Delta','Echo','Foxtrot','Golf','Hotel'];const start=words[i%7],end=words[i%7+1]
    const xy=await item.evaluate((el,{start,end})=>{const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let t;t=walk.nextNode();){let a=t.data.indexOf(start),b=t.data.indexOf(end,a+start.length);if(a<0||b<0)continue;const r=new Range();r.setStart(t,a);r.setEnd(t,a+1);const x=r.getBoundingClientRect();r.setStart(t,b+end.length-1);r.setEnd(t,b+end.length);const y=r.getBoundingClientRect();return [x.left+.15,(x.top+x.bottom)/2,y.right-.15,(y.top+y.bottom)/2]}throw Error('target words missing')},{start,end})
    const initial=await f.evaluate(()=>useProbe());if(initial.n||initial.s)throw Error('previous panel still visible: '+JSON.stringify(initial));await p.mouse.move(xy[0],xy[1]);await p.mouse.down();if(kind!=='clickOnly'){await p.mouse.move(xy[2],xy[3],{steps:4})};await p.mouse.up();await p.waitForTimeout(750)
    const rec=await f.evaluate(()=>finishProbe());if(rec.down==null||rec.up==null){console.log("EVENT DEBUG", JSON.stringify({xy,frameRect:await p.locator("iframe").boundingBox(),hits:await f.evaluate(([x,y])=>[document.elementFromPoint(x,y)?.outerHTML.slice(0,220),innerWidth,innerHeight,getSelection()?.toString()],xy),rec}));}const measurement=extract(rec,kind),sel=await f.evaluate(()=>getSelection()?.toString());measurement.selected=sel;measurement.firstInPage=i===0;measurement.repeated=i>=7;rep.samples.push(measurement)
    if(!baseline&&kind!=='selOnly')assert.deepEqual(measurement.lateNativeRebuilds,[],'native 200ms fallback rebuilt an already-current visible panel')
    if(kind!=='clickOnly'){
     const proof=measurement.firstProof;assert.equal(proof.actions?.length,10,'first visual shell must have the real 2x5 controls');assert.equal(proof.final?.length,10,'settled shell retains every control');assert.ok(Number.isFinite(proof.readyMs),'capability proof never completed')
     if(!baseline){assert.equal(proof.jsonBeforeFirst,0,'structural parse ran before the visible first frame');assert.equal(proof.jsonBeforeConfirm,0,'structural parse blocked the first paint confirmation');if(proof.busy)assert.ok(proof.actions.filter(v=>['ordered','bullet','fold','clear'].includes(v.id)).every(v=>v.disabled),'unproved structural command was enabled')}
    }
    const intended=kind==='clickOnly'?sel==='':sel.includes(start)&&sel.includes(end)
    if(!intended||!measurement.settled||kind==='dual'&&(!measurement.native||!measurement.selection)||kind==='clickOnly'&&(!measurement.native||measurement.selection)||kind==='selOnly'&&(!measurement.selection||measurement.native)){rep.errors.push({i,sel,intended,measurement,raw:rec});console.log('FAIL',n,kind,family,i,JSON.stringify({sel,measurement}));break}
   }
   assert.equal(await p.evaluate(()=>F.latest),source)
   const stats=(values)=>{const a=values.filter(Number.isFinite).sort((a,b)=>a-b);if(!a.length)return null;const r=x=>+x.toFixed(1);return {n:a.length,median:r(a.length%2?a[a.length>>1]:(a[a.length/2-1]+a[a.length/2])/2),p95:r(a[Math.ceil(a.length*.95)-1]),max:r(a.at(-1)),min:r(a[0])}}
   rep.summary={drag:stats(rep.samples.map(x=>x.dragMs)),selection:stats(rep.samples.map(x=>x.selection?.prepaintFromUp)),native:stats(rep.samples.map(x=>x.native?.prepaintFromUp)),selectionConfirmed:stats(rep.samples.map(x=>x.selection?.paintConfirmedFromUp)),nativeConfirmed:stats(rep.samples.map(x=>x.native?.paintConfirmedFromUp)),both:stats(rep.samples.map(x=>x.bothVisibleFromUp)),settled:stats(rep.samples.map(x=>x.settled?.confirmationFromUp)),json:stats(rep.samples.map(x=>x.jsonMs)),dom:stats(rep.samples.map(x=>x.domMs)),timerWait:stats(rep.samples.flatMap(x=>x.timers.map(t=>t.wait))),timerFromUp:stats(rep.samples.flatMap(x=>x.timers.map(t=>t.actualFromUp))),fullJson:rep.samples.map(x=>x.fullJsonCalls)}
   rep.summary.capabilityReady=stats(rep.samples.map(x=>x.firstProof.readyMs));rep.summary.preFirstJson=rep.samples.map(x=>x.firstProof.jsonBeforeFirst);rep.summary.preConfirmJson=rep.samples.map(x=>x.firstProof.jsonBeforeConfirm)
   console.log('PROFILE',JSON.stringify({n,kind,family,chars:source.length,summary:rep.summary,errors:rep.errors.length}));if(output)await fs.writeFile(output,JSON.stringify({baseline,hash,chrome:b.version(),reports,errors:errorLog},null,2))
   assert.equal(rep.errors.length,0,'invalid gesture, visibility or stable readiness')
  }finally{await p.close()}
 }
}finally{await b.close();if(output)await fs.writeFile(output,JSON.stringify({baseline,hash,chrome:b.version(),reports,errors:errorLog},null,2))}
assert.deepEqual(errorLog,[])
if(!baseline){
 const short=reports.filter(x=>x.n===0)
 // Adjusted no timer gate to the requested ordinary 80ms P95 target.
 // Record both frame and readiness separately, so moving work after paint
 // cannot fake an available operation or hide a stalled proof.
 for(const r of short){for(const k of ['selection','native'])if(r.summary[k])assert.ok(r.summary[k].p95<=80,`${r.kind}/${r.family} ${k} P95 ${r.summary[k].p95}ms exceeds 80ms`)}
 const reference=process.env.LOCALMD_LATENCY_REFERENCE
 if(reference){const old=JSON.parse(await fs.readFile(reference,'utf8'));for(const r of reports){const same=old.reports.find(x=>x.n===r.n&&x.kind===r.kind&&x.family===r.family);assert.ok(same&&same.samples.length===r.samples.length,'unmatched baseline measurement');for(const [i,v] of r.samples.entries())if(r.kind!=='clickOnly'){assert.equal(v.selected,same.samples[i].selected,'selection not comparable');assert.deepEqual(v.firstProof.final,same.samples[i].firstProof.final,'capability regression '+r.family+' '+v.selected)}}}
}