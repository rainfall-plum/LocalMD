// Browser acceptance for mixed Markdown inside large disclosure trees.
// Prerequisites: npm run build and installed Chrome. Run from the repository root:
// node tests/fold-stress-matrix.browser.mjs [outside-repo evidence directory]
// Set LOCALMD_FOLD_PLANTUML=1 to verify rendered offline PlantUML as well; unset tests fallback.
// Optional LOCALMD_PLANTUML_JAVA, LOCALMD_PLANTUML_DOT and LOCALMD_PLANTUML_JAR select local binaries.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const repo=process.cwd(), evidence=process.argv[2]&&path.resolve(process.argv[2])
const work=await fs.mkdtemp(path.join(tmpdir(),'LocalMD-fold-bulk-')), root=path.join(work,'test-notes'), file=path.join(root,'Fold catalogue.md')
const tick=String.fromCharCode(96), q=tick.repeat(3), marker=tick+'lmd:toggle'+tick
const ind=(depth,block)=>block.split('\n').map(s=>s?'  '.repeat(depth)+s:'').join('\n')
const label=(i,d)=>'Case '+String(i).padStart(2,'0')+' level '+d
const samples=[
 id=>['A **bold** and *italic* '+id+' sample, '+tick+'inline'+tick+', ~~obsolete~~ and emoji 👩🏾‍💻.', 'Second paragraph '+id+' with [local section](#after).', '---','### Subheading '+id],
 id=>['- [X] Finished '+id+'\n- [ ] Outstanding '+id,'1. First '+id+'\n2. Next '+id+'\n   - Nested item'],
 id=>['| Region | Count |\n| :--- | ---: |\n| East | 18 |\n| West | 23 |','A table followed by text '+id+'.'],
 id=>[q+'c\n// '+id+' comment\nint count = 18;\n'+q,'~~~~python\n# embedded literal marker follows\n- '+marker+' THIS IS CODE\n  - literal body\n~~~~'],
 id=>['> Opening '+id+'\n>\n> Second paragraph.\n>\n> > Inner quote.','> [!NOTE]\n> Callout text '+id],
 id=>['![Local swatch](layout-swatch.png)','[Jump to end](#after) and inline math $a+b$.','$$\n\\frac{a}{b}\n$$'],
 id=>[q+'mermaid\nflowchart LR\n  A --> B\n'+q,q+'plantuml\n@startuml\nAlice -> Bob: '+id+'\n@enduml\n'+q],
 id=>[q+tick+'markdown\n'+q+'js\n- '+marker+' THIS IS ALSO CODE\n  - literal content\n'+q+'\n'+tick.repeat(4),'Mixed 中文 e\u0301 and 𠮷 '+id+'.']
]
const renderPlantUML=process.env.LOCALMD_FOLD_PLANTUML==='1'
const groups=32, trees=[],parts=['# Fold catalogue'], expectedFolds=80
for(let i=0;i<groups;i++){
 const depth=1+i%4, kind=(i%8+Math.floor(i/8))%8, id='G'+i
 const heads=Array.from({length:depth},(_,j)=>ind(j,'- '+marker+' '+label(i,j+1)))
 const body=['Leaf sentinel '+id,...samples[kind](id),'End sentinel '+id]
 parts.push(heads.join('\n\n')+'\n\n'+ind(depth,body.join('\n\n')))
 trees.push({i,depth,kind,id})
}
parts.push('## After','Outside end sentinel');const source=parts.join('\n\n')+'\n'
const modes=[['wysiwyg','所见即所得','.vditor-wysiwyg'],['ir','即时渲染','.vditor-ir'],['sv','分屏预览','.vditor-preview'],['reader','阅读模式','.vditor-preview']]
const cases=[], defects=[], runtimeErrors=[], external=[], writes=[]
let service,browser
const waitPort=()=>new Promise((ok,err)=>{const s=net.createServer().once('error',err).listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
try{
 await fs.mkdir(root); await fs.writeFile(file,source);const before=(await fs.stat(file)).mtimeMs
 await fs.copyFile(path.join(repo,'tests/fixtures/layout-swatch.png'),path.join(root,'layout-swatch.png'))
 const cfg=loadConfig(path.join(repo,'localmd.example.yaml'))
 cfg.roots=[{id:'fold-catalogue',path:root,access:'edit'}];cfg.storage.stateDir=path.join(work,'state');cfg.storage.imageDir=path.join(work,'images')
 cfg.save.mode='manual';cfg.plantuml.enabled=renderPlantUML;
 if(renderPlantUML){for(const [key,env] of [['java','LOCALMD_PLANTUML_JAVA'],['dot','LOCALMD_PLANTUML_DOT'],['jar','LOCALMD_PLANTUML_JAR']])if(process.env[env])cfg.plantuml[key]=process.env[env]}
 cfg.server.port=await waitPort()
 if(evidence)await fs.mkdir(evidence,{recursive:true})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 const ctx=await browser.newContext({viewport:{width:1440,height:900}})
 await ctx.route(url=>/^https?:/.test(url.protocol)&&url.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
 const page=await ctx.newPage();page.setDefaultTimeout(6500)
 page.on('pageerror',e=>runtimeErrors.push(String(e)))
 page.on('request',r=>{if(r.method()!=='GET'&&r.method()!=='HEAD'&&/draft|save|\/content(?:[/?]|$)/.test(new URL(r.url()).pathname))writes.push([r.method(),new URL(r.url()).pathname])})
 await page.goto(service.ticket())
 const frame=page.frameLocator('iframe.lmd-editor')
 const modeSwitch=async(mode,txt,pane)=>{
  if(mode==='reader'){
   // Split and reading reuse a pane. Wait for the previous paint to be replaced before measuring.
   const old=await pane.locator('h1').first().elementHandle();const owner=await old.ownerFrame()
   await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitemcheckbox',{name:txt,exact:true}).click()
   await frame.locator('html[data-reading=yes]').waitFor({state:'attached'});await owner.waitForFunction(el=>!el.isConnected,old);await old.dispose()
  }else{
   const exit=page.getByRole('button',{name:'退出阅读模式',exact:true});if(await exit.isVisible())await exit.click()
   await page.getByRole('button',{name:txt,exact:true}).click();await frame.locator('html[data-mode='+mode+']').waitFor({state:'attached'})
  }
  await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  await pane.locator('li[data-lmd-fold]').nth(expectedFolds-1).waitFor({state:'attached'})
 }
 for(const [width,height] of [[1440,900],[390,844],[320,640]]){
  await page.setViewportSize({width,height})
  for(const [mode,txt,cls] of modes){
   const rec={width,height,mode,errors:[],shapes:0,transitions:0};cases.push(rec)
   const pane=frame.locator(cls+' > .vditor-reset:visible')
   try{
    await modeSwitch(mode,txt,pane)
    await pane.locator('math mfrac').first().waitFor({state:'attached'})
    await pane.locator('img[alt="Local swatch"][src^="blob:"]').first().waitFor({state:'attached'})
    if(renderPlantUML){
     try{await pane.locator('img[alt="PlantUML 图表"][src^="blob:"]').nth(3).waitFor({state:'attached',timeout:15000})}catch(err){const details=await pane.locator('.language-plantuml').evaluateAll(els=>els.map(e=>({html:e.innerHTML.slice(0,270),outer:e.tagName,images:[...e.querySelectorAll('img')].map(i=>[i.alt,!!i.naturalWidth,i.src.split(':')[0]])})));throw Error('PlantUML output incomplete: '+JSON.stringify(details).slice(0,1300)+' '+err.message)}
    }
    await pane.evaluate(async e=>{await document.fonts.ready;await Promise.all([...e.querySelectorAll('img[alt="Local swatch"],img[alt="PlantUML 图表"]')].map(i=>i.decode()))})
    rec.sourceGuard=await frame.locator('#guard').isVisible()
    const inventory=await pane.evaluate((p,{trees,renderPlantUML})=>{
     const items=[...p.querySelectorAll('li[data-lmd-fold]')], errors=[]
     const visible=e=>e?.getBoundingClientRect().height>0
     const shape=(e,sel)=>e.querySelector(sel)
     for(const t of trees){
      const match=[...p.querySelectorAll('p')].find(e=>e.textContent.trim()==='Leaf sentinel '+t.id)
      const e=match?.closest('li[data-lmd-fold]')
      if(!e){errors.push(t.id+' leaf missing');continue}
      let depth=1;for(let a=e.parentElement.closest('li[data-lmd-fold]');a;a=a.parentElement.closest('li[data-lmd-fold]'))depth++
      if(depth!==t.depth)errors.push(t.id+' depth '+depth+' expected '+t.depth)
      const ck=(ok,msg)=>{if(!ok)errors.push(t.id+' '+msg)}
      if(t.kind===0){ck(shape(e,'strong,b'),'bold');ck(shape(e,'em,i'),'em');ck(shape(e,'del,s'),'strike');ck(shape(e,'hr')&&shape(e,'h3'),'divider / heading')}
      if(t.kind===1){ck(e.querySelectorAll('input[type=checkbox]').length===2,'2 tasks');ck(shape(e,'ol li ul li'),'nested numbered and unordered list')}
      if(t.kind===2){ck(e.querySelectorAll('table tbody tr').length===2&&e.querySelectorAll('table th').length===2,'2x2 table')}
      if(t.kind===3){ck([...e.querySelectorAll('pre code')].some(c=>c.textContent.includes('int count = 18;')),'C code');ck([...e.querySelectorAll('pre code')].some(c=>c.textContent.includes('THIS IS CODE')),'tilde raw text');ck(!shape(e,'li[data-lmd-fold]'),'literal marker became fold')}
      if(t.kind===4){ck(shape(e,'blockquote blockquote'),'nested quote');ck(e.textContent.includes('Callout text '+t.id),'callout text')}
      if(t.kind===5){ck(e.querySelector('img[alt="Local swatch"]')?.naturalWidth>0,'decoded image');ck(shape(e,'math mfrac'),'display fraction');ck(shape(e,'a[href],.vditor-ir__link'),'link')}
      if(t.kind===6){ck(e.textContent.includes('A --> B'),'Mermaid fallback source');if(renderPlantUML){ck(e.querySelector('img[alt="PlantUML 图表"]')?.naturalWidth>0,'PlantUML bitmap')}else{ck(e.textContent.includes('Alice -> Bob'),'PlantUML fallback source')}}
      if(t.kind===7){ck([...e.querySelectorAll('pre code')].some(c=>c.textContent.includes('THIS IS ALSO CODE')&&c.textContent.includes('```js')),'four-backtick literal');ck(!shape(e,'li[data-lmd-fold]'),'nested literal interpreted')}
      ck(visible(match),'initial leaf not visible')
     }
     return {found:items.length,roots:items.filter(i=>!i.parentElement.closest('li[data-lmd-fold]')).length,
      htmlOverflow:document.documentElement.scrollWidth-innerWidth,errors}
    },{trees,renderPlantUML})
    rec.shapes=trees.length;rec.inventory=inventory
    assert.equal(inventory.found,expectedFolds);assert.equal(inventory.roots,groups)
    rec.errors.push(...inventory.errors)
    if(inventory.htmlOverflow>2)rec.errors.push('iframe horizontal overflow '+inventory.htmlOverflow+' CSS px')
    const outerOverflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)
    if(outerOverflow>2)rec.errors.push('workspace horizontal overflow '+outerOverflow+' CSS px')
    if(mode==='sv')assert.equal(await frame.locator('textarea.vditor-sv').inputValue(),source,'source pane differs')
    // DOM count alone is insufficient: exercise real visible overlay hit targets, aria-controls,
    // keyboard and pointer on a deep chain and on separated first/middle/final trees.
    const toggle=async(i,depth,wasOpen,how)=>{
     const name=label(i,depth), allRows=pane.locator('li[data-lmd-fold]')
     const wanted=trees.slice(0,i).reduce((sum,t)=>sum+t.depth,0)+depth-1
     await allRows.nth(wanted).evaluate(row=>{const head=row.querySelector('[data-lmd-fold-token]')?.parentElement||row;head.scrollIntoView({block:'center',behavior:'instant'})})
     const button=frame.getByRole('button',{name:(wasOpen?'折叠：':'展开：')+name,exact:true})
     try{await button.waitFor()}catch(err){const geometry=await allRows.nth(wanted).evaluate((row,name)=>{const t=row.querySelector('[data-lmd-fold-token]')?.parentElement||row;const r=t.getBoundingClientRect();const selector=document.querySelector('#lmd-fold-controls button[aria-label$="'+name+'"]');return {headXY:[r.x,r.y],inner:[innerWidth,innerHeight],mounted:row.isConnected,buttonHidden:selector?.hidden}},name);throw Error(name+' button unreachable '+JSON.stringify(geometry)+' '+err.message)}
     assert.equal(await button.getAttribute('aria-expanded'),String(wasOpen))
     const hit=await button.evaluate(b=>{
       const r=b.getBoundingClientRect()
       const ids=(b.getAttribute('aria-controls')||'').split(/\s+/)
       return {width:r.width,height:r.height,linked:ids.every(id=>!!document.getElementById(id))}
     })
     assert.deepEqual(hit,{width:28,height:28,linked:true},name+' disclosure geometry and controlled bodies')
     if(how==='click')await button.click();else await button.press(how)
     const flipped=frame.getByRole('button',{name:(wasOpen?'展开：':'折叠：')+name,exact:true})
     assert.equal(await flipped.getAttribute('aria-expanded'),String(!wasOpen));rec.transitions++
    }
    for(const i of [0,3,16,31]){
     const leaf=pane.getByText('Leaf sentinel G'+i,{exact:true}).first()
     const depth=trees[i].depth
     await toggle(i,depth,true,'click');assert.equal(await leaf.isVisible(),false)
     if(depth>1){await toggle(i,1,true,'ArrowLeft');await toggle(i,1,false,'ArrowRight');assert.equal(await leaf.isVisible(),false,'parent reopen must keep inner closure')}
     await toggle(i,depth,false,'Space');assert.equal(await leaf.isVisible(),true)
    }
    const end=pane.getByText('Outside end sentinel',{exact:true}).first();assert.ok(await end.isVisible())
    if(evidence&&mode==='reader'){await pane.getByText('Leaf sentinel G5',{exact:true}).first().evaluate(x=>x.scrollIntoView({block:'center'}));await page.screenshot({path:path.join(evidence,'reader-'+width+'.png')})}
   }catch(e){rec.errors.push(String(e.message).slice(0,650))}
   if(rec.errors.length)defects.push({width,mode,errors:rec.errors})
   console.log(JSON.stringify({width,mode,trees:rec.shapes,transitions:rec.transitions,guard:rec.sourceGuard,errors:rec.errors.slice(0,12)}))
  }
 }
 await page.waitForTimeout(Math.max(1300,cfg.save.draftDelayMs+250))
 const unchanged=(await fs.readFile(file,'utf8'))===source&&(await fs.stat(file)).mtimeMs===before
 const report={renderPlantUML,chrome:browser.version(),bytes:Buffer.byteLength(source),groups,expectedFolds,cases,defects,writes,unchanged,external,runtimeErrors}
 if(evidence)await fs.writeFile(path.join(evidence,'results.json'),JSON.stringify(report,null,2))
 console.log(JSON.stringify({chrome:report.chrome,cases:cases.length,bytes:report.bytes,transitions:cases.reduce((n,c)=>n+c.transitions,0),defects:defects.length,writes,unchanged,external,runtimeErrors,evidence}))
 assert.ok(unchanged);assert.deepEqual(writes,[]);assert.deepEqual(external,[]);assert.deepEqual(runtimeErrors,[]);assert.equal(defects.length,0,'see findings above')
}finally{
 await browser?.close();await service?.close()
 assert.equal(path.dirname(path.resolve(work)),path.resolve(tmpdir()));assert.ok(path.basename(work).startsWith('LocalMD-fold-bulk-'))
 await fs.rm(work,{recursive:true,force:true,maxRetries:4})
}
