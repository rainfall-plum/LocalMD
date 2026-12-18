import { mkdtemp, mkdir, readFile, rm, writeFile, utimes, rename, unlink, chmod, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, expect, vi } from 'vitest'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'
import { Storage } from '../src/storage'

// Count actual full-content storage reads, separately from cheap path/stat checks.
test('unchanged file + draft checks are bodyless; changed file, access and drafts are never hidden',async()=>{
  const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-idle-')), root=path.join(tmp,'notes')
  let app:Awaited<ReturnType<typeof createServer>>|undefined
  const full=vi.spyOn(Storage.prototype as any,'current')
  try {
    await mkdir(root)
    const cfg=loadConfig('localmd.example.yaml'), input='x'.repeat(256*1024), changed='y'.repeat(input.length)
    cfg.roots=[{id:'notes',path:root,access:'edit'}]
    Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
    Object.assign(cfg.scan,{openCheckSeconds:1,settleMs:120})
    const files=Array.from({length:8},(_,i)=>path.join(root,i+'.md'))
    for(const f of files) await writeFile(f,input)
    app=await createServer(cfg)
    const headers:Record<string,string>={host:new URL(app.origin).host,origin:app.origin}
    const call=(url:string,method:'GET'|'PUT'|'POST'|'DELETE'='GET',payload?:object,etag?:string)=>
      app!.app.inject({method,url:'/api'+url,headers:{...headers,...(etag?{'if-none-match':etag}:{})},payload})
    const sess=await call('/session','POST',{ticket:app.ticket().split('#')[1]})
    headers.cookie=String(sess.headers['set-cookie']).split(';')[0]!
    headers['x-csrf-token']=sess.json().csrf
    const entries=(await call('/catalog')).json().docs
    const id=entries.find((f:any)=>f.path==='0.md').docId, endpoint='/docs/'+id
    for(const item of entries) expect((await call('/docs/'+item.docId)).statusCode).toBe(200)
    const first=await call(endpoint), oldTag=String(first.headers.etag)
    expect(first.json().text).toEqual(input)
    expect(oldTag).toMatch(/^"[a-f0-9]{64}"$/)
    full.mockClear()
    await new Promise(r=>setTimeout(r,2250))
    const same=await call(endpoint,'GET',undefined,oldTag)
    expect(same.statusCode).toBe(304); expect(same.rawPayload.length).toBe(0)
    expect(full.mock.calls).toHaveLength(0)

    const draft={baseRev:first.json().baseRev,baseText:input,text:'orphan draft',editSeq:1}
    expect((await call(endpoint+'/drafts/offline','PUT',draft)).statusCode).toBe(200)
    const added=await call(endpoint,'GET',undefined,oldTag)
    expect(added.statusCode).toBe(200);expect(added.json().drafts.map((d:any)=>d.text)).toEqual(['orphan draft'])
    expect((await call(endpoint,'GET',undefined,String(added.headers.etag))).statusCode).toBe(304)
    expect((await call(endpoint+'/drafts/offline','DELETE')).statusCode).toBe(200)
    const removed=await call(endpoint,'GET',undefined,String(added.headers.etag))
    expect(removed.statusCode).toBe(200);expect(removed.json().drafts).toEqual([])
    // A directory's mtime alone is not a content guarantee; retain checks even
    // when an external editor preserves file length and modification time.
    const oldTime=(await stat(files[0]!)).mtime
    await writeFile(files[0]!,changed);await utimes(files[0]!,oldTime,oldTime)
    const fresh=await call(endpoint,'GET',undefined,String(removed.headers.etag))
    expect(fresh.statusCode).toBe(200);expect(fresh.json().text).toEqual(changed)
    const replacement=path.join(root,'replacement.tmp')
    await writeFile(replacement,input);await utimes(replacement,new Date(),new Date('2025-01-01'))
    await rename(replacement,files[0]!)
    const replaced=await call(endpoint,'GET',undefined,String(fresh.headers.etag))
    expect(replaced.statusCode).toBe(200);expect(replaced.json().text).toEqual(input)
    // Change policy without relying on content identity to force a miss.
    const pending=vi.spyOn(Storage.prototype as any,'isPending').mockReturnValue(true)
    try {
      const paused=await call(endpoint,'GET',undefined,String(replaced.headers.etag))
      expect(paused.statusCode).toBe(200);expect(paused.json().access).toBe('read')
      expect(paused.json().warning).toBeTruthy()
    } finally {pending.mockRestore()}
    await chmod(files[0]!,0o444)
    try {
      const locked=await call(endpoint,'GET',undefined,String(replaced.headers.etag))
      expect(locked.statusCode).toBe(200);expect(locked.json().access).toBe('read')
    } finally {await chmod(files[0]!,0o666)}
    await unlink(files[0]!)
    expect((await call(endpoint,'GET',undefined,String(replaced.headers.etag))).statusCode).toBe(404)
    expect(await readFile(files[1]!,'utf8')).toBe(input)
  } finally {
    full.mockRestore()
    try {await app?.close()} finally {
      if (path.dirname(tmp)===tmpdir()&&path.basename(tmp).startsWith('LocalMD-idle-')) await rm(tmp,{recursive:true,force:true,maxRetries:3})
    }
  }
},30000)
