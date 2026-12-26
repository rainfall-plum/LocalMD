// Native Chrome regression for the visible row's icon AND text start, not
// just the full-width button's misleading bounding box.
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,mkdir,readFile,writeFile,utimes,stat,rm} from 'node:fs/promises'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'
const tmp=await mkdtemp(path.join(tmpdir(),'localmd-folder-align-')),root=path.join(tmp,'notes'),collection=path.join(root,'Collection')
const evidence=process.env.LOCALMD_DIRECTORY_ALIGNMENT_EVIDENCE
const longName='特别长的文件名称'.repeat(process.platform==='win32'?13:9)+'测试.md'
const names=['a.md','中等名称的文件.md',longName,'Short','较长的子目录名称']
let browser,service
const reports=[],errors=[]
const approx=(value,target,label,tolerance=1.5)=>assert.ok(Math.abs(value-target)<=tolerance,label+': '+value+' vs '+target)
try{
 await mkdir(path.join(collection,'Short'),{recursive:true});await mkdir(path.join(collection,'较长的子目录名称'))
 const docs=['a.md','中等名称的文件.md',longName]
 for(const n of docs)await writeFile(path.join(collection,n),'# 普通正文起点\n\n正文用于精确列宽对照。\n')
 const first=path.join(collection,'a.md');await utimes(first,new Date(),new Date(Date.now()+10000))
 const originals=await Promise.all(docs.map(async n=>({n,bytes:await readFile(path.join(collection,n)),mtime:(await stat(path.join(collection,n),{bigint:true})).mtimeNs})))
 const cfg=parse(await readFile('localmd.example.yaml','utf8'))
 cfg.server.port=await new Promise((ok,err)=>{const s=net.createServer().once('error',err);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
 cfg.roots=[{id:'文库',path:root,access:'edit'}];cfg.ui.mode='wysiwyg';cfg.ui.documentLinks=true;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false
 Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 // Real viewport, system theme, sidebar state, and actual width/full controls.
 const matrix=[
  {w:1920,h:1080,theme:'light',sidebar:true,width:null},
  {w:1440,h:900,theme:'dark',sidebar:true,width:70,mode:'ir'},
  {w:1440,h:900,theme:'light',sidebar:false,width:'full'},
  {w:1024,h:700,theme:'light',sidebar:true,width:40,mode:'sv'},
  {w:900,h:700,theme:'dark',sidebar:true,width:100,mode:'ir'},
  {w:390,h:844,theme:'dark',sidebar:false,width:null},
  {w:390,h:844,theme:'light',sidebar:false,width:70,mode:'ir'},
  {w:320,h:568,theme:'light',sidebar:false,width:'full'},
 ]
 for(const test of matrix){
  const ctx=await browser.newContext({viewport:{width:test.w,height:test.h},colorScheme:test.theme,locale:'zh-CN'})
  const p=await ctx.newPage();p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(String(e)))
  const operations=[];p.on('request',r=>{const u=new URL(r.url());if(u.pathname==='/api/library/directory-page'||r.method()==='PUT'&&u.pathname.endsWith('/content'))operations.push([r.method(),u.pathname])})
  const fr=p.frameLocator('iframe.lmd-editor'),pane=fr.locator('.vditor-wysiwyg > .vditor-reset:visible'),head=pane.getByRole('heading',{name:'普通正文起点',exact:true})
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const btn=name=>p.getByRole('button',{name,exact:true}),dialog=p.getByRole('dialog',{name:'设置',exact:true})
  try{
   await p.goto(service.ticket());await ready();await head.waitFor()
   if(!test.sidebar&&await btn('收起侧栏').isVisible())await btn('收起侧栏').click()
   if(test.sidebar&&!await p.locator('aside.sidebar').isVisible())await btn('展开侧栏').click()
   if(test.width!==null){
    if(await btn('设置').isVisible())await btn('设置').click()
    else{await btn('更多').click();await p.getByRole('menuitem',{name:'设置',exact:true}).click()}
    await dialog.getByRole('tab',{name:'编辑区宽度',exact:true}).click()
    if(test.width==='full'){
      await dialog.getByRole('switch',{name:'全宽显示',exact:true}).click()
      await fr.locator('html[data-width=full]').waitFor({state:'attached'})
    }else{
      const s=dialog.getByRole('slider',{name:'正文宽度',exact:true})
      if(test.width===40)await s.press('Home')
      else if(test.width===100)await s.press('End')
      else{
       const r=await s.boundingBox();await p.mouse.click(r.x+8+(r.width-16)*(test.width-40)/60,r.y+r.height/2)
       for(let i=0;i<6&&Number(await s.inputValue())!==test.width;i++)await s.press(Number(await s.inputValue())<test.width?'ArrowRight':'ArrowLeft')
      }
      assert.equal(Number(await s.inputValue()),test.width)
    }
    await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
    await ready()
   }
   await fr.locator('html').evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   const editor=await head.boundingBox(),paragraph=await pane.getByText('正文用于精确列宽对照。',{exact:true}).boundingBox()
   const editorPane=await pane.evaluate(e=>({client:e.clientWidth,inner:innerWidth,paddingLeft:parseFloat(getComputedStyle(e).paddingLeft),paddingRight:parseFloat(getComputedStyle(e).paddingRight)}))
   assert.ok(editor&&paragraph);approx(paragraph.x,editor.x,'normal MD heading/paragraph column',1.5)
   let otherX
   if(test.mode){
    await btn(test.mode==='ir'?'即时渲染':'分屏预览').click()
    await fr.locator('html[data-mode='+test.mode+']').waitFor({state:'attached'});await ready()
    const other=fr.locator(test.mode==='ir'?'.vditor-ir > .vditor-reset h1':'.vditor-preview > .vditor-reset h1').first()
    await other.waitFor();const rect=await other.boundingBox();assert.ok(rect);otherX=rect.x
    if(test.mode==='ir'){
      const paragraph=await fr.locator('.vditor-ir > .vditor-reset').getByText('正文用于精确列宽对照。',{exact:true}).boundingBox()
      assert.ok(paragraph);approx(otherX,editor.x,'IR same ordinary content column',2)
      approx(paragraph.x,editor.x,'IR ordinary paragraph start',2)
    }
   }
   await p.locator('.breadcrumb').getByRole('button',{name:'Collection',exact:true}).click()
   const view=p.getByRole('region',{name:'目录页'});await view.getByRole('heading',{name:'Collection',exact:true}).waitFor()
   await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
   const measured=await view.evaluate(el=>{
    const title=el.querySelector('.folder-view-title').getBoundingClientRect()
    const body=el.querySelector('.folder-view-body').getBoundingClientRect()
    const rows=Array.from(el.querySelectorAll('.folder-entry')).map(row=>{
      const icon=row.querySelector('svg').getBoundingClientRect(),text=row.querySelector('span'),r=text.getBoundingClientRect()
      const range=document.createRange();range.selectNodeContents(text)
      const glyphs=Array.from(range.getClientRects()).map(a=>({x:a.x,y:a.y,width:a.width,right:a.right}))
      return {caption:text.textContent,icon:icon.x,iconWidth:icon.width,text:r.x,first:glyphs[0]?.x,lines:glyphs.length,
        right:r.right,button:row.getBoundingClientRect().x,style:getComputedStyle(row).justifyContent}
    })
    return {title:title.x,bodyX:body.x,bodyWidth:body.width,rows,scroll:el.scrollWidth,client:el.clientWidth,rootScroll:document.documentElement.scrollWidth,viewWidth:innerWidth,background:getComputedStyle(el).backgroundColor}
   })
   const label=[test.w,test.h,test.theme,test.sidebar?'sidebar':'closed',test.width??'recommended',test.mode??'wys'].join('-')
   const report={...test,editorX:editor.x,paragraphX:paragraph.x,otherModeX:otherX,editorPane,measured}
   reports.push(report)
   console.log('MEASURED '+JSON.stringify(report))
   if(evidence)await p.screenshot({path:path.join(evidence,'directory-align-'+label+'.png'),animations:'disabled'})
   // Measured editor uses its own scrollbar/content box, so compare actual
   // visible heading positions and reject any materially drifting list.
   approx(measured.title,editor.x,'directory title vs normal body '+label,2)
   assert.deepEqual(new Set(measured.rows.map(r=>r.caption)),new Set(names))
   const firstText=measured.rows[0].text
   for(const r of measured.rows){
    assert.ok(['flex-start','start','flow-start'].includes(r.style),'row must be left-aligned: '+r.style)
    approx(r.icon,measured.title,'icon left edge '+r.caption)
    approx(r.text,firstText,'common label left edge '+r.caption)
    approx(r.first,firstText,'actual first glyph '+r.caption)
    assert.ok(r.right<=measured.bodyX+measured.bodyWidth+1,r.caption+' exceeds column')
   }
   if(test.w<=390)assert.ok(measured.rows.find(r=>r.caption===longName).lines>1,'long name must actually wrap')
   assert.ok(measured.rootScroll<=measured.viewWidth+1)
   assert.ok(measured.scroll<=measured.client+2)
   assert.deepEqual(operations,[])
   await view.getByRole('button',{name:'a.md',exact:true}).click();await p.waitForFunction(()=>document.title==='a');await ready()
  }finally{await ctx.close()}
 }
 assert.deepEqual(errors,[])
 for(const file of originals){const actual=path.join(collection,file.n);assert.ok(file.bytes.equals(await readFile(actual)));assert.equal((await stat(actual,{bigint:true})).mtimeNs,file.mtime)}
 console.log(JSON.stringify({passed:reports.length,rowsMeasured:reports.reduce((n,r)=>n+r.measured.rows.length,0),reports,errors},null,2))
}finally{await browser?.close();await service?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
