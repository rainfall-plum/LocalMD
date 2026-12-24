// Open-document rename transaction: true NTFS, authenticated HTTP and exact lease proof.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {randomUUID} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
if(process.platform!=='win32'){console.log('SKIP: requires Windows NTFS');process.exit(0)}
const repo=path.resolve(process.env.LOCALMD_RENAME_CLOSE_REPO||process.cwd())
process.chdir(repo)
const {loadConfig}=await import(pathToFileURL(path.join(repo,'dist/server/config.js')))
const {createServer}=await import(pathToFileURL(path.join(repo,'dist/server/server.js')))
const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-active-rename-http-')),notes=path.join(tmp,'notes')
const report={repo,groups:[],http:[],cleanup:{}}
const enc=t=>Buffer.from('\ufeff'+t.replaceAll('\n','\r\n'))
const names=['clean.md','dirty.md','stale.md','foreign.md','race.md','guard.md','Folder/member.md','Case.md']
const text=Object.fromEntries(names.map(n=>[n,'# '+n+'\n\nORIGINAL\n']))
let service,port,headers={}
const bind=async(p=0)=>{const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(p,'127.0.0.1',r));const q=s.address().port;await new Promise((r,j)=>s.close(e=>e?j(e):r()));return q}
async function session(k){const h={origin:service.origin,'content-type':'application/json'},r=await fetch(service.origin+'/api/session',{method:'POST',headers:h,body:JSON.stringify({ticket:new URL(service.ticket()).hash.slice(1)})});assert.equal(r.status,200);headers[k]={...h,cookie:r.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await r.json()).csrf};report.http.push({k,path:'/session',status:200})}
async function req(k,p,method='GET',body,expected=200,code){
  const r=await fetch(service.origin+'/api'+p,{headers:headers[k],method,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});let j;try{j=await r.json()}catch{};report.http.push({k,path:p,method,status:r.status,code:j?.code});if(expected!==null)assert.equal(r.status,expected,p+' '+JSON.stringify(j).slice(0,300));if(code)assert.equal(j.code,code);return {status:r.status,j}
}
const call=(...a)=>req(...a).then(x=>x.j)
const cat=()=>call('A','/catalog').then(x=>x.docs)
const find=async n=>{for(let t=Date.now()+10000;Date.now()<t;){const f=(await cat()).find(x=>x.path===n);if(f)return f;await sleep(80)}throw Error('missing '+n)}
const d=id=>'/docs/'+id
const get=(id,k='A')=>call(k,d(id))
const lease=async(id,k='A',action='acquire')=>{const tabId=randomUUID(),l=await call(k,d(id)+'/lease','POST',{action,tabId});return {...l,id,k,tabId}}
const renew=async l=>{const a=await call(l.k,d(l.id)+'/lease','POST',{action:'renew',tabId:l.tabId,token:l.token});assert.equal(a.token,l.token);assert.equal(a.epoch,l.epoch)}
const release=l=>call(l.k,d(l.id)+'/lease','POST',{action:'release',tabId:l.tabId,token:l.token})
const proof=(l,snapshot,branch=randomUUID(),editSeq=0,dirty=false)=>({token:l.token,epoch:l.epoch,tabId:l.tabId,baseRev:snapshot.baseRev,branch,editSeq,dirty})
const op=(p,source,target,editor,expected=200,code,action='rename')=>req(p.k,'/library/files','POST',{action,root:'qa',source,target,expectedDocId:p.id,editor},expected,code)
const save=(l,s,text,branch,editSeq,expected=200)=>req(l.k,d(l.id)+'/content','PUT',{token:l.token,epoch:l.epoch,baseRev:s.baseRev,text,branch,editSeq,requestId:randomUUID()},expected)
const putDraft=(l,s,branch,seq,value)=>call(l.k,d(l.id)+'/drafts/'+branch,'PUT',{baseRev:s.baseRev,baseText:s.text,text:value,editSeq:seq})
const disk=(n,t)=>fs.readFile(path.join(notes,n)).then(b=>assert.deepEqual(b,enc(t),n+' exact bytes'))
const state=async(n,id)=>assert.equal((await find(n)).docId,id)
const pass=(name,data)=>{report.groups.push({name,...data});console.log('PASS',name,JSON.stringify(data))}
try {
  await fs.mkdir(path.join(notes,'Folder'),{recursive:true});for(const n of names)await fs.writeFile(path.join(notes,n),enc(text[n]))
  const cfg=loadConfig(path.join(repo,'localmd.example.yaml'));cfg.roots=[{id:'qa',path:notes,access:'edit'}];cfg.server.port=port=await bind();assert.notEqual(port,17680);cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.lan.enabled=false;cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.lease={heartbeatSeconds:2,ttlSeconds:12};cfg.scan.settleMs=120
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  service=await createServer(cfg);await service.app.listen({port,host:'127.0.0.1'});await session('A');await session('B')
  // Saved clean, live token intact after move; new old-path file never inherits.
  let id=(await find('clean.md')).docId,l=await lease(id),s=await get(id),branch=randomUUID(),saved=text['clean.md']+'SAVED\n'
  await save(l,s,saved,branch,1);s=await get(id);const before=(await call('A',d(id)+'/history'))[0]
  const clean=await op(l,'clean.md','clean-renamed.md',proof(l,s,branch,1,false));assert.equal(clean.j.file.docId,id);await state('clean-renamed.md',id);await renew(l);await disk('clean-renamed.md',saved)
  assert.equal((await call('A',d(id)+'/history/'+before.version)).text,text['clean.md'])
  await fs.writeFile(path.join(notes,'clean.md'),enc('# INDEPENDENT NEW\n'));const newId=(await find('clean.md')).docId;assert.notEqual(newId,id);assert.equal((await get(newId)).drafts.length,0);assert.equal((await call('A',d(newId)+'/history')).length,0)
  await save(l,await get(id),saved+'AFTER RENAME\n',branch,2);await disk('clean-renamed.md',saved+'AFTER RENAME\n');await disk('clean.md','# INDEPENDENT NEW\n');await release(l)
  pass('clean active rename preserves token, id, history, old-name replacement independent',{sameEpoch:true,newOccupantIndependent:true,saveNewPathOnly:true})
  id=(await find('dirty.md')).docId;l=await lease(id);s=await get(id);branch=randomUUID();const dirty=text['dirty.md']+'DURABLE DRAFT\n'
  assert.equal((await putDraft(l,s,branch,1,dirty)).saved,true)
  const renamed=await op(l,'dirty.md','dirty-renamed.md',proof(l,s,branch,1,true));assert.equal(renamed.j.file.docId,id);await renew(l);await disk('dirty-renamed.md',text['dirty.md'])
  const snap=await get(id);assert.ok(snap.drafts.some(x=>x.branch===branch&&x.text===dirty&&x.editSeq===1));assert.equal(snap.baseRev,s.baseRev)
  await save(l,snap,dirty,branch,2);await disk('dirty-renamed.md',dirty);await release(l)
  pass('dirty precise durable branch follows active rename; no implicit content save',{sameToken:true,originalUnchangedBeforeSave:true,exactDraft:true})
  id=(await find('stale.md')).docId;l=await lease(id);s=await get(id);branch=randomUUID()
  await op(l,'stale.md','stale-target.md',proof(l,s,branch,1,true),409,'DRAFT_NOT_CONFIRMED')
  assert.equal((await putDraft(l,s,branch,2,text['stale.md']+'LATEST\n')).saved,true)
  await op(l,'stale.md','stale-target.md',proof(l,s,branch,1,true),409,'DRAFT_NOT_CONFIRMED')
  await op(l,'stale.md','stale-target.md',{...proof(l,s,branch,2,true),tabId:randomUUID()},423,'WRONG_TAB')
  await op(l,'stale.md','stale-target.md',undefined,409,'BUSY')
  await disk('stale.md',text['stale.md']);await renew(l)
  await op(l,'stale.md','stale-target.md',proof(l,s,branch,2,true));assert.equal((await get(id)).drafts[0].text,text['stale.md']+'LATEST\n');await release(l)
  pass('missing/stale checkpoint and mismatched tab cannot rename; latest checkpoint succeeds',{missing409:true,stale409:true,wrongTab423:true})
  id=(await find('foreign.md')).docId;l=await lease(id);s=await get(id);const b=await lease(id,'B','takeover')
  await op(l,'foreign.md','not-foreign.md',proof(l,s),423,'LEASE_LOST');await renew(b);await disk('foreign.md',text['foreign.md'])
  await op(b,'foreign.md','foreign-renamed.md',proof(b,await get(id,'B')));await renew(b);await release(b)
  pass('real takeover old proof rejected, new owner retains only valid lease',{old423:true,newOwner200:true})
  id=(await find('race.md')).docId;l=await lease(id);s=await get(id);branch=randomUUID()
  const saving=save(l,s,text['race.md']+'CONCURRENT SAVE\n',branch,1,null),moving=op(l,'race.md','race-renamed.md',proof(l,s),null)
  const [saveResult,moveResult]=await Promise.all([saving,moving]);assert.equal(saveResult.status,200)
  const final=moveResult.status===200?'race-renamed.md':'race.md';if(moveResult.status!==200)assert.equal(moveResult.j.code,'CONFLICT')
  await state(final,id);await disk(final,text['race.md']+'CONCURRENT SAVE\n');await renew(l);await release(l)
  pass('concurrent real save and rename serialize without deadlock or wrong bytes',{save:saveResult.status,rename:moveResult.status,final})
  id=(await find('Folder/member.md')).docId;l=await lease(id);s=await get(id)
  await req('A','/library/files','POST',{action:'rename',root:'qa',source:'Folder',target:'FolderNo'},409,'BUSY')
  await op(l,'Folder/member.md','Folder/member-move.md',proof(l,s),400,'EDITOR_RENAME','move')
  await op(l,'Folder/member.md','member-out.md',proof(l,s),400,'EDITOR_RENAME')
  await op(l,'Folder/member.md','',proof(l,s),400,'EDITOR_RENAME','trash')
  await disk('Folder/member.md',text['Folder/member.md']);await renew(l);await release(l)
  pass('folder/move/trash and cross-directory active rename remain blocked',{folder409:true,move400:true,trash400:true})
  id=(await find('Case.md')).docId;l=await lease(id);s=await get(id);await op(l,'Case.md','case.md',proof(l,s));await state('case.md',id);await renew(l);await disk('case.md',text['Case.md']);await release(l)
  await disk('guard.md',text['guard.md']);pass('actual NTFS case-only rename with live token',{sameId:true,unchangedBytes:true})
  report.status='pass'
}catch(e){report.status='fail';report.failure=String(e.stack||e);throw e}
finally{if(service)await service.close();if(port)report.cleanup.portReleased=await bind(port)===port;assert.equal(path.dirname(tmp),await fs.realpath(os.tmpdir()));assert.ok(path.basename(tmp).startsWith('LocalMD-active-rename-http-'));await fs.rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:250});report.cleanup.fixtureRemoved=true;if(process.env.LOCALMD_ACTIVE_RENAME_EVIDENCE)await fs.writeFile(process.env.LOCALMD_ACTIVE_RENAME_EVIDENCE,JSON.stringify(report,null,2));console.log(JSON.stringify({status:report.status,groups:report.groups,requests:report.http.length,cleanup:report.cleanup,failure:report.failure}))}
