// Windows QA: retained drafts do not own the edit lease. Genuine foreign
// editors, TTL, readonly, and old identity must still protect disk bytes.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {randomUUID,createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
if(process.platform!=='win32'){console.log('SKIP: requires Windows NTFS');process.exit(0)}
const repo=path.resolve(process.env.LOCALMD_RENAME_CLOSE_REPO||process.cwd())
const urls=p=>pathToFileURL(path.join(repo,p)).href
process.chdir(repo)
const {loadConfig}=await import(urls('dist/server/config.js'))
const {createServer}=await import(urls('dist/server/server.js'))
const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-close-rename-special-')),notes=path.join(tmp,'notes'),ref=path.join(tmp,'ref')
const out=process.env.LOCALMD_RENAME_CLOSE_HTTP
let svc,port,clients={}
const report={groups:[],http:[],cleanup:{},repo}
const sha=b=>createHash('sha256').update(b).digest('hex'),enc=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n'))
const nameFor=n=>path.join(notes,n)
const files=['clean.md','draft.md','race.md','foreign.md','ttl.md','external.md','group/one.md','group/inner/two.md','guard.md']
const bind=async(p=0)=>{const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(p,'127.0.0.1',r));const assigned=s.address().port;await new Promise((r,j)=>s.close(e=>e?j(e):r()));return assigned}
const until=async(fn,label,max=12000)=>{const end=Date.now()+max;do{if(await fn())return;await sleep(65)}while(Date.now()<end);throw Error('Timed out '+label)}
async function session(label){
  const headers={origin:svc.origin,'content-type':'application/json'},r=await fetch(svc.origin+'/api/session',{method:'POST',headers,body:JSON.stringify({ticket:new URL(svc.ticket()).hash.slice(1)})});assert.equal(r.status,200);clients[label]={...headers,cookie:r.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await r.json()).csrf};report.http.push({label,p:'/session',method:'POST',status:200})
}
async function call(label,p,method='GET',data,expected=200,code){
  const r=await fetch(svc.origin+'/api'+p,{method,headers:clients[label],body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(10000)})
  let body;try{body=await r.json()}catch{};report.http.push({label,p,method,status:r.status,code:body?.code})
  assert.equal(r.status,expected,p+' '+JSON.stringify(body).slice(0,300));if(code)assert.equal(body.code,code);return body
}
const cat=()=>call('A','/catalog').then(j=>j.docs)
const lookup=async n=>(await cat()).find(d=>d.rootId==='qa'&&d.path===n)
const at=async n=>{let f;await until(async()=>{f=await lookup(n);return !!f},n);return f}
const d=id=>'/docs/'+id
const get=(id,label='A')=>call(label,d(id))
const history=id=>call('A',d(id)+'/history')
const lease=async(id,label='A',action='acquire')=>{const tabId=randomUUID(),data=await call(label,d(id)+'/lease','POST',{action,tabId});return {id,label,tabId,...data}}
const release=(l,status=200,code)=>call(l.label,d(l.id)+'/lease','POST',{action:'release',tabId:l.tabId,token:l.token},status,code)
const renew=l=>call(l.label,d(l.id)+'/lease','POST',{action:'renew',tabId:l.tabId,token:l.token})
const op=(source,target,id,status=200,code,label='A',root='qa')=>call(label,'/library/files','POST',{action:'rename',root,source,target,expectedDocId:id},status,code)
const checkDisk=async(n,expected)=>assert.equal(sha(await fs.readFile(nameFor(n))),sha(enc(expected)),n+' exact disk bytes')
const records=new Map()
const save=async(l,text)=>{const snap=await get(l.id,l.label);return call(l.label,d(l.id)+'/content','PUT',{token:l.token,epoch:l.epoch,baseRev:snap.baseRev,text,branch:randomUUID(),editSeq:1,requestId:randomUUID()})}
const draft=async(l,text)=>{const snap=await get(l.id,l.label),branch=randomUUID();await call(l.label,d(l.id)+'/drafts/'+branch,'PUT',{baseRev:snap.baseRev,baseText:snap.text,text,editSeq:1});return {branch,text}}
async function verify(n,source,hasDraft=true){
  const r=records.get(source),m=await at(n);assert.equal(m.docId,r.id)
  const doc=await get(m.docId);assert.equal(doc.text,r.disk);await checkDisk(n,r.disk)
  const h=await history(r.id);assert.ok(h.some(x=>x.version===r.version));assert.equal((await call('A',d(r.id)+'/history/'+r.version)).text,r.before)
  if(hasDraft){assert.equal(doc.drafts.find(x=>x.branch===r.d.branch)?.text,r.d.text)}
  return r
}
function group(name,detail){report.groups.push({name,...detail});console.log('PASS',name,JSON.stringify(detail))}
try {
  await fs.mkdir(path.join(notes,'group','inner'),{recursive:true});await fs.mkdir(ref)
  for(const n of files)await fs.writeFile(nameFor(n),enc('# BEFORE '+n+'\n\nORIGINAL\n'))
  const readonly=path.join(ref,'readonly.md');await fs.writeFile(readonly,enc('# read only\n'))
  const cfg=loadConfig(path.join(repo,'localmd.example.yaml'));cfg.roots=[{id:'qa',path:notes,access:'edit'},{id:'ref',path:ref,access:'read'}];cfg.server.port=port=await bind();assert.notEqual(port,17680)
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')});cfg.plantuml.enabled=false;cfg.logging.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lease={heartbeatSeconds:1,ttlSeconds:4};cfg.scan.settleMs=120;cfg.save.mode='manual'
  svc=await createServer(cfg);await svc.app.listen({port,host:'127.0.0.1'});report.port=port;await session('A');await session('B')
  const guard=await fs.stat(nameFor('guard.md'),{bigint:true}),guardHash=sha(await fs.readFile(nameFor('guard.md')))
  for(const n of files.filter(v=>v!=='guard.md')){
    const id=(await at(n)).docId,l=await lease(id),before=(await get(id)).text,disk='# SAVED '+n+'\n\nKEEP '+n+'\n'
    await save(l,disk);const version=(await history(id))[0].version,uncommitted=n==='clean.md'?undefined:await draft(l,disk+'UNCOMMITTED '+n+'\n')
    await release(l);records.set(n,{id,before,disk,version,d:uncommitted})
  }
  for(const n of ['clean.md','draft.md']){
    const r=records.get(n);await op(n,'renamed-'+n,r.id);await verify('renamed-'+n,n,n!=='clean.md')
  }
  group('source retained draft is not occupancy, clean and dirty close',{bothRename200:true,originalBytes:true,historyAndDraft:true})
  const race=records.get('race.md'),pending=await lease(race.id),t=performance.now()
  await op('race.md','race-renamed.md',race.id,409,'BUSY');await checkDisk('race.md',race.disk)
  await release(pending);await op('race.md','race-renamed.md',race.id);await verify('race-renamed.md','race.md')
  group('actual lease before delayed release then same source rename',{busyBeforeAck:409,afterAck:200,elapsedMs:Math.round(performance.now()-t)})
  const foreign=records.get('foreign.md'),a=await lease(foreign.id),b=await lease(foreign.id,'B','takeover')
  await release(a,423,'LEASE_LOST');await renew(b)
  await op('foreign.md','foreign-must-not.md',foreign.id,409,'BUSY');await checkDisk('foreign.md',foreign.disk);await verify('foreign.md','foreign.md')
  await release(b);await op('foreign.md','foreign-renamed.md',foreign.id);await verify('foreign-renamed.md','foreign.md')
  group('genuine second owner survives old-token release',{oldReleaseRejected:423,foreignRenew200:true,blockedRename409:true,afterOwnerRelease200:true})
  const ttl=records.get('ttl.md'),expired=await lease(ttl.id);const start=Date.now()
  await op('ttl.md','ttl-renamed.md',ttl.id,409,'BUSY');await sleep(4150);await op('ttl.md','ttl-renamed.md',ttl.id);await release(expired,423,'LEASE_LOST');await verify('ttl-renamed.md','ttl.md')
  group('missing release, server TTL frees old ownership but retains draft',{ttlMs:Date.now()-start,releasedExpired423:true,draftPreserved:true})
  const g1=records.get('group/one.md'),g2=records.get('group/inner/two.md'),gA=await lease(g1.id),gB=await lease(g2.id,'B')
  await release(gA);await op('group','group-renamed',undefined,409,'BUSY');await checkDisk('group/one.md',g1.disk);await checkDisk('group/inner/two.md',g2.disk)
  await release(gB);await op('group','group-renamed',undefined);await verify('group-renamed/one.md','group/one.md');await verify('group-renamed/inner/two.md','group/inner/two.md')
  group('folder rename across separately closed editors and two retained drafts',{oneForeignBusy409:true,allClosed200:true,stableTwoIdentities:true})
  const ex=records.get('external.md');await fs.rename(nameFor('external.md'),nameFor('outside.md'));await verify('outside.md','external.md');await op('outside.md','outside-again.md',ex.id);await verify('outside-again.md','external.md')
  group('real external rename then app rename, draft identity and original bytes follow',{sameId:true,retainedDraft:true})
  const refMeta=(await cat()).find(d=>d.rootId==='ref'&&d.path==='readonly.md');assert.equal(refMeta.access,'read')
  await op('readonly.md','cannot.md',refMeta.docId,403,undefined,'A','ref');assert.equal(sha(await fs.readFile(readonly)),sha(enc('# read only\n')))
  assert.equal(sha(await fs.readFile(nameFor('guard.md'))),guardHash);assert.equal((await fs.stat(nameFor('guard.md'),{bigint:true})).mtimeNs,guard.mtimeNs)
  // Cold service restart: no live leases survive; all recorded drafts and
  // history remain under exactly their already-renamed document identities.
  await svc.close();svc=null;assert.equal(await bind(port),port)
  cfg.server.port=port=await bind();svc=await createServer(cfg);await svc.app.listen({port,host:'127.0.0.1'});await session('A');await session('B')
  await verify('renamed-draft.md','draft.md');await verify('group-renamed/inner/two.md','group/inner/two.md')
  const fresh=await lease(records.get('draft.md').id,'B');await release(fresh)
  group('read-only refusal and restart without stale lease or lost private state',{readonly403:true,coldState:true,guardUnchanged:true})
  report.status='pass'
}catch(e){report.status='fail';report.failure=String(e.stack||e);throw e}
finally{
  if(svc)await svc.close();if(port)report.cleanup.portReleased=await bind(port)===port
  assert.equal(path.dirname(tmp),await fs.realpath(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('LocalMD-close-rename-special-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:200});report.cleanup.fixtureRemoved=true
  if(out)await fs.writeFile(out,JSON.stringify(report,null,2))
  console.log(JSON.stringify({status:report.status,groups:report.groups,requests:report.http.length,cleanup:report.cleanup,failure:report.failure}))
}
