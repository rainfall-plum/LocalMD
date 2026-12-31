// Pixel-level real Chrome acceptance for the two visible upper border lines.
// All content is generated QA text; screenshots are optional external files.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {chromium} from 'playwright'
import sharp from 'sharp'
const html=await readFile(resolve(process.env.LOCALMD_EDITOR_OUT_DIR||'dist/web','editor.html'),'utf8')
const bin=process.env.LOCALMD_BROWSER_EXECUTABLE||process.env.CHROME_BIN
const browser=await chromium.launch(bin?{executablePath:bin}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const origin='http://127.0.0.1:17680',probe=process.env.LOCALMD_EDGE_PROBE==='1'
const distance=(a,b)=>a.reduce((s,v,i)=>s+(v-b[i])**2,0)
const rgb=s=>{
 const p=s.match(/[\d.]+%?/g)||[],n=p.map(x=>x.endsWith('%')?parseFloat(x)/100:parseFloat(x))
 return [n[0],n[1],n[2],n[3]??1]
}
const blend=(paint,paper)=>paint.slice(0,3).map((v,i)=>v*paint[3]+paper[i]*(1-paint[3]))
function borderRow(img,info,rect,edge,expected){
 const {width,channels,height}=info
 const xmin=Math.ceil((rect.x+rect.w*.28)*rect.scale),xmax=Math.floor((rect.x+rect.w*.72)*rect.scale)
 assert.ok(xmax-xmin>=8)
 const y0=Math.max(0,expected-Math.ceil(3*rect.scale)),y1=Math.min(height-1,expected+Math.ceil(3*rect.scale))
 let chosen,score=Infinity,rows=[]
 for(let y=y0;y<=y1;y++){
  const samples=Array.from({length:3},(_,c)=>{
   const values=[]
   for(let x=xmin;x<xmax;x++)values.push(img[(y*width+x)*channels+c])
   values.sort((a,b)=>a-b);return values[values.length>>1]
  })
  rows.push({y,rgb:samples})
  const d=distance(samples,edge)+Math.abs(y-expected)*.0001
  if(d<score){chosen={y,rgb:samples};score=d}
 }
 assert.ok(chosen&&score<2400,JSON.stringify({rect,edge,rows}))
 return {chosen,rows}
}
try{
 let count=0,offsets=[]
 for(const dpr of [1,1.25,1.5])for(const theme of ['light','dark']){
  const context=await browser.newContext({viewport:{width:1000,height:650},deviceScaleFactor:dpr})
  const page=await context.newPage();page.setDefaultTimeout(5000)
  await page.route('**/*',r=>r.request().url()===origin+'/'?r.fulfill({contentType:'text/html',body:'<!doctype html><style>*{margin:0}iframe{width:100vw;height:100vh;border:0;display:block}</style>'}):
   r.request().url()===origin+'/editor.html'?r.fulfill({contentType:'text/html;charset=utf-8',body:html}):r.abort())
  await page.goto(origin+'/')
  await page.evaluate(theme=>{
   const el=document.createElement('iframe');el.src='/editor.html';el.setAttribute('sandbox','allow-scripts')
   const {port1,port2}=new MessageChannel();window.qa={port:port1,events:[]}
   port1.onmessage=({data})=>{window.qa.events.push(data.type);if(data.type==='hello'){
    port1.postMessage({type:'appearance',theme,toolbar:'compact'});
    port1.postMessage({type:'state',mode:'wysiwyg',readOnly:false,value:'Before paragraph.\n\n- Alpha Bravo Charlie Delta Echo Foxtrot Golf Hotel India Juliet\n- Next item\n\nAfter paragraph.',history:{domain:'pixel-border',seq:1,editable:true,requestFloor:0}})
   }}
   el.onload=()=>el.contentWindow.postMessage({type:'connect',challenge:'edges'},'*',[port2]);document.body.append(el)
  },theme)
  await page.waitForFunction(()=>window.qa.events.includes('ready'))
  const frame=page.frameLocator('iframe'),pane=frame.locator('.vditor-wysiwyg > .vditor-reset:visible'),toolbar=frame.locator('.lmd-selection-toolbar'),panel=frame.locator('.vditor-wysiwyg > .vditor-panel--none[data-lmd-selection-paired]:visible')
  const point=await pane.locator('li').first().evaluate(el=>{
   const t=el.firstChild,i=t.textContent.indexOf('Echo'),r=document.createRange()
   r.setStart(t,i);r.setEnd(t,i+4);const b=r.getBoundingClientRect();return {x:(b.left+b.right)/2,y:(b.top+b.bottom)/2}
  })
  await page.mouse.dblclick(point.x,point.y);await toolbar.waitFor();await panel.waitFor();await page.waitForTimeout(250)
  const geom=await toolbar.evaluate(el=>{
   const node=document.querySelector('[data-lmd-selection-paired]')
   const describe=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return {x:r.x,y:r.y,w:r.width,h:r.height,bg:s.backgroundColor,border:s.borderTopColor,borderWidth:parseFloat(s.borderTopWidth),edge:s.getPropertyValue('--lmd-tool-edge'),shadow:s.boxShadow}}
   return {a:describe(el),b:describe(node),dpr:devicePixelRatio,viewport:innerWidth}
  })
  assert.ok(Math.abs(geom.a.y-geom.b.y)<.02&&Math.abs(geom.a.h-geom.b.h)<1)
  const screenshot=await page.screenshot()
  const {data,info}=await sharp(screenshot).removeAlpha().raw().toBuffer({resolveWithObject:true})
  const host=await page.evaluate(()=>{const r=document.querySelector('iframe').getBoundingClientRect();return {width:innerWidth,dpr:devicePixelRatio,frameWidth:r.width}})
  const scale=geom.dpr
  assert.ok(scale>0&&Number.isFinite(scale),JSON.stringify({info,geom,host}))
  const expected=Math.round(geom.a.y*scale)
  const edge=(box,selection)=>blend(rgb(box.borderWidth===0&&selection?box.edge:box.border),rgb(box.bg))
  const a=borderRow(data,info,{...geom.a,scale},edge(geom.a,true),expected)
  const b=borderRow(data,info,{...geom.b,scale},edge(geom.b,false),expected)
  const delta=b.chosen.y-a.chosen.y
  offsets.push(delta)
  console.log('EDGE',dpr,theme,JSON.stringify({top:geom.a.y,scale,host,frameDpr:geom.dpr,widths:[geom.a.borderWidth,geom.b.borderWidth],a:a.chosen,b:b.chosen,delta,rows:probe?[a.rows,b.rows]:undefined}))
  if(!probe)assert.equal(delta,0,'top border stroke must paint on the same physical pixel row')
  if(!probe&&dpr===1.25&&process.env.LOCALMD_EDGE_SCREENSHOT_DIR)await page.screenshot({path:resolve(process.env.LOCALMD_EDGE_SCREENSHOT_DIR,'selection-edge-'+theme+'.png')})
  assert.equal(await page.evaluate(()=>window.qa.events.filter(e=>e==='change').length),0)
  await context.close();count++
 }
 console.log('PASS',count,'physical-pixel border measurements',offsets)
}finally{await browser.close()}
