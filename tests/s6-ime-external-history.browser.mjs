// Real Chrome + synthetic composition events; this is not a physical system IME test.
// All notes, services, browser contexts, and external edits below are disposable.
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import * as fs from 'node:fs/promises'
import {createHash} from 'node:crypto'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createServer} from '../dist/server/server.js'
import {loadConfig} from '../dist/server/config.js'

const root=await fs.realpath(os.tmpdir())
const cases=['two-external-revisions','cancel-composition','revoke-lease']
const initial='# 外部版本核对基线\n'
const local='# 合成阶段真实本地输入\n'
const mid='# 磁盘第一个外部版本（中间）\n'
const newest='# 磁盘最后的外部版本（与上次长度不同）\n'
const digest=text=>createHash('sha256').update(text).digest('hex')
const bind=async(port=0)=>{
  const server=net.createServer()
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,'127.0.0.1',resolve))
  const actual=server.address().port
  await new Promise(resolve=>server.close(resolve))
  return actual
}
const until=async(predicate,description,ms=10000)=>{
  const deadline=Date.now()+ms
  while(Date.now()<deadline){
    if(await predicate())return
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  assert.fail(description)
}
const report=[]
let browser
try{
  browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'chrome',headless:true})
  for(const id of cases){
    const dir=await fs.mkdtemp(path.join(root,'LocalMD-s6-ime-revision-'))
    const notes=path.join(dir,'notes'),file=path.join(notes,'合成笔记.md')
    const row={id,chrome:browser.version(),pass:false,stage:'setup',contentWrites:0,cleanup:{}}
    const events=[],writes=[],outside=[],errors=[]
    let service,context,port
    try{
      await fs.mkdir(notes);await fs.writeFile(file,initial)
      const cfg=loadConfig('localmd.example.yaml')
      cfg.roots=[{id:'synthetic',path:notes,access:'edit'}]
      cfg.storage.stateDir=path.join(dir,'state')
      cfg.storage.imageDir=path.join(dir,'images')
      if(cfg.lan)cfg.lan.sharesFile=path.join(dir,'shares.yaml')
      cfg.plantuml.enabled=false
      cfg.save.mode='manual'
      cfg.server.port=port=await bind()
      row.port=port
      service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'})
      context=await browser.newContext({viewport:{width:1380,height:890}})
      await context.route(url=>/^https?:/.test(url.href)&&url.origin!==service.origin,route=>{outside.push(route.request().url());return route.abort()})
      const watch=(page,owner)=>{
        page.on('pageerror',error=>errors.push(error.message))
        page.on('response',res=>{
          const req=res.request(),url=new URL(req.url())
          if(!url.pathname.startsWith('/api/docs/'))return
          const method=req.method()
          if(method!=='PUT'&&method!=='POST')return
          let text
          try{text=req.postDataJSON()?.text}catch{}
          writes.push({owner,method,content:url.pathname.endsWith('/content'),draft:url.pathname.includes('/draft'),text,status:res.status()})
        })
        page.on('request',req=>{
          if(req.method()==='PUT'&&new URL(req.url()).pathname.endsWith('/content'))row.contentWrites++
        })
      }
      const page=await context.newPage();watch(page,'original')
      const cdp=await context.newCDPSession(page)
      await cdp.send('Network.enable')
      cdp.on('Network.eventSourceMessageReceived',({data})=>{try{events.push(JSON.parse(data))}catch{}})
      await page.goto(service.ticket());await page.locator('iframe').waitFor()
      const split=page.getByRole('button',{name:'分屏预览',exact:true})
      await split.click()
      const pane=page.frameLocator('iframe')
      const area=pane.locator('textarea:visible').first()
      await area.waitFor();await until(async()=>await area.inputValue()===initial,'initial source must be exact')
      const external=async(text)=>{
        const start=events.length
        await fs.writeFile(file,text)
        await until(()=>{
          const fresh=events.slice(start)
          return fresh.some(e=>e.type==='catalog.upsert'&&e.path===path.basename(file)&&e.size===Buffer.byteLength(text))&&
            fresh.some(e=>e.type==='doc.changed'&&typeof e.revision==='string'&&e.revision.endsWith(digest(text)))
        },'must observe actual catalog delta and revision for exact external bytes')
        assert.equal(await fs.readFile(file,'utf8'),text)
        assert.equal(await area.inputValue(),local,'external event must not replace active composition')
        row.externalRevisions=(row.externalRevisions||0)+1
      }
      row.stage='composition'
      await area.dispatchEvent('compositionstart',{data:'中文'})
      await page.locator('button[aria-label="分屏预览"]:disabled').waitFor()
      await area.fill(local)
      assert.equal(await area.inputValue(),local)
      await external(mid)
      if(id!=='revoke-lease')await external(newest)
      assert.equal(row.contentWrites,0,'no explicit write while composing')
      if(id==='two-external-revisions'){
        row.stage='preserve-conflict'
        await area.dispatchEvent('compositionend',{data:'中文'})
        await page.getByRole('button',{name:'查看差异',exact:true}).click()
        await page.getByText(local.trimEnd(),{exact:true}).first().waitFor()
        await page.getByText(newest.trimEnd(),{exact:true}).first().waitFor()
        assert.equal(await fs.readFile(file,'utf8'),newest)
        // The conflict checkpoint is a draft write, never a PUT to /content.
        await until(()=>writes.some(w=>w.owner==='original'&&w.draft&&w.status===200&&w.text===local),'exact local composition checkpoint must be acknowledged')
        assert.equal(row.contentWrites,0)
        row.draftAcknowledged=true
        await page.getByRole('button',{name:'采用磁盘版',exact:true}).click()
        await until(async()=>await area.inputValue()===newest,'explicit disk adoption must select the last revision')
      }else if(id==='cancel-composition'){
        row.stage='cancel'
        // Model cancellation by restoring the exact initial textarea before
        // dispatching compositionend with empty data; no native IME claims.
        await area.fill(initial)
        await area.dispatchEvent('compositionend',{data:''})
        await until(async()=>await area.inputValue()===newest,'cancelled composition must adopt latest external revision')
        assert.equal(await page.getByRole('button',{name:'查看差异',exact:true}).count(),0,'cancel must not manufacture a conflict')
        assert.ok(!writes.some(w=>w.draft&&w.text===local),'cancelled provisional text must not be committed as a draft')
      }else{
        row.stage='lease-revoked'
        const other=await context.newPage();watch(other,'new-owner')
        try{
          const before=events.length
          await other.goto(service.origin)
          await other.frameLocator('iframe.lmd-editor').getByRole('button',{name:'接管编辑',exact:true}).click()
          await other.getByRole('button',{name:'确认接管',exact:true}).click()
          await until(()=>events.slice(before).some(e=>e.type==='lease.revoked'),'actual server-side lease revocation')
          // The old editor is deliberately still composing. Its completed
          // input cannot become a write under a different, already granted owner.
          await area.dispatchEvent('compositionend',{data:'中文'})
          await pane.getByText(/当前标签只读/).waitFor()
          await other.getByRole('button',{name:'分屏预览',exact:true}).click()
          const otherArea=other.frameLocator('iframe').locator('textarea:visible').first()
          await otherArea.waitFor()
          await until(async()=>await otherArea.inputValue()===mid,'new owner sees only the actual disk version')
          assert.equal(await otherArea.evaluate(el=>el.readOnly),false,'new owner truly has edit access')
          assert.equal(await fs.readFile(file,'utf8'),mid,'obsolete editor cannot overwrite new owner disk')
          row.leaseRevoked=true
        }finally{await other.close()}
      }
      row.stage='final'
      assert.equal(row.contentWrites,0,'no unauthorized original file PUT')
      assert.equal(await fs.readFile(file,'utf8'),id==='revoke-lease'?mid:newest)
      assert.deepEqual(outside,[]);assert.deepEqual(errors,[])
      row.pass=true
    }catch(error){row.error=String(error.stack||error)}
    finally{
      row.writes=writes.map(w=>({owner:w.owner,status:w.status,method:w.method,content:w.content,draft:w.draft,local:w.text===local}))
      try{await context?.close();row.cleanup.contextClosed=true}catch(e){row.cleanup.contextError=String(e)}
      try{await service?.close();row.cleanup.serviceClosed=true}catch(e){row.cleanup.serviceError=String(e)}
      try{row.cleanup.portReleased=port===undefined||(await bind(port))===port}catch(e){row.cleanup.portReleased=false}
      try{
        const target=await fs.realpath(dir)
        assert.equal(path.dirname(target),root);assert.ok(path.basename(target).startsWith('LocalMD-s6-ime-revision-'))
        await fs.rm(target,{recursive:true,force:true,maxRetries:4,retryDelay:200})
        row.cleanup.fixtureRemoved=true
      }catch(e){row.cleanup.fixtureRemoved=false;row.cleanup.error=String(e)}
      if(!row.cleanup.contextClosed||!row.cleanup.serviceClosed||!row.cleanup.portReleased||!row.cleanup.fixtureRemoved)row.pass=false
      report.push(row);console.log(JSON.stringify(row))
    }
  }
}finally{await browser?.close()}
assert.equal(report.length,cases.length)
assert.ok(report.every(row=>row.pass),JSON.stringify(report.filter(row=>!row.pass)))
console.log('S6 external revision during synthetic composition: 3/3')
