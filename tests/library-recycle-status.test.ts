import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'

type Entry = { root: string; original: string; token: string; backup: 'present'|'missing'|'unavailable'|'busy' }
type Service = Awaited<ReturnType<typeof createServer>>

async function fixture(run:(f:Awaited<ReturnType<typeof files>>) => Promise<void>) {
  const parent = await realpath(tmpdir())
  const prefix = 'LocalMD-recycle-status-'
  const tmp = await mkdtemp(path.join(parent, prefix))
  const services:{current?:Service} = {}
  try { await run(await files(tmp,services)) }
  finally {
    try { await services.current?.close() }
    finally {
      if(path.dirname(tmp)===parent && path.basename(tmp).startsWith(prefix))
        await rm(tmp,{recursive:true,force:true,maxRetries:3})
    }
  }
}

async function files(tmp:string,services:{current?:Service}) {
  const root='notes', original='记录.md'
  const notes=path.join(tmp,root)
  const disk=path.join(notes,original)
  const state=path.join(tmp,'state')
  const bin=path.join(state,'recycle')
  const originalBytes=Buffer.from('\ufeff# 原始\r\n\r\n内容\r\n')
  await mkdir(notes)
  await writeFile(disk,originalBytes,{flag:'wx'})

  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:root,path:notes,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:state,imageDir:path.join(tmp,'images')})
  cfg.lan!.sharesFile=path.join(tmp,'shares.yaml')
  cfg.plantuml.enabled=false
  let headers:Record<string,string>
  const call=(url:string,payload?:object)=>services.current!.app.inject({
    method:payload?'POST':'GET',url:'/api'+url,headers,payload
  })
  const start=async()=>{
    if(services.current)await services.current.close()
    services.current=await createServer(cfg)
    const service=services.current
    headers={host:new URL(service.origin).host,origin:service.origin}
    const login=await call('/session',{ticket:service.ticket().split('#')[1]})
    expect(login.statusCode,login.body).toBe(200)
    headers.cookie=String(login.headers['set-cookie']).split(';')[0]
    headers['x-csrf-token']=login.json().csrf
  }
  const listed=async():Promise<Entry[]>=>{
    const result=await call('/library/recycle')
    expect(result.statusCode,result.body).toBe(200)
    return result.json().entries
  }
  const restore=(token:string)=>call('/library/files',{action:'restore',root,token})
  await start()
  const before=await call('/catalog')
  const doc=before.json().docs.find((d:{path:string})=>d.path===original)
  expect(doc?.docId).toBeTypeOf('string')
  const trash=await call('/library/files',{action:'trash',root,source:original})
  expect(trash.statusCode,trash.body).toBe(200)
  const entries=await listed()
  expect(entries).toEqual([{root,original,token:expect.any(String),backup:'present'}])
  await expect(readFile(disk)).rejects.toMatchObject({code:'ENOENT'})
  const entry=entries[0]
  const backup=path.join(bin,entry.token)
  expect(await readFile(backup)).toEqual(originalBytes)
  return {tmp,disk,bin,backup,entry,start,listed,restore,originalBytes,docId:doc.docId}
}

test('a missing recycle copy survives restart and cannot overwrite an existing document',async()=>fixture(async f=>{
  const held=path.join(f.tmp,'held-backup')
  await rename(f.backup,held)
  // Distinct bytes of the same size must not be treated as evidence that the
  // original has already been restored.
  const occupied=Buffer.alloc(f.originalBytes.length,0x78)
  await writeFile(f.disk,occupied,{flag:'wx'})
  await f.start()

  const missing={...f.entry,backup:'missing'}
  expect(await f.listed()).toEqual([missing])
  const refused=await f.restore(f.entry.token)
  expect(refused.statusCode).toBe(409)
  expect(refused.json().code).toBe('RECYCLE_UNRESOLVED')
  expect(await f.listed()).toEqual([missing])
  expect(await readFile(f.disk)).toEqual(occupied)
  expect(await readFile(held)).toEqual(f.originalBytes)

  await rename(f.disk,path.join(f.tmp,'occupied'))
  const stillMissing=await f.restore(f.entry.token)
  expect(stillMissing.statusCode).toBe(409)
  expect(stillMissing.json().code).toBe('RECYCLE_UNRESOLVED')
  await expect(readFile(f.disk)).rejects.toMatchObject({code:'ENOENT'})
  expect(await f.listed()).toEqual([missing])

  await rename(held,f.backup)
  expect(await f.listed()).toEqual([f.entry])
  const restored=await f.restore(f.entry.token)
  expect(restored.statusCode,restored.body).toBe(200)
  expect(restored.json().file.docId).toBe(f.docId)
  expect(await readFile(f.disk)).toEqual(f.originalBytes)
  expect(await readFile(path.join(f.tmp,'occupied'))).toEqual(occupied)
  expect(await f.listed()).toEqual([])
}),30000)

test('an unavailable recycle directory is distinct from a missing backup and recovers when it returns',async()=>fixture(async f=>{
  const held=path.join(f.tmp,'held-recycle')
  await rename(f.bin,held)
  const unavailable={...f.entry,backup:'unavailable'}
  expect(await f.listed()).toEqual([unavailable])
  const refused=await f.restore(f.entry.token)
  expect(refused.statusCode).toBe(503)
  expect(refused.json().code).toBe('RECYCLE_UNAVAILABLE')
  expect(await f.listed()).toEqual([unavailable])
  await expect(readFile(f.disk)).rejects.toMatchObject({code:'ENOENT'})

  await rename(held,f.bin)
  expect(await f.listed()).toEqual([f.entry])
  const restored=await f.restore(f.entry.token)
  expect(restored.statusCode,restored.body).toBe(200)
  expect(await readFile(f.disk)).toEqual(f.originalBytes)
  expect(await f.listed()).toEqual([])
}),30000)
