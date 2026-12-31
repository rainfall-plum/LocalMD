// Native Chrome: resize a mixed-language table heading, not the Markdown itself.
// Run after npm run build. All user gestures target an isolated disposable workspace.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {createServer} from '../dist/server/server.js'

const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'LocalMD-header-wrap-')),root=path.join(tmp,'notes'),file=path.join(root,'wrap.md')
const header='说明 标识符 AlphaBetaGammaDeltaEpsilon'
const raw='\ufeff# Wrap fixture\r\n\r\n| **'+header+'** | Status |\r\n| :---: | ---: |\r\n| A | B |\r\n\r\n## Unrelated table\r\n\r\n| Unrelated | Table |\r\n| --- | --- |\r\n| 1 | 2 |\r\n'
let browser,service
try {
  await fs.mkdir(root);await fs.writeFile(file,raw)
  const mtime=(await fs.stat(file,{bigint:true})).mtimeNs
  const cfg=parse(await fs.readFile('localmd.example.yaml','utf8'))
  cfg.roots=[{id:'wrap',path:root,access:'edit'}];cfg.save.mode='manual'
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan={host:'auto',port:17681,sharesFile:path.join(tmp,'shares.yaml')};cfg.logging.enabled=cfg.plantuml.enabled=false
  cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({channel:'chrome',headless:true})
  const ctx=await browser.newContext({viewport:{width:1200,height:850}});await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  const p=await ctx.newPage();p.setDefaultTimeout(7000)
  const errors=[],writes=[],sizes=[]
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{const url=new URL(r.url()).pathname;if(r.method()==='PUT'&&url.endsWith('/table-widths'))sizes.push(r.postDataJSON().widths);if(!['GET','HEAD'].includes(r.method())&&/\/(content|drafts)(\/|$)/.test(url))writes.push(url)})
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const f=p.frameLocator('iframe.lmd-editor'),grip=f.locator('.lmd-table-width-grip')
  const heads=pane=>f.locator('.vditor-'+pane+' > .vditor-reset:visible table').first().locator('th')
  const wait=async(fn,msg)=>{const end=Date.now()+5000;do{if(await fn())return;await p.waitForTimeout(50)}while(Date.now()<end);throw Error(msg)}
  const sample=cell=>cell.evaluate(c=>{
    const b=c.getBoundingClientRect(),cs=getComputedStyle(c),walker=document.createTreeWalker(c,NodeFilter.SHOW_TEXT)
    const rs=[];while(walker.nextNode()){const r=document.createRange();r.selectNodeContents(walker.currentNode);rs.push(...[...r.getClientRects()].filter(v=>v.width>.5&&v.height>0))}
    return {w:Math.round(b.width),lines:new Set(rs.map(r=>Math.round(r.top))).size,
      outside:rs.some(r=>r.left<b.left-1||r.right>b.right+1),align:cs.textAlign,whiteSpace:cs.whiteSpace}
  })
  const check=(s,w,align,where)=>{assert.ok(Math.abs(s.w-w)<=2&&s.lines>=2&&!s.outside&&s.align===align,where+' '+JSON.stringify({s,w,align}))}
  async function resize(pane,px){
    const hs=heads(pane),cell=hs.first();await cell.scrollIntoViewIfNeeded()
    assert.ok(await cell.evaluate(c=>c.isContentEditable),pane+' not editable: '+await f.locator('#guard').textContent());const init=await sample(cell),next=(await hs.nth(1).boundingBox()).width
    await wait(async()=>{const r=await cell.boundingBox();await p.mouse.move(r.x+r.width-12,r.y+r.height/2);await p.mouse.move(r.x+r.width-2,r.y+r.height/2);return grip.isVisible()},'no '+pane+' separator')
    const b=await grip.boundingBox(),x=b.x+b.width/2,y=b.y+b.height/2,prior=sizes.length
    await p.mouse.move(x,y);await p.mouse.down();await p.mouse.move(x+px-init.w,y,{steps:8})
    await wait(async()=>Math.abs((await sample(cell)).w-px)<=2,'drag did not reach width '+px)
    const live=await sample(cell);assert.equal(sizes.length,prior)
    console.log(pane,'before',init,'during drag',live)
    const save=p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/table-widths'));await p.mouse.up();assert.equal((await save).status(),200)
    check(live,px,init.align,'during '+pane);check(await sample(cell),px,init.align,'after '+pane)
    assert.ok(Math.abs((await hs.nth(1).boundingBox()).width-next)<=2);assert.equal(sizes.length,prior+1)
    return init.align
  }
  await p.goto(service.ticket());await ready()
  const align=await resize('wysiwyg',114)
  const switchMode=async name=>{await p.getByRole('button',{name,exact:true}).click();await ready()}
  const retained=async(pane,w,label)=>{
    const hs=heads(pane)
    await wait(async()=>Math.abs((await sample(hs.first())).w-w)<=2,label+' width')
    check(await sample(hs.first()),w,align,label)
    const untouched=f.locator('.vditor-'+pane+' > .vditor-reset:visible table').nth(1).locator('th').first()
    assert.equal((await sample(untouched)).whiteSpace,'nowrap',label+' untouched header')
    console.log('PASS',label)
  }
  await switchMode('即时渲染');await retained('ir',114,'saved header in IR')
  await resize('ir',82)
  await switchMode('分屏预览');await retained('preview',82,'split preview')
  await switchMode('所见即所得');await retained('wysiwyg',82,'return to WYS')
  await p.getByRole('button',{name:'更多',exact:true}).click();await p.getByRole('menuitemcheckbox',{name:'阅读模式',exact:true}).click()
  await retained('preview',82,'owner reader');await p.reload();await ready();await retained('wysiwyg',82,'reload')
  assert.equal(await fs.readFile(file,'utf8'),raw);assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,mtime)
  assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
  console.log('PASS mixed CJK/English + unbroken token, native WYS/IR gestures, alignment, neighbors, independent table, file and mtime')
} finally {
  await browser?.close();await service?.close()
  const checked=await fs.realpath(tmp);assert.equal(path.dirname(checked).toLowerCase(),(await fs.realpath(os.tmpdir())).toLowerCase());assert.ok(path.basename(checked).startsWith('LocalMD-header-wrap-'));await fs.rm(checked,{recursive:true,force:true,maxRetries:4})
}
