
const assert=require('node:assert/strict'), fs=require('node:fs/promises'), os=require('node:os'),path=require('node:path'),net=require('node:net'),{pathToFileURL}=require('node:url'),{randomUUID,createHash}=require('node:crypto')
// Run from a built checkout: node tests/unicode-path-conflicts.windows.cjs [compiled server checkout]
// Tests genuine NTFS entries, authenticated owner HTTP and independent loopback guest HTTP.
if(process.platform!=='win32'){console.log('SKIP: requires real Windows NTFS');process.exit(0)}
const base=process.cwd(),patch=path.resolve(process.argv[2]||base)
const sleep=ms=>new Promise(r=>setTimeout(r,ms)), hash=b=>createHash('sha256').update(b).digest('hex'), bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
async function port(n=0){const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(n,'127.0.0.1',r));const p=s.address().port;await new Promise((r,j)=>s.close(e=>e?j(e):r()));return p}
;(async()=>{
 const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-R5-http-')),q=path.join(tmp,'notes'),state=path.join(tmp,'state'),clone=path.join(patch,'dist/server')
 let svc,p=0,apiCount=0,headers,cleanup=false,guest,guestStorage,guestPort=0;const rows=[],guestRows=[],report={temp:tmp}
 async function call(url,method='GET',body){
  const r=await fetch(svc.origin+'/api'+url,{method,headers,body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(7000)})
  let j=null;try{j=await r.json()}catch{}
  apiCount++;rows.push({url,method,status:r.status,code:j?.code});return {status:r.status,j}
 }
 const check=async(url,method='GET',body,status=200,code)=>{const r=await call(url,method,body);assert.equal(r.status,status,url+' '+JSON.stringify(r.j).slice(0,360));if(code)assert.equal(r.j.code,code);return r.j}
 const cat=()=>check('/catalog').then(j=>j.docs)
 const find=async rel=>(await cat()).find(d=>d.path===rel)
 const at=async rel=>{for(let stop=Date.now()+5000;;){let d=await find(rel);if(d)return d;if(Date.now()>stop)throw Error('Missing doc: '+rel);await sleep(120)}}
 const doc=id=>'/docs/'+id
 const get=id=>check(doc(id))
 const lease=async id=>{let tabId=randomUUID(),l=await check(doc(id)+'/lease','POST',{action:'acquire',tabId});return {...l,tabId}}
 const release=(id,l)=>check(doc(id)+'/lease','POST',{action:'release',tabId:l.tabId,token:l.token})
 const put=async(id,l,snap,text,status=200,code)=>check(doc(id)+'/content','PUT',{token:l.token,epoch:l.epoch,baseRev:snap.baseRev,text,branch:randomUUID(),editSeq:1,requestId:randomUUID()},status,code)
 const draft=async(id,text)=>{const v=await get(id),branch=randomUUID();await check(doc(id)+'/drafts/'+branch,'PUT',{baseRev:v.baseRev,baseText:v.text,text,editSeq:1});return branch}
 const hist=id=>check(doc(id)+'/history')
 const op=(action,params,status=200,code)=>check('/library/files','POST',{action,root:'qa',...params},status,code)
 const save=async(id,newBody)=>{const l=await lease(id);try{await put(id,l,await get(id),newBody)}finally{await release(id,l)}}
 const onDisk=(rel)=>fs.readFile(path.join(q,rel))
 const exact=async(rel,b)=>assert.deepEqual(await onDisk(rel),b,rel)
 const absent=rel=>assert.rejects(fs.stat(path.join(q,rel)),{code:'ENOENT'})
 const guestCall=async(url,etag)=>{const res=await fetch('http://127.0.0.1:'+guestPort+'/api/visitor'+url,{headers:etag?{'if-none-match':etag}:{},signal:AbortSignal.timeout(5000)});const body=await res.text();guestRows.push({url,status:res.status});return {status:res.status,body,etag:res.headers.get('etag')}};
 const startGuest=async()=>{const {createVisitorRoutes}=await import(pathToFileURL(path.join(clone,'lan-server.js')));const {LanPolicy}=await import(pathToFileURL(path.join(clone,'lan-policy.js')));const {Storage}=await import(pathToFileURL(path.join(clone,'storage.js')));guestStorage=new Storage(cfg);await guestStorage.start();guest=await createVisitorRoutes({files:guestStorage,policy:new LanPolicy(cfg.lan.sharesFile),web:path.join(base,'dist/web')});await guest.listen({host:'127.0.0.1',port:0});guestPort=guest.server.address().port;assert.notEqual(guestPort,17680)};
 const stopGuest=async()=>{if(guest){await guest.close();guest=null;assert.equal(await port(guestPort),guestPort)}if(guestStorage){await guestStorage.close();guestStorage=null}};
 const start=async()=>{p=await port();assert.notEqual(p,17680);cfg.server.port=p;svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:p});headers={origin:svc.origin,'content-type':'application/json'};const raw=await fetch(svc.origin+'/api/session',{method:'POST',headers,body:JSON.stringify({ticket:new URL(svc.ticket()).hash.slice(1)})});assert.equal(raw.status,200);headers={...headers,cookie:raw.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await raw.json()).csrf};apiCount++}
 const stop=async()=>{await svc.close();svc=null;const again=await port(p);assert.equal(again,p)}
 let cfg,createServer;
 try{
  await fs.mkdir(q)
  const z=await import(pathToFileURL(path.join(clone,'server.js')));createServer=z.createServer
  const {loadConfig}=await import(pathToFileURL(path.join(clone,'config.js')))
  cfg=loadConfig(path.join(base,'localmd.example.yaml'))
  cfg.roots=[{id:'qa',path:q,access:'edit'}];cfg.storage.stateDir=state;cfg.storage.imageDir=path.join(tmp,'images');cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.scan.settleMs=90;
  const A='K.md',B='\u212a.md',C='\u0130.md',D='i\u0307.md'
  await fs.writeFile(path.join(q,A),bytes('# A FIRST\n\nA_ORIGINAL\n'))
  await fs.writeFile(path.join(q,C),bytes('# DOT-I\n'))
  await fs.writeFile(path.join(q,D),bytes('# I-COMBINING-DOT\n'))
  await fs.mkdir(path.join(q,'Folder/sub'),{recursive:true});
  await fs.writeFile(path.join(q,'Folder/sub/Test.md'),bytes('# FOLD ORIGINAL\n'))
  await fs.writeFile(path.join(q,'Neighbor.md'),bytes('# NEIGHBOR\n'))
  // Two distinct Unicode folder names, different child filenames: no file
  // identity collision, but a broad fold would expose an unshared subtree.
  await fs.mkdir(path.join(q,'ShareK'));
  await fs.mkdir(path.join(q,'Share\u212a'));
  await fs.writeFile(path.join(q,'ShareK/allowed.md'),'PUBLIC_FOLDER_MARKER');
  await fs.writeFile(path.join(q,'Share\u212a/private.md'),'PRIVATE_FOLDER_MARKER');
  await fs.writeFile(cfg.lan.sharesFile,JSON.stringify({version:1,enabled:true,files:[{root:'qa',path:A}],folders:[{root:'qa',path:'sharek'}],excludeFiles:[]}));

  await start()
  const initial=await cat(); const conflicts=await check('/catalog'); assert.equal(conflicts.pathConflicts.length,1); assert.deepEqual(new Set(conflicts.pathConflicts[0].paths),new Set([C,D]));
  report.initial=initial.map(d=>({name:d.path,id:d.docId}));report.initialCollision={physicallyDistinct:[C,D],catalogCount:initial.filter(d=>d.path===C||d.path===D).length}
  const a=await at(A),id=a.docId, v1='# A SAVED\n\nA_DISK_REV\n',aDraft=v1+'A_DRAFT_ONLY\n'
  await save(id,v1);const br=await draft(id,aDraft), h=await hist(id)
  assert.equal(h.length,1);assert.equal((await get(id)).drafts[0].branch,br)
  const search=async q=>(await check('/library/search','POST',{q,prefix:'',caseSensitive:false,whole:false,regex:false})).hits.map(h=>h.docId);
  assert.deepEqual(await search('A_DISK_REV'),[id])
  const prior=await fetch(svc.origin+'/api'+doc(id),{headers});assert.equal(prior.status,200);const ownerEtag=prior.headers.get('etag');await prior.text();apiCount++;
  const aliasedDraftLease=await lease(id), aliasedSnapshot=await get(id)
  await startGuest();
  const privateFolder=await at('Share\u212a/private.md'),publicFolder=await at('ShareK/allowed.md')
  const gcat=await guestCall('/catalog');assert.equal(gcat.status,200)
  const guestIds=JSON.parse(gcat.body).docs.map(d=>d.id);assert.ok(guestIds.includes(id)&&guestIds.includes(publicFolder.docId)&&!guestIds.includes(privateFolder.docId))
  assert.equal((await guestCall('/docs/'+privateFolder.docId)).status,404)
  const publicBody=await guestCall('/docs/'+publicFolder.docId);assert.match(publicBody.body,/PUBLIC_FOLDER_MARKER/)
  const previouslyPublic=await guestCall('/docs/'+id);assert.equal(previouslyPublic.status,200);assert.match(previouslyPublic.body,/A_DISK_REV/);const visitorTag=previouslyPublic.etag

  const bBody=Buffer.from('# B DIFFERENT OBJECT\n\nB_DISK_ONLY\n')
  await op('create',{target:B},409,'PATH_IDENTITY_CONFLICT');await absent(B)
  await fs.writeFile(path.join(q,B),bBody,{flag:'wx'})
  report.diskDifferentBefore={a:hash(await onDisk(A)),b:hash(await onDisk(B)),inodeA:String((await fs.stat(path.join(q,A),{bigint:true})).ino),inodeB:String((await fs.stat(path.join(q,B),{bigint:true})).ino)}

  let blocked;
  for(let n=0;n<35;n++) {
    blocked=await check('/catalog');
    if(blocked.pathConflicts?.some(c=>c.paths.includes(B)))break;
    await sleep(120)
  }
  assert.deepEqual(new Set(blocked.pathConflicts.at(-1).paths),new Set([A,B]));
  assert.equal(blocked.docs.filter(d=>d.path===A||d.path===B).length,0);
  const refused=[
    [doc(id),'GET'],[doc(id)+'/history','GET'],[doc(id)+'/history/'+h[0].version,'GET'],
    [doc(id)+'/lease','POST',{action:'acquire',tabId:'blocked'}],
    [doc(id)+'/drafts/'+br,'PUT',{baseRev:'candidate',baseText:'bad',text:'MUST NOT CHANGE',editSeq:99}],
    [doc(id)+'/drafts/'+br,'DELETE',{editSeq:1,exact:true}],
    [doc(id)+'/images?path=cover.png','GET'],
  ];
  for(const [url,method,body] of refused)await check(url,method,body,409,'PATH_IDENTITY_CONFLICT')
  await put(id,aliasedDraftLease,aliasedSnapshot,'# MUST NOT WRITE\n',409,'PATH_IDENTITY_CONFLICT');
  await check(doc(id)+'/restore','POST',{token:aliasedDraftLease.token,epoch:aliasedDraftLease.epoch,baseRev:aliasedSnapshot.baseRev,version:h[0].version,branch:br,editSeq:2,requestId:randomUUID()},409,'PATH_IDENTITY_CONFLICT')
  await release(id,aliasedDraftLease)
  const conditional=await fetch(svc.origin+'/api'+doc(id),{headers:{...headers,'If-None-Match':ownerEtag}});assert.equal(conditional.status,409);assert.equal((await conditional.json()).code,'PATH_IDENTITY_CONFLICT');apiCount++
  assert.deepEqual(await search('A_DISK_REV'),[]);assert.deepEqual(await search('B_DISK_ONLY'),[])
  let denied;for(let n=0;n<35;n++){denied=await guestCall('/docs/'+id,visitorTag);if(denied.status===404)break;await sleep(120)}
  assert.equal(denied.status,404);assert.ok(!denied.body.includes('B_DISK_ONLY')&&!denied.body.includes('A_DRAFT_ONLY'))
  let fresh=await guestCall('/catalog',gcat.etag);assert.equal(fresh.status,200);assert.ok(!JSON.parse(fresh.body).docs.some(d=>d.id===id||d.id===privateFolder.docId))
  await stopGuest()

  await exact(A,bytes(v1));await exact(B,bBody)
  const {DatabaseSync}=require('node:sqlite')
  const db=()=>new DatabaseSync(path.join(state,'state.sqlite'),{readOnly:true});
  let rd=db();try{
    const text=rd.prepare('SELECT text FROM drafts WHERE doc=? AND branch=?').get(id,br).text
    assert.equal(text,aDraft);assert.equal(rd.prepare('SELECT version FROM versions WHERE doc=?').get(id).version,h[0].version)
    assert.equal(rd.prepare('SELECT count(*) n FROM document_path_conflicts').get().n,2)
  }finally{rd.close()}
  await stop();await start();
  let cold=await check('/catalog');
  assert.equal(cold.pathConflicts.length,2);
  assert.equal(cold.docs.filter(d=>d.path===A||d.path===B||d.path===C||d.path===D).length,0);
  await check(doc(id),'GET',undefined,409,'PATH_IDENTITY_CONFLICT')
  // Resolve one physical conflicting spelling outside LocalMD: the remaining
  // one cannot inherit the quarantined history and ID on a later scan/restart.
  await fs.rename(path.join(q,B),path.join(q,'B-safe.md'));
  const safe=await at('B-safe.md');
  assert.notEqual(safe.docId,id);
  assert.equal((await get(safe.docId)).drafts.length,0);
  assert.deepEqual(await hist(safe.docId),[]);
  await exact('B-safe.md',bBody);await exact(A,bytes(v1));
  await stop();await start();cold=await check('/catalog');
  assert.ok(!cold.docs.some(d=>d.path===A||d.path===B));
  assert.equal(cold.pathConflicts.length,2);
  await check(doc(id),'GET',undefined,409,'PATH_IDENTITY_CONFLICT');
  rd=db();try{assert.equal(rd.prepare('SELECT text FROM drafts WHERE doc=? AND branch=?').get(id,br).text,aDraft);assert.equal(rd.prepare('SELECT version FROM versions WHERE doc=?').get(id).version,h[0].version)}finally{rd.close()}
  report.blocked={pathConflicts:cold.pathConflicts,oldId:id,newId:safe.docId,blockedRoutes:refused.length,historyPreserved:true,draftPreserved:true,afterRenameAndRestart:true}
  // ASCII case rename, long unicode path, external conflict and recycle controls
  const normal=(await at('Folder/sub/Test.md')).docId
  await save(normal,'# FOLD SAVED\n')
  const normalBr=await draft(normal,'# FOLD DRAFT\n')
  await op('rename',{source:'Folder',target:'FOLDER'})
  assert.equal((await at('FOLDER/sub/Test.md')).docId,normal)
  await exact('FOLDER/sub/Test.md',bytes('# FOLD SAVED\n'))
  assert.equal((await get(normal)).drafts[0].branch,normalBr)
  const dest='FOLDER/sub/'+'\u4e2d'.repeat(140)+'-long.md'
  await op('rename',{source:'FOLDER/sub/Test.md',target:dest})
  assert.equal((await at(dest)).docId,normal)
  await exact(dest,bytes('# FOLD SAVED\n'))
  await op('copy',{source:dest,target:'Neighbor.md'},409,'EXISTS');await exact('Neighbor.md',bytes('# NEIGHBOR\n'))
  await op('move',{source:dest,target:'Neighbor.md'},409,'EXISTS');await exact(dest,bytes('# FOLD SAVED\n'))
  const l=await lease(normal),snap=await get(normal), external=bytes('# EXTERNAL UPDATE\n')
  await fs.writeFile(path.join(q,dest),external)
  await put(normal,l,snap,'# STALE WRITE\n',409,'CONFLICT')
  await exact(dest,external);await release(normal,l)
  await op('trash',{source:dest});await absent(dest)
  const bin=(await check('/library/recycle')).entries.find(e=>e.original===dest)
  assert.ok(bin);await fs.writeFile(path.join(q,dest),bytes('# OCCUPANT\n'),{flag:'wx'})
  await op('restore',{token:bin.token},409,'EXISTS');await exact(dest,bytes('# OCCUPANT\n'))
  await fs.rename(path.join(q,dest),path.join(tmp,'occupant-kept.md'));await op('restore',{token:bin.token})
  assert.equal((await at(dest)).docId,normal);await exact(dest,external)
  assert.equal((await get(normal)).drafts[0].branch,normalBr);assert.equal((await hist(normal)).length,1)
  // Restore may arrive before the watcher has catalogued a new physically
  // separate Unicode alias. The bounded candidate-path probe still refuses.
  const recycleName='TrashK.md',recycleAlias='Trash\u212a.md'
  await op('create',{target:recycleName});const recycleId=(await at(recycleName)).docId;
  await save(recycleId,'# RECYCLED_BYTES\n');await op('trash',{source:recycleName});
  const recycleEntry=(await check('/library/recycle')).entries.find(e=>e.original===recycleName)
  await fs.writeFile(path.join(q,recycleAlias),Buffer.from('ALIAS LIVE'),{flag:'wx'})
  await op('restore',{token:recycleEntry.token},409,'PATH_IDENTITY_CONFLICT');await absent(recycleName);await exact(recycleAlias,Buffer.from('ALIAS LIVE'))
  await fs.rename(path.join(q,recycleAlias),path.join(tmp,'kept-alias.md'))
  for(let n=0;n<30&&await find(recycleAlias);n++)await sleep(120)
  await op('restore',{token:recycleEntry.token});assert.equal((await at(recycleName)).docId,recycleId);await exact(recycleName,Buffer.from('# RECYCLED_BYTES\n'))
  // The witnessed spelling also survives a shutdown and a replacement where
  // the original and alias never co-existed in a catalog scan.
  const witnessA='OfflineK.md',witnessB='Offline\u212a.md'
  await op('create',{target:witnessA});const wid=(await at(witnessA)).docId;
  await save(wid,'# OFFLINE_A\n');const wb=await draft(wid,'OFFLINE ORIGINAL DRAFT')
  await stop();await fs.rename(path.join(q,witnessA),path.join(tmp,'kept-witness.md'));await fs.writeFile(path.join(q,witnessB),'OFFLINE_B')
  await start();assert.equal((await check('/catalog')).docs.some(d=>d.path===witnessB),false)
  await check(doc(wid),'GET',undefined,409,'PATH_IDENTITY_CONFLICT');await exact(witnessB,Buffer.from('OFFLINE_B'))
  rd=db();try{assert.equal(rd.prepare('SELECT text FROM drafts WHERE doc=? AND branch=?').get(wid,wb).text,'OFFLINE ORIGINAL DRAFT')}finally{rd.close()}
  // Direct disk-root containment: JS path.relative considers two distinct
  // Unicode-fold names equal; test actual HTTP image route rather than trust it.
  await stop()
  const owned=path.join(tmp,'RootK'),outside=path.join(tmp,'Root\u212a');await fs.mkdir(owned);await fs.mkdir(outside)
  const req=require('node:module').createRequire(path.join(patch,'package.json')),sharp=req('sharp')
  await sharp({create:{width:2,height:2,channels:3,background:'#334455'}}).png().toFile(path.join(owned,'secret.png'))
  await sharp({create:{width:2,height:2,channels:3,background:'#0011ff'}}).png().toFile(path.join(outside,'secret.png'))
  await fs.writeFile(path.join(owned,'doc.md'),'![forbidden](../Root\u212a/secret.png)')
  cfg.roots=[{id:'isolation',path:owned,access:'edit'}];await start()
  const insideDoc=(await at('doc.md')).docId;
  const rootDenial=await check(doc(insideDoc)+'/images?path='+encodeURIComponent('../Root\u212a/secret.png'),'GET',undefined,403);assert.ok(['OUTSIDE','LINK'].includes(rootDenial.code))
  report.controls='ASCII case rename+history/draft+140-CJK path+copy/move conflict+external stale write+recycle collision/recovery+pre-scan alias restore rejection+cold witness isolation+canonical root containment all pass'
  report.guest={count:guestRows.length,folderPermission:true,staleEtagRejected:true,rows:guestRows}

 }catch(e){report.error=e.stack;process.exitCode=1}
 finally{
   try{await stopGuest();if(svc)await stop();report.portReleased=true}finally{
   const resolved=await fs.realpath(tmp);if(path.dirname(resolved).toLowerCase()!==(await fs.realpath(os.tmpdir())).toLowerCase()||!path.basename(resolved).startsWith('LocalMD-R5-http-'))throw Error('cleanup scope')
   await fs.rm(resolved,{recursive:true,force:true,maxRetries:4});cleanup=true;
   report.cleanup=cleanup;report.apiCount=apiCount;report.statuses=Object.fromEntries([...new Set(rows.map(r=>r.status))].map(x=>[x,rows.filter(r=>r.status===x).length]));report.rows=rows;console.log(JSON.stringify(report));}
 }
})().catch(e=>{console.error(e);process.exitCode=1})
