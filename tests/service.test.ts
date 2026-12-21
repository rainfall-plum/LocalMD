import { describe,test,expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import { loadConfig } from '../src/config.js'
import { createServer } from '../src/server.js'

describe('回环服务与权限控制',()=>{
  let dir:string, server:Awaited<ReturnType<typeof createServer>>, doc:string, readonlyDoc:string
  const headers:Record<string,string>={}
  const post=(url:string,payload:Record<string,unknown>,extra:Record<string,string>={})=>server.app.inject({url:'/api'+url,method:'POST',headers:{...headers,...extra},payload})
  const get=(url:string)=>server.app.inject({url:'/api'+url,method:'GET',headers})
  beforeAll(async()=>{
    dir=await mkdtemp(path.join(tmpdir(),'localmd-api-'))
    const cfg=loadConfig('localmd.example.yaml')
    cfg.roots.push({id:'fixture-readonly',path:path.join(dir,'fixture-readonly'),access:'read'})
    cfg.storage.stateDir=path.join(dir,'state')
    cfg.storage.imageDir=path.join(dir,'images')
    for(const root of cfg.roots){
      root.path=path.join(dir,root.id)
      await mkdir(root.path)
      await writeFile(path.join(root.path,'原件.md'),'# 初始内容')
    }
    server=await createServer(cfg)
    headers.host=new URL(server.origin).host
    headers.origin=server.origin
    expect((await get('/catalog')).statusCode).toBe(401)
    const ticket=server.ticket().split('#')[1]
    const login=await post('/session',{ticket})
    expect(login.statusCode).toBe(200)
    headers.cookie=String(login.headers['set-cookie']).split(';')[0]
    headers['x-csrf-token']=login.json().csrf
    expect((await post('/session',{ticket})).statusCode).toBe(401)
    const entries=(await get('/catalog')).json().docs
    doc='/docs/'+entries.find((f:any)=>f.access==='edit').docId
    readonlyDoc='/docs/'+entries.find((f:any)=>f.access==='read').docId
  })
  afterAll(async()=>{await server?.close();await rm(dir,{recursive:true,force:true,maxRetries:3})})
  test('拒绝跨站、错误 Host、无 CSRF 和只读写入',async()=>{
    const data={action:'acquire',tabId:'tab1'}
    for(const h of [{origin:'https://example.org'},{host:'invalid'},{'x-csrf-token':'invalid'}] as Record<string,string>[])
      expect((await post(doc+'/lease',data,h)).statusCode).toBe(403)
    expect((await post(readonlyDoc+'/lease',data)).statusCode).toBe(403)
    expect((await get(doc+'/images?path=..%2Foutside.png')).statusCode).toBe(403)
    expect((await post('/plantuml',{docId:doc.slice(6),source:'!include secret.txt'})).statusCode).toBe(422)
  })
  test('编辑权接管、图片去重、外改冲突、条件保存并恢复历史',async()=>{
    const a=(await post(doc+'/lease',{action:'acquire',tabId:'a'})).json()
    expect((await post(doc+'/lease',{action:'acquire',tabId:'b'})).statusCode).toBe(423)
    const b=(await post(doc+'/lease',{action:'takeover',tabId:'b'})).json()
    expect((await post(doc+'/lease',{action:'renew',tabId:'a',token:a.token})).statusCode).toBe(423)
    const png=await sharp({create:{width:10,height:10,channels:3,background:'#ff0000'}}).png().toBuffer()
    const upload=(token:string,bytes:Buffer)=>server.app.inject({url:'/api'+doc+'/images',method:'POST',headers:{...headers,'content-type':'application/octet-stream','x-lease-token':token},payload:bytes})
    expect((await upload(a.token,png)).statusCode).toBe(423)
    expect((await upload(b.token,Buffer.from('<svg/>'))).statusCode).toBe(422)
    const asset=(await upload(b.token,png)).json()
    expect(asset.path).toMatch(/\.png$/)
    expect((await upload(b.token,png)).json()).toEqual(asset)
    expect((await get(doc+'/images?path='+encodeURIComponent(asset.path))).rawPayload).toEqual(png)
    const file=path.join(dir,'notes','原件.md')
    const before=(await get(doc)).json()
    const save=(lease:object,baseRev:string)=>server.app.inject({method:'PUT',url:'/api'+doc+'/content',headers,payload:{...lease,baseRev,editSeq:1,branch:'b',requestId:crypto.randomUUID(),text:'本地修改'}})
    expect((await save(a,before.baseRev)).statusCode).toBe(423)
    await writeFile(file,'外部修改')
    expect((await save(b,before.baseRev)).statusCode).toBe(409)
    expect(await readFile(file,'utf8')).toEqual('外部修改')
    const saved=await save(b,(await get(doc)).json().baseRev)
    expect(saved.statusCode).toBe(200)
    const [old]=(await get(doc+'/history')).json()
    const restored=await post(doc+'/restore',{...b,baseRev:saved.json().baseRev,branch:'b',requestId:crypto.randomUUID(),editSeq:2,version:old.version})
    expect(restored.statusCode).toBe(200)
    expect(await readFile(file,'utf8')).toBe('外部修改')
  },20000)
  test('validates an image read once without changing content or archival behavior',async()=>{
    const png=await sharp({create:{width:8,height:8,channels:3,background:'#336699'}}).png().toBuffer()
    await writeFile(path.join(dir,'notes','example.png'),png)
    const decode=vi.spyOn(sharp.prototype,'toBuffer')
    try {
      for(let i=0;i<2;i++){
        decode.mockClear()
        const response=await get(doc+'/images?path=example.png')
        expect(response.statusCode).toBe(200)
        expect(response.headers['content-type']).toBe('image/png')
        expect(response.headers['x-localmd-asset']).toBeTruthy()
        expect(response.rawPayload).toEqual(png)
        expect(decode).toHaveBeenCalledTimes(1)
      }
    } finally { decode.mockRestore() }
  })
})
