import { createHash } from 'node:crypto'
import { createServer as createPipe, connect } from 'node:net'
import { spawn,execFileSync } from 'node:child_process'
import { userInfo } from 'node:os'
import { mkdirSync,existsSync,readFileSync,writeFileSync } from 'node:fs'
import path from 'node:path'
import { createServer } from './server.js'
import { loadConfig } from './config.js'
import { secret } from './leases.js'

const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const configFile=process.env.LOCALMD_CONFIG
  ? path.resolve(process.env.LOCALMD_CONFIG)
  : path.resolve('localmd.yaml')
const customConfig=process.env.LOCALMD_CONFIG && configFile.toLowerCase()!==path.resolve('localmd.yaml').toLowerCase()
const profile=customConfig ? '-'+hash(configFile.toLowerCase()).slice(0,20) : ''
const pipe='\\\\.\\pipe\\localmd-'+hash(userInfo().homedir.toLowerCase()).slice(0,24)+profile
const controlDir=path.join(process.env.LOCALAPPDATA!,'LocalMD','runtime'+profile)
const windows=path.join(process.env.SystemRoot!,'System32')
function privateDir(dir:string){
  mkdirSync(dir,{recursive:true})
  const sid=execFileSync(path.join(windows,'whoami.exe'),['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true}).match(/S-1-\d+(?:-\d+)+/)?.[0]
  if(!sid)throw Error('无法识别当前账户')
  execFileSync(path.join(windows,'icacls.exe'),[dir,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],{windowsHide:true})
}
function remote(command:string,token:string){
  return new Promise<boolean>((resolve,reject)=>{
    const client=connect(pipe,()=>client.write(token+' '+command+'\n'))
    client.setTimeout(5000,()=>client.destroy(Error('已有服务未响应')))
    client.once('data',data=>{client.end();if(data.toString().trim()==='ok')resolve(true);else reject(Error('服务正在启动，或控制令牌不匹配'))})
    client.once('error',(e:NodeJS.ErrnoException)=>e.code==='ENOENT'||e.code==='ECONNREFUSED'?resolve(false):reject(e))
  })
}
async function main(){
  const stop=process.argv.includes('--stop')
  const keyfile=path.join(controlDir,'instance.key')
  const previous=existsSync(keyfile)?readFileSync(keyfile,'utf8'):''
  if(previous&&await remote(stop?'stop':'open',previous)){console.log(stop?'已通知 LocalMD 停止':'已在原服务打开新窗口');return}
  if(stop){console.log('LocalMD 未运行');return}
  const cfg=loadConfig(configFile)
  if(!existsSync(path.dirname(controlDir)))privateDir(path.dirname(controlDir))
  privateDir(controlDir)
  for(const dir of [cfg.storage.stateDir,cfg.storage.imageDir]){
    if(!existsSync(dir))try{privateDir(dir)}catch{console.warn('无法初始化私有目录，请检查权限：',dir)}
  }
  const token=secret()
  let server:Awaited<ReturnType<typeof createServer>>|undefined
  let stopping=false
  const open=()=>{
    if(!server || process.env.LOCALMD_NO_BROWSER==='1')return
    spawn(path.join(process.env.SystemRoot!,'explorer.exe'),[server.ticket()],{windowsHide:true,stdio:'ignore'}).on('error',()=>console.error('浏览器启动失败，请重试 start.bat')).unref()
  }
  const ipc=createPipe(socket=>{
    socket.setTimeout(3000,()=>socket.destroy())
    socket.on('error',()=>socket.destroy())
    socket.once('data',data=>{
      const command=data.toString().trim()
      if(!server||stopping||![token+' open',token+' stop'].includes(command)){socket.end('error');return}
      socket.end('ok')
      if(command.endsWith(' stop'))void shutdown()
      else open()
    })
  })
  async function shutdown(){
    if(stopping)return
    stopping=true
    ipc.close()
    await server?.close()
    console.log('LocalMD 已停止')
  }
  await new Promise<void>((resolve,reject)=>{ipc.once('error',reject);ipc.listen(pipe,resolve)})
  writeFileSync(keyfile,token)
  server=await createServer(cfg)
  await server.app.listen({port:cfg.server.port,host:'127.0.0.1'})
  server.startLan() // Only the actual owner process starts discovery of a persisted LAN policy.
  console.log('LocalMD 已就绪',server.origin,'  按 Ctrl+C 停止。')
  process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown)
  open()
}
main().catch(e=>{console.error('LocalMD 启动失败：',e.code==='EADDRINUSE'?'服务已启动或端口被占用':e.message);process.exit(1)})
