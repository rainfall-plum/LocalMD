// Small SQLite regression for protected Unicode-conflict history budgets.
// Run after server build: node tests/quarantined-history-budget.cjs
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DatabaseSync}=require('node:sqlite'),{pathToFileURL}=require('node:url'),{randomUUID}=require('node:crypto')
const repo=path.resolve(process.argv[2]||process.cwd())
;(async()=>{
 const {Journal}=await import(pathToFileURL(path.join(repo,'dist/server/storage/journal.js')))
 const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'LocalMD-prune-quarantine-'))
 const state=path.join(tmp,'state');await fs.mkdir(state)
 let journal,db;
 try {
  const cfg={storage:{stateDir:state},history:{maxVersions:2,maxDays:7,maxTotalMiB:1}}
  journal=new Journal(cfg,true);db=new DatabaseSync(path.join(state,'state.sqlite'))
  const populate=async(doc,size,time,byte)=>{
    const bytes=Buffer.alloc(size,byte),object=await journal.snapshot(bytes),version=randomUUID()
    db.prepare('INSERT INTO versions(version,doc,object,time,size) VALUES(?,?,?,?,?)').run(version,doc,object,time,size)
    return {version,object,bytes};
  }
  const now=Date.now(),old=now-10*86400000
  const quarantine='quarantined_doc',ordinary='ordinary_doc'
  const protectedRows=await Promise.all([populate(quarantine,600000,old,65),populate(quarantine,600000,old+1,66),populate(quarantine,600000,old+2,67)])
  journal.recordPathConflict({pathKey:'legacy_key',docId:quarantine,rootId:'qa',paths:['K.md','K.md']})
  const normalRows=[await populate(ordinary,8192,now-200,68),await populate(ordinary,8192,now-100,69)]
  const byDoc=doc=>db.prepare('SELECT version FROM versions WHERE doc=? ORDER BY time').all(doc).map(r=>r.version)
  const protectedExact=async()=>{assert.deepEqual(byDoc(quarantine),protectedRows.map(r=>r.version));for(const r of protectedRows)assert.deepEqual(await journal.object(r.object),r.bytes)}
  // Instrument only this instance: fast-path must not run rank materialization
  // whenever a protected-only age/count/bytes threshold is exceeded.
  const realPrepare=journal.db.prepare.bind(journal.db)
  let rankingCalls=0
  journal.db.prepare=sql=>{if(sql.includes('ROW_NUMBER() OVER'))rankingCalls++;return realPrepare(sql)}
  const beforeRows=byDoc(ordinary)
  const observations=[]
  for(let i=0;i<5;i++){await journal.prune();observations.push({round:i,rankingCalls,ordinary:byDoc(ordinary).length,quarantined:byDoc(quarantine).length})}
  const first={rankingCalls,ordinaryBefore:beforeRows.length,ordinaryAfter:byDoc(ordinary).length,quarantined:byDoc(quarantine).length,observations}
  console.log(JSON.stringify({phase:'protected-only-budget',...first}))
  assert.equal(rankingCalls,0);assert.deepEqual(byDoc(ordinary),normalRows.map(r=>r.version));await protectedExact()
  assert.equal(journal.overVersionLimit(quarantine),false)
  // Old shared blob is pinned by a quarantine row, but the ordinary ref still
  // participates in its logical retention budget and may be pruned.
  const shared=await populate(ordinary,600000,now-300,65)
  assert.equal(shared.object,protectedRows[0].object)
  const recent=await populate(ordinary,650000,now+1,70)
  assert.equal(journal.overVersionLimit(ordinary),true)
  await journal.prune();assert.equal(rankingCalls,1)
  const surviving=byDoc(ordinary);assert.deepEqual(surviving,[normalRows[1].version,recent.version]);assert.ok(!surviving.includes(shared.version))
  assert.deepEqual(await journal.object(shared.object),protectedRows[0].bytes);await protectedExact()
  for(let i=0;i<5;i++)await journal.prune()
  assert.equal(rankingCalls,1);assert.equal(journal.overVersionLimit(ordinary),false)
  console.log(JSON.stringify({phase:'real-normal-limit',rankingCalls,ordinaryCount:surviving.length,quarantinedCount:byDoc(quarantine).length,sharedBlobIntact:true,repeatedFastPath:true}))
 }finally{
   db?.close();journal?.close();const abs=await fs.realpath(tmp);assert.equal(path.dirname(abs).toLowerCase(),(await fs.realpath(os.tmpdir())).toLowerCase());assert.ok(path.basename(abs).startsWith('LocalMD-prune-quarantine-'));await fs.rm(abs,{recursive:true,force:true,maxRetries:4})
 }
})().catch(e=>{console.error(e);process.exitCode=1})
