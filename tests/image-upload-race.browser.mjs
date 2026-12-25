// Regression for pending native Enter and stale asynchronous uploads. Run with
// a built LocalMD checkout and real Chrome. Only disposable notes/archives.
import assert from 'node:assert/strict'
import net from 'node:net';import {once} from 'node:events'
import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os'
import {createHash} from 'node:crypto'
import {chromium} from 'playwright';import sharp from 'sharp'
import {loadConfig} from '../dist/server/config.js';import {createServer} from '../dist/server/server.js'
const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-image-followup-')),notes=path.join(root,'notes'),images=path.join(root,'images')
const marker='#localmd-scale=85',encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const md=ref=>'![image]('+ref+marker+')'
const source={Queue:'QUEUE\n',BlankRace:'TOP\n\nTAIL\n',Stale:'SAFE\n',Move:'FIRST\n\nSECOND\n',SwitchFrom:'ORIGINAL\n',SwitchTo:'DESTINATION\n'}
const out=[]
let app,browser,ctx
const digest=b=>createHash('sha256').update(b).digest('hex')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const selectedCases=process.argv.slice(2)
try{
  await fs.mkdir(notes,{recursive:true})
  const png=await sharp({create:{width:88,height:44,channels:3,background:'#467ba4'}}).png().toBuffer()
  const png2=await sharp({create:{width:88,height:44,channels:3,background:'#916e47'}}).png().toBuffer()
  for(const [name,s] of Object.entries(source))await fs.writeFile(path.join(notes,name+'.md'),encode(s))
  const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:images})
  cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.ui.mode='wysiwyg';cfg.save.mode='manual';cfg.save.draftDelayMs=180
  const sock=net.createServer().listen(0,'127.0.0.1');await once(sock,'listening');cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
  app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  ctx=await browser.newContext({viewport:{width:1360,height:900}});await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:app.origin})
  const apiImage=r=>new URL(r.url()).pathname.endsWith('/images')
  const apiSave=r=>r.method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content')
  async function run(id,fn){
    if(selectedCases.length&&!selectedCases.includes(id))return
    const rec={id,errors:[],images:[],requests:[],events:[],stage:'start'}
    let p
    const pages=[]
    try{
      const start=async name=>{
        p=await ctx.newPage();pages.push(p);p.setDefaultTimeout(10000)
        p.on('pageerror',e=>rec.errors.push(e.message))
        p.on('request',r=>{if(apiImage(r)||apiSave(r))rec.requests.push({method:r.method(),url:r.url()})})
        await p.route(u=>/^https?:/.test(u.href)&&u.origin!==app.origin,r=>{rec.errors.push('external request');return r.abort()})
        await p.addInitScript(()=>{window.pasteEvidence=[];window.addEventListener('paste',e=>window.pasteEvidence.push({trusted:e.isTrusted,files:e.clipboardData.files.length,types:[...e.clipboardData.types]}),true)})
        await p.goto(app.ticket());await ready();await open(name)
      }
      const button=name=>p.getByRole('button',{name,exact:true})
      const frame=()=>p.frameLocator('iframe.lmd-editor')
      const pane=()=>frame().locator('.vditor-wysiwyg > .vditor-reset:visible')
      const sourceArea=()=>frame().locator('textarea.vditor-sv:visible')
      const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
      const open=async name=>{
        await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(name+'.md')
        await p.getByRole('option').filter({has:p.getByText(name+'.md',{exact:true})}).first().click()
        await p.waitForFunction(n=>document.title===n,name);await ready()
      }
      const mode=async kind=>{await button({wys:'\u6240\u89c1\u5373\u6240\u5f97',ir:'\u5373\u65f6\u6e32\u67d3',sv:'\u5206\u5c4f\u9884\u89c8'}[kind]).click();await ready()}
      const line=t=>pane().getByText(t,{exact:true})
      const end=async t=>{await line(t).click();await p.keyboard.press('End')}
      const raw=async name=>fs.readFile(path.join(notes,name+'.md'))
      const save=async(name,expected)=>{
        await Promise.all([p.waitForResponse(r=>apiSave(r.request())&&r.ok()),p.keyboard.press('Control+s')])
        const actual=await raw(name);assert.deepEqual(actual,encode(expected),name+' exact source: '+JSON.stringify(actual.toString('utf8')))
      }
      const clipboard=async (data,text)=>p.evaluate(({data,text})=>{
        const formats={'image/png':new Blob([new Uint8Array(data)],{type:'image/png'})}
        if(text!==undefined)formats['text/plain']=new Blob([text],{type:'text/plain'})
        return navigator.clipboard.write([new ClipboardItem(formats)])
      },{data:[...data],text})
      const uploadResult=()=>p.waitForResponse(r=>r.request().method()==='POST'&&apiImage(r.request())&&r.ok())
      const blobImage=ref=>pane().locator('img[data-lmd-src="'+ref+'"][src^="blob:"]')
      const archive=async (ref,bytes,exact=false)=>{
        const archived=path.resolve(notes,ref)
        assert.ok(!path.relative(images,archived).startsWith('..'),'image stored in the private QA archive')
        const b=await fs.readFile(archived);assert.equal(path.basename(archived).split('.')[0],digest(b))
        if(exact)assert.deepEqual(b,bytes,'file upload must preserve original container bytes')
        else{
          const raw=x=>sharp(x).removeAlpha().raw().toBuffer({resolveWithObject:true})
          const a=await raw(b),expected=await raw(bytes)
          assert.equal(a.info.width,expected.info.width);assert.equal(a.info.height,expected.info.height)
          assert.deepEqual(a.data,expected.data)
        }
        rec.images.push({ref,sha:digest(b),bytes:b.length});return ref
      }
      const paste=async (data,text)=>{
        const priorCount=await pane().locator('img[data-lmd-paste-scale]').count()
        await clipboard(data,text)
        const sent=uploadResult();await p.keyboard.press('Control+v')
        const ref=(await (await sent).json()).path
        await pane().locator('img[data-lmd-paste-scale]').nth(priorCount).waitFor()
        const image=blobImage(ref+marker).last();await image.waitFor();await image.evaluate(im=>im.decode())
        assert.equal(await image.evaluate(im=>im.hasAttribute('data-lmd-paste-scale')),true)
        await archive(ref,data);return ref
      }
      const pauseFirst=async()=>{
        let release,observed,enabled=true,held=new Promise(r=>release=r),seen=new Promise(r=>observed=r),calls=0
        const handler=async route=>{
          if(!enabled||route.request().method()!=='POST'||!apiImage(route.request()))return route.fallback()
          calls++
          if(calls===1){observed();await held}
          await route.continue()
        }
        await p.route('**/images',handler)
        return {seen,release:()=>release(),calls:()=>calls,close:async()=>{enabled=false;release();await p.unroute('**/images',handler)}}
      }
      const trustedEvents=async()=>p.frames().find(x=>x.url().includes('/editor.html')).evaluate(()=>window.pasteEvidence)
      await fn({rec,start,open,mode,frame,pane,sourceArea,button,end,raw,save,clipboard,uploadResult,blobImage,archive,paste,pauseFirst,trustedEvents,page:()=>p})
      assert.deepEqual(rec.errors,[]);rec.pass=true
    }catch(e){rec.error=e.stack;process.exitCode=1}
    finally{for(const page of pages.reverse())await page.close().catch(()=>{});out.push(rec);console.log(JSON.stringify({id,pass:rec.pass,stage:rec.stage,error:rec.error,images:rec.images,timing:rec.timing}))}
  }

  await run('queue',async a=>{
    await a.start('Queue');await a.end('QUEUE')
    const gate=await a.pauseFirst(),received=[]
    const handler=async response=>{if(response.request().method()==='POST'&&apiImage(response.request())&&response.ok())received.push((await response.json()).path)}
    a.page().on('response',handler)
    try{
      await a.clipboard(png);await a.page().keyboard.press('Control+v');await gate.seen
      await a.clipboard(png2);await a.page().keyboard.press('Control+v')
      await sleep(120);assert.equal(gate.calls(),1,'second paste must await first upload')
      gate.release()
      for(let i=0;i<150&&received.length<2;i++)await sleep(30)
      assert.equal(received.length,2)
      await a.blobImage(received[1]+marker).waitFor();await a.archive(received[0],png);await a.archive(received[1],png2)
      await a.page().keyboard.type('TAIL')
      await a.save('Queue','QUEUE\n\n'+md(received[0])+'\n\n'+md(received[1])+'\n\nTAIL\n')
    }finally{await gate.close();a.page().off('response',handler)}
  })
  await run('blank-race',async a=>{
    await a.start('BlankRace')
    // Preload before Enter, so the clipboard round-trip cannot accidentally
    // wait past Vditor's pending 90ms undo/input timer. Then hold the upload
    // until the timer must have executed.
    await a.clipboard(png)
    await a.end('TOP');await a.page().keyboard.press('Enter');await a.page().keyboard.press('Enter')
    const blanks=a.pane().locator(':scope > p').filter({hasText:/^[\s\u200b]*$/})
    assert.equal(await blanks.count(),2);await blanks.first().click({position:{x:3,y:4}})
    const gate=await a.pauseFirst()
    try{
      const response=a.uploadResult();await a.page().keyboard.press('Control+v');await gate.seen
      await sleep(260);gate.release()
      const ref=(await (await response).json()).path
      const im=a.blobImage(ref+marker);await im.waitFor()
      const cursor=await im.evaluate(el=>{
        const n=getSelection().anchorNode,block=(n instanceof Element?n:n.parentElement).closest('p'),image=el.closest('p')
        return {next:block===image.nextElementSibling,empty:/^[\s\u200b]*$/.test(block.textContent)}
      })
      assert.deepEqual(cursor,{next:true,empty:true})
      await a.page().keyboard.type('MORE');await a.save('BlankRace','TOP\n\n'+md(ref)+'\n\nMORE\n\nTAIL\n')
    }finally{await gate.close()}
  })

  await run('stale-queue',async a=>{
    await a.start('Stale');await a.end('SAFE')
    const gate=await a.pauseFirst()
    try{
      await a.clipboard(png);await a.page().keyboard.press('Control+v');await gate.seen
      await a.clipboard(png2);await a.page().keyboard.press('Control+v')
      // Neither pending request was initiated at the newly edited text.
      await a.page().keyboard.type('Z');const first=a.uploadResult();gate.release();await first
      await sleep(700)
      assert.equal(await a.pane().locator('img').count(),0,'pending queue must not insert either image at a stale target after typing')
      await a.save('Stale','SAFEZ\n')
    }finally{await gate.close()}
  })
  await run('move',async a=>{
    await a.start('Move');await a.end('FIRST')
    const gate=await a.pauseFirst()
    try{
      await a.clipboard(png);await a.page().keyboard.press('Control+v');await gate.seen
      await a.end('SECOND')
      const first=a.uploadResult();gate.release();await first;await sleep(500)
      assert.equal(await a.pane().locator('img').count(),0,'caret movement invalidates pending insert')
      await a.page().keyboard.type('Q')
      await a.save('Move','FIRST\n\nSECONDQ\n')
    }finally{await gate.close()}
  })
  await run('switch',async a=>{
    await a.start('SwitchFrom');await a.end('ORIGINAL');const gate=await a.pauseFirst()
    try{
      await a.clipboard(png);await a.page().keyboard.press('Control+v');await gate.seen
      // Host deliberately refuses navigation while its real upload is in
      // flight (workspace.open guard). Verify that UX, then retry after the
      // first request finishes; no queued image can land in the destination.
      await a.page().keyboard.press('Control+k');await a.page().getByRole('combobox').first().fill('SwitchTo.md')
      await a.page().getByRole('option').filter({has:a.page().getByText('SwitchTo.md',{exact:true})}).first().click()
      await sleep(160);assert.equal(await a.page().title(),'SwitchFrom','navigation intentionally blocked while uploading')
      await a.page().keyboard.press('Escape')
      const response=a.uploadResult();gate.release();await response;await sleep(350)
      await a.open('SwitchTo');await a.end('DESTINATION')
      await a.page().keyboard.type('Q');assert.equal(await a.pane().locator('img').count(),0)
      await a.save('SwitchTo','DESTINATIONQ\n')
      assert.deepEqual(await a.raw('SwitchFrom'),encode(source.SwitchFrom))
    }finally{await gate.close()}
  })
}finally{
  await ctx?.close();await browser?.close();await app?.close()
  if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(out,null,2))
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^localmd-image-followup-/)
  await fs.rm(root,{recursive:true,force:true,maxRetries:4})
}
