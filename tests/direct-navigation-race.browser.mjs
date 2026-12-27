// Actual Chrome with disposable documents: final editor input and the
// physical ACK must precede any replacement view/lease, even during races.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const root=await realpath(os.tmpdir()),dir=await mkdtemp(path.join(root,'lmd-direct-nav-'))
const notes=path.join(dir,'notes'),originals={A:'# A\n\nAlpha\n',B:'# B\n\nBeta\n',C:'# C\n\nGamma\n'}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const gate=()=>{let release;const promise=new Promise(r=>release=r);return{promise,release}}
const until=async(fn,label,ms=8000)=>{const t=Date.now();while(Date.now()-t<ms){if(await fn())return;await sleep(40)}throw Error(label)}
const requests=[],failures=[],outside=[]
let browser,context,service,port,held
try{
 await mkdir(notes)
 for(const [name,source]of Object.entries(originals))await writeFile(path.join(notes,name+'.md'),source)
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
 if(cfg.lan)cfg.lan.sharesFile=path.join(dir,'shares.yaml')
 cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='sv'
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject).listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>resolve(n))})})
 cfg.server.port=port;service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({headless:true,channel:'chrome'});context=await browser.newContext({viewport:{width:1440,height:900}})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{outside.push(r.request().url());return r.abort()})
 await context.addInitScript(()=>{if(window===top){localStorage.setItem('localmd.ui.persistenceMode','"direct"');localStorage.setItem('localmd.ui.startup','"blank"')}})
 const p=await context.newPage();p.setDefaultTimeout(8000);p.on('pageerror',e=>failures.push(e.message))
 p.on('request',r=>{const url=new URL(r.url());if(url.pathname.startsWith('/api/docs/'))requests.push({path:url.pathname,method:r.method(),body:r.postDataJSON?.(),time:Date.now()})})
 await p.goto(service.ticket());await p.getByRole('button',{name:'设置',exact:true}).waitFor()
 const cat=await p.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog');return (await r.json()).docs})
 const id=name=>cat.find(f=>f.path===name+'.md').docId
 const docPath=name=>'/api/docs/'+id(name)
 const area=()=>p.frameLocator('iframe.lmd-editor').locator('textarea.vditor-sv:visible').first()
 const side=p.locator('aside.sidebar'),tree=side.locator('.tree-body')
 const file=name=>tree.locator('button[data-menu-doc='+JSON.stringify(id(name))+']').first()
 const label=()=>p.locator('.breadcrumb').getAttribute('title')
 const disk=name=>readFile(path.join(notes,name+'.md'),'utf8')
 await side.locator('.root-row').click();await file('A').click()
 await until(()=>area().isEditable(),'A editable')
 await area().click();await area().press('Control+End');await p.keyboard.insertText('LATEST-A')
 const expectedA=originals.A+'LATEST-A';assert.equal(await area().inputValue(),expectedA)
 const ack=gate();held=gate();let routeError
 await p.route(u=>u.pathname===docPath('A')+'/content',async route=>{
   if(route.request().method()!=='PUT')return route.continue()
   let res
   try{
    res=await route.fetch();assert.equal(res.status(),200);assert.equal(await disk('A'),expectedA)
    ack.release();await held.promise;await route.fulfill({response:res})
   }catch(e){routeError=e;ack.release();await route.abort().catch(()=>{})}
   finally{await res?.dispose()}
 },{times:1})
 const mark=requests.length
 await file('B').click()
 await Promise.race([ack.promise,sleep(10000).then(()=>{throw Error('old actual commit not reached')})])
 if(routeError)throw routeError
 assert.equal(await label(),'qa/A.md')
 assert.equal(await area().inputValue(),expectedA)
 assert.equal(await area().isEditable(),false,'hold must freeze actual editor while ACK is delayed')
 await file('C').click()
 assert.equal(await label(),'qa/A.md')
 assert.equal(requests.slice(mark).filter(r=>[docPath('B')+'/lease',docPath('C')+'/lease'].includes(r.path)&&r.body?.action==='acquire').length,0)
 held.release()
 await until(async()=>await label()==='qa/C.md'&&await area().isEditable(),'latest C not displayed after ACK')
 if(routeError)throw routeError
 assert.equal(requests.slice(mark).filter(r=>r.path===docPath('A')+'/content'&&r.method==='PUT').length,1)
 assert.equal(requests.slice(mark).filter(r=>r.path===docPath('B')+'/lease'&&r.body?.action==='acquire').length,0)
 assert.equal(await p.locator('.tab-bar:visible').count(),0)
 assert.equal(await p.locator('iframe.lmd-editor').count(),1)
 assert.equal(await disk('B'),originals.B)
 console.log('PASS rapid A→B→C: one actual A save, no B lease/iframe, C displayed only after A ACK')
 await area().click();await area().press('Control+End');await p.keyboard.insertText('LATEST-C')
 const expectedC=originals.C+'LATEST-C'
 await p.locator('.breadcrumb').getByRole('button',{name:'qa',exact:true}).click()
 await until(async()=>await p.locator('iframe.lmd-editor').count()===0&&await label()==='qa','directory preview did not leave editor')
 assert.equal(await disk('C'),expectedC)
 await p.goBack({waitUntil:'commit'}).catch(()=>{})
 await until(async()=>await label()==='qa/C.md'&&await area().isEditable(),'browser history did not restore C')
 assert.equal(await area().inputValue(),expectedC)
 assert.equal(await p.locator('iframe.lmd-editor').count(),1)
 console.log('PASS breadcrumb directory is zero editors; browser history restores exactly saved C')
 assert.deepEqual(failures,[]);assert.deepEqual(outside,[])
}finally{
 held?.release();await context?.close();await browser?.close();await service?.close()
 if(port){const s=net.createServer();await new Promise((resolve,reject)=>s.once('error',reject).listen(port,'127.0.0.1',resolve));await new Promise(resolve=>s.close(resolve))}
 const target=await realpath(dir);assert.equal(path.dirname(target),root);assert.ok(path.basename(target).startsWith('lmd-direct-nav-'));await rm(target,{recursive:true,force:true,maxRetries:4,retryDelay:200})
}