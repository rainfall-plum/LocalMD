import { test, expect } from 'vitest'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'
import { renameTreeOrder } from '../src/storage/renamed-tree'

test('migrates only inspected folder rows and groups; real source ranks win collisions',()=>{
  const paths = new Map([['notes/Old','notes/New'],['notes/Old/sub','notes/New/sub'],['notes/Old/natural','notes/New/natural']])
  const before={
    'in:notes':['d:notes/New','f:x','d:notes/Old','d:notes/Older'],
    'in:notes/Old':['d:notes/Old/sub','f:stable'],
    'in:notes/Old/sub':[],
    'in:notes/New':['stale'], 'in:notes/New/sub':['stale'], 'in:notes/New/natural':['stale'],
    'in:notes/New/unrelated':['untouched'], 'in:notes/Older':['f:a'], 'in:other/Old':['f:b']
  }
  const snapshot=structuredClone(before)
  const result=renameTreeOrder(before,paths)
  expect(result).toEqual({
    'in:notes':['f:x','d:notes/New','d:notes/Older'],
    'in:notes/New':['d:notes/New/sub','f:stable'], 'in:notes/New/sub':[],
    'in:notes/New/unrelated':['untouched'], 'in:notes/Older':['f:a'], 'in:other/Old':['f:b']
  })
  expect(before).toEqual(snapshot)
  const remote={'in:other':['d:other/Old'],'in:notes/Older':['f:stable']}
  expect(renameTreeOrder(remote,paths)).toBe(remote)
  expect(renameTreeOrder({'in:notes':['d:notes/New','f:x']},paths)).toEqual({'in:notes':['f:x']})
})

