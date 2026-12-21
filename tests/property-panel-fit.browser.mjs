// Independent geometry acceptance. All notes, images, state and Chrome profiles are temporary.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm,writeFile,readFile,copyFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {pathToFileURL} from 'node:url'
import {chromium} from 'playwright'
const project=process.cwd(),build=path.resolve(process.env.LOCALMD_STAGED_ROOT||project)
const {createServer}=await import(pathToFileURL(path.join(build,'dist/server/server.js')))
const {loadConfig}=await import(pathToFileURL(path.join(build,'dist/server/config.js')))
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-property-fit-'))
const evidence=process.env.LOCALMD_PROPERTY_FIT_EVIDENCE
const link='[记录](https://example.invalid/check "说明")'
const filler=(name,n)=>Array.from({length:n},(_,i)=>name+i)
const ticks=String.fromCharCode(96).repeat(3)
const source=['# 面板实测','- '+link+'\n- 多一些文字作为前缀 [宽度不同的链接](https://example.invalid/wider "说明") 再跟一小段正文。','## 内容开始',...filler('前置段 ',30),
  '很长的段落，检查属性窗是否避开整行实际文本。'.repeat(5)+'[长文档链接](https://example.invalid/long "长地址")'+' 这一段要保留可见。'.repeat(8),
  ...filler('中间段 ',12), '![](swatch.png "合成色块")',
  ticks+'js\nconst keep = "语法高亮与代码编辑";\n'+ticks,
  '| 位置 | 核对项 | 数量 |\n| --- | --- | ---: |\n| 北馆 | 归还书目 | 18 |\n| 南馆 | 目录更新 | 24 |',
  ...filler('尾部段 ',18)].join('\n\n')+'\n'
