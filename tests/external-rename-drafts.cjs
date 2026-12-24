const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net'),{pathToFileURL}=require('node:url'),{randomUUID}=require('node:crypto'),{DatabaseSync}=require('node:sqlite')
const base=process.cwd(), sleep=ms=>new Promise(r=>setTimeout(r,ms)), bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
async function port(n=0){const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(n,'127.0.0.1',r));const p=s.address().port;await new Promise((r,j)=>s.close(e=>e?j(e):r()));return p}
;(async()=>{
  const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-external-draft-')),notes=path.join(tmp,'notes'),state=path.join(tmp,'state')
  let svc,p,headers,cfg,createServer;const report={tmp,cases:[],http:[],ports:[]}
  const call=async(url,method='GET',data)=>{
    const r=await fetch(svc.origin+'/api'+url,{method,headers,body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(8000)})
    let j;try{j=await r.json()}catch{};report.http.push({path:url,method,status:r.status,code:j?.code});return {status:r.status,j}
  }
  const check=async(url,method='GET',data,expected=200,code)=>{const r=await call(url,method,data);assert.equal(r.status,expected,JSON.stringify(r));if(code)assert.equal(r.j.code,code);return r.j}
  const start=async()=>{p=await port();assert.notEqual(p,17680);cfg.server.port=p;svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:p});report.ports.push(p);headers={origin:svc.origin,'content-type':'application/json'};const r=await fetch(svc.origin+'/api/session',{method:'POST',headers,body:JSON.stringify({ticket:new URL(svc.ticket()).hash.slice(1)})});assert.equal(r.status,200);headers={...headers,cookie:r.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await r.json()).csrf};report.http.push({path:'/session',method:'POST',status:200})}
  const stop=async()=>{await svc.close();svc=null;assert.equal(await port(p),p)}
  const cat=()=>check('/catalog').then(j=>j.docs), find=async rel=>(await cat()).find(d=>d.path===rel)
  const at=async rel=>{for(let end=Date.now()+6000;;){const f=await find(rel);if(f)return f;if(Date.now()>end)throw Error('missing '+rel);await sleep(100)}}
  const doc=id=>'/docs/'+id, get=id=>check(doc(id)), hist=id=>check(doc(id)+'/history')
  const lease=async id=>{const tabId=randomUUID(),l=await check(doc(id)+'/lease','POST',{action:'acquire',tabId});return {...l,tabId,id}}
  const release=l=>check(doc(l.id)+'/lease','POST',{action:'release',tabId:l.tabId,token:l.token})
  const save=async(l,t)=>{const snap=await get(l.id);await check(doc(l.id)+'/content','PUT',{token:l.token,epoch:l.epoch,baseRev:snap.baseRev,text:t,branch:randomUUID(),editSeq:1,requestId:randomUUID()})}
  const draft=async(id,text)=>{const v=await get(id),branch=randomUUID();await check(doc(id)+'/drafts/'+branch,'PUT',{baseRev:v.baseRev,baseText:v.text,text,editSeq:1});return {branch,text}}
  const op=(action,body,status=200,code)=>check('/library/files','POST',{action,root:'qa',...body},status,code)
  try {
    await fs.mkdir(notes);({createServer}=await import(pathToFileURL(path.join(base,'dist/server/server.js'))));const {loadConfig}=await import(pathToFileURL(path.join(base,'dist/server/config.js')))
    // Linux exercise is backend-only: the product's official launcher intentionally
    // validates Windows drive paths. Do not alter that validation for this fixture.
    cfg=process.platform==='win32'?loadConfig(path.join(base,'localmd.example.yaml')):require('yaml').parse(await fs.readFile(path.join(base,'localmd.example.yaml'),'utf8'));cfg.roots=[{id:'qa',path:notes,access:'edit'}];cfg.storage.stateDir=state;cfg.storage.imageDir=path.join(tmp,'images');cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.scan.settleMs=90
    const X='有草稿 原名.md',XX='有草稿 新名.md',A='原子保存.md',Folder='旧目录',NewFolder='新目录',D1=Folder+'/重名.md',D2=Folder+'/分组/重名.md',O='离线原名.md',OO='离线新名.md',C='同时替代.md',CC='同时迁出.md',L='旧格式见证.md',LL='旧格式新名.md',W='临时移出后回到原名.md',K='CASE-ONE.md',KK='case-one.md'
    await fs.mkdir(path.join(notes,Folder,'分组'),{recursive:true})
    for(const [i,f] of [X,A,D1,D2,O,C,L,W,K].entries())await fs.writeFile(path.join(notes,f),bytes('# 原始中文 😀 '+i+'\nKEEP\n'))
    await start()
    const records=new Map()
    for(const f of [X,A,D1,D2,O,C,L,W,K]){
      const id=(await at(f)).docId,l=await lease(id),disk='# 磁盘文本 '+f+'\nBOM CRLF KEEP\n';await save(l,disk);const d=await draft(id,disk+'尚未提交草稿 🧩 '+f+'\n'),h=(await hist(id))[0].version;await release(l)
      records.set(f,{id,disk,bytes:bytes(disk),d,h})
    }
    const verify=async (key,rel)=>{
      const rec=records.get(key),entry=await at(rel);assert.equal(entry.docId,rec.id,key+' must retain ID')
      const snap=await get(rec.id);assert.equal(snap.drafts.length,1);assert.equal(snap.drafts[0].branch,rec.d.branch);assert.equal(snap.drafts[0].text,rec.d.text);assert.equal((await hist(rec.id))[0].version,rec.h);assert.deepEqual(await fs.readFile(path.join(notes,rel)),rec.bytes)
    }
    const oldPhysical=await fs.lstat(path.join(notes,X),{bigint:true});assert.notEqual(oldPhysical.birthtimeNs,0n,'fixture requires birth time')
    await fs.rename(path.join(notes,X),path.join(notes,XX));const movedPhysical=await fs.lstat(path.join(notes,XX),{bigint:true});assert.equal(movedPhysical.ino,oldPhysical.ino);assert.equal(movedPhysical.birthtimeNs,oldPhysical.birthtimeNs)
    await verify(X,XX);assert.equal((await check('/library/usage')).draftDocs.find(x=>x.doc===records.get(X).id).lastPath,path.join(notes,XX));assert.equal(await find(X),undefined)
    await fs.writeFile(path.join(notes,X),bytes('# New occupant\nNEW ONLY\n'),{flag:'wx'});const occupant=(await at(X)).docId;assert.notEqual(occupant,records.get(X).id);assert.deepEqual((await get(occupant)).drafts,[]);assert.deepEqual(await hist(occupant),[])
    report.cases.push({case:'live rename + old path reuse',sameNative:true,sameBirthtime:true,retained:records.get(X).id,newOccupant:occupant})
    // Second independently authorized owner acquires different physical documents.
    const firstHeaders=headers;const first=await lease(records.get(X).id)
    const initialHeaders={origin:svc.origin,'content-type':'application/json'},login=await fetch(svc.origin+'/api/session',{method:'POST',headers:initialHeaders,body:JSON.stringify({ticket:new URL(svc.ticket()).hash.slice(1)})})
    assert.equal(login.status,200);headers={...initialHeaders,cookie:login.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await login.json()).csrf};report.http.push({path:'/session',method:'POST',status:200});assert.notEqual(headers.cookie,firstHeaders.cookie)
    const second=await lease(occupant);assert.notEqual(second.token,first.token);await release(second);headers=firstHeaders;await release(first)
    report.cases.push({case:'independent second owner',twoDistinctLeases:true})
    const ap=path.join(notes,A),before=await fs.lstat(ap,{bigint:true}),newBody=bytes('# External atomic save\nOriginal path, new bytes\n')
    await fs.writeFile(path.join(notes,'pending-save.tmp'),newBody);await fs.rename(path.join(notes,'pending-save.tmp'),ap);const after=await fs.lstat(ap,{bigint:true});assert.notEqual(after.ino,before.ino)
    const ar=records.get(A),as=await get(ar.id);assert.match(as.text,/External atomic save/);assert.equal(as.drafts[0].branch,ar.d.branch);assert.equal((await hist(ar.id))[0].version,ar.h);assert.equal((await at(A)).docId,ar.id)
    report.cases.push({case:'same-path external atomic save',oldIno:String(before.ino),newIno:String(after.ino),originalIdPreserved:true})
    await fs.rename(path.join(notes,Folder),path.join(notes,NewFolder));await verify(D1,D1.replace(Folder,NewFolder));await verify(D2,D2.replace(Folder,NewFolder));assert.notEqual(records.get(D1).id,records.get(D2).id)
    report.cases.push({case:'external directory rename two same-name children',bothIdentitiesAndDraftsPreserved:true})
    // Simultaneous reuse: do not guess which file should get the old private state.
    await fs.rename(path.join(notes,C),path.join(notes,CC));await fs.writeFile(path.join(notes,C),bytes('# New simultaneous occupant\nNO PRIVATE STATE\n'))
    const cr=records.get(C),oldRead=await call(doc(cr.id));assert.ok([404,409].includes(oldRead.status),'old private identity exposed to replacement '+JSON.stringify(oldRead))
    let c1,c2;for(let i=0;i<60;i++){c1=await find(C);c2=await find(CC);if(c1&&c2&&c1.docId!==cr.id&&c2.docId!==cr.id)break;await sleep(100)}
    assert.ok(c1&&c2);assert.notEqual(c1.docId,cr.id);assert.notEqual(c2.docId,cr.id);assert.notEqual(c1.docId,c2.docId)
    for(const f of [c1,c2]){assert.deepEqual((await get(f.docId)).drafts,[]);assert.deepEqual(await hist(f.docId),[])}
    const usage=await check('/library/usage');assert.ok(usage.unlocatedDraftDocs.some(x=>x.doc===cr.id));const orphan=await check('/library/unlocated-drafts/'+cr.id);assert.deepEqual(orphan.map(x=>x.branch),[cr.d.branch])
    assert.equal((await check('/library/unlocated-drafts/'+cr.id+'/'+cr.d.branch)).text,cr.d.text)
    const db=new DatabaseSync(path.join(state,'state.sqlite'),{readOnly:true});try{assert.ok(db.prepare('SELECT version FROM versions WHERE doc=? AND version=?').get(cr.id,cr.h));assert.equal(db.prepare('SELECT detached FROM document_path_witnesses WHERE docId=?').get(cr.id).detached,2)}finally{db.close()}
    report.cases.push({case:'simultaneous original-path replacement',oldStatus:oldRead.status,oldPrivateStateRecoverable:true,neitherNewDocAttached:true})
    const wr=records.get(W),outside=path.join(tmp,'kept-physical-file.md')
    await fs.rename(path.join(notes,W),outside)
    for(let i=0;i<60&&await find(W);i++)await sleep(100)
    assert.equal(await find(W),undefined);await check(doc(wr.id),'GET',undefined,404)
    assert.equal((await check('/library/unlocated-drafts/'+wr.id+'/'+wr.d.branch)).text,wr.d.text)
    await fs.rename(outside,path.join(notes,W));await verify(W,W)
    report.cases.push({case:'confirmed missing native file returning to its original path',identityRestored:true})
    await fs.rename(path.join(notes,K),path.join(notes,KK));await verify(K,KK)
    report.cases.push({case:'case-only path rename',identityAndPrivateStateRetained:true})
    // Cold restart: real birth-time witness can relocate; legacy unknown
    // witness keeps private data available, never guesses.
    await stop()
    const lr=records.get(L),writeDb=new DatabaseSync(path.join(state,'state.sqlite'))
    try{writeDb.prepare('UPDATE document_path_witnesses SET birthtimeNs=NULL WHERE docId=?').run(lr.id)}finally{writeDb.close()}
    await fs.rename(path.join(notes,O),path.join(notes,OO));await fs.rename(path.join(notes,L),path.join(notes,LL));await start()
    await verify(O,OO);await verify(X,XX);assert.equal((await at(X)).docId,occupant);assert.deepEqual((await get(occupant)).drafts,[])
    const newLegacy=(await at(LL)).docId;assert.notEqual(newLegacy,lr.id);assert.deepEqual((await get(newLegacy)).drafts,[])
    const ul=await check('/library/usage');assert.ok(ul.unlocatedDraftDocs.some(x=>x.doc===lr.id));assert.equal((await check('/library/unlocated-drafts/'+lr.id+'/'+lr.d.branch)).text,lr.d.text)
    await check('/library/unlocated-drafts/'+records.get(O).id,'GET',undefined,409,'DOCUMENT_AVAILABLE')
    assert.equal((await check('/library/unlocated-drafts/'+cr.id+'/'+cr.d.branch)).text,cr.d.text)
    report.cases.push({case:'offline rename, legacy witness and restart',verifiedColdMigration:true,legacyPreservedWithoutGuess:true,ambiguityPersists:true})
    report.status='pass'
  }catch(e){report.error=e.stack;process.exitCode=1}
  finally{try{if(svc)await stop();report.portsReleased=true}finally{const p=await fs.realpath(tmp);if(path.dirname(p).toLowerCase()!==(await fs.realpath(os.tmpdir())).toLowerCase()||!path.basename(p).startsWith('LocalMD-external-draft-'))throw Error('unsafe cleanup');await fs.rm(p,{recursive:true,force:true,maxRetries:4});report.cleanup=true;if(process.env.LOCALMD_RENAME_EVIDENCE)await fs.writeFile(process.env.LOCALMD_RENAME_EVIDENCE,JSON.stringify(report,null,2));console.log(JSON.stringify({status:report.status,cases:report.cases,requests:report.http.length,statuses:Object.fromEntries([...new Set(report.http.map(x=>x.status))].map(s=>[s,report.http.filter(x=>x.status===s).length])),ports:report.ports,cleanup:report.cleanup,portsReleased:report.portsReleased,error:report.error}))}}
})().catch(e=>{console.error(e);process.exitCode=1})
