import {measureActionTip} from '../editor/verify-action-tooltip.mjs'
// Desktop regression: fresh local service, a disposable note and real Chrome page zoom.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import {fixtureSaveReceipt} from './browser-fixture-save-receipt.mjs'

const project=process.cwd(), build=path.resolve(process.env.LOCALMD_STAGED_ROOT || project)
const { createServer }=await import(pathToFileURL(path.join(build,'dist/server/server.js')))
const { loadConfig }=await import(pathToFileURL(path.join(build,'dist/server/config.js')))
const evidence=process.env.LOCALMD_DESKTOP_POPOVER_EVIDENCE
const cases=[[1366,768,80],[1920,1080,100],[1440,900,100],[1024,768,100],[1024,768,125],[1024,768,150]]
if(process.argv.includes('--zoom-first'))cases.sort((a,b)=>b[2]-a[2])
const rows=['# 桌面编辑验收','## 原有标题','页首[交接说明](https://example.invalid/desktop/long-path-for-testing "测试说明")继续阅读。',
  '待转标题 W','待转标题 I','待转标题 S','页末脚注[^note]。',
  ...Array.from({length:18},(_,i)=>'填充行 '+(i+1)),
  '| 位置 | 核对项 | 数量 |\n| --- | --- | ---: |\n| 北馆 | 归还书目 | 18 |\n| 南馆 | 目录更新 | 24 |',
  ...Array.from({length:12},(_,i)=>'尾部对照 '+(i+1)),'[^note]: 合成记录']
