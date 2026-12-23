// Trusted Chrome keyboard/mouse regression for literal code pastes. Standalone
// headless Chrome owns its clipboard; never use the person's OS clipboard/notes.
import assert from 'node:assert/strict'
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
const files={'block.md':original,'inline.md':rich,'cross.md':rich.replace('Clipboard regression','Cross-code regression')}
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
  async function saveExpect(name,expected){const save=page.waitForResponse(r=>r.url().endsWith('/content')&&r.request().method()==='PUT'&&r.ok(),{timeout:4500});await page.keyboard.press('Control+s');await save;assert.deepEqual(await readFile(path.join(notes,name)),bytes(expected))}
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
  console.log('protected unsafe cross-code multiline selection without changing source')
  console.log('PASS real Chrome clipboard: inline and fenced selections, multiline paste, Ctrl+S / undo / redo / reopen, exact original boundaries')
}finally{try{await browser?.close()}finally{try{await service?.close()}finally{await rm(dir,{recursive:true,force:true})}}}