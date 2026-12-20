// Browser geometry of quote rails, not CSS guesses. Optional: LOCALMD_QUOTE_EVIDENCE.
// npm run build && node tests/quote-spacing.browser.mjs
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import net from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
import {fixtureWriteLease} from './browser-fixture-write-lease.mjs'

const project=process.cwd(), work=await mkdtemp(path.join(tmpdir(),'LocalMD-quote-fixture-'))
const report=process.env.LOCALMD_QUOTE_EVIDENCE && path.resolve(process.env.LOCALMD_QUOTE_EVIDENCE)
const filler='这是用于检查正常换行的长句，保持字距不变。'.repeat(9)
const source=[
  '# 引用排版', 'Normal body.', '> 单行短引用。', '隔开两个引用。',
  '> 换行测试：'+filler, '隔开两个引用。', '> 第一行\n> 第二行',
  '隔开两个引用。', '> 第一段。\n>\n> 第二段。', '隔开两个引用。',
  '> 外层。\n>\n>> 内层。\n>>', 'End of fixture.',
].join('\n\n')+'\n'
const checks=[], rows=[]
let service, browser
// Record actual edges of direct paragraphs. IR may contain invisible source
// marker nodes; measure rendered paragraphs rather than markup strings.
function measure(el) {
  const rect=n=>n.getBoundingClientRect(), style=n=>getComputedStyle(n)
  const visible=n=>rect(n).height>0
  const line=n=>Number.parseFloat(style(n).lineHeight)
  function box(q) {
    const b=rect(q), ps=[...q.children].filter(n=>n.tagName==='P'&&visible(n))
    if(!ps.length)throw Error('No rendered quote paragraph: '+q.outerHTML.slice(0,400))
    const p=ps[0], edges=ps.map(p=>{const b=rect(p);return [b.top,b.bottom]})
    return {height:b.height,firstHeight:rect(p).height,top:edges[0][0]-b.top,bottom:b.bottom-edges.at(-1)[1],
      innerGap:edges.length>1?edges[1][0]-edges[0][1]:null,
      line:line(p),font:style(p).fontSize,firstMargin:style(p).marginTop,lastMargin:style(ps.at(-1)).marginBottom,
      padding:[style(q).paddingTop,style(q).paddingBottom],x:rect(p).left,
      leftRail:parseFloat(style(q).borderLeftWidth)}
  }
  const qs=[...el.querySelectorAll(':scope > blockquote')].filter(visible)
  if(qs.length!==5)throw Error('Expected five visible top-level quotes, got '+qs.length)
  const normal=[...el.querySelectorAll(':scope > p')].find(n=>n.textContent.includes('Normal body.'))
  const [short,wrapped,hard,multi,outer]=qs
  const inner=outer.querySelector('blockquote'), lastRange=new Range()
  lastRange.selectNodeContents(qs[1].querySelector('p'))
  return {normalLine:line(normal),normalFont:style(normal).fontSize,normalHeight:rect(normal).height,
    short:box(short),wrapped:box(wrapped),hard:box(hard),multi:box(multi),outer:box(outer),inner:box(inner),
    wrappedLines:new Set([...lastRange.getClientRects()].filter(x=>x.width>0).map(x=>x.y)).size}
}
try {
  const dir=path.join(work,'notes'), file=path.join(dir,'geometry.md')
  await mkdir(dir);await writeFile(file,source)
  const config=loadConfig('localmd.example.yaml')
  config.roots=[{id:'fixture',path:dir,access:'edit'}];config.storage.stateDir=path.join(work,'state');config.storage.imageDir=path.join(work,'images');config.save.mode='manual'
  config.server.port=await new Promise((res,rej)=>{const s=net.createServer().once('error',rej).listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>res(p))})})
  if(report)await mkdir(report,{recursive:true})
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  service=await createServer(config);await service.app.listen({host:'127.0.0.1',port:config.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  for(const [width,height] of [[1440,900],[390,844]]) {
    const ctx=await browser.newContext({viewport:{width,height}}),page=await ctx.newPage()
    const errors=[];page.on('pageerror',e=>errors.push(e.message))
    await page.goto(service.ticket());const frame=page.frameLocator('iframe.lmd-editor');await fixtureWriteLease(page,frame)
    for(const [mode,label,selector] of [['wysiwyg','','.vditor-wysiwyg'],['ir','即时渲染','.vditor-ir'],['sv','分屏预览','.vditor-preview'],['reader','阅读模式','.vditor-preview']]) {
      if(mode==='reader'){
        const previous=await frame.locator('.vditor-preview blockquote').first().elementHandle()
        await page.getByRole('button',{name:'更多',exact:true}).click()
        await page.getByRole('menuitemcheckbox',{name:label,exact:true}).click()
        await frame.locator('html[data-reading=yes]').waitFor({state:'attached'})
        await (await previous.ownerFrame()).waitForFunction(n=>!n.isConnected,previous);await previous.dispose()
      }else if(label)await page.getByRole('button',{name:label,exact:true}).click()
      const pane=frame.locator(selector+' > .vditor-reset:visible')
      await pane.locator('p').filter({hasText:'End of fixture.'}).waitFor({state:'attached'})
      await pane.evaluate(()=>document.fonts.ready)
      const id=width+'-'+mode, m=await pane.evaluate(measure);rows.push({id,...m})
      const check=(test,msg)=>{if(!test)checks.push(id+' '+msg)}
      for(const k of ['short','wrapped','hard','multi','inner']){
        const q=m[k]
        check(q.top>=-0.1&&q.top<=4&&q.bottom>=-0.1&&q.bottom<=4,k+' paragraph edges '+q.top+' / '+q.bottom)
        check(q.font===m.normalFont&&Math.abs(q.line-m.normalLine)<0.1,k+' type changed relative to body')
        check(q.leftRail>0,k+' lost rail')
      }
      check(Math.abs(m.short.firstHeight-m.normalHeight)<=1,'single line constrained or inflated')
      check(m.wrapped.firstHeight>m.short.firstHeight*1.9 && m.wrappedLines>=2,'long quote not wrapped')
      check(m.hard.firstHeight>=m.hard.line*1.9,'authored line break lost')
      check(m.multi.innerGap>3 && m.multi.innerGap<=m.multi.line,'paragraph break disappeared or excessive')
      check(m.inner.x>m.outer.x+5,'nested quote lost indentation')
      if(mode==='sv')assert.equal(await frame.locator('textarea.vditor-sv').inputValue(),source)
      if(report){await pane.locator(':scope > blockquote').first().evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));await page.screenshot({path:path.join(report,id+'.png')})}
      console.log(id,JSON.stringify({short:m.short.height,line:m.short.line,edges:[m.short.top,m.short.bottom],innerGap:m.multi.innerGap,checks:checks.filter(x=>x.startsWith(id+' ')).length}))
    }
    assert.deepEqual(errors,[]);await ctx.close()
  }
  assert.equal(await readFile(file,'utf8'),source)
  if(report)await writeFile(path.join(report,'metrics.json'),JSON.stringify({rows,checks},null,2))
  assert.deepEqual(checks,[])
}finally{
  await browser?.close();await service?.close();process.chdir(project)
  assert.equal(path.dirname(path.resolve(work)),path.resolve(tmpdir()));assert.ok(path.basename(work).startsWith('LocalMD-quote-fixture-'))
  await rm(work,{recursive:true,force:true,maxRetries:4})
}
