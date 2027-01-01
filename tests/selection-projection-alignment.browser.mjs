// Real mouse selections in an isolated built editor. All geometry is read
// from the live browser. No synthetic popup or injected document Range.
import assert from 'node:assert/strict'
import {readFile,mkdtemp,mkdir,rm,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import {chromium} from 'playwright'
const html=await readFile(path.resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const evidence=process.env.LOCALMD_PAIR_EVIDENCE
const matrix=(process.env.QA_PROJECTION_MATRIX||'100-light,100-dark,125-light,125-dark,150-light,150-dark').split(',').map(v=>{const [scale,theme]=v.split('-');return {zoom:+scale,theme}})
const origin='http://127.0.0.1:17680'
const selectedSource=[
 '# Alignment sample',
 'Plainfirst wordone wordtwo wordthree wordfour wordfive wordsix wordseven wordeight wordnine wordten Plainlast.',
 'Spanstart a deliberately long line of coherent prose designed to wrap at a narrow viewport, with a second row and a third row when space is constrained. Spanfinish',
 '- Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliet\n- Nextitem Kilo Lima Mike November',
 '1. Mercury Venus Earth Mars Jupiter Saturn Uranus Neptune\n2. Anotheritem',
 '- [ ] Taskone Checkable text and its neighbors\n- [x] Tasktwo Done and another usable target\n- [ ] Taskthree',
 '- `lmd:toggle` Foldtitle A real fold control\n  - Foldchild Nested written content\n- Tailitem',
 '> Quotedline Example selection inside a quote',
 '| City | Name |\n| --- | --- |\n| Toronto | Boston |\n| Paris | Oslo |',
 ...Array.from({length:5},(_,i)=>'Trailingparagraph '+i+' allows normal scroll position near the end of this document.')
].join('\n\n')+'\n'
const cases=[
 ['plain-start','p','Plainfirst'],['plain-end','p','Plainlast'],
 ['ul-start','ul>li','Alpha'],['ul-mid','ul>li','Echo'],['ul-end','ul>li','India'],
 ['ol','ol>li','Jupiter'],['task-open','li.vditor-task','Taskone'],['task-done','li.vditor-task','Tasktwo'],
 ['fold-title','li[data-lmd-fold]','Foldtitle'],['table-cell','tbody td','Toronto'],
 ['quote','blockquote p','Quotedline'],['reverse-wide','p','Spanstart','Spanfinish']
]
const diagnostic=process.env.QA_PROJECTION_FOCUS,diagnosticWidth=Number(process.env.QA_PROJECTION_FOCUS_WIDTH||1280)
const allWidths=[[1280,770],[780,470],[550,430],[390,700]]
if(diagnostic)assert.ok(cases.some(c=>c[0]===diagnostic)&&allWidths.some(([w])=>w===diagnosticWidth),'unknown diagnostic case')
const widths=diagnostic?allWidths.slice(0,allWidths.findIndex(([w])=>w===diagnosticWidth)+1):allWidths
const clamp=(x,l,r)=>Math.max(l,Math.min(x,r))
const width=r=>r.right-r.left,height=r=>r.bottom-r.top
const R=(l,t,w,h)=>({left:l,top:t,right:l+w,bottom:t+h})
const move=(r,x,y)=>R(x,y,width(r),height(r))
const overlap=(a,b,axis)=>axis==='x'?Math.min(a.right,b.right)-Math.max(a.left,b.left):Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)
const area=(a,b)=>Math.max(0,overlap(a,b,'x'))*Math.max(0,overlap(a,b,'y'))
const gapOf=(a,b,axis)=>Math.max(0,-overlap(a,b,axis))
const hit=(a,b)=>overlap(a,b,'x')>.05&&overlap(a,b,'y')>.05
const inside=(a,v)=>a.left>=v.left-.06&&a.right<=v.right+.06&&a.top>=v.top-.06&&a.bottom<=v.bottom+.06
const near=(a,b,t=.06)=>Math.abs(a-b)<=t
const sameRect=(a,b)=>['left','right','top','bottom'].every(k=>near(a[k],b[k]))
const relations={neither:0,xOnly:0,yOnly:0,both:0},changed={neither:0,xOnly:0,yOnly:0,both:0},edges={top:0,right:0},fallbacks=[],failures=[]
let total=0,scrolls=0,menuChecks=0,resets=0,independentOracles=0
// Solve one-axis safety exactly: for a fixed rectangle on the other axis,
// permitted overlap with each obstacle gives up to two intervals of legal
// leading edges. Intersect their union rather than trusting the implementation's
// "kind" field. Returned empty means the requested alignment is impossible
// with the preserved gap and obstacle coverage.
function cut(intervals,lo,hi){return intervals.flatMap(([a,b])=>Math.max(a,lo)<=Math.min(b,hi)+1e-7?[[Math.max(a,lo),Math.min(b,hi)]]:[])}
function alignedInterval(g,axis,fixed){
 const {naturalA:a,naturalB:b,view:v,anchor,guards}=g
 const horiz=axis==='x',sa=horiz?width(a):height(a),sb=horiz?width(b):height(b)
 const min=horiz?v.left+Math.max(sa,sb):v.top,max=horiz?v.right:v.bottom-Math.max(sa,sb)
 let intervals=min<=max?[[min,max]]:[]
 const items=[{original:a,fixed:fixed[0],s:sa},{original:b,fixed:fixed[1],s:sb}]
 for(const item of items){
  const other=horiz?height(item.original):width(item.original)
  if(horiz?(item.fixed<v.top-.03||item.fixed+other>v.bottom+.03):(item.fixed<v.left-.03||item.fixed+other>v.right+.03))return []
  for(const o of [anchor,...guards]){
   const perpendicular=horiz?Math.min(item.fixed+other,o.bottom)-Math.max(item.fixed,o.top):Math.min(item.fixed+other,o.right)-Math.max(item.fixed,o.left)
   if(perpendicular<=0)continue
   // baseline permitted area; mirrored constraints for right aligned vs
   // horizontal top-aligned rectangles. The .1 allowance is only for DOM
   // rounding, not extra coverage of real controls.
   const budget=(area(item.original,o)+.1)/perpendicular
   if(budget>=Math.min(item.s,horiz?width(o):height(o)))continue
   const lo=(horiz?o.left:o.top)+budget+(horiz?0:-item.s)
   const hi=(horiz?o.right:o.bottom)-budget+(horiz?item.s:0)
   intervals=[...cut(intervals,-Infinity,lo),...cut(intervals,hi,Infinity)]
   if(intervals.length===0)return []
  }
 }
 return intervals
}
// Collision case: enumerate every device CSS pixel and obstacle transition
// along Y, testing the exact shared-right intervals above. A found point is
// a hard witness of feasible preferred stacking; lack of a sampled point is
// reported as sampled feasibility only (unless viewport height proves no fit).
function stackWitness(g){
 const h=height(g.naturalA)+height(g.naturalB)+8,top=g.view.top,bottom=g.view.bottom
 if(h>bottom-top+.05)return {reason:'two heights + 8px exceed vertical viewport',bound:{h,available:bottom-top}}
 for(const aFirst of [true,false]){
  const ay=aFirst?0:height(g.naturalB)+8,by=aFirst?height(g.naturalA)+8:0
  const samples=new Set([top,bottom-h])
  for(let y=Math.ceil(top);y<=bottom-h;y+=1)samples.add(y)
  for(const o of [g.anchor,...g.guards])for(const y of [o.top,o.bottom])for(const d of [ay,by,ay+height(g.naturalA),by+height(g.naturalB)])samples.add(clamp(y-d,top,bottom-h))
  for(const y of samples){
   const valid=alignedInterval(g,'x',[y+ay,y+by])
   if(valid.length){const x=valid[0][0];return {witness:[move(g.naturalA,x-width(g.naturalA),y+ay),move(g.naturalB,x-width(g.naturalB),y+by)]}}
  }
 }
 return {reason:'no safe common-right stack on 1 CSS-pixel grid or obstacle transitions',sampled:true}
}
function classify(g){
 const x=overlap(g.naturalA,g.naturalB,'x')>.05,y=overlap(g.naturalA,g.naturalB,'y')>.05
 return x&&y?'both':x?'xOnly':y?'yOnly':'neither'
}
function verify(g,name){
 assert.ok(g.a&&g.b,name+' expected two measured boxes')
 const type=classify(g);relations[type]++
 const separate=gapOf(g.naturalA,g.naturalB,'x')>=7.95||gapOf(g.naturalA,g.naturalB,'y')>=7.95
 const shifted=!sameRect(g.a,g.naturalA)||!sameRect(g.b,g.naturalB)
 let align
 if(type==='neither'&&separate){
  assert.ok(sameRect(g.a,g.naturalA)&&sameRect(g.b,g.naturalB),name+' independently placed panels changed despite both projections separated')
  assert.ok(!g.hidden,name+' unnecessarily hid previously safe controls')
 }else if(type==='xOnly'&&gapOf(g.naturalA,g.naturalB,'y')>=7.95){
  const intervals=alignedInterval(g,'x',[g.naturalA.top,g.naturalB.top])
  if(intervals.length){
   assert.ok(!g.hidden&&near(g.a.right,g.b.right),name+' vertical projection overlap must right-align: '+JSON.stringify({g,intervals}))
   assert.ok(near(g.a.top,g.naturalA.top)&&near(g.b.top,g.naturalB.top),name+' preserved vertical distance')
   align='right'
   if(shifted&&!near(g.naturalA.right,g.naturalB.right))changed.xOnly++
  }else{
   // Both old boxes already fit: refusing alignment may retain the old pair.
   assert.ok(!g.hidden&&!hit(g.a,g.b))
   fallbacks.push({name,type,reason:'empty exact shared-right intervals with both original Y positions',bounds:g.view,anchor:g.anchor,guards:g.guards,natural:[g.naturalA,g.naturalB]})
  }
 }else if(type==='yOnly'&&gapOf(g.naturalA,g.naturalB,'x')>=7.95){
  const intervals=alignedInterval(g,'y',[g.naturalA.left,g.naturalB.left])
  if(intervals.length){
   assert.ok(!g.hidden&&near(g.a.top,g.b.top),name+' horizontal projection overlap must top-align: '+JSON.stringify({g,intervals}))
   assert.ok(near(g.a.left,g.naturalA.left)&&near(g.b.left,g.naturalB.left),name+' preserved horizontal distance')
   align='top'
   if(shifted&&!near(g.naturalA.top,g.naturalB.top))changed.yOnly++
  }else{
   assert.ok(!g.hidden&&!hit(g.a,g.b))
   fallbacks.push({name,type,reason:'empty exact shared-top intervals with both original X positions',bounds:g.view,anchor:g.anchor,guards:g.guards,natural:[g.naturalA,g.naturalB]})
  }
 }else if(type==='both'){
  const expected=stackWitness(g)
  if(expected.witness){
   assert.ok(!g.hidden&&near(g.a.right,g.b.right)&&gapOf(g.a,g.b,'y')>=7.94,name+' actual collision must prefer safe right-aligned vertical stack: '+JSON.stringify({g,expected}))
   assert.ok(gapOf(g.a,g.b,'y')<=8.07,name+' stacked gap')
   align='right';changed.both++
  }else{
   fallbacks.push({name,type,...expected,actual:g.kind,view:g.view,anchor:g.anchor,guards:g.guards,natural:[g.naturalA,g.naturalB]})
  }
 }else{
  fallbacks.push({name,type,reason:'natural separation smaller than 8px; relevant gap must be increased',natural:[g.naturalA,g.naturalB],actual:g.kind})
  // The preserved-axis rule now increases only the too-small separator.
  if(!g.hidden&&type==='xOnly'&&near(g.a.right,g.b.right)&&gapOf(g.a,g.b,'y')>=7.95)align='right'
  if(!g.hidden&&type==='yOnly'&&near(g.a.top,g.b.top)&&gapOf(g.a,g.b,'x')>=7.95)align='top'
 }
 const painted=g.overlays.filter(o=>o.visible)
 const pairAxis=g.kind==='row'&&near(g.a.top,g.b.top)?'top':g.kind==='stack'&&near(g.a.right,g.b.right)?'right':undefined
 assert.ok(g.overlays.every(o=>o.pointer==='none'&&o.aria==='true'),name+' decorative edges must never capture click/focus')
 if(pairAxis&&!g.hidden){
  assert.equal(painted.length,2,name+' missing paired edge decorations')
  const pa=painted.find(o=>o.role==='palette'),pb=painted.find(o=>o.role==='native');assert.ok(pa&&pb)
  assert.ok(near(pa.rect[pairAxis],pb.rect[pairAxis]),name+' decorative borders differ on shared axis')
  for(const [overlay,box] of [[pa,g.a],[pb,g.b]])for(const k of ['left','right','top','bottom'])assert.ok(near(overlay.rect[k],box[k],1/g.paint.scale+.06),name+' edge decoration escaped its card')
 }else assert.equal(painted.length,0,name+' unpaired/deferred card left a visible edge overlay')
 if(!g.hidden){
  assert.ok(!hit(g.a,g.b),name+' two panels still overlap: '+JSON.stringify(g))
  // Independently anchored native panels may legitimately touch a viewport
  // edge (the palette has an extra 6px inset). Unchanged native placement
  // is allowed there but translated positions must respect the joint view.
  const raw=g.viewport,px=1/g.paint.scale
  const physicalViewport={left:raw.left-px,top:raw.top-px,right:raw.right+px,bottom:raw.bottom+px}
  const nativeFits=inside(g.b,g.view)||sameRect(g.b,g.naturalB)&&inside(g.b,physicalViewport)
  assert.ok(inside(g.a,g.view)&&nativeFits,name+' popup outside usable viewport: '+JSON.stringify(g))
  for(const o of [g.anchor,...g.guards])for(const [a,original] of [[g.a,g.naturalA],[g.b,g.naturalB]])assert.ok(area(a,o)<=area(original,o)+2,name+' introduced selected text/control coverage')
  assert.ok(g.reachable,name+' native property button obscured by other panel')
 }else assert.equal(g.kind,'defer',name+' hidden for an unexpected reason')
 return {type,align,shifted}
}
// Measure a painted straight border, not the neighboring prose that can
// happen to sit behind the center of a floating card. Retain an exact device
// pixel result and compare independent straight-edge votes, not CSS alone.
function paintedBorder({data,info},r,axis,scale,tag){
 const top=axis==='top',edge=Math.round((top?r.top:r.right)*scale)-(top?0:1)
 const start=Math.ceil((top?r.left:r.top)*scale),end=Math.floor((top?r.right:r.bottom)*scale)
 const inset=Math.min(Math.floor((end-start)/4),Math.ceil(12*scale))
 const lines=[]
 for(let u=start+inset;u<end-inset;u++){
  const v=[]
  for(let d=-4;d<=4;d++){
   const x=top?u:edge-d,y=top?edge+d:u
   if(x<0||x>=info.width||y<0||y>=info.height)break
   const n=(y*info.width+x)*info.channels;v.push((data[n]+data[n+1]+data[n+2])/3)
  }
  if(v.length===9)lines.push(v)
 }
 assert.ok(lines.length>=7,tag+' insufficient observable straight border')
 const median=values=>{values.sort((a,b)=>a-b);return (values[(values.length-1)>>1]+values[values.length>>1])/2}
 const vals=Array.from({length:9},(_,i)=>median(lines.map(v=>v[i])))
 const contrast=(v,i)=>Math.min(Math.abs(v[i]-(v[7]+v[8])/2),Math.abs(v[i]-(v[0]+v[1])/2))
 const peak=v=>[3,4,5].sort((a,b)=>contrast(v,b)-contrast(v,a))[0],i=peak(vals)
 assert.ok(contrast(vals,i)>3,tag+' no physically visible border '+JSON.stringify(vals))
 const supporting=lines.filter(v=>peak(v)===i&&contrast(v,i)>3).length
 assert.ok(supporting>lines.length/2,tag+' edge pixel lacks straight-line majority '+JSON.stringify({supporting,spans:lines.length,vals}))
 return {at:edge+(top?i-4:4-i),samples:vals.map(Math.round),supporting,spans:lines.length}
}
// Regression control: false 7px peak from exterior ink and deliberately
// misaligned real one-pixel strokes. Must distinguish 0 vs 1 physical px in
// both orientations and themes; a tolerance or geometry-only test would fail.
for(const theme of ['light','dark'])for(const axis of ['top','right']){
 const bg=theme==='light'?255:31,stroke=theme==='light'?225:64,ink=theme==='light'?80:160
 const r={left:16,right:80,top:16,bottom:72},info={width:96,height:96,channels:3}
 const read=shift=>{
  const data=Buffer.alloc(info.width*info.height*3,bg),top=axis==='top',edge=top?r.top:r.right-1
  const set=(u,s,value)=>{const x=top?u:s,y=top?s:u;data.fill(value,(y*info.width+x)*3,(y*info.width+x+1)*3)}
  const from=top?r.left:r.top,to=top?r.right:r.bottom
  for(let u=from;u<to;u++){set(u,edge+shift,stroke);if(Math.abs(u-(from+to)/2)<=3)set(u,edge-1,ink)}
  return paintedBorder({data,info},r,axis,1,'pixel-oracle-control').at
 }
 assert.equal(read(1)-read(0),1,theme+' '+axis+' oracle must detect a one-pixel shift')
}
async function physicalEdge(page,g,axis,tag){
 const screenshot=await page.screenshot(evidence?{path:path.resolve(evidence,tag+'-'+axis+'.png'),animations:'disabled'}:{animations:'disabled'})
 const {data,info}=await sharp(screenshot).removeAlpha().raw().toBuffer({resolveWithObject:true})
 // innerWidth is an integer and at 125% may round 390.4 to 390.
 // The screenshot's physical coordinates use actual browser DPR.
 const scale=g.paint.scale
 assert.ok(Math.abs(info.width-g.viewport.right*scale)<=1.1,tag+' screenshot pixel scale mismatch')
 const pair=g.overlays.filter(o=>o.visible)
 assert.equal(pair.length,2,tag+' missing painted border boxes')
 const ar=pair.find(o=>o.role==='palette').rect,br=pair.find(o=>o.role==='native').rect
 assert.equal(Math.round(ar[axis]*scale),Math.round(br[axis]*scale),tag+' geometric physical edge mismatch')
 const a=paintedBorder({data,info},ar,axis,scale,tag),b=paintedBorder({data,info},br,axis,scale,tag)
 if(a.at!==b.at||diagnostic)console.log('PIXEL-DIAGNOSTIC',JSON.stringify({g,a,b,scale,tag}))
 assert.equal(a.at,b.at,tag+' '+axis+' painted pixel '+JSON.stringify({a,b}))
 edges[axis]++
 console.log('EDGE',tag,axis,a.at)
}
if(evidence)await mkdir(evidence,{recursive:true})
const tempRoot=await realpath(tmpdir())
for(const {zoom,theme} of matrix){
 const tag=zoom+'-'+theme
 const work=await mkdtemp(path.join(tempRoot,'LocalMD-projection-'))
 let browser
 try{
  browser=await chromium.launchPersistentContext(work,{...(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),locale:'en-US',headless:true})
  if(zoom!==100){
   const settings=await browser.newPage();await settings.goto('chrome://settings/appearance')
   await settings.locator('select').filter({has:settings.locator('option').filter({hasText:'125%'})}).first().selectOption({label:zoom+'%'},{timeout:6000})
   await settings.close()
  }
  const p=await browser.newPage();p.setDefaultTimeout(5000)
  const errors=[];p.on('pageerror',e=>errors.push(e.message))
  await p.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style>'}):r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
  await p.goto(origin+'/')
  await p.waitForFunction(z=>Math.abs(devicePixelRatio-z/100)<.02&&Math.abs(visualViewport.scale-1)<.02,zoom)
  await p.evaluate(({source,theme})=>{
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel();const qa=window.qa={port:port1,events:[],latest:source}
   port1.onmessage=({data})=>{qa.events.push({type:data.type,id:data.id,ok:data.ok});if(data.type==='change')qa.latest=data.value
    if(data.type==='hello'){port1.postMessage({type:'appearance',theme,toolbar:'compact'});port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,value:source,allowMarkdownConversion:true,history:{domain:'projection',seq:1,editable:true,requestFloor:0}})}
   }
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'projection'},'*',[port2]);document.body.append(el)
  },{source:selectedSource,theme})
  await p.waitForFunction(()=>qa.events.some(e=>e.type==='ready'))
  const f=p.frames()[1],fl=p.frameLocator('iframe'),pane=fl.locator('.vditor-wysiwyg > .vditor-reset:visible'),bar=fl.locator('.lmd-selection-toolbar')
  const prop=fl.locator('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]')
  const send=data=>p.evaluate(data=>qa.port.postMessage(data),data)
  const reset=async()=>{
   await p.keyboard.press('Escape')
   await bar.waitFor({state:'hidden'})
   assert.ok(await f.evaluate(()=>!document.querySelector('.vditor-wysiwyg > .vditor-panel--none')?.style.getPropertyValue('--lmd-pair-shift')),'native panel translation leaked after closing selection toolbar')
   assert.ok(await f.evaluate(()=>Array.from(document.querySelectorAll('.lmd-pair-edgeline')).every(e=>e.hidden&&getComputedStyle(e).display==='none')),'decorative edges leaked when the two windows closed')
   resets++
  }
  async function gesture(selector,word,endWord){
   const target=pane.locator(selector).filter({hasText:word}).first()
   await target.scrollIntoViewIfNeeded()
   const points=await target.evaluate((el,{word,endWord})=>{
    const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
    function point(key,end,center=false){
     walk.currentNode=el
     for(let t;t=walk.nextNode();){const i=t.data.indexOf(key);if(i<0||t.parentElement?.closest('[data-lmd-fold-token],[contenteditable=false]'))continue
      const r=document.createRange();r.setStart(t,end?i+key.length:i);r.setEnd(t,center?i+key.length:end?i+key.length:i)
      const b=r.getBoundingClientRect();return [center?(b.left+b.right)/2:b.left,(b.top+b.bottom)/2]
     }
     throw Error('visible text not found '+key)
    }
    return endWord?[point(word,false),point(endWord,true)]:[point(word,false,true)]
   },{word,endWord})
   if(endWord){
    // Start at the rightmost endpoint for a genuine reverse drag.
    await p.mouse.move(...points[1]);await p.mouse.down();await p.mouse.move(...points[0],{steps:12});await p.mouse.up()
   }else await p.mouse.dblclick(...points[0])
   await bar.waitFor()
   await f.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   const selection=await f.evaluate(()=>{const s=getSelection(),r=s.getRangeAt(0);return {text:s.toString(),reverse:s.anchorNode===r.endContainer&&s.anchorOffset===r.endOffset}})
   if(endWord){assert.ok(selection.reverse&&selection.text.includes(word)&&selection.text.includes(endWord),JSON.stringify({word,endWord,selection}))}
   else assert.equal(selection.text.trim(),word)
   return selection.text
  }
  // Natural placement oracle: calculate the pre-collision palette anchor
  // solely from actual Range geometry and unchanged pane clipping. Native
  // anchor is independently tracked in CSS; subtract its visual translation.
  // For several real gestures below, compare both values against actual
  // single-window renders with their counterpart preference disabled.
  const geometry=()=>f.evaluate(()=>{
   const a=document.querySelector('.lmd-selection-toolbar'),n=document.querySelector('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]')
   const pane=document.querySelector('.vditor-wysiwyg > .vditor-reset'),s=getSelection()
   if(!a||!pane||a.hidden||!s?.rangeCount||s.isCollapsed)return
   const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom}}
   const p=rect(pane)
   let l=Math.max(0,p.left),r=Math.min(innerWidth,p.right),t=Math.max(0,p.top),b=Math.min(innerHeight,p.bottom)
   for(let el=pane.parentElement;el&&el!==document.documentElement;el=el.parentElement){
    const css=getComputedStyle(el),q=rect(el)
    if(css.overflowX!=='visible'){const x=q.left+el.clientLeft;l=Math.max(l,x);r=Math.min(r,x+el.clientWidth)}
    if(css.overflowY!=='visible'){const y=q.top+el.clientTop;t=Math.max(t,y);b=Math.min(b,y+el.clientHeight)}
   }
   const rs=Array.from(s.getRangeAt(0).getClientRects()).filter(c=>c.height>0&&c.bottom>t&&c.top<b&&c.right>=l&&c.left<=r)
   if(!rs.length)return {outside:true,sel:s.toString()}
   const top=Math.max(t,Math.min(...rs.map(r=>r.top))),bottom=Math.min(b,Math.max(...rs.map(r=>r.bottom))),left=Math.max(l,Math.min(...rs.map(r=>r.left))),right=Math.min(r,Math.max(...rs.map(r=>r.right)))
   const lineHeight=Math.max(...rs.map(r=>r.height),1),w=a.getBoundingClientRect().width,h=a.getBoundingClientRect().height,inset=6,gap=16,gapY=14
   const clamp=(x,l,r)=>Math.max(l,Math.min(x,r))
   const maxY=Math.max(inset,innerHeight-inset-h),minY=Math.min(maxY,Math.max(inset,t)),maxLeft=Math.max(inset,innerWidth-inset-w)
   const wide=bottom-top>lineHeight*1.4||right-left>Math.max(w*2,(p.right-p.left)*.55)
   const rx=right+gap,lx=left-gap-w,ay=top-gapY-h,by=bottom+gapY
   let x=clamp(rx,inset,maxLeft),y
   if(wide&&rx<=maxLeft){x=Math.max(rx,innerWidth-w-gap);y=top-12}
   else if(wide&&lx>=inset){x=lx;y=top-12}
   else if(by+h<=innerHeight-inset)y=by
   else if(ay>=minY)y=ay
   else if(rx<=maxLeft){x=rx;y=top-12}
   else if(lx>=inset){x=lx;y=top-12}
   else if(top-minY>=innerHeight-bottom)y=ay
   else y=by
   x=clamp(x,inset,maxLeft);y=clamp(y,minY,maxY)
   const palette=rect(a),naturalA={left:x,top:y,right:x+palette.right-palette.left,bottom:y+palette.bottom-palette.top},anchor={left,right,top,bottom}
   const view={left:inset,right:maxLeft+w,top:minY,bottom:maxY+h}
   if(!n||n.style.display!=='block'||n.hasAttribute('data-lmd-outside')||(n.offsetWidth===0||n.offsetHeight===0))return {single:true,a:palette,naturalA,view,sel:s.toString()}
   const q=rect(n),translate=n.style.getPropertyValue('--lmd-pair-shift').trim().split(/\s+/).map(parseFloat),dx=Number.isFinite(translate[0])?translate[0]:0,dy=Number.isFinite(translate[1])?translate[1]:0
   const naturalB={left:q.left-dx,right:q.right-dx,top:q.top-dy,bottom:q.bottom-dy},guards=[]
   const valid=e=>e&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden'
   const rail=document.getElementById('lmd-outline-rail');if(valid(rail))guards.push(rect(rail))
   const owner=s.focusNode instanceof Element?s.focusNode:s.focusNode?.parentElement
   const task=owner?.closest('li.vditor-task'),cell=owner?.closest('td,th')
   if(n.hasAttribute('data-lmd-task-strip')&&task){
    // Include the actual primary, nearby siblings, parent and nearest
    // descendant checkbox hitboxes, exactly the controls at risk.
    const items=new Set([task])
    for(const side of ['previousElementSibling','nextElementSibling']){let item=task[side];for(let i=0;i<2&&item?.tagName==='LI';i++,item=item[side])items.add(item)}
    const parent=task.parentElement?.closest('li');if(parent)items.add(parent)
    if(task.lastElementChild?.matches('ul,ol')&&task.lastElementChild.firstElementChild)items.add(task.lastElementChild.firstElementChild)
    let previous=task.previousElementSibling
    for(let i=0;i<4&&previous;i++){const list=previous.lastElementChild,child=list?.lastElementChild;if(!list?.matches('ul,ol')||!child)break;items.add(child);previous=child}
    for(const item of items){const box=item.querySelector(':scope>input[type=checkbox],:scope>p>input[type=checkbox]');if(valid(box))guards.push(rect(box))}
   }else if(!n.hasAttribute('data-lmd-action-strip')){
    const block=cell?.closest('table')??owner?.closest('h1,h2,h3,h4,h5,h6,p,li,blockquote')
    if(cell)guards.push(rect(cell))
    const interactive='table,pre,img,figure,[data-type=code-block],[data-type=math-block],p:has(>img),ul:has(>li[data-lmd-fold])'
    for(const side of ['previousElementSibling','nextElementSibling']){let e=block?.[side];for(let i=0;i<2&&e;i++,e=e[side])if(e.matches(interactive)&&valid(e))guards.push(rect(e))}
   }
   const hidden=n.hasAttribute('data-lmd-pair-deferred')
   const controls=[...n.querySelectorAll(':scope > button')].filter(e=>e.offsetWidth>0&&e.offsetHeight>0)
   const reachable=controls.every(btn=>{const r=btn.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!hit&&btn.contains(hit)})
   const overlays=Array.from(document.querySelectorAll('.lmd-pair-edgeline')).map(e=>({role:e.classList.contains('lmd-pair-edgeline--palette')?'palette':'native',visible:valid(e)&&!e.hidden,pointer:getComputedStyle(e).pointerEvents,aria:e.getAttribute('aria-hidden'),rect:rect(e)}))
   return {a:palette,b:q,overlays,naturalA,naturalB,view,viewport:{left:0,top:0,right:Math.max(innerWidth,document.documentElement.getBoundingClientRect().right,visualViewport?.width??innerWidth),bottom:Math.max(innerHeight,visualViewport?.height??innerHeight)},anchor,guards,hidden,reachable,kind:a.dataset.lmdPair,sel:s.toString(),panelSide:n.dataset.lmdPropertyPlace,paint:{scale:devicePixelRatio,paletteBorder:getComputedStyle(a).borderTopWidth,nativeBorder:getComputedStyle(n).borderTopWidth,nativeTranslate:getComputedStyle(n).translate,nativeTransform:getComputedStyle(n).transform,paletteShadow:getComputedStyle(a).boxShadow,nativeShadow:getComputedStyle(n).boxShadow}}
  })
  const counts={paired:0,single:0},pixelDone=new Set();let stableDone=false
  for(const [w,h] of widths){
   await reset()
   await p.setViewportSize({width:Math.round(w*zoom/100),height:Math.round(h*zoom/100)});await pane.waitFor()
   const fixtureCases=diagnostic&&w===diagnosticWidth?cases.slice(0,cases.findIndex(c=>c[0]===diagnostic)+1):(process.env.QA_PROJECTION_QUICK==='1'?cases.slice(0,10):cases)
   for(const [name,selector,word,endWord] of fixtureCases){
    const label=tag+'-'+w+'x'+h+'-'+name
    try{
     await reset()
     const text=await gesture(selector,word,endWord)
     // The native kernel has a deferred property update. Wait for the
     // authentic anchor to settle, without measuring a stale toolbar.
     await p.waitForTimeout(285)
     const g=await geometry()
     if(!g||g.outside||g.single){
      counts.single++;console.log('SINGLE',label,g?.single?'native not available for this exact selection':'selection clipped')
      // Do not count this as a successful pair; it is still a genuine
      // editor selection and must not make an edit or lose selected text.
      assert.ok(g&&g.sel===text)
      continue
     }
     assert.equal(g.sel,text)
     const result=verify(g,label);counts.paired++;total++
     const pixelKey=result.align+'-'+(name.startsWith('task-')?name:name.startsWith('table-')?'table':'text')
     if(result.align&&result.shifted&&(!diagnostic||name===diagnostic&&w===diagnosticWidth)&&!pixelDone.has(pixelKey)){
      await physicalEdge(p,g,result.align,label);pixelDone.add(pixelKey)
     }
     if(!stableDone&&result.align&&g.overlays.some(o=>o.visible)){
      const writes=await f.evaluate(async()=>{
       let writes=0;const ob=new MutationObserver(records=>{writes+=records.length})
       for(const e of document.querySelectorAll('.lmd-pair-edgeline,.vditor-wysiwyg>.vditor-panel--none'))ob.observe(e,{attributes:true,attributeFilter:['style','hidden']})
       for(let i=0;i<8;i++)await new Promise(requestAnimationFrame)
       ob.disconnect();return writes
      })
      assert.equal(writes,0,label+' settled edges still repeatedly wrote geometry')
      stableDone=true
     }
     // Independently validate natural-anchor reconstruction at one
     // unambiguous top-level list word per profile, with actual counterpart
     // setting disabled and each separate native window re-opened by mouse.
     if(w===1280&&name==='ul-mid'){
      try{
      await reset();await send({type:'autoContextPanel',enabled:false})
      await gesture(selector,word);await p.waitForTimeout(285)
      const solo=await geometry();assert.ok(solo?.single&&sameRect(solo.a,solo.naturalA),'natural palette reconstruction differs from standalone render')
      await reset();await send({type:'autoContextPanel',enabled:true});await send({type:'selectionToolbar',enabled:false})
      await pane.locator(selector).filter({hasText:word}).first().scrollIntoViewIfNeeded()
      // Same trajectory as the ordinary double-click, but no palette expected.
      const xy=await pane.locator(selector).filter({hasText:word}).first().evaluate((e,key)=>{
       const walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
       for(let t;t=walk.nextNode();){const i=t.data.indexOf(key);if(i<0)continue;const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+key.length);const q=r.getBoundingClientRect();return [q.x+q.width/2,q.y+q.height/2]}
      },word)
      await p.mouse.dblclick(...xy);await prop.waitFor({state:'visible'});await p.waitForTimeout(285)
      assert.equal(await prop.evaluate(n=>n.style.getPropertyValue('--lmd-pair-shift')),'')
      const soloN=await prop.evaluate(n=>{const q=n.getBoundingClientRect();return {left:q.left,top:q.top,right:q.right,bottom:q.bottom}})
      // Identical source and selection; viewport scroll may vary by a
      // subpixel. Verify the natural rectangle's translation witness.
      assert.ok(sameRect(soloN,g.naturalB),label+' native natural rectangle differs with disabled counterpart '+JSON.stringify({soloN,natural:g.naturalB}))
      independentOracles++
      }finally{await send({type:'autoContextPanel',enabled:true});await send({type:'selectionToolbar',enabled:true});await reset()}
      await gesture(selector,word)
     }
     if(w===780&&name==='ul-mid'){
      const before=await f.evaluate(()=>getSelection().toString())
      const paneBox=await pane.boundingBox()
      await p.mouse.move(paneBox.x+Math.min(70,paneBox.width*.2),paneBox.y+paneBox.height*.5)
      await p.mouse.wheel(0,26);await p.waitForTimeout(140)
      const scroll=await geometry()
      if(scroll&&!scroll.single&&!scroll.outside){assert.equal(scroll.sel,before);verify(scroll,label+'-scroll');scrolls++}
      await p.mouse.wheel(0,-26);await p.waitForTimeout(140)
      const back=await geometry()
      if(back&&!back.single&&!back.outside){assert.equal(back.sel,before);verify(back,label+'-scroll-back');scrolls++}
     }
     if((w===550&&name==='ul-start')||(w===390&&name==='table-cell')){
      await bar.locator('button.lmd-selection-type-button').click()
      const menu=fl.locator('.lmd-selection-types');await menu.waitFor()
      assert.ok(await menu.evaluate(m=>{
       const mr=m.getBoundingClientRect()
       return mr.top>=0&&mr.bottom<=innerHeight+.05&&mr.left>=0&&mr.right<=innerWidth+.05&&[document.querySelector('.lmd-selection-toolbar'),document.querySelector('.vditor-wysiwyg>.vditor-panel--none')].every(el=>{
        if(!el||getComputedStyle(el).visibility==='hidden'||el.hidden)return true
        const r=el.getBoundingClientRect();return !(r.left<mr.right-.1&&r.right>mr.left+.1&&r.top<mr.bottom-.1&&r.bottom>mr.top+.1)
       })
      }),label+' type submenu overlaps either window or viewport')
      await p.keyboard.press('Escape');await menu.waitFor({state:'hidden'});menuChecks++
     }
    }catch(e){
     const report={name:label,error:e.message.split('\n')[0]}
     failures.push(report);console.log('FAIL',JSON.stringify(report))
    }
   }
  }
  await reset()
  await send({type:'checkpoint',id:'projection-final'})
  await p.waitForFunction(()=>qa.events.some(e=>e.type==='checkpoint'&&e.id==='projection-final'))
  const final=await p.evaluate(()=>({latest:qa.latest,changes:qa.events.filter(e=>e.type==='change'),checkpoint:qa.events.find(e=>e.type==='checkpoint'&&e.id==='projection-final')}))
  assert.equal(final.latest,selectedSource);assert.deepEqual(final.changes,[]);assert.equal(final.checkpoint.ok,true)
  assert.deepEqual(errors,[])
  console.log('PROFILE',tag,counts,'painted edges',Array.from(pixelDone))
 }finally{
  await browser?.close()
  const resolved=await realpath(work);assert.ok(path.dirname(resolved).toLowerCase()===tempRoot.toLowerCase()&&path.basename(resolved).startsWith('LocalMD-projection-'))
  await rm(resolved,{recursive:true,force:true})
 }
}
console.log('SUMMARY',JSON.stringify({matrix,total,relations,changed,edges,scrolls,menuChecks,resets,independentOracles,fallbacks,failures}))
assert.deepEqual(failures,[])
if(!diagnostic)assert.ok(relations.neither>0&&changed.xOnly>0&&changed.yOnly>0&&changed.both>0,'need actual changed cases in all three alignment classes, and a genuinely separate case')
if(!diagnostic)assert.ok(edges.top>0&&edges.right>0&&scrolls>0&&menuChecks>0&&independentOracles>0,'paired paint, scroll, menu and isolated natural-anchor evidence')
else assert.ok(edges.top+edges.right===matrix.length,'each focused case must actually align and paint a measured edge')
