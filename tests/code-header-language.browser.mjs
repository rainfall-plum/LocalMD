// Active code header: real iframe/keyboard edits against temporary notes only.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-code-header-')), docs=path.join(dir,'notes'), file=path.join(docs,'qa.md')
const fence=String.fromCharCode(96).repeat(3),body='printf "alpha"\n  printf "beta"\n',original='# QA\n\n'+fence+'bash\n'+body+fence+'\n\nOther\n\n'+fence+'js\n'+body+fence+'\n\nCustom language\n\n'+fence+'custom-grammar\n'+body+fence+'\n'
let app,browser
const results=[]
try{
 const cfg=loadConfig('localmd.example.yaml')
 await mkdir(docs);await writeFile(file,original)
 cfg.roots=[{id:'fixture',path:docs,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
 cfg.server.port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})
 app=await createServer(cfg);await app.app.listen({port:cfg.server.port,host:'127.0.0.1'})
 browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
 const page=await browser.newPage({viewport:{width:1180,height:840}});page.setDefaultTimeout(6000)
 const errors=[];page.on('pageerror',e=>errors.push(String(e)))
 await page.goto(app.ticket())
 const f=page.frameLocator('iframe.lmd-editor'),badge=f.getByRole('button',{name:'更改此代码块的语言',exact:true})
 const disk=async expected=>{for(let i=0;i<65&&await readFile(file,'utf8')!==expected;i++)await page.waitForTimeout(100);assert.equal(await readFile(file,'utf8'),expected)}
 for(const [name,mode] of [['所见即所得','wysiwyg'],['即时渲染','ir']]){
  await page.getByRole('button',{name,exact:true}).click()
  const pane=f.locator('.vditor-'+mode+' > .vditor-reset'),first=pane.locator('div[data-type=code-block]').first()
  const source=first.locator(mode==='ir'?'.vditor-ir__marker--pre > code':'.vditor-wysiwyg__pre > code'),preview=first.locator(':scope > .vditor-'+mode+'__preview > code')
  // IR's collapsed marker PRE is technically visible but not hit-testable.
  // Enter the block through its painted code, as an ordinary user does.
  if(mode==='ir'||!await source.isVisible())await preview.click({position:{x:70,y:49}});else await source.click({position:{x:70,y:49}})
  if(mode==='ir')await first.locator(':scope.vditor-ir__node--expand > .vditor-ir__marker--pre > code').waitFor()
  await source.waitFor();await page.keyboard.press('End')
  if(process.env.LOCALMD_CODE_STYLE_SCREENSHOTS){
   await mkdir(process.env.LOCALMD_CODE_STYLE_SCREENSHOTS,{recursive:true})
   await badge.waitFor()
   const clip=await source.boundingBox()
   await page.screenshot({path:path.join(process.env.LOCALMD_CODE_STYLE_SCREENSHOTS,mode+'-active.png'),clip})
  }
  await page.keyboard.press('Shift+ArrowLeft')
  const readSelection=()=>source.evaluate(el=>{const s=getSelection();if(!el.contains(s.anchorNode)||!el.contains(s.focusNode))return;return [s.toString(),s.anchorOffset,s.focusOffset]})
  const before=await readSelection();assert.ok(before?.[0])
  await badge.waitFor();assert.equal(await badge.textContent(),'bash')
  const box=await source.boundingBox(),button=await badge.boundingBox()
  assert.ok(box&&button&&button.x>=box.x&&button.x-box.x<40&&button.y>=box.y&&button.y-box.y<30)
  const copy=f.locator('#lmd-code-tools button')
  await copy.waitFor()
  const copyBox=await copy.boundingBox()
  assert.ok(copyBox&&button.height===24&&copyBox.height===24&&button.width<100,'compact intrinsic-width code header')
  assert.ok(Math.abs(button.y-copyBox.y)<1,'language and copy buttons share the top edge')
  assert.equal(await badge.evaluate(el=>getComputedStyle(el).textTransform),'capitalize','familiar language names use title case only visually')
  assert.equal(await source.getAttribute('data-localmd-language'),'bash','raw language tag is retained')
  assert.equal(await badge.evaluate(el=>getComputedStyle(el).borderRadius),'4px')
  assert.equal(await badge.evaluate(el=>getComputedStyle(el).backgroundColor),await source.evaluate(el=>getComputedStyle(el).backgroundColor),'the button masks the original label without visible background decoration')
  // Open the shared picker through its real mouse affordance. Searching and
  // choosing must not lose the original range or retarget the second fence.
  await badge.click()
  const flyout=f.locator('#lmd-fence-language .lmd-code-language-menu')
  await flyout.waitFor()
  assert.equal(await flyout.locator('.lmd-code-manual').count(),0,'compact header has no manual tag footer')
  assert.equal(await f.locator('#lmd-fence-language .lmd-code-custom').count(),0,'compact header has no manual tag field')
  const menu=await flyout.boundingBox()
  assert.ok(menu&&Math.abs(menu.x-button.x)<1,'the header menu left edge aligns with its trigger')
  if(process.env.LOCALMD_CODE_STYLE_SCREENSHOTS){
   const x=Math.min(box.x,menu.x), y=Math.min(box.y,menu.y)
   await page.screenshot({path:path.join(process.env.LOCALMD_CODE_STYLE_SCREENSHOTS,mode+'-menu.png'),clip:{x,y,width:Math.max(box.x+box.width,menu.x+menu.width)-x,height:Math.max(box.y+box.height,menu.y+menu.height)-y}})
  }
  const search=f.locator('#lmd-fence-language').getByRole('combobox',{name:'搜索代码语言'})
  await search.fill('__localmd_missing_tag__')
  await flyout.locator('.lmd-code-language-empty').waitFor()
  assert.equal(await flyout.getByRole('option').count(),0,'searching an arbitrary new tag does not create an option')
  await search.fill('python')
  await f.locator('#lmd-fence-language').getByRole('option',{name:'Python',exact:true}).waitFor()
  assert.ok(await search.getAttribute('aria-activedescendant'),'keyboard list navigation remains available')
  await search.press('ArrowDown');await search.press('ArrowUp')
  await f.locator('#lmd-fence-language').getByRole('option',{name:'Python',exact:true}).click()
  await first.locator(':scope > pre > code.language-python').first().waitFor({state:'attached'})
  assert.equal(await source.textContent(),body);assert.deepEqual(await readSelection(),before)
  await page.keyboard.press('Control+s');await disk(original.replace(fence+'bash',fence+'python'))
  await page.keyboard.press('Control+z');await first.locator(':scope > pre > code.language-bash').first().waitFor({state:'attached'})
  await page.keyboard.press('Control+s');await disk(original)
  results.push(mode+': native menu, exact caret/body/other fence, save and single undo')
 }
 // The narrower header still shows a searchable existing arbitrary tag,
 // without exposing the manual-entry control or modifying this source.
 await page.setViewportSize({width:390,height:844})
 await page.getByRole('button',{name:'所见即所得',exact:true}).click()
 const custom=f.locator('.vditor-wysiwyg > .vditor-reset div[data-type=code-block]').nth(2)
 const customPreview=custom.locator(':scope > .vditor-wysiwyg__preview > code')
 const customEdit=custom.locator(':scope > .vditor-wysiwyg__pre > code')
 if(await customEdit.isVisible())await customEdit.click({position:{x:70,y:49}});else await customPreview.click({position:{x:70,y:49}})
 await badge.waitFor();assert.equal(await badge.textContent(),'custom-grammar')
 await badge.click()
 const compact=f.locator('#lmd-fence-language .lmd-code-language-menu')
 await compact.waitFor()
 assert.equal(await compact.locator('.lmd-code-manual').count(),0)
 const fit=await compact.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})
 assert.ok(fit,'compact menu remains entirely in the narrow viewport')
 const customSearch=compact.getByRole('combobox',{name:'搜索代码语言'})
 await customSearch.fill('custom-grammar')
 const current=compact.locator('[role=option][aria-selected=true]')
 assert.equal(await current.textContent(),'custom-grammar')
 if(process.env.LOCALMD_CODE_STYLE_SCREENSHOTS){
  await page.screenshot({path:path.join(process.env.LOCALMD_CODE_STYLE_SCREENSHOTS,'narrow-current-custom-tag.png')})
 }
 await customSearch.press('Escape');await compact.waitFor({state:'hidden'})
 assert.equal(await customEdit.textContent(),body)
 assert.equal(await readFile(file,'utf8'),original)
 results.push('narrow compact menu: existing arbitrary tag is retained and searchable, no manual footer')
 await page.setViewportSize({width:1180,height:840})
 await page.getByRole('button',{name:'分屏预览',exact:true}).click()
 const area=f.locator('textarea.vditor-sv');assert.equal(await area.inputValue(),original)
 await f.locator('.vditor-preview pre > code').first().hover()
 await f.locator('#lmd-code-tools').waitFor();assert.equal(await badge.isVisible(),false)
 await page.getByRole('button',{name:'更多',exact:true}).click()
 await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()
 await f.locator('html[data-reading=yes]').waitFor({state:'attached'})
 await f.locator('.vditor-preview pre > code').first().hover();assert.equal(await badge.isVisible(),false)
 results.push('split/read views have no editable badge; raw source unchanged');assert.deepEqual(errors,[])
 console.log('PASS '+results.join(' | '))
}finally{await browser?.close();await app?.close();await rm(dir,{recursive:true,force:true,maxRetries:3})}
