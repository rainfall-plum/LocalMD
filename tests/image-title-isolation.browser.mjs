// Train the actual editor through ordinary keyboard edits, never bypass image policy.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import sharp from 'sharp'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'

const modes={wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}
const variants={blocked:'/blocked-local-probe.png',missing:'missing-local-probe.png',valid:'sample.png'}
const cases=Object.entries(modes).flatMap(([mode,label])=>Object.entries(variants).flatMap(([kind,url])=>[null,'author-tip 中'].map((title,i)=>{
  const id=mode+'-'+kind+'-'+i
  const body='KEEP FIRST.\n\n![ICON]('+url+(title?' "'+title+'"':'')+')\n\nORDINARY\n\nKEEP LAST.\n'
  return {mode,label,kind,url,title,id,body,after:body.replace('ORDINARY','ORDINARYX')}
}))).filter(c=>!process.argv[2]||new RegExp(process.argv[2]).test(c.id))
assert(cases.length)
const bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'localmd-image-title-')),notes=path.join(tmp,'notes')
const report={tests:[],external:[],errors:[],browser:'',platform:process.platform,started:new Date().toISOString()}
const out=process.env.LOCALMD_IMAGE_TITLE_RESULTS
let svc,browser,ctx
try {
  await fs.mkdir(notes)
  await fs.writeFile(path.join(notes,'sample.png'),await sharp({create:{width:20,height:10,channels:3,background:'#537c70'}}).png().toBuffer())
  for(const c of cases)await fs.writeFile(path.join(notes,c.id+'.md'),bytes(c.body))
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'qa',path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual'
  cfg.server.port=await new Promise((resolve,reject)=>{const s=net.createServer().once('error',reject).listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>resolve(n))})})
  assert.notEqual(cfg.server.port,17680)
  svc=await createServer(cfg)
  await svc.app.listen({host:'127.0.0.1',port:cfg.server.port})
  browser=await chromium.launch({headless:true,...(process.env.LOCALMD_BROWSER_EXECUTABLE?{executablePath:process.env.LOCALMD_BROWSER_EXECUTABLE}:{channel:'chrome'})});report.browser=browser.version()
  ctx=await browser.newContext({viewport:{width:1280,height:800}})
  await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==svc.origin,r=>{report.external.push(r.request().url());return r.abort()})
  await ctx.addInitScript(()=>{if(window===parent)localStorage.setItem('localmd.ui.allowMarkdownConversion','true')})
  const page=await ctx.newPage();page.setDefaultTimeout(10000)
  page.on('pageerror',e=>report.errors.push(e.message))
  await page.goto(svc.ticket())
  const f=page.frameLocator('iframe.lmd-editor')
  const ready=async()=>{await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor(); await f.locator('#editor:not(.locked)').waitFor()}
  const setMode=async c=>{await ready();await page.getByRole('button',{name:c.label,exact:true}).click();await f.locator('html[data-mode='+c.mode+']').waitFor({state:'attached'});await ready()}
  await ready()
  const catalog=await page.evaluate(async()=>await (await fetch('/api/catalog')).json())
  for(const c of cases){
    const row={id:c.id,expected:c.after,checks:[],saves:[],contentPuts:0,draftPuts:0};report.tests.push(row)
    let onRequest
    try {
      const doc=catalog.docs.find(d=>d.path===c.id+'.md');assert(doc)
      const file=path.join(notes,doc.path)
      const initial=await fs.stat(file,{bigint:true})
      const target=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/content'
      const draftPrefix=svc.origin+'/api/docs/'+encodeURIComponent(doc.docId)+'/drafts/'
      const isContentPut=req=>req.method()==='PUT'&&req.url()===target
      onRequest=req=>{
        if(isContentPut(req))row.contentPuts++
        if(req.method()==='PUT'&&req.url().startsWith(draftPrefix))row.draftPuts++
      }
      page.on('request',onRequest)
      await page.goto(svc.origin+'/?doc='+encodeURIComponent(doc.docId)); await page.waitForFunction(id=>document.title===id,c.id); await ready()
      await setMode(c)
      const pane=f.locator(c.mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+c.mode+'>.vditor-reset:visible')
      const rendered=c.mode==='sv'?f.locator('.vditor-preview:visible'):pane
      const img=rendered.locator('img[data-lmd-src="'+c.url+'"]').first()
      const imageState=async()=>{
        const hasError=c.kind!=='valid'
        const selector='img[data-lmd-src="'+c.url+'"]'+(hasError?'[data-lmd-image-error]':'[src^="blob:"]')
        const current=rendered.locator(selector).first()
        await current.waitFor({state:'visible'})
        const state=await current.evaluate(async(el,valid)=>{
          if(valid)await el.decode()
          return {title:el.getAttribute('title'),alt:el.getAttribute('alt'),sourceTitle:el.closest('[data-type=img]')?.querySelector('.vditor-ir__marker--title')?.textContent??null,src:el.getAttribute('src'),width:el.naturalWidth,error:el.dataset.lmdImageError??null,description:el.getAttribute('aria-description'),placeholder:getComputedStyle(el,'::after').content}
        },!hasError)
        // IR now exposes the same authored image attributes as WYS/preview,
        // while its independent Markdown title marker must remain exact.
        assert.equal(state.alt,'ICON')
        assert.equal(state.title,c.title)
        if(c.mode==='ir')assert.equal(state.sourceTitle,c.title===null?null:'"'+c.title+'"')
        if(hasError){
          assert.ok(state.error);assert.equal(state.description,state.error);assert.equal(state.src,null);assert.equal(state.width,0)
          if(c.kind==='blocked')assert.equal(state.error,'已阻止远程或绝对路径图片')
        }else{
          assert.equal(state.error,null);assert.equal(state.description,null);assert.equal(state.width,20)
        }
        return state
      }
      row.before=await imageState();row.checks.push('image state and original title')
      // Actual hover keeps the rejected-image reason available without overwriting its title.
      if(c.kind!=='valid'){
        await img.hover()
        row.hover=await img.evaluate(el=>getComputedStyle(el,'::after').content)
        assert.ok(row.hover.includes(row.before.error),'UI diagnostic hover')
        row.checks.push('hover diagnostic')
      }
      const placeCaret=async()=>{
        await pane.focus()
        if(c.mode==='sv')await pane.evaluate(el=>{const i=el.value.indexOf('ORDINARY');assertSource(i);function assertSource(n){if(n<0)throw Error('missing ordinary paragraph')}; el.setSelectionRange(i+8,i+8)})
        else await pane.evaluate(el=>{const t=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let n=t.nextNode();n;n=t.nextNode()){if(n.textContent==='ORDINARY'){getSelection().collapse(n,8);return}}throw Error('missing ordinary paragraph')})
      }
      // Hover/open with no edit must not create a draft or rewrite the original.
      await page.waitForTimeout(cfg.save.draftDelayMs+100)
      assert.equal(row.contentPuts,0,'open/hover content PUT')
      assert.equal(row.draftPuts,0,'open/hover draft PUT')
      assert.deepEqual(await fs.readFile(file),bytes(c.body),'open/hover original bytes')
      assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,initial.mtimeNs,'open/hover rewrote original')
      const save=async(expected,mark)=>{
        const sample={stage:mark};row.saves.push(sample)
        const before=row.contentPuts
        if(c.mode==='sv'){
          // Distinguish a keyboard/undo defect from a delayed disk receipt.
          sample.sourceBefore=await pane.evaluate(el=>({text:el.value,focused:document.activeElement===el,start:el.selectionStart,end:el.selectionEnd}))
          assert.equal(sample.sourceBefore.text,expected,mark+': textarea content before save')
        }
        const start=performance.now()
        const [response]=await Promise.all([
          page.waitForResponse(r=>isContentPut(r.request()),{timeout:15000}),
          page.keyboard.press('Control+s')
        ])
        sample.status=response.status();sample.ms=Math.round(performance.now()-start)
        assert.ok(response.ok(),mark+': content PUT returned '+sample.status)
        assert.equal(await response.finished(),null,mark+': response not finished')
        const text=response.request().postDataJSON()?.text
        assert.equal(text,expected,mark+': content PUT payload')
        const result=await fs.readFile(file)
        row[mark]=result.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n')
        assert.deepEqual(result,bytes(expected),'exact Markdown, original title, BOM + CRLF')
        assert.equal(row.contentPuts,before+1,mark+': single content PUT')
        row.checks.push(mark)
      }
      await placeCaret()
      await page.keyboard.type('X');await page.waitForTimeout(350);await save(c.after,'saved')
      await pane.focus();await page.keyboard.press('Control+z');await page.waitForTimeout(350);await save(c.body,'undo')
      await page.keyboard.press('Control+y');await page.waitForTimeout(350);await save(c.after,'redo')
      const writesBeforeReopen=[row.contentPuts,row.draftPuts],beforeReopen=await fs.stat(file,{bigint:true})
      await page.reload();await setMode(c)
      row.reopenedImage=await imageState();row.checks.push('reopened image diagnostic and author title')
      await setMode({...c,mode:'sv',label:modes.sv})
      assert.equal((await f.locator('textarea.vditor-sv:visible').inputValue()).replaceAll('\r\n','\n'),c.after)
      row.checks.push('reopened Markdown source')
      await page.waitForTimeout(cfg.save.draftDelayMs+100)
      assert.deepEqual(await fs.readFile(file),bytes(c.after))
      assert.deepEqual([row.contentPuts,row.draftPuts],writesBeforeReopen,'reopen issued a PUT')
      assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,beforeReopen.mtimeNs,'reopen rewrote original')
      row.pass=true
    }catch(e){row.error=String(e.message).slice(0,900)}
    finally {
      if(onRequest)page.off('request',onRequest)
      console.log(c.id,row.pass?'PASS':'FAIL',row.checks.join(', '),row.error||'')
      if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
    }
  }
}finally{
  await ctx?.close()
  await browser?.close()
  await svc?.close()
  const rp=await fs.realpath(tmp)
  if(path.dirname(rp)===await fs.realpath(os.tmpdir())&&path.basename(rp).startsWith('localmd-image-title-'))await fs.rm(rp,{recursive:true,force:true})
}
assert.deepEqual(report.external,[])
assert.deepEqual(report.errors,[])
assert.ok(report.tests.every(t=>t.pass),'image title isolation')
