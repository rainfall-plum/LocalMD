// Native clipboard PNG + Chrome geometry, byte checks and reopen. Disposable library.
import assert from 'node:assert/strict'
import net from 'node:net';import {once} from 'node:events'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os'
import {chromium} from 'playwright';import sharp from 'sharp'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js';import {createServer} from '../dist/server/server.js'

const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-picture-scale-')),notes=path.join(root,'notes'),file=path.join(notes,'Resize.md')
const shapes=[['small',120,80,'#467caa'],['wide',1800,720,'#ab7645'],['long',400,1600,'#516f53']]
const original=shapes.map(([name])=>'![old-'+name+']('+name+'.png "Preserve '+name+'")').join('\n\n')+'\n\nEND\n'
const marker='#localmd-scale=85',encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const evidence={shapes:[],geometry:[],errors:[],checks:[]}
let service,browser,ctx
try{
  await fs.mkdir(notes);await fs.writeFile(file,encode(original))
  const pngs=[]
  for(const [name,width,height,background] of shapes){
    const buf=await sharp({create:{width,height,channels:3,background}}).png().toBuffer()
    pngs.push(buf);await fs.writeFile(path.join(notes,name+'.png'),buf)
  }
  const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'));cfg.roots=[{id:'qa',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
  cfg.lan.sharesFile=path.join(root,'share.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
  const ss=net.createServer().listen(0,'127.0.0.1');await once(ss,'listening');cfg.server.port=ss.address().port;await new Promise(r=>ss.close(r))
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:process.env.BROWSER_CHANNEL||'chrome'})})
  ctx=await browser.newContext({viewport:{width:1440,height:900}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:service.origin})
  const p=await ctx.newPage(),f=p.frameLocator('iframe.lmd-editor');p.setDefaultTimeout(9000)
  p.on('pageerror',e=>evidence.errors.push(e.message));await p.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{evidence.errors.push('external request');return r.abort()})
  const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const button=name=>p.getByRole('button',{name,exact:true})
  const pane=cls=>f.locator(cls+' > .vditor-reset:visible')
  const wys=()=>pane('.vditor-wysiwyg')
  const save=async()=>{await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok()),p.keyboard.press('Control+s')]);return fs.readFile(file)}
  await p.goto(service.ticket());await ready()
  await wys().getByText('END',{exact:true}).click();await p.keyboard.press('End')
  for(let i=0;i<pngs.length;i++){
    const upload=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/images')&&r.ok())
    await p.evaluate(raw=>navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([new Uint8Array(raw)],{type:'image/png'})})]),[...pngs[i]])
    await p.keyboard.press('Control+v');const {path:asset}=await (await upload).json()
    const img=wys().locator('img[data-lmd-src="'+asset+marker+'"][src^="blob:"]');await img.waitFor();await img.evaluate(im=>im.decode())
    const saved=path.resolve(notes,asset),archived=await fs.readFile(saved)
    assert.equal(createHash('sha256').update(archived).digest('hex'),path.basename(saved,'.png'))
    const raw=async b=>sharp(b).removeAlpha().raw().toBuffer({resolveWithObject:true})
    const a=await raw(archived),b=await raw(pngs[i])
    assert.deepEqual(a.data,b.data);assert.equal(a.info.width,b.info.width);assert.equal(a.info.height,b.info.height)
    evidence.shapes.push({asset,marker,width:a.info.width,height:a.info.height,sha:createHash('sha256').update(archived).digest('hex')})
    await p.waitForTimeout(180)
  }
  await p.keyboard.type('TAIL');const pastedBytes=await save(),pasted=pastedBytes.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n')
  assert.equal(pasted,original.replace(/END\n$/,'END\n\n'+evidence.shapes.map(a=>'![image]('+a.asset+marker+')').join('\n\n')+'\n\nTAIL\n'))
  evidence.checks.push('actual three PNG pastes, precise text, three unchanged archived rasters')
  const geometries=async(cls,width)=>{
    const box=pane(cls);await box.locator('img[data-lmd-src="'+evidence.shapes[2].asset+marker+'"][src^="blob:"]').waitFor()
    const report=await box.evaluate(async(el,entries)=>{
      const describe=async im=>{await im.decode();const r=im.getBoundingClientRect();return {w:r.width,h:r.height,nw:im.naturalWidth,nh:im.naturalHeight,src:im.dataset.lmdSrc,title:im.title,sourceTitle:im.closest('.vditor-ir__node')?.textContent||'',scale:im.hasAttribute('data-lmd-paste-scale')}}
      const arr=[]
      for(let i=0;i<entries.length;i++){
        const [e,name]=entries[i],image=[...el.querySelectorAll('img')].find(im=>im.dataset.lmdSrc===e.asset+'#localmd-scale=85')
        const original=el.querySelector('img[alt="old-'+name+'"]')
        const same=[...el.querySelectorAll('img')].find(im=>im.alt==='same-'+name)
        if(!image||!original)throw Error('missing scaled/reference image')
        arr.push({name,old:await describe(original),scaled:await describe(image),...(same?{same:await describe(same)}:{})})
      }
      return arr
    },evidence.shapes.map((e,i)=>[e,shapes[i][0]]))
    for(const row of report){
      assert.equal(row.old.scale,false)
      if(cls==='.vditor-ir')assert.ok(row.old.sourceTitle.includes('Preserve '+row.name));else assert.equal(row.old.title,'Preserve '+row.name)
      assert.equal(row.scaled.scale,true)
      assert.equal(row.old.nw,row.scaled.nw);assert.equal(row.old.nh,row.scaled.nh)
      assert.ok(Math.abs(row.scaled.w/row.old.w-.85)<.018,'scale width '+JSON.stringify(row))
      assert.ok(Math.abs(row.scaled.h/row.old.h-.85)<.018,'scale height '+JSON.stringify(row))
      assert.ok(Math.abs(row.scaled.w/row.scaled.h-row.scaled.nw/row.scaled.nh)<.035,'aspect ratio')
      if(row.same){assert.equal(row.same.scale,false);assert.ok(Math.abs(row.same.w-row.old.w)<1,'unmarked same asset not resized')}
    }
    evidence.geometry.push({cls,width,rows:report})
  }
  await geometries('.vditor-wysiwyg',1440)
  // Scaled box and overlay must have the same hit-test coordinate system.
  const selected=wys().locator('img[data-lmd-src="'+evidence.shapes[0].asset+marker+'"]')
  // Two trusted clicks ensure a prior text toolbar refresh is still queued
  // when the image properties open. Wait past the native 200ms callback:
  // ordinary block actions must not replace these three image fields.
  await selected.scrollIntoViewIfNeeded()
  const preceding=await wys().getByText('END',{exact:true}).boundingBox(),target=await selected.boundingBox()
  assert.ok(preceding&&target&&preceding.y>84&&target.y+target.height<900,'fixture must see both ordinary text and image')
  const scheduled=performance.now()
  await p.mouse.click(preceding.x+Math.min(9,preceding.width/2),preceding.y+preceding.height/2)
  await p.mouse.click(target.x+target.width/2,target.y+target.height/2)
  const clickDelay=performance.now()-scheduled
  assert.ok(clickDelay<190,'trusted clicks must precede the native 200ms toolbar refresh: '+clickDelay)
  const overlay=f.locator('#lmd-image-selection:visible');await overlay.waitFor()
  await p.waitForTimeout(280)
  assert.equal(await f.getByRole('group',{name:'图片属性',exact:true}).locator('input').count(),3,'current image retains its actual property fields after delayed toolbar refresh')
  evidence.checks.push('ordinary text → actual image click '+Math.round(clickDelay)+'ms, same property panel after delayed native toolbar refresh')
  const boxes=await selected.evaluate(im=>{const r=im.getBoundingClientRect(),m=document.querySelector('#lmd-image-selection').getBoundingClientRect();return {r:{x:r.x,y:r.y,w:r.width,h:r.height},m:{x:m.x,y:m.y,w:m.width,h:m.height}}})
  assert.ok(Math.abs((boxes.r.x+boxes.r.w/2)-(boxes.m.x+boxes.m.w/2))<1)
  assert.ok(Math.abs((boxes.r.y+boxes.r.h/2)-(boxes.m.y+boxes.m.h/2))<1)
  assert.equal(await overlay.evaluate(e=>getComputedStyle(e).borderTopWidth),'0px')
  const title=f.locator('.vditor-wysiwyg .vditor-panel--none:visible input:visible').nth(2)
  await title.fill('My real title')
  // Property edits must not steal focus while history is committed.
  await p.waitForTimeout(220)
  assert.ok(await title.evaluate(e=>document.activeElement===e))
  await selected.click();await p.keyboard.press('Control+z')
  await selected.evaluate(async im=>{for(let i=0;i<60;i++){if(!im.title)return;await new Promise(r=>setTimeout(r,25))}throw Error('title undo not observed')})
  await p.keyboard.press('Control+y')
  await selected.evaluate(async im=>{for(let i=0;i<60;i++){if(im.title==='My real title')return;await new Promise(r=>setTimeout(r,25))}throw Error('title redo not observed')})

  // The guard is not a sticky panel mode: a normal text click still opens
  // its normal block actions, and a different image changes the anchor.
  await wys().getByText('END',{exact:true}).click()
  const blockActions=f.locator('.vditor-wysiwyg .vditor-panel--none[data-lmd-action-strip]:visible')
  await blockActions.waitFor();assert.equal(await blockActions.locator('input').count(),0)
  const second=wys().locator('img[data-lmd-src="'+evidence.shapes[1].asset+marker+'"]')
  await second.click()
  await f.getByRole('group',{name:'图片属性',exact:true}).waitFor()
  assert.equal(await f.getByRole('textbox',{name:'图片路径',exact:true}).inputValue(),evidence.shapes[1].asset+marker)
  assert.equal(await second.evaluate(im=>im.title),'')
  evidence.checks.push('ordinary block actions and different-image property anchor remain independent')
  await selected.click()
  assert.equal(await selected.getAttribute('data-lmd-src'),evidence.shapes[0].asset+marker)
  assert.equal(await selected.getAttribute('title'),'My real title')
  await selected.dblclick();const zoom=f.locator('dialog#lmd-zoom[open] img');await zoom.waitFor()
  assert.deepEqual(await zoom.evaluate(async im=>{await im.decode();return [im.naturalWidth,im.naturalHeight]}),[120,80])
  await p.keyboard.press('Escape');await f.locator('dialog#lmd-zoom[open]').waitFor({state:'hidden'})
  evidence.checks.push('scaled overlay center matches hit box, real title retained, double-click natural-size preview')
  // Source view is still ordinary Markdown. Add old unmarked references to
  // exactly the same managed bytes and verify all modes keep them at 100%.
  await button('\u5206\u5c4f\u9884\u89c8').click();await ready()
  const area=f.locator('textarea.vditor-sv:visible');await area.waitFor()
  const now=await area.inputValue()
  assert.ok(now.includes(evidence.shapes[0].asset+marker+' "My real title"'))
  const combined=now.trimEnd()+'\n\n'+evidence.shapes.map((e,i)=>'![same-'+shapes[i][0]+']('+e.asset+')').join('\n\n')+'\n'
  await area.fill(combined);const bytes=await save()
  assert.deepEqual(bytes,encode(combined))
  await geometries('.vditor-preview',1440)
  for(const width of [1440,1024]){
    await p.setViewportSize({width,height:900})
    for(const [name,cls] of [['\u6240\u89c1\u5373\u6240\u5f97','.vditor-wysiwyg'],['\u5373\u65f6\u6e32\u67d3','.vditor-ir'],['\u5206\u5c4f\u9884\u89c8','.vditor-preview']]){
      await button(name).click();await ready();await geometries(cls,width)
    }
  }
  await p.reload();await ready();await button('\u6240\u89c1\u5373\u6240\u5f97').click();await ready();await geometries('.vditor-wysiwyg',1024)
  assert.deepEqual(await fs.readFile(file),bytes,'reopen/mode switches must not rewrite Markdown')
  // Replace a scaled image via the actual URL property, then undo from the
  // editor and save. The old and new blobs must never overwrite one another.
  const titleImage=wys().locator('img[title="My real title"]')
  await titleImage.click()
  const urlField=f.locator('.vditor-wysiwyg .vditor-panel--none:visible input:visible').first()
  await urlField.fill(evidence.shapes[1].asset+marker)
  await titleImage.evaluate(async(im,value)=>{
    for(let i=0;i<90;i++){if(im.dataset.lmdSrc===value&&im.src.startsWith('blob:')){await im.decode();return}await new Promise(r=>setTimeout(r,25))}
    throw Error('replacement blob not loaded')
  },evidence.shapes[1].asset+marker)
  assert.equal(await titleImage.evaluate(im=>im.naturalWidth),1800)
  await p.waitForTimeout(220);assert.ok(await urlField.evaluate(e=>document.activeElement===e))
  await titleImage.click();const changed=await save()
  assert.deepEqual(changed,encode(combined.replace(evidence.shapes[0].asset+marker+' "My real title"',evidence.shapes[1].asset+marker+' "My real title"')))
  await p.keyboard.press('Control+z')
  await titleImage.evaluate(async(im,value)=>{
    for(let i=0;i<90;i++){if(im.dataset.lmdSrc===value&&im.src.startsWith('blob:')){await im.decode();return}await new Promise(r=>setTimeout(r,25))}
    throw Error('replacement undo not loaded')
  },evidence.shapes[0].asset+marker)
  assert.equal(await titleImage.evaluate(im=>im.naturalWidth),120)
  assert.deepEqual(await save(),bytes)
  await titleImage.dblclick();await f.locator('dialog#lmd-zoom[open] img').waitFor();await p.keyboard.press('Escape')
  evidence.checks.push('image property title undo/redo without losing field focus, URL replacement preview/undo/save exact bytes')

  for(let i=0;i<shapes.length;i++){
    assert.deepEqual(await fs.readFile(path.join(notes,shapes[i][0]+'.png')),pngs[i])
    const e=evidence.shapes[i],raw=await fs.readFile(path.resolve(notes,e.asset))
    assert.equal(createHash('sha256').update(raw).digest('hex'),e.sha)
  }
  evidence.checks.push('three modes, two viewports, reload, existing references to identical assets remain original size; originals byte-identical')
  assert.deepEqual(evidence.errors,[]);evidence.pass=true
} catch(e){evidence.error=e.stack;throw e}
finally{
  await ctx?.close();await browser?.close();await service?.close()
  if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(evidence,null,2))
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^localmd-picture-scale-/)
  await fs.rm(root,{recursive:true,force:true,maxRetries:4})
  console.log(JSON.stringify({pass:evidence.pass,checks:evidence.checks,geometry:evidence.geometry.map(g=>({cls:g.cls,width:g.width,ratios:g.rows.map(r=>[r.name,r.scaled.w/r.old.w,r.scaled.h/r.old.h])})),error:evidence.error}))
}
