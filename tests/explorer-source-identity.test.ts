import { expect, test } from 'vitest'
import { mkdtemp, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createServer } from '../src/server.js'
import type { Config } from '../src/config.js'
import { parse } from 'yaml'

// Isolated real API path/identity validation. Linux reaches SYSTEM only
// after checks, so no Windows native foreground claims can be made here.
test.skipIf(process.platform==='win32')('validated reveal refuses stale physical folders and files before reaching the platform-specific shell', async()=>{
 const tmp=await mkdtemp(path.join(await realpath(os.tmpdir()),'localmd-explorer-source-'))
 let server:Awaited<ReturnType<typeof createServer>>|undefined
 try {
  const notes=path.join(tmp,'notes')
  await mkdir(path.join(notes,'Folder'),{recursive:true})
  await writeFile(path.join(notes,'File.md'),'# old\n')
  await writeFile(path.join(notes,'Folder','Child.md'),'# child\n')
  const cfg=parse(await readFile('localmd.example.yaml','utf8')) as Config
  cfg.roots=[{id:'qa',path:notes,access:'edit'}];cfg.storage.stateDir=path.join(tmp,'state');cfg.storage.imageDir=path.join(tmp,'images')
  cfg.lan!.sharesFile=path.join(tmp,'shares.yaml');cfg.plantuml.enabled=false;cfg.scan.settleMs=5000
  server=await createServer(cfg)
  const host=new URL(server.origin).host,origin=server.origin
  const session=await server.app.inject({url:'/api/session',method:'POST',headers:{host,origin},payload:{ticket:server.ticket().split('#')[1]}})
  expect(session.statusCode).toBe(200)
  const headers={host,origin,cookie:String(session.headers['set-cookie']).split(';')[0],'x-csrf-token':session.json().csrf}
  const catalog=async()=> (await server!.app.inject({url:'/api/catalog',headers})).json()
  const reveal=(payload:object)=>server!.app.inject({url:'/api/library/files',method:'POST',headers,payload:{action:'reveal',root:'qa',...payload}})
  const tree=await catalog(),oldFileId=tree.docs.find((d:{path:string})=>d.path==='File.md').docId,oldFolderId=tree.folders.find((d:{path:string})=>d.path==='Folder').folderId
  expect((await reveal({source:'File.md',expectedDocId:oldFileId})).json().code).toBe('SYSTEM')
  await rename(path.join(notes,'File.md'),path.join(notes,'Moved.md'))
  await writeFile(path.join(notes,'File.md'),'# different physical file\n')
  // Before a watcher updates catalog, the native stat still sees actual
  // current identity. Neither a matching old path nor ID authorizes reuse.
  const staleFile=await reveal({source:'File.md',expectedDocId:oldFileId})
  expect(staleFile.statusCode,staleFile.body).toBe(409);expect(staleFile.json().code).toBe('SOURCE_CHANGED')
  // Fresh witnessed targets must make it through identity validation.
  expect((await reveal({source:'Folder',expectedFolderId:oldFolderId})).json().code).toBe('SYSTEM')
  await rename(path.join(notes,'Folder'),path.join(notes,'Moved'))
  await mkdir(path.join(notes,'Folder'));await writeFile(path.join(notes,'Folder','Replacement.md'),'# replacement\n')
  const staleFolder=await reveal({source:'Folder',expectedFolderId:oldFolderId})
  expect(staleFolder.statusCode,staleFolder.body).toBe(409);expect(staleFolder.json().code).toBe('SOURCE_CHANGED')
  // Older callers omitting the optional folder witness still get the
  // historical path-based route. Invalid mixed witnesses must fail early.
  expect((await reveal({source:'Folder'})).json().code).toBe('SYSTEM')
  expect((await reveal({source:'Folder',expectedFolderId:oldFolderId,expectedDocId:oldFileId})).statusCode).toBe(400)
 } finally{await server?.close();await rm(tmp,{recursive:true,force:true,maxRetries:3})}
})