const source=rows.join('\n\n')+'\n'
const labels={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const launcher=process.env.LOCALMD_BROWSER_EXECUTABLE
const chromeArgs=['--disable-background-networking','--disable-component-update','--disable-sync','--no-first-run','--no-default-browser-check']
const saveProof={cases:[]}
const expected=source.replace('待转标题 W','## 待转标题 W').replace('待转标题 I','## 待转标题 I').replace('待转标题 S','## 待转标题 S')
const publish=()=>evidence?fs.writeFile(path.join(evidence,'save-receipts.json'),JSON.stringify(saveProof,null,2)):Promise.resolve()
const isolateNetwork=(context,origin,proof)=>context.route('**/*',route=>{
  const u=new URL(route.request().url())
  if((u.protocol==='http:'||u.protocol==='https:')&&u.origin!==origin){
    proof.external.push({origin:u.origin,path:u.pathname})
    return route.abort('blockedbyclient')
  }
  return route.continue()
})
const box=el=>{const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height}}
if(evidence)await fs.mkdir(evidence,{recursive:true})
for(const [width,height,zoom] of cases){
  const dir=await fs.mkdtemp(path.join(tmpdir(),'lmd-desktop-popovers-'))
  let app,context,other,receipt
  const proof={width,height,zoom,pass:false,cleanup:{},external:[]};saveProof.cases.push(proof)
  try{
    const notes=path.join(dir,'notes'), file=path.join(notes,'desktop.md')
    await fs.mkdir(notes);await fs.writeFile(file,source)
    const cfg=loadConfig(path.join(project,'localmd.example.yaml'))
    cfg.roots=[{id:'desktop-fixture',path:notes,access:'edit'}]
    Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'image')})
    cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.lan.sharesFile=path.join(dir,'lan-shares.yaml')
    const socket=net.createServer()
    await new Promise((ok,fail)=>socket.once('error',fail).listen(0,'127.0.0.1',ok))
    cfg.server.port=socket.address().port;await new Promise(ok=>socket.close(ok))
    process.chdir(build);app=await createServer(cfg)
    await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
    context=await chromium.launchPersistentContext(path.join(dir,'chrome'),{
      ...(launcher?{executablePath:launcher}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),
      args:chromeArgs,serviceWorkers:'block',headless:true,viewport:{width,height},locale:'en-US',colorScheme:width===1440?'dark':'light',
    })
    await isolateNetwork(context,app.origin,proof)
    if(zoom!==100){
      const prefs=await context.newPage();await prefs.goto('chrome://settings/appearance')
      const pageZoom=prefs.locator('select').filter({has:prefs.locator('option').filter({hasText:'125%'})}).first()
      await pageZoom.selectOption({label:zoom+'%'});await prefs.close()
    }
    const page=await context.newPage();page.setDefaultTimeout(6000)
    const errors=[];page.on('pageerror',e=>errors.push(e.message))
    await page.goto(app.ticket())
    await page.waitForFunction(z=>Math.abs(devicePixelRatio-z/100)<.015&&Math.abs(visualViewport.scale-1)<.015,zoom)
    const f=page.frameLocator('iframe.lmd-editor')
    const editor=mode=>f.locator(mode==='sv'?'textarea.vditor-sv':'.vditor-'+mode+' > .vditor-reset')
    const panel=f.locator('.vditor-wysiwyg>.vditor-panel--none').first()
    const show=name=>f.getByRole('group',{name,exact:true}).waitFor()
    const shot=name=>evidence?page.screenshot({path:path.join(evidence,width+'-zoom'+zoom+'-'+name+'.png')}):Promise.resolve()
    await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    receipt=await fixtureSaveReceipt(page,app.origin,{rootId:'desktop-fixture',docPath:'desktop.md',file,proof,timeout:5200,sampleMs:evidence?60:0})
    await receipt.stable('initial',source)

    // The wide link form belongs next to, but not over, the writing column.
    const link=editor('wysiwyg').getByText('交接说明',{exact:true});await link.click()
    if(!await f.getByRole('group',{name:'链接属性',exact:true}).isVisible()){
      await page.waitForTimeout(320)
      if(!await f.getByRole('group',{name:'链接属性',exact:true}).isVisible())await page.keyboard.press('ArrowRight')
    }
    await show('链接属性')
    const fields=await panel.locator('input').evaluateAll(inputs=>inputs.map(e=>{
      const r=e.getBoundingClientRect()
      return {left:r.left,width:r.width,top:r.top,height:r.height,
        clickable:e===document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)}
    }))
    assert.equal(fields.length,3,'all link property fields remain available')
    assert.ok(fields.every(f=>Math.abs(f.left-fields[0].left)<1 && Math.abs(f.width-fields[0].width)<1 && f.clickable),
      'link fields share a left edge and width, with visible click targets: '+JSON.stringify(fields))
    const linkPosition=await panel.getAttribute('data-lmd-property-place')
    assert.ok(['beside','above','below'].includes(linkPosition),'link follows its anchor at every width')
    const a=await link.evaluate(box),b=await panel.evaluate(box)
    const clearance=linkPosition==='beside'?Math.max(b.x-a.x-a.width,a.x-b.x-b.width):Math.max(b.y-a.y-a.height,a.y-b.y-b.height)
    assert.ok(clearance>=(linkPosition==='beside'?19:13), 'link form clearance: '+JSON.stringify({a,b,linkPosition,clearance}))
    if(width===1920){
      assert.ok(b.x-a.x-a.width>=19&&Math.abs(a.y+a.height/2-b.y-b.height/2)<=12,JSON.stringify({a,b}))
      await shot('wide-link')
    }

    // Click the actual footnote superscript without faking an arrow transition.
    const note=editor('wysiwyg').locator('[data-type=footnotes-ref]').first()
    await note.click();await show('脚注引用')

    const cell=editor('wysiwyg').getByText('归还书目',{exact:true})
    const tableStatus=()=>cell.evaluate(e=>{
      const p=document.querySelector('.vditor-wysiwyg>.vditor-panel--none')
      const s=e.closest('.vditor-reset'), a=e.getBoundingClientRect(), b=p.getBoundingClientRect(), viewport=s.getBoundingClientRect()
      const hit=(n,r)=>n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
      return {cellHit:hit(e,a),overlaps:a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top,
        inPane:b.left>=0&&b.right<=innerWidth+1&&b.top>=viewport.top-1&&b.bottom<=viewport.bottom+1,
        y:a.bottom,lower:viewport.bottom,place:p.dataset.lmdPropertyPlace,
        controls:[...p.querySelectorAll('button,input')].filter(n=>n.offsetHeight).every(n=>hit(n,n.getBoundingClientRect()))}
    })
    // Check ordinary placement when the selected table is safely near the top.
    await cell.evaluate(e=>{const s=e.closest('.vditor-reset');s.scrollTop+=e.getBoundingClientRect().top-s.getBoundingClientRect().top-70})
    await cell.click();await show('表格设置');assert.ok(['beside','above','below'].includes((await tableStatus()).place))
    assert.equal((await tableStatus()).cellHit,true)
    await editor('wysiwyg').getByRole('heading',{name:'原有标题'}).click()
    // Reproduce the audit's fixed-footer collision at low/high native zoom.
    const scrollToExactEdge=e=>{
      const s=e.closest('.vditor-reset')
      s.scrollTo({top:s.scrollTop+e.getBoundingClientRect().bottom-s.getBoundingClientRect().bottom+18,behavior:'instant'})
      return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    }
    await cell.evaluate(scrollToExactEdge);await cell.click();await show('表格设置')
    // Chrome can scroll its focused caret. Set the same exact edge again
    // once focused, and verify that the open panel tracks scrolling too.
    await cell.evaluate(scrollToExactEdge)
    const geometry=await tableStatus()
    assert.ok(Math.abs(geometry.lower-geometry.y-18)<4,JSON.stringify(geometry))
    assert.ok(geometry.cellHit&&!geometry.overlaps&&geometry.inPane&&geometry.controls,JSON.stringify(geometry))
    console.log('table geometry '+width+'x'+height+' @'+zoom+'% '+JSON.stringify(geometry))
    const tableTip=panel.locator('button[data-type=down]')
    await tableTip.hover()
    const hint=f.locator('#lmd-action-tooltip')
    await hint.waitFor()
    const tipGeometry=await measureActionTip(hint,tableTip)
    assert.equal(tipGeometry.tip.label,'下移当前行')
    assert.equal(tipGeometry.tip.key,'Ctrl+Shift+D')
    if(zoom===80||zoom===150)await shot('uncropped-table-tooltip')
    if(zoom===80)await shot('table-caret');
    if(zoom===150){assert.ok(['above','beside'].includes(geometry.place));await shot('last-visible-cell')}
    await f.locator('input[aria-label=行数]').focus()
    await page.keyboard.press('Escape')
    assert.equal(await cell.evaluate(e=>e.contains(getSelection()?.focusNode)),true)
    await page.getByRole('button',{name:'更多',exact:true}).click();await f.getByRole('group',{name:'表格设置'}).waitFor({state:'hidden'})
    await page.keyboard.press('Escape')

    const trigger=f.getByRole('button',{name:'标题',exact:true})
    const menu=f.getByRole('menu',{name:'标题级别',exact:true})
    const focusIs=e=>document.activeElement===e
    const prepare=async(mode,value)=>{
      const surface=editor(mode)
      if(mode==='sv'){
        await surface.click()
        await surface.evaluate((e,value)=>{const index=e.value.indexOf(value);if(index<0)throw Error('Missing heading fixture');e.setSelectionRange(index,index+value.length)},value)
      }else if(value==='原有标题'){
        const title=surface.locator('h2').filter({hasText:value})
        await title.scrollIntoViewIfNeeded()
        const point=await title.evaluate((e,value)=>{
          const nodes=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
          for(let n=nodes.nextNode();n;n=nodes.nextNode()){
            const start=n.textContent.indexOf(value)
            if(start<0)continue
            const selection=document.createRange()
            selection.setStart(n,start);selection.setEnd(n,start+value.length)
            const r=selection.getBoundingClientRect()
            return {x:r.x+r.width/2,y:r.y+r.height/2}
          }
          throw Error('The visible h2 text was not found')
        },value)
        const frame=await page.locator('iframe.lmd-editor').boundingBox()
        await page.mouse.click(frame.x+point.x,frame.y+point.y)
      }else await surface.getByText(value,{exact:true}).click()
      await trigger.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab')
      assert.equal(await trigger.evaluate(focusIs),true)
    }
    for(const [index,mode] of Object.keys(labels).entries()){
      if(mode!=='wysiwyg'){
        await page.getByRole('button',{name:labels[mode],exact:true}).click()
        await f.locator('html[data-mode='+mode+']').waitFor()
      }
      await prepare(mode,'原有标题')
      await page.keyboard.press('Space')
      try{await menu.waitFor()}catch(error){
        const detail=await trigger.evaluate(e=>({
          mode:document.documentElement.dataset.mode,cls:e.className,locked:e.closest('#editor').classList.contains('locked'),
          guard:!document.querySelector('#guard')?.hidden,range:getSelection()?.focusNode?.parentElement?.outerHTML.slice(0,240),
          side:e.nextElementSibling?.outerHTML.slice(0,140),
        }))
        throw Error('Heading did not open '+JSON.stringify(detail),{cause:error})
      }
      const level=menu.getByRole('menuitem',{name:'二级标题',exact:true})
      assert.equal(await level.evaluate(focusIs),true,mode+' current level gets keyboard focus')
      await page.keyboard.press('Escape')
      await menu.waitFor({state:'hidden'});assert.equal(await trigger.evaluate(focusIs),true,mode+' Esc return: '+JSON.stringify(await trigger.evaluate(e=>({active:document.activeElement?.outerHTML.slice(0,175),me:e.outerHTML.slice(0,175)}))))
      assert.equal(await fs.readFile(file,'utf8'),source,'opening and cancelling never writes this file')
      await receipt.stable(mode+' cancelled menu leaves source and no PUT',source)

      const marker='待转标题 '+['W','I','S'][index]
      await prepare(mode,marker)
      await page.keyboard.press('Enter')
      const first=menu.getByRole('menuitem',{name:'一级标题',exact:true})
      assert.equal(await first.evaluate(focusIs),true)
      await page.keyboard.press('ArrowDown');assert.equal(await level.evaluate(focusIs),true)
      await page.keyboard.press('Enter');await menu.waitFor({state:'hidden'})
      if(mode==='sv'){
        assert.ok((await editor(mode).inputValue()).includes('## '+marker))
        await page.keyboard.press('Control+z')
        assert.ok(!(await editor(mode).inputValue()).includes('## '+marker))
        assert.ok((await editor(mode).inputValue()).includes('## 待转标题 I'),'one undo only touches its original block')
        await page.keyboard.press('Control+y')
        assert.ok((await editor(mode).inputValue()).includes('## '+marker))
      }else await editor(mode).locator('h2').filter({hasText:marker}).waitFor()
      assert.equal(await editor(mode).evaluate(focusIs),true)
    }
    // A Windows atomic replacement may briefly displace the pathname.
    // Require the exact request, complete 200 receipt and first exact file
    // bytes within the original response wait, not a lucky in-flight read.
    const savedRev=await receipt.save('three headings Ctrl+S',source,expected,()=>page.keyboard.press('Control+s'))
    const saved=await fs.readFile(file,'utf8')
    for(const marker of ['原有标题','待转标题 W','待转标题 I','待转标题 S'])assert.ok(saved.includes('## '+marker),saved)
    assert.match(saved,/^# 桌面编辑验收\n/)
    await page.reload()
    await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    if(!await editor('sv').isVisible()){
      await page.getByRole('button',{name:labels.sv,exact:true}).click()
      await f.locator('html[data-mode=sv]').waitFor()
    }
    assert.equal(await editor('sv').inputValue(),expected,'actual saved source after editor reopen')
    await receipt.stable('exact saved source reopened',expected,savedRev)

    if(width===1440){
      await page.getByRole('button',{name:labels.wysiwyg,exact:true}).click()
      await f.locator('html[data-mode=wysiwyg]').waitFor()
      await editor('wysiwyg').getByText('填充行 5',{exact:true}).click()
      await trigger.click()
      await menu.getByRole('menuitem',{name:'三级标题',exact:true}).click()
      await editor('wysiwyg').getByRole('heading',{name:'填充行 5',level:3}).waitFor()
      await shot('pointer-compatible')
      // A separate browser is intentional here: preserve the original
      // simultaneous other-owner read-only keyboard test.
      other=await chromium.launch({...(launcher?{executablePath:launcher}:{channel:process.env.BROWSER_CHANNEL||'chrome'}),args:chromeArgs,headless:true})
      const roContext=await other.newContext({viewport:{width,height},serviceWorkers:'block'})
      await isolateNetwork(roContext,app.origin,proof)
      const ro=await roContext.newPage()
      await ro.goto(app.ticket())
      const locked=ro.frameLocator('iframe.lmd-editor')
      await locked.locator('#editor.locked').waitFor()
      await locked.getByRole('button',{name:'标题',exact:true}).press('Space')
      assert.equal(await locked.getByRole('menu',{name:'标题级别',exact:true}).isVisible(),false)
    }
    assert.deepEqual(errors,[])
    assert.deepEqual(proof.external,[])
    proof.pass=true
    console.log('PASS editor-desktop-popovers '+width+'x'+height+' @'+zoom+'% '+JSON.stringify(geometry))
  }catch(error){
    proof.error=String(error.message);throw error
  }finally{
    receipt?.dispose()
    await other?.close();proof.cleanup.other=true
    await context?.close();proof.cleanup.context=true
    await app?.close();process.chdir(project);proof.cleanup.service=true
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});proof.cleanup.fixture=true
    await publish()
  }
}
