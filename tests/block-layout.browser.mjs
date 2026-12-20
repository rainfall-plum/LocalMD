import {fixtureWriteLease} from './browser-fixture-write-lease.mjs'
// LocalMD rendered typography acceptance. Reads *only* the synthetic fixture.
// npm run build && node tests/block-layout.browser.mjs [--evidence <directory>]
// LOCALMD_STAGED_ROOT can select an isolated compiled candidate.
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, copyFile, rm} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const project = process.cwd()
const evidenceArg = process.argv.indexOf('--evidence')
const evidence = evidenceArg < 0 ? null : path.resolve(process.argv[evidenceArg + 1])
const work = await mkdtemp(path.join(tmpdir(), 'LocalMD-block-atlas-'))
const metrics = [], findings = []
let browser, service
const cases = [[1440,900,'light'], [1440,900,'dark'], [390,844,'light'], [390,844,'dark']]
const modes = [
  ['wysiwyg', '所见即所得', '.vditor-wysiwyg > .vditor-reset'],
  ['ir', '即时渲染', '.vditor-ir > .vditor-reset'],
  ['sv', '分屏预览', '.vditor-preview > .vditor-reset'],
  ['reader', '阅读模式', '.vditor-preview > .vditor-reset']
]
// Capture the actual printed text (not a list container's margin box) so a
// loose vs. tight list and Vditor formatting spans are measured comparably.
function measure(pane) {
  function textRect(prefix) {
    const it=document.createTreeWalker(pane, NodeFilter.SHOW_TEXT)
    for(let n=it.nextNode(); n; n=it.nextNode()) {
      const i=n.data.indexOf(prefix)
      if(i<0) continue
      const r=document.createRange(); r.setStart(n,i); r.setEnd(n,i+1)
      const b=r.getBoundingClientRect(); if(b.width&&b.height)return {x:b.left,y:b.top,h:b.height}
    }
    return null
  }
  const labels=['正文起点','列表甲第一层','列表乙第二层','列表丙第三层','列表丁同级','序号甲第一层','序号乙第二层','序号丙同级','待办甲检查','待办乙已','引用甲：','引用乙：','总览折叠','折叠内段落起点','子项目甲保留','嵌套折叠','内层段落起点','第三层子项目','文末哨兵']
  const rects=Object.fromEntries(labels.map(s=>[s,textRect(s)]))
  const root=pane.getBoundingClientRect(),css=getComputedStyle(pane)
  const contentLeft=root.left+parseFloat(css.paddingLeft)
  const contentRight=root.right-parseFloat(css.paddingRight)
  const maxRight=el=>{const r=document.createRange();r.selectNodeContents(el);return Math.max(0,...Array.from(r.getClientRects(),b=>b.right))}
  const url=pane.querySelector('a[href="https://example.invalid/reference"]') || [...pane.querySelectorAll('.vditor-ir__link')].find(e=>e.textContent.startsWith('https://example.invalid/'))
  const inline=Array.from(pane.querySelectorAll('p code')).find(e=>e.textContent.includes('long_inline_identifier_'))
  const els=[...pane.children].filter(e=>e.getBoundingClientRect().height)
  const widths={pane:pane.clientWidth, scroll:pane.scrollWidth, parent:pane.parentElement.clientWidth, parentScroll:pane.parentElement.scrollWidth}
  const inventory = Object.fromEntries(Object.entries({
    headings:'h1,h2,h3,h4,h5,h6',paragraphs:'p',unordered:'ul',ordered:'ol',tasks:'input[type=checkbox]',folds:'[data-lmd-fold]',quotes:'blockquote',
    tables:'table',links:'a[href],.vditor-ir__link',dividers:'hr',inline:'p code',fences:'pre > code',math:'math',diagrams:'img[alt="PlantUML 图表"]',images:'img[alt="本地色卡"]'
  }).map(([name,selector])=>[name,[...pane.querySelectorAll(selector)].filter(e=>e.getBoundingClientRect().height>0).length]))
  const headingCounts=[1,2,3,4,5,6].map(level=>pane.querySelectorAll('h'+level).length)
  const image=pane.querySelector('img[alt="本地色卡"]'),diagram=pane.querySelector('img[alt="PlantUML 图表"]')
  const longCode=Array.from(pane.querySelectorAll('pre > code')).find(e=>e.textContent.includes('0123456789abcdef')&&e.getBoundingClientRect().height)
  const quote=pane.querySelector('blockquote:not(:empty,.callout)')
  const doubleRail=quote && parseFloat(getComputedStyle(quote).borderLeftWidth)>0 && !['none','normal'].includes(getComputedStyle(quote,'::before').content)
  return {rects,widths,headingCounts,inventory,doubleRail,topBlocks:els.length,contentLeft,contentRight,
    widestLink: url?maxRight(url):null, widestInline:inline?maxRight(inline):null, imageWidth:image?.naturalWidth||0,diagramWidth:diagram?.naturalWidth||0,
    longCode:longCode?{client:longCode.clientWidth,scroll:longCode.scrollWidth,overflow:getComputedStyle(longCode).overflowX}:null}
}
function validate(d,id) {
  const check=(ok,message)=>{if(!ok)findings.push(id+': '+message)}
  const dx=(a,b)=>(d.rects[a]?.x??NaN)-(d.rects[b]?.x??NaN)
  check(d.doubleRail===false,'a single quote depth has two visible rails')
  for(const [s,b] of Object.entries(d.rects))check(!!b,'missing visible text '+s)
  for(const [k,n] of Object.entries(d.inventory))check(n>0,'unrendered block kind '+k)
  check(d.headingCounts.every(n=>n>0)&&d.topBlocks>150,'insufficient coverage for long document')
  check(d.imageWidth===160 && d.diagramWidth>0,'image/diagram not decoded')
  for(const [sub,parent] of [['列表乙第二层','列表甲第一层'],['列表丙第三层','列表乙第二层'],['序号乙第二层','序号甲第一层'],['引用乙：','引用甲：'],['子项目甲保留','总览折叠'],['第三层子项目','子项目甲保留'],['嵌套折叠','总览折叠']]) {
    const n=dx(sub,parent);check(n>=12&&n<=42,sub+' indentation '+n)
  }
  for(const [a,b] of [['列表丁同级','列表甲第一层'],['序号丙同级','序号甲第一层'],['待办乙已','待办甲检查'],['内层段落起点','嵌套折叠'],['折叠内段落起点','总览折叠']]){
    const n=dx(a,b);check(Math.abs(n)<=5,a+' alignment '+n)
  }
  check(d.widths.scroll<=d.widths.pane+2&&d.widths.parentScroll<=d.widths.parent+2,'horizontal viewport overflow '+JSON.stringify(d.widths))
  check(d.widestLink!==null&&d.widestLink<=d.contentRight+2,'long URL over content edge: '+(d.widestLink-d.contentRight))
  check(d.widestInline!==null&&d.widestInline<=d.contentRight+2,'inline code over content edge: '+(d.widestInline-d.contentRight))
  check(d.longCode && (d.longCode.scroll<=d.longCode.client+2||['auto','scroll'].includes(d.longCode.overflow)),'long code line not scrollable within fence')
}
try{
  const source=await readFile(path.join(project,'tests/fixtures/block-layout-atlas.md'),'utf8')
  const config=loadConfig('localmd.example.yaml')
  const notes=path.join(work,'notes'),file=path.join(notes,'排版图册.md')
  await mkdir(notes);await writeFile(file,source)
  await copyFile(path.join(project,'tests/fixtures/layout-swatch.png'),path.join(notes,'layout-swatch.png'))
  config.roots=[{id:'notes',path:notes,access:'edit'}];config.storage.stateDir=path.join(work,'state');config.storage.imageDir=path.join(work,'images');config.save.mode='manual'
  config.server.port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const {port}=s.address();s.close(()=>resolve(port))})})
  if(process.env.LOCALMD_STAGED_ROOT) process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  if(evidence)await mkdir(evidence,{recursive:true})
  service=await createServer(config);await service.app.listen({host:'127.0.0.1',port:config.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  for(const [width,height,theme] of cases) {
    const ctx=await browser.newContext({viewport:{width,height},colorScheme:theme})
    const page=await ctx.newPage(),errors=[]
    page.on('pageerror',err=>errors.push(err.message))
    await ctx.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin,r=>{errors.push('external request '+r.request().url());return r.abort()})
    await page.goto(service.ticket())
    const f=page.frameLocator('iframe.lmd-editor')
    await fixtureWriteLease(page,f)
    for(const [mode,name,selector] of modes){
      const id=[width,theme,mode].join('-')
      if(mode==='reader'){
        // Reader reuses split preview's DOM and repaints asynchronously. Wait
        // for that prior render to detach before inspecting fold/image geometry.
        const previous=await f.locator('.vditor-preview h6').first().elementHandle()
        await page.getByRole('button',{name:'更多',exact:true}).click()
        await page.getByRole('menuitemcheckbox',{name,exact:true}).click()
        const owner=await previous.ownerFrame()
        await owner.waitForFunction(el=>!el.isConnected,previous)
        await previous.dispose()
      }
      else if(mode!=='wysiwyg')await page.getByRole('button',{name,exact:true}).click()
      const pane=f.locator(selector+':visible')
      await pane.locator('h6').waitFor()
      await pane.locator('[data-lmd-fold]').first().waitFor({state:'attached'})
      await pane.locator('img[alt="PlantUML 图表"]').first().waitFor()
      await pane.locator('img[alt="本地色卡"][src^="blob:"]').first().waitFor()
      await pane.locator('math mfrac').first().waitFor()
      await pane.evaluate(async e=>{await document.fonts.ready;await Promise.all([...e.querySelectorAll('img[src^="blob:"]')].map(img=>img.decode().catch(()=>{})))})
      assert.equal(await f.locator('#guard').isVisible(),false,'source guard: '+(await f.locator('#guard pre').allTextContents()).join(' '))
      if(mode==='sv')assert.equal(await f.locator('.vditor-sv').inputValue(),source)
      if(mode==='reader')await f.locator('html[data-reading=yes]').waitFor({state:'attached'})
      assert.equal(await f.locator('html').getAttribute('data-theme'),theme)
      const d=await pane.evaluate(measure);metrics.push({id,...d});validate(d,id)
      if(evidence){
        for(const [key,label] of [['fold','折叠内段落起点'],['media','媒体和公式'],['code','注释应该与语言标记分离']]){
          const target=key==='code'?pane.locator('pre:visible').filter({hasText:label}).last():pane.getByText(label,{exact:false}).last()
          await target.evaluate(e=>e.scrollIntoView({behavior:'instant',block:'center'}))
          if(key==='media'){await pane.locator('img[alt="PlantUML 图表"]').first().waitFor();await pane.locator('img[alt="PlantUML 图表"]').first().evaluate(img=>img.decode())}
          await page.screenshot({path:path.join(evidence,id+'-'+key+'.png')})
        }
      }
      console.log(id,d.topBlocks+' top-level blocks',d.widths,'issues',findings.filter(x=>x.startsWith(id+':')).length)
    }
    assert.deepEqual(errors,[]);await ctx.close()
  }
  assert.equal(await readFile(file,'utf8'),source,'render, mode switching, and reading never rewrite the source')
  // A real isolated IR edit must not disturb task marker spacing, a fenced
  // literal, formatted/nested tasks, or the whitespace preceding a table.
  const ctx=await browser.newContext({viewport:{width:1280,height:800}})
  const page=await ctx.newPage();await page.goto(service.ticket())
  const f=page.frameLocator('iframe.lmd-editor')
  await fixtureWriteLease(page,f)
  await page.getByRole('button',{name:'即时渲染',exact:true}).click()
  const sent=f.locator('.vditor-ir p').filter({hasText:'END-ATLAS-120'})
  await sent.click();await page.keyboard.press('End');await page.keyboard.insertText(' VERIFIED')
  await page.keyboard.press('Control+s')
  const expected=source.replace('END-ATLAS-120。','END-ATLAS-120。 VERIFIED')
  for(let i=0;i<80 && await readFile(file,'utf8')!==expected;i++)await page.waitForTimeout(100)
  assert.equal(await readFile(file,'utf8'),expected,'only the edited IR marker should change on disk')
  await page.reload();await f.getByText('文末哨兵 END-ATLAS-120。 VERIFIED',{exact:false}).first().waitFor({state:'attached'})
  assert.equal(await readFile(file,'utf8'),expected)
  await ctx.close()
  // Deliberately non-canonical variant (the WYSIWYG engine collapses the
  // two authored spaces). Verify that its warning protects the original;
  // navigating to source mode must still return both exact spaces.
  const spaced=source.replace('- [ ] 空白保真探针','- [ ]  空白保真探针')
  await writeFile(file,spaced)
  const check=await browser.newContext()
  const guardedPage=await check.newPage();await guardedPage.goto(service.ticket())
  const gf=guardedPage.frameLocator('iframe.lmd-editor')
  // This case deliberately blocks rich edits. A visible source guard, not an
  // editable pane, proves that this fresh context acquired its lease.
  await fixtureWriteLease(guardedPage,gf,gf.locator('#guard:not([hidden])'))
  assert.ok((await gf.locator('#guard pre').textContent()).includes('空白保真探针'))
  await guardedPage.getByRole('button',{name:'分屏预览',exact:true}).click()
  assert.equal(await gf.locator('textarea.vditor-sv').inputValue(),spaced)
  assert.equal(await readFile(file,'utf8'),spaced)
  await check.close()
  if(evidence)await writeFile(path.join(evidence,'metrics.json'),JSON.stringify({metrics,findings},null,2))
  assert.deepEqual(findings,[])
  console.log('PASS: '+metrics.length+' real Chrome render combinations; Markdown unchanged.')
}finally{
  await browser?.close();await service?.close();process.chdir(project)
  assert.equal(path.dirname(path.resolve(work)),path.resolve(tmpdir()));assert.ok(path.basename(work).startsWith('LocalMD-block-atlas-'))
  await rm(work,{recursive:true,force:true,maxRetries:4})
}
