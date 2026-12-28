// Adversarial follow-up for recently changed upload/display paths. Run with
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
const source={Formats:'FORMATS\n',Mixed:'MIXED\n',Dup:'DUP\n',Draft:'DRAFT\n'}
const out=[]
let app,browser,ctx
const digest=b=>createHash('sha256').update(b).digest('hex')
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const selectedCases=process.argv.slice(2)
try{
  await fs.mkdir(notes,{recursive:true})
  const png=await sharp({create:{width:88,height:44,channels:3,background:'#467ba4'}}).png().toBuffer()
  const formats=[
    ['PNG','png','image/png',png],
    ['JPEG','jpg','image/jpeg',await sharp(png).jpeg().toBuffer()],
    ['GIF','gif','image/gif',await sharp(png).gif().toBuffer()],
    ['WebP','webp','image/webp',await sharp(png).webp().toBuffer()],
  ]
  // Repeated references to the exact same local resource must not get more
  // image GETs just because half of them have a display fragment.
  const existingSha=digest(png),existingPath='../images/'+existingSha.slice(0,2)+'/'+existingSha+'.png'
  await fs.mkdir(path.join(images,existingSha.slice(0,2)),{recursive:true});await fs.writeFile(path.resolve(notes,existingPath),png)
  source.Load='# Repetition\n\n'+Array.from({length:48},(_,i)=>'![fixture-'+i+']('+existingPath+(i%2?marker:'')+')').join('\n\n')+'\n'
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
        const beforeUploads=rec.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/images')).length
        let sent
        if(text!==undefined){
          // A clipboard that provides text and pixels but no structural HTML
          // cannot define their ordering. Explicitly choose the old image-only
          // outcome, never silently discard the independent text flavor.
          await p.keyboard.press('Control+v')
          const order=frame().getByRole('dialog',{name:'选择图文顺序'});await order.waitFor()
          assert.equal(rec.requests.filter(r=>r.method==='POST'&&r.url.endsWith('/images')).length,beforeUploads)
          sent=uploadResult();await order.getByRole('button',{name:'仅插入图片',exact:true}).click()
        }else{sent=uploadResult();await p.keyboard.press('Control+v')}
        const ref=(await (await sent).json()).path
        await pane().locator('img[data-lmd-paste-scale]').nth(priorCount).waitFor()
        const image=blobImage(ref+marker).last();await image.waitFor();await image.evaluate(im=>im.decode())
        assert.equal(await image.evaluate(im=>im.hasAttribute('data-lmd-paste-scale')),true)
        await archive(ref,data);return ref
      }
      const trustedEvents=async()=>p.frames().find(x=>x.url().includes('/editor.html')).evaluate(()=>window.pasteEvidence)
      await fn({rec,start,open,mode,frame,pane,sourceArea,button,end,raw,save,clipboard,uploadResult,blobImage,archive,paste,trustedEvents,page:()=>p})
      assert.deepEqual(rec.errors,[]);rec.pass=true
    }catch(e){rec.error=e.stack;process.exitCode=1}
    finally{for(const page of pages.reverse())await page.close().catch(()=>{});out.push(rec);console.log(JSON.stringify({id,pass:rec.pass,stage:rec.stage,error:rec.error,images:rec.images,timing:rec.timing}))}
  }

  await run('formats',async a=>{
    await a.start('Formats');await a.end('FORMATS')
    const refs=[]
    for(const [name,ext,mimeType,bytes] of formats){
      a.rec.stage='real-file-input-'+name
      const response=a.uploadResult()
      await a.frame().locator('input[type=file]').setInputFiles({name:name+'.'+ext,mimeType,buffer:bytes})
      const ref=(await (await response).json()).path
      assert.equal(path.extname(ref),'.'+ext)
      const im=a.blobImage(ref);await im.waitFor();await im.evaluate(el=>el.decode())
      assert.equal(await im.evaluate(el=>el.hasAttribute('data-lmd-paste-scale')),false)
      await a.archive(ref,bytes,true);refs.push('!['+name+']('+ref+')')
      a.rec.stage='browser-file-paste-'+name
      // Chrome's OS-facing ClipboardItem only promises PNG; this second
      // check supplies a File to the same browser paste event handler. Do
      // not mislabel it as a native OS JPEG/GIF/WebP clipboard transaction.
      const uploaded=a.uploadResult()
      await a.pane().evaluate((el,args)=>{
        const x=new DataTransfer();x.items.add(new File([new Uint8Array(args.bytes)],args.name,{type:args.mimeType}))
        el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:x}))
      },{name:name+'.'+ext,mimeType,bytes:[...bytes]})
      const scaled=(await (await uploaded).json()).path
      assert.equal(scaled,ref,'original and scaled references share one archive')
      const selected=a.blobImage(ref+marker);await selected.waitFor();await selected.evaluate(el=>el.decode())
      assert.ok(await selected.evaluate(el=>el.hasAttribute('data-lmd-paste-scale')))
      await a.archive(ref,bytes,true);refs.push('!['+name+']('+ref+marker+')')
    }
    await a.page().keyboard.type('END')
    await a.save('Formats','FORMATS\n\n'+refs.join('\n\n')+'\n\nEND\n')
    const events=await a.trustedEvents();assert.equal(events.filter(e=>!e.trusted&&e.files===1).length,4)
    a.rec.events=events
  })
  await run('mixed',async a=>{
    await a.start('Mixed');await a.end('MIXED');a.rec.stage='actual-clipboard-png-plus-text'
    const ref=await a.paste(png,'TEXT-FLAVOR-SHOULD-NOT-BE-DUPLICATED')
    const events=await a.trustedEvents();assert.ok(events.some(e=>e.trusted&&e.files===1&&e.types.includes('text/plain')),'Chrome delivered both clipboard flavors')
    await a.page().keyboard.type('TAIL')
    await a.save('Mixed','MIXED\n\n'+md(ref)+'\n\nTAIL\n')
  })
  await run('duplicate',async a=>{
    await a.start('Dup');await a.end('DUP')
    const first=await a.paste(png),second=await a.paste(png);assert.equal(first,second)
    await a.page().keyboard.type('TAIL')
    const expected='DUP\n\n'+md(first)+'\n\n'+md(second)+'\n\nTAIL\n'
    await a.save('Dup',expected)
    a.rec.stage='only-first-duplicate-image-delete'
    await a.blobImage(first+marker).first().click();await a.frame().locator('#lmd-image-selection:visible').waitFor()
    await a.page().keyboard.press('Delete');assert.equal(await a.blobImage(first+marker).count(),1)
    await a.save('Dup','DUP\n\n'+md(first)+'\n\nTAIL\n')
    await a.page().keyboard.press('Control+z');await a.pane().locator('img[data-lmd-src="'+first+marker+'"]').nth(1).waitFor()
    await a.save('Dup',expected)
    await a.archive(first,png)
  })
  await run('draft',async a=>{
    await a.start('Draft');await a.end('DRAFT')
    const ref=await a.paste(png)
    const draft=a.page().waitForResponse(r=>r.request().method()==='PUT'&&r.url().includes('/drafts/')&&r.ok()&&r.request().postData()?.includes('RECOVER'))
    await a.page().keyboard.type('RECOVER');await draft
    assert.deepEqual(await a.raw('Draft'),encode(source.Draft),'manual draft does not overwrite original')
    const crumb=a.page().locator('.path-copy-button')
    await crumb.focus();await a.page().keyboard.press('Alt+w')
    const confirm=a.page().getByRole('button',{name:'\u4fdd\u7559\u8349\u7a3f\u5e76\u5173\u95ed',exact:true});await confirm.waitFor();await confirm.click()
    await a.open('Draft')
    const recover=a.button('\u67e5\u770b\u8349\u7a3f');await recover.waitFor();await recover.click()
    const dialog=a.page().getByRole('dialog',{name:'\u6062\u590d\u8349\u7a3f'})
    await dialog.getByRole('group',{name:'\u8349\u7a3f\u5217\u8868'}).getByRole('button').first().click()
    await dialog.getByRole('button',{name:'\u6062\u590d\u5230\u7f16\u8f91\u533a',exact:true}).click();await dialog.waitFor({state:'hidden'})
    await a.mode('sv')
    const expected='DRAFT\n\n'+md(ref)+'\n\nRECOVER\n'
    assert.equal(await a.sourceArea().inputValue(),expected)
    await a.save('Draft',expected)
    await a.mode('wys');await a.blobImage(ref+marker).waitFor();await a.archive(ref,png)
  })
  await run('load',async a=>{
    const t=performance.now();await a.start('Load')
    const all=a.pane().locator('img[data-lmd-src]');await all.nth(47).waitFor()
    await all.evaluateAll(async imgs=>{await Promise.all(imgs.map(im=>im.decode()))})
    const initial=performance.now()-t
    const geo=await all.evaluateAll(imgs=>imgs.map(im=>({width:im.getBoundingClientRect().width,scale:im.hasAttribute('data-lmd-paste-scale')})))
    assert.equal(geo.length,48);assert.equal(geo.filter(im=>im.scale).length,24)
    for(let i=0;i<48;i+=2)assert.ok(Math.abs(geo[i+1].width/geo[i].width-.85)<.012)
    const docId=new URL(a.page().url()).searchParams.get('doc')
    const gets=()=>a.rec.requests.filter(r=>r.method==='GET'&&apiImage({url:()=>r.url})&&new URL(r.url).pathname.includes('/docs/'+docId+'/')).length
    const initialGets=gets();assert.ok(initialGets<=1,'raw and scaled paths dedupe physical GET on a mount')
    const click=performance.now();await all.nth(45).click();await a.frame().locator('#lmd-image-selection:visible').waitFor()
    const clickMs=performance.now()-click
    await a.page().setViewportSize({width:1024,height:850});await sleep(200)
    assert.equal(gets(),initialGets,'scroll/selection/viewport resize must not reload shared media')
    await a.mode('ir')
    const ir=a.frame().locator('.vditor-ir img[data-lmd-src]');await ir.nth(47).waitFor()
    await ir.evaluateAll(async imgs=>{await Promise.all(imgs.map(im=>im.decode()))})
    assert.ok(gets()<=initialGets+1,'at most one new normalized GET for mode remount')
    assert.deepEqual(await a.raw('Load'),encode(source.Load))
    assert.equal(a.rec.requests.filter(r=>r.method==='PUT').length,0)
    a.rec.timing={initialMs:Math.round(initial),clickMs:Math.round(clickMs),initialGets,finalGets:gets(),images:48}
  })
}finally{
  await ctx?.close();await browser?.close();await app?.close()
  if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(out,null,2))
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^localmd-image-followup-/)
  await fs.rm(root,{recursive:true,force:true,maxRetries:4})
}
