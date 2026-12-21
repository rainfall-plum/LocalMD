// Exercises the real compiled editor.html in the same opaque iframe/message channel
// as the application. No network, owner credentials, or real notes are used.
// Optional evidence: LOCALMD_VISUAL_OUT. An explicitly named previous build
// (LOCALMD_EDITOR_OUT_DIR) may be recorded with --baseline, never reported as a pass.
import assert from 'node:assert/strict'
import { readFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { chromium } from 'playwright'

const mixedLevels=['Python','localmd.yaml','npm run build','x86_64','hello.ts','日常']
const mixedTail=' 同时核对西文标识与中文说明：正文跨行后仍然看得出哪些内容是强调、可跳转内容、取消内容或代码。 After wrapping, each style should remain clear in a mixed heading.'
const mixedHeadings=mixedLevels.map((word,i)=>
  '#'.repeat(i+1)+' 混排 H'+(i+1)+' '+inline(word)+' · **加粗 '+inline('bold-v2')+'** · *斜体 '+inline('italic-v2')+'* · [站内链接 '+inline('guide-v2')+'](#layout-anchor) · ~~删去旧稿 '+inline('old-v1')+'~~'+mixedTail
)
const fixture = [
  ...mixedHeadings,
  '# 长标题 ' + inline('Version_0123456789'.repeat(8)) + ' 之后的内容',
  '正文 '+inline('LocalMD')+'、*斜体 '+inline('word')+'*、[链接 '+inline('docs')+'](#例)。',
  '- 列表 '+inline('item')+'\n- [ ] 任务 '+inline('todo'),
  '1. 顺序 '+inline('index'),
  '> 引用 '+inline('quote'),
  '| 列 | 用法 |\n| --- | --- |\n| A | '+inline('table')+' |',
  '- '+inline('lmd:toggle')+' 折叠 '+inline('fold')+'\n  - '+inline('lmd:toggle')+' 嵌套\n    - '+inline('nested'),
  '---',
  String.fromCharCode(96).repeat(3)+'javascript\n// sorted\nconst answer = 42;\n'+String.fromCharCode(96).repeat(3)
].join('\n\n')+'\n'
function inline(s){return String.fromCharCode(96)+s+String.fromCharCode(96)}
const origin='http://127.0.0.1:17680'
const file=path.join(process.env.LOCALMD_EDITOR_OUT_DIR || 'dist/web','editor.html')
const out=process.env.LOCALMD_VISUAL_OUT, baseline=process.argv.includes('--baseline')
if (baseline && (!out || !process.env.LOCALMD_EDITOR_OUT_DIR)) throw Error('Baseline requires explicit input and evidence directories')
const html=await readFile(file,'utf8'), metrics=[],errors=[]
const browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
function sample(root){
  const text=el=>el.textContent.replace(/\u200b/g,'')
  const rects=el=>[...el.getClientRects()].filter(r=>r.height>0&&r.width>0)
  const visible=el=>el.checkVisibility()&&rects(el).length>0
  const sizeOf=el=>({size:getComputedStyle(el).fontSize,weight:Number(getComputedStyle(el).fontWeight)})
  const sizes=[...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].slice(0,6).map(h=>{
    const hs=getComputedStyle(h),bounds=h.getBoundingClientRect()
    // IR keeps zero-size editing scaffolding and authored punctuation in the DOM.
    // Compare the painted prose and code glyphs, not Range rectangles of entire
    // wrapper boxes or the intentionally separate raw-markup controls.
    const walker=document.createTreeWalker(h,NodeFilter.SHOW_TEXT),painted=[]
    const range=document.createRange()
    for(let n=walker.nextNode();n;n=walker.nextNode()){
      const el=n.parentElement
      if(!n.textContent.trim()||el.closest('.vditor-ir__marker')||!el.checkVisibility({visibilityProperty:true}))continue
      // A Range spanning trailing collapsible whitespace can extend past its
      // line visually; only painted, non-whitespace character runs count.
      for(const word of n.textContent.matchAll(/\S+/gu)){
        range.setStart(n,word.index);range.setEnd(n,word.index+word[0].length)
        painted.push(...[...range.getClientRects()].filter(r=>r.width>0&&r.height>0))
      }
    }
    // Rect tops differ for bold/italic/monospace glyphs on the same line. Use a
    // whole-line threshold instead of counting CSS box fragments as wrapped lines.
    const tops=painted.map(r=>r.top).sort((a,b)=>a-b)
    const lines=tops.reduce((kept,y)=>{if(!kept.length||y-kept.at(-1)>parseFloat(hs.lineHeight)*.65)kept.push(y);return kept},[])
    const find=(selector,word)=>[...h.querySelectorAll(selector)].find(e=>visible(e)&&text(e).includes(word))
    const bold=find('strong,b','加粗'),italic=find('em,i','斜体')
    const strike=find('s,del,strike','删去旧稿')
    const link=find('a,[data-type="a"],[data-type="link"]','站内链接')
    const codes=[...h.querySelectorAll('code')].filter(visible).map(code=>{
      const cs=getComputedStyle(code)
      return {text:text(code),code:cs.fontSize,codeLeading:cs.lineHeight,color:cs.color,bg:cs.backgroundColor,baseline:cs.verticalAlign,font:cs.fontFamily,
        weight:Number(cs.fontWeight),contains:['bold','italic','link','strike'].filter((_,i)=>[bold,italic,link,strike][i]?.contains(code))}
    })
    return {level:h.tagName,heading:hs.fontSize,leading:hs.lineHeight,headingWeight:Number(hs.fontWeight),codes,lines:lines.length,
      paintedOverflow:Math.max(0,...painted.flatMap(r=>[r.right-bounds.right,bounds.left-r.left])),
      hasChineseTail:text(h).includes('中文说明'),hasEnglishTail:text(h).includes('After wrapping'),
      style:{
        bold:bold?{tag:bold.tagName,...sizeOf(bold)}:null,
        italic:italic?{tag:italic.tagName,style:getComputedStyle(italic).fontStyle}:null,
        link:link?{tag:link.tagName,paintedLabel:link.matches('a')||[...link.querySelectorAll('.vditor-ir__link')].some(visible),href:link.getAttribute('href') ?? link.getAttribute('data-href') ?? text(link.querySelector('.vditor-ir__marker--link')??link)}:null,
        strike:strike?{tag:strike.tagName,decoration:getComputedStyle(strike).textDecorationLine}:null,
      },
    }
  })
  const bodyInline=[...root.querySelectorAll('code')].filter(e=>!e.closest('pre:not(.vditor-reset),[data-lmd-fold-token]')&&e.checkVisibility())
  const code=[...root.querySelectorAll('pre > code.hljs')].find(e=>e.parentElement.getBoundingClientRect().height>0 && e.textContent.includes('answer'))
  const tint=code && [...code.querySelectorAll('[data-lmd-tone]')].map(e=>getComputedStyle(e).color)
  return {sizes,body:bodyInline.map(e=>({text:e.textContent,color:getComputedStyle(e).color})),tint:[...new Set(tint)],
    codePadding:code?getComputedStyle(code).padding:null,scroll:root.scrollWidth-root.clientWidth}
}
// The editor and real visitor App use the same paint checks. A visible style
// marker and a child code token, not merely the source characters, prove nesting.
function assertMixed(data,theme,id){
  assert.equal(data.sizes.length,6,id)
  for(const [i,h] of data.sizes.entries()){
    const at=id+' H'+(i+1)
    assert.equal(h.level,'H'+(i+1),at)
    assert.ok(h.hasChineseTail&&h.hasEnglishTail&&h.lines>=2,at+' bilingual heading must wrap: '+JSON.stringify(h))
    assert.ok(h.paintedOverflow<=2,at+' heading text outside its content box: '+h.paintedOverflow)
    assert.ok(h.style.bold?.weight>=600,at+' bold: '+JSON.stringify(h.style))
    assert.match(h.style.italic?.style??'',/italic|oblique/,at+' italic')
    assert.ok(h.style.link?.paintedLabel,at+' missing painted link label')
    assert.equal(h.style.link?.href,'#layout-anchor',at+' rendered link target: '+JSON.stringify(h.style))
    assert.match(h.style.strike?.decoration??'',/line-through/,at+' strikethrough')
    assert.deepEqual(h.codes.map(c=>c.text),[mixedLevels[i],'bold-v2','italic-v2','guide-v2','old-v1'],at+' visible code tokens')
    assert.deepEqual(h.codes.map(c=>c.contains),[[],['bold'],['italic'],['link'],['strike']],at+' nested code structure')
    for(const c of h.codes){
      assert.equal(c.code,h.heading,at+' code size '+c.text)
      assert.equal(c.codeLeading,h.leading,at+' code line height '+c.text)
      assert.equal(c.baseline,'baseline',at+' code baseline '+c.text)
      assert.match(c.font,/mono|Consolas/i,at+' code font '+c.text)
      assert.equal(c.color,theme==='light'?'rgb(173, 61, 69)':'rgb(244, 163, 165)',at+' code color '+c.text)
      assert.ok(contrast(c.color,c.bg)>=4.5,at+' insufficient code contrast '+c.text)
    }
    assert.equal(h.codes[1].weight,h.style.bold.weight,at+' add code without losing enclosing bold')
  }
}
// The public visitor is a separate App: smoke-test its actual router/reader and
// disclosure controls, not just the same iframe in an owner-style harness.
async function checkVisitor(browser, fixture, web, out){
  const built=name=>import(pathToFileURL(path.join(web,'..','server',name+'.js')).href)
  const [{loadConfig},{Storage},{LanPolicy},{createVisitorRoutes}]=await Promise.all(['config','storage','lan-policy','lan-server'].map(built))
  const dir=await mkdtemp(path.join(os.tmpdir(),'LocalMD-markdown-guest-')),notes=path.join(dir,'notes')
  const cfg=path.join(dir,'config.yaml'),shares=path.join(dir,'shares.yaml'),md=path.join(notes,'Markdown 排版.md')
  let store,service
  try{
    await mkdir(notes)
    // JSON is valid YAML; only this ephemeral file is shared.
    await Promise.all([writeFile(md,fixture),writeFile(cfg,JSON.stringify({roots:[{id:'demo',path:notes,access:'read'}],storage:{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')},lan:{sharesFile:shares},plantuml:{enabled:false}})),writeFile(shares,JSON.stringify({version:1,enabled:true,files:[{root:'demo',path:'Markdown 排版.md'}],folders:[],excludeFiles:[]}))])
    store=new Storage(loadConfig(cfg));await store.start()
    service=await createVisitorRoutes({files:store,policy:new LanPolicy(shares),web})
    const url=await service.listen({host:'127.0.0.1',port:0}),faults=[]
    for(const theme of ['light','dark']){
      const ctx=await browser.newContext({viewport:{width:1366,height:768},colorScheme:theme})
      try {
        const p=await ctx.newPage();p.on('pageerror',e=>faults.push(e.message))
        await p.goto(url);await p.locator('a[data-doc-id]').first().click()
        const f=p.frameLocator('iframe'),pane=f.locator('.vditor-preview > .vditor-reset:visible')
        await pane.locator('h6 code').first().waitFor()
        await pane.locator('pre > code.hljs [data-lmd-tone=number]').first().waitFor({state:'attached'})
        const data=await pane.evaluate(sample)
        assertMixed(data,theme,'guest '+theme)
        assert.ok(data.tint.length>=3);assert.ok(data.scroll<=1)
        assert.equal(await f.locator('[contenteditable=true]:visible').count(),0)
        if(out){
          await p.screenshot({path:path.join(out,'1366-'+theme+'-visitor.png'),animations:'disabled'})
          await pane.locator('h6').first().evaluate(e=>e.scrollIntoView({block:'center'}))
          await p.screenshot({path:path.join(out,'1366-'+theme+'-visitor-h6.png'),animations:'disabled'})
        }
        await pane.locator('li[data-lmd-fold]').first().scrollIntoViewIfNeeded()
        const toggle=f.getByRole('button',{name:/折叠：折叠/}).first();await toggle.click()
        const closed=f.getByRole('button',{name:/展开：折叠/}).first();assert.equal(await closed.getAttribute('aria-expanded'),'false')
        await closed.press('ArrowRight');assert.equal(await toggle.getAttribute('aria-expanded'),'true')
      } finally {await ctx.close()}
    }
    assert.deepEqual(faults,[]);assert.equal(await readFile(md,'utf8'),fixture)
    console.log('PASS: real visitor app, both themes, same heading scale, syntax colors, read-only and disclosure controls.')
  } finally {
    try {await service?.close()} finally {try {await store?.close()} finally {await rm(dir,{recursive:true,force:true,maxRetries:3})}}
  }
}
function contrast(a,b){const lum=s=>{const vals=s.match(/\d+/g).slice(0,3).map(n=>+n/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);return vals[0]*.2126+vals[1]*.7152+vals[2]*.0722};const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)}
try {
  if(out)await mkdir(out,{recursive:true})
  const page=await browser.newPage({viewport:{width:1366,height:768}})
  page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',r=>{
    if(r.request().url()===origin+'/')return r.fulfill({contentType:'text/html',body:'<!doctype html><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}</style><body></body>'})
    if(r.request().url()===origin+'/editor.html')return r.fulfill({contentType:'text/html;charset=utf-8',body:html})
    errors.push('external request: '+r.request().url());return r.abort()
  })
  await page.goto(origin)
  await page.evaluate(()=>{
    const f=document.createElement('iframe');f.sandbox='allow-scripts';f.src='/editor.html'
    const {port1,port2}=new MessageChannel();window.visualPort=port1;window.visualReady=0
    port1.onmessage=({data})=>{if(data.type==='hello')window.visualHello=true;if(data.type==='ready')window.visualReady++}
    f.onload=()=>f.contentWindow.postMessage({type:'connect',challenge:'measure'},'*',[port2]);document.body.append(f)
  })
  await page.waitForFunction(()=>window.visualHello)
  const frame=page.frameLocator('iframe'), selector={wysiwyg:'.vditor-wysiwyg > .vditor-reset',ir:'.vditor-ir > .vditor-reset',sv:'.vditor-preview > .vditor-reset'}
  for (const [width,height] of [[1024,768],[1366,768],[1920,1080],[2560,1440]]) {
    await page.setViewportSize({width,height})
    for(const theme of ['light','dark'])for(const view of ['wysiwyg','ir','sv','reading']){
      const mode=view==='reading'?'sv':view,pane=frame.locator(selector[mode])
      // Switching from split to reader re-renders Vditor's existing preview asynchronously.
      const oldHeading=view==='reading'?await pane.locator('h6').first().elementHandle():null
      await page.evaluate(({mode,theme,view,fixture})=>{window.visualReady=0;window.visualPort.postMessage({type:'appearance',theme,toolbar:view==='reading'?'hidden':'compact',reading:view==='reading',fullWidth:false});window.visualPort.postMessage({type:'state',mode,value:fixture,readOnly:view==='reading'})},{mode,theme,view,fixture})
      if(oldHeading){const owner=await oldHeading.ownerFrame();await owner.waitForFunction(el=>!el.isConnected,oldHeading);await oldHeading.dispose()}
      else await page.waitForFunction(()=>window.visualReady>0)
      await pane.locator('h6 code').first().waitFor()
      await pane.evaluate(async el=>{el.closest('.vditor-preview')?.scrollTo(0,0);el.scrollTo(0,0);await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})
      // IR keeps an unpainted source child inside a zero-height marker. Measure the rendered surface.
      await pane.locator('pre > code.hljs [data-lmd-tone=number]').first().waitFor({state:'attached'})
      const m=await pane.evaluate(sample),id=width+'-'+theme+'-'+view;metrics.push({id,...m})
      if(out&&width===1366){
        await page.screenshot({path:path.join(out,id+'.png'),animations:'disabled'})
        if(view==='reading'){
          await pane.locator('h6').first().evaluate(e=>e.scrollIntoView({block:'center'}))
          await page.screenshot({path:path.join(out,id+'-h6.png'),animations:'disabled'})
        }
      }
      const fold=pane.locator('li[data-lmd-fold]').first();await fold.scrollIntoViewIfNeeded()
      const toggle=frame.getByRole('button',{name:/折叠：折叠/}).first();await toggle.waitFor()
      const box=await toggle.boundingBox()
      if(out&&width===1366&&view==='reading')await page.screenshot({path:path.join(out,id+'-blocks.png'),animations:'disabled'})
      if(baseline)continue
      assertMixed(m,theme,id)
      for(const label of ['LocalMD','word','docs','item','todo','index','quote','table','fold','nested'])assert.ok(m.body.some(c=>c.text.replace(/\u200b/g,'')===label),id+' missing inline '+label)
      assert.ok(m.body.every(c=>c.color===m.sizes[0].codes[0].color),id+' inline palette mismatch')
      assert.ok(m.tint.length>=3,id+' lost fenced syntax tokens');assert.equal(m.codePadding,'14px 17px')
      assert.ok(m.scroll<=1,id+' viewport overflow');assert.ok(box.width>=28&&box.height>=28,id+' small disclosure')
      await toggle.click();const closed=frame.getByRole('button',{name:/展开：折叠/}).first();assert.equal(await closed.getAttribute('aria-expanded'),'false')
      await closed.press('ArrowRight');assert.equal(await toggle.getAttribute('aria-expanded'),'true')
      if(mode==='sv')assert.equal(await frame.locator('textarea.vditor-sv').inputValue(),fixture,id+' changed Markdown')
    }
  }
  assert.deepEqual(errors,[])
  if(!baseline && (!process.env.LOCALMD_EDITOR_OUT_DIR || process.env.LOCALMD_GUEST_VISUAL==='1'))await checkVisitor(browser,fixture,path.resolve(path.dirname(file)),out)
  if(out)await writeFile(path.join(out,'metrics.json'),JSON.stringify(metrics,null,2))
  console.log((baseline?'RECORDED baseline: ':'PASS: ')+metrics.length+' viewport/theme/mode combinations in '+browser.version())
} finally {await browser.close()}
