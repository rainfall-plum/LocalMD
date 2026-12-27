// Disposable browser fixtures only. A timed disk read is not a save receipt.
// Require the exact target/content request, completed response and confirmed
// revision, then the FIRST post-receipt physical bytes. No read retry on
// ENOENT after confirmation. Optional in-flight samples are observation only.
import assert from 'node:assert/strict'
import {readFile,stat} from 'node:fs/promises'
import {createHash} from 'node:crypto'
const hash=b=>createHash('sha256').update(b).digest('hex')
const bytes=s=>Buffer.from(s,'utf8')
const canonical=s=>new TextDecoder('utf-8',{fatal:true}).decode(bytes(s)).replace(/\r\n?/g,'\n')
export async function fixtureSaveReceipt(page,origin,{rootId,docPath,file,proof,sampleMs=0,timeout=6500}){
 const catalog=await page.request.get(origin+'/api/catalog')
 let id
 try{
  assert.equal(catalog.status(),200)
  const docs=(await catalog.json()).docs
  assert.equal(docs.length,1,'only the disposable target is in this fixture')
  const target=docs.find(d=>d.rootId===rootId&&d.path===docPath);assert(target,'exact fixture docId')
  id=target.docId
 }finally{await catalog.dispose()}
 const apiPath='/api/docs/'+encodeURIComponent(id),contentPath=apiPath+'/content'
 proof.docId=id;proof.requests=[];proof.saves=[];proof.stable=[]
 let approved=0
 const isContent=req=>{const u=new URL(req.url());return req.method()==='PUT'&&u.origin===origin&&u.pathname.endsWith('/content')}
 const onRequest=req=>{if(isContent(req)){const b=req.postDataJSON();proof.requests.push({method:req.method(),path:new URL(req.url()).pathname,at:performance.now(),requestId:b.requestId,baseRev:b.baseRev,branch:b.branch,editSeq:b.editSeq,textHash:typeof b.text==='string'?hash(b.text):null})}}
 page.on('request',onRequest)
 const noUnexpected=()=>assert.equal(proof.requests.length,approved,'unexpected or duplicate original-content PUT')
 const disk=async(expected)=>{
  const raw=await readFile(file)
  assert(raw.equals(bytes(expected)),'exact original physical bytes: '+hash(raw)+' != '+hash(bytes(expected)))
  return {sha:hash(raw),size:raw.length,mtimeNs:String((await stat(file,{bigint:true})).mtimeNs),exists:true}
 }
 const api=async(expected,rev)=>{
  const r=await page.request.get(origin+apiPath)
  try{
   assert.equal(r.status(),200)
   const d=await r.json();assert(d.text===canonical(expected),'exact canonical API baseline');assert(!d.truncated)
   if(rev!==undefined)assert.equal(d.baseRev,rev,'confirmed server revision')
   return d.baseRev
  }finally{await r.dispose()}
 }
 return {
  async stable(label,expected,rev){
   const physical=await disk(expected),baseRev=await api(expected,rev);noUnexpected()
   proof.stable.push({label,physical,baseRev});return baseRev
  },
  async save(label,before,expected,action){
   noUnexpected()
   const row={label,before:await disk(before),expectedPhysical:hash(bytes(expected)),expectedCanonical:hash(canonical(expected)),samples:[]}
   proof.saves.push(row)
   let sample=true
   const observer=sampleMs>0?(async()=>{
    while(sample){
     const at=performance.now()
     try{const b=await readFile(file);row.samples.push({at,end:performance.now(),sha:hash(b),size:b.length})}
     catch(e){if(e.code!=='ENOENT')throw e;row.samples.push({at,end:performance.now(),exception:'ENOENT'})}
     if(sample)await new Promise(r=>setTimeout(r,sampleMs))
    }
   })():Promise.resolve()
   observer.catch(()=>{})
   try{
    const pending=page.waitForResponse(r=>isContent(r.request())&&new URL(r.url()).pathname===contentPath,{timeout})
    const [r]=await Promise.all([pending,action()])
    row.status=r.status();assert.equal(r.status(),200,'successful original-content PUT required')
    const request=r.request().postDataJSON()
    assert.equal(request.text,canonical(expected),'exact target request body text')
    assert(request.requestId,'actual request identity')
    approved++
    noUnexpected()
    const observed=proof.requests[approved-1]
    assert.equal(observed.path,contentPath);assert.equal(observed.requestId,request.requestId)
    row.request=observed
    assert.equal(await r.finished(),null,'response body complete')
    row.finishedAt=performance.now()
    const result=await r.json();assert(result.baseRev&&!result.pending,'confirmed original revision, not pending')
    row.baseRev=result.baseRev;row.physical=await disk(expected)
    await api(expected,result.baseRev);noUnexpected()
   }finally{sample=false;await observer}
   for(const s of row.samples){
    if(s.exception)assert(s.at<row.finishedAt,'original pathname still missing after response completion')
    else assert(s.sha===row.before.sha||s.sha===row.expectedPhysical,'partial/unexpected physical source during replacement')
   }
   row.pass=true;return row.baseRev
  },
  dispose(){page.off('request',onRequest)}
 }
}
