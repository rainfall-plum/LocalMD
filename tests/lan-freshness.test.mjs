import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { stringify } from 'yaml'
import { loadConfig } from '../src/config'
import { LanPolicy } from '../src/lan-policy'
import { createVisitorRoutes } from '../src/lan-server'
import { Storage } from '../src/storage'

const io=vi.hoisted(()=>({markdownFile:'',bodyOpens:0}))
vi.mock('node:fs/promises',async original=>{
  const fs=await original()
  return {...fs,open:(filename,...args)=>{
    if(filename===io.markdownFile)io.bodyOpens++
    return fs.open(filename,...args)
  }}
})
let dir, docs, files, server, policy, catalogRows, policyFile, file, id
const reference=(path)=>({root:'fixture',path})
const rule=(files=[],enabled=true)=>({version:1,enabled,files:files.map(reference),folders:[],excludeFiles:[]})
async function install(value){
  await writeFile(policyFile+'.new',typeof value==='string'?value:stringify(value))
  await rename(policyFile+'.new',policyFile)
}
const get=(url,etag)=>server.inject({url,headers:etag?{'If-None-Match':etag}:{}})
const catalog=(etag)=>get('/api/visitor/catalog',etag)
const body=(id,etag)=>get('/api/visitor/docs/'+id,etag)
const note='# Published disk content\n\n'+('abcdefghij'.repeat(100)+'\n').repeat(2000)

beforeAll(async()=>{
  dir=await mkdtemp(path.join(os.tmpdir(),'LocalMD-lan-freshness-'))
  docs=path.join(dir,'docs');const web=path.join(dir,'web')
  await mkdir(docs);await mkdir(web)
  file=path.join(docs,'long.md');io.markdownFile=file
  await writeFile(file,note)
  await writeFile(path.join(docs,'second.md'),'# Another eligible file')
  await writeFile(path.join(web,'visitor.html'),'<!doctype html><title>Freshness fixture</title>')
  await writeFile(path.join(web,'editor.sha256'),'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')
  policyFile=path.join(dir,'shares.yaml');policy=new LanPolicy(policyFile)
  await install(rule(['long.md']))
  const cfg=loadConfig('localmd.example.yaml')
  cfg.roots=[{id:'fixture',path:docs,access:'edit'}]; cfg.storage={...cfg.storage,stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')}
  files=new Storage(cfg);await files.start()
  catalogRows=vi.spyOn(files,'publishedEntries')
  server=await createVisitorRoutes({files,policy,web})
  id=files.catalog().docs.find(d=>d.path==='long.md').docId
})
afterAll(async()=>{
  await server?.close();await files?.close()
  if(dir&&path.dirname(path.resolve(dir))===path.resolve(os.tmpdir())&&path.basename(dir).startsWith('LocalMD-lan-freshness-'))
    await rm(dir,{recursive:true,force:true})
})

test('unchanged large Markdown sends no body and does not open the Markdown on six warm revalidations',async()=>{
  const first=await body(id)
  expect(first.statusCode).toBe(200)
  expect(first.json().text.length).toBe(note.length)
  expect(first.json().revision).toMatch(/^[a-f0-9]{64}$/)
  expect(first.headers.etag).toBe('"'+first.json().revision+'"')
  const initial=io.bodyOpens
  expect(initial).toBeGreaterThanOrEqual(1)
  for(let i=0;i<6;i++){
    const same=await body(id,first.headers.etag)
    expect(same.statusCode).toBe(304)
    expect(same.headers.etag).toBe(first.headers.etag)
    expect(same.body).toBe('')
    expect(same.headers['cache-control']).toBe('no-store')
  }
  expect(io.bodyOpens-initial).toBe(0)
  const previous=await stat(file)
  await writeFile(file,note.replace('Published','Published'.toUpperCase()))
  await utimes(file,previous.atime,previous.mtime)
  const modified=await body(id,first.headers.etag)
  expect(modified.statusCode).toBe(200)
  expect(modified.json().text).toContain('# PUBLISHED')
  expect(modified.headers.etag).not.toBe(first.headers.etag)
})
test('manual YAML edits change directory membership immediately and a malformed/disabled list never serves a cached response',async()=>{
  const before=await catalog()
  expect(before.json().docs.map(d=>d.path)).toEqual(['long.md'])
  const beforeCount=catalogRows.mock.calls.length
  for(let i=0;i<8;i++){
    const noChange=await catalog(before.headers.etag)
    expect(noChange.statusCode).toBe(304)
    expect(noChange.body).toBe('')
  }
  expect(catalogRows.mock.calls.length).toBe(beforeCount)
  const previousBody=await body(id)
  await install(rule(['second.md']))
  const change=await catalog(before.headers.etag)
  expect(change.statusCode).toBe(200)
  expect(change.json().docs.map(d=>d.path)).toEqual(['second.md'])
  expect((await body(id,previousBody.headers.etag)).statusCode).toBe(404)
  await install('version: 1\nenabled: true\n')
  expect((await catalog(change.headers.etag)).statusCode).not.toBe(304)
  await install(rule(['long.md'],false))
  expect((await body(id,previousBody.headers.etag)).statusCode).toBe(404)
  await install(rule(['long.md']))
  expect((await catalog()).json().docs.map(d=>d.path)).toEqual(['long.md'])
})
test('manual withdrawal while a request is in progress wins over a warm validator',async()=>{
  const shown=await body(id)
  expect(shown.statusCode).toBe(200)
  const check=files.confirmPublished.bind(files)
  const hook=vi.spyOn(files,'confirmPublished').mockImplementationOnce(async(...args)=>{
    const result=await check(...args)
    await install(rule(['second.md']))
    return result
  })
  try{
    const withdrawn=await body(id,shown.headers.etag)
    expect(withdrawn.statusCode).toBe(404)
    expect(withdrawn.headers.etag).toBeUndefined()
    expect(withdrawn.body).not.toContain('# PUBLISHED')
  }finally{hook.mockRestore();await install(rule(['long.md']))}
})
test('an already-open link cannot get a 304 after the host deletes its file',async()=>{
  const currentlyOpen=await body(id), tree=await catalog()
  expect(currentlyOpen.statusCode).toBe(200)
  expect(tree.json().docs[0].id).toBe(id)
  await unlink(file)
  const staleLink=await body(id,currentlyOpen.headers.etag)
  expect(staleLink.statusCode).toBe(404)
  expect(staleLink.headers.etag).toBeUndefined()
  expect(staleLink.body).not.toContain('# PUBLISHED')
  const deadline=Date.now()+5000
  while(Date.now()<deadline){
    const next=await catalog(tree.headers.etag)
    if(next.statusCode===200){expect(next.json()).toEqual({roots:[],docs:[]});return}
    await new Promise(r=>setTimeout(r,40))
  }
  throw Error('Directory watcher did not remove the deleted document')
})
