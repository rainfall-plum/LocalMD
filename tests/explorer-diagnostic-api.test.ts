import { expect, test, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from '../src/server.js'
import { loadConfig } from '../src/config.js'
import type { DiagnosticEvent, DiagnosticFields, DiagnosticLog } from '../src/logging.js'

const fixture = vi.hoisted(() => ({ code: 0, calls: [] as string[][] }))
// Stub only this test's Windows helper invocation. No desktop window or
// program is launched. Real Fastify routes and synthetic NTFS paths are used.
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn(_file: string, args: string[]) {
      if (!args.includes('-Mode') || !args.some(x => x.endsWith('reveal-in-explorer.ps1')))
        throw Error('unexpected child launch in fixture')
      fixture.calls.push(args)
      const child = Object.assign(new EventEmitter(), {stdout:new PassThrough(),stdin:new PassThrough()})
      if(args.includes('-ConfirmVisual')) {
        child.stdin.once('data',(line:Buffer)=>queueMicrotask(()=>child.emit('exit',line.toString()==='YES\n'?10:17)))
        queueMicrotask(()=>child.stdout.write('CHECK\n'))
      } else queueMicrotask(() => child.emit('exit',fixture.code))
      return child
    },
  }
})

test.skipIf(process.platform !== 'win32')('reveal routes keep success strict and log only stage-specific failures', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),'localmd-explorer-receipt-'))
  let server: Awaited<ReturnType<typeof createServer>> | undefined
  const events: Array<{event:DiagnosticEvent;fields?:DiagnosticFields}> = []
  const log: DiagnosticLog = {record(event,fields){events.push({event,fields})},close:async()=>{}}
  try {
    const notes=path.join(root,'notes')
    await mkdir(notes)
    const body='# Synthetic note'
    const name='PRIVATE-NOTE.md', target=path.join(notes,name)
    await writeFile(target,body)
    const cfg=loadConfig('localmd.example.yaml')
    cfg.roots=[{id:'test',path:notes,access:'edit'}]
    cfg.storage.stateDir=path.join(root,'state');cfg.storage.imageDir=path.join(root,'images')
    cfg.lan!.sharesFile=path.join(root,'shares.yaml');cfg.plantuml.enabled=false
    server=await createServer(cfg,log)
    const host=new URL(server.origin).host,origin=server.origin
    const session=await server.app.inject({url:'/api/session',method:'POST',headers:{host,origin},payload:{ticket:server.ticket().split('#')[1]}})
    expect(session.statusCode).toBe(200)
    const cookie=String(session.headers['set-cookie']).split(';')[0]
    const headers={host,origin,cookie,'x-csrf-token':session.json().csrf}
    const catalog=await server.app.inject({url:'/api/catalog',headers})
    const docId=catalog.json().docs[0].docId
    const reveal=(select:boolean)=>server!.app.inject({url:'/api/library/files',method:'POST',headers,payload:{
      action:'reveal',root:'test',source:select?name:'',...(select?{expectedDocId:docId}:{})
    }})

    for(const [code,expected] of [[0,true],[10,false]] as const){
      fixture.code=code
      const reply=await reveal(true)
      expect(reply.statusCode).toBe(200)
      expect(reply.json()).toEqual({opened:true,shown:true,foreground:expected})
    }
    expect(events).toHaveLength(0)
    for(const [code,reason]of [[11,'presentation-not-confirmed'],[15,'initial-not-browser'],
      [16,'initial-intent-unverified'],[17,'later-input-changed'],[18,'later-foreground-changed']] as const){
      fixture.code=code
      const reply=await reveal(true)
      expect(reply.statusCode).toBe(409)
      expect(reply.json()).toMatchObject({code:'EXPLORER_BACKGROUND'})
      expect(reply.json().message).toMatch(/^已选中目标文档/)
      expect(reply.json()).not.toHaveProperty('opened')
      expect(events.at(-1)).toEqual({event:'explorer.reveal-failed',fields:{status:409,reason}})
    }
    fixture.code=16
    const folder=await reveal(false)
    expect(folder.statusCode).toBe(409);expect(folder.json().message).toMatch(/^已定位目标目录/)
    for(const [code,reason]of [[12,'target-unconfirmed'],[19,'target-no-longer-confirmed']] as const){
      fixture.code=code
      const reply=await reveal(true)
      expect(reply.statusCode).toBe(503)
      expect(reply.json().code).toBe('EXPLORER_UNCONFIRMED')
      expect(reply.json().message).toMatch(/尚未确认目标文档已选中/)
      expect(events.at(-2)).toEqual({event:'explorer.reveal-failed',fields:{status:503,reason}})
    }
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE-NOTE|stateDir|csrf|ticket/i)
    expect(JSON.stringify(events)).not.toContain(cookie)
    expect(fixture.calls).toHaveLength(10)
    expect(fixture.calls[0]).toContain(target)
    const begin=()=>server!.app.inject({url:'/api/library/files',method:'POST',headers,
      payload:{action:'reveal',root:'test',source:name,expectedDocId:docId,presentationCheck:true}})
    const ack=(token:string,allow:boolean,h:Record<string,string>=headers)=>server!.app.inject({url:'/api/library/confirm-explorer',method:'POST',headers:h,payload:{token,allow}})
    const {confirm}= (await begin()).json();expect(confirm).toMatch(/^[a-f0-9-]{36}$/)
    expect((await ack(confirm,true,{host,origin})).statusCode).toBe(401)
    expect((await ack(confirm,true,{host,origin,cookie})).statusCode).toBe(403)
    expect((await ack('01234567-1234-4123-9123-012345678901',true)).statusCode).toBe(409)
    expect((await ack(confirm,true)).json()).toEqual({opened:true,shown:true,foreground:false})
    expect((await ack(confirm,true)).statusCode).toBe(409)
    const next=(await begin()).json();expect(next.confirm).not.toBe(confirm)
    expect((await ack(next.confirm,false)).json()).toMatchObject({code:'EXPLORER_BACKGROUND'})
    expect(await readFile(target,'utf8')).toBe(body)
  } finally {
    try { await server?.close() } finally { await rm(root,{recursive:true,force:true,maxRetries:3}) }
  }
})
