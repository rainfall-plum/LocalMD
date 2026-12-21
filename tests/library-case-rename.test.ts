import { mkdtemp, mkdir, readFile, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test, expect } from 'vitest'
import { loadConfig } from '../src/config'
import { createServer } from '../src/server'

test.skipIf(process.platform !== 'win32')('Windows case-only file and folder renames preserve identity and content', async()=>{
  const parent=await realpath(tmpdir()), tmp=await mkdtemp(path.join(parent,'LocalMD-case-rename-'))
  const root=path.join(tmp,'notes')
  let service:Awaited<ReturnType<typeof createServer>>|undefined
  try {
    const initial='# Original\r\n'
    await mkdir(path.join(root,'Work'),{recursive:true})
    await writeFile(path.join(root,'Original.md'),initial)
    await writeFile(path.join(root,'Work','Other.md'),'# Unchanged\n')
    await writeFile(path.join(root,'blocked.md'),'# Exclusion rule\n')
    await writeFile(path.join(root,'collision.md'),'# Distinct destination\n')
    const config=loadConfig('localmd.example.yaml')
    config.roots=[{id:'notes',path:root,access:'edit'}]
    config.scan.excludeFiles=[{match:'exact',value:'Blocked.md',caseSensitive:true}]
    Object.assign(config.storage,{stateDir:path.join(tmp,'state'),imageDir:path.join(tmp,'images')})
    config.lan!.sharesFile=path.join(tmp,'shares.yaml')

    const methodHeaders:Record<string,string>={}
    const api=(method:'GET'|'POST'|'PUT',url:string,payload?:object)=>
      service!.app.inject({method,url:'/api'+url,headers:methodHeaders,payload})
    const setup=async()=>{
      service=await createServer(config)
      for(const key of Object.keys(methodHeaders))delete methodHeaders[key]
      Object.assign(methodHeaders,{host:new URL(service.origin).host,origin:service.origin})
      const sess=await api('POST','/session',{ticket:service.ticket().split('#')[1]})
      expect(sess.statusCode,sess.body).toBe(200)
      methodHeaders.cookie=String(sess.headers['set-cookie']).split(';')[0]!
      methodHeaders['x-csrf-token']=sess.json().csrf
    }
    await setup()
    const op=(action:string,source:string,target:string)=>api('POST','/library/files',{action,root:'notes',source,target})
    const catalog=async()=> (await api('GET','/catalog')).json().docs as Array<{path:string,docId:string}>
    const first=await catalog()
    const byPath=(p:string)=>first.find(d=>d.path===p)!.docId
    const id=byPath('Original.md'), other=byPath('Work/Other.md'), ep='/docs/'+id
    const head=(await api('GET',ep)).json()
    const lease=(await api('POST',ep+'/lease',{action:'acquire',tabId:'case-test'})).json()
    const saved=await api('PUT',ep+'/content',{
      token:lease.token,epoch:lease.epoch,requestId:'case-save',branch:'test',editSeq:1,baseRev:head.baseRev,text:'# Saved edit\n'
    })
    expect(saved.statusCode,saved.body).toBe(200)
    await api('POST',ep+'/lease',{action:'release',tabId:'case-test',token:lease.token})
    // Establish a preexisting journal alias and then keep a distinct, unsaved draft.
    const moved=await op('move','Original.md','Work/Visible.md')
    expect(moved.json().file?.docId,moved.body).toBe(id)
    const draft=await api('PUT',ep+'/drafts/test',{editSeq:2,baseRev:saved.json().baseRev,baseText:'# Saved edit\n',text:'# Still a draft\n'})
    expect(draft.json().saved,draft.body).toBe(true)
    const history=(await api('GET',ep+'/history')).json()
    expect(history).toHaveLength(1)

    const copied=await op('copy','Work/Visible.md','Work/visible.md')
    expect(copied.statusCode,copied.body).toBe(409)
    expect(copied.json().code).toBe('EXISTS')
    const occupied=(await api('POST',ep+'/lease',{action:'acquire',tabId:'case-test'})).json()
    for(const [from,to] of [['Work/Visible.md','Work/visible.md'],['Work','work']]){
      const denied=await op('rename',from!,to!)
      expect(denied.statusCode,denied.body).toBe(409)
      expect(denied.json().code).toBe('BUSY')
    }
    await api('POST',ep+'/lease',{action:'release',tabId:'case-test',token:occupied.token})
    const renamed=await op('rename','Work/Visible.md','Work/visible.md')
    expect(renamed.statusCode,renamed.body).toBe(200)
    expect(renamed.json().file?.docId,renamed.body).toBe(id)
    expect((await readdir(path.join(root,'Work'))).sort()).toEqual(['Other.md','visible.md'])
    expect(await readFile(path.join(root,'Work','visible.md'),'utf8')).toBe('# Saved edit\r\n')

    const caseMove=await op('move','Work/visible.md','Work/VISIBLE.md')
    expect(caseMove.statusCode,caseMove.body).toBe(200)
    expect(caseMove.json().file?.docId,caseMove.body).toBe(id)
    expect((await readdir(path.join(root,'Work'))).sort()).toEqual(['Other.md','VISIBLE.md'])

    const unmanaged=path.join(root,'Work','existing.txt')
    await writeFile(unmanaged,'keep this')
    const denied=await op('rename','Work','work')
    expect(denied.statusCode,denied.body).toBe(409)
    expect(denied.json().code).toBe('OTHER_FILES')
    expect(await readFile(unmanaged,'utf8')).toBe('keep this')
    await unlink(unmanaged)
    const folder=await op('rename','Work','work')
    expect(folder.statusCode,folder.body).toBe(200)
    expect(await readdir(root)).toContain('work')
    expect(await readdir(root)).not.toContain('Work')
    expect(await catalog()).toEqual(expect.arrayContaining([
      expect.objectContaining({path:'work/VISIBLE.md',docId:id}),
      expect.objectContaining({path:'work/Other.md',docId:other})
    ]))
    expect(await readFile(path.join(root,'work','Other.md'),'utf8')).toBe('# Unchanged\n')
    const noOverwrite=await op('rename','work/VISIBLE.md','collision.md')
    expect(noOverwrite.statusCode,noOverwrite.body).toBe(409)
    expect(noOverwrite.json().code).toBe('EXISTS')
    expect(await readFile(path.join(root,'collision.md'),'utf8')).toBe('# Distinct destination\n')
    const excluded=await op('rename','blocked.md','Blocked.md')
    expect(excluded.statusCode,excluded.body).toBe(403)
    expect(excluded.json().code).toBe('EXCLUDED')
    expect(await readdir(root)).toContain('blocked.md')
    expect(await readdir(root)).not.toContain('Blocked.md')

    await service!.close()
    service=undefined
    await setup()
    expect(await catalog()).toEqual(expect.arrayContaining([
      expect.objectContaining({path:'work/VISIBLE.md',docId:id}),
      expect.objectContaining({path:'work/Other.md',docId:other})
    ]))
    const reopened=(await api('GET',ep)).json()
    expect(reopened.text).toBe('# Saved edit\n')
    expect(reopened.drafts).toEqual(expect.arrayContaining([expect.objectContaining({branch:'test',text:'# Still a draft\n'})]))
    expect((await api('GET',ep+'/history')).json()).toEqual(history)
    expect((await api('GET',ep+'/history/'+history[0].version)).json().text).toBe('# Original\n')
  } finally {
    await service?.close()
    const resolved=await realpath(tmp)
    if(path.dirname(resolved).toLowerCase()!==parent.toLowerCase()||!path.basename(resolved).startsWith('LocalMD-case-rename-'))throw Error('Unexpected test fixture path')
    await rm(resolved,{recursive:true,force:true,maxRetries:3})
  }
},30000)
