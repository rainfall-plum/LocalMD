// Shared evidence for the three real frontend release regressions.
// All roots and state are explicit synthetic paths, never the default library.
import assert from 'node:assert/strict'
import {readFile,writeFile,lstat,realpath,readdir} from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import {createHash} from 'node:crypto'
import {loadConfig} from '../dist/server/config.js'

export const sha256=value=>createHash('sha256').update(value).digest('hex')
export async function fixtureConfig(dir,notes,port,{access='edit',rootId='qa',save,ui}={}){
  assert.equal(await realpath(dir),dir)
  assert(path.relative(dir,notes)&&!path.relative(dir,notes).startsWith('..')&&!path.isAbsolute(path.relative(dir,notes)))
  assert(Number.isInteger(port)&&port>0&&port!==17680&&port!==18680)
  const config=path.join(dir,'fixture.json'),shares=path.join(dir,'disabled.yaml')
  await writeFile(shares,'version: 1\nenabled: false\nfiles: []\nfolders: []\nexcludeFiles: []\n',{flag:'wx'})
  // JSON is a valid YAML configuration document. Override every actual
  // library/storage/visitor path BEFORE validation of the example defaults.
  await writeFile(config,JSON.stringify({schemaVersion:1,roots:[{id:rootId,path:notes,access}],
    server:{port},storage:{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')},
    lan:{sharesFile:shares},logging:{enabled:false},plantuml:{enabled:false},...(save?{save}:{}),...(ui?{ui}:{})}),{flag:'wx'})
  return loadConfig(config)
}
export function observeSourceRequests(ctx,writes){
  const pending=new Map()
  ctx.on('request',req=>{
    const url=new URL(req.url()),method=req.method()
    // Drafts and leases are not committed note writes. Other operations
    // that can mutate notes/media/shares must never occur in these fixtures.
    if(!((method==='PUT'&&/^\/api\/docs\/[^/]+\/content$/.test(url.pathname))||
      (method==='POST'&&(/^\/api\/docs\/[^/]+\/(restore|images)$/.test(url.pathname)||url.pathname==='/api/library/files'))||
      (method==='PUT'&&url.pathname.startsWith('/api/lan/'))))return
    let data;try{data=req.postDataJSON()}catch{}
    const row={at:Date.now(),method,path:url.pathname,status:null,text:data?.text,editSeq:data?.editSeq}
    writes.push(row);pending.set(req,row)
  })
  ctx.on('response',res=>{const row=pending.get(res.request());if(row){row.status=res.status();pending.delete(res.request())}})
}
export async function readFixtureFiles(dir,expected){
  expected=[...expected]
  const rows=[]
  const actualNames=(await readdir(dir,{recursive:true,withFileTypes:true})).filter(d=>!d.isDirectory()).map(d=>path.relative(dir,path.join(d.parentPath,d.name))).sort()
  assert.deepEqual(actualNames,expected.map(([name])=>name).sort(),'unexpected or missing fixture files')
  for(const [name,value] of expected){
    const file=path.join(dir,name),stat=await lstat(file)
    assert(stat.isFile()&&!stat.isSymbolicLink())
    const actual=await readFile(file),want=Buffer.isBuffer(value)?value:Buffer.from(value,'utf8')
    assert.deepEqual(actual,want,'physical fixture bytes changed: '+name)
    rows.push({name,sha:sha256(actual),bytes:actual.length})
  }
  return rows
}
export async function confirmClosed(ctx,browser,svc,port){
  try{await ctx?.close()}finally{try{await browser?.close()}finally{await svc?.close()}}
  assert(!browser?.isConnected());assert(Number.isInteger(port)&&port>0)
  const sock=net.createServer()
  await new Promise((r,j)=>sock.once('error',j).listen(port,'127.0.0.1',r))
  await new Promise(r=>sock.close(r))
  return {closed:true,portReleased:true}
}
