// S6 isolated real Chrome empty-task performance/semantic contract.
// Full default matrix; filters only select an explicitly reported small batch.
// No product hooks bypassed, no real notes, no synthetic mutation of the editor.
// DOM Range is used solely to position/verify exact fixture selection. Actual
// keyboard events own every edit. Instrumentation is observational; diagnostic
// stacks are kept separate from timing. Times below are not disk or CPU P95.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const options=Object.fromEntries(process.argv.slice(2).map(v=>{assert(v.startsWith('--'),'use --batch=projection|boundary|label|mixed-guard, --mode=..., --case=regex, --repeat=N, --partial=N, --diagnostic=1');const a=v.indexOf('=');assert(a>2);return [v.slice(2,a),v.slice(a+1)]}))
assert(Object.keys(options).every(k=>['batch','mode','case','repeat','partial','diagnostic'].includes(k)))
const repetitions=Number(options.repeat??1),partialCount=Number(options.partial??2),diagnostic=options.diagnostic==='1'
assert(Number.isInteger(repetitions)&&repetitions>=1&&repetitions<=10)
assert(Number.isInteger(partialCount)&&partialCount>=1&&partialCount<=8)
const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
const modes=['wysiwyg','ir'],MAX=1024*1024,head='# Empty-task performance\n\nKEEP_BEFORE\n\n',tail='\n\nKEEP_AFTER\n'
const initialText='KEEP_BEFORE',editedText='KEEP_BEFORq'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const sha=b=>createHash('sha256').update(b).digest('hex')
const documentText=(lines,suffix='')=>head+lines.join('\n')+tail.replace('KEEP_AFTER','KEEP_AFTER'+suffix)
const markers=n=>Array.from({length:n},(_,i)=>i%2?'X':' ')
const taskLine=(m,label)=>'- ['+m+'] '+label
function projectionDoc(n,flavor){
 const marks=markers(n)
 const rows=flavor==='plain'?marks.map(()=>'- abcd'):marks.map(m=>taskLine(m,flavor==='empty'?'':'a'))
 const target=documentText(marks.map(m=>taskLine(m,'a'))).length
 const value=documentText(rows,'p'.repeat(target-documentText(rows).length))
 assert.equal(value.length,target)
 return {value,rows,boxes:flavor==='plain'?[]:marks.map(m=>m!==' '),first:flavor==='plain'?'abcd':flavor==='empty'?'':'a',marker:marks[0]}
}
function padded(rows,length){
 const base=documentText(rows)
 assert(length>=base.length)
 const block='\n\nPAD '+('abcd '.repeat(174))+'end'
 const parts=[head+rows.join('\n')]
 let remaining=length-base.length
 while(remaining>=block.length+32){parts.push(block);remaining-=block.length}
 if(remaining>2)parts.push('\n\n'+'z'.repeat(remaining-2))
 else if(remaining)parts.push('z'.repeat(remaining))
 parts.push(tail)
 const value=parts.join('')
 assert.equal(value.length,length)
 return value
}
function longLabel(n){
 const needle='MID_A\u{1f600}B_END',left='LONG_BEGIN ',right=' LONG_TAIL'
 const a=Math.floor((n-left.length-right.length-needle.length)/2)
 const b=n-left.length-right.length-needle.length-a
 assert(a>10&&b>10)
 const filler=l=>('abcdef ghijkl mnopqr stuvwx yz0123456789 '.repeat(Math.ceil(l/40)+1)).slice(0,l).replace(/ /g,(m,i)=>i===l-1?'z':m)
 const label=left+filler(a)+needle+filler(b)+right
 assert.equal(label.length,n)
 assert.equal(label.indexOf('\u{1f600}'),label.lastIndexOf('\u{1f600}'))
 return label
}
const defs=[],mixedGuardDefs=[]
for(const mode of modes){
 for(const n of [1,10,512])for(const flavor of ['empty','populated','plain']){
  const d=projectionDoc(n,flavor)
  defs.push({id:'projection-'+n+'-'+flavor+'-'+mode,batch:'projection',mode,n,flavor,...d})
 }
 for(const kind of ['count513','separator256','separator257','sourceExact','sourceOver','largePlain']){
  const row=kind==='separator256'||kind==='separator257'?'- [X]'+' '.repeat(kind==='separator256'?256:257):kind==='largePlain'?'- plain':'- [ ] '
  const rows=kind==='count513'?markers(513).map(m=>taskLine(m,'')):[row]
  const protectedCase=['count513','separator257','sourceOver'].includes(kind)
  const value=['sourceExact','sourceOver','largePlain'].includes(kind)?padded(rows,kind==='sourceExact'?MAX:MAX+1):documentText(rows)
  defs.push({id:'boundary-'+kind+'-'+mode,batch:'boundary',mode,kind,value,protectedCase,boxes:kind==='largePlain'?[]:kind==='count513'?markers(513).map(m=>m!==' '):[kind.startsWith('separator')],n:rows.length})
 }
 for(const size of [1024,4096,131072])for(const key of ['Backspace','Delete'])for(const flavor of ['task','plain']){
  const label=longLabel(size),mark=key==='Delete'?'X':' ',row=flavor==='task'?taskLine(mark,label):'- '+label
  // Both label controls own the same UTF16 characters and exact primary LI;
  // pad the ordinary source to equal total document bytes.
  // Do not mix task and ordinary lists in this label-cost experiment. The
  // pinned serializer inserts a separating LF for mixed lists, correctly
  // invoking the product source-conversion protection before any edit.
  const value=documentText([row,flavor==='task'?'- [ ] PeerKeep':'- PeerKeep'],flavor==='plain'?'p'.repeat(8):'')
  defs.push({id:'label-'+(size/1024)+'Ki-'+key+'-'+flavor+'-'+mode,batch:'label',mode,size,key,flavor,mark,value,label,boxes:flavor==='task'?[mark==='X',false]:[],n:2})
  // Preserve the FIRST C3 task fixtures byte-for-byte as explicit negative
  // controls. The mixed-list serializer inserts a blank line by design.
  // These are not counted among the 54 performance/semantic cases.
  if(flavor==='task')mixedGuardDefs.push({id:'mixed-guard-'+(size/1024)+'Ki-'+key+'-'+mode,batch:'mixed-guard',mode,size,key,flavor,mark,value:documentText([row,'- PeerKeep']),label,boxes:[mark==='X'],n:2,protectedCase:true,formatGuard:true})
 }
}
// Equal source bytes and LI count are independently asserted for controls.
for(const mode of modes){
 for(const n of [1,10,512]){
  const d=defs.filter(c=>c.mode===mode&&c.batch==='projection'&&c.n===n)
  assert.equal(new Set(d.map(c=>bytes(c.value).length)).size,1)
  assert.equal(new Set(d.map(c=>c.value.split('\n').length)).size,1)
 }
 for(const size of [1024,4096,131072])for(const key of ['Backspace','Delete']){
  const d=defs.filter(c=>c.mode===mode&&c.batch==='label'&&c.size===size&&c.key===key)
  assert.equal(new Set(d.map(c=>bytes(c.value).length)).size,1)
 }
}
assert.equal(defs.length,54)
assert.equal(mixedGuardDefs.length,12)
const pool=options.batch?.split(',').includes('mixed-guard')?[...defs,...mixedGuardDefs]:defs
const chosen=pool.filter(c=>(!options.batch||options.batch.split(',').includes(c.batch))&&(!options.mode||options.mode.split(',').includes(c.mode))&&(!options.case||new RegExp(options.case).test(c.id)))
assert(chosen.length,'no matching cases')
const cases=Array.from({length:repetitions},(_,i)=>chosen.map(c=>({...c,rep:i+1,id:c.id+(repetitions>1?'-rep'+(i+1):'')}))).flat()

