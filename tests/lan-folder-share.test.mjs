import { test, expect } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm, rename } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { parse } from 'yaml'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'
import { allows } from '../src/lan-policy'

test('owner folder rules resolve live tree targets, preserve explicit overrides and never enable LAN', async () => {
  const cfg = loadConfig('localmd.example.yaml')
  const previous = process.cwd(), temp = await mkdtemp(path.join(os.tmpdir(), 'LocalMD-folder-api-'))
  let owner, reserve
  try {
    const notes = path.join(temp, 'docs'), share = path.join(temp, 'share.yaml')
    await mkdir(path.join(notes, 'group', 'sub'), {recursive:true})
    const names = ['group/example.md','group/sub/kept.md','group/never.md','other.md']
    for (const name of names) await writeFile(path.join(notes,name),'# '+name+'\n')
    await writeFile(share, [
      'version: 1','enabled: false','files: [{root: fixture, path: group/sub/kept.md}]',
      'folders: []','excludeFiles: [{root: fixture, path: group/never.md}] # keep this exception','',
    ].join('\n'))
    // Real HTTP owner route, built files are unnecessary for an API-only test.
    // The fork's temporary cwd contains only the static bootstrap hash required by createServer.
    const web = path.join(temp,'dist','web')
    await mkdir(web,{recursive:true})
    await writeFile(path.join(web,'editor.sha256'),'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')
    reserve = net.createServer()
    await new Promise((ok,err)=>reserve.once('error',err).listen(0,'127.0.0.1',ok))
    cfg.server.port=reserve.address().port
    await new Promise(ok=>reserve.close(ok));reserve=undefined
    cfg.roots=[{id:'fixture',path:notes,access:'edit'}]
    cfg.storage={...cfg.storage,stateDir:path.join(temp,'state'),imageDir:path.join(temp,'images')}
    cfg.lan={host:'192.0.2.1',port:17682,sharesFile:share}
    cfg.plantuml.enabled=false
    process.chdir(temp)
    try { owner=await createServer(cfg) } finally { process.chdir(previous) }
    await owner.app.listen({host:'127.0.0.1',port:cfg.server.port})
    owner.startLan()
    const origin=owner.origin
    const session=await fetch(origin+'/api/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({ticket:new URL(owner.ticket()).hash.slice(1)})})
    expect(session.status).toBe(200)
    const headers={origin,'content-type':'application/json',cookie:session.headers.getSetCookie()[0].split(';')[0],'x-csrf-token':(await session.json()).csrf}
    const call=(id,shared)=>fetch(origin+'/api/lan/folders/'+encodeURIComponent(id),shared===undefined?{headers}:{method:'PUT',headers,body:JSON.stringify({shared})})
    const get=async(id)=>{const r=await call(id); expect(r.status).toBe(200); return r.json()}
    const set=async(id,val)=>{const r=await call(id,val); expect(r.status).toBe(200);return r.json()}
    const catalog=await (await fetch(origin+'/api/catalog',{headers})).json()
    const id=name=>catalog.docs.find(d=>d.path===name).docId
    const root='r:fixture',group='d:'+id(names[0])+':1',sub='d:'+id(names[1])+':2'
    const saved=async()=>parse(await readFile(share,'utf8'))
    expect(await get(root)).toEqual({shared:false,explicit:false,inherited:false})
    expect(await set(group,true)).toEqual({shared:true,explicit:true,inherited:false})
    expect(await get(sub)).toEqual({shared:true,explicit:false,inherited:true})
    const first=await saved()
    expect(first.enabled).toBe(false)
    expect(names.map(n=>allows(first,'fixture',n))).toEqual([true,true,false,false])
    expect(await (await call(sub,false)).json()).toMatchObject({code:'FOLDER_INHERITED'})
    const before=await readFile(share)
    await set(sub,true);await set(group,true)
    expect(await readFile(share)).toEqual(before)
    for(const target of ['r:unknown','d:'+id(names[3])+':1','d:'+id(names[0])+':0','group']){
      expect((await call(target,true)).status).toBe(404)
    }
    const off=await set(group,false);expect(off.shared).toBe(false)
    const second=await saved()
    expect(second.files).toEqual(first.files);expect(second.excludeFiles).toEqual(first.excludeFiles)
    expect(names.map(n=>allows(second,'fixture',n))).toEqual([false,true,false,false])
    expect(await readFile(share,'utf8')).toContain('# keep this exception')
    await set(sub,true);await set(root,true);await set(root,false)
    expect((await get(sub)).explicit).toBe(true)
    expect((await get(group)).shared).toBe(false)
    expect((await saved()).enabled).toBe(false)
    expect((await (await fetch(origin+'/api/lan/status',{headers})).json()).enabled).toBe(false)
    // A stale UI may point at a just-renamed entry: reject, do not grant the parent folder.
    await rename(path.join(notes,names[0]),path.join(notes,'group','renamed.md'))
    expect((await call(group,true)).status).toBe(404)
    expect((await saved()).folders).toEqual([{root:'fixture',path:'group/sub'}])
  } finally {
    process.chdir(previous)
    if(reserve?.listening)await new Promise(ok=>reserve.close(ok))
    try { await owner?.close() } finally { await rm(temp,{recursive:true,force:true}) }
  }
},40000)
