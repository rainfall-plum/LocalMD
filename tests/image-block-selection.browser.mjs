// Real Chromium events with a disposable Markdown root. Never touches the user's library.
import assert from 'node:assert/strict'
import net from 'node:net'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const tmp=await mkdtemp(path.join(tmpdir(),'localmd-picture-block-')),notes=path.join(tmp,'notes'),file=path.join(notes,'Picture.md')
const fixture=['# Alpha','Before','![solo](sample.png "Selected")','After','X ![inline](sample.png) Y',
  '> Before quote\n>\n> ![inside](sample.png)\n>\n> After quote',
  'Chain start','![one](sample.png)','![two](sample.png)','Chain end','End'].join('\n\n')+'\n'
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const port=async()=>{const s=net.createServer().listen(0,'127.0.0.1');await once(s,'listening');const p=s.address().port;await new Promise(r=>s.close(r));return p}
let browser,service
const steps=[]
try{
  await mkdir(notes)
  const picture=await sharp({create:{width:160,height:72,channels:3,background:'#469347'}}).png().toBuffer()
  await writeFile(file,bytes(fixture));await writeFile(path.join(notes,'sample.png'),picture)
  const edgeCases=[
    {name:'Only',source:'![edge](sample.png)\n',deleted:null,key:'Delete'},
    {name:'First',source:'![edge](sample.png)\n\nAFTER\n',deleted:'AFTER\n',key:'Backspace'},
    {name:'Last',source:'BEFORE\n\n![edge](sample.png)\n',deleted:'BEFORE\n',key:'Delete'},
    {name:'Quote',source:'> BEFORE\n>\n> ![edge](sample.png)\n>\n> AFTER\n',deleted:'> BEFORE\n>\n> AFTER\n',key:'Backspace'},
    {name:'Blank',source:'BEFORE\n\n\n![edge](sample.png)\n\n\nAFTER\n',deleted:'BEFORE\n\n\n\nAFTER\n',key:'Delete'},
  ]
  for(const {name,source} of edgeCases)await writeFile(path.join(notes,name+'.md'),bytes(source))

  const emptyTextSource='ORDINARY_TEXT\n'
  await writeFile(path.join(notes,'EmptyText.md'),bytes(emptyTextSource))

  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'notes',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml')
  cfg.ui.mode='wysiwyg';cfg.save.mode='manual';cfg.server.port=await port()
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  const page=await browser.newPage({viewport:{width:1280,height:920},colorScheme:'light'});page.setDefaultTimeout(5000)
  const f=page.frameLocator('iframe.lmd-editor'),pane=f.locator('.vditor-wysiwyg > .vditor-reset:visible')
  const errors=[],writes=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('request',r=>{if(r.method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'))writes.push(r.url())})
  await page.context().route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{errors.push('external request');return r.abort()})
  await page.goto(service.ticket())
  const open=async name=>{
    await page.keyboard.press('Control+k');await page.getByRole('combobox').first().fill(name+'.md')
    await page.getByRole('option').filter({has:page.getByText(name+'.md',{exact:true})}).first().click()
    await page.waitForFunction(name=>document.title===name,name)
    await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    await page.getByRole('button',{name:'\u6240\u89c1\u5373\u6240\u5f97',exact:true}).click()
    const permit=page.getByRole('button',{name:'\u5141\u8bb8\u8f6c\u6362',exact:true});if(await permit.isVisible())await permit.click()
  }
  await open('Picture')

  const img=alt=>pane.locator('img[alt="'+alt+'"]')
  const matched=alt=>f.locator('#lmd-image-selection:visible')
  const line=t=>pane.getByText(t,{exact:true}),caret=()=>pane.evaluate(()=>{
    const s=getSelection(),n=s.anchorNode
    const block=(n?.nodeType===3?n.parentElement:n)?.closest('p,h1')
    // Vditor may split a text node and leave an empty sibling at its end.
    // Compare the real position in the paragraph, not an arbitrary node offset.
    const prefix=document.createRange();prefix.selectNodeContents(block);prefix.setEnd(n,s.anchorOffset)
    return {collapsed:s.isCollapsed,text:block.textContent.trim(),offset:prefix.toString().replace(/\u200b/g,'').length}
  })
  const save=async()=>{const ok=page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content')&&r.ok());await page.keyboard.press('Control+s');await ok}
  await pane.locator('p[data-lmd-standalone-image] > img[alt=solo][src^="blob:"]').waitFor()
  for(const theme of ['light','dark']){
    await page.emulateMedia({colorScheme:theme})
    await line('After').click()
    const pixel=async(label)=>{
      const shot=await img('solo').screenshot()
      if(process.env.LOCALMD_IMAGE_EVIDENCE)await writeFile(path.join(process.env.LOCALMD_IMAGE_EVIDENCE,theme+'-'+label+'.png'),shot)
      const {data,info}=await sharp(shot).removeAlpha().raw().toBuffer({resolveWithObject:true})
      const i=(Math.floor(info.height/2)*info.width+Math.floor(info.width/2))*3
      return [...data.subarray(i,i+3)]
    }
    const plain=await pixel('plain')
    await img('solo').click()
    await matched('solo').waitFor()
    assert.ok(await img('solo').evaluate(im=>{
      const s=getSelection(),r=s.getRangeAt(0)
      return s.rangeCount===1&&r.startContainer===im.parentNode&&r.endOffset===r.startOffset+1&&r.startContainer.childNodes[r.startOffset]===im
    }))
    const tinted=await pixel('selected')
    assert.ok(tinted[2]-tinted[1]>plain[2]-plain[1]+18,theme+' blue tint inside actual image: '+plain+' -> '+tinted)
    await img('solo').dblclick();await f.locator('dialog#lmd-zoom[open] img').waitFor()
    assert.ok(await f.locator('dialog#lmd-zoom[open] img').evaluate(im=>im.getAttribute('src').startsWith('blob:')))
    await page.keyboard.press('Escape');await f.locator('dialog#lmd-zoom[open]').waitFor({state:'hidden'})
    steps.push(theme+' single selection and double-click preview')
  }
  await img('solo').click();await page.keyboard.press('ArrowRight')
  assert.deepEqual(await caret(),{collapsed:true,text:'After',offset:0})
  await img('solo').click();await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await caret(),{collapsed:true,text:'Before',offset:6})
  steps.push('selected block arrows land in a text paragraph, not after the image')

  const selectedByKey=async alt=>{
    await matched(alt).waitFor()
    assert.ok(await img(alt).evaluate(im=>{
      const s=getSelection(),r=s.getRangeAt(0)
      return !s.isCollapsed&&r.startContainer===im.parentNode&&r.endContainer===im.parentNode&&
        r.endOffset===r.startOffset+1&&r.startContainer.childNodes[r.startOffset]===im
    }),alt+' selected as one real image node, not a collapsed caret')
  }
  await line('Before').click();await page.keyboard.press('End')
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await caret(),{collapsed:true,text:'Before',offset:5})
  await page.keyboard.press('ArrowRight')
  assert.deepEqual(await caret(),{collapsed:true,text:'Before',offset:6})
  await page.keyboard.press('ArrowRight');await selectedByKey('solo')
  await page.keyboard.press('ArrowRight')
  assert.deepEqual(await caret(),{collapsed:true,text:'After',offset:0})
  await page.keyboard.press('ArrowLeft');await selectedByKey('solo')
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await caret(),{collapsed:true,text:'Before',offset:6})
  await page.keyboard.press('Shift+ArrowRight')
  assert.equal(await matched('solo').count(),0,'shift selection stays native')
  await line('Chain start').click();await page.keyboard.press('End')
  for(const alt of ['one','two']){await page.keyboard.press('ArrowRight');await selectedByKey(alt)}
  await page.keyboard.press('ArrowRight')
  assert.deepEqual(await caret(),{collapsed:true,text:'Chain end',offset:0})
  for(const alt of ['two','one']){await page.keyboard.press('ArrowLeft');await selectedByKey(alt)}
  await page.keyboard.press('ArrowLeft')
  assert.deepEqual(await caret(),{collapsed:true,text:'Chain start',offset:11})
  steps.push('native arrows select only standalone pictures from both sides; consecutive pictures remain reachable')

  // Single-clicking an inline image remains the native image-properties path.
  await img('inline').click()
  assert.equal(await f.locator('#lmd-image-selection:visible').count(),0)
  await f.locator('.vditor-wysiwyg > .vditor-panel--none:visible input:visible').first().waitFor()
  await line('After').click();await page.keyboard.press('Home');await page.keyboard.press('Backspace')
  assert.deepEqual(await caret(),{collapsed:true,text:'Before',offset:6})
  await page.keyboard.press('Delete');assert.deepEqual(await caret(),{collapsed:true,text:'After',offset:0})
  await line('After quote').click();await page.keyboard.press('Home');await page.keyboard.press('Backspace')
  assert.equal((await caret()).text,'Before quote');assert.equal(await img('inside').count(),1)
  steps.push('ordinary and nested caret skips; no content write')
  assert.deepEqual(await readFile(file),bytes(fixture));assert.equal(writes.length,0)
  // Create the two real empty lines using Chromium keys, not injected HTML.
  await line('Before').click();await page.keyboard.press('End');await page.keyboard.press('Enter')
  await line('After').click();await page.keyboard.press('Home');await page.keyboard.press('Enter')
  const emptyReady=await img('solo').evaluate(im=>{
    const p=im.closest('p'),a=p.previousElementSibling,b=p.nextElementSibling
    return a?.matches('p')&&b?.matches('p')&&!a.textContent.trim()&&!b.textContent.trim()
  })
  assert.ok(emptyReady,'two empty sibling paragraphs created by native key events')
  const lower=img('solo').locator('xpath=../following-sibling::p[1]')
  await lower.click({position:{x:4,y:3}});await page.keyboard.press('Home');await page.keyboard.press('Delete')
  assert.ok(await img('solo').evaluate(im=>im.closest('p').previousElementSibling.contains(getSelection().anchorNode)))
  await page.keyboard.press('Delete')
  assert.ok(await img('solo').evaluate(im=>im.closest('p').nextElementSibling.contains(getSelection().anchorNode)))
  steps.push('two real blank paragraphs, Delete from below and above')
  // Reset without touching the original. Native Ctrl+Z restores both blank edits.
  await page.keyboard.press('Control+z');await page.keyboard.press('Control+z')
  await img('solo').waitFor()
  for(const key of ['Delete','Backspace']){
    await img('solo').click();await matched('solo').waitFor();await page.keyboard.press(key)
    await img('solo').waitFor({state:'detached'})
    assert.equal(await img('inline').count(),1);assert.equal(await img('inside').count(),1)
    await page.keyboard.press('Control+z');await img('solo').waitFor()
    await f.locator('#lmd-image-selection').waitFor({state:'hidden'})
    await page.keyboard.press('Control+y');await img('solo').waitFor({state:'detached'})
    await page.keyboard.press('Control+z');await img('solo').waitFor()
    steps.push(key+' only the selected picture, undo')
  }
  await img('solo').click();await page.keyboard.press('Delete')
  await img('solo').waitFor({state:'detached'});await save()
  assert.deepEqual(await readFile(file),bytes(fixture.replace('![solo](sample.png "Selected")\n\n','')),'selected picture block removed exactly')
  await page.keyboard.press('Control+z');await img('solo').waitFor();await save()
  assert.deepEqual(await readFile(file),bytes(fixture));assert.deepEqual(await readFile(path.join(notes,'sample.png')),picture)
  assert.deepEqual(errors,[]);assert.equal(writes.length,2)
  steps.push('explicit save/undo/save restores exact original BOM/CRLF bytes and attachment')
  const btn=name=>page.getByRole('button',{name,exact:true})
  await btn('更多').click();await page.getByRole('menuitemcheckbox',{name:'阅读模式'}).click()
  const reader=f.locator('.vditor-preview > .vditor-reset:visible img[alt=solo][src^="blob:"]')
  await reader.click();await f.locator('dialog#lmd-zoom[open]').waitFor()
  await page.keyboard.press('Delete');assert.equal(await reader.count(),1)
  await page.keyboard.press('Escape');await f.locator('dialog#lmd-zoom[open]').waitFor({state:'hidden'})
  await page.keyboard.press('Escape')
  for(const [label,where] of [['即时渲染','.vditor-ir'],['分屏预览','.vditor-preview']]){
    await btn(label).click()
    const other=f.locator(where+' > .vditor-reset:visible img[alt=solo][src^="blob:"]')
    await other.waitFor()
    if(where==='.vditor-preview'){await other.click();await f.locator('dialog#lmd-zoom[open]').waitFor();await page.keyboard.press('Escape')}
    else await other.click()
    assert.equal(await f.locator('#lmd-image-selection:visible').count(),0)
  }
  assert.deepEqual(await readFile(file),bytes(fixture));assert.deepEqual(errors,[]);assert.equal(writes.length,2)
  steps.push('reading and split: single click still opens preview; IR remains native')

  // Compare the only-picture result with the same app's native empty document
  // convention. Keep the exact BOM/CRLF policy; permit no extra blank rows.
  await open('EmptyText')
  const clearFile=path.join(notes,'EmptyText.md')
  await line('ORDINARY_TEXT').click();await page.keyboard.press('Control+a')
  assert.ok(await pane.evaluate(()=>getSelection().toString().includes('ORDINARY_TEXT')),'native text select all')
  await page.keyboard.press('Delete');await save()
  const emptyBytes=await readFile(clearFile)
  assert.ok(emptyBytes.equals(bytes(''))||emptyBytes.equals(bytes('\n')),'ordinary empty source convention: '+emptyBytes.toString('hex'))
  await page.keyboard.press('Control+z');await line('ORDINARY_TEXT').waitFor();await save()
  assert.deepEqual(await readFile(clearFile),bytes(emptyTextSource))
  steps.push('native empty paragraph baseline='+emptyBytes.toString('hex'))
  const failures=[]
  for(const {name,source,deleted,key} of edgeCases){
    try{
      const editedSource=name==='Blank'?source.replace('AFTER','AFTER!'):source
      const want=deleted===null?emptyBytes:bytes(name==='Blank'?deleted.replace('AFTER','AFTER!'):deleted)
      await open(name);const edge=img('edge'),edgeFile=path.join(notes,name+'.md')
      await edge.waitFor()
      if(name==='Blank'){
        // Source with additional blank lines is deliberately conversion-
        // protected on first opening (Lute's initial DOM has just three P's).
        const permit=f.getByRole('button',{name:'\u5141\u8bb8\u8f6c\u6362',exact:true})
        await permit.waitFor()
        assert.equal(await pane.evaluate(el=>el.isContentEditable),false)
        const priorWrites=writes.length
        await edge.click();await f.locator('dialog#lmd-zoom[open]').waitFor()
        assert.equal(await f.locator('#lmd-image-selection:visible').count(),0)
        await page.keyboard.press('Delete');assert.equal(await edge.count(),1)
        await page.keyboard.press('Escape');await f.locator('dialog#lmd-zoom[open]').waitFor({state:'hidden'})
        assert.equal(writes.length,priorWrites)
        assert.deepEqual(await readFile(edgeFile),bytes(source),'protected source unchanged')
        // Explicit format conversion is allowed only in this synthetic fixture.
        // Recreate both original blank paragraphs via real user keystrokes
        // rather than lowering the expected blank-line count.
        await permit.click();assert.equal(await pane.evaluate(el=>el.isContentEditable),true)
        await line('BEFORE').click();await page.keyboard.press('End');await page.keyboard.press('Enter')
        await line('AFTER').click();await page.keyboard.press('End');await page.keyboard.type('!')
        await line('AFTER!').click();await page.keyboard.press('Home');await page.keyboard.press('Enter')
        assert.ok(await edge.evaluate(im=>{
          const p=im.closest('p'),a=p.previousElementSibling,b=p.nextElementSibling
          return a?.matches('p')&&b?.matches('p')&&!a.textContent.trim()&&!b.textContent.trim()&&
            a.previousElementSibling.textContent.trim()==='BEFORE'&&b.nextElementSibling.textContent.trim()==='AFTER!'
        }))
        await page.waitForTimeout(350)
        await save();assert.deepEqual(await readFile(edgeFile),bytes(editedSource),'two actual empty paragraphs saved before image deletion')
        steps.push('Blank guard preserves source; actual editing saves two blank paragraphs and changed text exactly')
      }
      await edge.click();await matched('edge').waitFor()
      if(name==='Only'){
        for(const key of ['ArrowLeft','ArrowRight']){await page.keyboard.press(key);await selectedByKey('edge')}
      }
      await page.keyboard.press(key);await edge.waitFor({state:'detached'});await save()
      const saved=await readFile(edgeFile)
      assert.deepEqual(saved,want,name+' exact whole-block deletion: '+JSON.stringify(saved.toString('utf8')))
      await page.keyboard.press('Control+z');await edge.waitFor();await save()
      assert.deepEqual(await readFile(edgeFile),bytes(editedSource),name+' exact undo')
      await page.keyboard.press('Control+y');await edge.waitFor({state:'detached'});await save()
      assert.deepEqual(await readFile(edgeFile),want,name+' exact redo')
      await page.keyboard.press('Control+z');await edge.waitFor();await save()
      assert.deepEqual(await readFile(edgeFile),bytes(editedSource),name+' exact undo after redo')
      steps.push(name+' image block exact removal, undo and redo')
    }catch(e){failures.push({name,error:e.stack});console.error(name,e.stack)}
  }
  assert.deepEqual(failures,[])
  assert.equal(writes.length,5+edgeCases.length*4)

  assert.deepEqual(await readFile(path.join(notes,'sample.png')),picture)
  assert.deepEqual(errors,[])

  await page.context().close();console.log('PASS '+steps.join('; '))
} catch(e){console.error('Completed:',steps);throw e}
finally{
  await browser?.close();await service?.close()
  assert.equal(path.dirname(tmp),path.resolve(tmpdir()));assert.ok(path.basename(tmp).startsWith('localmd-picture-block-'))
  await rm(tmp,{recursive:true,force:true,maxRetries:4})
}
