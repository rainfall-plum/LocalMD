// Real application entry, real iframe, real disk. Only a fresh temporary note root is used.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import net from 'node:net'
import {mkdtemp,mkdir,writeFile,readFile,rm,stat} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const root=process.cwd(),dir=await mkdtemp(path.join(tmpdir(),'LocalMD-fold-ui-')),notes=path.join(dir,'notes')
const out=process.env.LOCALMD_FOLD_SCREENSHOT_DIR
const cfg=loadConfig(path.resolve('localmd.example.yaml'))
const mark='`lmd:toggle`',fence='```'
const sample=['# 折叠列表','','- '+mark+' 目录','  - 第一项','  - '+mark+' 嵌套','    - 深层内容','- '+mark+' 目录','  - 同名但独立','- 普通标题','  - 普通子项','- ▸ 普通三角','  - 不是折叠','- '+mark+' 孤立标记','','1. '+mark+' 有序列表','   - 不是折叠','',''+fence+'text','- '+mark+' 代码例子','  - 保持源码',fence,'','结束。',''].join('\n')
const second='- '+mark+' 目录\n  - 第二文档子项\n'
await mkdir(notes)
const file=path.join(notes,'折叠测试.md'),other=path.join(notes,'另一篇.md')
await writeFile(other,second);await writeFile(file,sample)
const probe=net.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));cfg.server.port=probe.address().port;await new Promise(r=>probe.close(r))
cfg.roots=[{id:'notes',path:notes,access:'edit'}];cfg.storage.stateDir=path.join(dir,'state');cfg.storage.imageDir=path.join(dir,'images')
cfg.save.mode='manual'
if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
const service=await createServer(cfg)
let browser
try{
  await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const ctx=await browser.newContext({viewport:{width:1280,height:800}})
  const page=await ctx.newPage(),errors=[],outside=[],writes=[]
  page.setDefaultTimeout(9000)
  await ctx.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin,r=>r.abort())
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(/^https?:/.test(r.url()) && !r.url().startsWith(service.origin+'/'))outside.push(r.url());if(r.method()!=='GET'&&/draft|save/i.test(r.url()))writes.push(r.url().split('?')[0])})
  await page.goto(service.ticket());const f=page.frameLocator('iframe')
  const openFile=async name=>{const button=page.getByText(name,{exact:true}).first();await button.click()}
  if(await page.title()!=='折叠测试')await openFile('折叠测试.md')
  const b=(t)=>f.getByRole('button',{name:t,exact:true})
  const first=b('折叠：目录').first(),row=f.locator('.vditor-wysiwyg [data-lmd-fold]').first()
  try{await first.waitFor()}catch(e){console.log('diagnostics',await page.title(),errors,await f.locator('#guard').innerText(),await f.locator('#lmd-fold-controls').innerHTML(),await f.locator('.vditor-wysiwyg li').first().evaluate(el=>el.outerHTML));throw e}
  assert.equal(await f.locator('.lmd-disclosure').count(),3,'only two parents and one child should match')
  assert.equal(await f.locator('#guard').isVisible(),false,'no unsafe conversion prompt')
  const before=await stat(file);await first.click()
  await b('展开：目录').first().waitFor()
  assert.equal(await f.getByText('第一项',{exact:true}).first().isVisible(),false)
  assert.equal(await f.getByText('同名但独立',{exact:true}).first().isVisible(),true)
  await b('展开：目录').first().focus();await page.keyboard.press('ArrowRight')
  await b('折叠：嵌套').click();await first.click();await b('展开：目录').first().press('Enter')
  await b('展开：嵌套').waitFor()
  assert.equal(await f.getByText('深层内容',{exact:true}).first().isVisible(),false)
  if(out){await mkdir(out,{recursive:true});await page.screenshot({path:path.join(out,'toggle-desktop.png')})}
  await page.getByRole('button',{name:'即时渲染',exact:true}).click();await b('展开：嵌套').waitFor()
  await page.getByRole('button',{name:'分屏预览',exact:true}).click();await b('展开：嵌套').waitFor()
  assert.equal(await f.locator('textarea.vditor-sv').inputValue(),sample)
  await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()
  await b('展开：嵌套').press('Enter');await b('折叠：嵌套').press('ArrowLeft')
  await page.getByRole('button',{name:'退出阅读模式',exact:true}).click()
  await page.waitForTimeout(1300)
  assert.equal(await readFile(file,'utf8'),sample);assert.equal((await stat(file)).mtimeMs,before.mtimeMs)
  assert.equal(writes.length,0,'view interactions must not save a draft or write original')
  await page.getByRole('button',{name:'所见即所得',exact:true}).click();await b('展开：嵌套').waitFor()
  await b('展开：嵌套').press('Space');await b('折叠：嵌套').waitFor()
  const place=async (target,needle)=>{await target.evaluate((e,s)=>{const walker=document.createTreeWalker(e,NodeFilter.SHOW_TEXT); let n;while(n=walker.nextNode()){const i=n.data.indexOf(s);if(i<0)continue; e.closest('[contenteditable=true]')?.focus();const r=document.createRange();r.setStart(n,i+s.length);r.collapse(true);const selection=getSelection();selection.removeAllRanges();selection.addRange(r);return}throw Error('missing text '+s)},needle)}
  await place(row,'目录');await page.keyboard.type(' A');await b('折叠：目录 A').waitFor();await page.waitForTimeout(400)
  const item=f.getByText('第一项',{exact:true}).first();await place(item,'第一项')
  await page.keyboard.insertText(' B');await page.waitForTimeout(450)
  await b('折叠：目录 A').click();await b('展开：目录 A').click()
  await place(f.getByText('第一项 B',{exact:true}).first(),'第一项 B');await page.keyboard.press('Control+z')
  try{await f.locator('.vditor-wysiwyg').getByText('第一项',{exact:true}).first().waitFor()}catch(e){console.log('undo result:',await row.evaluate(el=>el.outerHTML),await f.locator('#guard').textContent());throw e}
  await place(f.getByText('第一项',{exact:true}).first(),'第一项');await page.keyboard.type(' C');await page.keyboard.press('Control+s')
  const expected=sample.replace(' 目录',' 目录 A').replace('第一项','第一项 C')
  for(let i=0;i<50&&await readFile(file,'utf8')!==expected;i++)await page.waitForTimeout(100)
  assert.equal(await readFile(file,'utf8'),expected)
  await b('折叠：目录').click();await openFile('另一篇.md');await b('折叠：目录').waitFor()
  assert.equal(await f.getByText('第二文档子项',{exact:true}).first().isVisible(),true)
  await openFile('折叠测试.md');await b('折叠：目录 A').waitFor()
  await page.reload();await b('折叠：目录 A').waitFor()
  await page.setViewportSize({width:390,height:844});await b('折叠：目录 A').click()
  await b('展开：目录 A').waitFor()
  const r=await b('展开：目录 A').boundingBox();assert.ok(r.width>=24&&r.height>=24&&r.x>=0&&r.x+r.width<=390)
  if(out)await page.screenshot({path:path.join(out,'toggle-narrow.png')})
  await page.setViewportSize({width:1280,height:800});await b('展开：目录 A').click()
  const last=f.getByText('结束。',{exact:true}).first();await place(last,'结束。');await page.keyboard.press('End');await page.keyboard.press('Enter')
  await b('更多格式').click();const insert=f.locator('[data-type=lmd-fold]');await insert.click()
  try{await b('折叠：折叠标题').waitFor()}catch(e){console.log('insert result',await f.locator('.vditor-wysiwyg > .vditor-reset').evaluate(el=>el.innerHTML.slice(-2000)),await f.locator('#lmd-fold-controls').innerHTML());throw e};await page.keyboard.press('Control+s')
  for(let i=0;i<50&&!(await readFile(file,'utf8')).includes('折叠标题');i++)await page.waitForTimeout(100)
  const final=await readFile(file,'utf8');assert.ok(final.includes('- '+mark+' 折叠标题\n  - 子项'));assert.ok(final.includes('第一项 C'));assert.equal(await readFile(other,'utf8'),second)
  const complex=path.join(notes,'折叠版式.md')
  const compound=['# 版式夹具','','## 保留 **粗体** 标题','','表外独立段落。','','- '+mark+' 父折叠','','  子段落与父标题对齐。','','  | A | B |','  | --- | --- |','  | X | Y |','','  '+fence+'text','  code stays','  '+fence,'','  - '+mark+' 内层折叠','    - 深层子项','','末段保持。','',fence+'text','# 本来不是标题',fence,''].join('\n')
  await writeFile(complex,compound);await openFile('折叠版式.md');await b('折叠：父折叠').waitFor()
  assert.equal(await f.locator('#guard').isVisible(),false,await f.locator('#guard').textContent())
  const geom=async (scope)=>await f.locator(scope+' li[data-lmd-fold]').first().evaluate(li=>{
    const textLeft=(e,text)=>{const walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let n;while(n=walk.nextNode()){const i=n.data.indexOf(text);if(i===-1)continue;const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);return r.getBoundingClientRect().left}throw Error(text)}
    const x=textLeft(li,'父折叠'), nested=textLeft(li,'内层折叠'), paragraph=li.querySelector(':scope > p'), table=li.querySelector(':scope > table'), code=li.querySelector(':scope > div[data-type=code-block],:scope > pre')
    return {x,nested,text:paragraph.getBoundingClientRect().x,table:table.getBoundingClientRect().x,code:code.getBoundingClientRect().x}
  })
  const align=measure=>{for(const part of ['text','table','code'])assert.ok(Math.abs(measure[part]-measure.x)<=5,JSON.stringify(measure));assert.ok(measure.nested-measure.x>=20&&measure.nested-measure.x<=35,JSON.stringify(measure))}
  align(await geom('.vditor-wysiwyg'))
  const h=f.locator('.vditor-wysiwyg h2').filter({hasText:'保留'})
  await h.locator('strong').evaluate(el=>{const t=el.firstChild,p=el.closest('[contenteditable=true]');p.focus();const r=document.createRange();r.selectNodeContents(t);const s=getSelection();s.removeAllRanges();s.addRange(r)})
  if(await insert.isHidden())await b('更多格式').click()
  await insert.click();try{await b('折叠：保留 粗体 标题').waitFor()}catch(e){console.log('conversion failure',errors,await f.locator('#guard').innerText(),await f.locator('.vditor-tip').allTextContents(),await f.locator('.vditor-wysiwyg > .vditor-reset').evaluate(el=>el.innerHTML.slice(0,1600)));throw e}
  const head=f.locator('.vditor-wysiwyg li[data-lmd-fold] h2').filter({hasText:'保留'})
  assert.equal(await head.locator('strong').textContent(),'粗体')
  await insert.click();assert.equal(await f.locator('.vditor-wysiwyg li[data-lmd-fold] h2').count(),1)
  await page.waitForTimeout(200)
  await page.keyboard.press('Control+z')
  await f.locator('.vditor-wysiwyg > .vditor-reset > h2').filter({hasText:'保留'}).waitFor()
  await f.locator('[data-type=redo]').click();await head.waitFor()
  await place(head,'标题');await page.keyboard.insertText('改');await page.waitForTimeout(220);await page.keyboard.press('Control+z')
  await b('折叠：保留 粗体 标题').waitFor();await place(head,'标题');await page.keyboard.insertText('续');await page.keyboard.press('Control+s')
  const converted=compound.replace('## 保留 **粗体** 标题','- ## '+mark+' 保留 **粗体** 标题续\n\n  - 子项')
  for(let i=0;i<45&&await readFile(complex,'utf8')!==converted;i++)await page.waitForTimeout(100)
  assert.equal(await readFile(complex,'utf8'),converted)
  await page.reload();await b('折叠：保留 粗体 标题续').waitFor()
  await page.getByRole('button',{name:'即时渲染',exact:true}).click();await b('折叠：父折叠').waitFor();assert.equal(await f.locator('#guard').isVisible(),false,await f.locator('#guard').textContent())
  await page.getByRole('button',{name:'分屏预览',exact:true}).click();await b('折叠：父折叠').waitFor();assert.equal(await f.locator('textarea.vditor-sv').inputValue(),converted)
  const area=f.locator('textarea.vditor-sv');await area.evaluate(el=>{const i=el.value.indexOf('# 本来不是标题');el.focus();el.setSelectionRange(i,i+8)})
  if(await insert.isHidden())await b('更多格式').click();await insert.click();assert.equal(await area.inputValue(),converted,'a source-code line must not be treated as a title')
  await page.getByRole('button',{name:'所见即所得',exact:true}).click();await b('折叠：父折叠').waitFor()
  await page.getByRole('button',{name:'更多',exact:true}).click();await page.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click();await b('折叠：父折叠').waitFor()
  const readerParent=f.locator('.vditor-preview li[data-lmd-fold]').filter({hasText:'父折叠'}).first()
  await readerParent.scrollIntoViewIfNeeded()
  await b('折叠：父折叠').press('Space')
  const readerClosed=f.locator('.vditor-preview li[data-lmd-fold=closed]').filter({hasText:'父折叠'})
  await readerClosed.waitFor();await readerClosed.scrollIntoViewIfNeeded()
  await b('展开：父折叠').press('Enter')
  await readerParent.locator('li[data-lmd-fold]').scrollIntoViewIfNeeded()
  await b('折叠：内层折叠').waitFor()
  await page.setViewportSize({width:390,height:844});await b('折叠：父折叠').waitFor();if(out)await page.screenshot({path:path.join(out,'toggle-compound-narrow.png')})
  // R02: a title is not a persistent fold identifier. Real edits to one of
  // two same-named branches must not move its sibling's collapsed state.
  await page.setViewportSize({width:1280,height:800})
  await page.getByRole('button',{name:'退出阅读模式',exact:true}).click()
  for(const mode of ['所见即所得','即时渲染']){
    await page.getByRole('button',{name:mode,exact:true}).click()
    const name=mode+'-同名折叠.md',targetFile=path.join(notes,name)
    const same=['# 同名折叠','','- '+mark+' SAME','  - FIRST_BRANCH','- '+mark+' SAME','  - SECOND_BRANCH','- '+mark+' LAST','  - LAST_BRANCH','','TAIL_KEEP',''].join('\n')
    await writeFile(targetFile,same)
    const search=page.getByRole('combobox',{name:'搜索文件'})
    await page.keyboard.press('Control+k');await search.fill(name);await page.getByRole('option',{selected:true}).click()
    await page.waitForFunction(n=>document.querySelector('.breadcrumb')?.title?.endsWith('/'+n),name)
    await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    await page.getByRole('button',{name:mode,exact:true}).click()
    await f.locator('html[data-mode='+(mode==='所见即所得'?'wysiwyg':'ir')+']').waitFor()
    const visible=f.locator((mode==='所见即所得'?'.vditor-wysiwyg':'.vditor-ir')+' > .vditor-reset:visible')
    const first=visible.locator('li[data-lmd-fold]').filter({hasText:'FIRST_BRANCH'}).first()
    await b('折叠：SAME').nth(1).click()
    const clickTitle=async(row,s)=>{
      await row.scrollIntoViewIfNeeded();const at=await row.evaluate((el,text)=>{
        const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n
        while(n=it.nextNode()){if(n.parentElement?.closest('[data-lmd-fold-token],.vditor-ir__marker'))continue;const i=n.data.indexOf(text);if(i<0)continue
          const r=document.createRange();r.setStart(n,i+text.length-1);r.setEnd(n,i+text.length);const b=r.getBoundingClientRect();if(b.width)return [b.right-b.width*.1,b.top+b.height/2]
        }throw Error('missing visible title '+text)
      },s);const iframe=await page.locator('iframe.lmd-editor').boundingBox();await page.mouse.click(iframe.x+at[0],iframe.y+at[1])
    }
    await clickTitle(first,'SAME');await page.keyboard.type('_FIRST')
    await b('折叠：SAME_FIRST').waitFor();await b('展开：SAME').waitFor()
    assert.equal(await visible.getByText('SECOND_BRANCH',{exact:true}).isVisible(),false)
    const second=visible.locator('li[data-lmd-fold]').filter({hasText:'SECOND_BRANCH'}).first()
    await clickTitle(second,'SAME');await page.keyboard.type('_SECOND')
    await b('展开：SAME_SECOND').waitFor();assert.equal(await visible.getByText('SECOND_BRANCH',{exact:true}).isVisible(),false)
    await page.keyboard.press('Control+s')
    const wanted=same.replace(' SAME',' SAME_FIRST').replace(' SAME\n',' SAME_SECOND\n')
    for(let i=0;i<45&&await readFile(targetFile,'utf8')!==wanted;i++)await page.waitForTimeout(100)
    assert.equal(await readFile(targetFile,'utf8'),wanted)
    await page.getByRole('button',{name:'分屏预览',exact:true}).click();await b('展开：SAME_SECOND').waitFor()
    assert.equal(await f.locator('textarea.vditor-sv').inputValue(),wanted)
  }
  assert.deepEqual(errors,[]);assert.deepEqual(outside,[])
  console.log('PASS: Windows Chrome actual LocalMD launch, three modes, nested/duplicate/plain/code, click/keyboard, no-write behavior, title and child editing, undo, save/reload, separate documents, 390px, toolbar insertion, rich heading conversion/undo, compound-content alignment and source fidelity.')
}finally{await browser?.close();await service.close();process.chdir(root);assert.equal(path.dirname(path.resolve(dir)),path.resolve(tmpdir()));assert.ok(path.basename(dir).startsWith('LocalMD-fold-ui-'));await rm(dir,{recursive:true,force:true,maxRetries:3})}
