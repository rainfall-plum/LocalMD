
const assert=require('node:assert/strict'), fs=require('node:fs/promises'), os=require('node:os'),path=require('node:path'),net=require('node:net'),{pathToFileURL}=require('node:url'),{randomUUID,createHash}=require('node:crypto')
// Run from a built checkout: node tests/directory-rename-retry.windows.cjs
// Real NTFS child file handles and authenticated owner HTTP; no personal notes.
if(process.platform!=='win32'){console.log('SKIP: requires real Windows NTFS');process.exit(0)}
const base=process.cwd(),patch=path.resolve(process.argv[2]||base)
const sleep=ms=>new Promise(r=>setTimeout(r,ms)), hash=b=>createHash('sha256').update(b).digest('hex'), bytes=s=>Buffer.from('\ufeff'+s.replaceAll('\n','\r\n'))
async function port(n=0){const s=net.createServer();await new Promise((r,j)=>s.once('error',j).listen(n,'127.0.0.1',r));const p=s.address().port;await new Promise((r,j)=>s.close(e=>e?j(e):r()));return p}
;(async()=>{
 const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-R11-dir-')),q=path.join(tmp,'notes'),state=path.join(tmp,'state'),clone=path.join(patch,'dist/server')
 let svc,p=0,apiCount=0,headers;const rows=[],report={temp:tmp}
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
 const start=async()=>{p=await port();assert.notEqual(p,17680);cfg.server.port=p;svc=await createServer(cfg);await svc.app.listen({host:'127.0.0.1',port:p});headers={origin:svc.origin,'content-type':'application/json'};const raw=await fetch(svc.origin+'/api/session',{method:'POST',headers,body:JSON.stringify({ticket:new URL(svc.ticket()).hash.slice(1)})});assert.equal(raw.status,200);headers={...headers,cookie:raw.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await raw.json()).csrf};apiCount++}
 const stop=async()=>{await svc.close();svc=null;const again=await port(p);assert.equal(again,p)}
 let cfg,createServer;
 try{
  await fs.mkdir(q)
  const z=await import(pathToFileURL(path.join(clone,'server.js')));createServer=z.createServer
  const {loadConfig}=await import(pathToFileURL(path.join(clone,'config.js')))
  cfg=loadConfig(path.join(base,'localmd.example.yaml'));cfg.roots=[{id:'qa',path:q,access:'edit'}];cfg.storage.stateDir=state;cfg.storage.imageDir=path.join(tmp,'images');cfg.lan.sharesFile=path.join(tmp,'shares.yaml');cfg.logging.enabled=false;cfg.plantuml.enabled=false;cfg.save.mode='manual';cfg.scan.settleMs=85
  const {spawn}=require('node:child_process'), {once}=require('node:events')
  const order=['Alpha','Beta','Gamma'], pths=Array.from({length:36},(_,i)=>order[i%3]+'/memo-'+Math.floor(i/3)+'.md'), initial='目录 初始',dest='目录 第二'
  const originals=new Map(), ids=new Map(), selected=[pths[0],pths[16],pths[35]], drafts=new Map(),versions=new Map(), results=[]; report.results=results
  for(const a of order)await fs.mkdir(path.join(q,initial,a),{recursive:true})
  await fs.mkdir(path.join(q,'邻居'))
  const neighbor=bytes('# NEIGHBOR\n');await fs.writeFile(path.join(q,'邻居','memo-0.md'),neighbor)
  for(const [i,p] of pths.entries()){const b=bytes('# 中文 🧩 '+i+'\n'+('原始数据 '+i+'\n').repeat(53));originals.set(p,b);await fs.writeFile(path.join(q,initial,p),b)}
  await start();for(const p of pths)ids.set(p,(await at(initial+'/'+p)).docId)
  for(const p of selected){const id=ids.get(p),s='# 保存 '+p+'\n保留内容 😀\n';await save(id,s);originals.set(p,bytes(s));drafts.set(p,await draft(id,s+'草稿私有\n'));versions.set(p,(await hist(id))[0].version)}
  const makePrefs=(name,rev=0)=>({revision:rev,order:{'in:qa':['d:qa/邻居','d:qa/'+name],['in:qa/'+name]:['d:qa/'+name+'/Gamma','d:qa/'+name+'/Alpha','d:qa/'+name+'/Beta'],['in:qa/'+name+'/Alpha']:pths.filter(x=>x.startsWith('Alpha/')).slice().reverse().map(x=>'f:'+ids.get(x))},pinned:{'in:qa':['d:qa/'+name,'d:qa/邻居'],['in:qa/'+name+'/Beta']:pths.filter(x=>x.startsWith('Beta/')).slice().reverse().map(x=>'f:'+ids.get(x))},pinnedAt:762, favorites:selected.map(x=>ids.get(x)),tabs:[ids.get(selected[1])]})
  const pref=makePrefs(initial);await check('/library/settings','PUT',pref)
  const prefState=async()=>{const {value}=await check('/library/settings');return value}
  const confirm=async name=>{const c=await cat(),v=await prefState(),p=makePrefs(name,v.revision);assert.deepEqual(v,p,'manual pinned order and favorites');for(const rel of pths){assert.equal(c.find(x=>x.path===name+'/'+rel)?.docId,ids.get(rel));await exact(name+'/'+rel,originals.get(rel))}await exact('邻居/memo-0.md',neighbor);for(const rel of selected){const s=await get(ids.get(rel));assert.equal(s.drafts[0].branch,drafts.get(rel));assert.equal((await hist(ids.get(rel)))[0].version,versions.get(rel))}return v.revision}
  const lockScript="$ErrorActionPreference='Stop'\nAdd-Type -TypeDefinition @'\nusing System;\nusing System.Runtime.InteropServices;\nusing Microsoft.Win32.SafeHandles;\npublic static class QADirectoryHandle {\n [DllImport(\"kernel32.dll\",CharSet=CharSet.Unicode,SetLastError=true)]\n public static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint mode,uint flags,IntPtr template);\n}\n'@\n$h=[QADirectoryHandle]::CreateFile($env:LOCALMD_QA_LOCK_TARGET,[uint32]2147483648,3,[IntPtr]::Zero,3,0x02000000,[IntPtr]::Zero)\nif($h.IsInvalid){throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())}\ntry { [Console]::WriteLine('READY');[Console]::Out.Flush();[void][Console]::ReadLine() } finally {$h.Dispose()}\n"
  function childLock(dir){
    const cp=spawn(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(lockScript,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,LOCALMD_QA_LOCK_TARGET:dir}})
    let output='',error='';let resolve,reject;const ready=new Promise((r,j)=>{resolve=r;reject=j});const closed=once(cp,'exit');cp.stdout.on('data',b=>{output+=b; if(output.includes('READY'))resolve()});cp.stderr.on('data',b=>error+=b);cp.once('error',reject);cp.once('exit',()=>reject(Error('lock exited before ready '+error)));const timer=setTimeout(()=>reject(Error('directory lock not ready '+error)),8000);return {ready:ready.finally(()=>clearTimeout(timer)),close:async()=>{if(!cp.stdin.destroyed)cp.stdin.end('\n');const [code]=await closed;assert.equal(code,0,error)}}
  }
  async function renameCall(source,target){const t=performance.now(),r=await call('/library/files','POST',{action:'rename',root:'qa',source,target});return {status:r.status,code:r.j?.code,ms:Math.round(performance.now()-t)}}
  let rev=await confirm(initial),current=initial
  const locked=childLock(path.join(q,current,pths[5]));await locked.ready
  let first;try{first=await renameCall(current,dest);assert.equal(first.status,423,JSON.stringify(first));assert.equal(first.code,'RENAME_BUSY');assert.equal(await confirm(current),rev);await absent(dest)} finally{await locked.close()}
  results.push({case:'persistent-child-file-share-no-delete',...first,all36OriginalsUnchanged:true,settingsRevision:rev,targetAbsent:true})
  let r=await renameCall(current,dest);assert.equal(r.status,200);current=dest;assert.equal(await confirm(current),++rev)
  // Windows allows attributes-only directory handles, so deliberately hold an
  // actual child file with FILE_SHARE_READ|WRITE, without FILE_SHARE_DELETE.
  const delayed=async(target,change)=>{
    const locked=childLock(path.join(q,current,pths[5]));await locked.ready
    const started=performance.now()
    let actualReleaseMs
    const released=sleep(350).then(async()=>{await locked.close();actualReleaseMs=Math.round(performance.now()-started)})
    const changed=change?sleep(230).then(change):Promise.resolve()
    try{
      const [result]=await Promise.all([renameCall(current,target),changed,released])
      return {...result,actualReleaseMs}
    }finally{await Promise.allSettled([released,changed])}
  }
  const after='目录 第三'
  r=await delayed(after);assert.equal(r.status,200,JSON.stringify(r));results.push({case:'release-350ms-auto-retry-without-second-request',...r})
  current=after;assert.equal(await confirm(current),++rev)
  // Destination races and changes in the real source tree must NOT be retried.
  const conflict='已存在目录',sentinel=bytes('# KEEP EXISTING TARGET\n')
  r=await delayed(conflict,async()=>{await fs.mkdir(path.join(q,conflict));await fs.writeFile(path.join(q,conflict,'keep.md'),sentinel)})
  assert.equal(r.status,409,JSON.stringify(r));assert.equal(r.code,'EXISTS')
  assert.equal(await confirm(current),rev);await exact(conflict+'/keep.md',sentinel)
  results.push({case:'destination-created-during-retry',...r,sourceUntouched:true,targetUntouched:true})
  await fs.unlink(path.join(q,conflict,'keep.md'));await fs.rmdir(path.join(q,conflict))
  const extra=current+'/Alpha/外部新建.md', extraBody=bytes('# Newly added document must remain\n'), stoppedTarget='成员已变'
  r=await delayed(stoppedTarget,async()=>{await fs.writeFile(path.join(q,extra),extraBody)})
  assert.equal(r.status,409,JSON.stringify(r));assert.ok(['OTHER_FILES','SOURCE_CHANGED'].includes(r.code));await exact(extra,extraBody);await absent(stoppedTarget);assert.equal(await confirm(current),rev)
  results.push({case:'new-source-member-during-retry',...r,sourceUntouched:true,newMemberUntouched:true,targetAbsent:true})
  await fs.unlink(path.join(q,extra));for(let i=0;i<50&&await find(extra);i++)await sleep(100);assert.equal(await find(extra),undefined)
  const changedRel=pths[0],changedPath=path.join(q,current,changedRel),preserved=path.join(tmp,'original-member.md'),replaceBody=bytes('# External atomic-save replacement\n'),replacementTarget='文件身份变化'
  const oldStat=await fs.lstat(changedPath,{bigint:true}),parentBefore=await fs.lstat(path.dirname(changedPath),{bigint:true})
  let replacementWitness
  r=await delayed(replacementTarget,async()=>{
    await fs.rename(changedPath,preserved);await fs.writeFile(changedPath,replaceBody)
    const newStat=await fs.lstat(changedPath,{bigint:true}),parentAfter=await fs.lstat(path.dirname(changedPath),{bigint:true})
    assert.notEqual(newStat.ino,oldStat.ino,'external atomic replacement must use new NTFS identity')
    assert.ok(parentAfter.mtimeNs!==parentBefore.mtimeNs||parentAfter.ctimeNs!==parentBefore.ctimeNs,'NTFS parent must witness the changed member')
    replacementWitness={oldIno:String(oldStat.ino),newIno:String(newStat.ino),parentStampChanged:true}
  })
  assert.equal(r.status,409,JSON.stringify(r));assert.ok(['OTHER_FILES','SOURCE_CHANGED'].includes(r.code));assert.deepEqual(await fs.readFile(preserved),originals.get(changedRel));await exact(current+'/'+changedRel,replaceBody);await absent(replacementTarget);assert.equal((await prefState()).revision,rev)
  results.push({case:'source-member-replaced-during-retry',...r,oldBytesAndReplacementPreserved:true,targetAbsent:true,replacementWitness})
  await fs.unlink(changedPath);await fs.rename(preserved,changedPath)
  // The external restore is not an API transaction: a catalog snapshot can
  // briefly predate the completed watch reconciliation. Wait for the exact
  // original physical identity to be readable, not merely for any file path.
  const restoredId=ids.get(changedRel),restoredAt=performance.now(),restoreAttempts=[]
  let restored
  for(;;){
    const located=await find(current+'/'+changedRel)
    if(located?.docId===restoredId){
      const state=await call(doc(restoredId))
      restoreAttempts.push({id:located.docId,status:state.status})
      if(state.status===200){restored=state.j;break}
      assert.equal(state.status,404,'unexpected error while reconciling the restored physical file')
    }else restoreAttempts.push({id:located?.docId??null})
    assert.ok(performance.now()-restoredAt<5000,'original identity not restored: '+JSON.stringify(restoreAttempts))
    await sleep(120)
  }
  assert.equal(restored.text,originals.get(changedRel).toString('utf8').replace(/^\uFEFF/,'').replaceAll('\r\n','\n'))
  assert.equal(await confirm(current),rev)
  results.push({case:'restored-original-identity',id:restoredId,ms:Math.round(performance.now()-restoredAt),attempts:restoreAttempts,exactText:true,originalBytesAndDraftsVerified:true})
  for(let i=0;i<10;i++){const next='连续批量 '+i;r=await renameCall(current,next);assert.equal(r.status,200,JSON.stringify(r));current=next;assert.equal(await confirm(current),++rev);results.push({case:'fast-repeat-'+i,...r})}
  // Ordinary case-only directory rename uses NTFS same-entity verification.
  r=await renameCall(current,'CASE_FOLDER');assert.equal(r.status,200);current='CASE_FOLDER';assert.equal(await confirm(current),++rev)
  r=await renameCall(current,'case_folder');assert.equal(r.status,200);current='case_folder';assert.equal(await confirm(current),++rev)
  results.push({case:'case-only-folder-rename',...r})
  await stop();await start();assert.equal(await confirm(current),rev);report.savedHistoryDraftsVerified=true;report.coolRestart=true;report.status='pass'
 }catch(e){report.error=e.stack;process.exitCode=1}
 finally{try{if(svc)await stop();report.portReleased=true}finally{const rr=await fs.realpath(tmp);if(path.dirname(rr).toLowerCase()!==(await fs.realpath(os.tmpdir())).toLowerCase()||!path.basename(rr).startsWith('LocalMD-R11-dir-'))throw Error('unsafe cleanup');await fs.rm(rr,{recursive:true,force:true,maxRetries:4});report.cleanup=true;report.statuses=Object.fromEntries([...new Set(rows.map(x=>x.status))].map(s=>[s,rows.filter(x=>x.status===s).length]));report.httpIncludingSessions=apiCount;if(process.env.LOCALMD_DIRECTORY_RENAME_EVIDENCE)await fs.writeFile(process.env.LOCALMD_DIRECTORY_RENAME_EVIDENCE,JSON.stringify(report,null,2));console.log(JSON.stringify(report))}}
})().catch(e=>{console.error(e);process.exitCode=1})