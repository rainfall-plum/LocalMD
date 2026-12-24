// Long-document position across modes and real iframe/document changes. No production data.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm,stat,utimes} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {once} from 'node:events'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const temp=await mkdtemp(path.join(tmpdir(),'LocalMD-split-position-')), notes=path.join(temp,'notes')
const longName='Long.md', shortName='Short.md'
const long='# Long\n\n'+Array.from({length:420},(_,i)=>(i===370?'## Checkpoint\n\n':'')+'P'+String(i+1).padStart(4,'0')+' 书目审校 Alpha reference.').join('\n\n')+'\n'
const short='# Short\n\n[访问目标](Long.md#checkpoint)\n'
const getPort=async(port=0)=>{const s=net.createServer().listen(port,'127.0.0.1');await once(s,'listening');const bound=s.address().port;await new Promise(r=>s.close(r));return bound}
const probe=e=>({top:e.scrollTop,extent:e.scrollHeight-e.clientHeight,ratio:e.scrollTop/Math.max(1,e.scrollHeight-e.clientHeight)})
const originDir=process.cwd()
let service,browser,port
try{
  await mkdir(notes);const a=path.join(notes,longName),b=path.join(notes,shortName)
  await writeFile(a,long);await writeFile(b,short);await utimes(a,new Date(),new Date(Date.now()+1500))
  const stamps=await Promise.all([a,b].map(async f=>(await stat(f,{bigint:true})).mtimeNs))
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')})
  cfg.lan.sharesFile=path.join(temp,'shares.yaml');cfg.save.mode='manual';cfg.ui.mode='wysiwyg';cfg.plantuml.enabled=false
  if(process.env.LOCALMD_STAGED_ROOT)process.chdir(path.resolve(process.env.LOCALMD_STAGED_ROOT))
  port=await getPort();cfg.server.port=port;service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'light'})
  page.setDefaultTimeout(6500)
  const errors=[],writes=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(r.method()!=='GET'&&/\/(content|drafts|history)\b/.test(new URL(r.url()).pathname))writes.push(r.method()+' '+new URL(r.url()).pathname)})
  await page.context().route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,route=>{errors.push('unexpected external request');return route.abort()})
  await page.goto(service.ticket());const f=page.frameLocator('iframe.lmd-editor')
  const wy=f.locator('.vditor-wysiwyg > .vditor-reset:visible'),src=f.locator('textarea.vditor-sv:visible'),preview=f.locator('.vditor-preview:visible')
  const turn=m=>page.getByRole('button',{name:m,exact:true}).click()
  const open=async n=>{const box=page.getByRole('combobox',{name:'搜索文件'});await box.fill(n);await page.getByRole('option').first().waitFor();await box.press('Enter');await page.locator('.breadcrumb [aria-current=page]').filter({hasText:n}).waitFor()}
  const tab=async n=>{await page.locator('.tab-name').filter({hasText:n}).click();await page.locator('.breadcrumb [aria-current=page]').filter({hasText:n}).waitFor()}
  const until=async(p,msg)=>{const end=performance.now()+6000;while(performance.now()<end){if(await p())return;await page.waitForTimeout(40)}assert.fail(msg)}
  const checkAligned=async label=>{await preview.getByText('P0420 书目审校 Alpha reference.',{exact:true}).waitFor({state:'attached'});await until(async()=>{const [s,p]=await Promise.all([src.evaluate(probe),preview.evaluate(probe)]);return s.ratio>.32&&s.ratio<.75&&Math.abs(s.ratio-p.ratio)<.08},label);console.log(label,JSON.stringify([await src.evaluate(probe),await preview.evaluate(probe)]))}
  const wheel=async(l,n)=>{const box=await l.boundingBox();assert.ok(box);await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.wheel(0,n)}
  await wy.getByText('P0420 书目审校 Alpha reference.',{exact:true}).waitFor({state:'attached'})
  await wheel(wy,Math.round((await wy.evaluate(probe)).extent*.52))
  await until(async()=>Math.abs((await wy.evaluate(probe)).ratio-.52)<.03,'real source scroll')
  await turn('分屏预览');await checkAligned('nonzero mode switch')
  const x=await src.evaluate(probe);await wheel(preview,1700)
  await until(async()=>Math.abs(x.ratio-(await preview.evaluate(probe)).ratio)>.08,'viewer can scroll independently')
  const moved=await preview.evaluate(probe);await page.waitForTimeout(420)
  assert.equal((await preview.evaluate(probe)).top,moved.top,'manual preview position is not pulled back')
  assert.equal((await src.evaluate(probe)).top,x.top)
  await wheel(src,940);await until(async()=>{const s=await src.evaluate(probe),p=await preview.evaluate(probe);return s.top>x.top+500&&Math.abs(s.ratio-p.ratio)<.08},'normal source-driven sync remains')
  const id=new URL(page.url()).searchParams.get('doc');await until(async()=>page.evaluate(id=>{const p=JSON.parse(sessionStorage.getItem('localmd.pos.'+id)||'null');return p?.mode==='sv'&&p.ratio>.52},id),'current position persisted')
  await open(shortName);await turn('分屏预览');await preview.getByRole('link',{name:'访问目标'}).waitFor()
  assert.equal((await src.evaluate(probe)).top,0);assert.equal((await preview.evaluate(probe)).top,0)
  await tab(longName);await checkAligned('restored nonzero after other document')
  await turn('即时渲染');await turn('分屏预览');await turn('即时渲染');await turn('分屏预览')
  await checkAligned('rapid mode changes')
  await tab(shortName);const jump=preview.getByRole('link',{name:'访问目标'});await jump.waitFor();await jump.click()
  await page.locator('.breadcrumb [aria-current=page]').filter({hasText:longName}).waitFor()
  const target=preview.getByRole('heading',{name:'Checkpoint',exact:true})
  await target.waitFor({state:'attached'})
  const visible=()=>target.evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest('.vditor-preview').getBoundingClientRect();return r.top>=p.top-1&&r.bottom<=p.bottom+1})
  await until(visible,'cross-document checkpoint wins over remembered reading position')
  await page.waitForTimeout(350);assert.ok(await visible(),'first alignment does not override an explicit jump')
  await tab(shortName)
  await page.getByRole('button',{name:'全文搜索',exact:true}).click()
  const dialog=page.getByRole('dialog'),query=dialog.getByRole('textbox',{name:'搜索正文'})
  await dialog.getByRole('button',{name:'输入即搜',exact:true}).click();await dialog.getByRole('group',{name:'打开结果模式'}).getByRole('button',{name:'分屏预览',exact:true}).click()
  await query.fill('P0340');await query.press('Enter');await dialog.locator('.library-hit').first().click()
  await src.waitFor()
  await until(()=>src.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)==='P0340'),'search retains the selected source match')
  await until(async()=>{const line=preview.getByText('P0340 书目审校 Alpha reference.',{exact:true})
    if(!await line.count())return false
    return line.evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest('.vditor-preview').getBoundingClientRect();return r.bottom>p.top&&r.top<p.bottom})
  },'renderer shows the matching paragraph on first split paint after a search jump')
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);assert.equal(await readFile(a,'utf8'),long);assert.equal(await readFile(b,'utf8'),short)
  assert.deepEqual(await Promise.all([a,b].map(async f=>(await stat(f,{bigint:true})).mtimeNs)),stamps)
  await page.context().close();console.log('PASS 420 paragraphs: first alignment, independent preview, normal source sync, stored-position reopen, short document, rapid switches, explicit anchor, exact search selection and preview, original bytes and mtime.')
}finally{
  await browser?.close();await service?.close();process.chdir(originDir)
  if(port)assert.equal(await getPort(port),port,'random loopback port released')
  assert.equal(path.dirname(path.resolve(temp)),path.resolve(tmpdir()));assert.ok(path.basename(temp).startsWith('LocalMD-split-position-'));await rm(temp,{recursive:true,force:true,maxRetries:4})
}
