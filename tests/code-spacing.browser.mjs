// Run after npm run build. Uses real app/ticket/iframe; no user files or config.
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {parse} from 'yaml'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'

const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-code-spacing-'))
const notes=path.join(tmp,'notes'),file=path.join(notes,'代码块留白.md')
const out=process.env.LOCALMD_SPACING_EVIDENCE
const fence=String.fromCharCode(96).repeat(3)
const fixtures=[
  ['javascript','// 返回数组中第一个不小于目标值的位置\nfunction lowerBound(sorted, target) {\n  return sorted.findIndex(value => value >= target);\n}'],
  ['','plain text without a language'],
  ['unknown-grammar','a very long line: '+'abcdefgh_'.repeat(55)]
]
const body=fixtures.map(([tag,code],i)=>['示例 '+(i+1)+'：上方正文。',fence+tag+'\n'+code+'\n'+fence,'下方正文 '+(i+1)+'：代码块不应贴住这一行。'].join('\n\n')).join('\n\n')+'\n'
let server,browser
const metrics=[],issues=[]
function measure(group){
  const candidates=[...group.querySelectorAll(':scope > pre > code')]
  const shown=candidates.filter(el=>el.getBoundingClientRect().height>0)
  const code=shown[0], before=group.previousElementSibling,after=group.nextElementSibling
  const cr=code.getBoundingClientRect(),gr=group.getBoundingClientRect()
  const first=document.createTreeWalker(code,NodeFilter.SHOW_TEXT).nextNode()
  const range=new Range(); range.setStart(first,0);range.setEnd(first,1)
  const rr=range.getBoundingClientRect()
  const visibleLabel=getComputedStyle(code,'::before').content
  return {surfaces:shown.length,gapBefore:cr.top-before.getBoundingClientRect().bottom,
    gapAfter:after.getBoundingClientRect().top-cr.bottom,firstLine:rr.top-gr.top,
    indent:rr.left-gr.left,height:cr.height,width:cr.width, scrollWidth:code.scrollWidth,clientWidth:code.clientWidth,
    paneOverflow:document.documentElement.scrollWidth-innerWidth,padding:getComputedStyle(code).padding,
    label:visibleLabel}
}
try {
  await mkdir(notes);await writeFile(file,body)
  const cfg=parse(await readFile(new URL('../localmd.example.yaml',import.meta.url),'utf8'))
  cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.plantuml.enabled=false
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer();s.once('error',fail);s.listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>ok(n))})})
  server=await createServer(cfg);await server.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
  if(out)await mkdir(out,{recursive:true})
  // Reuse the same editing tab: a second tab intentionally takes a read-only lease.
  const ctx=await browser.newContext(),page=await ctx.newPage()
  page.setDefaultTimeout(12000);page.on('pageerror',err=>issues.push(String(err)))
  await page.goto(server.ticket())
  for(const [width,height,theme] of [[1280,800,'light'],[768,900,'dark']]){
    await page.setViewportSize({width,height});await page.emulateMedia({colorScheme:theme})
    await page.getByRole('button',{name:'所见即所得',exact:true}).click()
    const frame=page.frameLocator('iframe.lmd-editor'),pane=frame.locator('.vditor-wysiwyg > .vditor-reset')
    await pane.locator('[data-lmd-tone=keyword]').first().waitFor()
    for(const [i,[tag]] of fixtures.entries()){
      assert.equal(await pane.getAttribute('contenteditable'),'true')
      assert.equal(await frame.locator('html').getAttribute('data-theme'),theme)
      const group=pane.locator('[data-type=code-block]').nth(i)
      const preview=group.locator(':scope > .vditor-wysiwyg__preview > code')
      const edit=group.locator(':scope > .vditor-wysiwyg__pre > code')
      for(const stage of ['preview','editing','restored']){
        if(stage==='editing'){await preview.click({position:{x:25,y:25}});await edit.waitFor()}
        else if(stage==='restored'){await page.keyboard.press('Escape');await preview.waitFor()}
        await group.evaluate(async el=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})
        const data=await group.evaluate(measure)
        metrics.push({viewport:width,theme,tag,stage,...data})
        if(out&&i===0)await page.screenshot({path:path.join(out,width+'-'+theme+'-'+stage+'.png')})
      }
      const phases=metrics.slice(-3),base=phases[0]
      for(const m of phases){
        const id=[width,tag||'plain',m.stage].join('/')
        const check=(ok,msg)=>{if(!ok)issues.push(id+': '+msg)}
        check(m.label===base.label,'language badge changed on focus')
        if(i===0)check(m.label.includes(tag),'missing language badge')
        check(m.surfaces===1,'expected one visible code surface')
        check(m.gapBefore>=8&&m.gapAfter>=8,'insufficient breathing room')
        check(m.paneOverflow<=1,'document overflowed')
        check(m.padding==='14px 17px','inner code padding changed')
        for(const prop of ['gapBefore','gapAfter','firstLine','indent','height','width'])
          check(Math.abs(m[prop]-base[prop])<=1,prop+' shifted '+(m[prop]-base[prop])+' px')
        if(i===2)check(m.scrollWidth>m.clientWidth,'long code lost its own scroller')
      }
      if(i===0){
        await preview.click();await edit.waitFor();await page.keyboard.press('Home')
        const original=await edit.textContent()
        await page.keyboard.insertText('x')
        assert.notEqual(await edit.textContent(),original)
        const typed=await group.evaluate(measure)
        assert.equal(typed.label,base.label,'badge changed while typing')
        assert.ok(Math.abs(typed.firstLine-base.firstLine)<=1&&Math.abs(typed.gapAfter-base.gapAfter)<=1,'typing changed spacing')
        await page.keyboard.press('Backspace');assert.equal(await edit.textContent(),original)
        await page.keyboard.press('Escape');await preview.waitFor()
      }
    }
    await page.getByRole('button',{name:'分屏预览',exact:true}).click()
    await frame.locator('textarea.vditor-sv:visible').waitFor()
    await frame.locator('.vditor-preview .hljs-keyword').first().waitFor()
    assert.equal(await frame.locator('textarea.vditor-sv').inputValue(),body,'toggling must not alter Markdown')
  }
  if(out)await writeFile(path.join(out,'geometry.json'),JSON.stringify(metrics,null,2))
  assert.equal(await readFile(file,'utf8'),body)
  assert.deepEqual(issues,[])
  console.log('PASS: 3 fence types × 3 focus states × 2 viewports/themes; Markdown unchanged.')
} finally {
  await browser?.close();await server?.close();await rm(tmp,{recursive:true,force:true})
}
