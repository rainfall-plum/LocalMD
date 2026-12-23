import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, expect } from 'vitest'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'

test('stale owner document operations cannot address a different object reusing the path', async()=>{
  const parent=await realpath(tmpdir()), tmp=await mkdtemp(path.join(parent,'LocalMD-source-identity-'))
  const root=path.join(tmp,'notes'), original=Buffer.from('\ufeff# Original\r\n原对象 👩‍💻\r\n'), replacement=Buffer.from('# Replacement\n替代对象\n')
  let service:Awaited<ReturnType<typeof createServer>>|undefined
  try {
    await mkdir(root);await mkdir(path.join(root,'nested'))
    await writeFile(path.join(root,'same.md'),original)
    const cfg=loadConfig('localmd.example.yaml')
    cfg.roots=[{id:'notes',path:root,access:'edit'}]
    Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
    cfg.lan!.sharesFile=path.join(tmp,'shares.yaml')
    service=await createServer(cfg)
    const headers:Record<string,string>={host:new URL(service.origin).host,origin:service.origin}
    const call=(method:'GET'|'POST',url:string,payload?:object)=>service!.app.inject({method,url:'/api'+url,headers,payload})
    const session=await call('POST','/session',{ticket:service.ticket().split('#')[1]})
    expect(session.statusCode,session.body).toBe(200)
    headers.cookie=String(session.headers['set-cookie']).split(';')[0]!
    headers['x-csrf-token']=session.json().csrf
    const catalog=async()=> (await call('GET','/catalog')).json().docs as {path:string;docId:string}[]
    const op=(action:string,source:string,target?:string,expectedDocId?:string)=>
      call('POST','/library/files',{action,root:'notes',source,target,expectedDocId})
    const originalId=(await catalog()).find(f=>f.path==='same.md')!.docId
    const moved=await op('rename','same.md','moved.md',originalId)
    expect(moved.statusCode,moved.body).toBe(200)
    expect(moved.json().file.docId).toBe(originalId)
    // The old location can be briefly absent while another client keeps a form open.
    expect((await op('copy','same.md','wrong-when-missing.md',originalId)).json().code).toBe('SOURCE_CHANGED')
    const created=await op('create','','same.md')
    expect(created.statusCode,created.body).toBe(200)
    const nextId=created.json().file.docId
    expect(nextId).not.toBe(originalId)
    await writeFile(path.join(root,'same.md'),replacement)
    expect((await catalog()).find(d=>d.path==='moved.md')!.docId).toBe(originalId)
    expect((await catalog()).find(d=>d.path==='same.md')!.docId).toBe(nextId)
    // Rejection covers both filesystem mutations and reveal, before launching
    // the operating system's Explorer or opening the wrong document.
    for(const [action,target] of [['copy','wrong-copy.md'],['move','nested/wrong-move.md'],['rename','wrong-name.md'],['trash',undefined],['reveal',undefined]] as const) {
      const denied=await op(action,'same.md',target,originalId)
      expect(denied.statusCode,denied.body).toBe(409)
      expect(denied.json().code).toBe('SOURCE_CHANGED')
      expect(await readFile(path.join(root,'same.md'))).toEqual(replacement)
      expect(await readFile(path.join(root,'moved.md'))).toEqual(original)
    }
    expect((await readdir(root)).sort()).toEqual(['moved.md','nested','same.md'])
    expect(await readdir(path.join(root,'nested'))).toEqual([])
    expect((await call('GET','/library/recycle')).json().entries).toEqual([])
    // A client that sees and deliberately selects the new object may act, and
    // pre-existing integrations omitting the optional ID retain their contract.
    const selected=await op('copy','same.md','chosen.md',nextId)
    expect(selected.statusCode,selected.body).toBe(200)
    expect(await readFile(path.join(root,'chosen.md'))).toEqual(replacement)
    const legacy=await op('copy','moved.md','legacy.md')
    expect(legacy.statusCode,legacy.body).toBe(200)
    expect(await readFile(path.join(root,'legacy.md'))).toEqual(original)
    const movedReplacement=await op('move','same.md','nested/chosen.md',nextId)
    expect(movedReplacement.statusCode,movedReplacement.body).toBe(200)
    expect(movedReplacement.json().file.docId).toBe(nextId)
    const renamedReplacement=await op('rename','nested/chosen.md','nested/final.md',nextId)
    expect(renamedReplacement.statusCode,renamedReplacement.body).toBe(200)
    expect(renamedReplacement.json().file.docId).toBe(nextId)
    expect(await readFile(path.join(root,'nested/final.md'))).toEqual(replacement)
    const recycled=await op('trash','nested/final.md',undefined,nextId)
    expect(recycled.statusCode,recycled.body).toBe(200)
    await expect(readFile(path.join(root,'nested/final.md'))).rejects.toMatchObject({code:'ENOENT'})
    const entry=(await call('GET','/library/recycle')).json().entries[0]
    expect(entry.original).toBe('nested/final.md')
    const restored=await call('POST','/library/files',{action:'restore',root:'notes',token:entry.token})
    expect(restored.statusCode,restored.body).toBe(200)
    expect(await readFile(path.join(root,'nested/final.md'))).toEqual(replacement)
    expect((await catalog()).find(d=>d.path==='nested/final.md')!.docId).toBe(nextId)
    expect(await readFile(path.join(root,'moved.md'))).toEqual(original)
  } finally { await service?.close();expect(path.dirname(tmp)).toBe(parent);expect(path.basename(tmp)).toMatch(/^LocalMD-source-identity-/);await rm(tmp,{recursive:true,force:true,maxRetries:3}) }
})