test('directory rename persists live and pinned order atomically with document identities',async()=>{
  const base=await realpath(tmpdir()),tmp=await mkdtemp(path.join(base,'LocalMD-rename-order-'))
  const root=path.join(tmp,'notes'), other=path.join(tmp,'other'), dbPath=path.join(tmp,'state','state.sqlite')
  let service: Awaited<ReturnType<typeof createServer>> | undefined
  const headers:Record<string,string>={}
  const api=(method:'GET'|'POST'|'PUT',url:string,payload?:object)=>
    service!.app.inject({method,url:'/api'+url,headers,payload})
  const settings=async()=>(await api('GET','/library/settings')).json().value
  const rename=(source:string,target:string)=>api('POST','/library/files',{action:'rename',root:'notes',source,target})
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'notes',path:root,access:'edit'},{id:'other',path:other,access:'edit'}]
  Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
  cfg.lan!.sharesFile=path.join(tmp,'shares.yaml')
  const start=async()=>{
    service=await createServer(cfg)
    for(const k of Object.keys(headers))delete headers[k]
    Object.assign(headers,{host:new URL(service.origin).host,origin:service.origin})
    const login=await api('POST','/session',{ticket:service.ticket().split('#')[1]})
    expect(login.statusCode,login.body).toBe(200)
    headers.cookie=String(login.headers['set-cookie']).split(';')[0]!
    headers['x-csrf-token']=login.json().csrf
  }
  const content=Buffer.from('\uFEFF# 文档\r\n\r\n末尾\r\n','utf8')
  try {
    for(const dir of ['Old/sub','Old/natural','Taken','Empty','Free']) await mkdir(path.join(root,dir),{recursive:true})
    await mkdir(path.join(other,'Old'),{recursive:true})
    await writeFile(path.join(root,'Old','sub','doc.md'),content)
    await writeFile(path.join(other,'Old','outside.md'),'untouched')
    await start()
    const catalog=async()=>(await api('GET','/catalog')).json().docs as Array<{rootId:string,path:string,docId:string}>
    const id=(await catalog()).find(d=>d.rootId==='notes')!.docId, doc='/docs/'+id
    const initial={revision:0,pinnedAt:1234,favorites:[id],tabs:[id],
      order:{'in:notes':['d:notes/New','f:x','d:notes/Old'],'in:notes/Old':['d:notes/Old/sub'],'in:notes/Old/sub':['f:'+id],
        'in:notes/New':['stale'],'in:other/Old':['f:z'],'in:notes/Older':['f:a']},
      pinned:{'in:notes/Old':[],'in:notes/Old/sub':['f:'+id],'in:notes/New/natural':['stale']}}
    const set=await api('PUT','/library/settings',initial)
    expect(set.statusCode,set.body).toBe(200)
    const before=await settings()
    const denied=await rename('Old','Taken')
    expect(denied.json().code).toBe('EXISTS')
    const lease=(await api('POST',doc+'/lease',{action:'acquire',tabId:'qa-rename-order'})).json()
    expect((await rename('Old','New')).json().code).toBe('BUSY')
    await api('POST',doc+'/lease',{action:'release',tabId:'qa-rename-order',token:lease.token})
    expect(await settings()).toEqual(before)
    // Inject a DB refusal only inside the temporary database. Even though the
    // aliases were written first, neither aliases nor ranks may survive rollback.
    const disk=new DatabaseSync(dbPath)
    try {
      const aliases=()=>disk.prepare('SELECT * FROM document_aliases ORDER BY pathKey').all()
      const initialAliases=aliases()
      disk.exec("CREATE TRIGGER test_refusal BEFORE UPDATE ON library_settings BEGIN SELECT RAISE(ABORT,'simulated failure'); END")
      const failed=await rename('Old','New')
      expect(failed.statusCode).toBeGreaterThanOrEqual(400)
      expect(aliases()).toEqual(initialAliases)
      expect(await settings()).toEqual(before)
      expect(await readdir(root)).toContain('Old')
      expect(await readdir(root)).not.toContain('New')
      expect(await readFile(path.join(root,'Old','sub','doc.md'))).toEqual(content)
      disk.exec('DROP TRIGGER test_refusal')
    } finally {disk.close()}
    const success=await rename('Old','New')
    expect(success.statusCode,success.body).toBe(200)
    const expected={revision:2,pinnedAt:1234,favorites:[id],tabs:[id],
      order:{'in:notes':['f:x','d:notes/New'],'in:notes/New':['d:notes/New/sub'],'in:notes/New/sub':['f:'+id],
        'in:other/Old':['f:z'],'in:notes/Older':['f:a']},
      pinned:{'in:notes/New':[],'in:notes/New/sub':['f:'+id]}}
    expect(await settings()).toEqual(expected)
    const stale=await api('PUT','/library/settings',before)
    expect(stale.statusCode).toBe(409)
    expect(stale.json().code).toBe('STALE_PREFS')
    await service!.close();service=undefined
    await start()
    expect(await settings()).toEqual(expected)
    expect((await catalog()).find(d=>d.path==='New/sub/doc.md')?.docId).toBe(id)
    expect(await readFile(path.join(root,'New','sub','doc.md'))).toEqual(content)
    expect(await readFile(path.join(other,'Old','outside.md'),'utf8')).toBe('untouched')
    // Case-only may have no alias pairs on Windows; empty directories never do.
    const changed=await rename('New','NEW')
    expect(changed.statusCode,changed.body).toBe(200)
    expect(await readdir(root)).toContain('NEW')
    expect((await catalog()).find(d=>d.path==='NEW/sub/doc.md')?.docId).toBe(id)
    expect((await settings()).pinned['in:notes/NEW']).toEqual([])
    const prepared=await api('PUT','/library/settings',{...expected,revision:3,pinned:null,order:{'in:notes/Empty':[]}})
    expect(prepared.statusCode,prepared.body).toBe(200)
    expect((await rename('Empty','RenamedEmpty')).statusCode).toBe(200)
    expect(await settings()).toEqual({...expected,revision:5,pinned:null,order:{'in:notes/RenamedEmpty':[]}})
    expect((await rename('Free','StillFree')).statusCode).toBe(200)
    expect((await settings()).revision).toBe(5)
  } finally {
    await service?.close()
    const resolved=await realpath(tmp)
    if(path.dirname(resolved).toLowerCase()!==base.toLowerCase()||!path.basename(resolved).startsWith('LocalMD-rename-order-'))throw Error('Unexpected test fixture path')
    await rm(resolved,{recursive:true,force:true,maxRetries:4})
  }
},40000)
