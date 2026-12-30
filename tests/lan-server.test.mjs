import { beforeAll, afterAll, test, expect, vi } from 'vitest'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, readFile, rm, rename } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import sharp from 'sharp'
import {parse} from 'yaml'
import {createHash} from 'node:crypto'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'
import { LanPolicy } from '../src/lan-policy'
import { LanAccess } from '../src/lan-access'

// All sockets stay on real loopback interfaces. Map the two observed endpoint identities
// to a synthetic private subnet solely inside this test; still use the real classifier.
vi.mock('../src/lan-network.js',async importOriginal=>{
  const actual=await importOriginal()
  const nic={name:'fixture',address:'127.0.0.2',netmask:'255.255.255.0'}
  const map=(a)=>a?.replace(/^::ffff:/,'').replace(/^127\.0\.0\./,'192.168.42.')
  return {...actual,
    chooseLanInterface:(h,...other)=>h==='127.0.0.2'?nic:actual.chooseLanInterface(h,...other),
    classifyPeer:(r,l,n)=>n===nic?actual.classifyPeer(map(r),map(l),{...nic,address:map(nic.address)}):actual.classifyPeer(r,l,n)}
})

const fixture=vi.hoisted(()=>({web:''}))
vi.mock('../src/lan-server.js',async importOriginal=>{
  const actual=await importOriginal()
  return {...actual, createVisitorRoutes:o=>actual.createVisitorRoutes({...o,web:fixture.web})}
})

