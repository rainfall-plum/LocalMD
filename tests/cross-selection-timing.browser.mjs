import {createRequire} from 'node:module'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {createHash} from 'node:crypto'
const req=createRequire(resolve('package.json')), {chromium}=req('playwright')
const dir=process.env.LOCALMD_EDITOR_OUT_DIR, html=await readFile(resolve(dir,'editor.html'),'utf8')
const b=await chromium.launch({channel:'chrome',headless:true})
const p=await b.newPage({viewport:{width:1250,height:820}})
p.setDefaultTimeout(2600)
let errors=[],blocked=[]; p.on('pageerror',e=>errors.push(e.message))
const host='http://127.0.0.1:17681'
await p.route('**/*',r=>r.request().url()===host+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>body,iframe{margin:0;border:0;width:100vw;height:100vh;overflow:hidden}</style>'}):r.request().url()===host+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):(blocked.push(r.request().url().split(':')[0]),r.abort()))

await p.addInitScript(()=>{
 if(window===parent)return
 const seen=new WeakSet();let factory;let t;const now=()=>performance.now()
 Object.defineProperty(window,'localLute',{configurable:true,get(){return factory},set(v){factory=(...a)=>{
 const l=v(...a);if(!seen.has(l)){seen.add(l);for(const key of ['RenderJSON','VditorDOM2Md','VditorIRDOM2Md','Md2VditorDOM','Md2VditorIRDOM']){
  const fn=l[key]; if(typeof fn==='function')l[key]=function(s,...a){if(t)t.calls.push({key,at:now(),n:s?.length,full:s.includes('Before')&&s.includes('After')});return fn.call(this,s,...a)}
 }}return l}}})
 for(const type of ['pointerup','keyup'])document.addEventListener(type,e=>{if(e.isTrusted&&t&&t.up==null&&(type==='pointerup'||(e.shiftKey&&e.key.startsWith('Arrow'))))t.up=now()},true)
 window.startQ=()=>{
  const bar=document.querySelector('.lmd-selection-toolbar'),n=document.querySelector('.vditor-wysiwyg>.vditor-panel--none')
  const visible=x=>!!x&&!x.hidden&&x.offsetWidth>0&&getComputedStyle(x).visibility==='visible'
  const actions=()=>Array.from(bar.querySelectorAll('.lmd-selection-actions button'),b=>({
   id:b.dataset.format||b.dataset.quickConvert||b.dataset.convert||b.dataset.clipboard,disabled:b.disabled,pressed:b.getAttribute('aria-pressed')}))
  t={calls:[],frames:[],up:null,observed:null,confirm:null,ready:null}
  const observer=new MutationObserver(()=>{if(!t||!t.up||t.observed!=null||!visible(bar))return
   t.observed=now();t.observedBusy=bar.getAttribute('aria-busy')==='true';t.observedActions=actions()
   requestAnimationFrame(()=>{if(t&&visible(bar))t.confirm=now()})})
  observer.observe(bar,{attributes:true,attributeFilter:['style','hidden','aria-busy']})
  function tick(){if(!t){observer.disconnect();return}
   if(t.up!=null){const s=visible(bar),panel=visible(n),busy=bar.getAttribute('aria-busy')==='true',at=now()
    t.frames.push({s,panel,busy,at,pair:bar.dataset.lmdPair})
    if(s&&!t.firstActions){t.firstActions=actions();t.firstBusy=busy}
    if(s&&!busy){if(t.ready===null)t.ready=at;t.finalActions=actions()}}
   requestAnimationFrame(tick)}
  requestAnimationFrame(tick)
 }
 window.endQ=()=>{const old=t;t=null;return old}
})
await p.goto(host)
const out={chrome:b.version(),sha256:createHash('sha256').update(html).digest('hex'),errors,blocked,rows:[]}
let domain=0
async function mount(mode,md,allow=true,auto=true,toolbar=true){
 await p.evaluate(({mode,md,allow,auto,toolbar,domain})=>{
 window.F?.port.close();document.querySelector('iframe')?.remove()
 const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
 const {port1,port2}=new MessageChannel(),f=window.F={port:port1,events:[],latest:md,changes:[]}
 port1.onmessage=({data})=>{f.events.push(data.type);if(data.type==='hello'){
 port1.postMessage({type:'appearance',theme:'light',toolbar:'compact'})
 port1.postMessage({type:'state',mode,readOnly:false,allowMarkdownConversion:allow,value:md,history:{domain:'probe-'+domain,seq:1,editable:true,requestFloor:0}})
 }if(data.type==='change'){f.latest=data.value;f.changes.push(data.value)}
 if(data.type==='ready'){port1.postMessage({type:'autoContextPanel',enabled:auto});port1.postMessage({type:'selectionToolbar',enabled:toolbar})}}
 el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'probe-'+domain},'*',[port2]);document.body.append(el)
 },{mode,md,allow,auto,toolbar,domain:++domain})
 await p.waitForFunction(()=>window.F.events.includes('ready'))
 const f=p.frames()[1],pane=f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible')
 await pane.waitFor();await f.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok()))))
 return {f,pane}
}
const tb='| First | Last |\n| --- | --- |\n| Alpha | Middle |\n| Center | Bravo |'
const docs={
 para:'Alpha\n\nBravo',hp:'## Alpha\n\nBravo',ph:'Alpha\n\n### Bravo',hh:'## Alpha\n\n#### Bravo',
 ul:'- Alpha\n- Bravo\n- Next',ol:'1. Alpha\n2. Bravo\n3. Next',lp:'- Alpha\n\nBravo',pl:'Alpha\n\n- Bravo',
 task:'- [x] Alpha\n\nBravo',upper:'- [X] Alpha\n\nBravo',empty:'- [ ] Alpha\n\nBravo',twoTasks:'- [x] Alpha\n- [ ] Bravo',
 listMix:'- Alpha\n\n1. Bravo',nested:'- Parent\n  - Alpha\n  - Bravo\n- Next',branch:'- Alpha\n  - Bravo\n- Next',
 sameLi:'- Alpha\n\n  Bravo\n- Next',quote:'> Alpha\n>\n> Bravo',rows:tb,
 cols:'| First | Last |\n| --- | --- |\n| Alpha | Bravo |\n| Center | Middle |',
 headBody:'| Alpha | Last |\n| --- | --- |\n| Center | Bravo |\n| Next | Do |',
 headCols:'| Alpha | Bravo |\n| --- | --- |\n| Center | Middle |',
 single:'Alpha also Bravo',wrap:'Alpha '+('文字自动换行 '.repeat(23))+'Bravo',cell:'| First | Last |\n| --- | --- |\n| Alpha and Bravo | Middle |\n| Center | End |',
 label:'- Alpha and Bravo\n- Next',multirich:'Alpha **inner** Bravo',
 clearPara:'**Alpha**\n\n**Bravo**',clearHead:'## **Alpha**\n\n**Bravo**',clearList:'- **Alpha**\n- **Bravo**',clearRows:'| First | Last |\n| --- | --- |\n| **Alpha** | **Middle** |\n| **Center** | **Bravo** |',
 clearChecked:'- [x] **Alpha**\n\n**Bravo**',mixed:'## Alpha\n\n- Middle\n\nBravo',protected:'Alpha\n\n'+'~~~txt\nMiddle\n~~~'+'\n\nBravo',
 near:'Alpha\nBravo'
}
const body=k=>'Before\n\n'+docs[k]+'\n\nAfter'
const latest=()=>p.evaluate(()=>({md:F.latest,changes:F.changes.slice(),events:F.events.slice()}))

