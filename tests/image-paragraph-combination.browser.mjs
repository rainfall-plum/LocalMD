// Combined real-Chrome regression: text-break edits and atomic image selection
// in the SAME isolated document. Use the ordinary host and browser keyboard.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import net from 'node:net'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import sharp from 'sharp'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const root=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-image-breaks-')),notes=path.join(root,'notes')
const before='# Before\n\n- KEEP\n\n',after='\n\n![solo](sample.png "Selected")\n\nTAIL\n\n## After\n\nEND\n'
const base=before+'TARGET'+after,payload='A\n\nB\nC\n',pasted=before+payload.trimEnd()+after
const edited=pasted.replace('A\n\nB\nC','A\nB\nC')
const removed=edited.replace('![solo](sample.png "Selected")\n\n','')
const encode=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const results=[]
let browser,service,ctx
try{
  await fs.mkdir(notes)
  for(const key of ['Backspace','Delete'])await fs.writeFile(path.join(notes,key+'.md'),encode(base))
  const attachment=path.join(notes,'sample.png')
  const png=await sharp({create:{width:160,height:72,channels:3,background:'#469347'}}).png().toBuffer()
  await fs.writeFile(attachment,png)
  const attachmentTime=(await fs.stat(attachment,{bigint:true})).mtimeNs
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'qa',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
  cfg.lan.sharesFile=path.join(root,'shares.yaml');cfg.plantuml.enabled=false;cfg.logging.enabled=false
  cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
  const sock=net.createServer().listen(0,'127.0.0.1');await once(sock,'listening')
  cfg.server.port=sock.address().port;await new Promise(r=>sock.close(r))
  service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,channel:process.env.BROWSER_CHANNEL||'chrome'})
  ctx=await browser.newContext({viewport:{width:1350,height:970}})
  await ctx.grantPermissions(['clipboard-read','clipboard-write'],{origin:service.origin})
  for(const key of ['Backspace','Delete']){
    const p=await ctx.newPage(),f=p.frameLocator('iframe.lmd-editor'),pane=f.locator('.vditor-wysiwyg > .vditor-reset:visible')
    const picture=pane.locator('img[alt=solo][src^="blob:"]'),file=path.join(notes,key+'.md')
    const ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
    const rec={key,stage:'start',writes:0,errors:[],version:browser.version()}
    const isSave=r=>r.method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content')
    p.setDefaultTimeout(10000);p.on('pageerror',e=>rec.errors.push(e.message));p.on('request',r=>{if(isSave(r))rec.writes++})
    await p.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{rec.errors.push('external request');return r.abort()})
    try{
      await p.addInitScript(()=>{window.trusted=[];for(const t of ['paste','keydown','click'])window.addEventListener(t,e=>window.trusted.push([t,e.key||'',e.isTrusted]),true)})
      await p.goto(service.ticket());await ready()
      await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(key+'.md')
      await p.getByRole('option').filter({has:p.getByText(key+'.md',{exact:true})}).first().click()
      await p.waitForFunction(key=>document.title===key,key);await ready()
      for(const scope of [p,f]){const b=scope.getByRole('button',{name:'\u5141\u8bb8\u8f6c\u6362',exact:true});if(await b.isVisible())await b.click()}
      await picture.waitFor()
      // Real mouse placement based on measured character bounds, not assigning a
      // synthetic Selection. Choose only the direct paragraph, never headers.
      const point=async(s,side,span=false)=>{
        const [x,y,x2,y2]=await pane.evaluate((el,[s,side])=>{
          const it=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n
          while(n=it.nextNode()){
            const i=n.data.indexOf(s)
            if(i<0||!n.parentElement.closest('p')||n.parentElement.closest('li'))continue
            const coord=end=>{const r=document.createRange(),at=i+(end?s.length-1:0)
              r.setStart(n,at);r.setEnd(n,at+1);const b=r.getBoundingClientRect()
              return [b.x+b.width*(end?.90:.10),b.y+b.height/2]}
            return [...coord(side==='end'),...coord(true)]
          }
          throw Error('text not found: '+s)
        },[s,side])
        const host=await p.locator('iframe.lmd-editor').boundingBox()
        await p.mouse.move(host.x+x,host.y+y);await p.mouse.down()
        if(span)await p.mouse.move(host.x+x2,host.y+y2,{steps:8})
        await p.mouse.up()
      }
      const save=async(expected)=>{
        await Promise.all([p.waitForResponse(r=>isSave(r.request())&&r.ok()),p.keyboard.press('Control+s')])
        assert.deepEqual(await fs.readFile(file),encode(expected),rec.stage+' bytes')
        assert.equal(await picture.count(),expected.includes('![solo]')?1:0)
        assert.deepEqual(await fs.readFile(attachment),png)
        assert.equal((await fs.stat(attachment,{bigint:true})).mtimeNs,attachmentTime)
      }
      rec.stage='paste';await point('TARGET','start',true)
      assert.equal(await pane.evaluate(()=>getSelection().toString()),'TARGET')
      await p.evaluate(s=>navigator.clipboard.writeText(s),payload)
      await p.keyboard.press('Control+v');await p.waitForTimeout(270);await save(pasted)
      rec.stage='text-break';await point(key==='Backspace'?'B':'A',key==='Backspace'?'start':'end')
      await p.keyboard.press(key);await p.waitForTimeout(240);await save(edited)
      rec.stage='image-boundary';await point('TAIL','start');await p.keyboard.press('Backspace')
      assert.ok(await picture.evaluate(im=>{
        const p=im.closest('p'),s=getSelection()
        return s.isCollapsed&&p.previousElementSibling.contains(s.anchorNode)
      }), 'caret should cross the image to the preceding edited paragraph')
      await p.keyboard.press('Delete')
      assert.ok(await picture.evaluate(im=>im.closest('p').nextElementSibling.contains(getSelection().anchorNode)),
        'caret should cross the image to TAIL rather than erase the picture')
      assert.equal(rec.writes,2)
      rec.stage='image-delete';await picture.click()
      await f.locator('#lmd-image-selection:visible').waitFor()
      await p.keyboard.press('Delete');await picture.waitFor({state:'detached'});await save(removed)
      rec.stage='image-undo';await p.keyboard.press('Control+z');await picture.waitFor();await save(edited)
      const real=await p.frames().find(frame=>frame.url().includes('/editor.html')).evaluate(()=>window.trusted)
      assert.ok(real.some(([type,,trusted])=>type==='paste'&&trusted),'actual browser paste event')
      assert.ok(real.some(([type,name,trusted])=>type==='keydown'&&name===key&&trusted),'actual browser keydown event')
      rec.stage='reopen';await p.reload();await ready();await picture.waitFor()
      assert.deepEqual(await fs.readFile(file),encode(edited));assert.deepEqual(await fs.readFile(attachment),png)
      assert.equal((await fs.stat(attachment,{bigint:true})).mtimeNs,attachmentTime)
      assert.equal(rec.writes,4);assert.deepEqual(rec.errors,[])
      rec.pass=true
    }catch(e){rec.error=e.stack;process.exitCode=1}
    finally{await p.close();results.push(rec);console.log(JSON.stringify(rec))}
  }
} finally {
  await ctx?.close();await browser?.close();await service?.close()
  if(process.env.QA_EVIDENCE)await fs.writeFile(process.env.QA_EVIDENCE,JSON.stringify(results,null,2))
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()))
  assert.ok(path.basename(root).startsWith('localmd-image-breaks-'))
  await fs.rm(root,{recursive:true,force:true,maxRetries:4})
}