const profiles=[[1920,1080,100],[1366,768,80],[1440,900,100],[1024,768,100],[1024,768,125],[1024,768,150],[390,844,100],[320,350,100]]
const fails=[],verified=[]
const waitShape=async locator=>locator.evaluate(e=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(()=>ok(e.isConnected)))))
const measure=(panel,type)=>panel.evaluate((p,type)=>{
  const pane=p.closest('.vditor-wysiwyg').querySelector('.vditor-reset')
  const sel=getSelection(), focus=sel?.focusNode, node=focus instanceof Element?focus:focus?.parentElement
  const spec={short:'a[href$="/check"]',short2:'a[href$="/wider"]',long:'a[href$="/long"]',image:'img',code:'.vditor-wysiwyg__preview code',table:'tbody td:nth-child(2)'}
  const chosen=type==='table'?[...pane.querySelectorAll(spec[type])].find(e=>e.textContent==='目录更新'):type==='code'?[...pane.querySelectorAll('[data-type="code-block"] code')].find(e=>e.getBoundingClientRect().height):pane.querySelector(spec[type])
  const rect=e=>e.toJSON()
  const a=chosen.getBoundingClientRect(),b=p.getBoundingClientRect(),v=pane.getBoundingClientRect()
  let anchor=type==='image'?new DOMRect(a.x,a.y,a.width,Math.min(a.height,24)):a
  if(type==='long'||type.startsWith('short')){
    const r=document.createRange()
    const anchorNode=node?.closest('a')===chosen?focus:null
    if(anchorNode&&sel.isCollapsed){r.setStart(anchorNode,sel.focusOffset);r.collapse(true);const ca=r.getBoundingClientRect();if(ca.height)anchor=ca}
    if(!sel?.isCollapsed &&pane.contains(sel?.focusNode)&&sel.rangeCount){const selected=sel.getRangeAt(0).getBoundingClientRect();if(selected.height)anchor=selected}
  }
  if(type==='code'){
    const text=document.createRange();text.selectNodeContents(chosen)
    const printed=text.getBoundingClientRect()
    if(printed.height&&printed.width)anchor=printed
    if(focus&&sel?.rangeCount&&node?.closest('[data-type="code-block"]')){
      const r=document.createRange();r.setStart(focus,sel.focusOffset);r.collapse(true)
      const ca=r.getBoundingClientRect();if(ca.height)anchor=ca
    }
  }
  const activeTop=Math.max(v.top,0),activeBottom=Math.min(v.bottom,innerHeight)
  const intrinsic=b.height+Math.max(0,p.scrollHeight-p.clientHeight)
  const followingTable=type==='code'?chosen.closest('[data-type="code-block"]')?.nextElementSibling:undefined
  const neighbour=followingTable?.matches('table')?followingTable.getBoundingClientRect():undefined
  const obstructedBelow=!!neighbour&&neighbour.left<b.right&&neighbour.right>b.left&&neighbour.bottom>anchor.bottom+14&&neighbour.top<anchor.bottom+14+intrinsic
  const trueHit=r=>document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
  const important=[...p.querySelectorAll('input,button.lmd-code-rule')].filter(e=>e.getBoundingClientRect().height>0)
  return {type,viewport:{width:innerWidth,height:innerHeight},pane:rect(v),panel:rect(b),anchor:rect(anchor),target:rect(a),
    place:p.dataset.lmdPropertyPlace,height:intrinsic,obstructedBelow,
    roomBelow:activeBottom-anchor.bottom,
    onScreen:b.left>=-1&&b.right<=innerWidth+1&&b.top>=-1&&b.bottom<=innerHeight+1,
    paneTop:activeTop, paneBottom:activeBottom,
    overlaps:anchor.width>=0&&b.left<anchor.right-.5&&b.right>anchor.left+.5&&b.top<anchor.bottom-.5&&b.bottom>anchor.top+.5,
    fields:important.map(e=>({name:e.getAttribute('aria-label')||e.getAttribute('placeholder')||e.textContent,visible:e.contains(trueHit(e.getBoundingClientRect()))})),
    selection:sel?.isCollapsed?'caret':'range',
  }
},type)
let svc
try{
  if(evidence)await mkdir(evidence,{recursive:true})
  const configs=process.argv.slice(2)
  for(const [width,height,zoom] of profiles){
    const label=width+'x'+height+'-zoom'+zoom
    if(configs.length&&!configs.includes(label))continue
    const fixture=path.join(dir,label),notes=path.join(fixture,'notes')
    await mkdir(notes,{recursive:true});const file=path.join(notes,'panel-fit.md');await writeFile(file,source)
    await copyFile(new URL('./fixtures/layout-swatch.png',import.meta.url),path.join(notes,'swatch.png'))
    const cfg=loadConfig(path.join(project,'localmd.example.yaml'))
    cfg.roots=[{id:'fixtures',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(fixture,'state'),imageDir:path.join(fixture,'images')})
    cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
    cfg.server.port=await new Promise((ok,bad)=>{const n=net.createServer().once('error',bad);n.listen(0,'127.0.0.1',()=>{const {port}=n.address();n.close(()=>ok(port))})})
    process.chdir(build);svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
    const profile=await chromium.launchPersistentContext(path.join(fixture,'chrome'),{
      ...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),
      headless:true,viewport:{width,height},locale:'en-US',colorScheme:width===1440?'dark':'light',
    })
    try{
      if(zoom!==100){
        const prefs=await profile.newPage();await prefs.goto('chrome://settings/appearance')
        await prefs.locator('select').filter({has:prefs.locator('option').filter({hasText:'125%'})}).first().selectOption({label:zoom+'%'});await prefs.close()
      }
      const external=[],errors=[]
      await profile.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{external.push(r.request().url());return r.abort()})
      const page=await profile.newPage();page.setDefaultTimeout(7500);page.on('pageerror',e=>errors.push(e.message))
      await page.goto(svc.ticket());await page.waitForFunction(z=>Math.abs(devicePixelRatio-z/100)<.015&&Math.abs(visualViewport.scale-1)<.015,zoom)
      await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
      await page.getByRole('button',{name:'保存原文件：已同步',exact:true}).waitFor()
      const f=page.frameLocator('iframe.lmd-editor'),pane=f.locator('.vditor-wysiwyg>.vditor-reset')
      const panel=f.locator('.vditor-wysiwyg>.vditor-panel--none[data-lmd-anchor]:visible')
      // The first pointer in a new iframe establishes focus; measure the
      // component after entering the editor, just as on later doc clicks.
      await pane.getByRole('heading',{name:'面板实测',exact:true}).click()
      await page.keyboard.press('Escape')
      const targets=[
        {type:'short',node:pane.getByText('记录',{exact:true}),name:'链接属性',fields:3},
        {type:'short2',node:pane.getByText('宽度不同的链接',{exact:true}),name:'链接属性',fields:3},
        {type:'long',node:pane.getByText('长文档链接',{exact:true}),name:'链接属性',fields:3},
        {type:'image',node:pane.locator('img'),name:'图片属性',fields:3},
        {type:'code',node:pane.locator('.vditor-wysiwyg__preview code').first(),name:'代码块设置',fields:1},
        {type:'table',node:pane.getByRole('cell',{name:'目录更新',exact:true}),name:'表格设置',fields:2},
      ]
      let wideDock
      async function run(target,scene){
        try{
          await page.keyboard.press('Escape')
          await panel.waitFor({state:'hidden'})
          const {type,node,name,fields}=target
          const y=scene==='last'?18:(scene==='middle'||scene==='selected')?.42:.20
          const scroll=()=>node.evaluate((e,{y,scene})=>{
            const scroller=e.closest('.vditor-reset'), r=scroller.getBoundingClientRect(),a=e.getBoundingClientRect()
            const delta=scene==='last'?a.bottom-r.bottom+y:a.y-r.y-r.height*y
            scroller.scrollTo({top:scroller.scrollTop+delta,behavior:'instant'})
          },{y,scene})
          const active=f.getByRole('group',{name,exact:true})
          await scroll();await node.click();await active.waitFor()
          if(scene==='last')await scroll()
          if(scene==='selected')await node.evaluate(e=>{const leaf=e.firstChild;getSelection().setBaseAndExtent(leaf,0,leaf,leaf.length)})
          await waitShape(active)
          const m=await measure(active,type)
          console.log(label,scene,JSON.stringify(m))
          if(evidence&&(scene==='last'||width===1920||width===390||type==='code'&&(width===320||zoom===150)))await page.screenshot({path:path.join(evidence,label+'-'+type+'-'+scene+'.png'),animations:'disabled'})
          const note=JSON.stringify({label,scene,...m})
          assert.ok(m.onScreen&&!m.overlaps,'viewport or protected content: '+note)
          if(scene==='last')assert.ok(Math.abs(m.roomBelow-18)<4,'test actually reaches the bottom edge: '+note)
          if(scene==='selected')assert.equal(m.selection,'range','the selected text—not only caret—must remain exposed')
          assert.equal(m.fields.length,fields,'fields remain visible: '+note)
          if(m.height<=m.panel.height+2)assert.ok(m.fields.every(x=>x.visible),'all uncropped fields clickable: '+note)
          else {
            // For a legitimately scrolling panel, every field is reachable.
            for(const item of await active.locator('input:visible,button.lmd-code-rule:visible').all()){
              await item.evaluate(e=>{
                const host=e.closest('.vditor-panel--none'), p=host.getBoundingClientRect(), r=e.getBoundingClientRect()
                if(r.bottom>p.bottom-2)host.scrollTop+=r.bottom-p.bottom+2
                else if(r.top<p.top+2)host.scrollTop+=r.top-p.top-2
              })
              assert.ok(await item.evaluate(e=>{const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}),'scroll reveals field: '+note)
            }
          }
          const paneWidth=Math.min(m.viewport.width,m.pane.right)-Math.max(0,m.pane.left)
          const desired=Math.max(20,Math.min(40,paneWidth*.025))
          if(m.place==='beside'&&Number.isFinite(m.anchor.right))assert.ok(m.panel.left-m.anchor.right>=desired-1,'proportional right-side clearance: '+note)
          if(type.startsWith('short')&&width===1920){
            assert.equal(m.place,'beside','wide link should be to the right: '+note)
            assert.ok(m.panel.left-m.target.right>=desired-1,'wide-link actual trailing space: '+note)
            const preferred=Math.max(24,Math.min(56,paneWidth*.035))
            assert.ok(Math.abs(Math.min(m.viewport.width,m.pane.right)-m.panel.right-preferred)<=1,'hold the right hand dock in a wide editor: '+note)
            if(wideDock!==undefined)assert.ok(Math.abs(m.panel.right-wideDock)<=1,'independent link widths must share the same dock: '+note)
            wideDock=m.panel.right
          }
          if(type==='short2'&&width===320){
            assert.equal(m.place,'below','prefer a usable lower lane even when the whole form needs scrolling: '+note)
            assert.ok(m.panel.height>=72&&m.height>m.panel.height+2,'fixture must actually cover scrollable lower lane: '+note)
          }
          if(m.place==='below'||m.place==='above'){
            const inset=Math.min(m.viewport.width,m.pane.right)-m.panel.right
            assert.ok(inset>=11,'fallback reserves the right screen edge: '+note)
            assert.ok(inset<=17,'fallback stays at the right edge: '+note)
            const vertical=m.place==='below'?m.panel.top-m.anchor.bottom:m.anchor.top-m.panel.bottom
            if(type!=='code'||m.panel.left<m.anchor.right&&m.panel.right>m.anchor.left)assert.ok(vertical>=13,'fallback does not cling to the anchor: '+note)
            if(m.place==='above')assert.ok(m.roomBelow<m.height+25||m.obstructedBelow,'downward placement should win if an unobstructed lower lane fits: '+note)
          }
          verified.push({label,type,scene,place:m.place})
        }catch(e){const failure=label+' '+target.type+' '+scene+': '+e.message;fails.push(failure);console.error(failure)}
      }
      for(const target of targets)await run(target,target.type==='long'?'middle':'top')
      for(const type of ['long','table'])await run(targets.find(x=>x.type===type),'last')
      await run(targets.find(x=>x.type==='long'),'selected')
      if(width===1024&&zoom===100){
        try{
          const node=targets.find(x=>x.type==='table').node
          await node.click();await f.getByRole('group',{name:'表格设置',exact:true}).waitFor()
          const bounds=await measure(panel,'table')
          const at=await pane.evaluate(el=>el.scrollTop)
          await pane.evaluate(el=>el.scrollTop=0)
          await panel.waitFor({state:'hidden'})
          await pane.evaluate((el,at)=>el.scrollTop=at,at)
          await panel.waitFor()
          const recovered=await measure(panel,'table')
          assert.ok(Math.abs(bounds.panel.top-recovered.panel.top)<=2,'reopening the scrolled anchor should recover the panel position')
          verified.push({label,type:'table',scene:'scroll-out-and-back',place:recovered.place})
        }catch(e){fails.push(label+' scroll-out-and-back: '+e.message)}
      }
      try{
        await page.keyboard.press('Escape')
        await pane.getByText('尾部段 8',{exact:true}).click()
        const strip=f.locator('.vditor-wysiwyg>.vditor-panel--none[data-lmd-action-strip]:visible')
        await strip.waitFor()
        const geometry=await strip.evaluate(el=>{const b=el.getBoundingClientRect();return {left:b.left,top:b.top,right:b.right,bottom:b.bottom,iw:innerWidth,ih:innerHeight,overflow:getComputedStyle(el).overflowY}})
        assert.ok(geometry.left>=-1&&geometry.right<=geometry.iw+1&&geometry.top>=-1&&geometry.bottom<=geometry.ih+1,JSON.stringify(geometry))
        assert.notEqual(geometry.overflow,'auto','compact strips are not scrollers like property forms')
        verified.push({label,type:'action-strip',scene:'compact',place:await strip.getAttribute('data-lmd-property-place')})
      }catch(e){fails.push(label+' action-strip: '+e.message)}
      assert.deepEqual(external,[]);assert.deepEqual(errors,[])
      // Verify the fixture is never saved or rewritten by a view or a caret move.
      assert.equal(await readFile(file,'utf8'),source)
    }finally{await profile.close();await svc.close();svc=undefined}
  }
}finally{
  await svc?.close();process.chdir(project)
  assert.equal(path.dirname(path.resolve(dir)),path.resolve(tmpdir()));assert.ok(path.basename(dir).startsWith('LocalMD-property-fit-'))
  await rm(dir,{recursive:true,force:true,maxRetries:4})
}
console.log('Verified',verified.length,JSON.stringify(verified))
assert.ok(verified.length||fails.length,'requested viewport profiles must match')
assert.deepEqual(fails,[])
