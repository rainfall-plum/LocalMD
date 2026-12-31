// Native mouse selections in the isolated production editor. DOM reads measure
// geometry only. No property popup, selection range or document is injected.
import assert from 'node:assert/strict'
import {readFile,mkdtemp,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import sharp from 'sharp'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const work=await mkdtemp(resolve(tmpdir(),'lmd-pair-test-')),evidence=process.env.LOCALMD_PAIR_EVIDENCE
const zoom=Number(process.env.LOCALMD_PAIR_ZOOM||100),theme=process.env.LOCALMD_PAIR_THEME||'light'
if(evidence)await mkdir(evidence,{recursive:true})
const browser=await chromium.launchPersistentContext(work,{...(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),locale:'en-US',headless:true})
// Set actual Chrome page zoom, not device metrics or pinch zoom, in this disposable profile.
if(zoom!==100){
 const pref=await browser.newPage();await pref.goto('chrome://settings/appearance')
 await pref.locator('select').filter({has:pref.locator('option').filter({hasText:'125%'})}).first().selectOption({label:zoom+'%'},{timeout:6000});await pref.close()
}
const origin='http://127.0.0.1:17680'
try{
 const page=await browser.newPage();page.setDefaultTimeout(4000)
 const errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style>'}):
  r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
 await page.goto(origin+'/')
 const md='- Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliet\n- Next item\n\n1. Mercury Venus Earth Mars Jupiter Saturn Uranus Neptune\n2. Another item\n\n| City | Name |\n| --- | --- |\n| Toronto | Boston |\n| Paris | Oslo |'
 await page.waitForFunction(z=>Math.abs(devicePixelRatio-z/100)<.02&&Math.abs(visualViewport.scale-1)<.02,zoom)
 await page.evaluate(({md,theme})=>{
  const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
  const {port1,port2}=new MessageChannel();window.qa={port:port1,events:[]}
  port1.onmessage=({data})=>{window.qa.events.push(data.type);if(data.type==='hello'){
   port1.postMessage({type:'appearance',theme,toolbar:'compact'});port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,value:md,history:{domain:'dual-toolbar',seq:1,editable:true,requestFloor:0}})
  }}
  el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'dual'},'*',[port2]);document.body.append(el)
 },{md,theme})
 await page.waitForFunction(()=>window.qa.events.includes('ready'))
 const frame=page.frameLocator('iframe'),pane=frame.locator('.vditor-wysiwyg > .vditor-reset:visible'),toolbar=frame.locator('.lmd-selection-toolbar')
 const panel=frame.locator('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]:visible')
 async function selectWord(selector,word){
   const target=pane.locator(selector).first()
   await target.scrollIntoViewIfNeeded()
   await page.keyboard.press('Escape');await page.mouse.click(2,2)
   const {x,y}=await target.evaluate((el,word)=>{
    const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
    for(let t;t=walk.nextNode();){const i=t.data.indexOf(word);if(i<0)continue
     const r=document.createRange();r.setStart(t,i);r.setEnd(t,i+word.length);const b=r.getBoundingClientRect()
     return {x:(b.left+b.right)/2,y:(b.top+b.bottom)/2}
    }
    throw Error('word not found')
   },word)
   await page.mouse.dblclick(x,y);await toolbar.waitFor()
   await panel.waitFor();await page.waitForTimeout(290)
 }
 let movedFixture,menuChecks=0,stable=false;let n=0,rows=0,stacks=0,natural=0,edges=0
 for(const [width,height] of [[550,430],[390,700],[780,400]]){
  await page.setViewportSize({width:Math.round(width*zoom/100),height:Math.round(height*zoom/100)});await pane.waitFor()
  for(const [selector,word] of [['ul>li','Alpha'],['ul>li','Echo'],['ul>li','India'],['ol>li','Jupiter'],['tbody td','Toronto']]){
   await selectWord(selector,word)
   const g=await toolbar.evaluate(p=>{
    const n=document.querySelector('.vditor-wysiwyg > .vditor-panel--none[data-lmd-anchor]')
    const reading=el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}}
    const a=reading(p),b=reading(n)
    const d=Object.fromEntries([...n.querySelectorAll(':scope > button')].map(x=>[x.dataset.type,reading(x)]))
    return {a,b,d,dx:n.style.getPropertyValue('--lmd-pair-shift'),kind:p.dataset.lmdPair,sel:getSelection().toString(),table:!!n.querySelector(':scope>.lmd-table-dimensions'),outside:n.hasAttribute('data-lmd-outside'),compact:n.hasAttribute('data-lmd-action-strip'),overlap:a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y}
   })
   assert.equal(g.sel.trim(),word);if(g.outside)throw Error('property panel not in view')
   assert.equal(g.overlap,false,JSON.stringify({width,height,word,...g}))
   if(g.kind==='row'){
    rows++;assert.ok(Math.abs(g.a.y-g.b.y)<.03,'same top border box')
    assert.ok(Math.max(g.a.x-g.b.x-g.b.w,g.b.x-g.a.x-g.a.w)>=8-.03,'at least 8px row gap; preserve already clear natural spacing')
    if(!edges){
     const shot=await page.screenshot(evidence?{path:resolve(evidence,'paired-'+theme+'-'+zoom+'.png')}:{})
     const {data,info}=await sharp(shot).removeAlpha().raw().toBuffer({resolveWithObject:true})
     const scale=await page.evaluate(()=>devicePixelRatio);console.log("screenshot scale",scale,info.width,await page.evaluate(()=>devicePixelRatio))
     const scan=box=>{
      const sy=Math.round(box.y*scale),x=Math.round((box.x+box.w*.5)*scale),ys=[]
      for(let y=sy-3;y<=sy+3;y++){let total=0;for(let dx=-2;dx<=2;dx++)for(let ch=0;ch<3;ch++)total+=data[(y*info.width+x+dx)*info.channels+ch];ys.push(total/15)}
      const fill=ys[6],exterior=ys[0]
      // For both light and dark themes the painted edge contrasts with the
      // card interior; exclude outer shadow/background from the search.
      const k=[2,3,4].sort((a,b)=>Math.abs(ys[b]-fill)-Math.abs(ys[a]-fill))[0]
      return {y:sy-3+k,ys:ys.map(v=>Math.round(v)),exterior}
     }
     const a=scan(g.a),b=scan(g.b);console.log('painted edges',theme,zoom,a,b)
     assert.ok([a,b].every(e=>Math.max(...e.ys)-Math.min(...e.ys)>6),'both physical lines must actually be painted');assert.equal(a.y,b.y,'same physical screenshot row for both painted top edges');edges++
    }
   }else if(g.kind==='stack')stacks++;else if(g.kind==='natural')natural++;else if(g.kind!=='offset')throw Error('Both panels should fit this fixture: '+JSON.stringify(g))
   if(!g.table){
    assert.ok(g.compact);assert.equal(g.overlap,false,JSON.stringify({width,height,word,...g}))
    // Prove the native button is still reachable, not merely painted.
    const reached=await panel.evaluate(p=>[...p.querySelectorAll(':scope > button')].every(btn=>{
     const r=btn.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
     return btn.contains(hit)
    }))
    assert.ok(reached,'compact move controls must remain hittable')
   }else{
    // No partial exception: table inputs and controls stay clear, too.
    assert.ok(g.d.up&&g.d.down)
    const hit=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y
    if(width===390||width===550)assert.ok(!hit(g.a,g.d.up)&&!hit(g.a,g.d.down),'nearby table move controls remain clear when feasible')
   }
   if(g.dx&&!g.table&&g.d.down)movedFixture??={selector,word,width,height}
   if(!stable&&g.kind==='row'){
    const changes=await panel.evaluate(async p=>{
     let writes=0;const ob=new MutationObserver(records=>{writes+=records.length})
     ob.observe(p,{attributes:true,attributeFilter:['style']})
     for(let i=0;i<8;i++)await new Promise(requestAnimationFrame)
     ob.disconnect();return writes
    })
    assert.equal(changes,0,'settled native panel has no mutation/layout feedback');stable=true
   }
   if((g.table||g.kind==='row')&&menuChecks<3){
    const type=toolbar.locator('button.lmd-selection-type-button')
    await type.click();const m=frame.locator('.lmd-selection-types');await m.waitFor()
    const result=await m.evaluate(m=>{
     const t=document.querySelector('.lmd-selection-toolbar'),p=document.querySelector('.vditor-wysiwyg>.vditor-panel--none')
     const r=m.getBoundingClientRect(),hit=e=>{if(getComputedStyle(e).visibility==='hidden')return false;const b=e.getBoundingClientRect();return r.left<b.right-.1&&r.right>b.left+.1&&r.top<b.bottom-.1&&r.bottom>b.top+.1}
     return {hitTool:hit(t),hitPanel:hit(p),usable:r.height>=32&&r.top>=0&&r.bottom<=innerHeight+.1}
    })
    assert.deepEqual(result,{hitTool:false,hitPanel:false,usable:true});await type.click();menuChecks++
   }
   n++
  }
 }
 assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>window.qa.events.filter(e=>e==='change').length),0)
 assert.ok(rows>0&&edges>0&&natural>0&&menuChecks===3)
 if(movedFixture&&zoom===100&&theme==='light'){
  const {selector,word,width,height}=movedFixture;await page.setViewportSize({width,height});await selectWord(selector,word)
  // A real click on a translated native control must reach that same
  // button despite closing the selection toolbar on pointerdown.
  const nativeButton=panel.locator(':scope>button[data-type=down]')
  const before=await pane.innerText()
  await nativeButton.click()
  await page.frames()[1].waitForFunction(value=>document.querySelector('.vditor-wysiwyg>.vditor-reset').innerText!==value,before,{timeout:1500})
  assert.notEqual(await pane.locator(selector).first().innerText(),before,'native move click actually changes item order')
  console.log('PASS translated native move click',movedFixture)
 }
 console.log('PASS',n,'real mouse selections',{theme,zoom,rows,stacks,natural,edges},'no Markdown changes')
}finally{await browser.close();await rm(work,{recursive:true,force:true})}
