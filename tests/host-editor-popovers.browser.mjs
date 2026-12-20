// Real keyboard/pointer routing between the sandbox and the outer workspace.
// This test never reads or writes configured user notes.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'

const temp=await mkdtemp(path.join(tmpdir(),'localmd-host-overlays-'))
const shots=process.env.LOCALMD_OVERLAY_EVIDENCE, states=[]
const sample='# Station\n\nParagraph with text.\n\n## Next heading\n\nSecond paragraph.\n\n```js\nconst answer = 42;\n```\n'
let browser
try{
 if(shots)await mkdir(shots,{recursive:true})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 for(const [w,h,touch] of [[1440,900,false],[390,844,true],[320,350,false]]){
  const id=w+'x'+h,root=path.join(temp,id),notes=path.join(root,'notes'),file=path.join(notes,'Station.md')
  await mkdir(notes,{recursive:true});await writeFile(file,sample)
  const cfg=parse(await readFile(new URL('../localmd.example.yaml',import.meta.url),'utf8'))
  cfg.roots=[{id:'notes',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
  cfg.server.port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port))})})
  const service=await createServer(cfg);let ctx
  try{
   await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
   ctx=await browser.newContext({viewport:{width:w,height:h},hasTouch:touch,locale:'zh-CN'})
   const blocked=[],errors=[]
   await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{blocked.push(r.request().url());return r.abort()})
   const p=await ctx.newPage();p.setDefaultTimeout(3500);p.on('pageerror',e=>errors.push(e.message))
   await p.goto(service.ticket())
   const frame=p.frameLocator('iframe.lmd-editor'),pane=frame.locator('.vditor-wysiwyg > .vditor-reset')
   const panel=frame.locator('.vditor-wysiwyg > .vditor-panel--none').first(),headings=frame.locator('.vditor-toolbar__item .vditor-hint:has(>button[data-tag])')
   const hit=loc=>touch?loc.tap():loc.click(), b=name=>p.getByRole('button',{name,exact:true})
   const more=b('更多'),history=b('版本历史'),dialog=p.getByRole('dialog')
   const step=name=>states.push(id+' '+name)
   const draw=async name=>{if(shots)await p.screenshot({path:path.join(shots,id+'-'+name+'.png'),animations:'disabled'})}
   const restore=async opener=>{await p.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});assert.ok(await opener.evaluate(e=>e===document.activeElement))}
   const edit=pane.locator('p').first()
   await hit(edit);await panel.locator('button').first().waitFor()
   await p.keyboard.press('End');await p.keyboard.insertText(' draft')
   await edit.filter({hasText:'text. draft'}).waitFor();await p.locator('.save-state:not(:disabled)').waitFor()
   await panel.waitFor();await draw('editor-active');step('draft and actions visible')
   // Desktop settings use the sidebar. On small screens first exercise the
   // drawer and open settings without closing the background editor.
   if(w<800){await hit(b('展开侧栏'));await p.locator('.shade').waitFor();await panel.waitFor({state:'hidden'});step('drawer hides edit strip')}
   const settings=b('设置')
   await hit(settings);await dialog.waitFor();await draw('settings')
   await panel.waitFor({state:'hidden'});step('settings dismiss edit strip')
   await restore(settings)
   if(w<800){await p.keyboard.press('Escape');await b('展开侧栏').waitFor()}
   await panel.waitFor({state:'hidden'});step('no stale return, opener restored')
   await hit(pane.locator('h2'));await panel.getByLabel('标题锚点').waitFor()
   await hit(history);await dialog.waitFor();await panel.waitFor({state:'hidden'});await restore(history);step('heading properties to history and back')
   await hit(edit);await panel.waitFor();await hit(more);await p.getByRole('menu').waitFor();await panel.waitFor({state:'hidden'})
   await p.getByRole('menuitem',{name:'文档信息',exact:true}).click();await dialog.waitFor();await restore(more);step('menu to document info')
   const headingButton=frame.locator('button[data-type=headings]')
   await hit(headingButton);await headings.waitFor()
   await hit(history);await dialog.waitFor();await headings.waitFor({state:'hidden'});await restore(history);step('headings dropdown dismissed')
   const code=pane.locator('[data-type=code-block]').first();await hit(code.locator(':scope > .vditor-wysiwyg__preview > code'))
   await panel.getByRole('button',{name:'代码语言'}).click();const picker=frame.getByRole('combobox',{name:'搜索代码语言'});await picker.waitFor()
   await hit(history);await dialog.waitFor();await picker.waitFor({state:'hidden'});await panel.waitFor({state:'hidden'});await restore(history);step('language picker dismissed without choosing')
   await hit(edit);await panel.waitFor();await p.keyboard.press('Control+s');await p.getByRole('button',{name:/保存原文件：已写入原文件/}).waitFor()
   assert.equal(await readFile(file,'utf8'),sample.replace('text.','text. draft'));assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);step('re-edit and exact saved Markdown')
  }finally{await ctx?.close();await service.close()}
 }
 console.log('PASS host/editor overlay handoff',JSON.stringify(states))
}finally{await browser?.close();await rm(temp,{recursive:true,force:true})}
