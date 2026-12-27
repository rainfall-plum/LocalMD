// Actual Chromium media workflows against disposable notes, with a real loopback service.
// LOCALMD_BROWSER_EXECUTABLE may point at a local Chromium; optional LOCALMD_MEDIA_EVIDENCE stores images.
import assert from 'node:assert/strict'
import { mkdtemp,mkdir,readFile,writeFile,rm } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { checkGalleryRetry } from './gallery-read-retry.mjs'
import { parse } from 'yaml'
import { createServer } from '../dist/server/server.js'

const temp=await mkdtemp(path.join(os.tmpdir(),'lmd-image-flow-')),notes=path.join(temp,'notes'),out=process.env.LOCALMD_MEDIA_EVIDENCE
const normal='海湾 图.png',nested='航线(测试(2)).png',missing='无此文件.png'
const standardSource=['# 图集','','![海湾](<'+normal+'> "原图")','','![路线]('+nested+')','','![缺图]('+missing+')','','`![示例](示例.png)`','','操作记录。',''].join('\n')
const refPath='figure(2).png', altPath='panel_2%.png', hashFile='中文 #3 (v1)%.png', hashRef='中文 %233 (v1)%.png'
const referenceSource = ['![hash](<'+hashRef+'>)', '', '![比较 [第2组]](panel_2%.png)', String.raw`![图 \[A\]][snap]`, '', String.raw`[snap]: figure\(2\).png "原标题"`, '', "``跨行代码", "![代码示例](never-render.png) `", "尾部``", '', '文末保留。', ''].join('\n')
const sourceFor = width => standardSource + (width === 844 ? referenceSource : '')
const failures=[],results=[],errors=[];let service,browser
try{
 if(out)await mkdir(out,{recursive:true})
 await mkdir(notes);for(const width of [1360,390,844])await writeFile(path.join(notes,'图集-'+width+'.md'),sourceFor(width))
 const bytes=await sharp({create:{width:640,height:320,channels:3,background:'#99b1b4'}}).png().toBuffer()
 for(const name of [normal,nested,refPath,altPath,hashFile])await writeFile(path.join(notes,name),bytes)
 const cfg=parse(await readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'notes',path:notes,access:'edit'}];cfg.storage.stateDir=path.join(temp,'state');cfg.storage.imageDir=path.join(temp,'images');cfg.plantuml.enabled=false
 cfg.server.port=await new Promise((res,rej)=>{const s=net.createServer();s.once('error',rej);s.listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>res(n))})})
 service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})})
 for(const [w,h] of [[1360,850],[390,844],[844,390]]){
  const source=sourceFor(w)
  const context=await browser.newContext({viewport:{width:w,height:h},colorScheme:w===390?'dark':'light'})
  await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  const p=await context.newPage(),f=p.frameLocator('iframe'),btn=n=>p.getByRole('button',{name:n,exact:true}),dlg=()=>p.locator('dialog[open]')
  p.setDefaultTimeout(5000);p.on('pageerror',e=>errors.push(e.message))
  const shot=async(name)=>{if(out)await p.screenshot({path:path.join(out,w+'-'+name+'.png')})}
  const test=async(n,fn)=>{try{await fn();results.push(w+': '+n)}catch(e){failures.push(w+': '+n+' '+e.message?.slice(0,400));console.log('FAIL',failures.at(-1))}}
  await p.goto(service.ticket());await f.locator('.vditor-wysiwyg h1:visible').waitFor()
  await p.keyboard.press('Control+k');const search=p.getByRole('combobox',{name:'搜索文件'});await search.fill('图集-'+w+'.md');await p.getByRole('option').filter({hasText:'图集-'+w+'.md'}).click();await p.waitForFunction(name=>document.title===name,'图集-'+w);await f.locator('.vditor-wysiwyg h1:visible').waitFor()
  const take=f.getByRole('button',{name:'接管编辑',exact:true});if(await take.isVisible()){await take.click();await btn('确认接管').click();await take.waitFor({state:'hidden'})}
  await test('document image with nested parentheses decodes',async()=>{const target=f.locator('.vditor-wysiwyg img[alt="路线"][src^="blob:"]');await target.evaluate(im=>im.decode());assert.equal(await target.evaluate(im=>im.naturalWidth),640)})
  if(w===844) await test('WYS actually decodes the same percent and reference-definition images as the gallery',async()=>{
    for(const prefix of ['panel_2','figure','中文']){const img=f.locator('.vditor-wysiwyg img[data-lmd-src^="'+prefix+'"][src^="blob:"]');await img.waitFor();assert.equal(await img.evaluate(async el=>{await el.decode();return el.naturalWidth}),640)}
  })
  const gallery=async()=>{await btn('更多').click();await p.getByRole('menuitem',{name:'文档图片',exact:true}).click();await dlg().getByRole('heading',{name:'文档图片'}).waitFor()}
  if(w===1360)await test('isolated per-image retry: healthy sibling, repeated error, focus, stale response, blob cleanup and bytes',()=>checkGalleryRetry({
    page:p,gallery,notes,imageDir:cfg.storage.imageDir,file:'图集-'+w+'.md',other:'图集-390.md',A:normal,B:nested,bytes
  }))
  await gallery();await dlg().getByRole('button',{name:'预览 '+normal,exact:true}).waitFor();await dlg().getByRole('status').waitFor({state:'hidden'});await shot('gallery')
  if(w===844) await test('gallery matches reference definition and nested alt; multiline inline-code sample omitted',async()=>{
    for(const file of [altPath,refPath,hashRef]){const thumb=dlg().getByRole('button',{name:'预览 '+file,exact:true});await thumb.waitFor();assert.equal(await thumb.locator('img').evaluate(async img=>{await img.decode();return img.naturalWidth}),640)}
    assert.equal(await dlg().getByText('never-render.png',{exact:true}).count(),0)
  })
  await test('gallery matches rendered image with nested parentheses',async()=>assert.equal(await dlg().getByRole('button',{name:'预览 '+nested,exact:true}).count(),1))
  await test('missing image is identified; code example omitted',async()=>{const card=dlg().locator('article').filter({has:p.getByText(missing,{exact:true})});await card.locator('.bad').waitFor();assert.match(await card.locator('.bad').innerText(),/未找到|不存在|找不到/);assert.equal(await dlg().getByText('示例.png',{exact:true}).count(),0)})
  await test('preview actual size, fit, Escape restores clicked thumbnail',async()=>{const thumb=dlg().getByRole('button',{name:'预览 '+normal});await thumb.click();const region=dlg().getByRole('region',{name:'图片内容'});await region.locator('img').evaluate(im=>im.decode());await dlg().getByRole('button',{name:'查看原始尺寸'}).click();assert.equal(await region.locator('img').evaluate(im=>im.getBoundingClientRect().width),640);await dlg().getByRole('button',{name:'适应窗口'}).click();await shot('preview');await p.keyboard.press('Escape');assert.ok(await thumb.evaluate(el=>el===document.activeElement))})
  await test('proposal cancel preserves source and returns to opener',async()=>{const choice=dlg().locator('article').filter({hasText:normal}).getByRole('button',{name:'改用集中副本'});await choice.click();await dlg().getByRole('heading',{name:'确认图片引用'}).waitFor();await p.keyboard.press('Escape');assert.ok(await choice.evaluate(el=>el===document.activeElement))})
  await test('replace only target, preserving all other source bytes',async()=>{
    const choice=dlg().locator('article').filter({hasText:nested}).getByRole('button',{name:'改用集中副本'})
    const guard=f.getByText(/此模式会调整 Markdown 格式，已保护原文/).first()
    const wasProtected=await guard.isVisible()
    if(w===1360)assert.ok(wasProtected,'desktop fixture exercises the initial source conversion protection')
    await choice.click();await dlg().getByRole('button',{name:'应用到编辑区'}).click();await dlg().waitFor({state:'hidden'})
    if(wasProtected){
      await guard.waitFor()
      await f.getByText(/图片引用已应用。当前文档无法无损记录这一步的撤销/).first().waitFor()
    }
    await btn('分屏预览').click();const area=f.locator('textarea.vditor-sv:visible');const content=await area.inputValue()
    const asset=content.match(/!\[路线\]\(([^)]+)\)/)?.[1]
    assert.ok(asset && /[a-f0-9]{64}/.test(asset),'managed target written');assert.equal(content,source.replace(nested,asset))
    await area.fill(source);await btn('所见即所得').click()
  })
  if(await dlg().isVisible())await p.keyboard.press('Escape')
  await test('file input and ordinary clipboard image both insert exactly once into split source',async()=>{
    await btn('分屏预览').click()
    const area=f.locator('textarea.vditor-sv:visible');await area.waitFor();assert.equal(await area.inputValue(),source)
    await area.press('Control+End');await area.press('Enter')
    const waitUpload=()=>p.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname.endsWith('/images'),{timeout:5500})
    const [upload]=await Promise.all([waitUpload(),f.locator('input[type=file]').setInputFiles({name:'相机 图.png',mimeType:'image/png',buffer:bytes})]);assert.ok(upload.ok())
    const first=(await upload.json()).path
    const untilText=async text=>{await area.evaluate(async (el,s)=>{
      for(let i=0;i<90&&!el.value.includes(s);i++)await new Promise(r=>setTimeout(r,35))
    },text);assert.ok((await area.inputValue()).includes(text))}
    await untilText('![相机 图]('+first+')')
    const [paste]=await Promise.all([waitUpload(),area.evaluate((el,raw)=>{
      const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array(raw)],'剪贴 图.png',{type:'image/png'}))
      el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}))
    },[...bytes])]);assert.ok(paste.ok())
    const second=(await paste.json()).path;await untilText('![剪贴 图]('+second+'#localmd-scale=85)')
    const result=await area.inputValue();assert.equal(result.split('![相机 图]').length,2);assert.equal(result.split('![剪贴 图]').length,2)
    assert.equal(first,second,'identical bytes reuse one managed asset');await area.fill(source)
  })
  await context.close()
 }
 for(const w of [1360,390,844])assert.equal(await readFile(path.join(notes,'图集-'+w+'.md'),'utf8'),sourceFor(w))
 console.log(JSON.stringify({passed:results.length,results,failures,errors},null,2))
 if(out)await writeFile(path.join(out,'media-result.json'),JSON.stringify({results,failures,errors},null,2))
 assert.deepEqual(failures,[]);assert.deepEqual(errors,[])
}finally{await browser?.close();await service?.close();await rm(temp,{recursive:true,force:true})}
