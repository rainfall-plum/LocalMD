// Real Chrome keyboard/Clipboard on isolated documents; source and rich intent are distinct.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {chromium} from 'playwright'
import {parse} from 'yaml'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const alpha='<!-- localmd:ol:a -->',roman='<!-- localmd:ol:i -->',bt=String.fromCharCode(96).repeat(3)
const fixture='1. ParentA\n   1. Twin'+alpha+'\n   2. Next\n   3. Last\n2. ParentB\n   1. Twin'+roman+'\n   2. More\n\nTarget\n\n'+bt+'md\n1. literal'+alpha+'\n'+bt+'\n'
const empty='1. ParentA\n\n   1. '+alpha+'\n\n2. End\n'
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lmd-runs-')),notes=path.join(dir,'notes'),result=[],errors=[]
const scenarios=['delete-wysiwyg','delete-ir','move-wysiwyg','move-ir','move-sv','paste-wysiwyg','paste-ir','empty-wysiwyg','empty-ir']
const chosen=scenarios.filter(x=>!process.argv[2]||new RegExp(process.argv[2]).test(x));let svc,browser
try{
 await fs.mkdir(notes);for(const key of chosen)await fs.writeFile(path.join(notes,key+'.md'),key.startsWith('empty')?empty:fixture)
 const cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await fs.readFile('localmd.example.yaml','utf8'))
 cfg.roots=[{id:'runs',access:'edit',path:notes}];Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
 cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='wysiwyg'
 const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));cfg.server.port=s.address().port;await new Promise(r=>s.close(r))
 svc=await createServer(cfg);await svc.app.listen({port:cfg.server.port,host:'127.0.0.1'})
 browser=await chromium.launch({channel:'chrome',headless:true})
 for(const key of chosen){
  const [cmd,mode]=key.split('-'),file=path.join(notes,key+'.md')
  const c=await browser.newContext({viewport:{width:1380,height:900}});try{
   await c.grantPermissions(['clipboard-read','clipboard-write'],{origin:svc.origin});await c.addInitScript(()=>{if(top===window){localStorage.setItem('localmd.ui.allowMarkdownConversion','true');localStorage.setItem('localmd.ui.legacyOrderedMarkers','"decimal"');localStorage.setItem('localmd.ui.nestedOrderedMarkers','"lower-roman"')}})
   const p=await c.newPage(),f=p.frameLocator('iframe.lmd-editor'),ready=()=>p.locator('iframe.lmd-editor[aria-busy=false]').waitFor()
   p.setDefaultTimeout(7500);p.on('pageerror',e=>errors.push(e.message))
   await p.goto(svc.ticket());await ready();await p.keyboard.press('Control+k');await p.getByRole('combobox').first().fill(key+'.md')
   await p.getByRole('option').filter({hasText:key+'.md'}).first().click();await p.waitForFunction(k=>document.title===k,key);await ready()
   await p.getByRole('button',{name:{wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}[mode],exact:true}).click();await ready()
   const pane=f.locator(mode==='sv'?'.vditor-preview > .vditor-reset:visible':'.vditor-'+mode+' > .vditor-reset:visible')
   const area=f.locator('textarea.vditor-sv'),lists=pane.locator('li > ol')
   const styles=()=>lists.evaluateAll(all=>all.map(e=>getComputedStyle(e).listStyleType))
   const save=async()=>{const receipt=p.waitForResponse(r=>r.request().method()==='PUT'&&new URL(r.url()).pathname.endsWith('/content'),{timeout:9000});await p.keyboard.press('Control+s');const r=await receipt;await r.finished();assert.equal(r.status(),200);return fs.readFile(file,'utf8')}
   const reopen=async()=>{await p.reload();await ready();await p.getByRole('button',{name:{wysiwyg:'所见即所得',ir:'即时渲染',sv:'分屏预览'}[mode],exact:true}).click();await ready();await lists.first().waitFor()}
   const root=pane.locator(':scope > ol').first();await lists.first().waitFor()
   if(cmd!=='empty'){assert.deepEqual(await styles(),['lower-alpha','lower-roman']);assert.ok((await pane.locator('pre code').first().textContent()).includes('literal'+alpha))}
   if(cmd==='delete'){
    await pane.focus();await lists.first().evaluate(ol=>{const a=ol.children[0].firstChild,b=ol.children[1].firstChild;getSelection().setBaseAndExtent(a,0,b,0)})
    await p.keyboard.press('Delete');const disk=await save()
    assert.ok(!disk.includes('Twin'+alpha)&&disk.includes('Next'+alpha)&&disk.includes('Twin'+roman),disk)
    await reopen();assert.deepEqual(await styles(),['lower-alpha','lower-roman'])
   }else if(cmd==='move'){
    if(mode==='sv'){await area.focus();await area.evaluate(t=>{const n=t.value.indexOf('Twin')+1;t.setSelectionRange(n,n)})}
    else {await lists.first().locator(':scope > li').first().click();await p.keyboard.press('Home');await p.keyboard.press('ArrowRight')}
    await p.keyboard.press('Shift+Tab');let disk=await save()
    assert.ok(!disk.includes('Twin'+alpha)&&disk.includes('Next'+alpha)&&disk.includes('Twin'+roman),disk)
    await p.keyboard.press('Tab');disk=await save()
    assert.ok(disk.includes('Next'+alpha)&&disk.split('Twin'+roman).length===3,disk)
    await reopen();assert.deepEqual(await styles(),['lower-roman','lower-alpha','lower-roman'])
   }else if(cmd==='paste'){
    // Select the whole first parent (including its nested run), not just
    // unformatted glyphs. The real editor owns both copy and paste.
    await pane.focus();await root.evaluate(ol=>{const r=document.createRange();r.selectNode(ol.firstElementChild);getSelection().removeAllRanges();getSelection().addRange(r)})
    await p.keyboard.press('Control+c')
    const payload=await p.evaluate(()=>navigator.clipboard.readText());assert.ok(payload.includes('ParentA')&&payload.includes('Next'),payload)
    const dest=pane.locator('p').filter({hasText:/^Target$/}).last();await dest.click();await p.keyboard.press('Home');await p.keyboard.press('Shift+End');await p.keyboard.press('Control+v')
    const disk=await save();assert.equal(disk.split('ParentA').length,3,disk);assert.equal(disk.split('Next').length,3,disk);assert.ok(disk.includes('Twin'+roman),disk)
    await reopen();assert.equal((await styles()).length,3);assert.equal((await styles())[0],'lower-alpha');assert.equal((await styles())[1],'lower-roman');assert.equal((await styles())[2],'lower-alpha',JSON.stringify({payload,disk}))
   }else{
    assert.deepEqual(await styles(),['lower-alpha']);await lists.first().locator('li').first().click();await p.keyboard.insertText('Filled');let disk=await save();assert.ok(disk.includes('Filled'+alpha),disk)
    await p.keyboard.press('Control+z');disk=await save();assert.ok(!disk.includes('Filled')&&disk.includes(alpha),disk)
    await p.keyboard.press('Control+y');disk=await save();assert.ok(disk.includes('Filled'+alpha),disk);await reopen();assert.deepEqual(await styles(),['lower-alpha'])
   }
   if(cmd!=='empty'){const text=await fs.readFile(file,'utf8');assert.ok(text.includes(bt+'md\n1. literal'+alpha+'\n'+bt));assert.ok(!(await root.innerText()).includes('localmd:ol:'))}
   result.push({key,pass:true})
  }catch(e){result.push({key,error:String(e.message).slice(0,1200)})}finally{await c.close()}
 }
 console.log(JSON.stringify({result,errors}));assert.deepEqual(result.filter(r=>!r.pass),[]);assert.deepEqual(errors,[])
}finally{await browser?.close();await svc?.close();await fs.rm(dir,{recursive:true,force:true})}
