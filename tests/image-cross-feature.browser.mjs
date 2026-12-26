// Distinct image/clipboard/history cross-feature cases on the real browser.
// Native browser clipboard and actual mouse/key events; Linux headless is NOT
// evidence of Windows system clipboard, Explorer or IME behavior.
import assert from 'node:assert/strict'
import net from 'node:net';import {once} from 'node:events'
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright';import sharp from 'sharp'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js';import {createServer} from '../dist/server/server.js'
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-image-cross-')),notes=path.join(root,'notes')
const marker='#localmd-scale=85',md=ref=>'![image]('+ref+marker+')',encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const ticks=String.fromCharCode(96).repeat(3)
const prefix='# Intro\n\n[link](#target)\n\n- KEEP\n\n| X | Y |\n| --- | --- |\n| 1 | 2 |\n\n'+ticks+'js\nconst n = 1;\n'+ticks+'\n\nBASE\n'
const source={NewWys:prefix,NewIr:prefix,Chain:'BEFORE\n\n![one](sample.png)\n\n![two](sample.png)\n\nAFTER\n',
  Structure:'| K | V |\n| --- | --- |\n| k | v |\n\n![structural](sample.png)\n\n- TAIL\n',
  TocFence:'# Example\n\n<!-- localmd:toc:start -->\n\n- [Example](#example)\n\n<!-- localmd:toc:end -->\n\n![structural](sample.png)\n\n'+ticks+'js\nconst keep = 1;\n'+ticks+'\n',
  Drag:'PREFIXleft\n\n![drag](sample.png)\n\nrightSUFFIX\n',Pending:'PENDING\n',History:'HISTORY\n'}
