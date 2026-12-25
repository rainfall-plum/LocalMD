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
  context=await browser.newContext({viewport:{width:w,height:h},colorScheme:scheme})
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
   // Sample all three surfaces together. For a narrow modal the header or
   // category rail may sit over shell chrome rather than the editor iframe;
   // an inert test swatch behind the native top layer is comparable in both.
   const surfaceProbe=async()=>{
     const points=await dialog.evaluate(d=>{
       const box=s=>d.querySelector(s).getBoundingClientRect(),h=box('.panel-header'),n=box('.settings-categories'),b=box('.settings-content:not([hidden])')
       return {header:[Math.floor(h.left+h.width*.62),Math.floor(h.top+5)],sidebar:[Math.floor(n.left+3),Math.floor(n.top+3)],body:[Math.floor(b.left+4),Math.floor(b.top+4)]}
     })
     const sample=async(color)=>{
       await p.evaluate(c=>{let e=document.querySelector('[data-width-surface-probe]');if(!e){e=document.createElement('div');e.dataset.widthSurfaceProbe='';Object.assign(e.style,{position:'fixed',inset:'0',zIndex:'2147483646',pointerEvents:'none'});document.body.append(e)}e.style.background=c},color)
       await paint()
       const img=await sharp(await p.screenshot({type:'png',scale:'css',animations:'disabled'})).removeAlpha().raw().toBuffer({resolveWithObject:true})
       return Object.fromEntries(Object.entries(points).map(([k,[x,y]])=>{const i=(y*img.info.width+x)*img.info.channels;return [k,Array.from(img.data.subarray(i,i+3))]}))
     }
     try{
       const red=await sample('red'),blue=await sample('blue')
       return Object.fromEntries(Object.keys(points).map(k=>[k,Math.max(...red[k].map((v,i)=>Math.abs(v-blue[k][i])))]))
     }finally{await p.evaluate(()=>document.querySelector('[data-width-surface-probe]')?.remove())}
   }
   const checkSurfaces=async level=>{
     const delta=await surfaceProbe()
     for(const [k,v] of Object.entries(delta))approx(v,255*level/100,level+'% '+k+' is uniformly translucent',5)
     records.push({viewport:w+'x'+h,scheme,label:'whole-dialog-compositing',level,delta})
   }
   const initialShade=await shade()
   assert.equal(initialShade.opacity,'1');assert.equal(await alphaSlider().inputValue(),'35')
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
   assert.notEqual(translucent.background,opaque.background);assert.equal(translucent.opacity,'1');assert.equal(opaque.controls,translucent.controls)
   assert.equal(translucent.foregroundOpacity,'1');assert.equal(translucent.rangeOpacity,'1');assert.notEqual(translucent.textShadow,'none','foreground labels retain a theme-matched readability edge')
   if(opaquePixels){
     const visiblePixels=await compositeProbe()
     assert.ok(opaquePixels.delta<=3,'zero transparency must hide the editor probe: '+JSON.stringify(opaquePixels))
     assert.ok(visiblePixels.delta>=215,'95% transparency must visibly expose the editor under the control row, not only below it: '+JSON.stringify(visiblePixels))
     records.push({viewport:w+'x'+h,scheme,label:'actual-control-row-compositing',opaquePixels,visiblePixels})
   }
   assert.ok(await alphaSlider().evaluate(e=>e===document.activeElement),'pixel evidence must not divert slider focus')
   assert.equal((await pref())[1],'95');await snap('transparent',translucent)
   const shellBox=await dialog.boundingBox();await tab('外观').click();assert.equal(await dialog.getAttribute('data-width-preview'),null)
   const normal=await dialog.evaluate(d=>({bg:getComputedStyle(d).backgroundColor,overlay:getComputedStyle(document.querySelector('.workspace-shell'),'::after').backgroundColor}))
   const rgb=async color=>p.evaluate(c=>{const ctx=document.createElement('canvas').getContext('2d');ctx.canvas.width=1;ctx.canvas.height=1;ctx.fillStyle=c;ctx.fillRect(0,0,1,1);return Array.from(ctx.getImageData(0,0,1,1).data)},color)
   assert.equal((await rgb(translucent.controls))[3],0,'right controls must not paint a second background over the preview')
   assert.deepEqual(await rgb(normal.bg),await rgb(opaque.background));assert.notEqual(normal.overlay,translucent.overlay);assert.deepEqual(await dialog.boundingBox(),shellBox)
   await tab('编辑区宽度').click();assert.equal(await alphaSlider().inputValue(),'95')
   if(w===1920){
     // Real pointer drag: the rendered dialog alpha must change before release.
     const range=alphaSlider(),rect=await range.boundingBox(),x=n=>rect.x+8+(rect.width-16)*n/95,y=rect.y+rect.height/2
     async function moving(){
       const value=Number(await range.inputValue())
       await p.waitForFunction(([key,v])=>localStorage.getItem(key)===String(v)&&document.querySelector('dialog[data-width-preview]')?.style.getPropertyValue('--width-preview-transparency')===v+'%',[transKey,value])
       const alpha=(await rgb((await shade()).background))[3]
       approx(alpha,255*(1-value/100),'live pointer alpha before release',2)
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
     assert.equal((await rgb(forced.background))[3],255,'forced-colors must retain an opaque readable modal')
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
