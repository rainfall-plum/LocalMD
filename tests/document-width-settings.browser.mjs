// Real Windows owner browser: new editor width and preview-only transparency.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath,stat} from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright'
import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const tempRoot=await realpath(os.tmpdir()),temp=await mkdtemp(path.join(tempRoot,'LocalMD-width-settings-')),notes=path.join(temp,'notes'),out=process.env.LOCALMD_WIDTH_EVIDENCE
const doc=path.join(notes,'列宽验证.md'),near=path.join(notes,'相邻文件.md'),q=String.fromCharCode(96).repeat(3)
const body=['# 列宽验证','普通正文：选择适合自己的阅读距离。 This is the actual Markdown content column.','## 表格','| 甲 | 乙 | 丙 |\n| --- | --- | --- |\n| 1 | 2 | 3 |',q+'js\nconst message = "preserved source";\n'+q,...Array.from({length:70},(_,i)=>'正文 '+i+'。 内容宽度变更仅影响显示，不应改变文件、草稿或编辑权。')].join('\n\n')+'\n'
const bytes=Buffer.from('\ufeff'+body.replaceAll('\n','\r\n')),nearBytes=Buffer.from('# untouched\n')
const key='localmd.ui.documentWidthPercent',transKey='localmd.ui.widthPreviewTransparency'
const records=[],errors=[],external=[],writes=[]
let browser,service,context,port
const modeLabels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const approx=(v,w,label,t=3)=>assert.ok(Math.abs(v-w)<=t,label+': actual '+v+', expected '+w)
const hash=b=>createHash('sha256').update(b).digest('hex')
try{
 await mkdir(notes);await writeFile(doc,bytes);await writeFile(near,nearBytes);if(out)await mkdir(out,{recursive:true})
 const mt=(await stat(doc,{bigint:true})).mtimeNs,nt=(await stat(near,{bigint:true})).mtimeNs
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'fixture',path:notes,access:'edit'}];cfg.storage.stateDir=path.join(temp,'state');cfg.storage.imageDir=path.join(temp,'images');cfg.lan.sharesFile=path.join(temp,'disabled.yaml');cfg.plantuml.enabled=false;cfg.save.mode='manual'
 port=await new Promise((r,j)=>{const s=net.createServer().once('error',j).listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>r(n))})})
 assert.notEqual(port,17680);cfg.server.port=port
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
 const matrix=[[1920,1080,'light'],[1440,900,'dark'],[1024,768,'light'],[390,844,'dark'],[320,568,'light']]
 for(const [w,h,scheme]of matrix){
  context=await browser.newContext({viewport:{width:w,height:h},colorScheme:scheme,hasTouch:w===390})
  await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
  const p=await context.newPage(),fr=p.frameLocator('iframe.lmd-editor'),html=fr.locator('html')
  p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(e.message));p.on('response',r=>{if(r.request().method()==='PUT'&&r.url().endsWith('/content'))writes.push(r.status())})
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const btn=name=>p.getByRole('button',{name,exact:true})
  const dialog=p.getByRole('dialog',{name:'设置',exact:true}),tab=name=>dialog.getByRole('tab',{name,exact:true})
  const widthSlider=()=>dialog.getByRole('slider',{name:'正文宽度',exact:true}),alphaSlider=()=>dialog.getByRole('slider',{name:'设置背景透明度',exact:true})
  const pane=(mode,reading=false)=>fr.locator(reading||mode==='sv'?'.vditor-preview > .vditor-reset:visible':mode==='ir'?'.vditor-ir > .vditor-reset:visible':'.vditor-wysiwyg > .vditor-reset:visible')
  const openSettings=async()=>{const setting=btn('设置');if(await setting.isVisible())await setting.click();else{await btn('更多').click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}await dialog.waitFor();await tab('编辑区宽度').click()}
  const closeSettings=async()=>{await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});await ready()}
  const switchMode=async(mode)=>{await btn(modeLabels[mode]).click();await fr.locator('html[data-mode='+mode+']').waitFor({state:'attached'});await ready()}
  const reading=async(on)=>{if(on){await btn('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await fr.locator('html[data-reading=yes]').waitFor({state:'attached'})}else{await btn('退出阅读模式').click();await fr.locator('html[data-reading=yes]').waitFor({state:'detached'})}await ready()}
  const pref=()=>p.evaluate(([a,b])=>[localStorage.getItem(a),localStorage.getItem(b)], [key,transKey])
  const widthStyle=()=>html.evaluate(e=>e.style.getPropertyValue('--body-max'))
  const measure=async(mode,reading=false)=>pane(mode,reading).evaluate(el=>{const s=getComputedStyle(el),left=parseFloat(s.paddingLeft),right=parseFloat(s.paddingRight),frame=window.innerWidth
    return {pane:el.clientWidth,column:el.clientWidth-left-right,left,right,frame,source:document.querySelector('textarea.vditor-sv')?.getBoundingClientRect().width??0,
      overflow:el.scrollWidth-el.clientWidth,gutter:(modeOrReading())}
    function modeOrReading(){return document.documentElement.dataset.reading==='yes'||document.documentElement.dataset.mode!=='sv'?frame<=660?17:Math.max(20,Math.min(52,frame*.04)):Math.max(14,Math.min(32,frame*.02))}
  })
  const expected=(m,percent)=>Math.min(m.pane-2*m.gutter,percent===null?960:Math.max(320,m.pane*percent/100))
  const measured=async(mode,reading,percent)=>{const current=await measure(mode,reading);approx(current.column,expected(current,percent),mode+' effective column');approx(current.left,current.right,'centred padding',1);assert.ok(current.left>=current.gutter-1&&current.right>=current.gutter-1);return current}
  const paint=()=>fr.locator('html').evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
  const changeWidth=async(percent)=>{const s=widthSlider();await s.focus();if(percent===40)await s.press('Home');else if(percent===100)await s.press('End');else{
    const r=await s.boundingBox();assert.ok(r&&r.width>40);await p.mouse.click(r.x+8+(r.width-16)*(percent-40)/60,r.y+r.height/2)
    for(let i=0;i<6&&Number(await s.inputValue())!==percent;i++)await s.press(Number(await s.inputValue())<percent?'ArrowRight':'ArrowLeft')
  }assert.equal(Number(await s.inputValue()),percent);await p.waitForFunction(([k,v])=>localStorage.getItem(k)===String(v),[key,percent]);for(let i=0;i<20;i++){if((await widthStyle()).includes(percent+'%'))return;await p.waitForTimeout(35)}throw Error('appearance did not arrive')}
  const restore=async()=>{await dialog.getByRole('button',{name:'恢复推荐',exact:true}).click();for(let i=0;i<20&&await widthStyle();i++)await p.waitForTimeout(35);assert.equal(await widthStyle(),'');assert.equal((await pref())[0],'null')}
  const snap=async(label,value)=>{records.push({viewport:w+'x'+h,scheme,label,value});if(out)await p.screenshot({path:path.join(out,[w,h,scheme,label].join('-')+'.png'),animations:'disabled'})}
  try{
   await p.goto(service.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill('列宽验证.md');await p.getByRole('option').filter({hasText:'列宽验证.md'}).first().click();await p.waitForFunction(()=>document.title==='列宽验证');await pane('wysiwyg').getByRole('heading',{name:'列宽验证',exact:true}).waitFor();await ready()
   const original=await p.locator('iframe.lmd-editor').elementHandle()
   assert.equal(await widthStyle(),'');const first=await measured('wysiwyg',false,null)
   await openSettings()
   assert.equal(await tab('编辑区宽度').count(),1)
   await p.waitForFunction(()=>document.querySelector('[data-setting=documentWidthPercent] .settings-width-effective')?.textContent.includes('当前正文'))
   const ratio=Math.round(first.column*100/first.pane)
   approx(Number(await widthSlider().inputValue()),Math.max(40,ratio),'recommended thumb',1)
   await snap('recommended',first)
   const shade=()=>dialog.evaluate(d=>{const css=getComputedStyle(d),overlay=getComputedStyle(document.querySelector('.workspace-shell'),'::after'),controls=getComputedStyle(d.querySelector('.settings-width-controls')),label=getComputedStyle(d.querySelector('[data-setting=width] .settings-row-label')),range=getComputedStyle(d.querySelector('[data-setting=documentWidthPercent] input'));return {background:css.backgroundColor,opacity:css.opacity,overlay:overlay.backgroundColor,controls:controls.backgroundColor,textShadow:label.textShadow,foregroundOpacity:label.opacity,rangeOpacity:range.opacity}})
   // A translucent shell can still look opaque when a child background stacks
   // above it. Sample actual screenshot pixels in the blank middle of the
   // width control row, not below the controls where the old bug was hidden.
   // The temporary color probe lives in this isolated synthetic editor iframe,
   // outside Vditor's Markdown DOM; it is removed before any normal screenshot.
   const compositeProbe=async()=>{
     const point=await dialog.locator('.settings-width-controls [data-setting=width]').evaluate(row=>{
       const label=row.querySelector('.settings-row-label').getBoundingClientRect(),control=row.querySelector('[role=switch]').getBoundingClientRect(),r=row.getBoundingClientRect()
       if(control.left-label.right<16)throw Error('no unobstructed point between label and switch')
       return {x:Math.floor((label.right+control.left)/2),y:Math.floor(r.top+r.height/2)}
     })
     const frameRect=await p.locator('iframe.lmd-editor').boundingBox()
     assert.ok(frameRect&&point.x>=frameRect.x+12&&point.x<frameRect.x+frameRect.width-12&&point.y>=frameRect.y+12&&point.y<frameRect.y+frameRect.height-12,'the width-control probe lies over the actual editor')
     await html.evaluate((el,xy)=>{
       const probe=el.ownerDocument.createElement('div');probe.dataset.widthAlphaProbe=''
       Object.assign(probe.style,{position:'fixed',left:(xy.x-12)+'px',top:(xy.y-12)+'px',width:'24px',height:'24px',pointerEvents:'none',zIndex:'2147483000'})
       el.ownerDocument.body.append(probe)
     },{x:point.x-frameRect.x,y:point.y-frameRect.y})
     try{
       const sample=async color=>{
         await html.evaluate((el,color)=>{el.ownerDocument.querySelector('[data-width-alpha-probe]').style.backgroundColor=color},color)
         await paint()
         const pixels=await sharp(await p.screenshot({type:'png',scale:'css',animations:'disabled'})).extract({left:point.x,top:point.y,width:1,height:1}).removeAlpha().raw().toBuffer()
         return Array.from(pixels)
       }
       const red=await sample('#ff0000'),blue=await sample('#0000ff')
       return {point,red,blue,delta:Math.max(...red.map((v,i)=>Math.abs(v-blue[i])))}
     }finally{await html.evaluate(el=>el.ownerDocument.querySelector('[data-width-alpha-probe]')?.remove())}
   }
   // Real Chrome screenshot probes, not inferred CSS alpha: sample the
   // empty header/rail/body and actual ink pixels in their three text labels,
   // plus the OFF switch thumb and close icon. Choose multiple foreground pixels at
   // 0% transparency by their paint color and keep those exact coordinates.
    // Chromium may rasterize the glyph edges differently in the opaque vs
    // composited layer. The signed differences isolate actual group opacity;
    // a multiple-core-pixel paint median avoids a single antialiasing artifact.
   // An inspection-only swatch beneath the native top layer works whether the
   // modal covers the real editor iframe or surrounding workspace chrome.
   let foreground
   const surfaceProbe=async(level)=>{
     const geometry=await dialog.evaluate(d=>{
       const box=s=>d.querySelector(s).getBoundingClientRect(),h=box('.panel-header'),n=box('.settings-categories'),b=box('.settings-content:not([hidden])')
       const text=s=>{
         const node=d.querySelector(s);if(!node)throw Error('Missing foreground target '+s);const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
         let leaf;while((leaf=walker.nextNode())&&!leaf.textContent.trim()){}
         if(!leaf)throw Error('No rendered text in '+s)
         const range=document.createRange();range.selectNodeContents(leaf)
         return {rect:range.getBoundingClientRect().toJSON(),color:getComputedStyle(leaf.parentElement).color}
       }
       const sw=d.querySelector('[data-setting=width] .settings-switch-track'),track=sw.getBoundingClientRect(),thumb=getComputedStyle(sw,'::before')
       const icon=d.querySelector('.panel-close svg')
       return {points:{header:[Math.floor(h.left+h.width*.62),Math.floor(h.top+5)],sidebar:[Math.floor(n.left+3),Math.floor(n.top+3)],body:[Math.floor(b.left+4),Math.floor(b.top+4)]},
         targets:{headerText:text('.panel-heading h2'),sidebarText:text('.settings-categories > button[aria-selected=true]'),bodyText:text('[data-setting=width] .settings-row-label'),
          switchThumb:{rect:{left:track.left+parseFloat(thumb.left)+1,top:track.top+parseFloat(thumb.top)+1,right:track.left+parseFloat(thumb.left)+parseFloat(thumb.width)+1,bottom:track.top+parseFloat(thumb.top)+parseFloat(thumb.height)+1},color:thumb.backgroundColor},
          closeIcon:{rect:icon.getBoundingClientRect().toJSON(),color:getComputedStyle(icon).color}}}
     })
     const sample=async(color)=>{
       await p.evaluate(c=>{let e=document.querySelector('[data-width-surface-probe]');if(!e){e=document.createElement('div');e.dataset.widthSurfaceProbe='';Object.assign(e.style,{position:'fixed',inset:'0',zIndex:'2147483646',pointerEvents:'none',forcedColorAdjust:'none'});document.body.append(e)}e.style.background=c},color)
       await paint()
       return await sharp(await p.screenshot({type:'png',scale:'css',animations:'disabled'})).removeAlpha().raw().toBuffer({resolveWithObject:true})
     }
     const pixel=(img,[x,y])=>{assert.ok(x>=0&&x<img.info.width&&y>=0&&y<img.info.height);const i=(y*img.info.width+x)*img.info.channels;return Array.from(img.data.subarray(i,i+3))}
     const distance=(a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])))
     const colorBytes=async rgb=>p.evaluate(c=>{const ctx=document.createElement('canvas').getContext('2d');ctx.canvas.width=1;ctx.canvas.height=1;ctx.fillStyle=c;ctx.fillRect(0,0,1,1);return Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3)},rgb)
     try{
        const red=await sample('red'),blue=await sample('blue'),green=await sample('#00ff00'),points=geometry.points
        const swatches=[[red,[255,0,0]],[blue,[0,0,255]],[green,[0,255,0]]]
        const median=values=>{const a=[...values].sort((a,b)=>a-b),n=a.length;return n%2?a[n>>1]:(a[n/2-1]+a[n/2])/2}
        const checkDifference=(point,label)=>{
          const values=swatches.map(([img])=>pixel(img,point)),alpha=level/100
          // Difference under two distinct underlays cancels glyph paint.
          // Check every signed channel for all pairs at every retained pixel.
          for(let i=0;i<swatches.length;i++)for(let j=i+1;j<swatches.length;j++)
            for(let c=0;c<3;c++)approx(values[i][c]-values[j][c],(swatches[i][1][c]-swatches[j][1][c])*alpha,level+'% '+label+' signed underlay channel '+c,5)
          return values
        }
        if(!foreground){
          assert.equal(level,0,'choose foreground from the opaque modal')
          foreground={}
          for(const [name,{rect,color}] of Object.entries(geometry.targets)){
            const expected=await colorBytes(color),hist=new Map(),candidates=[]
            for(let y=Math.max(0,Math.ceil(rect.top));y<Math.min(red.info.height,Math.floor(rect.bottom));y++)
              for(let x=Math.max(0,Math.ceil(rect.left));x<Math.min(red.info.width,Math.floor(rect.right));x++){
                const ink=pixel(red,[x,y]),key=ink.join(','),d=distance(ink,expected)
                hist.set(key,(hist.get(key)??0)+1)
                candidates.push({point:[x,y],ink,d})
              }
            const background=name==='switchThumb'?pixel(red,points.body):[...hist].sort((a,b)=>b[1]-a[1])[0][0].split(',').map(Number)
            const visible=candidates.filter(c=>c.d<=35&&distance(c.ink,background)>=35).sort((a,b)=>a.d-b.d)
            assert.ok(visible.length>=3,name+' at least three actual painted foreground pixels required: '+visible.length)
            const best=visible[0].d,core=visible.filter(c=>c.d<=Math.min(35,best+8))
            // Choose strong fill pixels, spread across the label, entirely
            // from the opaque capture. No selection based on translucent output.
            const pool=core.length>=4?core:visible
            const seen=[],spread=[...pool],targetCount=Math.min(20,pool.length)
            seen.push(spread.shift())
            while(seen.length<targetCount){
              let bestIndex=0,bestScore=-1
              for(let i=0;i<spread.length;i++){
                const {point:[x,y]}=spread[i],score=Math.min(...seen.map(({point:[u,v]})=>(x-u)**2+(y-v)**2))
                if(score>bestScore){bestScore=score;bestIndex=i}
              }
              seen.push(spread.splice(bestIndex,1)[0])
            }
            assert.ok(seen.length>=3,name+' foreground sampling is too sparse')
            foreground[name]=seen
          }
        }
        const delta=Object.fromEntries(Object.entries(points).map(([k,point])=>{
          for(const [dx,dy] of [[0,0],[2,0],[0,2]])checkDifference([point[0]+dx,point[1]+dy],k+' surface')
          return [k,distance(pixel(red,point),pixel(blue,point))]
        }))
        const ink=Object.fromEntries(Object.entries(foreground).map(([name,chosen])=>{
          const result=chosen.map(({point,ink})=>{
            const values=checkDifference(point,name)
            const errors=values.map((real,i)=>real.map((v,c)=>Math.abs(v-(ink[c]*(1-level/100)+swatches[i][1][c]*level/100))))
            return {point,opaque:ink,red:values[0],blue:values[1],green:values[2],delta:distance(values[0],values[1]),errors}
          })
          const channelMedian=[]
          for(let i=0;i<3;i++)for(let c=0;c<3;c++){
            const value=median(result.map(v=>v.errors[i][c]))
            approx(value,0,level+'% '+name+' median paint error, swatch '+i+' channel '+c,5)
            channelMedian.push(value)
          }
          const maxError=Math.max(...result.flatMap(v=>v.errors.flat()))
          // Retain individual outliers rather than silently discard an
          // antialiasing edge. Signed swatch checks above remain per-pixel.
          return [name,{samples:result.length,delta:median(result.map(v=>v.delta)),channelMedian,maxError,points:result}]
        }))
        return {delta,ink}
     }finally{await p.evaluate(()=>document.querySelector('[data-width-surface-probe]')?.remove())}
   }
   const checkSurfaces=async(level,label='whole-dialog-compositing')=>{
     const {delta,ink}=await surfaceProbe(level)
     for(const [k,v] of Object.entries(delta))approx(v,255*level/100,level+'% '+k+' is uniformly translucent',5)
     for(const [k,v] of Object.entries(ink))approx(v.delta,255*level/100,level+'% '+k+' is equally translucent',5)
     records.push({viewport:w+'x'+h,scheme,label,level,delta,ink})
   }
   const initialShade=await shade()
   approx(Number(initialShade.opacity),.65,'default group opacity',.00001);assert.equal(await alphaSlider().inputValue(),'35')
   await alphaSlider().focus();await alphaSlider().press('Home');assert.equal(await alphaSlider().inputValue(),'0');const opaque=await shade()
   await checkSurfaces(0)
   const opaquePixels=w>=1440?await compositeProbe():undefined
   await alphaSlider().press('End');assert.equal(await alphaSlider().inputValue(),'95');const translucent=await shade()
   await checkSurfaces(95)
   if(w>=1440){
     for(let i=0;i<30;i++)await alphaSlider().press('ArrowLeft')
     assert.equal(await alphaSlider().inputValue(),'65');await checkSurfaces(65)
     await alphaSlider().press('End');assert.equal(await alphaSlider().inputValue(),'95')
   }
   assert.equal(translucent.background,opaque.background);approx(Number(translucent.opacity),.05,'95% group opacity',.00001);assert.equal(opaque.controls,translucent.controls)
   assert.equal(translucent.foregroundOpacity,'1');assert.equal(translucent.rangeOpacity,'1');assert.equal(translucent.textShadow,'none','foreground fades with its parent without an additional opaque edge')
   if(opaquePixels){
     const visiblePixels=await compositeProbe()
     assert.ok(opaquePixels.delta<=3,'zero transparency must hide the editor probe: '+JSON.stringify(opaquePixels))
     assert.ok(visiblePixels.delta>=215,'95% transparency must visibly expose the editor under the control row, not only below it: '+JSON.stringify(visiblePixels))
     records.push({viewport:w+'x'+h,scheme,label:'actual-control-row-compositing',opaquePixels,visiblePixels})
   }
   assert.ok(await alphaSlider().evaluate(e=>e===document.activeElement),'pixel evidence must not divert slider focus')
   assert.equal((await pref())[1],'95');await snap('transparent',translucent)
   const shellBox=await dialog.boundingBox();await tab('外观').click();assert.equal(await dialog.getAttribute('data-width-preview'),null)
   const normal=await dialog.evaluate(d=>({bg:getComputedStyle(d).backgroundColor,opacity:getComputedStyle(d).opacity,overlay:getComputedStyle(document.querySelector('.workspace-shell'),'::after').backgroundColor}))
   const rgb=async color=>p.evaluate(c=>{const ctx=document.createElement('canvas').getContext('2d');ctx.canvas.width=1;ctx.canvas.height=1;ctx.fillStyle=c;ctx.fillRect(0,0,1,1);return Array.from(ctx.getImageData(0,0,1,1).data)},color)
   assert.equal((await rgb(translucent.controls))[3],0,'right controls must not paint a second background over the preview')
   assert.equal((await rgb(translucent.background))[3],255,'no second alpha on dialog paint');assert.equal(normal.opacity,'1','leaving width restores the whole settings window');assert.deepEqual(await rgb(normal.bg),await rgb(opaque.background));assert.notEqual(normal.overlay,translucent.overlay);assert.deepEqual(await dialog.boundingBox(),shellBox)
   await tab('编辑区宽度').click();assert.equal(await alphaSlider().inputValue(),'95')
   // The inert marker lines up with the native slider. Clicks near it settle
   // at 85, but fine pointer dragging and arrow keys retain native steps.
   const detent=dialog.locator('.settings-transparency-detent'),detentRange=alphaSlider()
   await detent.scrollIntoViewIfNeeded();await detentRange.scrollIntoViewIfNeeded()
   const detentRect=await detentRange.boundingBox(),markRect=await detent.boundingBox(),detentX=n=>detentRect.x+8+(detentRect.width-16)*n/95,detentY=detentRect.y+detentRect.height/2
   assert.equal(await detent.innerText(),'85%');assert.equal(await detent.getAttribute('aria-hidden'),'true')
   assert.equal(await detent.evaluate(e=>getComputedStyle(e).pointerEvents),'none')
   approx(markRect.x+markRect.width/2,detentX(85),'85 marker aligned with the native range',2)
   const settled=async n=>{
     await p.waitForFunction(([key,v])=>localStorage.getItem(key)===String(v)&&document.querySelector('dialog[data-width-preview]')?.style.getPropertyValue('--width-preview-transparency')===v+'%',[transKey,n])
     assert.equal(Number(await detentRange.inputValue()),n)
     approx(Number((await shade()).opacity),1-n/100,'snap changes the same entire dialog opacity',.0001)
   }
   await p.mouse.click(detentX(83),detentY);await settled(85)
   if(w===1920)await checkSurfaces(85,'85-click-compositing')
   await detentRange.press('ArrowLeft');await settled(84)
   await detentRange.press('ArrowRight');await settled(85)
   await detentRange.press('ArrowRight');await settled(86)
   await p.mouse.click(detentX(87),detentY);await settled(85)
   await p.mouse.click(detentX(73),detentY);const far=Number(await detentRange.inputValue())
   approx(far,73,'far click retains raw range value',1);await settled(far)
   // A completed drag ending near the marker, even after reversing, keeps
   // the exact native value measured while the pointer is held.
   await detentRange.press('Home');await p.mouse.move(detentX(0),detentY);await p.mouse.down()
   let dragNear
   try{
     await p.mouse.move(detentX(91),detentY,{steps:8})
     await p.mouse.move(detentX(83),detentY,{steps:4})
     dragNear=Number(await detentRange.inputValue());assert.ok(dragNear>=82&&dragNear<=84)
     await settled(dragNear)
   }finally{await p.mouse.up()}
   await settled(dragNear)
   // A return-to-start drag has zero net displacement but is not a click.
   await p.mouse.move(detentX(dragNear),detentY);await p.mouse.down()
   let returned
   try{
     await p.mouse.move(detentX(71),detentY,{steps:3});await p.mouse.move(detentX(dragNear),detentY,{steps:3})
     returned=Number(await detentRange.inputValue());assert.ok(returned>=82&&returned<=84)
   }finally{await p.mouse.up()}
   await settled(returned)
   if(w===390){
     // Test trusted Chromium touch input as well as desktop pointer input.
     await detentRange.press('End');await p.touchscreen.tap(detentX(83),detentY);await settled(85)
     await detentRange.press('Home')
     const cdp=await context.newCDPSession(p)
     await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:detentX(0),y:detentY}]})
     try{
       await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:detentX(83),y:detentY}]})
       const touchRaw=Number(await detentRange.inputValue());assert.ok(touchRaw>=82&&touchRaw<=84)
       await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await settled(touchRaw)
     }finally{await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}).catch(()=>{});await cdp.detach()}
   }
   records.push({viewport:w+'x'+h,scheme,label:'85-click-only-detent',click:85,keyboard:[84,85,86],far,dragNear,returned,touch:w===390,marker:Math.round(markRect.x+markRect.width/2)})
   await detentRange.press('End');await settled(95)
   if(w===1920){
     // Real pointer drag: the rendered dialog alpha must change before release.
     const range=alphaSlider(),rect=await range.boundingBox(),x=n=>rect.x+8+(rect.width-16)*n/95,y=rect.y+rect.height/2
     async function moving(){
       const value=Number(await range.inputValue())
       await p.waitForFunction(([key,v])=>localStorage.getItem(key)===String(v)&&document.querySelector('dialog[data-width-preview]')?.style.getPropertyValue('--width-preview-transparency')===v+'%',[transKey,value])
       const live=await shade(),alpha=255*Number(live.opacity)
       approx(alpha,255*(1-value/100),'live pointer alpha before release',2)
       assert.equal((await rgb(live.background))[3],255,'drag must not introduce another alpha')
       await checkSurfaces(value,'pointer-drag-compositing-before-release')
       return {value,alpha}
     }
     await p.mouse.move(x(95),y);await p.mouse.down();try{
       await p.mouse.move(x(21),y,{steps:5});const low=await moving();assert.ok(low.value>10&&low.value< 35)
       await p.mouse.move(x(53),y,{steps:5});const high=await moving();assert.ok(high.value>low.value&&high.alpha<low.alpha)
       await snap('transparency-drag-before-release',{low,high})
     }finally{await p.mouse.up()}
     await range.press('End');assert.equal(await range.inputValue(),'95')
   }
   await changeWidth(40);const a=await measured('wysiwyg',false,40)
   await changeWidth(73);const c=await measured('wysiwyg',false,73)
   await changeWidth(100);const bmax=await measured('wysiwyg',false,100)
   assert.ok(a.column<=c.column+1&&c.column<=bmax.column+1);await changeWidth(73)
   if(w===1920){
     const range=widthSlider(),drag=await range.boundingBox(),x=n=>drag.x+8+(drag.width-16)*(n-40)/60,y=drag.y+drag.height/2
     await p.mouse.move(x(73),y);await p.mouse.down();try{
       await p.mouse.move(x(61),y,{steps:5});const mid=Number(await range.inputValue());assert.ok(mid<73&&mid>=57)
       for(let i=0;i<30&&!(await widthStyle()).includes(mid+'%');i++)await p.waitForTimeout(25)
       assert.ok((await widthStyle()).includes(mid+'%'),'width must update before pointer release');await measured('wysiwyg',false,mid)
       await p.mouse.move(x(87),y,{steps:5});const end=Number(await range.inputValue());assert.ok(end>mid)
       for(let i=0;i<30&&!(await widthStyle()).includes(end+'%');i++)await p.waitForTimeout(25)
       assert.ok((await widthStyle()).includes(end+'%'),'second drag position applied while holding pointer');await measured('wysiwyg',false,end)
       await snap('pointer-drag-before-release',{mid,end})
     }finally{await p.mouse.up()}await changeWidth(73)
   }
   assert.ok(await original.evaluate(el=>el.isConnected&&el===document.querySelector('iframe.lmd-editor')),'slider must not remount the editor')
   await snap('custom-73',await measured('wysiwyg',false,73))
   const sw=dialog.getByRole('switch',{name:'全宽显示',exact:true});await sw.click();await fr.locator('html[data-width=full]').waitFor({state:'attached'});await paint();assert.ok(await widthSlider().isDisabled());assert.equal((await pref())[0],'73')
   const wide=await measure('wysiwyg');approx(wide.column,wide.pane-2*wide.gutter,'full ignores custom')
   const inactiveBox=await widthSlider().boundingBox();await p.mouse.click(inactiveBox.x+5,inactiveBox.y+inactiveBox.height/2);assert.equal((await pref())[0],'73')
   await sw.click();await fr.locator('html[data-width=normal]').waitFor({state:'attached'});await paint();assert.equal(await widthSlider().inputValue(),'73');await measured('wysiwyg',false,73)
   await closeSettings()
   if(w>=1024){
     await switchMode('ir');await openSettings();await measured('ir',false,73);await changeWidth(55);await snap('ir-55',await measured('ir',false,55));await closeSettings()
     await switchMode('sv');const split=await measured('sv',false,55);await openSettings();await changeWidth(73);const split2=await measured('sv',false,73);approx(split2.source,split.source,'split raw source unchanged',1);await snap('split-73',split2);await closeSettings()
     await reading(true);await openSettings();await changeWidth(55);await snap('reading-55',await measured('sv',true,55));await closeSettings();await reading(false)
     await switchMode('wysiwyg');await openSettings();await restore();await measured('wysiwyg',false,null);await closeSettings()
     const before=await measure('wysiwyg')
     // Sidebar navigation width change triggers an actual iframe resize. Follow
     // the recommended pane width by toggling the real sidebar control.
     const hide=p.getByRole('button',{name:/收起侧栏|关闭侧栏|隐藏侧栏/}).first()
     if(await hide.isVisible()){await hide.click();await paint();const after=await measured('wysiwyg',false,null);assert.ok(after.pane>=before.pane);records.push({viewport:w,scheme,label:'sidebar-change',before,after})}
   }else{
     const box=await pane('wysiwyg').boundingBox();assert.ok(box&&box.width<=w+1)
     await openSettings();const shell=await dialog.boundingBox();assert.ok(shell.x>=0&&shell.x+shell.width<=w+1&&shell.y>=0&&shell.y+shell.height<=h+1)
     const noOverflow=await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1&&d.querySelector('[role=tabpanel]:not([hidden])').scrollWidth<=d.querySelector('[role=tabpanel]:not([hidden])').clientWidth+1)
     assert.ok(noOverflow);await alphaSlider().focus();await p.emulateMedia({forcedColors:'active'});const forced=await shade()
     assert.equal((await rgb(forced.background))[3],255,'forced-colors must retain an opaque readable modal');assert.equal(forced.opacity,'1','forced-colors retains the entire native dialog')
     assert.equal(forced.textShadow,'none','forced-colors uses native text colors, no preview edge')
     await snap('narrow-forced-colors',forced);await p.emulateMedia({forcedColors:'none'});await restore();await closeSettings()
   }
   await p.reload();await ready();await openSettings();assert.equal(await alphaSlider().inputValue(),'95');assert.equal((await pref())[0],'null');assert.equal(await widthStyle(),'');await closeSettings()
   assert.equal(writes.length,0);assert.ok((await readFile(doc)).equals(bytes));assert.ok((await readFile(near)).equals(nearBytes));assert.equal((await stat(doc,{bigint:true})).mtimeNs,mt);assert.equal((await stat(near,{bigint:true})).mtimeNs,nt)
  }finally{await context.close();context=null}
 }
 console.log(JSON.stringify({port,records,writes,errors,external,originalHash:hash(bytes)},null,2))
 if(out)await writeFile(path.join(out,'width-results.json'),JSON.stringify({port,records,writes,errors,external,originalHash:hash(bytes)},null,2))
 assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.deepEqual(external,[])
}finally{
 await context?.close();await browser?.close();await service?.close()
 const actual=await realpath(temp);if(path.dirname(actual)!==tempRoot||!path.basename(actual).startsWith('LocalMD-width-settings-'))throw Error('cleanup boundary')
 await rm(actual,{recursive:true,force:true,maxRetries:3})
}