async function port(host){
  const server=net.createServer();await new Promise((r,j)=>server.once('error',j).listen(0,host,r))
  const n=server.address().port;await new Promise(r=>server.close(r));return n
}
function request(url,{method='GET',headers={},body,localAddress='127.0.0.1',ca}={}){
  return new Promise((res,rej)=>{
    const c=url.startsWith('https:')?https:http
    const req=c.request(url,{method,headers,localAddress,ca,agent:false},r=>{
      const chunks=[];r.on('data',b=>chunks.push(b));r.on('error',rej);r.on('end',()=>{
        const text=Buffer.concat(chunks).toString()
        res({status:r.statusCode,headers:r.headers,text,bytes:Buffer.concat(chunks),json:()=>JSON.parse(text)})
      })
    })
    req.setTimeout(7000,()=>req.destroy(Error('deadline')));req.on('error',rej);req.end(body)
  })
}
async function canConnect(addr){try{await request(addr);return true}catch{return false}}
async function wait(fn){
  const limit=Date.now()+9000
  while(Date.now()<limit){if(await fn())return;await new Promise(r=>setTimeout(r,80))}
  throw Error('expected listener state not observed')
}
let scaledImage,scaledPath,hiddenPath
let dir,cfg,owner,ownerURL,guestURL,credentials,name,did
async function start(){
  owner=await createServer(cfg)
  await owner.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  owner.startLan()
  const auth=await request(ownerURL+'/api/session',{method:'POST',headers:{origin:ownerURL,'content-type':'application/json'},body:JSON.stringify({ticket:new URL(owner.ticket()).hash.slice(1)})})
  expect(auth.status).toBe(200)
  credentials={origin:ownerURL,'content-type':'application/json','x-csrf-token':auth.json().csrf,cookie:auth.headers['set-cookie'][0].split(';')[0]}
}
function manage(route,obj){
  return request(ownerURL+route,{method:obj?'PUT':'GET',headers:credentials,body:obj?JSON.stringify(obj):undefined})
}
beforeAll(async()=>{
  dir=await mkdtemp(path.join(os.tmpdir(),'LocalMD-lan-server-'))
  // The separate full-browser suite uses the real dist/web visitor bundle.
  // Here only the transport, authority, TLS, storage and lifecycle are under test.
  fixture.web=path.join(dir,'web');await mkdir(fixture.web)
  await writeFile(path.join(fixture.web,'visitor.html'),'<!doctype html><title>Visitor transport fixture</title>')
  await writeFile(path.join(fixture.web,'editor.sha256'),'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')
  const noteDir=path.join(dir,'docs');await mkdir(noteDir);name='Example.md'
  await writeFile(path.join(noteDir,name),'# Published\nJust this document.\n')
  await writeFile(path.join(noteDir,'Private.md'),'Private fixture\n')
  cfg=process.platform==='win32'?loadConfig('localmd.example.yaml'):parse(await readFile('localmd.example.yaml','utf8'));cfg.server.port=await port('127.0.0.1')
  cfg.roots=[{id:'fixture',path:noteDir,access:'edit'}]
  cfg.storage={...cfg.storage,stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')}
  cfg.lan={host:'127.0.0.2',port:await port('127.0.0.2'),sharesFile:path.join(dir,'share.yaml')}
  // One exact archive referenced only with the display fragment, and another
  // valid archive deliberately not published by the document.
  scaledImage=await sharp({create:{width:13,height:7,channels:3,background:'#426e83'}}).png().toBuffer()
  const hidden=await sharp({create:{width:13,height:7,channels:3,background:'#814262'}}).png().toBuffer()
  for(const [buf,published] of [[scaledImage,true],[hidden,false]]){
    const sha=createHash('sha256').update(buf).digest('hex'),folder=path.join(cfg.storage.imageDir,sha.slice(0,2))
    await mkdir(folder,{recursive:true});await writeFile(path.join(folder,sha+'.png'),buf)
    const ref='localmd-asset:'+sha
    if(published)scaledPath=ref;else hiddenPath=ref
  }
  await writeFile(path.join(noteDir,name),'# Published\nJust this document.\n\n![Scaled]('+scaledPath+'#localmd-scale=85)\n')

  cfg.plantuml.enabled=false
  ownerURL='http://127.0.0.1:'+cfg.server.port;guestURL='http://127.0.0.2:'+cfg.lan.port
  await start()
  did=(await manage('/api/catalog')).json().docs.find(d=>d.path===name).docId
},15000)
afterAll(async()=>{
  try{await owner?.close()}finally{if(dir&&path.dirname(path.resolve(dir))===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('LocalMD-lan-server-'))await rm(dir,{recursive:true,force:true})}
})
test('opt-in, direct host redirect, visitor/owner boundaries, persistence and manual withdrawal using actual loopback sockets',async()=>{
  expect((await manage('/api/lan/status')).json()).toEqual({enabled:false,address:ownerURL,localAddress:ownerURL})
  expect(await canConnect(guestURL)).toBe(false)
  expect((await manage('/api/lan/docs/'+did,{shared:true})).json()).toEqual({shared:true})
  expect(await canConnect(guestURL)).toBe(false)
  expect((await manage('/api/lan/status',{enabled:true})).json()).toEqual({enabled:true,address:guestURL,localAddress:ownerURL})
  const shown=(await request(guestURL+'/api/visitor/catalog')).json()
  expect(shown.docs.map(d=>d.path)).toEqual([name])
  const read=(await request(guestURL+'/api/visitor/docs/'+did)).json()
  expect(read.text).toContain('Just this document.')
  const imageURL=guestURL+'/api/visitor/docs/'+did+'/images?path='
  expect(read.text).toContain(scaledPath+'#localmd-scale=85')
  const image=await request(imageURL+encodeURIComponent(scaledPath))
  expect(image.status).toBe(200)
  expect(image.bytes).toEqual(scaledImage)
  expect((await request(imageURL+encodeURIComponent(hiddenPath))).status).toBe(404)
  expect((await request(imageURL+encodeURIComponent(scaledPath+'#localmd-scale=85'))).status).toBe(404)

  expect((await request(guestURL+'/api/catalog')).status).toBe(404)
  expect((await request(guestURL+'/api/lan/status')).status).toBe(404)
  expect((await request(guestURL+'/api/agent/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({q:'Published'})})).status).toBe(405)
  expect((await request(guestURL+'/api/visitor/docs/'+did,{method:'PUT'})).status).toBe(405)
  expect((await request(guestURL+'/api/library/files',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'reveal',root:'notes',source:''})})).status).toBe(405)
  const samePC=await request(guestURL+'/?doc='+did,{localAddress:'127.0.0.2'})
  expect(samePC.status).toBe(302);expect(samePC.headers.location).toBe(ownerURL+'/?doc='+did)
  expect(samePC.headers['set-cookie']).toBeUndefined()
  expect((await request(ownerURL+'/api/catalog')).status).toBe(401)
  await owner.close();owner=undefined;expect(await canConnect(guestURL)).toBe(false)
  await start();await wait(()=>canConnect(guestURL))
  expect((await request(guestURL+'/api/visitor/docs/'+did)).status).toBe(200)
  expect((await manage('/api/lan/docs/'+did,{shared:false})).status).toBe(200)
  expect((await request(guestURL+'/api/visitor/docs/'+did)).status).toBe(404)
  expect((await request(imageURL+encodeURIComponent(scaledPath))).status).toBe(404)
  const policy=new LanPolicy(cfg.lan.sharesFile)
  await policy.updateEnabled(false)
  await wait(async()=>!(await canConnect(guestURL)))
  expect((await manage('/api/lan/status')).json().enabled).toBe(false)
},30000)

// Cross-feature regression: the scale is presentation metadata, never an
// authorization grant. External rename must not broaden an exact path share.
test('scaled references remain authorized only for the shared physical path after rename and withdrawal',async()=>{
  const folder=cfg.roots[0].path,original='ScaleCross.md',renamed='ScaleCrossRenamed.md'
  const outside=path.join(dir,'outside'),hash=createHash('sha256').update(scaledImage).digest('hex')
  const outsideDir=path.join(outside,hash.slice(0,2)),outsideFile=path.join(outsideDir,hash+'.png')
  await mkdir(outsideDir,{recursive:true});await writeFile(outsideFile,scaledImage)
  const traversal='../outside/'+hash.slice(0,2)+'/'+hash+'.png'
  const body='# Scale cross\n\n![Scaled]('+scaledPath+'#localmd-scale=85)\n\n![Blocked]('+traversal+'#localmd-scale=85)\n'
  await writeFile(path.join(folder,original),body)
  const find=async name=>(await manage('/api/catalog')).json().docs.find(d=>d.path===name)
  const waitForDoc=async name=>{await wait(async()=>!!await find(name));return (await find(name)).docId}
  const oldId=await waitForDoc(original)
  const uri=(id,ref)=>'/api/visitor/docs/'+id+'/images?path='+encodeURIComponent(ref)
  let newId
  try{
    expect((await manage('/api/lan/docs/'+oldId,{shared:true})).status).toBe(200)
    expect((await manage('/api/lan/status',{enabled:true})).status).toBe(200)
    expect((await request(guestURL+uri(oldId,scaledPath))).bytes).toEqual(scaledImage)
    expect([403,404]).toContain((await request(guestURL+uri(oldId,traversal))).status)
    await rename(path.join(folder,original),path.join(folder,renamed))
    newId=await waitForDoc(renamed)
    // Exact path sharing (not a folder grant) must not leak a moved document.
    await wait(async()=>!(await request(guestURL+'/api/visitor/catalog')).json().docs.some(d=>d.path===renamed))
    expect((await request(guestURL+uri(oldId,scaledPath))).status).toBe(404)
    expect((await request(guestURL+uri(newId,scaledPath))).status).toBe(404)
    expect((await manage('/api/lan/docs/'+newId,{shared:true})).status).toBe(200)
    const disclosed=await request(guestURL+'/api/visitor/docs/'+newId)
    expect(disclosed.status).toBe(200);expect(disclosed.json().text).toBe(body)
    expect((await request(guestURL+uri(newId,scaledPath))).bytes).toEqual(scaledImage)
    expect([403,404]).toContain((await request(guestURL+uri(newId,traversal))).status)
    expect((await request(guestURL+uri(newId,hiddenPath))).status).toBe(404)
    expect((await manage('/api/lan/docs/'+newId,{shared:false})).status).toBe(200)
    expect((await request(guestURL+uri(newId,scaledPath))).status).toBe(404)
    expect(await readFile(path.join(folder,renamed),'utf8')).toBe(body)
    expect(await readFile(outsideFile)).toEqual(scaledImage)
  }finally{
    if(newId)await manage('/api/lan/docs/'+newId,{shared:false}).catch(()=>{})
    await manage('/api/lan/status',{enabled:false}).catch(()=>{})
    // Remove only the two explicitly named synthetic documents.
    await rm(path.join(folder,original),{force:true});await rm(path.join(folder,renamed),{force:true})
  }
},30000)
test('idle owner status reads do not read the share policy or send lifecycle notifications',async()=>{
  const changed=vi.fn(), access=new LanAccess(cfg,{},changed)
  // The periodic reconciler is deliberately paused: only calls triggered by a read count.
  vi.useFakeTimers({toFake:['setInterval','clearInterval']})
  const policy={enabled:false}
  const read=vi.spyOn(access.policy,'read').mockResolvedValue(policy)
  vi.spyOn(access.policy,'updateEnabled').mockResolvedValue(policy)
  try{
    access.start()
    await access.setEnabled(false) // drain initial reconciliation and confirm state
    read.mockClear()
    for(let i=0;i<32;i++){
      expect(await access.state()).toEqual({enabled:false,address:ownerURL,localAddress:ownerURL})
    }
    expect(read).not.toHaveBeenCalled();expect(changed).not.toHaveBeenCalled()
    // Notification failures must not turn a completed lifecycle action into a failed PUT.
    changed.mockImplementation(()=>{throw Error('notification stream closed')})
    read.mockRejectedValueOnce(Error('fixture policy unreadable'))
    expect((await access.setEnabled(false)).error).toBeTruthy()
    expect(await access.setEnabled(false)).toEqual({enabled:false,address:ownerURL,localAddress:ownerURL})
    expect(changed).toHaveBeenCalledTimes(2)
  }finally{await access.close();vi.useRealTimers()}
})
test('an authenticated status GET returns the last completed transition while an owner PUT is held',async()=>{
  const ready=Promise.withResolvers(), release=Promise.withResolvers()
  const update=LanPolicy.prototype.updateEnabled
  const writer=vi.spyOn(LanPolicy.prototype,'updateEnabled').mockImplementationOnce(async function(value){
    ready.resolve();await release.promise
    return update.call(this,value)
  })
  let pending
  try{
    // Turn on just the test's second loopback interface, never a physical LAN.
    pending=manage('/api/lan/status',{enabled:true})
    void pending.catch(()=>{}) // awaited below; attach now in case the transport times out
    await Promise.race([ready.promise,pending.then(()=>{throw Error('expected a paused policy write')})])
    const reads=await Promise.all(Array.from({length:8},()=>manage('/api/lan/status')))
    for(const r of reads){
      expect(r.status).toBe(200)
      expect(r.json()).toEqual({enabled:false,address:ownerURL,localAddress:ownerURL})
    }
    expect(await canConnect(guestURL)).toBe(false)
    release.resolve()
    expect((await pending).json().enabled).toBe(true)
    expect((await manage('/api/lan/status')).json().address).toBe(guestURL)
  }finally{
    release.resolve();writer.mockRestore()
    try{await pending}finally{await manage('/api/lan/status',{enabled:false})}
  }
},20000)
test('explicit HTTPS with a bad local certificate does not fall back to HTTP',async()=>{
  await owner.close();owner=undefined
  cfg.lan.tls={certFile:path.join(dir,'missing-cert.pem'),keyFile:path.join(dir,'missing-key.pem')}
  await start()
  const result=await manage('/api/lan/status',{enabled:true});expect(result.status).toBe(409)
  expect((await new LanPolicy(cfg.lan.sharesFile).read()).enabled).toBe(false)
  expect(await canConnect(guestURL)).toBe(false)
},15000)
test('configured busy port stays closed when it later becomes free until explicit retry',async()=>{
  await owner.close();owner=undefined
  delete cfg.lan.tls
  await new LanPolicy(cfg.lan.sharesFile).updateEnabled(true)
  const busy=net.createServer(s=>s.end())
  try{
    await new Promise((r,j)=>busy.once('error',j).listen(cfg.lan.port,'127.0.0.2',r))
    await start()
    await wait(async()=>(await manage('/api/lan/status')).json().requestedEnabled===true)
    const blocked=(await manage('/api/lan/status')).json()
    expect(blocked.enabled).toBe(false);expect(blocked.error).toBeTruthy()
    expect(blocked.requestedEnabled).toBe(true)
    const disabled=(await manage('/api/lan/status',{enabled:false})).json()
    expect(disabled).toEqual({enabled:false,address:ownerURL,localAddress:ownerURL})
    await new LanPolicy(cfg.lan.sharesFile).updateEnabled(true)
    // Only the background reconciler observes manual YAML edits; GET cannot cause a bind.
    await wait(async()=>(await manage('/api/lan/status')).json().requestedEnabled===true)
    expect((await manage('/api/lan/status')).json().requestedEnabled).toBe(true)
  }finally{await new Promise(r=>busy.close(r))}
  await new Promise(r=>setTimeout(r,2800))
  expect(await canConnect(guestURL)).toBe(false)
  expect((await manage('/api/lan/status')).json().enabled).toBe(false)
  expect((await manage('/api/lan/status',{enabled:true})).json().enabled).toBe(true)
  expect((await manage('/api/lan/status',{enabled:false})).json().enabled).toBe(false)
},20000)
test('raw relative sharesFile is harmless for an unarmed embedded owner instance',async()=>{
  await owner.close();owner=undefined
  owner=await createServer({...cfg,lan:{...cfg.lan,sharesFile:'localmd-shares.yaml'}})
  expect(owner.origin).toBe(ownerURL)
  expect(await canConnect(guestURL)).toBe(false)
})
const hasOpenSSL=(()=>{try{execFileSync('openssl',['version'],{stdio:'ignore'});return true}catch{return false}})()
test.skipIf(!hasOpenSSL)('HTTPS visitor with a temporary trusted certificate is encrypted and the owner listener stays local HTTP',async()=>{
  await owner.close();owner=undefined
  const cert=path.join(dir,'cert.pem'),key=path.join(dir,'key.pem')
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=fixture','-addext','subjectAltName=IP:127.0.0.2','-keyout',key,'-out',cert],{stdio:'ignore',windowsHide:true})
  cfg.lan.tls={certFile:cert,keyFile:key};await start()
  const r=await manage('/api/lan/status',{enabled:true}),address=guestURL.replace('http:','https:')
  expect(r.status).toBe(200);expect(r.json().address).toBe(address)
  expect((await request(address+'/api/visitor/catalog',{ca:await readFile(cert)})).status).toBe(200)
  expect((await manage('/api/lan/status',{enabled:false})).json()).toEqual({enabled:false,address:ownerURL,localAddress:ownerURL})
},20000)
