// Exercise the actual app and its iframe with synthetic Markdown. Never touches a user's notes.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,realpath,rm,stat,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {parse} from 'yaml'
import {chromium} from 'playwright'
import {createServer} from '../dist/server/server.js'

const exe=process.env.LOCALMD_BROWSER_EXECUTABLE,evidence=process.env.LOCALMD_PICKER_EVIDENCE
const browser=await chromium.launch(exe?{executablePath:exe}:{channel:process.env.BROWSER_CHANNEL||'chrome'})
const fence=String.fromCharCode(96).repeat(3),singleBlock=fence+'powershell\nWrite-Host "Hello"\n'+fence+'\n'
const metrics=[],saveChecks=[]
const hash=b=>createHash('sha256').update(b).digest('hex')
const saveEvidence={editor:hash(await readFile('dist/web/editor.html')),commit:process.env.QA_COMMIT??'isolated',checks:saveChecks}
if(evidence)await mkdir(evidence,{recursive:true})
const writeSaveEvidence=()=>evidence?writeFile(path.join(evidence,'save-receipts.json'),JSON.stringify(saveEvidence,null,2)):Promise.resolve()
async function liveGeometry(list){
  return list.evaluate(l=>{
    const menu=l.parentElement,selected=l.querySelector('[aria-selected=true]'),active=l.querySelector('.active')
    const viewport={width:innerWidth,height:innerHeight},box=el=>{
      const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,height:r.height}
    }
    const hit=el=>{const b=el.getBoundingClientRect();return el.contains(document.elementFromPoint((b.left+b.right)/2,(b.top+b.bottom)/2))}
    const bounds=box(l),row=box(active)
    return {viewport,menu:box(menu),list:bounds,active:row,listHeight:l.clientHeight,scroll:l.scrollTop,
      activeVisible:row.top>=bounds.top-1&&row.bottom<=bounds.bottom+1&&hit(active),
      activeName:active.textContent,selectedName:selected?.textContent,
      searchReachable:hit(menu.querySelector('input')),manualReachable:hit(menu.querySelector('button'))}
  })
}
try{
  for(const [width,height,touch,dark] of [[1280,800,false,false],[768,700,false,true],[390,844,true,false],[320,350,true,true],[320,276,false,false]]){
    // Between a heading and a paragraph the panel also has both move actions;
    // this reproduces the flex-wrap which used to clip the left of the menu.
    const source=width===320&&height===350?'# QA\n\n'+singleBlock+'\nTail\n':singleBlock
    let app,ctx
    const dir=await mkdtemp(path.join(tmpdir(),'localmd-language-menu-'))
    const check={width,height,touch,dark,sourceHash:hash(source),stage:'setup',samples:[],requests:[],external:[],cleanup:{},pass:false}
    saveChecks.push(check)
    try{
      const notes=path.join(dir,'notes'),file=path.join(notes,'sample.md');await mkdir(notes);await writeFile(file,source)
      const cfg=parse(await readFile('localmd.example.yaml','utf8'));cfg.roots=[{id:'test',path:notes,access:'edit'}]
      Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')});cfg.plantuml.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(dir,'unused-shares.yaml')
      cfg.server.port=await new Promise((ok,fail)=>{const sock=net.createServer().once('error',fail).listen(0,'127.0.0.1',()=>{const port=sock.address().port;sock.close(()=>ok(port))})})
      app=await createServer(cfg);await app.app.listen({host:'127.0.0.1',port:cfg.server.port})
      ctx=await browser.newContext({viewport:{width,height},hasTouch:touch,colorScheme:dark?'dark':'light'})
      await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==app.origin,r=>{check.external.push(r.request().url());return r.abort()})
      const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(7000)
      let contentPath
      page.on('request',req=>{
        const u=new URL(req.url())
        if(u.origin!==app.origin||req.method()!=='PUT'||!u.pathname.endsWith('/content'))return
        const d=req.postDataJSON()
        check.requests.push({path:u.pathname,method:req.method(),at:performance.now(),requestId:d.requestId,text:d.text,baseRev:d.baseRev,branch:d.branch,editSeq:d.editSeq})
      })
      await page.goto(app.ticket());const frame=page.frameLocator('iframe.lmd-editor')
      await frame.locator('.vditor-wysiwyg__preview code').first().click()
      const catalog=await page.request.get(app.origin+'/api/catalog')
      try{
        assert.equal(catalog.status(),200)
        const docs=(await catalog.json()).docs;assert.equal(docs.length,1)
        const doc=docs.find(d=>d.rootId==='test'&&d.path==='sample.md');assert(doc)
        check.docId=doc.docId;contentPath='/api/docs/'+encodeURIComponent(doc.docId)+'/content'
      }finally{await catalog.dispose()}
      const rule=frame.getByRole('button',{name:'代码语言',exact:true}), enter=touch?'tap':'click'
      await rule[enter]();const search=frame.getByRole('combobox',{name:'搜索代码语言'}),list=frame.getByRole('listbox',{name:'语言列表'});await search.waitFor()
      const m=await liveGeometry(list),b=m.menu,v=m.viewport
      metrics.push({width,height,touch,dark,...m})
      if(evidence){await writeFile(path.join(evidence,'geometry.json'),JSON.stringify(metrics,null,2));await page.screenshot({path:path.join(evidence,width+'x'+height+'.png')})}
      assert.ok(b.left>=0&&b.right<=v.width+1&&b.top>=0&&b.bottom<=v.height+1,'picker inside iframe '+JSON.stringify(m))
      assert.equal(m.activeName,'PowerShell')
      assert.ok(m.activeVisible&&m.searchReachable&&m.manualReachable&&m.listHeight>=29,'selection and all menu regions reachable '+JSON.stringify(m))
      if(width===1280){
        await page.setViewportSize({width:320,height:350})
        await list.evaluate(el=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))))
        const reflow=await liveGeometry(list)
        assert.ok(reflow.menu.left>=0&&reflow.menu.right<=320&&reflow.activeVisible&&reflow.manualReachable,'expanded menu follows viewport and active option '+JSON.stringify(reflow))
      }
      const block=frame.locator('.vditor-wysiwyg__pre code').first();await search.press('ArrowDown')
      const n=await liveGeometry(list);assert.ok(n.activeVisible&&n.activeName!==m.activeName,'keyboard navigation stays visible')
      await search.press('Escape');await search.waitFor({state:'hidden'});assert.ok(await rule.evaluate(el=>document.activeElement===el))
      await rule[enter]();await search.fill('python');await search.press('Enter');assert.equal((await rule.innerText()).trim(),'Python')
      assert.match(await block.textContent(),/Write-Host "Hello"/)
      const expected=source.replace('powershell','python'),expectedBytes=Buffer.from(expected)
      check.stage='real save';assert.deepEqual(await readFile(file),Buffer.from(source));assert.equal(check.requests.length,0,'no implicit original PUT')
      check.beforeStat={size:(await stat(file)).size,mtimeNs:String((await stat(file,{bigint:true})).mtimeNs)}
      // The Windows ReplaceFileW operation can briefly remove the name while
      // a still-pending save is replacing it. A sampling read only observes
      // that window; it is NOT the acceptance condition. Require the exact
      // original-content HTTP response and then immediately read the file.
      let sampling=true
      const poller=(async()=>{
        while(sampling){
          const at=performance.now()
          try{const b=await readFile(file);check.samples.push({at,end:performance.now(),hash:hash(b),bytes:b.length})}
          catch(e){if(e.code!=='ENOENT')throw e;check.samples.push({at,end:performance.now(),exception:'ENOENT'})}
          if(sampling)await new Promise(r=>setTimeout(r,60))
        }
      })()
      // Attach a rejection observer immediately so a non-ENOENT reader error
      // cannot become an unhandled rejection while the real PUT is in flight.
      poller.catch(()=>{})
      try{
        const [res]=await Promise.all([page.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname===contentPath),page.keyboard.press('Control+s')])
        check.response={status:res.status(),at:performance.now()}
        assert.equal(res.status(),200,'successful original save response required')
        const request=res.request().postDataJSON()
        assert.equal(request.text,expected,'exact requested original content')
        assert.equal(check.requests.length,1,'one real original-content PUT')
        assert.equal(check.requests[0].path,contentPath);assert.equal(check.requests[0].requestId,request.requestId)
        assert.equal(await res.finished(),null,'response body completion')
        check.response.finishedAt=performance.now()
        const result=await res.json();assert(result.baseRev&&!result.pending,'confirmed revision, not an uncertain save')
        check.response.baseRev=result.baseRev
        const b=await readFile(file);assert.deepEqual(b,expectedBytes,'exact original physical bytes immediately after success')
        check.saved={hash:hash(b),bytes:b.length,exists:true,mtimeNs:String((await stat(file,{bigint:true})).mtimeNs)}
      }finally{sampling=false;await poller}
      for(const x of check.samples){
        if(x.exception==='ENOENT')assert(x.at<check.response.finishedAt,'file missing after completed save')
        else assert(x.hash===check.sourceHash||x.hash===hash(expectedBytes),'partial or unexpected original bytes during replace')
      }
      check.stage='reload';await page.reload()
      await page.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
      await frame.locator('.vditor-wysiwyg__preview code').first().click()
      assert.equal((await rule.innerText()).trim(),'Python','actual saved editor reopen')
      assert.match(await block.textContent(),/Write-Host "Hello"/)
      const fresh=await page.request.get(app.origin+'/api/docs/'+encodeURIComponent(check.docId))
      try{assert.equal(fresh.status(),200);const saved=await fresh.json();assert.equal(saved.text,expected);assert.equal(saved.baseRev,check.response.baseRev);assert(!saved.truncated)}
      finally{await fresh.dispose()}
      const reopened=await readFile(file);assert.deepEqual(reopened,expectedBytes);assert.equal(check.requests.length,1)
      check.reopen={hash:hash(reopened),bytes:reopened.length,exists:true}
      assert.deepEqual(errors,[]);assert.deepEqual(check.external,[])
      check.stage='complete';check.pass=true
      console.log('PASS '+width+'×'+height,JSON.stringify(m))
    }catch(e){check.error=String(e?.stack??e);throw e}
    finally{
      try{await ctx?.close();check.cleanup.contextClosed=true;await app?.close();check.cleanup.serviceClosed=true
        const real=await realpath(dir);assert.equal(path.dirname(real),await realpath(tmpdir()));assert(path.basename(real).startsWith('localmd-language-menu-'))
        await rm(real,{force:true,recursive:true,maxRetries:5})
        check.cleanup.fixtureRemoved=true
      }finally{await writeSaveEvidence()}
    }
  }
}finally{await browser.close()}