async function pick(pane,mode,back,part){
 const start=part?1:0,end=part?4:5
 if(mode==='sv'){
  await pane.focus()
  await pane.evaluate((e,{start,end,back})=>{
    const a=e.value.indexOf('Alpha')+start,z=e.value.indexOf('Bravo')+end
    e.setSelectionRange(back?a+1:a,back?z:z-1,back?'backward':'forward')
  },{start,end,back})
  await p.keyboard.press(back?'Shift+ArrowLeft':'Shift+ArrowRight')
 }else{
  const pts=await pane.evaluate((e,{start,end})=>{
   const get=(word,d,right)=>{
    const walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
    for(let t;t=walk.nextNode();){
     const i=t.data.indexOf(word)
     if(i<0||t.parentElement.closest('.vditor-ir__marker,[contenteditable=false]'))continue
     const a=new Range();a.setStart(t,i+d-(right?1:0));a.setEnd(t,i+d+(right?0:1))
     const b=a.getBoundingClientRect();if(b.width>0)return [right?b.right-.55:b.left+.55,b.top+b.height/2]
    }
    throw Error('missing '+word)
   };return [get('Alpha',start,false),get('Bravo',end,true)]
  },{start,end})
  await p.mouse.move(...pts[back?1:0]);await p.mouse.down();await p.mouse.move(...pts[back?0:1],{steps:6});await p.mouse.up()
  return pts
 }
}

try{
 for(const mode of ['wysiwyg','ir','sv'])for(const k of ['para','hp','rows'])for(const size of [0,160]){
  const md=body(k).replace('After',Array.from({length:size},(_,i)=>'Ordinary paragraph '+i+' holds some more regular words for the long fixture reference.\n\n').join('')+'After')
  const {f,pane}=await mount(mode,md,true)
  for(let i=0;i<Number(process.env.QA_CROSS_SAMPLES||30);i++){
   if(i){await p.keyboard.press('Escape');await p.keyboard.press('ArrowRight');await p.waitForTimeout(270);await p.keyboard.press('Escape')}
   await p.waitForTimeout(60)
   await f.evaluate(()=>startQ())
   await pick(pane,mode,i%2!==0,false)
   await f.locator('.lmd-selection-toolbar:visible:not([aria-busy=true])').waitFor()
   await p.waitForTimeout(265)
   const rec=await f.evaluate(()=>endQ()),actual=await pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.value.slice(e.selectionStart,e.selectionEnd):getSelection().toString())
   const {up,observed,confirm,ready,frames,calls}=rec
   const first=frames.find(x=>x.s)?.at
   if(!up||!observed||!confirm||!ready||!first||!actual.includes('Alpha')||!actual.includes('Bravo')||(await latest()).md!==md)throw Error(JSON.stringify({mode,k,size,i,actual,rec}).slice(0,630))
   const json=calls.filter(c=>c.key==='RenderJSON')
   out.rows.push({mode,k,size,i,actual,first:first-up,observed:observed-up,confirm:confirm-up,ready:ready-up,atConfirm:json.filter(x=>x.at<=confirm).length,atShell:json.filter(x=>x.at<=observed).length,mdToDom:calls.filter(x=>x.key.startsWith('Md2')).length,full:json.filter(x=>x.full).length,all:json.length,pair:frames.find(x=>x.s)?.pair,panel:frames.find(x=>x.s)?.panel,visiblePanelFrames:frames.filter(x=>x.panel).length,rec})
  }
  console.log(mode,k,size,out.rows.length)
  await writeFile(resolve(process.env.QA_CROSS_REPORT||'cross-selection-times.json'),JSON.stringify(out,null,1))
 }
}finally{await writeFile(resolve(process.env.QA_CROSS_REPORT||'cross-selection-times.json'),JSON.stringify(out,null,1));await b.close()}