const out=process.env.QA_EVIDENCE
assert(out,'QA_EVIDENCE required');await(await fs.open(out,'wx')).close()
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-s6-empty-task-perf-')),notes=path.join(root,'notes')
let svc,browser,ctx
const builtEditor=await fs.readFile('dist/web/editor.html')
function locateCaptureClear(buf){
 // Attribute diagnostic stacks to the actual built minified function, not
 // a name or line number frozen from a different editor SHA.
 const html=buf.toString('utf8'),needle='matches("img,br,math,svg")',i=html.indexOf(needle)
 assert(i>=0&&html.lastIndexOf(needle)===i,'unique clear-witness branch in diagnostic artifact')
 const from=Math.max(0,i-2500),f=[...html.slice(from,i).matchAll(/function ([\w$]+)\(/g)].at(-1)
 assert(f,'locate minified task-clear witness')
 const start=from+f.index,body=html.slice(start,i)
 assert(body.includes('deleteContentBackward')&&body.includes('deleteContentForward'),'verify clear-witness function signature')
 return {functionName:f[1],line:html.slice(0,start).split('\n').length,signature:needle}
}
const captureAttribution=diagnostic?locateCaptureClear(builtEditor):null
const report={commit:process.env.QA_COMMIT??'isolated',csp:(await fs.readFile('dist/web/editor.sha256','utf8')).trim(),editor:sha(builtEditor),options,diagnostic,captureAttribution,definitionCount:defs.length,mixedGuardDefinitionCount:mixedGuardDefs.length,selectedCount:cases.length,cases:[],errors:[],external:[],cleanup:{}}
const write=()=>fs.writeFile(out,JSON.stringify(report,null,2))
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const poll=async(fn,label,ms=45000)=>{const end=Date.now()+ms;do{const v=await fn();if(v)return v;await wait(45)}while(Date.now()<end);throw Error('timeout '+label)}
try{
 await fs.mkdir(notes)
 await fs.writeFile(path.join(notes,'000-START.md'),'# Start\n')
 for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.value))
 const cfg=loadConfig('localmd.example.yaml')
 cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
 Object.assign(cfg.save,{mode:'manual',draftDelayMs:180,draftMaxWaitMs:450});cfg.lan.sharesFile=path.join(root,'shares.yaml')
 cfg.logging.enabled=false;cfg.plantuml.enabled=false
 cfg.ui.mode=cases.every(c=>c.mode===cases[0].mode)?cases[0].mode:'wysiwyg'
 const tcp=net.createServer();await new Promise((r,j)=>tcp.once('error',j).listen(0,'127.0.0.1',r));cfg.server.port=tcp.address().port;await new Promise(r=>tcp.close(r));assert.notEqual(cfg.server.port,17680)
 svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'}),args:['--disable-background-networking','--disable-component-update','--disable-sync']})
 report.chrome=browser.version();ctx=await browser.newContext({viewport:{width:1360,height:850}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
 await ctx.addInitScript(diag=>{
  const now=()=>performance.now()
  const q=window.qaEmptyPerf={lastChange:undefined,wire:[],longTasks:[],diagnostics:[],serial:0}
  const fresh=()=>({start:now(),raw:{},adapter:{},templates:0,ranges:{},textReads:{count:0,units:0},events:[],changes:[]})
  let phase=q.phase=fresh(),initial=phase
  q.reset=()=>{q.phase=phase=fresh()}
  const record=(o,name,ms,units)=>{const a=Object.hasOwn(o,name)?o[name]:(o[name]={count:0,ms:0,units:0,maxMs:0});a.count++;a.ms+=ms;a.units+=units;a.maxMs=Math.max(a.maxMs,ms)}
  q.snapshot=(initialOnly=false)=>{const a=initialOnly?initial:phase,end=now();return {...a,end,longTasks:q.longTasks.filter(x=>x.startTime>=a.start&&x.startTime<=end),diagnostics:diag?q.diagnostics.filter(x=>x.time>=a.start&&x.time<=end):[],diagnosticsTruncated:diag&&q.diagnostics.length>=300}}
  const w=MessagePort.prototype.postMessage
  MessagePort.prototype.postMessage=function(data,...rest){
   if(data?.type==='change'){q.lastChange=data.value;phase.changes.push({time:now(),len:data.value?.length,domain:!!data.domain})}
   if(['state','change','save','historyChange','historyReceipt'].includes(data?.type))q.wire.push({type:data.type,editable:data.history?.editable??data.editable,mode:data.mode,time:now(),len:(data.value??data.next??data.text)?.length})
   return Reflect.apply(w,this,[data,...rest])
  }
  if(window===parent){localStorage.setItem('localmd.ui.allowMarkdownConversion','false');return}
  try{new PerformanceObserver(list=>{for(const e of list.getEntries())q.longTasks.push({startTime:e.startTime,duration:e.duration})}).observe({type:'longtask',buffered:true})}catch{}
  const ce=Document.prototype.createElement
  Document.prototype.createElement=function(name,...rest){if(String(name).toLowerCase()==='template')phase.templates++;return Reflect.apply(ce,this,[name,...rest])}
  for(const name of ['toString','cloneContents']){
   const fn=Range.prototype[name]
   Range.prototype[name]=function(...args){
    const start=now(),own=phase
    try{return Reflect.apply(fn,this,args)}
    finally{record(own.ranges,name,now()-start,0);if(diag&&q.diagnostics.length<300)q.diagnostics.push({name,time:now(),stack:String(new Error().stack).split('\n').slice(1,8)})}
   }
  }
  // Diagnostic-only attribution of very long Text.textContent reads;
  // timing runs deliberately avoid this broad getter/stack observer.
  if(diag){
   const d=Object.getOwnPropertyDescriptor(Node.prototype,'textContent')
   if(d?.get&&d.configurable)Object.defineProperty(Node.prototype,'textContent',{...d,get(){
    const v=Reflect.apply(d.get,this,[])
    if(this instanceof Text&&typeof v==='string'&&v.length>=512){phase.textReads.count++;phase.textReads.units+=v.length;if(q.diagnostics.length<300)q.diagnostics.push({name:'longTextContent',time:now(),len:v.length,stack:String(new Error().stack).split('\n').slice(1,8)})}
    return v
   }})
  }
  let adapter
  const observed=new WeakSet()
  const methods=['Md2HTML','Md2VditorDOM','Md2VditorIRDOM','Md2VditorSVDOM','VditorDOM2Md','VditorIRDOM2Md','SpinVditorDOM','SpinVditorIRDOM','HTML2VditorDOM','HTML2VditorIRDOM','HTML2Md','RenderJSON']
  const wrap=(lute,name,kind)=>{const fn=lute[name];if(typeof fn!=='function')return;lute[name]=function(...args){const own=phase,t=now();let result;try{result=Reflect.apply(fn,this,args);return result}finally{record(own[kind],name,now()-t,typeof args[0]==='string'?args[0].length:0);if(typeof result==='string'){const metric=own[kind][name];metric.returnStringCalls=(metric.returnStringCalls||0)+1;metric.returnUnits=(metric.returnUnits||0)+result.length}}}}
  Object.defineProperty(window,'localLute',{configurable:true,get(){return adapter},set(prepare){adapter=lute=>{
   if(observed.has(lute))return prepare(lute)
   observed.add(lute)
   for(const n of methods)wrap(lute,n,'raw')
   const adapted=prepare(lute)
   for(const n of methods)wrap(adapted,n,'adapter')
   // Track only in this QA closure, not as a property on the Lute object.
   observed.add(adapted)
   return adapted
  }}})
  for(const type of ['keydown','beforeinput','input'])addEventListener(type,e=>{
   const a=phase,serial=++q.serial
   const event={type,time:now(),serial,key:e.key,inputType:e.inputType,dataUnits:typeof e.data==='string'?e.data.length:0,trusted:e.isTrusted}
   if(diag&&type==='beforeinput'&&e.isTrusted&&['deleteContentBackward','deleteContentForward'].includes(e.inputType)){
    const sel=getSelection(),selected=sel?.rangeCount===1?sel.getRangeAt(0):null
    const targets=selected?.collapsed?e.getTargetRanges():[]
    const r=selected&&!selected.collapsed?selected:targets.length===1?targets[0]:null
    // Read shape/offsets only. Never materialise a Range/string in this
    // observer, or alter Chrome selection / actual trusted native edit.
    if(r){const s=r.startContainer,t=r.endContainer;event.deletionRange={sameText:s===t&&s instanceof Text,startTextUnits:s instanceof Text?s.length:null,endTextUnits:t instanceof Text?t.length:null,start:r.startOffset,end:r.endOffset,collapsedSelection:!!selected?.collapsed}}
   }
   a.events.push(event)
   if(type==='input')requestAnimationFrame(()=>a.events.push({type:'nextRAF',serial,time:now()}))
  },true)
 },diagnostic)
 const boot=await ctx.newPage();await boot.goto(svc.ticket());await boot.locator('iframe.lmd-editor[aria-busy=false]').waitFor({timeout:45000})
 const docs=await boot.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog '+r.status);return(await r.json()).docs})
 await boot.close()

 for(const c of cases){
  const {value:original,label:labelValue,rows,...meta}=c,p=await ctx.newPage()
  const row={...meta,sourceUnits:original.length,originalBytes:bytes(original).length,originalSha:sha(bytes(original)),pass:false,stage:'open',phases:[],requests:[],saves:[],selections:[],snapshots:[]}
  report.cases.push(row);p.setDefaultTimeout(45000);p.on('pageerror',e=>report.errors.push(c.id+': '+e.message))
  const doc=docs.find(x=>x.path===c.id+'.md');assert(doc);const file=path.join(notes,doc.path),apiPath='/api/docs/'+encodeURIComponent(doc.docId)
  let currentMode=c.mode,contentCount=0,current=original
  const f=p.frameLocator('iframe.lmd-editor'),fr=()=>p.frames().find(v=>v.url().includes('/editor.html'))
  const pane=()=>f.locator(currentMode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+currentMode+' > .vditor-reset:visible')
  const guard=()=>f.locator('#guard')
  p.on('request',r=>{const u=new URL(r.url());if(r.method()==='PUT'&&u.pathname.startsWith(apiPath+'/')&&/\/(?:content$|drafts\/)/.test(u.pathname)){const content=u.pathname.endsWith('/content');if(content)contentCount++;const t=r.postDataJSON()?.text;row.requests.push({kind:content?'content':'draft',len:t?.length,sha:typeof t==='string'?sha(bytes(t)):null})}})
  const ready=async()=>{await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await poll(()=>fr()?.evaluate(()=>!!window.qaEmptyPerf),'iframe observer')}
  const switchMode=async m=>{await ready();if(await fr().evaluate(()=>document.documentElement.dataset.mode)!==m)await p.getByRole('button',{name:labels[m],exact:true}).click();currentMode=m;await f.locator('html[data-mode='+m+']').waitFor({state:'attached'});await ready();await pane().waitFor()}
  const permission=async()=>poll(()=>p.evaluate(()=>window.qaEmptyPerf.wire.filter(x=>x.type==='state').at(-1)?.editable===true),'first host editable')
  const visible=async expected=>poll(()=>fr().evaluate(v=>window.qaEmptyPerf.lastChange===v,expected),'exact native canonical source')
  const begin=async()=>fr().evaluate(()=>window.qaEmptyPerf.reset())
  const phaseEnd=async(label,wall=undefined,initial=false)=>{
   // rAF is a next-frame opportunity, not a pixel paint receipt. Wait for
   // two callbacks to allow actual input's scheduled first frame observer.
   await fr().evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   const a=await fr().evaluate(init=>window.qaEmptyPerf.snapshot(init),initial)
   const input=a.events.find(x=>x.type==='input'&&x.trusted),key=a.events.find(x=>x.type==='keydown'&&x.trusted)
   const raf=input&&a.events.find(x=>x.type==='nextRAF'&&x.serial===input.serial),change=a.changes.at(-1)
   let captureClear
   if(captureAttribution){
    const d=a.diagnostics.filter(x=>x.stack.some(s=>s.includes('at '+captureAttribution.functionName+' (')&&s.includes('/editor.html:'+captureAttribution.line+':')))
    const texts=d.filter(x=>x.name==='longTextContent')
    captureClear={complete:!a.diagnosticsTruncated,longTextReads:texts.length,longTextUnits:texts.reduce((n,x)=>n+x.len,0),rangeToString:d.filter(x=>x.name==='toString').length,cloneContents:d.filter(x=>x.name==='cloneContents').length}
   }
   row.phases.push({label,wallMs:wall,...a,captureClear,inputToNextRafMs:input&&raf?raf.time-input.time:null,inputToExactChangeMs:input&&change?change.time-input.time:null,keyToInputMs:key&&input?input.time-key.time:null})
   return a
  }
  const state=async (boxes,expectedRows=c.n)=>{
   const a=await pane().evaluate(el=>{const lis=[...el.querySelectorAll('li')],checked=[...el.querySelectorAll('li input[type=checkbox]')].filter(cb=>cb.closest('li')?.classList.contains('vditor-task'));return {li:lis.length,boxes:checked.map(cb=>cb.checked),checkedAttr:checked.map(cb=>cb.hasAttribute('checked')),markerLeak:el.innerHTML.includes('LMDEMPTYTASK'),editable:el.isContentEditable}})
   row.snapshots.push({at:row.stage,...a})
   assert.equal(a.li,expectedRows,'list row count')
   assert.deepEqual(a.boxes,boxes,'real checkbox state');assert.deepEqual(a.checkedAttr,boxes,'serialized checkbox attribute');assert.equal(a.markerLeak,false);assert.equal(a.editable,true,'rich target became protected')
   return a
  }
  // Setup the exact fixture primary-text range without changing any source.
  // The actual key is then sent through Chrome and must produce trusted input.
  const place=async(kind,expected,anchor,focus)=>{
   if(kind==='paragraph')await pane().locator(':scope > p').filter({hasText:expected}).first().click()
   else await pane().locator('li').first().scrollIntoViewIfNeeded()
   const s=await pane().evaluate((el,{kind,expected,anchor,focus})=>{
    const h=kind==='paragraph'?[...el.querySelectorAll(':scope > p')].find(n=>n.textContent===expected):el.querySelector('li')
    if(!h)throw Error('fixture target missing')
    const host=h.tagName==='LI'&&h.firstElementChild?.tagName==='P'?h.firstElementChild:h
    const cb=[...host.children].find(n=>n.matches('input[type=checkbox]'))
    const nodes=[];for(let n=cb?cb.nextSibling:host.firstChild;n;n=n.nextSibling){
     if(n instanceof Text)nodes.push(n)
     else if(n instanceof Element&&n.matches('wbr'))continue
     else if(n instanceof Element&&n.matches('ul,ol'))break
     else throw Error('unexpected label DOM '+n.nodeName)
    }
    const raw=nodes.map(n=>n.data).join(''),prefix=cb?' ':''
    if(raw!==prefix+expected)throw Error('label mismatch units '+raw.length+' vs '+(prefix+expected).length)
    const point=off=>{let left=off+prefix.length;for(const t of nodes){if(left<=t.length)return [t,left];left-=t.length}throw Error('point '+off)}
    el.focus();const sel=getSelection(),a=point(anchor),b=point(focus);sel.setBaseAndExtent(a[0],a[1],b[0],b[1])
    const selected=sel.toString();return{active:document.activeElement===el,focused:el.contains(sel.anchorNode)&&el.contains(sel.focusNode),anchor,focus,selectedUnits:selected.length,selectedExact:selected===expected.slice(Math.min(anchor,focus),Math.max(anchor,focus)),rawUnits:raw.length,realCheckbox:!!cb}
   },{kind,expected,anchor,focus})
   row.selections.push(s);assert(s.active&&s.focused&&s.selectedExact);assert.equal(s.selectedUnits,Math.abs(focus-anchor))
  }
  const key=async(name,expected,tag,{nativeInput=true,inputType}={})=>{
   await begin();const start=performance.now();await p.keyboard.press(name);const keyWall=performance.now()-start
   await visible(expected);const a=await phaseEnd(tag,keyWall)
   assert(a.events.some(x=>x.type==='keydown'&&x.trusted),'trusted real key missing')
   if(nativeInput){assert(a.events.some(x=>x.type==='input'&&x.trusted),'real native input missing');if(inputType)assert(a.events.some(x=>x.type==='beforeinput'&&x.inputType===inputType&&x.trusted),'actual deletion beforeinput type')}
   assert(a.changes.some(x=>x.domain&&x.len===expected.length),'phase did not emit expected canonical source length/domain')
   current=expected
   // Separate native batching from timing. This does not delay the first
   // action for a measured phase and is not included in keyWall/InputToRAF.
   await wait(220)
  }
  const save=async expected=>{
   await begin();const n=contentCount,start=performance.now()
   const [r]=await Promise.all([p.waitForResponse(x=>x.request().method()==='PUT'&&new URL(x.url()).pathname===apiPath+'/content'),p.keyboard.press('Control+s')])
   assert(r.ok());assert.equal(await r.finished(),null);assert.equal(r.request().postDataJSON().text,expected)
   const disk=await fs.readFile(file);assert.deepEqual(disk,bytes(expected));assert.equal(contentCount,n+1)
   const receiptWallMs=performance.now()-start;const permissionStart=performance.now();await permission()
   row.saves.push({sourceUnits:expected.length,bytes:disk.length,sha:sha(disk),status:r.status(),receiptWallMs,permissionWallMs:performance.now()-permissionStart})
   await phaseEnd('save-receipt-'+row.saves.length,receiptWallMs)
  }
  const reopen=async(expected,boxes)=>{
   row.stage='reopen';row.wireBeforeReload=await fr().evaluate(()=>window.qaEmptyPerf.wire)
   await p.reload();await ready();await switchMode(c.mode)
   if(boxes!==undefined){assert.equal(await guard().isVisible(),false,'unexpected protection on reopen');await state(boxes)}
   await switchMode('sv');assert.equal(await pane().inputValue(),expected,'reopen source mismatch')
   assert.deepEqual(await fs.readFile(file),bytes(expected),'file bytes after reopen')
  }
  try{
   const start=performance.now();await p.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId));await ready()
   const initialMode=await fr().evaluate(()=>document.documentElement.dataset.mode)
   await phaseEnd('initial-open-'+initialMode,performance.now()-start,true)
   if(initialMode!==c.mode){await begin();const t=performance.now();await switchMode(c.mode);await phaseEnd('requested-mode-'+c.mode,performance.now()-t)}
   else await switchMode(c.mode)
   assert.deepEqual(await fs.readFile(file),bytes(original),'open must not rewrite')
   assert.equal(row.requests.length,0,'open must not draft/save')
   if(c.protectedCase){
    row.stage='protection';await guard().waitFor()
    if(c.formatGuard){
     // A FORMAT conversion warning has an explicit user opt-in; this test
     // never uses it. An empty-task proof failure must have no such button.
     assert.equal(await guard().locator('button').count(),1,'ordinary conversion protection')
     assert.equal(await guard().locator('summary').textContent(),'此模式会调整 Markdown 格式，已保护原文。查看差异')
     const diff=await guard().locator('pre').textContent()
     assert(diff?.includes('LONG_TAIL\n- PeerKeep')&&diff.includes('LONG_TAIL\n\n- PeerKeep'),'expected extra LF at mixed-list boundary')
     row.formatGuardDiff=diff
    }else assert.equal(await guard().locator('button').count(),0,'empty-task proof cannot be manually bypassed')
    const protectedDom=await pane().evaluate(el=>({editable:el.isContentEditable,markerLeak:el.innerHTML.includes('LMDEMPTYTASK')}))
    assert(!protectedDom.editable&&!protectedDom.markerLeak);row.snapshots.push({at:'protected',...protectedDom,guard:await guard().textContent()})
    await begin();await pane().locator(':scope > p').filter({hasText:initialText}).first().click()
    await p.keyboard.press('q');await p.keyboard.press('Control+s');await wait(500);await phaseEnd('protected-real-keys')
    assert.equal(row.requests.length,0,'protected source must not draft/save')
    assert.equal(await fr().evaluate(()=>window.qaEmptyPerf.lastChange),undefined)
    assert.deepEqual(await fs.readFile(file),bytes(original))
    await switchMode('sv');assert.equal(await pane().inputValue(),original);assert.equal(row.requests.length,0)
   }else{
    row.stage='initial semantics';assert.equal(await guard().isVisible(),false,'unexpected rich source guard')
    await permission();await state(c.boxes)
    if(c.batch!=='label'){
     row.stage='ordinary key in task document'
     await place('paragraph',initialText,initialText.length-1,initialText.length)
     await key('q',original.replace(initialText,editedText),'ordinary-replace')
     await state(c.boxes);assert.deepEqual(await fs.readFile(file),bytes(original));await save(current)
     if(c.batch==='projection'){
      row.stage='primary list label input';await place('label',c.first,c.first.length,c.first.length)
      const line=rows[0],next=line+'q',expected=current.replace(line+'\n',next+'\n')
      assert.notEqual(expected,current)
      await key('q',expected,'first-list-label-fill');await state(c.boxes);await save(current)
     }
     await reopen(current,c.boxes)
    }else{
     row.stage='partial label deletion'
     let label=labelValue,prior=current
     const removeAt=label.indexOf('\u{1f600}')
     assert(removeAt>0)
     for(let i=0;i<partialCount;i++){
      const off=i===0?removeAt:(c.key==='Backspace'?removeAt-i:removeAt),units=i===0?2:1
      const caret=c.key==='Backspace'?off+units:off
      assert(off>0&&off+units<label.length)
      await place('label',label,caret,caret)
      const next=label.slice(0,off)+label.slice(off+units)
      prior=current
      const expected=current.replace(label,next);assert.notEqual(expected,current)
      await key(c.key,expected,'label-partial-'+(i+1),{inputType:c.key==='Backspace'?'deleteContentBackward':'deleteContentForward'})
      await state(c.boxes);label=next
     }
     assert.deepEqual(await fs.readFile(file),bytes(original))
     const partial=current
     await save(partial)
     if(c.flavor==='task'){
      row.stage='full native task clear'
      // Exact full authored label selection; leading checkbox separator stays.
      await place('label',label,label.length,0)
      const cleared=partial.replace(label,'')
      await key(c.key,cleared,'label-full-clear',{inputType:c.key==='Backspace'?'deleteContentBackward':'deleteContentForward'})
      await state(c.boxes);await save(cleared)
      row.stage='native undo full clear';await key('Control+z',partial,'native-undo-clear',{nativeInput:false})
      await state(c.boxes);await save(partial)
      row.stage='native redo full clear';await key('Control+y',cleared,'native-redo-clear',{nativeInput:false})
      await state(c.boxes);await save(cleared);await reopen(cleared,c.boxes)
     }else{
      row.stage='plain list partial undo';await key('Control+z',prior,'plain-native-undo',{nativeInput:false})
      await state(c.boxes);await save(prior)
      row.stage='plain list partial redo';await key('Control+y',partial,'plain-native-redo',{nativeInput:false})
      await state(c.boxes);await save(partial);await reopen(partial,c.boxes)
     }
    }
   }
   assert.equal(row.requests.filter(x=>x.kind==='content').length,row.saves.length)
   row.pass=true
  }catch(e){row.error=String(e.message).slice(0,1600)}
  finally{
   try{
    row.hostEnd=await p.evaluate(()=>window.qaEmptyPerf.wire)
    row.frameEnd=await fr()?.evaluate(()=>({wire:window.qaEmptyPerf.wire,phase:window.qaEmptyPerf.snapshot()}))
    row.endDiskSha=sha(await fs.readFile(file))
   }catch{}
   await p.close();await write()
   console.log(JSON.stringify({id:c.id,pass:row.pass,stage:row.stage,error:row.error,saves:row.saves.length,phases:row.phases.map(x=>({label:x.label,keyMs:x.wallMs,changeMs:x.inputToExactChangeMs,raw:x.raw,templates:x.templates,ranges:x.ranges}))}))
  }
 }
}finally{
 await ctx?.close();report.cleanup.pages=ctx?.pages().length??0;await browser?.close();await svc?.close();report.cleanup.portReleased=true
 const rp=await fs.realpath(root);if(path.dirname(rp)===await fs.realpath(os.tmpdir())&&path.basename(rp).startsWith('localmd-s6-empty-task-perf-')){await fs.rm(rp,{recursive:true,force:true,maxRetries:5});report.cleanup.fixtureRemoved=true}
 await write()
}
assert.deepEqual(report.errors,[]);assert.deepEqual(report.external,[])
assert(report.cases.length===cases.length&&report.cases.every(c=>c.pass),'empty-task performance semantic contract')
