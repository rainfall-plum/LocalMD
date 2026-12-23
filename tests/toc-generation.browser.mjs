// Real Windows Chrome: workspace menu -> generate TOC -> follow rendered links.
// Run after npm run build: node tests/toc-generation.browser.mjs
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const source=[
  '## _Read me_', '## read_me', '## **Bold test**', '## \x60codeX\x60',
  '## [Link test](#doc)', 'Setext section\n--------------',
  '<!--\n## Hidden phantom\n-->', '~~~md\n## Fence phantom\n~~~',
  '## \x60x*y\x60', '## Read me', '## Shared', '## Deluxe {#shared}', '## Other {two words}'
]
const expected=[
  ['Doc','#doc'], ['Read me','#read-me'], ['read_me','#read_me'], ['Bold test','#bold-test'],
  ['codeX','#codex'], ['Link test','#link-test'], ['Setext section','#setext-section'],
  ['x*y','#xy'], ['Read me','#read-me-1'], ['Shared','#shared-1'], ['Deluxe','#shared'],
  ['Other','#two%20words']
]
const spacer=Array.from({length:20},(_,i)=>'Spacing '+i+' for observable scroll.').join('\n\n')
const md=['# Doc',...source.map(s=>spacer+'\n\n'+s),spacer,'End'].join('\n\n')+'\n'
const temp=await mkdtemp(path.join(tmpdir(),'localmd-toc-click-')),notes=path.join(temp,'notes')
const started=performance.now()
let browser,ctx,service
try{
  await mkdir(notes);await writeFile(path.join(notes,'QA.md'),md)
  const cfg=loadConfig('localmd.example.yaml')
  const s=net.createServer()
  await new Promise((r,j)=>s.once('error',j).listen(0,'127.0.0.1',r))
  cfg.server.port=s.address().port;await new Promise(r=>s.close(r))
  cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')});cfg.plantuml.enabled=false
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  ctx=await browser.newContext({viewport:{width:1280,height:800}})
  const page=await ctx.newPage(),errors=[]
  page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message))
  await page.goto(service.ticket());await page.locator('.breadcrumb [aria-current=page]').waitFor()
  const frame=page.frameLocator('iframe').first(),input=frame.locator('textarea.vditor-sv')
  const button=name=>page.getByRole('button',{name,exact:true})
  await button('分屏预览').click();await input.waitFor()
  await button('设置').click();const settings=page.getByRole('dialog',{name:'设置',exact:true})
  await settings.getByRole('tab',{name:'工作区',exact:true}).click();await settings.getByRole('button',{name:'生成或更新目录',exact:true}).click()
  await settings.waitFor({state:'hidden'})
  await input.evaluate(el=>{if(!el.value.includes('<!-- localmd:toc:start -->'))throw Error('Missing generated TOC')})
  const preview=frame.locator('.vditor-preview>.vditor-reset')
  await preview.locator('ul').first().locator('a').last().waitFor()
  assert.deepEqual(await preview.locator('ul').first().locator('a').evaluateAll(as=>as.map(el=>[el.textContent,el.getAttribute('href')])),expected)
  const modes=[
    ['split',null,'.vditor-preview>.vditor-reset'],
    ['wysiwyg','所见即所得','.vditor-wysiwyg>.vditor-reset'],
    ['ir','即时渲染','.vditor-ir>.vditor-reset']
  ]
  let clicks=0
  for(const [mode,entry,selector] of modes){
    if(entry)await button(entry).click()
    const pane=frame.locator(selector), list=pane.locator('ul').first()
    // Escaped label characters can split into multiple IR text spans; the
    // [data-type=a] container, not a text span, is one logical link.
    const items=list.locator(mode==='ir'?'[data-type="a"]':'a')
    await items.nth(expected.length-1).waitFor({state:'attached'})
    assert.equal(await items.count(),expected.length,mode+' link count')
    // Index distinguishes duplicate titles: a jump to the first duplicate
    // is a failure even though the on-screen text would be identical.
    const headings=pane.locator('h1,h2')
    assert.equal(await headings.count(),expected.length,mode+' real headings')
    for(let i=0;i<expected.length;i++){
      const item=mode==='ir'?items.nth(i).locator('.vditor-ir__link').first():items.nth(i)
      await item.click({modifiers:mode==='split'?[]:['Control']})
      assert.equal(await frame.locator('.lmd-anchor-status').isVisible(),false,mode+' rejected '+expected[i][1])
      const y=await headings.nth(i).evaluate(h=>h.getBoundingClientRect().top)
      assert.ok(y>=-2&&y<=200,mode+' wrong heading for '+expected[i][1]+': y='+y)
      clicks++
    }
  }
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({passed:true,clicks,modes:modes.map(x=>x[0]),ms:Math.round(performance.now()-started)}))
}finally{
  try{await ctx?.close()}finally{
    try{await browser?.close()}finally{
      try{await service?.close()}finally{await rm(temp,{recursive:true,force:true,maxRetries:3})}
    }
  }
}
