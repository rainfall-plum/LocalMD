// Real owner settings, LocalMD service, and editor iframe. Uses disposable notes.
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {parse} from 'yaml'
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import assert from 'node:assert/strict'
const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-context-pref-')),notes=path.join(dir,'notes'),file=path.join(notes,'fixture.md')
const source=['# Alpha','Paragraph','- One\n- Two','[Link](https://example.invalid/test)','```txt\nplain code\n```'].join('\n\n')+'\n'
const errors=[],writes=[],passes=[]
let service,browser
try {
  await mkdir(notes);await writeFile(file,source);const originalTime=(await stat(file,{bigint:true})).mtimeNs
  const cfg=parse(await readFile(new URL('../localmd.example.yaml',import.meta.url),'utf8'))
  cfg.roots=[{id:'fixture',path:notes,access:'edit'}];cfg.plantuml.enabled=false;cfg.save.mode='manual'
  Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  cfg.lan.sharesFile=path.join(dir,'shares.yaml')
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})
  const ctx=await browser.newContext({viewport:{width:1260,height:850}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  const p=await ctx.newPage();p.setDefaultTimeout(7000);p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(['PUT','POST'].includes(r.method())&&/\/(content|draft)$/.test(new URL(r.url()).pathname))writes.push(r.url())})
  const f=p.frameLocator('iframe.lmd-editor'),pane=f.locator('.vditor-wysiwyg > .vditor-reset'),panel=f.locator('.vditor-wysiwyg > .vditor-panel--none[data-top]')
  const prop=kind=>f.getByRole('group',{name:kind,exact:true}),btn=name=>p.getByRole('button',{name,exact:true})
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor(),dialog=p.getByRole('dialog',{name:'设置'})
  const setting=dialog.getByRole('switch',{name:'自动显示块属性窗'}),block=dialog.getByRole('switch',{name:'块状编辑'})
  const settings=async()=>{await btn('设置').click();await dialog.getByRole('tab',{name:'编辑与保存'}).click()}
  const close=async()=>{await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})}
  const absent=async()=>{await p.waitForTimeout(350);assert.equal(await panel.isVisible(),false)}
  const heading=pane.getByRole('heading',{name:'Alpha'}),link=pane.getByRole('link',{name:'Link'})
  await p.goto(service.ticket());await ready()
  await heading.click();await prop('标题属性').waitFor();assert.ok(await panel.locator('[data-type=down]').isVisible())
  passes.push('default click opens heading and move actions')
  await settings();assert.equal(await setting.getAttribute('aria-checked'),'true');await setting.click()
  assert.equal(await block.getAttribute('aria-checked'),'false');await block.click();assert.equal(await setting.getAttribute('aria-checked'),'false')
  await close()
  for(const target of [heading,pane.getByText('Paragraph',{exact:true}),pane.getByText('Two',{exact:true}),link]){
    await target.click();await absent()
  }
  passes.push('disabled: heading, paragraph, list and link stay closed after native refresh')
  const paragraph=pane.getByText('Paragraph',{exact:true})
  const rect=await paragraph.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);const b=r.getBoundingClientRect();return {left:b.left,top:b.top,width:b.width,height:b.height}})
  const frameRect=await p.locator('iframe.lmd-editor').boundingBox()
  const x=frameRect.x+rect.left+rect.width/2,y=frameRect.y+rect.top+rect.height/2
  await p.mouse.dblclick(x,y)
  await p.mouse.click(x,y,{button:'right'})
  const conversionMenu=f.getByRole('menu',{name:'转换选中内容'})
  await conversionMenu.waitFor()
  assert.ok(await conversionMenu.getByRole('menuitem',{name:'转为行内代码'}).isVisible())
  await p.keyboard.press('Escape');await conversionMenu.waitFor({state:'hidden'})
  await absent()
  passes.push('manual right-click menu survives automatic panel opt-out without writing content')
  const launch=f.getByRole('button',{name:'块操作',exact:true});await launch.click()
  await f.getByRole('listbox',{name:'文档块'}).waitFor();await p.keyboard.press('Escape')
  passes.push('explicit block commands independent of automatic panel')
  await heading.click();await p.keyboard.press('Alt+Enter')
  await prop('标题属性').waitFor();assert.ok(await prop('标题属性').getByRole('textbox').evaluate(el=>el===document.activeElement))
  await p.keyboard.press('Escape');await link.click();await absent()
  await f.locator('.vditor-toolbar button[data-type=link]').click();await prop('链接属性').waitFor()
  assert.ok(await prop('链接属性').getByRole('textbox',{name:'链接地址'}).evaluate(el=>el===document.activeElement))
  await p.keyboard.press('Escape');await prop('链接属性').waitFor({state:'hidden'})
  passes.push('Alt+Enter and explicit link tool still focus the intended field')
  const code=pane.locator('[data-type=code-block]');await code.locator('.vditor-wysiwyg__preview > code').click()
  await absent();await f.locator('#lmd-code-tools').getByRole('button').waitFor()
  await p.keyboard.press('Alt+Enter');await f.getByRole('button',{name:'代码语言',exact:true}).waitFor()
  assert.ok(await f.getByRole('button',{name:'代码语言',exact:true}).evaluate(el=>el===document.activeElement))
  passes.push('code hover/copy and explicit code-language picker unaffected')
  await p.reload();await ready();await heading.click();await absent();await settings()
  assert.equal(await setting.getAttribute('aria-checked'),'false');assert.equal(await block.getAttribute('aria-checked'),'true')
  await setting.click();await close();await heading.click();await prop('标题属性').waitFor()
  passes.push('reload persistence and re-enable without editing Markdown')
  await btn('即时渲染').click();await f.locator('.vditor-ir > .vditor-reset:visible').waitFor()
  await btn('分屏预览').click();assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),source)
  assert.equal(await readFile(file,'utf8'),source);assert.equal((await stat(file,{bigint:true})).mtimeNs,originalTime)
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
  passes.push('three-mode transitions, source bytes, mtime, no draft/original writes or runtime errors')
  console.log('PASS auto-context-panel: '+passes.length+'/'+passes.length,passes)
} finally {
  await browser?.close();await service?.close();await rm(dir,{recursive:true,force:true})
}
