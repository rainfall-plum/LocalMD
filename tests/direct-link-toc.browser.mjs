// Direct-mode native link navigation and TOC save before leaving; disposable data.
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import {chromium} from 'playwright'
import {loadConfig} from '../dist/server/config.js'
import {createServer} from '../dist/server/server.js'
const root=await realpath(os.tmpdir()),dir=await mkdtemp(path.join(root,'lmd-direct-link-')),notes=path.join(dir,'notes')
const A='# Alpha\n\n[Local](#section-a)\n\n[Go destination](B.md#destination)\n\n## Section A\n\nbefore\n'
const B='# Beta\n\n'+Array.from({length:35},(_,i)=>'Filler '+i).join('\n\n')+'\n\n## Destination\n\nlast\n'
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const until=async(fn,label,ms=10000)=>{const t=Date.now();while(Date.now()-t<ms){if(await fn())return;await sleep(50)}throw Error(label)}
const errors=[],outside=[],requests=[]
let browser,context,service,port
try{
 await mkdir(notes);await writeFile(path.join(notes,'A.md'),A);await writeFile(path.join(notes,'B.md'),B)
 const cfg=loadConfig('localmd.example.yaml');cfg.roots=[{id:'qa',path:notes,access:'edit'}]
 Object.assign(cfg.storage,{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')})
 if(cfg.lan)cfg.lan.sharesFile=path.join(dir,'shares.yaml')
 cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.ui.mode='sv'
 port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject).listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>resolve(n))})})
 cfg.server.port=port;service=await createServer(cfg);await service.app.listen({host:'127.0.0.1',port})
 browser=await chromium.launch({headless:true,channel:'chrome'});context=await browser.newContext({viewport:{width:1440,height:900}})
 await context.route(u=>/^https?:/.test(u.href)&&u.origin!==service.origin,r=>{outside.push(r.request().url());return r.abort()})
 await context.addInitScript(()=>{if(window===top){localStorage.setItem('localmd.ui.persistenceMode','"direct"');localStorage.setItem('localmd.ui.startup','"blank"')}})
 const p=await context.newPage();p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/docs/')){let body;try{body=r.postDataJSON()}catch{};requests.push({req:r,path:u.pathname,method:r.method(),body,time:Date.now()})}})
 p.on('response',r=>{const row=requests.find(x=>x.req===r.request());if(row){row.status=r.status();row.ack=Date.now()}})
 await p.goto(service.ticket());await p.getByRole('button',{name:'设置',exact:true}).waitFor()
 const cat=await p.evaluate(async()=>{const r=await fetch('/api/catalog');if(!r.ok)throw Error('catalog');return (await r.json()).docs})
 const id=name=>cat.find(f=>f.path===name+'.md').docId,docPath=name=>'/api/docs/'+id(name)
 const f=p.frameLocator('iframe.lmd-editor'),area=()=>f.locator('textarea.vditor-sv:visible').first(),preview=()=>f.locator('.vditor-preview:visible')
 const tree=p.locator('aside.sidebar .tree-body'),file=name=>tree.locator('button[data-menu-doc='+JSON.stringify(id(name))+']').first()
 const label=()=>p.locator('.breadcrumb').getAttribute('title'),disk=name=>readFile(path.join(notes,name+'.md'),'utf8')
 const writes=(name,mark)=>requests.slice(mark).filter(r=>r.path===docPath(name)+'/content'&&r.method==='PUT')
 const ordinary=(name,mark)=>requests.slice(mark).filter(r=>r.path.startsWith(docPath(name)+'/drafts/')&&r.method==='PUT'&&r.body?.kind!=='recovery')
 await p.locator('aside.sidebar .root-row').click();await file('A').click();await until(()=>area().isEditable(),'A editable')
 let mark=requests.length
 await area().click();await area().press('Control+End');await p.keyboard.insertText('DIRECT-LINK')
 const expectedA=A+'DIRECT-LINK';assert.equal(await area().inputValue(),expectedA)
 await preview().getByRole('link',{name:'Local',exact:true}).click({modifiers:['Control']})
 assert.equal(await label(),'qa/A.md');assert.equal(writes('A',mark).length,0);assert.equal(await disk('A'),A)
 await preview().getByRole('link',{name:'Go destination',exact:true}).click({modifiers:['Control']})
 await until(async()=>await label()==='qa/B.md'&&await area().isEditable(),'cross link opened')
 assert.equal(await disk('A'),expectedA);const put=writes('A',mark);assert.equal(put.length,1);assert.equal(put[0].status,200)
 assert.equal(ordinary('A',mark).length,0)
 const acquire=requests.slice(mark).find(r=>r.path===docPath('B')+'/lease'&&r.body?.action==='acquire')
 assert.ok(acquire&&acquire.time>=put[0].ack)
 const anchor=preview().getByRole('heading',{name:'Destination',exact:true})
 await until(()=>anchor.evaluate(el=>{const r=el.getBoundingClientRect(),pane=el.closest('.vditor-preview').getBoundingClientRect();return r.top>=pane.top-2&&r.top<pane.bottom}),'cross-document anchor should be visible after navigation')
 console.log('PASS same-document anchors do not save, actual dirty cross-document link saves before opening and locates B anchor')
 mark=requests.length
 await p.getByRole('button',{name:'设置',exact:true}).click()
 const dlg=p.getByRole('dialog');await dlg.getByRole('tab',{name:'工作区',exact:true}).click()
 await dlg.getByRole('button',{name:'生成或更新目录',exact:true}).click()
 await until(async()=> (await area().inputValue()).includes('<!-- localmd:toc:start -->'),'actual TOC inserted')
 const toc=await area().inputValue()
 assert.equal(await disk('B'),B);assert.equal(writes('B',mark).length,0)
 await file('A').click();await until(async()=>await label()==='qa/A.md'&&await area().isEditable(),'after TOC direct leave')
 assert.equal(await disk('B'),toc);assert.equal(writes('B',mark).length,1);assert.equal(ordinary('B',mark).length,0)
 console.log('PASS direct manual TOC is reviewed before original save, then saved exactly once by document navigation')
 assert.deepEqual(errors,[]);assert.deepEqual(outside,[])
}finally{
 await context?.close();await browser?.close();await service?.close()
 if(port){const s=net.createServer();await new Promise((resolve,reject)=>s.once('error',reject).listen(port,'127.0.0.1',resolve));await new Promise(resolve=>s.close(resolve))}
 const target=await realpath(dir);assert.equal(path.dirname(target),root);assert.ok(path.basename(target).startsWith('lmd-direct-link-'));await rm(target,{recursive:true,force:true,maxRetries:4,retryDelay:200})
}