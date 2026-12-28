// A native keyboard copy, verified by native paste into a separate origin.
// Successful copies use no clipboard grants, mocks or clipboard.read(). Fixtures only.
import assert from 'node:assert/strict'
import {createServer as http} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {chromium} from 'playwright'
import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const dir=await mkdtemp(path.join(tmpdir(),'localmd-native-copy-')),notes=path.join(dir,'notes')
const source='# Picture\n\nLEFT_MARK\n\n![image](pic.png)\n\nRIGHT_MARK\n\n![photo](other.jpg)\n\nEND_MARK\n\n`![literal](not-an-image.png)`\n\n[![linked](pic.png)](https://example.invalid/page)\n'
let browser,api,receiver,guest
const steps=[]
try{
  await mkdir(notes);await writeFile(path.join(notes,'Copy.md'),source)
  const first={width:17,height:9,channels:4,background:{r:31,g:134,b:100,alpha:1}}, second={width:11,height:7,channels:3,background:{r:224,g:70,b:40}}
  await writeFile(path.join(notes,'pic.png'),await sharp({create:first}).png().toBuffer())
  await writeFile(path.join(notes,'other.jpg'),await sharp({create:second}).jpeg().toBuffer())
  receiver=http((q,s)=>{s.setHeader('Content-Type','text/html');s.end('<textarea aria-label="receiver"></textarea>')}).listen(0,'127.0.0.1');await once(receiver,'listening')
  const portServer=http().listen(0,'127.0.0.1');await once(portServer,'listening');const port=portServer.address().port;await new Promise(ok=>portServer.close(ok))
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:notes,access:'edit'}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
  cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.lan.sharesFile=path.join(dir,'shares.yaml');cfg.server.port=port;cfg.ui.mode='wysiwyg';cfg.save.mode='manual'
  api=await createServer(cfg);await api.app.listen({host:'127.0.0.1',port})
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  const ctx=await browser.newContext(),p=await ctx.newPage(),out=await ctx.newPage()
  p.setDefaultTimeout(7000)
  const errors=[],writes=[],warn=[]
  ctx.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).hostname!=='127.0.0.1')errors.push('unexpected external request');if(r.method()==='PUT'&&r.url().includes('/content'))writes.push(r.url())})
  p.on('pageerror',e=>errors.push(e.message));p.on('console',m=>{if(m.type()==='error')warn.push(m.text())})
  await out.goto('http://127.0.0.1:'+receiver.address().port)
  await out.evaluate(()=>{document.addEventListener('paste',async e=>{
    e.preventDefault();const types=[...e.clipboardData.types],html=e.clipboardData.getData('text/html'),plain=e.clipboardData.getData('text/plain')
    const file=e.clipboardData.files[0],t=document.createElement('template');t.innerHTML=html
    const px=async b=>{const i=await createImageBitmap(b),c=document.createElement('canvas');c.width=i.width;c.height=i.height;const g=c.getContext('2d');g.drawImage(i,0,0);const sample=[i.width,i.height,...g.getImageData(0,0,1,1).data];i.close();return sample}
    try{window.receipt={types,html,plain,file:file&&[file.type,...await px(file)],pixels:await Promise.all([...t.content.querySelectorAll('img')].map(async i=>{if(!i.src.startsWith('data:image/'))return null;return px(await(await fetch(i.src)).blob())}))}}
    catch(x){window.receipt={error:String(x)}}
  })})
  await p.bringToFront();await p.goto(api.ticket())
  let f=p.frameLocator('iframe.lmd-editor');const button=n=>p.getByRole('button',{name:n,exact:true})
  await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
  const sel=async(c,a,b)=>{await f.locator(c+' > .vditor-reset:visible').evaluate((pane,[a,b])=>{pane.focus();const start=[...pane.querySelectorAll('p,code')].find(el=>el.textContent===a),end=[...pane.querySelectorAll('p,code')].find(el=>el.textContent===b);if(!start||!end)throw Error('missing fixture selection');const r=document.createRange();r.setStartBefore(start);r.setEndAfter(end);getSelection().removeAllRanges();getSelection().addRange(r)},[a,b])}
  const paste=async()=>{await p.keyboard.press('Control+c');await p.waitForTimeout(200);await out.bringToFront();await out.evaluate(()=>delete window.receipt);await out.locator('textarea').click();await out.keyboard.press('Control+v');await out.waitForFunction(()=>!!window.receipt);const r=await out.evaluate(()=>window.receipt);await p.bringToFront();return r}
  const pure=async(c,alt='image')=>{const img=f.locator(c+' > .vditor-reset:visible img[alt="'+alt+'"][src^="blob:"]').first();await img.click();const r=await paste();if(await f.locator('#lmd-zoom[open]').count())await p.keyboard.press('Escape');assert.equal(r.file?.[0],'image/png',JSON.stringify([alt,c,r.types,r.plain,r.error]));if(alt==='image')assert.deepEqual(r.file.slice(1),[17,9,31,134,100,255]);else{assert.deepEqual(r.file.slice(1,3),[11,7]);assert.ok(Math.abs(r.file[3]-224)<4)};steps.push(c+':'+alt)}
  for(const [name,c] of [['所见即所得','.vditor-wysiwyg'],['即时渲染','.vditor-ir'],['分屏预览','.vditor-preview']]){
    await button(name).click();const allow=button('允许转换');if(await allow.isVisible())await allow.click()
    await pure(c);await pure(c,'photo')
    await sel(c,'LEFT_MARK','END_MARK')
    const r=await paste()
    assert.equal(r.pixels?.length,2,JSON.stringify([name,r.types,r.plain,r.error]));assert.deepEqual(r.pixels[0],[17,9,31,134,100,255]);assert.deepEqual(r.pixels[1].slice(0,2),[11,7])
    assert.ok(r.html.indexOf('LEFT_MARK')<r.html.indexOf('<img')&&r.html.indexOf('<img')<r.html.indexOf('RIGHT_MARK')&&r.html.indexOf('RIGHT_MARK')<r.html.lastIndexOf('<img')&&r.html.lastIndexOf('<img')<r.html.indexOf('END_MARK'))
    assert.doesNotMatch(r.html,/blob:|localmd-asset:|pic\.png|other\.jpg/);steps.push(name+':mixed')
    await sel(c,'RIGHT_MARK','RIGHT_MARK');const txt=await paste();assert.match(txt.plain,/RIGHT_MARK/);assert.ok(!txt.file);steps.push(name+':text')
  }
  await button('更多').click();await p.getByRole('menuitemcheckbox',{name:'阅读模式'}).click()
  await pure('.vditor-preview')
  // Do not confuse literal Markdown source with a rendered image.
  await p.keyboard.press('Escape');await button('分屏预览').click()
  const sourceBox=f.locator('textarea.vditor-sv:visible')
  await sourceBox.focus();await sourceBox.evaluate(t=>{const i=t.value.indexOf('![image](pic.png)');t.setSelectionRange(i,i+17)})
  const literal=await paste();assert.equal(literal.plain,'![image](pic.png)');assert.ok(!literal.file);steps.push('SV Markdown source remains text')

  // A newer text copy wins after an image copy; no stale async replacement.
  await button('所见即所得').click();const rich='.vditor-wysiwyg'
  await f.locator(rich+' img[alt=photo]').first().click();await p.keyboard.press('Control+c')
  await sel(rich,'RIGHT_MARK','RIGHT_MARK');const newer=await paste()
  assert.match(newer.plain,/RIGHT_MARK/);assert.ok(!newer.file);steps.push('new text copy replaces old image')
  await f.locator(rich+' code').filter({hasText:'![literal]'}).evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);getSelection().removeAllRanges();getSelection().addRange(r)})
  const code=await paste();assert.match(code.plain,/!\[literal\]\(not-an-image\.png\)/);assert.ok(!code.file);steps.push('WYS code literal stays text')

  const linked=f.locator(rich+' a img[alt=linked]')
  await linked.evaluate(im=>{const r=document.createRange();r.selectNode(im);getSelection().removeAllRanges();getSelection().addRange(r)})
  const linkCopy=await paste();assert.deepEqual(linkCopy.file,['image/png',17,9,31,134,100,255]);steps.push('linked image pixel selection copies image without opening link')
  await f.locator(rich+' img[alt=image]').first().dblclick();await f.locator('#lmd-zoom[open]').waitFor()
  const zoom=await paste();assert.deepEqual(zoom.file,['image/png',17,9,31,134,100,255]);await p.keyboard.press('Escape');steps.push('WYS double click still opens zoom; Ctrl+C copies pixels')
  // Exercise the explicit clipboard-denial path. The OS write is denied here
  // only; all positive receipts are native external paste, not an emulated API.
  await p.evaluate(()=>{Object.defineProperty(navigator.clipboard,'write',{configurable:true,value:()=>Promise.reject(new DOMException('clipboard denied in QA','NotAllowedError'))})})
  try{
    await f.locator(rich+' img[alt=image]').first().click();await p.keyboard.press('Control+c')
    await p.getByText(/未能将图片写入系统剪贴板/).waitFor({state:'visible'})
    steps.push('clipboard denial shows failure without writing document')
  }finally{await p.evaluate(()=>delete navigator.clipboard.write)}

  // Run the built read-only visitor host on its own origin. Only two specific
  // local raster assets are served; a copy must not make another resource GET.
  const doc={id:'1'.repeat(32),rootId:'qa',path:'Copy.md',title:'Copy'},calls=[]
  guest=http(async(req,res)=>{try{
    const u=new URL(req.url,'http://localhost'),reply=(v)=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(v))
    calls.push([req.method,u.pathname])
    if(u.pathname==='/api/visitor/catalog')return reply({roots:[{id:'qa'}],docs:[doc]})
    if(u.pathname==='/api/visitor/docs/'+doc.id)return reply({...doc,text:source})
    if(u.pathname==='/api/visitor/docs/'+doc.id+'/images'){
      const n=u.searchParams.get('path');if(!['pic.png','other.jpg'].includes(n))return res.writeHead(404).end()
      return res.writeHead(200,{'Content-Type':n==='pic.png'?'image/png':'image/jpeg'}).end(await readFile(path.join(notes,n)))
    }
    const rel=u.pathname==='/'?'visitor.html':u.pathname.slice(1)
    if(!/^(visitor\.html|editor\.html|favicon\.svg|assets\/[\w.-]+)$/.test(rel))return res.writeHead(404).end()
    const ct={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'}[path.extname(rel)]
    res.writeHead(200,{'Content-Type':ct}).end(await readFile(path.join('dist/web',rel)))
  }catch{res.writeHead(500).end()}}).listen(0,'127.0.0.1');await once(guest,'listening')
  await p.goto('http://127.0.0.1:'+guest.address().port+'/?doc='+doc.id)
  f=p.frameLocator('iframe.guest-reader')
  await f.locator('.vditor-preview img[alt=photo][src^="blob:"]').waitFor()
  const imageReads=()=>calls.filter(x=>x[1].endsWith('/images')).length,before=imageReads()
  await pure('.vditor-preview')
  assert.equal(imageReads(),before);assert.ok(calls.every(x=>x[0]==='GET'));steps.push('guest uses authorized image without extra GET or writes')
  assert.equal(await readFile(path.join(notes,'Copy.md'),'utf8'),source);assert.deepEqual(writes,[]);assert.deepEqual(errors,[])
  console.log('PASS',browser.version(),steps, 'No document writes.')
}catch(error){console.error('Completed',steps);throw error}
finally{await browser?.close();await api?.close();if(receiver)await new Promise(ok=>receiver.close(ok));if(guest)await new Promise(ok=>guest.close(ok));await rm(dir,{recursive:true,force:true,maxRetries:3})}
