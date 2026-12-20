import {verifyLiteralHtml} from './verify-literal-html.mjs'
import {verifyPopoverPlacement} from './verify-popover-placement.mjs'
// Run after npm run build. This fixture exercises only the production sandbox.
// The server and filesystem adapters are deliberately replaced by a MessagePort peer.
import { verifyCodeRules } from './verify-code.mjs'
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

const outDir = resolve(process.env.LOCALMD_EDITOR_OUT_DIR || 'dist/web')
const shotDir=process.env.LOCALMD_EDITOR_SCREENSHOT_DIR
if(shotDir)await mkdir(shotDir,{recursive:true})
const html = await readFile(resolve(outDir, 'editor.html'), 'utf8')
const hash = await readFile(resolve(outDir, 'editor.sha256'), 'utf8')
const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1]
assert.ok(script)
assert.equal(hash,'sha256-' + createHash('sha256').update(script).digest('base64'))
assert.doesNotMatch(script, /www\.plantuml\.com\/plantuml|unpkg\.com\/vditor@/)
const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true})
try {
  const page = await browser.newPage({viewport:{width:1250,height:840}})
  const errors = []
  page.setDefaultTimeout(10000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text().slice(0,200)) })
  const origin = 'http://127.0.0.1:17680'
  await page.route('**/*', route => {
    switch (route.request().url()) {
      case origin + '/': return route.fulfill({contentType:'text/html', body:'<!doctype html><body></body>'})
      case origin + '/editor.html': return route.fulfill({contentType:'text/html; charset=utf-8', body:html})
      default: errors.push(route.request().url()); return route.abort()
    }
  })
  await page.addInitScript(() => {
    const revoke=URL.revokeObjectURL.bind(URL)
    window.__releasedLocalMDURLs=[]
    URL.revokeObjectURL=url=>{window.__releasedLocalMDURLs.push(url);revoke(url)}
  })
  await page.goto(origin)
  await page.evaluate(() => {
    const frame = document.createElement('iframe')
    frame.setAttribute('sandbox','allow-scripts')
    frame.style.cssText = 'width:1100px;height:700px'
    frame.src = '/editor.html'
    window.messages = []
    const {port1,port2} = new MessageChannel()
    window.postState = state => port1.postMessage({type:'state',...state})
    window.postAppearance = ap => port1.postMessage({type:'appearance',...ap})
    port1.onmessage = async ({data}) => {
      window.messages.push(data)
      if (data.type !== 'resource') return
      const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),c=>c.charCodeAt(0))
      if(data.kind==='image' && data.input==='../images/local.png') {
        const tile=document.createElement('canvas');tile.width=144;tile.height=90
        const ctx=tile.getContext('2d');ctx.fillStyle='#758c80';ctx.fillRect(0,0,tile.width,tile.height)
        const result=await new Promise(resolve=>tile.toBlob(resolve,'image/png'))
        port1.postMessage({type:'reply',id:data.id,result});return
      }
      const result = data.kind === 'upload' ? '../images/test.png' : new Blob([bytes],{type:'image/png'})
      port1.postMessage({type:'reply',id:data.id,result})
    }
    frame.onload = () => frame.contentWindow.postMessage({type:'connect',challenge:'verify'},'*',[port2])
    document.body.append(frame)
  })
  await page.waitForFunction(() => window.messages.some(m => m.challenge === 'verify'))
  const editor = page.frameLocator('iframe')
  const state = async (mode,value,readOnly=false) => {
    await page.evaluate(data => { window.messages=[];window.postState(data) }, {mode,value,readOnly})
    await page.waitForFunction(() => window.messages.some(m => m.type === 'ready'))
  }
  const original = '# 测试\n\n段落\n\n| 标题 | 示例 |\n| --- | --- |\n| A | B |'
  await state('wysiwyg',original)
  assert.equal(await editor.locator('#guard').isVisible(), false)

  // The iframe top edge will clip an upstream north-facing tooltip. Test the
  // real hover geometry rather than just checking the toolbar button label.
  await page.evaluate(()=>window.postAppearance({theme:'light',toolbar:'full'}))
  const frameElement = page.locator('iframe')
  for (const width of [1100, 510]) {
    await frameElement.evaluate((el, width) => { el.style.width = width + 'px' }, width)
    for (const action of ['undo', 'headings', 'bold', ...(width > 520 ? ['line'] : [])]) {
      const button = editor.locator('.vditor-toolbar__item > [data-type="' + action + '"]')
      await button.hover()
      await button.evaluate(async el => {
        await Promise.all(el.getAnimations({subtree:true}).map(anim => anim.finished.catch(() => {})))
      })
      const tip = await button.evaluate(el => {
        const style = getComputedStyle(el, '::after')
        const icon = el.getBoundingClientRect()
        const translatedX = style.transform === 'none' ? 0 : new DOMMatrixReadOnly(style.transform).m41
        const width = parseFloat(style.width) + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        const height = parseFloat(style.height) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)
        const x = icon.left + parseFloat(style.left) + translatedX
        const y = icon.top + parseFloat(style.top) + parseFloat(style.marginTop)
        return { content:style.content, label:el.getAttribute('aria-label'), opacity:Number(style.opacity),
          x,y,width,height, iconBottom:icon.bottom, vw:innerWidth, vh:innerHeight }
      })
      assert.ok(tip.label && tip.content.includes(tip.label), action + ' tooltip label')
      assert.ok(tip.opacity > 0.95 && tip.width > 0 && tip.height > 0, action + ' tooltip visible')
      assert.ok(tip.y >= tip.iconBottom && tip.y + tip.height <= tip.vh &&
        tip.x >= -1 && tip.x + tip.width <= tip.vw + 1, action + ' tooltip clipped: ' + JSON.stringify(tip))
    }
  }
  await frameElement.evaluate(el => { el.style.width = '1100px' })
  await page.mouse.move(1240, 830)
  await editor.locator('h1:visible').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type('123')
  await page.keyboard.press('Control+s')
  await page.waitForFunction(() => window.messages.some(m => m.type === 'save'))
  assert.equal(await page.evaluate(() => window.messages.filter(m=>m.type==='change').at(-1).value),original.replace('测试','测试123'))
  await state('ir')
  await state('sv')
  assert.equal(await editor.locator('textarea.vditor-sv').inputValue(),original.replace('测试','测试123'))
  const code = String.fromCharCode(96).repeat(3)
  const diagram = '![图](../images/local.png)\n\n' + code + 'plantuml\nA -> B\n' + code + '\n'
  for (const mode of ['wysiwyg','ir','sv']) {
    await state(mode,diagram)
    await editor.locator('img[alt="PlantUML 图表"][src^="blob:"]').first().waitFor()
    await editor.locator('img[alt="图"][src^="blob:"]').first().waitFor()
    await state(mode,'# 测试\n\n段落')
    await editor.locator('p:visible,.vditor-sv:visible').first().click()
    await page.keyboard.press('End')
    await editor.locator('input[type=file]').setInputFiles({name:'test.png',mimeType:'image/png',buffer:Buffer.from([1])})
    await page.waitForFunction(() => window.messages.some(m => m.type === 'change' && m.value.includes('![test](../images/test.png)')))
  }
  await state('wysiwyg','<img src="https://example.org/evil" onerror="alert(1)">\n\n![图](https://example.org/abc)\n',true)
  assert.equal(await editor.locator('#editor [onerror], #editor img[src^="http"]').count(),0)
  assert.equal(await editor.locator('.vditor-wysiwyg .vditor-reset').evaluate(e => getComputedStyle(e).opacity),'1')
  assert.equal(await editor.locator('.vditor-wysiwyg .vditor-reset').getAttribute('contenteditable'),'false')
  // Exercise many distinct local resources without navigating the iframe.
  // Visible pictures must stay alive; obsolete previews must release their bytes.
  const galleries = Array.from({length: 70}, (_, i) => '![资源 '+i+'](image-'+i+'.png)').join('\n\n')
  await state('wysiwyg', galleries)
  await editor.locator('img[alt="资源 69"][src^="blob:"]').first().waitFor()
  const originalUrl = await editor.locator('img[alt="资源 0"][src^="blob:"]').first().getAttribute('src')
  assert.ok(originalUrl)
  await state('wysiwyg', '# 无图片')
  const owner = page.frames().find(frame => frame.url().endsWith('/editor.html'))
  assert.ok(owner)
  await owner.waitForFunction(url => window.__releasedLocalMDURLs.includes(url), originalUrl)
  assert.equal(await owner.evaluate(url => window.__releasedLocalMDURLs.includes(url), originalUrl),true,'已离开预览的早期本地图像应在超过缓存上限时释放')

  // The composition event order is synthetic; the native Japanese/Chinese IME
  // remains a manual Windows check. Exercise parent messages arriving mid-IME.
  await state('sv', '# 原缓冲\n')
  const compositionArea = editor.locator('textarea.vditor-sv')
  await compositionArea.dispatchEvent('compositionstart', {data:''})
  await page.waitForFunction(() => window.messages.some(m => m.type === 'composing' && m.active))
  await page.evaluate(() => {
    window.postState({mode:'sv', readOnly:false, value:'# 来自磁盘的新版本\n'})
    window.postState({mode:'sv', readOnly:true})
  })
  // Synchronize on the same ordered MessagePort before ending composition.
  await compositionArea.dispatchEvent('compositionend', {data:''})
  await page.waitForFunction(() => window.messages.some(m => m.type === 'composing' && !m.active))
  for (let i=0; i<30 && await compositionArea.inputValue() !== '# 来自磁盘的新版本\n'; i++) {
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(await compositionArea.inputValue(), '# 来自磁盘的新版本\n', '后续权限消息不应吞掉明确发送的正文')
  assert.equal(await compositionArea.evaluate(el => el.readOnly), true)


  const rich = '# 数学与代码\n\n行内 $x^2$。\n\n$$\n\\frac{1}{2}\n$$\n\n'+code+'javascript\nconst answer = 42;\n'+code+'\n'
  for (const previewMode of ['wysiwyg','ir','sv']) {
    await state(previewMode, rich)
    await editor.locator('code.language-javascript .hljs-keyword').first().waitFor({state:'attached'})
    assert.equal(await editor.locator('code.language-javascript .hljs-keyword').first().textContent(), 'const')
    await editor.locator('math mfrac').first().waitFor({state:'attached'})
    await editor.locator('math msup').first().waitFor({state:'attached'})
    assert.equal(await editor.locator('math').first().evaluate(el => el.namespaceURI),'http://www.w3.org/1998/Math/MathML')
    assert.equal(await page.evaluate(() => window.messages.some(m => m.type === 'change')), false)
  }
  assert.equal(await editor.locator('textarea.vditor-sv').inputValue(), rich)


  // Edit outside the rendered nodes, and ensure MathML/coloring are never
  // serialized, including after switching away from the rich editor.
  await state('wysiwyg', rich)
  await editor.locator('math mfrac').first().waitFor({state:'attached'})
  assert.doesNotMatch(await editor.locator('math').first().textContent() || '', /x\^2/)
  await editor.locator('h1:visible').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' R')
  const changed = rich.replace('# 数学与代码', '# 数学与代码 R')
  // The editor emits changes per keystroke. Wait for the completed two-key
  // edit, not the first space's message, before checking the final payload.
  await page.waitForFunction(value => window.messages.filter(m=>m.type==='change').at(-1)?.value === value, changed)
  assert.equal(await page.evaluate(() => window.messages.filter(m=>m.type==='change').at(-1).value), changed)
  await state('ir')
  await state('sv')
  assert.equal(await editor.locator('textarea.vditor-sv').inputValue(), changed)

  const many='# 大纲示例\n\n'+Array.from({length:14},(_,i)=>'## '+(i===6||i===13?'重复标题':'章节 '+i)+'\n\n'+('用于测试滚动的正文。'.repeat(16))+'\n\n').join('')+code+'md\n# 代码行不是标题\n'+code+'\n'
  for(const m of ['wysiwyg','ir','sv']){
    await state(m,many)
    await page.evaluate(()=>window.postAppearance({theme:'dark',toolbar:'compact',outlineOpen:true,canSearch:true}))
    await owner.waitForFunction(()=>document.documentElement.dataset.theme==='dark')
    const area=editor.locator('#lmd-outline')
    await area.locator('nav button').nth(14).waitFor()
    assert.equal(await area.locator('nav button').count(),15)
    assert.equal(await area.locator('nav button').filter({hasText:'重复标题'}).count(),2)
    await area.locator('nav button').last().click()
    await owner.waitForFunction(()=>document.querySelector('#lmd-outline nav button:last-child')?.getAttribute('aria-current')==='location')
    assert.equal(await editor.locator('.vditor-toolbar__item > [data-type="table"]').isVisible(), false)
    await editor.locator('.lmd-more-tools').click()
    assert.equal(await editor.locator('.vditor-toolbar__item > [data-type="table"]').isVisible(), true)
    await editor.locator('.lmd-more-tools').click()
    await page.evaluate(()=>window.postAppearance({theme:'light',toolbar:'hidden',fullWidth:true,canSearch:true}))
    await owner.waitForFunction(()=>document.documentElement.dataset.width==='full')
    assert.equal(await editor.locator('.vditor-toolbar').isVisible(),false)
    assert.equal(await area.isVisible(), false)
    assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false)
    await editor.locator('body').press('Control+k')
    await page.waitForFunction(()=>window.messages.some(m=>m.type==='search'))
    if(m==='sv')assert.equal(await editor.locator('textarea.vditor-sv').inputValue(),many)
  }
  // On a document switch the preview is asynchronous. The old 15 headings
  // must be gone as soon as the replacement editor is ready, not one timer later.
  await page.evaluate(()=>window.postAppearance({outlineOpen:true,toolbar:'hidden'}))
  await editor.locator('#lmd-outline nav button').nth(14).waitFor()
  await state('sv','A document with no headings.\n')
  assert.equal(await editor.locator('#lmd-outline nav button').count(),0,'a fresh document must not expose stale outline actions')
  await editor.locator('#lmd-outline nav').getByText('此文档没有标题',{exact:true}).waitFor()
  await state('sv',diagram,true)
  const clickable=editor.locator('.vditor-preview img[alt="图"][src^="blob:"]').first()
  await clickable.click()
  await editor.locator('#lmd-zoom[open]').waitFor()
  await editor.locator('#lmd-zoom button').filter({hasText:'原始大小'}).click()
  assert.equal(await editor.locator('#lmd-zoom .actual img').count(),1)
  await page.keyboard.press('Escape')
  assert.equal(await editor.locator('#lmd-zoom').isVisible(),false)
  assert.equal(await editor.locator('textarea.vditor-sv').inputValue(),diagram)

  if(process.env.LOCALMD_EDITOR_CAPTURE_LEGACY){
    await state('wysiwyg','# 标题属性复现\n\n段落',false)
    await page.evaluate(()=>window.postAppearance({theme:'light',toolbar:'full'}))
    await editor.locator('.vditor-wysiwyg h1').click()
    const legacy=editor.locator('.vditor-wysiwyg .vditor-panel--none input[placeholder^="ID"]').first()
    await legacy.waitFor()
    assert.match(await legacy.getAttribute('placeholder'),/^ID<.*>$/)
    const label=await legacy.evaluate(el=>getComputedStyle(el.parentElement,'::before').content)
    assert.ok(label.includes(await legacy.getAttribute('placeholder')),'visible label repeats placeholder')
    if(shotDir)await frameElement.screenshot({path:resolve(shotDir,'editor-heading-id-before.png')})
    console.log('Reproduced heading-ID duplication in legacy editor.')
    process.exitCode=0
  }else {
    const popupDoc='## 格式示例\n\n单独段落\n\n| 名称 | 数量 |\n| --- | --- |\n| 蓝色 | 2 |\n\n![长图片标题用于检验按钮不会被挤出预览栏](../images/local.png)'
  const within=async (locator,name) => {
    await locator.waitFor()
    const b=await locator.evaluate(el=>{
      const {left,top,right,bottom,width,height}=el.getBoundingClientRect()
      return {left,top,right,bottom,width,height,viewW:innerWidth,viewH:innerHeight}
    })
    assert.ok(b.width>0 && b.height>0 && b.left>=-1 && b.top>=-1 && b.right<=b.viewW+1 && b.bottom<=b.viewH+1,
      name+' should fit the frame: '+JSON.stringify(b))
  }
  for(const [width,theme] of [[1100,'light'],[390,'dark']]){
    await frameElement.evaluate((el,width)=>{el.style.width=width+'px';el.style.height='600px'},width)
    await state('wysiwyg',popupDoc+'\n\n窗口 '+width,false)
    await page.evaluate(theme=>window.postAppearance({theme,toolbar:'full'}),theme)
    const body=editor.locator('.vditor-wysiwyg > .vditor-reset')
    const heads=editor.locator('.vditor-toolbar__item > button[data-type=headings]')
    const menu=heads.locator('xpath=following-sibling::div')
    await body.locator('p').filter({hasText:'单独段落'}).click()
    await heads.click()
    await within(menu,'heading dropdown')
    assert.equal(await menu.locator('button[data-tag]').count(),6)
    if(shotDir)await frameElement.screenshot({path:resolve(shotDir,'editor-headings-'+theme+'.png')})
    // The menu may cover the paragraph used to place the caret on narrow
    // windows. Click an actual later paragraph below the dropdown instead.
    await body.locator('p').filter({hasText:'窗口 '+width}).click()
    assert.equal(await menu.isVisible(),false)
    await heads.click()
    const h2Choice=menu.locator('button[data-tag=h2]')
    assert.equal(await h2Choice.getAttribute('aria-label'),'二级标题')
    assert.ok((await h2Choice.locator('kbd').textContent()).includes('2'))
    await h2Choice.focus()
    await page.keyboard.press('Escape')
    assert.equal(await menu.isVisible(),false)
    assert.equal(await heads.evaluate(el=>el===document.activeElement),true)
    const tableCell=body.locator('td').first()
    await tableCell.click()
    const tablePanel=editor.locator('.vditor-panel--none').filter({has:editor.locator('[data-type=deleteColumn]')})
    await within(tablePanel,'table formatting')
    await within(tablePanel.locator('[data-type=deleteColumn]'),'delete column')
    const dimensions=tablePanel.locator('input[type=number]')
    assert.equal(await dimensions.count(),2)
    await within(dimensions.first(),'table rows')
    await within(dimensions.last(),'table columns')
    const group=tablePanel.locator('.lmd-table-dimensions')
    await within(group,'table dimensions as a group')
    assert.equal(await group.locator('input[type=number]').count(),2)
    assert.equal(await tablePanel.evaluate(el=>[...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()==='x')),false)
    const sizes=await dimensions.evaluateAll(inputs=>inputs.map(input=>{const r=input.getBoundingClientRect();return [r.width,r.height,r.y]}))
    assert.deepEqual(sizes[0],sizes[1],'row and column inputs should have equal width, height and alignment')
    assert.equal(await tablePanel.getByRole('spinbutton',{name:'行数'}).count(),1)
    assert.equal(await tablePanel.getByRole('spinbutton',{name:'列数'}).count(),1)
    if(shotDir)await frameElement.screenshot({path:resolve(shotDir,'editor-table-'+theme+'.png')})
    await body.locator('img[src^="blob:"]').first().click()
    const fields=editor.locator('.vditor-panel--none').filter({has:editor.locator('[data-lmd-field="图片路径"]')})
    await within(fields,'image properties')
    assert.equal(await fields.locator('input').count(),3)
    const path=fields.locator('[data-lmd-field="图片路径"] input')
    assert.equal(await path.inputValue(),'../images/local.png')
    assert.equal(await fields.locator('span[data-lmd-field="图片路径"]').evaluate(el=>getComputedStyle(el,'::before').content),'"图片路径"')
    assert.equal(await path.getAttribute('aria-label'),'图片路径')
    assert.equal(await path.getAttribute('placeholder'),'例如：images/photo.png')
    await within(path,'image path')
    await within(fields.locator('[data-type=remove]'),'remove image')
    if(shotDir)await frameElement.screenshot({path:resolve(shotDir,'editor-image-properties-'+theme+'.png')})
    await body.locator('img[src^="blob:"]').first().dblclick()
    await within(editor.locator('#lmd-zoom[open]'),'image preview')
    await within(editor.locator('#lmd-zoom button[aria-label="关闭图片预览"]'),'image close')
    if(shotDir)await frameElement.screenshot({path:resolve(shotDir,'editor-image-preview-'+theme+'.png')})
    await page.keyboard.press('Escape')
    assert.equal(await editor.locator('#lmd-zoom').isVisible(),false)
    await page.evaluate(()=>window.postAppearance({toolbar:'full',outlineOpen:true}))
    await within(editor.locator('#lmd-outline'),'document outline')
    if(shotDir)await frameElement.screenshot({path:resolve(shotDir,'editor-outline-'+theme+'.png')})
    await editor.locator('#lmd-outline nav button').first().focus()
    await page.keyboard.press('Escape')
    assert.equal(await editor.locator('#lmd-outline').isVisible(),false)
    assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false,'popup interactions must not modify Markdown')
  }
  const headingFixture='# 标题属性复现\n\n段落'
  for(const [width,theme] of [[1100,'light'],[390,'dark']]){
    await frameElement.evaluate((el,width)=>{el.style.width=width+'px';el.style.height='700px'},width)
    await state('wysiwyg',headingFixture+(width===390?'\n\n窄屏':''),false)
    await page.evaluate(theme=>window.postAppearance({theme,toolbar:'full'}),theme)
    const h=editor.locator('.vditor-wysiwyg h1')
    await h.click()
    const panel=editor.locator('.vditor-panel--none[data-lmd-title="标题属性"]')
    await within(panel,'heading property panel')
    const field=panel.getByRole('textbox',{name:'标题锚点'})
    assert.equal(await field.inputValue(),'')
    assert.equal(await field.getAttribute('placeholder'),'例如：overview')
    assert.equal(await panel.locator('[data-lmd-field]').getAttribute('data-lmd-shortcut'),'Alt+Enter')
    assert.doesNotMatch(await field.getAttribute('aria-label')||'',/[<>]/)
    if(shotDir)await frameElement.screenshot({path:resolve(shotDir,'editor-heading-id-after-'+theme+'.png')})
    await field.fill('overview')
    assert.equal(await h.getAttribute('data-id'),'overview')
    await page.keyboard.press('Escape')
    assert.equal(await h.evaluate(el=>el.parentElement===document.activeElement),true,'Esc returns focus to the editor')
  }
  // The syntax adapter must not expose writable property controls on read-only docs.
  await state('wysiwyg',headingFixture+'\n\n只读',true)
  await editor.locator('.vditor-wysiwyg h1').click()
  assert.equal(await editor.locator('.vditor-panel--none[data-lmd-title="标题属性"]').count(),0)
  await frameElement.evaluate(el=>{el.style.width='1100px'})
  const linkSource='链接属性演示：[本页锚点](#overview "查看说明")。\n\n'
  const codeSource=code+'javascript\nconst answer = 42;\n'+code+'\n'
  await state('wysiwyg', linkSource+codeSource,false)
  const activeLink=editor.locator('.vditor-wysiwyg a[href="#overview"]')
  await activeLink.click()
  await page.keyboard.press('ArrowRight')
  const linkProperties=editor.locator('.vditor-panel--none[data-lmd-title="链接属性"]')
  await within(linkProperties,'link properties')
  assert.equal(await linkProperties.getByRole('textbox',{name:'显示文字'}).inputValue(),'本页锚点')
  assert.equal(await linkProperties.getByRole('textbox',{name:'链接地址'}).inputValue(),'#overview')
  assert.equal(await linkProperties.getByRole('textbox',{name:'悬停说明（可选）'}).inputValue(),'查看说明')
  if(shotDir)await frameElement.screenshot({path:resolve(shotDir,'editor-link-properties.png')})
  await editor.locator('.vditor-wysiwyg__preview code.language-javascript').click()
  const codeProperties=editor.locator('.vditor-panel--none[data-lmd-title="代码块设置"]')
  await within(codeProperties,'code block properties')
  const language=codeProperties.getByRole('button',{name:'代码语言',exact:true})
  assert.equal((await language.textContent()).trim(),'JavaScript')
  await language.click()
  assert.ok(await codeProperties.getByRole('option',{name:'C',exact:true}).count())
  await codeProperties.getByRole('combobox',{name:'搜索代码语言'}).press('Escape')
  if(shotDir)await frameElement.screenshot({path:resolve(shotDir,'editor-code-properties.png')})
  // Click and read popovers never count as Markdown edits.
  assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false)
  // Vditor exposes heading format choices in all three edit modes.
  for(const m of ['ir','sv']){
    await state(m,headingFixture+'\n\n'+m,false)
    const heads=editor.locator('.vditor-toolbar__item > button[data-type=headings]')
    await editor.locator(m==='ir'?'.vditor-ir p:last-of-type':'textarea.vditor-sv').click()
    await heads.click()
    const menu=heads.locator('xpath=following-sibling::div')
    await within(menu,'heading dropdown '+m)
    assert.ok(await menu.getByRole('menuitem',{name:'一级标题'}).isVisible())
    await menu.getByRole('menuitem',{name:'一级标题'}).focus()
    await page.keyboard.press('Escape')
    assert.equal(await menu.isVisible(),false)
  }
  }
  // IR's deliberate pending undo snapshot must not take focus back from the
  // menu. The authored edit must still be available as one undo action.
  await state('ir','# 测试键盘\n\n等待快照的正文\n',false)
  const delayProse=editor.locator('.vditor-ir>.vditor-reset p').getByText('等待快照的正文',{exact:true})
  await delayProse.click()
  await page.keyboard.press('End')
  // Allow the initial 90ms undo snapshot, not the next edited snapshot.
  await page.waitForTimeout(140)
  await page.keyboard.press('X')
  const delayedHeading=editor.getByRole('button',{name:'标题',exact:true})
  await delayedHeading.press('Space')
  const delayedMenu=editor.getByRole('menu',{name:'标题级别',exact:true})
  const delayedFirst=delayedMenu.getByRole('menuitem',{name:'一级标题',exact:true})
  await delayedFirst.waitFor()
  await page.waitForFunction(()=>window.messages.some(m=>m.type==='change'&&m.value.includes('等待快照的正文X')))
  assert.ok(await delayedFirst.evaluate(e=>document.activeElement===e),'debounced undo does not steal menu focus')
  await page.keyboard.press('Escape')
  assert.ok(await delayedHeading.evaluate(e=>document.activeElement===e))
  await editor.locator('.vditor-ir p').getByText('等待快照的正文X',{exact:true}).click()
  await page.keyboard.press('Control+z')
  await delayProse.waitFor()
  // A lease can switch while focus is in an opened keyboard toolbar menu.
  // That transient menu must dismiss without applying a stale heading.
  await state('wysiwyg','# 保持不变\n\n接管前的正文。\n',false)
  await editor.locator('.vditor-wysiwyg .vditor-reset p').getByText('接管前的正文。',{exact:true}).click()
  const unlockedHeading=editor.getByRole('button',{name:'标题',exact:true})
  await unlockedHeading.press('Space')
  const leaseMenu=editor.getByRole('menu',{name:'标题级别',exact:true})
  await leaseMenu.waitFor()
  const staleOption=leaseMenu.getByRole('menuitem',{name:'一级标题',exact:true})
  assert.ok(await staleOption.evaluate(el=>document.activeElement===el))
  await page.evaluate(()=>window.postState({mode:'wysiwyg',readOnly:true}))
  await editor.locator('#editor.locked').waitFor()
  await leaseMenu.waitFor({state:'hidden'})
  await page.keyboard.press('Enter')
  assert.ok(await editor.locator('.vditor-wysiwyg p').getByText('接管前的正文。',{exact:true}).isVisible())
  assert.equal(await page.evaluate(()=>window.messages.some(m=>m.type==='change')),false)
  await state('wysiwyg','| a | b |\n| --- | --- |\n| 1 | 2 |\n',false)
  const resizeTable=editor.locator('.vditor-wysiwyg table')
  await resizeTable.locator('td').first().click()
  const resizeControls=editor.locator('.lmd-table-dimensions')
  await resizeControls.getByRole('spinbutton',{name:'行数'}).fill('3')
  await resizeTable.locator('tr').nth(2).waitFor()
  assert.equal(await resizeTable.locator('tr').count(),3)
  await resizeTable.locator('td').first().click()
  await resizeControls.getByRole('spinbutton',{name:'列数'}).fill('3')
  await resizeTable.locator('th').nth(2).waitFor()
  assert.equal(await resizeTable.locator('th').count(),3)
  await verifyCodeRules(page,editor,state)
  await verifyLiteralHtml(page,editor,state)
  await verifyPopoverPlacement(page,editor,state,shotDir)
  assert.deepEqual(errors,[])
  console.log('Editor sandbox passed: hash, editing, Ctrl+S, modes, table fidelity, diagrams, images, uploads, read-only and remote blocking.')
} finally {
  await browser.close()
}
