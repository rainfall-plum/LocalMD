// Actual preference selection, real editor surfaces and native input; only synthetic files.
import assert from 'node:assert/strict'
import net from 'node:net'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,rm,stat,utimes,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const cwd=process.cwd(),tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-image-alignment-')),notes=path.join(tmp,'notes')
const marked='data-lmd-standalone-image',image=alt=>'!['+alt+'](sample.png)'
const mixed=['# Edge cases',image('solo'),'prefix '+image('between')+' suffix',
  image('double-a')+' '+image('double-b'),'**bold** '+image('emphasis'),'$x+1$ '+image('formula'),
  '[label](#x) '+image('alongside-link'),'['+image('linked')+'](#x)',
  'LITERAL: '+String.fromCharCode(96)+image('code-literal')+String.fromCharCode(96),image('solo-two'),
].join('\n\n')+'\n'
const simple=['# Simple','Before',image('edit'),'After'].join('\n\n')+'\n'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const file=name=>path.join(notes,name), mixedFile=file('Layout.md'),editFile=file('Edit.md'),png=file('sample.png')
const stamp=async f=>(await stat(f,{bigint:true})).mtimeNs
async function reserve(port){const s=net.createServer().listen(port,'127.0.0.1');try{await once(s,'listening');return s.address().port}finally{await new Promise(r=>s.close(r))}}
let browser,service,port
try{
  await mkdir(notes);await writeFile(mixedFile,bytes(mixed));await writeFile(editFile,bytes(simple))
  const pngBytes=await sharp({create:{width:56,height:28,channels:3,background:'#427e92'}}).png().toBuffer()
  await writeFile(png,pngBytes);await utimes(mixedFile,new Date(),new Date(Date.now()+1000))
  const initial=await Promise.all([mixedFile,editFile,png].map(stamp))
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  cfg.server.port=port=await reserve(0);service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  const page=await browser.newPage({viewport:{width:1280,height:800},colorScheme:'dark'})
  page.setDefaultTimeout(7000)
  const f=page.frameLocator('iframe.lmd-editor'),button=name=>page.getByRole('button',{name,exact:true}),errors=[],writes=[]
  await page.context().route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{errors.push('unexpected external request');return r.abort()})
  const isSave=r=>r.method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content')
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(isSave(r))writes.push(r.url())})
  await page.goto(service.ticket())
  const modes=[['所见即所得','.vditor-wysiwyg'],['即时渲染','.vditor-ir'],['分屏预览','.vditor-preview']]
  const pane=cls=>f.locator(cls+' > .vditor-reset:visible')
  const choose=async name=>{
    await button('设置').click();const dlg=page.getByRole('dialog',{name:'设置',exact:true})
    await dlg.getByRole('tab',{name:'编辑与保存',exact:true}).click();await dlg.getByRole('radio',{name,exact:true}).click()
    await page.keyboard.press('Escape');await dlg.waitFor({state:'hidden'})
  }
  const geometry=async mode=>{
    const box=pane(mode),expected=['solo','between','double-a','double-b','emphasis','formula','alongside-link','linked','solo-two']
    await box.locator('img[alt=solo-two][src^="blob:"]').waitFor({state:'attached'})
    return box.evaluate(async(el,{expected,marked})=>{
      const res={}
      for(const alt of expected){
        const im=el.querySelector('img[alt="'+alt+'"]');if(!im)throw Error('not rendered: '+alt)
        await im.decode();const p=im.closest('p'),a=p.getBoundingClientRect(),b=im.getBoundingClientRect()
        const available=a.width-b.width
        if(available<80||b.width<=0)throw Error('unexpected image/paragraph width for '+alt)
        res[alt]={marked:p.hasAttribute(marked),x:b.x-a.x,fraction:(b.x-a.x)/available}
      }
      if(el.querySelector('img[alt="code-literal"]'))throw Error('code was interpreted as an image')
      return res
    },{expected,marked})
  }
  const base=new Map()
  for(const [label,fraction] of [['左对齐',0],['居中',.5],['右对齐',1]]){
    await choose(label)
    for(const [name,cls] of modes){
      await button(name).click();const geo=await geometry(cls)
      if(fraction===0)base.set(cls,geo)
      for(const [image,value] of Object.entries(geo)){
        const pure=image==='solo'||image==='solo-two'
        assert.equal(value.marked,pure,label+' '+name+' '+image)
        if(pure)assert.ok(Math.abs(value.fraction-fraction)<.025,name+' '+image+' '+JSON.stringify(value))
        else assert.ok(Math.abs(value.x-base.get(cls)[image].x)<2,label+' shifted mixed/linked '+image+' in '+name)
      }
    }
  }
  await button('更多').click();await page.getByRole('menuitemcheckbox',{name:'阅读模式'}).click()
  const reading=await geometry('.vditor-preview');assert.ok(Math.abs(reading.solo.fraction-1)<.025)
  assert.equal(reading.linked.marked,false);assert.equal(reading.between.marked,false)
  await page.keyboard.press('Escape');await page.reload();await f.locator('#editor[data-image-align=right]').waitFor({state:'attached'})
  assert.ok(Math.abs((await geometry('.vditor-wysiwyg')).solo.fraction-1)<.025)
  assert.deepEqual(await Promise.all([mixedFile,editFile,png].map(stamp)),initial);assert.equal(writes.length,0)
  const search=page.getByRole('combobox',{name:'搜索文件'});await search.fill('Edit.md');await page.getByRole('option').filter({hasText:'Edit.md'}).click()
  await button('所见即所得').click()
  const wy=pane('.vditor-wysiwyg'),pic=wy.locator('img[alt=edit]'),p=wy.locator('p').filter({has:page.locator('img[alt=edit]')})
  await pic.waitFor();await wy.locator('p['+marked+'] img[alt=edit]').waitFor()
  // Click the real caret line at its left edge and type before the image.
  await p.click({position:{x:2,y:6}});await page.keyboard.press('Home');await page.keyboard.type('X')
  await wy.locator('p:not(['+marked+'])').filter({hasText:'X'}).locator('img[alt=edit]').waitFor()
  const save=async()=>{const ok=page.waitForResponse(r=>isSave(r.request())&&r.ok());await page.keyboard.press('Control+KeyS');await ok}
  await save();assert.deepEqual(await readFile(editFile),bytes(simple.replace(image('edit'),'X'+image('edit'))))
  await page.keyboard.press('Control+z');await wy.locator('p['+marked+'] img[alt=edit]').waitFor()
  await save();assert.deepEqual(await readFile(editFile),bytes(simple))
  assert.equal(writes.length,2);assert.deepEqual(await readFile(mixedFile),bytes(mixed));assert.deepEqual(await readFile(png),pngBytes)
  assert.deepEqual(await Promise.all([mixedFile,png].map(stamp)),[initial[0],initial[2]]);assert.deepEqual(errors,[])
  await page.context().close();console.log('PASS 3 native modes × 3 alignments; two pure images, 7 inline/linked exceptions, code literal; reading/reload; actual typing/undo, two Ctrl+S writes, exact BOM+CRLF and PNG.')
}finally{
  await browser?.close();await service?.close();process.chdir(cwd)
  if(port)assert.equal(await reserve(port),port,'port released')
  assert.equal(path.dirname(tmp),path.resolve(tmpdir()));assert.ok(path.basename(tmp).startsWith('LocalMD-image-alignment-'))
  await rm(tmp,{recursive:true,force:true,maxRetries:4})
}