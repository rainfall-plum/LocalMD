// Generate only disposable offline Markdown. Run after npm run build from the repo root.
// Optional LOCALMD_STAGED_ROOT points at a verified candidate (dist/web + vendor).
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import net from 'node:net'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, mkdir, writeFile, readFile, copyFile, utimes, rm } from 'node:fs/promises'
import { loadConfig } from '../dist/server/config.js'
import { createServer } from '../dist/server/server.js'

const root=process.cwd(),work=await mkdtemp(path.join(tmpdir(),'LocalMD-stress-render-'))
const sourceRoot=path.join(work,'notes'),dir=path.join(sourceRoot,'engineering','交付','手册','archive','2026','索引','cases','markdown')
const config=loadConfig(path.join(root,'localmd.example.yaml'))
config.roots=[{id:'stress',path:sourceRoot,access:'edit'}];config.storage.stateDir=path.join(work,'state');config.storage.imageDir=path.join(work,'images');config.save.mode='manual'
const titles=['Small manual','Medium manual','Large manual']
const samples=[],metrics=[]
const fence=String.fromCharCode(96).repeat(3)
const prose='每次打开文档，都应保留本段所属章节、相邻条目和源文件的内容。The current paragraph stays in its own file; repeated words are intentional. '
function book(id,target){
  const parts=['# '+id+'\n\n![Offline swatch](swatch.png)\n\n$$\n\\frac{a+b}{2}\n$$\n\n'+fence+'plantuml\n@startuml\nA -> B: local\n@enduml\n'+fence+'\n\n']
  let size=Buffer.byteLength(parts[0]),n=0
  while(size<target){
    let section='## '+id+' section '+(++n)+'\n\n'+Array.from({length:5},(_,j)=>'Section '+n+'.'+(j+1)+': '+prose.repeat(3).trimEnd()).join('\n\n')+'\n\n'
    if(n%4===1)section+='- Audit item '+n+'\n  - Descendant notes\n- Second item\n\n> Context '+n+'\n\n'
    if(n%5===1)section+=fence+'cpp\n// case '+n+'\nint lookup(int x) { return x + '+n+'; }\n'+fence+'\n\n'
    if(n%4===1)section+='| Topic | Value |\n| --- | --- |\n| Section | '+n+' |\n\n'
    if(n%8===3)section+='- [ ] Inspect section '+n+'\n- [X] Reviewed\n\n'
    parts.push(section);size+=Buffer.byteLength(section)
  }
  return {source:parts.join('')+'## '+id+' end\n\nEND '+id+' unique tail.\n',n}
}
const sources=new Map()
let browser,svc
const record=async(label,fn)=>{const t=performance.now(); await fn(); const ms=Math.round(performance.now()-t); metrics.push({label,ms}); console.log(label+' '+ms+' ms')}
try{
  await mkdir(dir,{recursive:true})
  await copyFile(path.join(root,'tests','fixtures','layout-swatch.png'),path.join(dir,'swatch.png'))
  for(const [i,kib] of [128,384,1024].entries()){
    const id=titles[i], sample=book(id,kib*1024)
    const file=path.join(dir,id+'.md');await writeFile(file,sample.source);sources.set(file,sample.source)
    samples.push({id,file,...sample})
  }
  const oversized=path.join(dir,'Over default limit.md')
  const over='# Over default limit\n\n'+('bounded preview sample\n').repeat(Math.ceil(config.ui.maxFileMiB*1048576/23))+'\nNOT_IN_PREVIEW\n'
  assert.ok(Buffer.byteLength(over)>config.ui.maxFileMiB*1048576)
  await writeFile(oversized,over);sources.set(oversized,over)
  // Force deterministic startup opening, without using wall-clock time in user data.
  await utimes(samples[0].file,new Date(),new Date(Date.now()+5000))
  console.log('Fixture:',samples.map(s=>({id:s.id,bytes:Buffer.byteLength(s.source),chapters:s.n})), 'cap',config.ui.maxFileMiB,'MiB')
  config.server.port=await new Promise((ok,fail)=>{const s=net.createServer();s.once('error',fail);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p))})})
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  svc=await createServer(config);await svc.app.listen({host:'127.0.0.1',port:config.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const ctx=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light'})
  const errs=[],external=[]
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{external.push(r.request().url());return r.abort()})
  const page=await ctx.newPage();page.on('pageerror',e=>errs.push(e.message));page.setDefaultTimeout(45000)
  const f=page.frameLocator('iframe.lmd-editor')
  const choose=async id=>{
    await page.keyboard.press('Control+k')
    const search=page.getByRole('combobox',{name:'搜索文件'});await search.fill(id+'.md')
    await page.getByRole('option').filter({hasText:id+'.md'}).first().click()
  }
  const modes={wysiwyg:['所见即所得','.vditor-wysiwyg > .vditor-reset'],ir:['即时渲染','.vditor-ir > .vditor-reset'],sv:['分屏预览','.vditor-preview > .vditor-reset'],reader:['阅读模式','.vditor-preview > .vditor-reset']}
  const pane=mode=>f.locator(modes[mode][1]+':visible')
  async function change(mode){
    if(mode==='reader'){await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()}
    else await page.getByRole('button',{name:modes[mode][0],exact:true}).click()
  }
  async function checkMode(sample,mode){
    const p=pane(mode)
    await p.locator('h2').filter({hasText:sample.id+' end'}).waitFor({state:'attached'})
    await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    assert.equal(await f.locator('#guard').isVisible(),false,'source protection: '+(await f.locator('#guard pre').allTextContents()).join(' '))
    assert.equal(await p.locator('h2').count(),sample.n+1)
    assert.equal(await p.locator('table').count(),Math.ceil(sample.n/4))
    await p.locator('pre code .hljs-comment').first().waitFor({state:'attached'})
    await p.locator('math mfrac').first().waitFor({state:'attached'})
    for(const alt of ['Offline swatch','PlantUML 图表']) {
      const img=p.locator('img[alt="'+alt+'"][src^="blob:"]').first()
      await img.waitFor({state:'attached'});await img.evaluate(e=>e.decode())
    }
    if(mode==='sv')assert.equal(await f.locator('textarea.vditor-sv').inputValue(),sample.source)
    if(mode==='reader')assert.equal(await f.locator('html').getAttribute('data-reading'),'yes')
    const last=p.getByText('END '+sample.id+' unique tail.',{exact:true})
    if(mode==='ir'){await p.locator('p').filter({hasText:'END '+sample.id+' unique tail.'}).last().evaluate(e=>e.scrollIntoView({block:'center'}))}
    else await last.evaluate(e=>e.scrollIntoView({block:'center'}))
    const dimensions=await p.evaluate(e=>({w:e.clientWidth,s:e.scrollWidth}))
    assert.ok(dimensions.s<=dimensions.w+2,'unexpected horizontal overflow '+JSON.stringify(dimensions))
  }
  await page.goto(svc.ticket())
  for(const [i,sample] of samples.entries()){
    if(i===1){await page.setViewportSize({width:390,height:844});await page.emulateMedia({colorScheme:'dark'})}
    if(i===2){await page.setViewportSize({width:1440,height:900});await page.emulateMedia({colorScheme:'light'})}
    await record(sample.id+' open + WYSIWYG',async()=>{if(i)await choose(sample.id);await checkMode(sample,'wysiwyg')})
    for(const mode of ['ir','sv','reader']){
      await record(sample.id+' '+mode,async()=>{await change(mode);await checkMode(sample,mode)})
    }
    // Use real document outline, including the final heading far beyond first viewport.
    await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitemcheckbox',{name:'文档大纲',exact:true}).click()
    const lastHeading=f.locator('#lmd-outline').getByRole('button',{name:sample.id+' end',exact:true})
    await lastHeading.click()
    const geometry=await pane('reader').locator('h2').last().evaluate(e=>({top:e.getBoundingClientRect().top,bottom:e.getBoundingClientRect().bottom,h:innerHeight}))
    assert.ok(geometry.bottom>0&&geometry.top<geometry.h,'outline did not reveal tail')
    await page.keyboard.press('Escape')
    await f.locator('#lmd-outline').waitFor({state:'hidden'})
    await page.getByRole('button',{name:'退出阅读模式',exact:true}).click()
    assert.equal(await readFile(sample.file,'utf8'),sample.source,'all display modes leave disk untouched')
  }
  await choose(titles[0]);await change('wysiwyg')
  const first=samples[0],original=first.source
  const tail=pane('wysiwyg').locator('p').filter({hasText:'END '+first.id+' unique tail.'}).last()
  await tail.click();await page.keyboard.press('End')
  await page.keyboard.insertText(' temporary');await page.waitForTimeout(250)
  await page.keyboard.press('Control+z');await tail.filter({hasText:/unique tail\.$/}).waitFor()
  assert.equal(await tail.textContent(),'END '+first.id+' unique tail.')
  await tail.click();await page.keyboard.press('End');await page.keyboard.insertText(' verified')
  await page.keyboard.press('Control+s')
  const expected=original.replace('END '+first.id+' unique tail.','END '+first.id+' unique tail. verified')
  for(let i=0;i<100&&await readFile(first.file,'utf8')!==expected;i++)await page.waitForTimeout(100)
  assert.equal(await readFile(first.file,'utf8'),expected);sources.set(first.file,expected)
  await choose(titles[2]);await choose(titles[0]);await pane('wysiwyg').getByText('END '+first.id+' unique tail. verified',{exact:true}).waitFor({state:'attached'})
  await choose('Over default limit')
  await page.getByText('超过大小限制，仅显示文件开头',{exact:false}).first().waitFor()
  const preview=page.locator('.raw');await preview.waitFor();const txt=await preview.textContent()
  assert.ok(txt.startsWith('# Over default limit')&&!txt.includes('NOT_IN_PREVIEW'))
  assert.equal(await page.locator('iframe.lmd-editor').count(),0)
  for(const [file,contents] of sources)assert.equal(await readFile(file,'utf8'),contents)
  assert.deepEqual(errs,[]);assert.deepEqual(external,[])
  console.log('PASS',JSON.stringify({metrics,capBytes:config.ui.maxFileMiB*1048576,externalRequests:external.length}))
}finally{
  await browser?.close();await svc?.close();process.chdir(root)
  assert.equal(path.dirname(path.resolve(work)),path.resolve(tmpdir()));assert.ok(path.basename(work).startsWith('LocalMD-stress-render-'))
  await rm(work,{recursive:true,force:true,maxRetries:4})
}
