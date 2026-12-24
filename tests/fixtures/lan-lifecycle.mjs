// Additional transition acceptance. All documents and policy files are synthetic.
// No request goes to an actual LAN address. "background" is a controlled browser-lifecycle input.
import assert from 'node:assert/strict'
import { createServer as probePort } from 'node:net'
import { once } from 'node:events'
import { readFile, writeFile, rename, unlink, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
export async function visitorTransitions({browser,docs,origin,install,compare,capture}) {
 const a=docs.find(d=>d.r===0&&d.f===0&&d.n===0), b=docs.find(d=>d.r===1&&d.f===3&&d.n===0)
 assert.ok(a.id!==b.id&&a.file===b.file)
 const share=async selected=>install({version:1,enabled:true,folders:[],excludeFiles:[],files:selected.map(d=>({root:d.root,path:d.rel}))})
 const request=async (id,etag)=>fetch(origin+'/api/visitor/docs/'+id,etag?{headers:{'If-None-Match':etag}}:{})
 const two=await browser.newContext({viewport:{width:1280,height:800},locale:'zh-CN'}),p=await two.newPage()
 p.setDefaultTimeout(16000)
 const docH=title=>p.frameLocator('iframe[title="Markdown 阅读器"]').getByRole('heading',{name:title,exact:true}).first()
 const gone=()=>p.getByRole('heading',{name:'文档未共享或已移除'}).waitFor()
 const documentId=()=>new URL(p.url()).searchParams.get('doc')
 const checks=(g,id,a,b)=>compare('transition-'+g,id,a,b)
 const moved=path.join(path.dirname(a.abs),'变更文件名-验收.md')
 // Native headless Chrome does not necessarily change document.hidden when another tab is selected.
 // Keep the simulation inside this disposable browser context; do not patch the shipped app or fake HTTP.
 await two.addInitScript(()=>{
   let hidden=false
   Object.defineProperties(document,{hidden:{configurable:true,get:()=>hidden},visibilityState:{configurable:true,get:()=>hidden?'hidden':'visible'}})
   Object.defineProperty(window,'__qaPageVisibility',{value:state=>{hidden=state;document.dispatchEvent(new Event('visibilitychange'))}})
 })
 let apiCalls=0;p.on('request',r=>{if(r.url().includes('/api/visitor/'))apiCalls++})
 try {
   await share([a,b]);await p.goto(origin+'/?doc='+a.id);await docH(a.marker).waitFor()
   checks('same-name','both-entries-visible',await p.getByRole('link',{name:a.file,exact:true}).count(),2)
   checks('same-name','deep-link-selects-exact-root',await p.locator('.guest-location').getAttribute('title'),a.root+'/'+a.rel)
   const existing=await request(a.id);checks('validator','initial-status',existing.status,200)
   const tag=existing.headers.get('etag');checks('validator','has-opaque-validator',typeof tag==='string'&&tag.length>0,true)
   const cached=await request(a.id,tag);checks('validator','unchanged-shared-response',cached.status,304)
   checks('validator','unchanged-has-no-body',await cached.text(),'')
   const updated='SAVED-'+a.marker
   await writeFile(a.abs,a.text.replace('# '+a.marker,'# '+updated))
   const changed=await request(a.id,tag);checks('validator','changed-does-not-use-old-cache',changed.status,200)
   checks('validator','changed-body-new',((await changed.json()).text).startsWith('# '+updated),true)
   const nextTag=changed.headers.get('etag');checks('validator','changed-validator',typeof nextTag==='string'&&nextTag!==tag,true)
   await docH(updated).waitFor()
   checks('edit','active-reader-updated-without-reload',documentId(),a.id)
   await share([b]);await gone()
   checks('manual-revoke','all-reader-frames-gone',await p.locator('iframe[title="Markdown 阅读器"]').count(),0)
   checks('manual-revoke','no-lingering-body-or-source',await p.getByText(updated,{exact:false}).count(),0)
   checks('manual-revoke','same-name-not-auto-opened',documentId(),a.id)
   checks('manual-revoke','old-validator-no-longer-works',(await request(a.id,nextTag)).status,404)
   checks('manual-revoke','other-entry-remains',await p.locator('a[data-doc-id="'+b.id+'"]').isVisible(),true)
   await share([a,b]);await docH(updated).waitFor()
   checks('restore','reopened-exact-same-document',documentId(),a.id)
   await rename(a.abs,moved);await gone()
   checks('rename','reader-cleared',await p.locator('iframe[title="Markdown 阅读器"]').count(),0)
   checks('rename','old-link-no-read',(await request(a.id,nextTag)).status,404)
   checks('rename','different-path-not-authorized',await p.getByRole('link',{name:path.basename(moved),exact:true}).count(),0)
   checks('rename','no-sibling-switch',documentId(),a.id)
   await rename(moved,a.abs);await docH(updated).waitFor()
   checks('rename','return-to-original-path-reopens',documentId(),a.id)
   await unlink(a.abs);await gone()
   checks('delete','reader-cleared',await p.locator('iframe[title="Markdown 阅读器"]').count(),0)
   checks('delete','old-validator-returns-not-found',(await request(a.id,nextTag)).status,404)
   checks('delete','same-name-link-still-separate',documentId(),a.id)
   // Deletion retires the physical document ID. A new file may still match
   // the explicit path-based share rule, but must never inherit the old URL.
   const recreated='RECREATED-'+a.marker,recreatedText=a.text.replace('# '+a.marker,'# '+recreated)
   await writeFile(a.abs,recreatedText)
   let replacement,feed
   const deadline=Date.now()+8000
   do{
     const response=await fetch(origin+'/api/visitor/catalog')
     assert.equal(response.status,200)
     feed=await response.json()
     replacement=feed.docs.find(d=>d.rootId===a.root&&d.path===a.rel&&d.id!==a.id)
     if(replacement)break
     await pause(120)
   }while(Date.now()<deadline)
   assert.ok(replacement,'new physical file at an explicitly shared path never received its own catalog entry')
   const freshId=replacement.id
   checks('recreate','replacement-independent-of-sibling',freshId!==a.id&&freshId!==b.id,true)
   checks('recreate','catalog-only-new-and-sibling',feed.docs.map(d=>d.id).sort(),[freshId,b.id].sort())
   const retired=await request(a.id,nextTag)
   checks('recreate','old-link-still-not-found',retired.status,404)
   const retiredText=await retired.text()
   checks('recreate','old-link-no-old-or-new-body',retiredText.includes(updated)||retiredText.includes(recreated),false)
   await p.locator('a[data-doc-id="'+freshId+'"]').waitFor()
   checks('recreate','old-link-not-auto-replaced',documentId(),a.id)
   checks('recreate','old-reader-remains-cleared',await p.locator('iframe[title="Markdown 阅读器"]').count(),0)
   checks('recreate','old-catalog-entry-removed',await p.locator('a[data-doc-id="'+a.id+'"]').count(),0)
   const fresh=await request(freshId,nextTag);checks('recreate','new-file-not-stale',fresh.status,200)
   const body=await fresh.json()
   checks('recreate','document-bytes-fresh',{id:body.id,rootId:body.rootId,path:body.path,text:body.text},{id:freshId,rootId:a.root,path:a.rel,text:recreatedText})
   checks('recreate','new-file-has-new-validator',fresh.headers.get('etag')!==nextTag,true)
   const search=p.getByRole('searchbox',{name:'搜索共享文档'})
   await search.fill(a.root+'/'+a.rel)
   await p.locator('a[data-doc-id="'+freshId+'"]').waitFor()
   checks('recreate','search-excludes-same-name-sibling',await p.locator('a[data-doc-id]').evaluateAll(es=>es.map(e=>e.dataset.docId)),[freshId])
   await p.locator('a[data-doc-id="'+freshId+'"]').click();await docH(recreated).waitFor()
   checks('recreate','explicitly-opened-new-document',documentId(),freshId)
   checks('recreate','old-render-not-visible',await docH(updated).count(),0)
   await search.fill('')
   await p.evaluate(()=>window.__qaPageVisibility(true));await pause(300)
   const baseline=apiCalls;await share([b]);await pause(4800)
   checks('simulated-visibility','hidden-page-pauses-polling',apiCalls,baseline)
   await p.evaluate(()=>window.__qaPageVisibility(false));await gone()
   checks('simulated-visibility','return-revalidates',apiCalls>baseline,true)
   checks('simulated-visibility','revoked-reader-removed',await p.locator('iframe[title="Markdown 阅读器"]').count(),0)
   checks('simulated-visibility','current-link-is-not-replaced',documentId(),freshId)
   await capture(p,'1280x800-return-from-background-revoked')
 }catch(e){
   await capture(p,'transition-failure').catch(()=>{})
   const data=await p.locator('main').innerText({timeout:1500}).catch(()=>'<unavailable>')
   console.error('Visitor transition failed:',{lastLocation:p.url(),mainText:data.slice(0,400)})
   throw e
 }finally{
   await two.close()
   await rename(moved,a.abs).catch(e=>{if(e.code!=='ENOENT')throw e})
   await writeFile(a.abs,a.text)
 }
}
export async function ownerRestart({built,cfg,dir,compare,install,sharefile,browser}) {
 const {createServer}=await built('server')
 const fixture=path.join(dir,'owner-fixture');await mkdir(path.join(fixture,'允许'),{recursive:true})
 const a='允许/甲.md',b='允许/乙.md',c='其他.md'
 for(const rel of [a,b,c])await writeFile(path.join(fixture,rel),'# '+rel)
 const ownerCfg=structuredClone(cfg)
 ownerCfg.roots=[{id:'acceptance',path:fixture,access:'edit'}]
 ownerCfg.storage={...cfg.storage,stateDir:path.join(dir,'owner-state'),imageDir:path.join(dir,'owner-images')}
 ownerCfg.lan={sharesFile:sharefile,host:'192.0.2.1',port:17681} // TEST-NET (never a selected private interface); master off throughout.
 const rules={version:1,enabled:false,folders:[{root:'acceptance',path:'允许'}],files:[],excludeFiles:[]};await install(rules)
 const probe=probePort().listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));ownerCfg.server.port=port
 const ck=(n,v,e)=>compare('owner-restart',n,v,e)
 for(let generation=1;generation<=2;generation++) {
   let owner,ctx
   try{
     owner=await createServer(ownerCfg);await owner.app.listen({host:'127.0.0.1',port});owner.startLan()
     ctx=await browser.newContext();const client=ctx.request
     const session=await client.post(owner.origin+'/api/session',{headers:{origin:owner.origin},data:{ticket:new URL(owner.ticket()).hash.slice(1)}})
     assert.equal(session.status(),200);const {csrf}=await session.json(), headers={origin:owner.origin,'x-csrf-token':csrf}
     const publicState=await client.get(owner.origin+'/api/lan/status');assert.equal(publicState.status(),200)
     ck(generation+'/disabled',(await publicState.json()).enabled,false)
     const cat=await client.get(owner.origin+'/api/catalog');assert.equal(cat.status(),200)
     const entries=(await cat.json()).docs
     const ids=Object.fromEntries(entries.map(d=>[d.path,d.docId]))
     const read=async rel=>{const resp=await client.get(owner.origin+'/api/lan/docs/'+ids[rel]);assert.equal(resp.status(),200);return (await resp.json()).shared}
     ck(generation+'/folder-inherited',await read(a),true)
     ck(generation+'/folder-exception',await read(b),generation===1)
     ck(generation+'/file-opt-in',await read(c),generation!==1)
     if(generation===1){
       const set=async(rel,on)=>{const resp=await client.put(owner.origin+'/api/lan/docs/'+ids[rel],{headers,data:{shared:on}});assert.equal(resp.status(),200);return (await resp.json()).shared}
       ck('create-folder-exception',await set(b,false),false);ck('create-single-file-share',await set(c,true),true)
     }
   }finally{await ctx?.close();await owner?.close()}
 }
 const actual=await readFile(sharefile,'utf8');ck('retains-config-on-disk',actual.includes('其他.md')&&actual.includes('乙.md'),true)
}
