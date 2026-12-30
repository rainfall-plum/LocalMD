import {fixtureWriteLease} from './browser-fixture-write-lease.mjs'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import net from 'node:net'

const project=process.cwd(),stage=process.env.LOCALMD_STAGED_ROOT
const out=process.env.LOCALMD_COMBINED_SCREENSHOTS
const source=await readFile(path.join(project,'tests','fixtures','editor-long-note.md'),'utf8')
assert.ok(source.length>3000 && source.split('\n').length>300)
const temp=await mkdtemp(path.join(tmpdir(),'LocalMD-combined-'))
const notes=path.join(temp,'notes'),file=path.join(notes,'复合回归.md')
let service,browser
try{
  await mkdir(notes);await writeFile(file,source)
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  cfg.storage.stateDir=path.join(temp,'state');cfg.storage.imageDir=path.join(temp,'images')
  cfg.save.mode='manual'
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer();s.once('error',fail);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
  if(stage)process.chdir(stage)
  service=await createServer(cfg)
  await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  if(out)await mkdir(out,{recursive:true})
  for(const [width,height,theme] of [[1440,900,'light'],[1024,768,'dark'],[390,844,'light']]){
    // Each independent case starts with the same untouched fixture and isolated browser.
    await writeFile(file,source)
    const ctx=await browser.newContext({viewport:{width,height},colorScheme:theme})
    const errors=[],outside=[]
    await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{outside.push(r.request().url());return r.abort()})
    const page=await ctx.newPage();page.setDefaultTimeout(11000);page.on('pageerror',e=>errors.push(e.message))
    await page.goto(service.ticket())
    const f=page.frameLocator('iframe.lmd-editor')
    await fixtureWriteLease(page,f)
    if(width===1440){
      // This second tab must remain a reader while the first owns the lease.
      const other=await browser.newContext({viewport:{width:1024,height:768}})
      try{
        const locked=await other.newPage();await locked.goto(service.ticket())
        await locked.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true}).waitFor()
        const frame=locked.frameLocator('iframe.lmd-editor')
        const block=frame.locator('.vditor-wysiwyg > [contenteditable=false] [data-type=code-block]').filter({hasText:'联合回归注释'}).first()
        const preview=block.locator(':scope > .vditor-wysiwyg__preview')
        await preview.locator('.hljs-comment').waitFor();await preview.click()
        assert.equal(await preview.isVisible(),true,'read-only code keeps its rendered preview after a click')
        assert.equal(await block.locator(':scope > .vditor-wysiwyg__pre').isVisible(),false)
        assert.equal(await readFile(file,'utf8'),source)
      }finally{await other.close()}
    }
    const btn=t=>f.getByRole('button',{name:t,exact:true})
    const row=f.locator('.vditor-wysiwyg [data-lmd-fold]').first()
    const heading=f.locator('.vditor-wysiwyg h2').filter({hasText:'保留层级的转换标题'})
    await heading.waitFor()
    assert.equal(await f.locator('#guard').isVisible(),false,'mixed fixture must remain editable: '+(await f.locator('#guard pre').allTextContents()).join(' | '))
    const preview=row.locator('.vditor-wysiwyg__preview').filter({hasText:'联合回归注释'}).first()
    const input=row.locator('.vditor-wysiwyg__pre').filter({hasText:'联合回归注释'}).first()
    await preview.locator('.hljs-comment').waitFor()
    await preview.click()
    await input.waitFor()
    assert.equal(await preview.isVisible(),false,'only editable source is shown while editing')
    await page.keyboard.press('Escape')
    await preview.waitFor()
    assert.equal(await input.isVisible(),false,'only highlighted code is shown when inactive')
    await row.scrollIntoViewIfNeeded()
    await btn('折叠：交互总览').click()
    assert.equal(await preview.isVisible(),false,'fold closes an embedded code block')
    await btn('展开：交互总览').press('Enter')
    await preview.waitFor()
    const delta=await row.evaluate(el=>{
      const token=el.querySelector('[data-lmd-fold-token]')
      const visibleText=Array.from(token.parentNode.childNodes).find(n=>n.nodeType===3&&n.textContent.includes('交互总览'))
      const offset=visibleText.textContent.indexOf('交')
      const range=document.createRange();range.setStart(visibleText,offset);range.setEnd(visibleText,offset+1)
      const p=Array.from(el.children).find(e=>e.tagName==='P'&&e.textContent.includes('折叠中的普通段落'))
      return p.getBoundingClientRect().left-range.getBoundingClientRect().left
    })
    assert.ok(Math.abs(delta)<=5,'direct content starts at the fold title text: '+delta)
    await heading.click()
    await page.keyboard.press('End')
    const foldTool=f.locator('button[data-type=lmd-fold]')
    if(!await foldTool.isVisible())await btn('更多格式').click()
    const glyph=await foldTool.evaluate(button=>{
      const svg=button.querySelector('svg'), bold=document.querySelector('.vditor-toolbar button[data-type=bold]')
      const b=button.getBoundingClientRect(),g=svg.getBoundingClientRect(),peer=bold.getBoundingClientRect()
      return {size:[g.width,g.height],touch:[b.width,b.height],peer:[peer.width,peer.height],
        peerIcon:bold.querySelector('svg').getBoundingClientRect().width,
        nativeIcon:document.querySelector('.vditor-toolbar button[data-type=undo] svg').getBoundingClientRect().width,hidden:svg.getAttribute('aria-hidden'),
        centered:Math.abs(g.x+g.width/2-b.x-b.width/2)<1&&Math.abs(g.y+g.height/2-b.y-b.height/2)<1,ink:svg.getBBox().width}
    })
    assert.deepEqual(glyph.size,[14,14],'fold insertion uses the compact 14px toolbar glyph')
    assert.deepEqual(glyph.touch,glyph.peer,'the two actions have matching hit areas')
    assert.equal(glyph.peerIcon,14,'shared fold and bold artwork uses the same compact 14px box')
    assert.equal(glyph.nativeIcon,14,'unmapped native sprite size remains unchanged')
    assert.ok(glyph.centered&&glyph.ink>=15&&glyph.hidden==='true',JSON.stringify(glyph))
    if(out)await f.locator('.vditor-toolbar').screenshot({path:path.join(out,'fold-toolbar-'+width+'-'+theme+'.png'),animations:'disabled'})
    await foldTool.click()
    const folded=f.locator('.vditor-wysiwyg li[data-lmd-fold] h2').filter({hasText:'保留层级的转换标题'})
    await folded.waitFor()
    // A heading fills the row, but the property panel can intentionally occupy
    // the blank space beside its text. Exercise the actual text hit target.
    await folded.scrollIntoViewIfNeeded()
    const textHit=await folded.evaluate(el=>{
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
      for(let text=walker.nextNode();text;text=walker.nextNode()){
        const offset=text.textContent.indexOf('保留层级的转换标题')
        if(offset<0)continue
        const range=document.createRange()
        range.setStart(text,offset);range.setEnd(text,offset+1)
        const glyph=range.getBoundingClientRect(),box=el.getBoundingClientRect()
        const x=glyph.left+glyph.width/2,y=glyph.top+glyph.height/2
        return {position:{x:x-box.left,y:y-box.top},visible:glyph.width>0&&el.contains(document.elementFromPoint(x,y))}
      }
      return null
    })
    assert.ok(textHit?.visible,'the converted heading text remains clickable beside the floating panel')
    await folded.click({position:textHit.position});await page.keyboard.press('End');await page.keyboard.type(' QA')
    await page.keyboard.press('Control+s')
    for(let i=0;i<75&&!(await readFile(file,'utf8')).includes('保留层级的转换标题 QA');i++)await page.waitForTimeout(100)
    const saved=await readFile(file,'utf8')
    assert.equal(saved.includes('保留层级的转换标题 QA'),true)
    assert.equal(saved.match(/保留层级的转换标题/g)?.length,1)
    for(const marker of ['转换后这段相邻正文必须保留。','联合回归注释','内层子项必须独立。','文末完整保留。'])assert.ok(saved.includes(marker),marker)
    assert.equal(saved.split('## 附录 01')[1],source.split('## 附录 01')[1],'unedited long tail stays byte-identical')
    await page.reload()
    await folded.waitFor()
    if(out)await page.screenshot({path:path.join(out,'combined-'+width+'-'+theme+'.png')})
    await page.getByRole('button',{name:'更多',exact:true}).click()
    await page.getByRole('menuitemcheckbox',{name:'文档大纲',exact:true}).click()
    const outline=f.locator('#lmd-outline')
    await outline.getByRole('button',{name:'保留层级的转换标题 QA',exact:true}).waitFor()
    assert.equal((await outline.textContent()).includes('lmd:toggle'),false)
    await page.keyboard.press('Escape')
    await outline.waitFor({state:'hidden'})
    for(const mode of ['即时渲染','分屏预览']){
      await page.getByRole('button',{name:mode,exact:true}).click()
      await f.locator('[data-lmd-fold]').first().waitFor()
      assert.equal(await f.locator('#guard').isVisible(),false)
    }
    assert.equal(await f.locator('textarea.vditor-sv').inputValue(),saved)
    await page.getByRole('button',{name:'更多',exact:true}).click()
    await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()
    await f.locator('html[data-reading=yes] .vditor-preview pre > code.language-c .hljs-comment').waitFor()
    // Hidden headings stay navigable but never count as the current location.
    const pane=f.locator('.vditor-preview > .vditor-reset:visible')
    const inline=pane.locator('p > code').filter({hasText:'not_a_fenced_code_block_very_long'}).last()
    await pane.locator('pre > code.language-c').first().hover()
    await f.locator('#lmd-code-tools').waitFor()
    await inline.hover()
    if(out)await page.screenshot({path:path.join(out,'reader-inline-'+width+'-'+theme+'.png')})
    assert.equal(await f.locator('#lmd-code-tools').isVisible(),false,'inline code is not a copyable fenced block')
    const endFold=pane.locator('li[data-lmd-fold]').filter({hasText:'Final nested heading'}).last()
    await endFold.evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}))
    await btn('折叠：Final disclosure').click()
    await pane.evaluate(e=>{e.parentElement.scrollTop=e.parentElement.scrollHeight})
    await page.getByRole('button',{name:'更多',exact:true}).click()
    await page.getByRole('menuitemcheckbox',{name:'文档大纲',exact:true}).click()
    const location=outline.locator('button[aria-current=location]')
    await location.waitFor()
    if(out)await page.screenshot({path:path.join(out,'outline-collapsed-'+width+'-'+theme+'.png')})
    assert.equal(await location.textContent(),'Last visible heading','hidden heading is not the current reading location')
    await outline.getByRole('button',{name:'Final nested heading',exact:true}).click()
    await endFold.locator('h3:visible').waitFor()
    if(out)await page.screenshot({path:path.join(out,'outline-revealed-'+width+'-'+theme+'.png')})
    await page.keyboard.press('Escape')
    await outline.waitFor({state:'hidden'})
    // A second editor changes only this disposable file. Watching and reloading
    // must preserve both its appended text and the original Markdown.
    const external=saved+'\nExternal editor round trip.\n'
    await writeFile(file,external)
    await pane.getByText('External editor round trip.',{exact:true}).waitFor()
    await page.reload(); await f.getByText('External editor round trip.',{exact:true}).first().waitFor({state:'attached'})
    assert.equal(await readFile(file,'utf8'),external,'reload does not rewrite external Markdown')
    if(out)await writeFile(path.join(out,'roundtrip-'+width+'.md'),external)
    assert.deepEqual(errors,[]);assert.deepEqual(outside,[])
    await ctx.close()
    console.log('PASS '+width+'x'+height+' '+theme+': single code editor, folds, indentation, heading conversion, exact long tail, save/reload, IR/SV/reader, inline vs fenced tools, collapsed outline, external edit/reload, offline.')
  }
}finally{
  await browser?.close();await service?.close();process.chdir(project)
  assert.equal(path.dirname(path.resolve(temp)),path.resolve(tmpdir()))
  assert.ok(path.basename(temp).startsWith('LocalMD-combined-'))
  await rm(temp,{recursive:true,force:true,maxRetries:3})
}
