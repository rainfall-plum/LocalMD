// Windows Chrome, a real clipboard PNG, real keyboard, isolated library.
import assert from 'node:assert/strict'
import net from 'node:net';import {once} from 'node:events'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path'
import {chromium} from 'playwright';import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js';import {createServer} from '../dist/server/server.js'

const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-image-paste-')),notes=path.join(root,'notes')
const cases=[
  ['end','wysiwyg','END\n','end','END\n\n{0}\n\nMORE\n'],
  ['middle','wysiwyg','LEFTRIGHT\n','middle','LEFT\n\n{0}\n\nMORERIGHT\n'],
  ['below','wysiwyg','TOP\n\nTAIL\n','below','TOP\n\n{0}\n\nMORETAIL\n'],
  ['blank','wysiwyg','TOP\n\nTAIL\n','blank','TOP\n\n{0}\n\nMORE\n\nTAIL\n'],
  ['two','wysiwyg','END\n','two','END\n\n{0}\n\n{1}\n\nMORE\n'],
  ['ir-end','ir','END\n','end','END\n\n{0}\n\nMORE\n'],
  ['ir-below','ir','TOP\n\nTAIL\n','below','TOP\n\n{0}\n\nMORETAIL\n'],
  ['sv-end','sv','END\n','sv-end','END\n\n{0}\n\nMORE'],
  ['sv-blank','sv','TOP\n\nTAIL\n','sv-blank','TOP\n\n{0}\n\nMORETAIL\n'],
  ['sv-inline','sv','LEFTRIGHT\n','middle','LEFT{0}MORERIGHT\n'],
  ['wys-undo','wysiwyg','END\n','end',''],
  ['ir-undo','ir','END\n','end',''],
  ['sv-undo','sv','END\n','sv-end',''],
]
const encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n')),out=[]
let app,browser,ctx
try{
  await fs.mkdir(notes);for(const [id,,src] of cases)await fs.writeFile(path.join(notes,id+'.md'),encode(src))
  const png=await sharp({create:{width:72,height:36,channels:3,background:'#417a91'}}).png().toBuffer()
  const png2=await sharp({create:{width:72,height:36,channels:3,background:'#917a41'}}).png().toBuffer()
  const config=loadConfig('localmd.example.yaml');config.roots=[{id:'qa',path:notes,access:'edit'}]
  Object.assign(config.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
  config.lan.sharesFile=path.join(root,'shares.yaml');config.plantuml.enabled=false;config.logging.enabled=false;config.save.mode='manual';config.ui.mode='wysiwyg'
  const ss=net.createServer().listen(0,'127.0.0.1');await once(ss,'listening');config.server.port=ss.address().port;await new Promise(r=>ss.close(r))
  app=await createServer(config);await app.app.listen({host:'127.0.0.1',port:config.server.port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  ctx=await browser.newContext({viewport:{width:1360,height:950}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:app.origin})
  for(const [id,mode,src,where,want] of cases.filter(c=>!process.argv[2]||process.argv.slice(2).includes(c[0]))){
    const p=await ctx.newPage(),f=p.frameLocator('iframe.lmd-editor'),rec={id,mode,errors:[],stage:'start'}
    p.setDefaultTimeout(9000);p.on('pageerror',e=>rec.errors.push(e.message))
    await p.route(u=>/^https?:/.test(u.href)&&u.origin!==app.origin,r=>{rec.errors.push('external request');return r.abort()})
    const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    try{
      await p.addInitScript(()=>{window.__actualPastes=[];window.addEventListener('paste',e=>window.__actualPastes.push({real:e.isTrusted,files:e.clipboardData.files.length}),true)})
      await p.goto(app.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(id+'.md')
      await p.getByRole('option').filter({has:p.getByText(id+'.md',{exact:true})}).first().click()
      await p.waitForFunction(id=>document.title===id,id);await ready()
      const labels={wysiwyg:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}
      await p.getByRole('button',{name:labels[mode],exact:true}).click();await ready()
      const pane=mode==='sv'?f.locator('textarea.vditor-sv:visible'):f.locator('.vditor-'+mode+' > .vditor-reset:visible')
      await pane.waitFor()
      const snap=()=>pane.evaluate(el=>el instanceof HTMLTextAreaElement?{value:el.value,start:el.selectionStart,end:el.selectionEnd}:{
        html:el.innerHTML,caret:getSelection()?.anchorNode?.nodeType===3?getSelection().anchorNode.parentElement.outerHTML:getSelection()?.anchorNode?.outerHTML,offset:getSelection()?.anchorOffset,collapsed:getSelection()?.isCollapsed
      })
      const line=t=>pane.getByText(t,{exact:true})
      if(mode==='sv'){
        await pane.click();await p.keyboard.press('Control+Home')
        if(where==='middle')for(let i=0;i<4;i++)await p.keyboard.press('ArrowRight')
        else if(where==='sv-end')await p.keyboard.press('Control+End')
        else await p.keyboard.press('ArrowDown')
      }else if(where==='middle'){await line('LEFTRIGHT').click();await p.keyboard.press('Home');for(let i=0;i<4;i++)await p.keyboard.press('ArrowRight')}
      else if(where==='blank'){
        await line('TOP').click();await p.keyboard.press('End');await p.keyboard.press('Enter');await p.keyboard.press('Enter')
        const blanks=pane.locator(':scope > p').filter({hasText:/^[\s\u200b]*$/});assert.equal(await blanks.count(),2)
        await blanks.first().click({position:{x:3,y:4}})
      }else{await line(where==='below'?'TOP':'END').click();await p.keyboard.press('End')}
      rec.stage='paste';rec.before=await snap()
      const assets=[]
      const paste=async(data)=>{
        const upload=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/images')&&r.ok())
        await p.evaluate(raw=>navigator.clipboard.write([new ClipboardItem({'image/png':new Blob([new Uint8Array(raw)],{type:'image/png'})})]),[...data])
        await p.keyboard.press('Control+v');const {path:asset}=await (await upload).json()
        // Wait for the actual inserted image (not only its successful upload).
        if(mode==='sv')await pane.evaluate(async(el,asset)=>{for(let i=0;i<120;i++){if(el.value.includes(asset))return;await new Promise(r=>setTimeout(r,25))}throw Error('asset absent from source')},asset)
        else await pane.locator('img[data-lmd-src="'+asset+'#localmd-scale=85"]').waitFor({state:'attached'})
        const archived=path.resolve(notes,asset)
        assert.ok(path.relative(path.join(root,'images'),archived).startsWith('..')===false,'upload stays in isolated image store')
        const archivedBytes=await fs.readFile(archived)
        assert.equal(path.basename(archived,'.png'),createHash('sha256').update(archivedBytes).digest('hex'),'stored object hash matches its reference')
        // Chrome may re-encode a clipboard PNG; prove the decoded picture is
        // identical to what was copied, rather than comparing encoder bytes.
        const pixel=async buffer=>sharp(buffer).removeAlpha().raw().toBuffer({resolveWithObject:true})
        const actualImage=await pixel(archivedBytes),expectedImage=await pixel(data)
        assert.equal(actualImage.info.width,expectedImage.info.width)
        assert.equal(actualImage.info.height,expectedImage.info.height)
        assert.deepEqual(actualImage.data,expectedImage.data,'original image pixels preserved')
        rec.archives??=[];rec.archives.push({asset,sha:path.basename(archived,'.png'),width:actualImage.info.width,height:actualImage.info.height})

        assets.push(asset);await p.waitForTimeout(300)
      }
      await paste(png);if(where==='two')await paste(png2)
      rec.afterPaste=await snap()
      const trusted=await p.frames().find(frame=>frame.url().includes('/editor.html')).evaluate(()=>window.__actualPastes)
      assert.equal(trusted.filter(e=>e.real&&e.files===1).length,assets.length)
      if(mode!=='sv'){
        const cursor=await pane.evaluate(el=>{
          const sel=getSelection(),a=sel.anchorNode,n=a instanceof Element?a:a?.parentElement,block=n?.closest('p')
          const last=[...el.querySelectorAll('p[data-lmd-standalone-image]')].at(-1)
          return {below:!!block&&last?.nextElementSibling===block,collapsed:sel.isCollapsed,html:block?.outerHTML,blankCount:[...el.children].filter(p=>p.matches('p')&&!p.textContent.replace(/[\s\u200b]/g,'')&&!p.querySelector('img')).length}
        })
        rec.cursor=cursor;assert.ok(cursor.below&&cursor.collapsed,'caret must be on actual following paragraph')
        if(where==='blank')assert.equal(cursor.blankCount,1,'existing empty paragraph must be reused')
      }
      if(id.endsWith('-undo')){
        rec.stage='save-image'
        const file=path.join(notes,id+'.md')
        const save=async()=>{await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok()),p.keyboard.press('Control+s')]);return fs.readFile(file)}
        const imageOnly=await save()
        rec.inserted=imageOnly.toString('utf8')
        const markdown=rec.inserted.match(/!\[[^\]]*\]\([^)]+\)/)?.[0]
        assert.ok(markdown?.includes(assets[0]))
        // WYS/IR canonically serialize a trailing empty caret placeholder as one LF;
        // the source textarea preserves its deliberately inserted second LF.
        assert.deepEqual(imageOnly,encode('END\n\n'+markdown+(mode==='sv'?'\n\n':'\n')),'immediate save uses the mode-specific exact terminal newline')
        await p.keyboard.press('Control+z')
        if(mode==='sv')await pane.evaluate(async(el,asset)=>{for(let i=0;i<120;i++){if(!el.value.includes(asset))return;await new Promise(r=>setTimeout(r,25))}throw Error('undo')},assets[0])
        else await pane.locator('img[data-lmd-src]').waitFor({state:'detached'})
        assert.deepEqual(await save(),encode(src),'one Undo restores original bytes')
        await p.keyboard.press('Control+y')
        if(mode==='sv')await pane.evaluate(async(el,asset)=>{for(let i=0;i<120;i++){if(el.value.includes(asset))return;await new Promise(r=>setTimeout(r,25))}throw Error('redo')},assets[0])
        else await pane.locator('img[data-lmd-src]').waitFor()
        assert.deepEqual(await save(),imageOnly,'redo restores exact image and continuation')
        rec.afterRedo=await snap()
        // Undo/redo is one combined command including its continuation row.
        assert.deepEqual(rec.errors,[]);rec.pass=true;continue
      }

      await p.keyboard.type('MORE');rec.typed=await snap()
      rec.stage='save'
      await Promise.all([p.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/content')&&r.ok()),p.keyboard.press('Control+s')])
      const file=path.join(notes,id+'.md'),actual=await fs.readFile(file);rec.source=actual.toString('utf8')
      const images=[...rec.source.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(m=>m[0])
      assert.equal(images.length,assets.length);for(let i=0;i<assets.length;i++)assert.ok(images[i].includes(assets[i]+'#localmd-scale=85'))
      const expected=want.replace(/\{(\d+)\}/g,(_,i)=>images[Number(i)])
      assert.deepEqual(actual,encode(expected),id+' exact bytes: '+JSON.stringify(rec.source))
      if(mode==='wysiwyg'){
        // Visual selected picture tint remains, but the old external blue
        // outline must be gone; preview remains reachable on double-click.
        const image=pane.locator('img[data-lmd-src="'+assets[0]+'#localmd-scale=85"]')
        await image.click();const overlay=f.locator('#lmd-image-selection:visible');await overlay.waitFor()
        assert.equal(await overlay.evaluate(el=>getComputedStyle(el).borderTopWidth),'0px')
        assert.match(await overlay.evaluate(el=>getComputedStyle(el).backgroundColor),/rgba\(.+0\.24\)/)
      }
      assert.deepEqual(rec.errors,[]);rec.pass=true
    }catch(e){rec.error=e.stack;process.exitCode=1}
    finally{await p.close();out.push(rec);console.log(JSON.stringify(rec))}
  }
}finally{
  await ctx?.close();await browser?.close();await app?.close()
  if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(out,null,2))
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^localmd-image-paste-/)
  await fs.rm(root,{recursive:true,force:true,maxRetries:4})
}
