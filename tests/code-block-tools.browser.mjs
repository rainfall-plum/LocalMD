// Code controls in the actual owner app and sandbox; no user files/settings.
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {parse} from 'yaml'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import assert from 'node:assert/strict'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-code-tools-'))
const docs=path.join(dir,'notes'),file=path.join(docs,'code.md')
const tick='\x60\x60\x60',body='printf "alpha"\n  printf "beta"\n'
const original='# Code tools\n\n'+tick+'bash\n'+body+tick+'\n\nMiddle paragraph.\n\n'+tick+'\nSECOND_CODE\n'+tick+'\n\n'+tick+'unknown-language\nTHIRD_CODE\n'+tick+'\n\n`inline code`\n'
const errors=[],checks=[]
let app,browser
try{
  await mkdir(docs);await writeFile(file,original)
  const cfg=parse(await readFile(new URL('../localmd.example.yaml',import.meta.url),'utf8'));cfg.roots=[{id:'fixture',path:docs,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.plantuml.enabled=false
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer();s.once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
  app=await createServer(cfg);await app.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const ctx=await browser.newContext({viewport:{width:1260,height:850}})
  await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:app.origin})
  const page=await ctx.newPage();page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(String(e)))
  const outside=[];await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==app.origin,r=>{outside.push(r.request().url());return r.abort()})
  await page.goto(app.ticket())
  const frame=page.frameLocator('iframe.lmd-editor'),tools=frame.locator('#lmd-code-tools'),copy=tools.locator('button')
  const selection=locator=>locator.evaluate(code=>{
    const s=document.getSelection(),offset=(n,x)=>{if(!n||!code.contains(n))return null;const r=new Range();r.selectNodeContents(code);r.setEnd(n,x);return r.toString().length}
    return {a:offset(s.anchorNode,s.anchorOffset),f:offset(s.focusNode,s.focusOffset),focus:document.activeElement?.className}
  })
  async function readClipboard(){return page.evaluate(()=>navigator.clipboard.readText())}
  async function copyText(expected){
    await tools.waitFor({state:'visible'});await copy.click()
    assert.equal((await copy.innerText()).trim(),'已复制')
    // Windows native clipboard text uses CRLF; only normalize that platform newline.
    const text=await readClipboard()
    assert.equal(process.platform==='win32'?text.replaceAll('\r\n','\n'):text,expected)
  }
  async function checkGeometry(code){
    const c=await code.boundingBox(),t=await tools.boundingBox();assert(c&&t)
    assert.ok(t.x>=c.x-1&&t.x+t.width<=c.x+c.width+1,'copy must remain inside its own block '+JSON.stringify({c,t}))
    assert.ok(t.y>=c.y-1&&t.y+t.height<=c.y+38,'copy must remain above literal first-line content '+JSON.stringify({c,t}))
    assert.ok(await code.evaluate(el=>getComputedStyle(el,'::before').content!=='none'))
  }
  for(const [name,mode] of [['所见即所得','wysiwyg'],['即时渲染','ir']]){
    await page.getByRole('button',{name,exact:true}).click()
    const pane=frame.locator('.vditor-'+mode+' > .vditor-reset')
    const groups=pane.locator('[data-type=code-block]'),group=groups.nth(0)
    const preview=group.locator(':scope > .vditor-'+mode+'__preview > code')
    const live=group.locator(mode==='ir'?':scope > .vditor-ir__marker--pre > code':':scope > .vditor-wysiwyg__pre > code')
    await preview.waitFor()
    await preview.hover();await tools.waitFor();await checkGeometry(preview);await copyText(body);checks.push(mode+' hover copy')
    await preview.locator('.hljs-built_in').first().click();await live.waitFor()
    if(mode==='ir')await group.locator(':scope.vditor-ir__node--expand > .vditor-ir__marker--pre > code').waitFor()
    // Move the pointer away from the fence, without changing the caret.
    await pane.getByText('Middle paragraph.',{exact:true}).hover()
    await copyText(body);await checkGeometry(live);checks.push(mode+' active copy after leaving')
    await page.keyboard.press('End')
    await page.keyboard.insertText('X')
    const now=await live.textContent();assert.notEqual(now,body)
    await page.keyboard.press('Shift+Home')
    const before=await selection(live);assert.ok(before.a>before.f&&before.f!==null,'native backwards selection')
    await copyText(now)
    assert.deepEqual(await selection(live),before,'copy must preserve the anchor, direction, and edit focus')
    checks.push(mode+' current edited text and backwards selection')
    await page.keyboard.press('ArrowRight');await page.keyboard.press('End')
    // Revert with one undo, preserving the ordinary native history owner.
    await page.keyboard.press('Control+z')
    let reverted=false
    for(let t=0;t<20;t++){const value=await live.textContent().catch(()=>null);if(value===body){reverted=true;break}await page.waitForTimeout(100)}
    assert.ok(reverted,'undo after copy')
    if(mode==='wysiwyg'){
      // The existing language selector remains the sole rich-language writer.
      if(await preview.isVisible())await preview.locator('.hljs-built_in').first().click();else await live.click({position:{x:70,y:55}})
      const picker=frame.getByRole('button',{name:'代码语言',exact:true})
      await picker.click()
      const search=frame.getByRole('combobox',{name:'搜索代码语言'})
      await search.fill('Python');await frame.getByRole('option',{name:'Python',exact:true}).click()
      await group.locator(':scope > pre > code[data-localmd-language="python"]').first().waitFor({state:'attached'})
      await picker.click();await search.fill('bash');await frame.getByRole('option',{name:'Bash / Shell 脚本',exact:true}).click()
      await group.locator(':scope > pre > code[data-localmd-language="bash"]').first().waitFor({state:'attached'})
      checks.push('wysiwyg native language picker updates the same header')
    }
    await pane.getByText('Middle paragraph.',{exact:true}).click()
    await tools.waitFor({state:'hidden'})
    for(const [idx,label,expected] of [[1,'纯文本','SECOND_CODE\n'],[2,'unknown-language','THIRD_CODE\n']]){
      const code=groups.nth(idx).locator(':scope > .vditor-'+mode+'__preview > code')
      await code.hover();await tools.waitFor()
      assert.equal(await code.getAttribute('data-localmd-language'),label)
      await copyText(expected);checks.push(mode+' '+label+' preview copy')
    }
  }
  await page.getByRole('button',{name:'分屏预览',exact:true}).click()
  const sv=frame.locator('textarea.vditor-sv:visible'),right=frame.locator('.vditor-preview pre > code')
  assert.equal(await sv.inputValue(),original)
  await sv.click();await page.keyboard.press('Home');await page.keyboard.press('Shift+End')
  const before=await sv.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection])
  await right.first().hover();await copyText(body)
  assert.deepEqual(await sv.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection]),before)
  await right.nth(1).hover();await copyText('SECOND_CODE\n')
  checks.push('sv split selection and separate block copy')
  // Narrow/dark presentation must keep the whole action in its code header.
  await page.setViewportSize({width:760,height:680});await page.emulateMedia({colorScheme:'dark'})
  await frame.locator('html[data-theme=dark]').waitFor({state:'attached'})
  await right.first().hover();await tools.waitFor();await checkGeometry(right.first());await copyText(body)
  checks.push('sv narrow dark header bounds')
  await page.getByRole('button',{name:'更多',exact:true}).click()
  await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()
  await frame.locator('html[data-reading=yes]').waitFor({state:'attached'})
  await right.first().hover();await copyText(body)
  assert.equal(await frame.getByRole('button',{name:'代码语言',exact:true}).isVisible(),false)
  await frame.locator('.vditor-preview p > code').hover()
  await tools.waitFor({state:'hidden'})
  checks.push('read mode copies; inline code has no fence controls')
  assert.equal(await readFile(file,'utf8'),original)
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[])
  console.log('PASS '+checks.length+' groups: '+checks.join(' | '))
}finally{await browser?.close();await app?.close();await rm(dir,{recursive:true,force:true,maxRetries:3})}
