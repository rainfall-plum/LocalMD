import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,writeFile,mkdtemp,mkdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createHash} from 'node:crypto'
import net from 'node:net'
const req=createRequire(resolve('package.json')), {chromium}=req('playwright'),{parse,stringify}=req('yaml')
const {createServer}=await import(pathToFileURL(resolve('dist/server/server.js')))
const {loadConfig}=await import(pathToFileURL(resolve('dist/server/config.js')))
const dir=process.env.QA_CROSS_PERSIST_DIR||process.env.TEMP,b=await chromium.launch({channel:'chrome',headless:true})
const tb='| First | Last |\n| --- | --- |\n| Alpha | Middle |\n| Center | Bravo |'
const results={chrome:b.version(),errors:[],external:0,rows:[]}
const hash=x=>createHash('sha256').update(x).digest('hex')
const data=md=>Buffer.from('\ufeff'+md.replaceAll('\n','\r\n'),'utf8')
const lines=bytes=>bytes.toString('utf8').replace(/^\ufeff/,'').replaceAll('\r\n','\n')
const record=async(mode,k)=>{
 const d=await mkdtemp(join(dir,'scratch-')),notes=join(d,'docs')
 await mkdir(notes)
 const entry=join(notes,'isolated.md')
 const body=k==='ul'?'- Alpha\n- Bravo\n- Next':k==='heading'?'## Alpha\n\nBravo':k==='lower'?'- [x] Alpha\n\nBravo':tb
 const md='Before\n\n'+body+'\n\nAfter\n'
 await writeFile(entry,data(md))
 const cfg=parse(await readFile(resolve('localmd.example.yaml'),'utf8'))
 cfg.roots=[{id:'qatest',path:notes,access:'edit'}];cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode=mode
 Object.assign(cfg.storage,{stateDir:join(d,'state'),imageDir:join(d,'images')});cfg.lan.sharesFile=join(d,'shares.yaml');cfg.logging.enabled=false
 cfg.server.port=await new Promise((ok,fail)=>{const s=net.createServer().once('error',fail);s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>ok(port))})})
 const conf=join(d,'qa.yaml');await writeFile(conf,stringify(cfg));process.env.LOCALMD_CONFIG=conf
 const service=await createServer(loadConfig(conf))
 const obs={mode,k,md,allow:k==='lower',switches:k!=='remove',diskHash:hash(data(md)),responses:[]};results.rows.push(obs)
 let ctx
 try{
 await service.app.listen({host:'127.0.0.1',port:cfg.server.port})
 ctx=await b.newContext({viewport:{width:1350,height:900}})
 await ctx.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{results.external++;return r.abort()})
 await ctx.addInitScript(k=>{if(window!==top)return
 if(k==='lower')localStorage.setItem('localmd.ui.allowMarkdownConversion','true')
 if(k==='remove')for(const key of ['autoContextPanel','selectionToolbar'])localStorage.setItem('localmd.ui.'+key,'false')
 },k)
 const p=await ctx.newPage();p.setDefaultTimeout(5000)
 p.on('pageerror',e=>results.errors.push(e.message.slice(0,120)))
 p.on('response',r=>{if(r.request().method()==='PUT'&&r.url().endsWith('/content'))obs.responses.push(r.status())})
 await p.goto(service.ticket())
 const ready=async()=>{
 await p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
 const f=p.frameLocator('iframe.lmd-editor'),pane=f.locator(mode==='sv'?'textarea.vditor-sv:visible':'.vditor-'+mode+'>.vditor-reset:visible')
 await pane.waitFor()
 return {f,pane}
 }
 const {f,pane}=await ready()
 obs.protected=await f.locator('#guard').isVisible()
 if(obs.protected)return
 const actual=async()=>await pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.value:e.innerHTML)
 obs.initialDom=await actual()
 const pos=await p.locator('iframe.lmd-editor').boundingBox()
 async function pick(pane,mode,back,part){
 const start=part?1:0,end=part?4:5
 if(mode==='sv'){
  await pane.focus()
  await pane.evaluate((e,{start,end,back})=>{
    const a=e.value.indexOf('Alpha')+start,z=e.value.indexOf('Bravo')+end
    e.setSelectionRange(back?a+1:a,back?z:z-1,back?'backward':'forward')
  },{start,end,back})
  await p.keyboard.press(back?'Shift+ArrowLeft':'Shift+ArrowRight')
 }else{
  const pts=await pane.evaluate((e,{start,end})=>{
   const get=(word,d,right)=>{
    const walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT)
    for(let t;t=walk.nextNode();){
     const i=t.data.indexOf(word)
     if(i<0||t.parentElement.closest('.vditor-ir__marker,[contenteditable=false]'))continue
     const a=new Range();a.setStart(t,i+d-(right?1:0));a.setEnd(t,i+d+(right?0:1))
     const b=a.getBoundingClientRect();if(b.width>0)return [right?b.right-.55:b.left+.55,b.top+b.height/2]
    }
    throw Error('missing '+word)
   };return [get('Alpha',start,false),get('Bravo',end,true)]
  },{start,end})
  for(const xy of pts){xy[0]+=pos.x;xy[1]+=pos.y}
  await p.mouse.move(...pts[back?1:0]);await p.mouse.down();await p.mouse.move(...pts[back?0:1],{steps:6});await p.mouse.up()
  return pts
 }
}

 {
 await pick(pane,mode,false,false)
 if(k!=='remove')await f.locator('.lmd-selection-toolbar:visible:not([aria-busy=true])').waitFor()
 else await p.waitForTimeout(330)
 obs.selection=await pane.evaluate(e=>e instanceof HTMLTextAreaElement?e.value.slice(e.selectionStart,e.selectionEnd):getSelection().toString())
 if(!obs.selection.includes('Alpha')||!obs.selection.includes('Bravo'))throw Error('selection')
 obs.panel=await f.locator('.vditor-wysiwyg>.vditor-panel--none[data-top]').isVisible();obs.bar=await f.locator('.lmd-selection-toolbar').isVisible()
 if(k==='remove')await p.keyboard.press('Control+Shift+x')
 else {const button=f.locator('.lmd-selection-toolbar [data-format=bold]'); obs.enabled=await button.isEnabled(); if(obs.enabled)await button.click(); else await p.keyboard.press('Control+b')}
 }
 await p.waitForTimeout(580)
 obs.beforeSaveUntouched=(await readFile(entry)).equals(data(md))
 obs.domAfter=await actual()
 if(k==='remove'||k==='lower'&&mode!=='sv'){assert.ok(obs.beforeSaveUntouched);const preHistory=obs.responses.length;await p.keyboard.press('Control+s');await p.waitForTimeout(450);assert.ok((await readFile(entry)).equals(data(md)),'unsafe command changed persisted bytes');obs.rejected=true;obs.writes=obs.responses.length-preHistory;return}
 assert.ok(obs.enabled,'advertised supported template must be available')
 const save=async()=>{const response=p.waitForResponse(r=>r.url().endsWith('/content')&&r.request().method()==='PUT'&&r.ok(),{timeout:3000}).catch(()=>null)
 await p.keyboard.press('Control+s')
 const got=await response;await p.waitForTimeout(220);return !!got}
 obs.save=await save()
 const bytes=await readFile(entry);obs.saved=lines(bytes);obs.savedHash=hash(bytes);obs.bomCrlf=bytes.equals(data(obs.saved));const expected=(k==='heading'?md:md.replace('Alpha','**Alpha**')).replace('Bravo','**Bravo**');const want=k==='rows'?expected.replace(' | Middle |',' | **Middle** |').replace('| Center |','| **Center** |'):expected;assert.equal(obs.saved,want);assert.ok(obs.beforeSaveUntouched&&obs.bomCrlf)
 assert.ok(obs.save,'save response missing')
 await p.keyboard.press('Control+z');await p.waitForTimeout(420)
 obs.undoSave=await save();obs.undoExact=(await readFile(entry)).equals(data(md))
 await p.keyboard.press('Control+y');await p.waitForTimeout(420)
 obs.redoSave=await save();obs.redoExact=(await readFile(entry)).equals(bytes)
 await p.reload()
 const newDoc=await ready()
 obs.reopen={guard:await newDoc.f.locator('#guard').isVisible(),dom:await actual(),onDiskStable:(await readFile(entry)).equals(bytes)};assert.ok(obs.undoSave&&obs.undoExact&&obs.redoSave&&obs.redoExact&&obs.reopen.onDiskStable&&!obs.reopen.guard)
 }catch(e){obs.error=e.message.split('\n')[0].replace(/http[^ ]*/g,'local').slice(0,135)}
 finally{await ctx?.close();await service.close();console.log(mode,k,obs.error||'',obs.protected,obs.save,JSON.stringify(obs.saved),obs.undoExact,obs.redoExact,obs.reopen?.guard,obs.reopen?.onDiskStable);await writeFile(resolve(dir,'persistence.json'),JSON.stringify(results,null,1))}
}
try{
for(const mode of ['wysiwyg','ir','sv'])for(const k of ['ul','heading','rows','lower'])await record(mode,k)
await record('wysiwyg','remove')
}finally{await b.close()}
assert.equal(results.errors.length,0);assert.ok(results.rows.every(x=>!x.error&&!x.protected&&(x.rejected||x.reopen?.onDiskStable)),JSON.stringify(results.rows.map(({mode,k,error,protected:guard,rejected,reopen})=>({mode,k,error,guard,rejected,reopen:reopen?.onDiskStable}))))
