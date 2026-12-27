// Trusted Chrome keyboard/mouse regression for literal code pastes. Standalone
// headless Chrome owns its clipboard; never use the person's OS clipboard/notes.
import assert from 'node:assert/strict'
import sharp from 'sharp'
import {createHash} from 'node:crypto'
import {mkdtemp,mkdir,readFile,rm,writeFile,utimes} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-code-paste-')),notes=path.join(dir,'notes')
const tick=String.fromCharCode(96),fence=tick.repeat(3),bytes=s=>Buffer.from('\uFEFF'+s.replaceAll('\n','\r\n'))
const head='# Clipboard regression\n\n',tail='\n\n## After editor\n\nNEXT_PARAGRAPH remains.\n\nEND_SENTINEL\n'
const original=head+fence+'text\nfirst MASK last\nNEXT_CODE_LINE\n'+fence+tail
const rich=head+'Before '+tick+'left MASK right'+tick+' after.'+tail
const files={'drop.md':original.replace('Clipboard regression','Drop regression').replace(fence+'text','Unrelated TEXT\n\n'+fence+'text'),'block.md':original,'inline.md':rich,'cross.md':rich.replace('Clipboard regression','Cross-code regression')}
const cfg=loadConfig(path.resolve('localmd.example.yaml'))
cfg.roots=[{id:'qa',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
let browser,service
try{
  await mkdir(notes)
  for(const [name,value] of Object.entries(files)){const f=path.join(notes,name);await writeFile(f,bytes(value));await utimes(f,new Date(1700000000000+(name==='block.md'?1000:0)),new Date(1700000000000+(name==='block.md'?1000:0)))}
  const sock=net.createServer();await new Promise((ok,no)=>{sock.once('error',no);sock.listen(0,'127.0.0.1',ok)})
  cfg.server.port=sock.address().port;await new Promise(ok=>sock.close(ok))
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true,args:['--disable-background-networking','--disable-component-update','--disable-sync']})
  const cdp=await browser.newBrowserCDPSession();assert.match((await cdp.send('Browser.getVersion')).userAgent,/HeadlessChrome/);await cdp.detach()
  const ctx=await browser.newContext({viewport:{width:1280,height:800}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:service.origin})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>r.abort())
  const page=await ctx.newPage();page.setDefaultTimeout(6000);await page.goto(service.ticket())
  let f=page.frameLocator('iframe.lmd-editor'),pane=f.locator('.vditor-wysiwyg > .vditor-reset:visible')
  async function open(name){await page.keyboard.press('Control+k');await page.getByRole('combobox').first().fill(name);await page.getByRole('option').filter({hasText:name}).first().click();await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()}
  async function selectCode(needle,block){
    let code
    if(block){const group=pane.locator('[data-type=code-block]').first(),editor=group.locator('.vditor-wysiwyg__pre > code')
      if(!(await editor.isVisible()))await group.locator('.vditor-wysiwyg__preview > code').click();code=editor
    }else code=pane.locator('p > code').filter({hasText:needle}).first()
    await code.scrollIntoViewIfNeeded()
    const viewport=await page.locator('iframe.lmd-editor').boundingBox()
    const [from,to]=await code.evaluate((el,needle)=>{
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n
      while(n=walker.nextNode()){const i=n.data.indexOf(needle);if(i<0)continue
        const point=(at,right)=>{const r=document.createRange();r.setStart(n,at);r.setEnd(n,at+1);const box=r.getBoundingClientRect();return [box.x+box.width*(right ? .8 : .2),box.y+box.height/2]}
        return [point(i,false),point(i+needle.length-1,true)]
      }
      throw Error('missing visible synthetic glyph')
    },needle)
    await page.mouse.move(viewport.x+from[0],viewport.y+from[1]);await page.mouse.down()
    try{await page.mouse.move(viewport.x+to[0],viewport.y+to[1],{steps:8})}finally{await page.mouse.up()}
    assert.equal(await code.evaluate(()=>getSelection().toString()),needle)
  }
  async function saveExpect(name,expected){const save=page.waitForResponse(r=>r.url().endsWith('/content')&&r.request().method()==='PUT'&&r.ok(),{timeout:4500});await page.keyboard.press('Control+s');assert.equal(await (await save).finished(),null);assert.deepEqual(await readFile(path.join(notes,name)),bytes(expected))}
  const rows=[['block.md',true,'ONE\nTWO'],['inline.md',false,'甲\n乙']]
  for(const [name,block,incoming] of rows){
    console.log('start '+name);await open(name);await selectCode('MASK',block)
    // Verify Ctrl+C through Chrome's real clipboard before writing test data.
    await page.keyboard.press('Control+c');assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'MASK')
    console.log('copy literal '+name)
    await page.evaluate(async payload=>{await navigator.clipboard.writeText(payload)},incoming)
    await page.keyboard.press('Control+v')
    const exact=files[name].replace('MASK',block?incoming:incoming.replace('\n',' '))
    assert.ok((await pane.textContent()).includes('NEXT_PARAGRAPH'));if(block)assert.ok((await pane.textContent()).includes('NEXT_CODE_LINE'))
    await saveExpect(name,exact);console.log('paste/save '+name)
    // Keep using keyboard undo/redo: disk changes back and forth exactly,
    // including BOM, CRLF, the suffix in code and all following paragraphs.
    await page.keyboard.press('Control+z');await pane.getByText('MASK',{exact:false}).first().waitFor({state:'attached',timeout:3000});await saveExpect(name,files[name]);console.log('undo/save '+name)
    await page.keyboard.press('Control+y');await pane.getByText(block?'TWO':'乙',{exact:false}).first().waitFor({state:'attached',timeout:3000});await saveExpect(name,exact);console.log('redo/save '+name)
    await page.reload();await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor();await page.getByRole('button',{name:'分屏预览',exact:true}).click()
    assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),exact)
    await page.getByRole('button',{name:'所见即所得',exact:true}).click();console.log('reopened '+name)
  }
  await open('cross.md');await pane.getByRole('heading',{name:'Cross-code regression'}).waitFor()
  const para=pane.locator('p').filter({hasText:'Before'}).first();await para.scrollIntoViewIfNeeded()
  const frameRect=await page.locator('iframe.lmd-editor').boundingBox()
  const points=await para.evaluate(el=>['Before','MASK'].map((needle,i)=>{
    const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n
    while(n=it.nextNode()){const j=n.data.indexOf(needle);if(j<0)continue
      const k=i?j+needle.length-1:j;const r=document.createRange();r.setStart(n,k);r.setEnd(n,k+1);const b=r.getBoundingClientRect();return [b.x+(i ? .8 : .2)*b.width,b.y+b.height*.5]}
    throw Error('missing cross-boundary glyph')
  }))
  await page.mouse.move(frameRect.x+points[0][0],frameRect.y+points[0][1]);await page.mouse.down()
  try{await page.mouse.move(frameRect.x+points[1][0],frameRect.y+points[1][1],{steps:8})}finally{await page.mouse.up()}
  assert.equal((await para.evaluate(()=>getSelection().toString())).replaceAll('\u200b',''),'Before left MASK')
  await page.evaluate(()=>navigator.clipboard.writeText('A\n\nB'));await page.keyboard.press('Control+v')
  await f.getByText('未更改原文：多行粘贴的选区跨越了代码边界。',{exact:false}).waitFor()
  await page.keyboard.press('Control+s');await page.getByRole('button',{name:'分屏预览',exact:true}).click()
  assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),files['cross.md'])
  assert.deepEqual(await readFile(path.join(notes,'cross.md')),bytes(files['cross.md']))
  // A text drop is positioned by its pointer, not an earlier caret elsewhere.
  // DevTools sends the browser's trusted drag/drop input with synthetic payload.
  async function dropOn(needle,value,file){
    const box=await page.locator('iframe.lmd-editor').boundingBox()
    const target=pane.getByText(needle,{exact:false}).filter({visible:true}).last();await target.scrollIntoViewIfNeeded()
    const at=await target.evaluate((el,needle)=>{
      const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n
      while(n=it.nextNode()){const idx=n.data.indexOf(needle);if(idx<0)continue
        const r=document.createRange();r.setStart(n,idx);r.setEnd(n,idx+1)
        const b=r.getBoundingClientRect();return [b.x+b.width*.18,b.y+b.height*.5]}
      throw Error('target does not contain visible fixture text')
    },needle)
    const channel=await ctx.newCDPSession(page)
    const data=file?{items:[],files:[file],dragOperationsMask:1}:{items:[{mimeType:'text/plain',data:value}],dragOperationsMask:1}
    try{for(const type of ['dragEnter','dragOver','drop'])await channel.send('Input.dispatchDragEvent',{type,x:box.x+at[0],y:box.y+at[1],data})}finally{await channel.detach()}
  }
  await page.getByRole('button',{name:'所见即所得',exact:true}).click()
  await open('drop.md');await pane.getByRole('heading',{name:'Drop regression'}).waitFor()
  await selectCode('MASK',true);await page.keyboard.press('ArrowLeft')
  // This stale textbox selection from a different paragraph must not be erased.
  const originalPlace=pane.getByText('Unrelated TEXT', {exact:true})
  await originalPlace.dblclick();await dropOn('MASK','D1\nD2')
  let current=files['drop.md'].replace('MASK','D1\nD2MASK');await saveExpect('drop.md',current)
  await page.reload();await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  await pane.getByRole('heading',{name:'After editor',exact:true}).waitFor()
  await dropOn('TEXT','COPY');current=current.replace('TEXT','COPYTEXT');await saveExpect('drop.md',current)
  // Real file transfer uses the existing image-upload route, not plain text.
  const img=path.join(dir,'qa-dot.png')
  await sharp({create:{width:2,height:2,channels:3,background:'#ccc'}}).png().toFile(img)
  await dropOn('TEXT','',img);await pane.locator('img[alt="qa-dot"]').waitFor({state:'attached'})
  // An ordinary top-level text paragraph is split around a standalone image,
  // not converted to one mixed inline paragraph. The current policy places
  // the caret in the following editable paragraph, preserving both sides.
  const imgBytes=await readFile(img),sha=createHash('sha256').update(imgBytes).digest('hex')
  const imagePath='../images/'+sha.slice(0,2)+'/'+sha+'.png'
  const imageExpected=current.replace('Unrelated COPYTEXT','Unrelated COPY\n\n![qa-dot]('+imagePath+')\n\nTEXT')
  assert.notEqual(imageExpected,current)
  const imageAsset=path.join(cfg.storage.imageDir,sha.slice(0,2),sha+'.png')
  async function verifyImage(withCaret=false){
    // Sanitization intentionally removes src until the authorized image
    // request completes. The visible alt placeholder is not a decoded image.
    // Wait for this exact authored reference's Blob, then keep the real
    // decode and every existing layout, caret, disk and reopen assertion.
    const image=pane.locator('img[alt="qa-dot"]').and(pane.locator('img[data-lmd-src="'+imagePath+'"][src^="blob:"]'))
    await image.waitFor({state:'visible'})
    const result=await image.evaluate(async (img,expectedPath)=>{
      await img.decode()
      if(img.getAttribute('data-lmd-src')!==expectedPath||!img.getAttribute('src')?.startsWith('blob:')||
         img.currentSrc!==img.getAttribute('src')||img.hasAttribute('data-lmd-image-error'))
        throw Error('Expected the authorized original image Blob after decoding')
      const parent=img.closest('p'),clean=el=>el?.textContent?.replaceAll('\u200b','').trim()
      const selection=getSelection(),caret=selection?.anchorNode
      return {
        tag:parent?.tagName,standalone:parent?.hasAttribute('data-lmd-standalone-image'),
        imageCount:parent?.querySelectorAll('img').length,text:clean(parent),
        previous:[parent?.previousElementSibling?.tagName,clean(parent?.previousElementSibling)],
        next:[parent?.nextElementSibling?.tagName,clean(parent?.nextElementSibling)],
        direct:parent?.parentElement?.classList.contains('vditor-reset'),
        size:[img.naturalWidth,img.naturalHeight],
        caretBelow:selection?.isCollapsed&&parent?.nextElementSibling?.contains(caret)
      }
    },imagePath)
    assert.deepEqual({...result,caretBelow:undefined},{
      tag:'P',standalone:true,imageCount:1,text:'',
      previous:['P','Unrelated COPY'],next:['P','TEXT'],direct:true,size:[2,2],caretBelow:undefined
    })
    if(withCaret)assert.equal(result.caretBelow,true)
    assert.deepEqual(await readFile(imageAsset),imgBytes)
  }
  await verifyImage(true)
  // Manual mode must not write the original while the image is imported.
  assert.deepEqual(await readFile(path.join(notes,'drop.md')),bytes(current))
  await saveExpect('drop.md',imageExpected)
  // Whole-file equality above checks the exact BOM, CRLF, all code lines,
  // both text fragments and all following Markdown, beyond mere substring checks.
  await page.reload();await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  await verifyImage()
  await page.getByRole('button',{name:'分屏预览',exact:true}).click()
  assert.equal(await f.locator('textarea.vditor-sv:visible').inputValue(),imageExpected)
  assert.deepEqual(await readFile(path.join(notes,'drop.md')),bytes(imageExpected))
  console.log('PASS independent picture block, original prefix/suffix, caret, exact asset, saved bytes and reopened source')

  console.log('protected unsafe cross-code multiline selection without changing source')
  console.log('PASS real Chrome clipboard: inline and fenced selections, multiline paste, Ctrl+S / undo / redo / reopen, exact original boundaries')
}finally{try{await browser?.close()}finally{try{await service?.close()}finally{await rm(dir,{recursive:true,force:true})}}}