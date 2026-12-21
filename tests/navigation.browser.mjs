// Navigation regressions in the production bundle, without opening the user's notes.
import assert from 'node:assert/strict'
import sharp from 'sharp'
import net from 'node:net'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp, mkdir, rm, utimes, writeFile} from 'node:fs/promises'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'
const fixture=await mkdtemp(path.join(tmpdir(),'LocalMD-nav-'))
const folder=path.join(fixture,'notes')
const archive=path.join(folder,'资料')
await mkdir(archive,{recursive:true})
for(let n=0;n<12;n++) await Promise.all(Array.from({length:100},(_,i)=>{
  const k=(n*100+i).toString().padStart(4,'0')
  return writeFile(path.join(archive,k+' 日志.md'),'# 记录 '+k+'\n\n本地文件。\n')
}))
const home=path.join(folder,'导览.md')
await writeFile(home,'# 导览\n\n## 概要\n\n本地导航验收。\n')
await utimes(home,new Date(),new Date(Date.now()+1500))
const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})
const cfg=loadConfig('localmd.example.yaml')
cfg.server.port=port
cfg.roots=[{id:'notes',path:folder,access:'edit'}]
Object.assign(cfg.storage,{stateDir:path.join(fixture,'state'),imageDir:path.join(fixture,'images')})
const project=process.cwd()
if(process.env.LOCALMD_STAGED_ROOT) process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
const service=await createServer(cfg)
let browser
try{
 await service.app.listen({port,host:'127.0.0.1'})
 browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
 const context=await browser.newContext({viewport:{width:1440,height:900},colorScheme:'light'})
 const external=[],errors=[]
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{external.push(r.request().url());return r.abort()})
 const page=await context.newPage()
 const navCapture=process.env.LOCALMD_POPUP_CAPTURE
 const navShots=navCapture&&path.join(project,'docs','screenshots','popup-review',navCapture)
 if(navShots) await mkdir(navShots,{recursive:true})
 const shot=async(name)=>{if(navShots) await page.screenshot({path:path.join(navShots,name+'.png'),animations:'disabled'})}
 page.setDefaultTimeout(9000)
 page.on('pageerror',e=>errors.push(e.message))
 await page.goto(service.ticket())
 const current=page.locator('.breadcrumb [aria-current=page]')
 await current.filter({hasText:'导览.md'}).waitFor()
 assert.equal(await page.title(),'导览','browser tab shows the document name without app name or extension')
 // A host-page selection must never tint the entire iframe. Inner text must remain selectable.
 const editor=page.locator('iframe.lmd-editor')
 const heading=editor.contentFrame().locator('h1').filter({hasText:'导览'})
 await heading.waitFor()
 const editorBounds=await editor.boundingBox()
 const pixel={left:Math.round(editorBounds.x+editorBounds.width-38),top:Math.round(editorBounds.y+77),width:1,height:1}
 const color=async()=>[...await sharp(await page.screenshot()).extract(pixel).raw().toBuffer()]
 const unselected=await color()
 await editor.evaluate(el=>{const range=document.createRange();range.selectNode(el);const s=getSelection();s.removeAllRanges();s.addRange(range)})
 assert.deepEqual(await color(),unselected,'selecting the outer editor element must not tint the iframe')
 await page.evaluate(()=>getSelection().removeAllRanges())
 assert.equal(await heading.evaluate(el=>{const range=document.createRange();range.selectNodeContents(el);const s=getSelection();s.removeAllRanges();s.addRange(range);const value=s.toString();s.removeAllRanges();return value}),'导览')
 const splitter=page.getByRole('separator',{name:'调整侧栏宽度'})
 assert.equal(await splitter.getAttribute('aria-valuenow'),'250')
 await splitter.focus(); await splitter.press('ArrowRight')
 assert.equal(await splitter.getAttribute('aria-valuenow'),'258')
 const box=await splitter.boundingBox()
 await page.mouse.move(box.x+box.width/2,250);await page.mouse.down();await page.mouse.move(box.x+box.width/2+44,250,{steps:4});await page.mouse.up()
 assert.equal(await splitter.getAttribute('aria-valuenow'),'302')
 await page.getByRole('button',{name:'收起侧栏',exact:true}).click()
 await page.reload();await page.getByRole('button',{name:'展开侧栏',exact:true}).click()
 assert.equal(await splitter.getAttribute('aria-valuenow'),'302')
 assert.equal(await page.locator('aside > .tree-body .file-row').count(),0,'tree starts folded')
 await page.getByRole('button',{name:'展开目录',exact:true}).click()
 assert.ok(await page.locator('aside .tree-row').count()<110,'large directory must be virtualized')
 const tree=page.locator('aside > .tree-body')
 // Explicitly scroll away from the active file. A watcher refresh must not pull the list back.
 await tree.evaluate(el=>el.scrollTop=1650)
 const scrolled=await tree.evaluate(el=>el.scrollTop);assert.ok(scrolled>0,'large, explicitly expanded tree scrolls')
 const catalog=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/catalog'&&r.ok())
 await writeFile(path.join(archive,'新发现.md'),'# 新发现\n')
 await catalog
 await page.waitForFunction(()=>document.querySelector('.section-heading .count')?.textContent==='1202')
 assert.ok(Math.abs(await tree.evaluate(el=>el.scrollTop)-scrolled)<65,'watcher refresh must retain manual browsing position')
 await page.keyboard.press('Control+k')
 const search=page.getByRole('combobox',{name:'搜索文件'})
 await search.fill('资料/001')
 await page.getByRole('option').first().waitFor()
 assert.equal(await page.getByRole('option').count(),10)
 await shot('file-search')
 await search.press('ArrowDown');const target=(await page.getByRole('option',{selected:true}).locator('.file-caption, .file-caption-short').textContent()).trim()
 await search.press('Enter');await current.filter({hasText:target}).waitFor()
 assert.equal(await page.title(),target.replace(/\.(?:md|markdown)$/i,''),'browser tab follows the selected file without extension')
 await page.getByRole('navigation',{name:'打开的文档'}).waitFor()
 await page.getByRole('button',{name:'保存原文件：已同步',exact:true}).waitFor()
 await page.locator('.tab.current').click({button:'middle'})
 await current.filter({hasText:'导览.md'}).waitFor()
 assert.equal(await page.getByRole('navigation',{name:'打开的文档'}).count(),0)
 // Ctrl+K must work while the sandbox owns keyboard focus (not just in the host).
 await page.getByRole('button',{name:'分屏预览',exact:true}).click()
 const area=page.frameLocator('iframe').locator('textarea:visible').first()
 await area.focus();await area.press('Control+k')
 await page.waitForFunction(()=>document.activeElement?.getAttribute('role')==='combobox')
 assert.equal(await search.evaluate(el=>document.activeElement===el),true)
 await search.fill('not-present');await page.getByText('没有匹配的文件',{exact:true}).waitFor()
 await search.press('Escape')
 assert.equal(await search.getAttribute('aria-expanded'),'false')
 const more=page.getByRole('button',{name:'更多',exact:true})
 await more.click();await page.getByRole('menuitemcheckbox',{name:'全宽显示'}).click()
 await more.click();assert.equal(await page.getByRole('menuitemcheckbox',{name:'全宽显示'}).getAttribute('aria-checked'),'true')
 await page.keyboard.press('End');await page.keyboard.press('Enter')
 await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape')
 assert.equal(await more.evaluate(el=>document.activeElement===el),true)
 await page.setViewportSize({width:390,height:720})
 await page.getByRole('button',{name:'展开侧栏',exact:true}).click()
 assert.equal(await page.locator('main').getAttribute('inert'),'')
 await page.getByRole('button',{name:'收起侧栏',exact:true}).click()
 assert.equal(await page.locator('main').getAttribute('inert'),null)
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await page.setViewportSize({width:320,height:310})
 await more.click()
 const popup=page.getByRole('menu',{name:'文档操作'})
 const popupBox=await popup.boundingBox()
 const scroll=await popup.evaluate(el=>({height:el.clientHeight,content:el.scrollHeight}))
 assert.ok(popupBox.x>=-1&&popupBox.y>=-1&&popupBox.x+popupBox.width<=321&&popupBox.y+popupBox.height<=311,
   'more menu stays inside a short 320px-wide window')
 assert.ok(scroll.content>scroll.height,'long menu scrolls in a short window')
 await shot('more-menu-320px')
 await popup.getByRole('menuitem').first().press('End')
 const last=popup.getByRole('menuitem',{name:'快捷键说明'})
 assert.equal(await last.evaluate(el=>document.activeElement===el),true,'last item remains keyboard reachable when clipped')
 await page.keyboard.press('Escape')
 assert.equal(await more.evaluate(el=>document.activeElement===el),true,'Escape restores the menu opener')
 assert.deepEqual(errors,[]);assert.deepEqual(external,[])
 console.log('Navigation Chromium passed: 1202 files, watcher scroll, virtual list, keyboard search, splitter, multi-tabs, focus, responsive layout.')
} finally {process.chdir(project);await browser?.close();await service.close();await rm(fixture,{recursive:true,force:true,maxRetries:3})}