const evidence=[],wanted=process.argv.slice(2)
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const wait=async(fn,label,ms=9000)=>{
  const end=Date.now()+ms;while(Date.now()<end){const x=await fn();if(x)return x;await sleep(35)}throw Error(label)
}
const sha=b=>createHash('sha256').update(b).digest('hex')
let app,browser,ctx
try{
 await fs.mkdir(notes);for(const [name,value] of Object.entries(source))await fs.writeFile(path.join(notes,name+'.md'),encode(value))
 const png=await sharp({create:{width:112,height:56,channels:3,background:'#639486'}}).png().toBuffer()
 const sourcePNG=path.join(notes,'sample.png');await fs.writeFile(sourcePNG,png)
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'));cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
 cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.save.mode='manual';cfg.save.draftDelayMs=150;cfg.ui.mode='wysiwyg'
 const sock=net.createServer().listen(0,'127.0.0.1');await once(sock,'listening');cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
 app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
 browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
 ctx=await browser.newContext({viewport:{width:1440,height:1000}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:app.origin})
 const isSave=r=>r.method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content')
 const isUpload=r=>r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/images')
 async function run(id,round,fn){
  if(wanted.length&&!wanted.includes(round)&&!wanted.includes(id))return
  const p=await ctx.newPage(),f=p.frameLocator('iframe.lmd-editor'),rec={id,round,stage:'start',errors:[],writes:0,images:[]}
  p.setDefaultTimeout(10000);p.on('pageerror',e=>rec.errors.push(e.message));p.on('request',r=>{if(isSave(r))rec.writes++})
  await p.route(u=>/^https?:/.test(u.href)&&u.origin!==app.origin,r=>{rec.errors.push('external request');return r.abort()})
  await p.addInitScript(()=>{window.realInput=[];for(const t of ['paste','keydown','click'])window.addEventListener(t,e=>window.realInput.push({t,key:e.key,real:e.isTrusted,files:e.clipboardData?.files.length}),true)})
  const recordEvents=async()=>{
   const events=(await Promise.all(p.frames().map(fr=>fr.evaluate(()=>{const events=window.realInput||[];window.realInput=[];return events}).catch(()=>[])))).flat()
   rec.realInputs??={}
   for(const e of events)if(e.real)rec.realInputs[e.t]=(rec.realInputs[e.t]||0)+1
  }
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const btn=name=>p.getByRole('button',{name,exact:true})
  const open=async name=>{
   await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(name+'.md')
   await p.getByRole('option').filter({has:p.getByText(name+'.md',{exact:true})}).first().click()
   await p.waitForFunction(n=>document.title===n,name);await ready()
  }
  const modes={wys:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
  const change=async kind=>{await recordEvents();await btn(modes[kind]).click();await ready()}
  const pane=(kind='wys')=>kind==='sv'?f.locator('textarea.vditor-sv:visible'):f.locator('.vditor-'+(kind==='wys'?'wysiwyg':'ir')+' > .vditor-reset:visible')
  const image=(ref,kind='wys')=>pane(kind).locator('img[data-lmd-src="'+ref+'"][src^="blob:"]')
  const end=async (text,kind='wys')=>{await pane(kind).getByText(text,{exact:true}).click();await p.keyboard.press('End')}
  const raw=name=>fs.readFile(path.join(notes,name+'.md'))
  const save=async(name,value)=>{
   await Promise.all([p.waitForResponse(r=>isSave(r.request())&&r.ok()),p.keyboard.press('Control+s')])
   const actual=await raw(name);assert.deepEqual(actual,encode(value),rec.stage+' exact Markdown bytes '+JSON.stringify(actual.toString('utf8')))
   assert.deepEqual(await fs.readFile(sourcePNG),png)
  }
  const verifyArchived=async ref=>{
   const archived=path.resolve(notes,ref),b=await fs.readFile(archived)
   assert.equal(path.basename(archived,'.png'),sha(b));const raw=x=>sharp(x).removeAlpha().raw().toBuffer()
   assert.deepEqual(await raw(b),await raw(png));rec.images.push({ref,sha:sha(b)})
  }
  const clipboard=()=>p.evaluate(raw=>navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([new Uint8Array(raw)],{type:'image/png'})})]),[...png])
  const paste=async(kind='wys')=>{
   const prior=await pane(kind).locator('img[data-lmd-paste-scale]').count()
   await clipboard();const sent=p.waitForResponse(r=>isUpload(r.request())&&r.ok());await p.keyboard.press('Control+v')
   const {path:ref}=await (await sent).json()
   await pane(kind).locator('img[data-lmd-paste-scale]').nth(prior).waitFor()
   await image(ref+marker,kind).last().waitFor();await image(ref+marker,kind).last().evaluate(im=>im.decode())
   await verifyArchived(ref);return ref
  }
  const textPoint=async (text,end,kind='wys')=>{
   const [x,y]=await pane(kind).evaluate((el,{text,end})=>{
    let n;const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT)
    while(n=it.nextNode()){
     const i=n.data.indexOf(text),block=n.parentElement.closest('p');if(i<0||!block||block.parentElement!==el)continue
     const r=document.createRange(),offset=i+(end?text.length-1:0);r.setStart(n,offset);r.setEnd(n,offset+1)
     const b=r.getBoundingClientRect();return [b.x+b.width*(end?.92:.08),b.y+b.height/2]
    }throw Error('cannot point at '+text)
   },{text,end})
   const host=await p.locator('iframe.lmd-editor').boundingBox();return {x:host.x+x,y:host.y+y}
  }
  const clickAt=async(text,end,kind='wys')=>{const pos=await textPoint(text,end,kind);await p.mouse.click(pos.x,pos.y)}
  const guard=async(kind='wys')=>{
   if(!await pane(kind).evaluate(el=>el.isContentEditable)){
    throw Error('fixture conversion-protected: '+await f.locator('#guard').innerText())
   }
  }
  try{
   await p.goto(app.ticket());await ready()
   await fn({p,f,rec,ready,btn,modes,open,change,pane,image,end,raw,save,clipboard,paste,verifyArchived,textPoint,clickAt,guard,recordEvents})
   await recordEvents()
   assert.ok(rec.realInputs.keydown>0,'actual browser keyboard input')
   if(id.startsWith('new-image-text-')||id==='image-history-rename'||id==='upload-switch-settings')assert.ok(rec.realInputs.paste>0,'trusted browser paste')
   assert.deepEqual(rec.errors,[]);rec.pass=true
  }catch(e){rec.error=e.stack;process.exitCode=1}
  finally{
   rec.finalTitle=await p.title().catch(()=>null)
   if(!rec.pass)rec.snapshot=await p.locator('body').innerText().then(x=>x.slice(0,2000)).catch(()=>null)
   await p.close();evidence.push(rec);console.log(JSON.stringify({id,round,pass:rec.pass,stage:rec.stage,error:rec.error,writes:rec.writes,images:rec.images}))
  }
 }
 for(const kind of ['wys','ir'])await run('new-image-text-'+kind,'R1',async a=>{
  const name=kind==='wys'?'NewWys':'NewIr';await a.open(name);await a.change(kind);await a.guard(kind)
  a.rec.stage='paste-image-then-immediate-multiline'
  await a.end('BASE',kind);const ref=await a.paste(kind)
  // Immediately paste real multiline text into the image-created blank row.
  await a.p.evaluate(s=>navigator.clipboard.writeText(s),'A\n\nB\nC')
  await a.p.keyboard.press('Control+v')
  const expected=prefix+'\n'+md(ref)+'\n\nA\n\nB\nC\n'
  await a.save(name,expected)
  a.rec.stage='delete-paragraph-seam-adjacent-to-new-image'
  const bc=a.pane(kind).locator(':scope > p').filter({hasText:/^B\s+C$/})
  await bc.scrollIntoViewIfNeeded();const [x,y]=await bc.evaluate(p=>{
   const it=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);let n
   while(n=it.nextNode()){const i=n.data.indexOf('B');if(i<0)continue
    const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);const box=r.getBoundingClientRect();return [box.x+box.width*.08,box.y+box.height/2]}
   throw Error('B character not found')
  })
  const host=await a.p.locator('iframe.lmd-editor').boundingBox();await a.p.mouse.click(host.x+x,host.y+y)
  const caret=await a.pane(kind).evaluate(el=>{
   const s=getSelection(),r=s.getRangeAt(0),n=s.anchorNode,block=(n instanceof Element?n:n.parentElement).closest('p')
   if(!block)return {text:'',prefix:'',collapsed:s.isCollapsed}
   const before=document.createRange();before.selectNodeContents(block);before.setEnd(r.startContainer,r.startOffset)
   return {text:block.textContent.replace(/\u200b/g,''),prefix:before.toString().replace(/\u200b/g,''),collapsed:s.isCollapsed}
  })
  a.rec.caretBeforeDelete=caret;assert.equal(caret.collapsed,true);assert.match(caret.text,/^B\s+C$/);assert.equal(caret.prefix,'')
  await a.p.keyboard.press('Backspace')
  const merged=expected.replace('A\n\nB\nC','A\nB\nC')
  await a.save(name,merged)
  await a.p.keyboard.press('Control+z');await a.save(name,expected)
  await a.p.keyboard.press('Control+y');await a.save(name,merged)
  await a.change('sv');assert.equal(await a.pane('sv').inputValue(),merged)
  await a.change('wys');await a.guard('wys')
  const inspect=()=>a.pane().evaluate(el=>[...el.children].map(n=>({tag:n.tagName,text:n.textContent,html:n.innerHTML.slice(0,350)})))
  const adjacentSource=()=>a.pane().locator(':scope > p').filter({hasText:/^A\s+B\s+C$/})
  await adjacentSource().waitFor()
  a.rec.beforeImageClick=(await inspect()).slice(-4)
  // Select and delete precisely the just-inserted image; the A/B/C edit is
  // not in that history command, and unchanged code/table bytes stay exact.
  a.rec.stage='delete-pasted-image-and-undo'
  await a.image(ref+marker).click();await a.f.locator('#lmd-image-selection:visible').waitFor()
  a.rec.beforeImageDelete=(await inspect()).slice(-4)
  await a.p.keyboard.press('Delete')
  a.rec.afterImageDelete=(await inspect()).slice(-4)
  await adjacentSource().waitFor()
  const removed=merged.replace(md(ref)+'\n\n','')
  await a.save(name,removed);await a.p.keyboard.press('Control+z')
  await a.image(ref+marker).waitFor();await a.save(name,merged)
  await a.p.keyboard.press('Control+y');await a.image(ref+marker).waitFor({state:'detached'});await a.save(name,removed)
  await a.p.keyboard.press('Control+z');await a.image(ref+marker).waitFor();await a.save(name,merged)
  await a.recordEvents();await a.p.reload();await a.ready();await a.change('sv');assert.equal(await a.pane('sv').inputValue(),merged)
 })
 await run('consecutive-boundaries','R1',async a=>{
  await a.open('Chain');await a.change('wys');await a.guard()
  const old=()=>a.pane().locator('img[alt="one"],img[alt="two"]')
  await old().nth(1).waitFor()
  a.rec.stage='skip-two-images'
  await a.clickAt('AFTER',false);await a.p.keyboard.press('Backspace')
  assert.equal(await a.pane().evaluate(()=>getSelection().anchorNode.parentElement.closest('p').textContent.trim()),'BEFORE')
  await a.p.keyboard.press('Delete')
  assert.equal(await a.pane().evaluate(()=>getSelection().anchorNode.parentElement.closest('p').textContent.trim()),'AFTER')
  await a.pane().locator('img[alt="one"]').click();await a.p.keyboard.press('ArrowRight')
  assert.equal(await a.pane().evaluate(()=>getSelection().anchorNode.parentElement.closest('p').textContent.trim()),'AFTER')
  await a.pane().locator('img[alt="two"]').click();await a.p.keyboard.press('ArrowLeft')
  assert.equal(await a.pane().evaluate(()=>getSelection().anchorNode.parentElement.closest('p').textContent.trim()),'BEFORE')
  assert.equal(await old().count(),2);assert.equal(a.rec.writes,0)
  await a.pane().locator('img[alt="two"]').click();await a.p.keyboard.press('Delete')
  await a.save('Chain',source.Chain.replace('![two](sample.png)\n\n',''))
  await a.p.keyboard.press('Control+z');await old().nth(1).waitFor();await a.save('Chain',source.Chain)
 })
 for(const [id,name] of [['image-between-table-and-list','Structure'],['image-between-toc-and-fence','TocFence']])await run(id,'R1',async a=>{
  await a.open(name);await a.change('wys');await a.guard()
  a.rec.stage='structural-neighbors'
  const im=a.pane().locator('img[alt=structural][src^="blob:"]')
  const removed=source[name].replace('![structural](sample.png)\n\n','')
  await im.click();await a.f.locator('#lmd-image-selection:visible').waitFor();await a.p.keyboard.press('Delete')
  assert.ok(await a.pane().evaluate(el=>getSelection().isCollapsed&&el.contains(getSelection().anchorNode)))
  if(name==='Structure')assert.equal(await a.pane().locator('table').count(),1)
  else assert.equal(await a.pane().locator('[data-lmd-toc-marker]').count(),2)
  assert.equal(await a.pane().locator('ul').count(),1)
  await a.save(name,removed)
  await a.p.keyboard.press('Control+z');await im.waitFor();await a.save(name,source[name])
  await a.p.keyboard.press('Control+y');await im.waitFor({state:'detached'});await a.save(name,removed)
  await a.p.keyboard.press('Control+z');await im.waitFor();await a.save(name,source[name])
 })
 await run('backward-mouse-range','R1',async a=>{
  await a.open('Drag');await a.change('wys');await a.guard()
  // Actual reversed drag, beginning after "right" and ending before "left",
  // spans the image. No programmatic Selection assignment or forged click.
  const from=await a.textPoint('right',true),to=await a.textPoint('left',false)
  await a.p.mouse.move(from.x,from.y);await a.p.mouse.down();await a.p.mouse.move(to.x,to.y,{steps:16});await a.p.mouse.up()
  const range=await a.pane().evaluate(el=>{const s=getSelection(),r=s.getRangeAt(0);return {text:s.toString(),collapsed:s.isCollapsed,includesImage:r.intersectsNode(el.querySelector('img'))}})
  a.rec.range=range;assert.equal(range.collapsed,false);assert.equal(range.includesImage,true)
  assert.ok(range.text.includes('left')&&range.text.includes('right'))
  assert.equal(await a.f.locator('#lmd-image-selection:visible').count(),0,'mouse range is not an atomic image click')
  await a.p.keyboard.press('Control+c')
  const copied=await a.p.evaluate(()=>navigator.clipboard.readText())
  a.rec.copied=copied;assert.ok(copied.includes('left')&&copied.includes('right'));assert.ok(!copied.includes('PREFIX')&&!copied.includes('SUFFIX'))
  // Intentionally do not delete a mixed range; confirm the succeeding
  // normal text caret/deletion cannot reuse the stale range or erase image.
  await a.clickAt('SUFFIX',true);await a.p.keyboard.press('Backspace')
  await a.save('Drag',source.Drag.replace('rightSUFFIX','rightSUFFI'));assert.equal(await a.pane().locator('img').count(),1)
  await a.p.keyboard.press('Control+z');await a.save('Drag',source.Drag)
 })
 await run('upload-switch-settings','R1',async a=>{
  await a.open('Pending');await a.change('wys');await a.guard();await a.end('PENDING')
  let release,notify
  const held=new Promise(r=>release=r),seen=new Promise(r=>notify=r)
  const handler=async r=>{if(!isUpload(r.request()))return r.fallback();notify();await held;await r.continue()}
  await a.p.route('**/images',handler)
  try{
   await a.clipboard();const sent=a.p.waitForResponse(r=>isUpload(r.request())&&r.ok());sent.catch(()=>{})
   await a.p.keyboard.press('Control+v');await seen
   a.rec.stage='while-real-upload-held'
   // The host should disable edit modes/save while uploading, not silently
   // transfer a queued result into a newly remounted editor.
   for(const label of Object.values(a.modes))await wait(()=>a.btn(label).isDisabled(),'editing mode not disabled during real upload')
   assert.equal(await a.raw('Pending').then(x=>x.equals(encode(source.Pending))),true)
   const settings=a.btn('设置')
   if(await settings.isEnabled()){
    await settings.click()
    if(await a.p.getByRole('dialog',{name:'设置',exact:true}).isVisible())await a.p.keyboard.press('Escape')
   }
   release();const ref=(await (await sent).json()).path
   await wait(()=>a.btn(a.modes.sv).isEnabled(),'upload still blocks modes')
   const has=await a.pane().locator('img[data-lmd-src="'+ref+marker+'"]').count()
   if(!has){
    // A modal intentionally invalidated the editing intent. The original
    // remains unmodified; retry explicitly at the desired caret.
    assert.deepEqual(await a.raw('Pending'),encode(source.Pending));await a.end('PENDING')
    const retry=await a.paste();assert.equal(retry,ref)
   }else {await a.image(ref+marker).waitFor();await a.verifyArchived(ref)}
   await a.p.keyboard.type('TAIL');const expected='PENDING\n\n'+md(ref)+'\n\nTAIL\n'
   await a.save('Pending',expected)
   for(const kind of ['ir','sv','wys','sv','wys']){await a.change(kind);if(kind==='sv')assert.equal(await a.pane(kind).inputValue(),expected);else await a.image(ref+marker,kind).waitFor()}
   assert.deepEqual(await a.raw('Pending'),encode(expected))
  }finally{release();await a.p.unroute('**/images',handler)}
 })
 await run('image-history-rename','R2',async a=>{
  await a.open('History');await a.change('wys');await a.guard();await a.end('HISTORY')
  const ref=await a.paste()
  a.rec.stage='draft-with-scaled-image'
  const drafted=a.p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/drafts/')&&r.ok()&&r.request().postData()?.includes('FIRST'))
  await a.p.keyboard.type('FIRST');await drafted
  const first='HISTORY\n\n'+md(ref)+'\n\nFIRST\n'
  assert.deepEqual(await a.raw('History'),encode(source.History))
  await a.recordEvents();await a.p.locator('.path-copy-button').focus();await a.p.keyboard.press('Alt+w')
  const keep=a.btn('保留草稿并关闭');await keep.waitFor();await keep.click()
  await a.open('History');await a.btn('查看草稿').click()
  const drafts=a.p.getByRole('dialog',{name:'恢复草稿'});await drafts.getByRole('group',{name:'草稿列表'}).getByRole('button').first().click()
  await drafts.getByRole('button',{name:'恢复到编辑区',exact:true}).click();await drafts.waitFor({state:'hidden'})
  await a.change('wys');await a.image(ref+marker).waitFor();await a.save('History',first)
  const image=a.image(ref+marker),selected=()=>a.f.locator('.vditor-wysiwyg .vditor-panel--none:visible input:visible').nth(2)
  a.rec.stage='image-title-and-additional-text'
  await image.click();await selected().fill('Second title');await sleep(180)
  await a.end('FIRST');await a.p.keyboard.type(' SECOND')
  const second=first.replace(md(ref),'![image]('+ref+marker+' "Second title")').replace('FIRST\n','FIRST SECOND\n')
  await a.save('History',second)
  a.rec.stage='history-restore-previous-scaled-reference'
  await a.btn('版本历史').click()
  const dialog=a.p.locator('dialog[open]')
  await dialog.getByRole('button',{name:'恢复此版本',exact:true}).waitFor()
  await dialog.getByRole('button',{name:'恢复此版本',exact:true}).click()
  await Promise.all([a.p.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/restore')&&r.ok()),a.btn('确认写入原文件').click()])
  await wait(async()=>encode(first).equals(await a.raw('History')),'history restore bytes')
  await a.ready();await a.image(ref+marker).waitFor()
  // Actual external rename on isolated filesystem: current doc identity,
  // archived references, history and displayed content should survive.
  a.rec.stage='rename-after-history-restore'
  const id=new URL(a.p.url()).searchParams.get('doc')
  await fs.rename(path.join(notes,'History.md'),path.join(notes,'HistoryRenamed.md'))
  await wait(async()=>await a.p.title()==='HistoryRenamed','renamed title not refreshed')
  if(id)assert.equal(new URL(a.p.url()).searchParams.get('doc'),id)
  await a.change('sv');assert.equal(await a.pane('sv').inputValue(),first)
  await a.change('ir');await a.image(ref+marker,'ir').waitFor()
  await a.change('wys');await a.image(ref+marker).waitFor()
  await a.recordEvents();await a.p.reload();await a.ready();await a.change('sv');assert.equal(await a.pane('sv').inputValue(),first)
  assert.deepEqual(await a.raw('HistoryRenamed'),encode(first))
  assert.equal(sha(await fs.readFile(path.resolve(notes,ref))),a.rec.images[0].sha)
 })
}finally{
 await ctx?.close();await browser?.close();await app?.close()
 if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(evidence,null,2))
 assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^localmd-image-cross-/);await fs.rm(root,{recursive:true,force:true,maxRetries:4})
}
