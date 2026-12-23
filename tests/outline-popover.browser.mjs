// Full-app outline regression in disposable note, storage and browser roots.
// npm run build; node tests/outline-popover.browser.mjs
// Optional LOCALMD_STAGED_ROOT, LOCALMD_OUTLINE_EVIDENCE; --baseline records without claiming a pass.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm,writeFile,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const cwd=process.cwd(),stage=process.env.LOCALMD_STAGED_ROOT, evidence=process.env.LOCALMD_OUTLINE_EVIDENCE
const baseline=process.argv.includes('--baseline'), subset=baseline?'before':'after'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-outline-fixture-'))
const notes=path.join(dir,'notes'), source=path.join(notes,'outline.md'), rows=[],errors=[],external=[]
const long='第二节：'+ '没有空格的长路径/longTitleURL'.repeat(5)+'👩🏽‍💻'
const md='# Outline Fixture\n\nFirst editable paragraph.\n\n'+Array.from({length:24},(_,i)=>
  (i%3===1?'### ':'## ')+(i===1?long:'Section '+(i+1))+'\n\n'+('Study notes for this sample, with room to scroll. '.repeat(11).trimEnd())+'\n\n').join('').trimEnd()+'\n'
const cfg=loadConfig('localmd.example.yaml')
const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})
await mkdir(notes);await writeFile(source,md)
cfg.roots=[{id:'sample',path:notes,access:'edit'}];cfg.server.port=port
Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
let service,browser
const out=evidence&&path.resolve(evidence,subset)
try{
  if(out)await mkdir(out,{recursive:true})
  if(stage)process.chdir(stage)
  if(!process.argv.includes('--zoom-only'))browser=await chromium.launch({channel:'chrome',headless:true})
  async function run(width,height,scheme){
    // Each viewport gets its own lease/history database, not the previous tab's lease.
    cfg.storage.stateDir=path.join(dir,'state-'+width)
    service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
    console.log('outline viewport '+width+'x'+height+' '+scheme)
    const mobile=width<500,ctx=await browser.newContext({viewport:{width,height},colorScheme:scheme,hasTouch:mobile})
    try{
      const page=await ctx.newPage();page.setDefaultTimeout(20000)
      page.on('pageerror',e=>errors.push(String(e)))
      await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
      await page.goto(service.ticket(),{waitUntil:'domcontentloaded',timeout:40000})
      const frame=page.frameLocator('iframe.lmd-editor'), pane=frame.locator('#lmd-outline'), rail=frame.locator('#lmd-outline-rail')
      const links=pane.locator('nav button'), more=page.getByRole('button',{name:'更多',exact:true})
      const checked=async(name)=>{await more.click();await page.getByRole('menuitemcheckbox',{name,exact:true}).click()}
      const open=async menu=>{if(menu)await checked('文档大纲');else await rail.click();await pane.waitFor();await links.nth(24).waitFor()}
      const closed=()=>pane.waitFor({state:'hidden'}),escape=()=>page.keyboard.press('Escape')
      const focused=loc=>loc.evaluate(e=>document.activeElement===e)
      const snapshot=async tag=>{if(out)await page.screenshot({path:path.join(out,width+'-'+scheme+'-'+tag+'.png'),animations:'disabled'})}
      const visible=frame.locator('.vditor-wysiwyg > .vditor-reset:visible')
      await frame.locator('.vditor-wysiwyg > .vditor-reset[contenteditable=true]').waitFor();await visible.locator('h1').waitFor();await links.first().waitFor({state:'attached'})
      if(!mobile && !baseline){
        // A visible fixed-position rail must track the reader before it has
        // ever been opened. Keep focus, Markdown and the popover untouched.
        await rail.locator('i.is-current:first-child').waitFor()
        await visible.evaluate(e=>{e.scrollTop=e.scrollHeight})
        await rail.locator('i.is-current:last-child').waitFor()
        assert.equal(await pane.isVisible(),false)
        await visible.evaluate(e=>{e.scrollTop=0})
        await rail.locator('i.is-current:first-child').waitFor()
      }
      await open(mobile)
      const geometry=await pane.evaluate(p=>{
        const b=p.getBoundingClientRect(), nav=p.querySelector('nav'), long=nav.children[2],cs=getComputedStyle(long)
        const lb=long.getBoundingClientRect()
        return {pane:{x:b.x,y:b.y,w:b.width,h:b.height},vw:innerWidth,vh:innerHeight,navH:nav.clientHeight,navScrollH:nav.scrollHeight,
          truncated:long.scrollWidth>long.clientWidth&&cs.textOverflow==='ellipsis',singleLine:cs.whiteSpace==='nowrap'&&lb.height<=nav.children[1].getBoundingClientRect().height+1,
          lineHeight:parseFloat(cs.lineHeight),longH:lb.height,active:nav.querySelector('[aria-current]')?.textContent,
          longTitle:long.textContent,viewportHorizontalScroll:document.documentElement.scrollWidth>innerWidth}
      })
      await snapshot('opened')
      const target=visible.locator('p').first()
      await target.click({position:{x:8,y:8}})
      if(baseline){rows.push({width,height,scheme,geometry,outsideEditorDismisses:!(await pane.isVisible())});await snapshot('outside');return}
      await closed()
      const caret=await visible.evaluate(e=>({inEditor:e.contains(document.activeElement),selection:e.contains(getSelection()?.anchorNode),active:document.activeElement?.outerHTML.slice(0,160),anchor:getSelection()?.anchorNode?.nodeName,editable:e.isContentEditable}));assert.ok(caret.inEditor&&caret.selection,JSON.stringify(caret))
      const b=geometry.pane
      assert.ok(b.x>=0&&b.y>=0&&b.x+b.w<=geometry.vw+1&&b.y+b.h<=geometry.vh+1)
      assert.ok(geometry.truncated && geometry.singleLine && !geometry.viewportHorizontalScroll && geometry.navScrollH>geometry.navH,JSON.stringify(geometry))
      assert.equal(geometry.longTitle,long)
      await open(mobile)
      const hint=frame.locator('#lmd-outline-title')
      await links.nth(1).focus();await page.keyboard.press('ArrowDown')
      await hint.waitFor();assert.equal(await hint.textContent(),long)
      assert.ok(await hint.evaluate(e=>{const b=e.getBoundingClientRect();return b.x>=0&&b.y>=0&&b.right<=innerWidth+1&&b.bottom<=innerHeight+1}))
      await page.keyboard.press('ArrowUp');await hint.waitFor({state:'hidden'})
      if(!mobile){
        await links.nth(2).hover();await hint.waitFor();assert.equal(await hint.textContent(),long)
        await pane.locator('.lmd-outline-head').hover();await hint.waitFor({state:'hidden'})
      }
      assert.equal(geometry.active,'Outline Fixture')
      assert.ok(b.w <= 248 && b.w >= 232 && geometry.navH <= 408, JSON.stringify(geometry))
      assert.equal(await pane.locator('.lmd-outline-head button').count(),0,'no redundant close control')
      await escape();await closed()
      await snapshot('outside')
      await open(mobile);await links.first().focus();await page.keyboard.press('ArrowDown')
      assert.ok(await focused(links.nth(1)),'ArrowDown skips directly to the next heading')
      await page.keyboard.press('ArrowUp');assert.ok(await focused(links.first()))
      await pane.locator('.lmd-outline-head strong').click();assert.ok(await pane.isVisible())
      await links.last().click();assert.equal(await links.last().getAttribute('aria-current'),'location');assert.ok(await pane.isVisible())
      await escape();await closed()
      const launcher=mobile?more:rail
      await launcher.and(mobile?page.locator(':focus'):frame.locator(':focus')).waitFor({timeout:5000})
      assert.equal(await focused(launcher),true)
      if(!mobile){
        await open(false);await rail.click();await closed()
        await open(false);const search=page.getByRole('combobox',{name:'搜索文件'})
        await search.click();await closed();assert.ok(await focused(search));await escape()
      }
      await open(true);await links.first().focus();await escape();await closed()
      // The iframe closes locally and returns host focus via MessagePort.
      await more.and(page.locator(':focus')).waitFor({timeout:5000})
      assert.ok(await focused(more),'restore actual host launcher')
      await open(mobile);const footer=page.locator('footer:visible').first();await footer.click({position:{x:4,y:6}});await closed()
      for(const mode of ['wysiwyg','ir','sv']){
        await page.locator('.document-bar .selector button').nth(['wysiwyg','ir','sv'].indexOf(mode)).click()
        await frame.locator('html[data-mode="'+mode+'"]').waitFor({state:'attached'})
        await open(mobile)
        const field=frame.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+' > .vditor-reset:visible')
        await field.click({position:{x:10,y:18}});await closed()
        if(mode==='sv'){
          await field.press('Control+End');await page.keyboard.insertText('temporary-caret-check')
          assert.ok((await field.inputValue()).endsWith('temporary-caret-check'))
          await page.waitForFunction(()=>document.querySelector('.save-state:not(:disabled)'))
          await frame.locator('.vditor-toolbar [data-type=undo]:not(.vditor-menu--disabled)').waitFor()
          await field.press('Control+z')
          const actualFrame=page.frames().find(f=>f.url().endsWith('/editor.html'))
          await actualFrame.waitForFunction(expected=>document.querySelector('textarea.vditor-sv')?.value===expected,md,{timeout:5000})
        }
      }
      await checked('阅读模式');await frame.locator('html[data-reading=yes]').waitFor({state:'attached'})
      await open(mobile);const paragraph=frame.locator('.vditor-preview:visible p').first()
      if(mobile)await paragraph.tap({position:{x:9,y:9}});else await paragraph.click({position:{x:9,y:9}})
      await closed();assert.equal(await frame.locator('.vditor-content [contenteditable=true]:visible, .vditor-content textarea:visible').count(),0)
      rows.push({width,height,scheme,geometry,passed:['inside navigation','iframe click and caret','host outside click','launcher Escape focus','three edit modes','read-only reader','narrow touch or desktop rail','source unchanged']})
    }finally{await ctx.close();await service.close();service=undefined}
  }
  if(!process.argv.includes('--zoom-only'))for(const [w,h,scheme] of [[1440,900,'light'],[390,844,'dark']])await run(w,h,scheme)
  // Native Chrome Page Zoom, not CSS zoom or device-scale emulation. Use a
  // disposable profile for every zoom value; never touch the user's profile.
  async function runZoom(zoom){
    cfg.storage.stateDir=path.join(dir,'zoom-state-'+zoom)
    service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
    let ctx
    try{
      ctx=await chromium.launchPersistentContext(path.join(dir,'chrome-'+zoom),{
        channel:'chrome',headless:true,viewport:{width:390,height:844},locale:'en-US',colorScheme:'light'
      })
      const pref=await ctx.newPage()
      await pref.goto('chrome://settings/appearance')
      const select=pref.locator('select').filter({has:pref.locator('option').filter({hasText:'125%'})}).first()
      await select.selectOption({label:zoom+'%'})
      const page=await ctx.newPage();page.setDefaultTimeout(15000)
      page.on('pageerror',e=>errors.push(String(e)))
      await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
      await page.goto(service.ticket(),{waitUntil:'domcontentloaded',timeout:40000})
      await pref.close()
      await page.waitForFunction(z=>Math.abs(devicePixelRatio-z/100)<.015&&Math.abs(visualViewport.scale-1)<.01,zoom)
      const editor=page.frameLocator('iframe'), panel=editor.locator('#lmd-outline'), more=page.getByRole('button',{name:'更多',exact:true})
      await editor.locator('.vditor-wysiwyg > .vditor-reset[contenteditable=true]').waitFor()
      await more.click();await page.getByRole('menuitem',{name:'设置',exact:true}).click()
      const editorTab=page.getByRole('dialog').getByRole('tab',{name:'编辑与保存',exact:true});if(!baseline||await editorTab.count())await editorTab.click();const toolbar=page.getByRole('dialog').getByRole('radiogroup',{name:'编辑工具栏',exact:true});if(await toolbar.count())await toolbar.getByRole('radio',{name:'完整',exact:true}).click();else await page.getByRole('dialog').getByText('完整',{exact:true}).click();await page.keyboard.press('Escape')
      await editor.locator('html[data-toolbar=full]').waitFor({state:'attached'})
      for(const [index,mode] of ['wysiwyg','ir','sv'].entries()){
        await page.locator('.document-bar .selector button').nth(index).click()
        await editor.locator('html[data-mode='+mode+']').waitFor({state:'attached'})
        await more.click();await page.getByRole('menuitemcheckbox',{name:'文档大纲',exact:true}).click()
        const last=panel.locator('nav button').last()
        await last.waitFor()
        const info=await panel.evaluate(async(p)=>{
          await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))
          const toolbar=document.querySelector('.vditor-toolbar'),t=toolbar.getBoundingClientRect(),b=p.getBoundingClientRect()
          const list=p.querySelector('nav'),visible=[...toolbar.querySelectorAll('.vditor-toolbar__item > button, .vditor-toolbar__item > [role=button], .vditor-toolbar__item > [data-type=upload]')].filter(el=>el.getClientRects().length)
          const uncovered=visible.filter(e=>{
            const rect=e.getBoundingClientRect()
            return [.15,.5,.85].every(x=>e.contains(document.elementFromPoint(rect.x+rect.width*x,rect.y+rect.height*.5)))
          })
          return {dpr:devicePixelRatio,view:[innerWidth,innerHeight],toolbarHeight:t.height,toolbarBottom:t.bottom,
            panelTop:b.top,panelBottom:b.bottom,listHeight:list.clientHeight,listScrollHeight:list.scrollHeight,
            controls:visible.length,covered:visible.filter(e=>!uncovered.includes(e)).map(e=>e.dataset.type||e.ariaLabel)}
        })
        if(out)await page.screenshot({path:path.join(out,'390-z'+zoom+'-'+mode+'-full-toolbar.png'),animations:'disabled'})
        rows.push({width:390,height:844,zoom,mode,info})
        if(!baseline){
          assert.ok(info.controls>=10&&info.toolbarHeight>50,JSON.stringify(info))
          assert.ok(info.panelTop>=info.toolbarBottom+7.5 && info.panelBottom<=info.view[1]+1 && info.listHeight>60 && info.listScrollHeight>info.listHeight,JSON.stringify(info))
          assert.deepEqual(info.covered,[])
          await last.click()
          await last.evaluate(e=>{if(e.getAttribute('aria-current')!=='location')throw new Error('Last heading is not selected')})
        }
        await page.keyboard.press('Escape')
        await panel.waitFor({state:'hidden'})
      }
    }finally{await ctx?.close();await service.close();service=undefined}
  }
  if(process.argv.includes('--zoom')||process.argv.includes('--zoom-only'))for(const zoom of [125,150])await runZoom(zoom)

  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.equal(await readFile(source,'utf8'),md)
  if(out)await writeFile(path.join(out,'measurements.json'),JSON.stringify({subset,rows,errors,external},null,2))
  console.log(JSON.stringify({subset,rows},null,2))
}finally{process.chdir(cwd);await browser?.close();await service?.close();await rm(dir,{recursive:true,force:true,maxRetries:4})}