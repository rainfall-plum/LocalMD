import { mkdtemp, mkdir, readFile, rm, writeFile, utimes, rename, unlink, chmod, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, expect, vi } from 'vitest'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'
import { Storage } from '../src/storage'

test('library ordering, draft versions, scoped validators, moves, history and recycle',async()=>{
  const tmp=await mkdtemp(path.join(tmpdir(),'LocalMD-idle-')), root=path.join(tmp,'notes')
  let app:Awaited<ReturnType<typeof createServer>>|undefined

  try {
    await mkdir(root)
    const blockedLogs=path.join(tmp,'logs-not-a-directory'); await writeFile(blockedLogs,'not a directory')
    const cfg=loadConfig('localmd.example.yaml'), input='x'.repeat(256*1024), changed='y'.repeat(input.length)
    cfg.roots=[{id:'notes',path:root,access:'edit'}]
    Object.assign(cfg.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
    Object.assign(cfg.scan,{openCheckSeconds:1,settleMs:120})
    const files=Array.from({length:8},(_,i)=>path.join(root,i+'.md'))
    for(const f of files) await writeFile(f,input)
    cfg.lan!.sharesFile=path.join(tmp,'shares.yaml')
    app=await createServer(cfg,undefined,blockedLogs)
    const headers:Record<string,string>={host:new URL(app.origin).host,origin:app.origin}
    const call=(url:string,method:'GET'|'PUT'|'POST'|'DELETE'='GET',payload?:object,etag?:string)=>
      app!.app.inject({method,url:'/api'+url,headers:{...headers,...(etag?{'if-none-match':etag}:{})},payload})
    expect((await call('/library/recycle')).statusCode).toBe(401)
    const sess=await call('/session','POST',{ticket:app.ticket().split('#')[1]})
    headers.cookie=String(sess.headers['set-cookie']).split(';')[0]!
    headers['x-csrf-token']=sess.json().csrf
    const items=(await call('/catalog')).json().docs
    const a=items[0],b=items[1], endpoint='/docs/'+a.docId
    const snap=await call(endpoint)
    const draft={editSeq:5,text:'new',baseText:input,baseRev:snap.json().baseRev}
    const url=endpoint+'/drafts/test'
    expect((await call(url,'PUT',draft)).json().status).toBe('updated')
    expect((await call(url,'PUT',draft)).json().status).toBe('unchanged')
    expect((await call(url,'PUT',{...draft,text:'conflicting'})).json().saved).toBe(false)
    expect((await call(url,'DELETE',{editSeq:4,exact:true})).statusCode).toBe(409)
    expect((await call(url,'DELETE',{editSeq:5,exact:true})).statusCode).toBe(200)
    expect((await call(url,'PUT',{...draft,editSeq:4})).json().status).toBe('stale')
    const before=await call(endpoint)
    expect(before.json().drafts).toEqual([])
    await call('/docs/'+b.docId+'/drafts/test','PUT',draft)
    expect((await call(endpoint,'GET',undefined,String(before.headers.etag))).statusCode).toBe(304)
    await writeFile(files[0]!, '一\n中文关键字\n三')
    const search=(q:string,regex=false)=>call('/library/search','POST',{q,regex,prefix:'notes',whole:false,caseSensitive:false})
    for(const regex of [false,false,true]){
      const result=await search(regex?'中.关键字':'中文关键字',regex)
      expect(result.json().hits,result.body).toEqual([expect.objectContaining({line:2})])
    }
    await writeFile(files[0]!,input)
    expect((await search('中文关键字')).json().hits).toEqual([])
    const prefs={order:{roots:['d:notes']},pinned:null,pinnedAt:0,favorites:[],tabs:[],revision:0}
    expect((await call('/library/settings','PUT',prefs)).json().revision).toBe(1)
    expect((await call('/library/settings','PUT',prefs)).statusCode).toBe(409)
    const op=(action:string,target:string,source?:string,token?:string)=>call('/library/files','POST',{action,root:'notes',source,target,token})
    expect((await op('create','../escape.md')).statusCode).toBe(400)
    expect((await op('create',a.path)).statusCode).toBe(409)
    expect((await op('folder','work')).statusCode).toBe(200)
    const lease=(await call(endpoint+'/lease','POST',{action:'acquire',tabId:'owner'})).json()
    expect((await op('move','work/dest.md',a.path)).statusCode).toBe(409)
    const saved=await call(endpoint+'/content','PUT',{...lease,requestId:'save',branch:'editor',editSeq:9,text:'new text',baseRev:snap.json().baseRev})
    expect(saved.statusCode).toBe(200)
    await call(endpoint+'/lease','POST',{action:'release',tabId:'owner',token:lease.token})
    const moved=await op('move','work/dest.md',a.path)
    expect(moved.json().file?.docId,moved.body).toBe(a.docId)
    expect((await call(endpoint+'/history')).json().length).toBe(1)
    expect((await op('rename','renamed','work')).statusCode).toBe(200)
    expect((await op('trash','','renamed/dest.md')).statusCode).toBe(200)
    expect((await op('create','renamed/dest.md')).statusCode).toBe(409)
    const imageBackup=path.join(tmp,'kept-test-images')
    await mkdir(cfg.storage.imageDir,{recursive:true})
    await rename(cfg.storage.imageDir,imageBackup)
    await writeFile(cfg.storage.imageDir,'not a directory')
    const usage=await call('/library/usage')
    expect(usage.statusCode).toBe(200)
    expect(usage.json()).toMatchObject({logs:null,images:null,canOpenLogs:false,recycleCount:1})
    expect((await call('/library/logs','POST')).statusCode).toBe(403)
    const audit=await call('/library/audit')
    expect(audit.statusCode).toBe(200)
    expect(audit.json()).toMatchObject({unreadable:[],candidates:null})
    await unlink(cfg.storage.imageDir)
    await rename(imageBackup,cfg.storage.imageDir)
    const recycle=await call('/library/recycle')
    expect(recycle.statusCode).toBe(200)
    const rec=recycle.json().entries[0]
    expect((await op('restore','',undefined,rec.token)).json().file.docId).toBe(a.docId)
    expect((await op('move',a.path,'renamed/dest.md')).json().file.docId).toBe(a.docId)
    expect((await op('move','renamed/dest.md',a.path)).json().file.docId).toBe(a.docId)
    expect(await readFile(path.join(root,'renamed/dest.md'),'utf8')).toBe('new text')
    await app.close()
    app=await createServer(cfg,undefined,blockedLogs)
    const ticket=await call('/session','POST',{ticket:app.ticket().split('#')[1]})
    headers.cookie=String(ticket.headers['set-cookie']).split(';')[0]!
    expect((await call(endpoint)).json().text).toBe('new text')
    expect((await call('/library/settings')).json().value.order).toEqual(prefs.order)
  }finally{
    await app?.close()
    await rm(tmp,{recursive:true,force:true,maxRetries:3})
  }
},25000)
