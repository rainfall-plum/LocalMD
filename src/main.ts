import {createHash} from 'node:crypto'
import {createServer as createPipe} from 'node:net'
import {execFileSync} from 'node:child_process'
import {userInfo} from 'node:os'
import {mkdirSync,existsSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs'
import {setTimeout as pause} from 'node:timers/promises'
import path from 'node:path'
import {runAgentSearch} from './agent-search-client.js'
import {openWindowsBrowserGrants} from './browser-grants.js'
import {browserTarget,launchAuthorizedBrowser,type LaunchTarget} from './windows-browser-launch.js'
import {showBrowserAuthorization} from './windows-browser-authorization.js'
import {loadConfig} from './config.js'
import {secret} from './leases.js'
import {controlRequest,readControlFrame,waitForProcessExit,waitForLegacyPortClose} from './local-control.js'
import {createDiagnosticLog,type DiagnosticLog} from './logging.js'

const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
const configFile=path.resolve(process.env.LOCALMD_CONFIG||'localmd.yaml')
const customConfig=process.env.LOCALMD_CONFIG && configFile.toLowerCase()!==path.resolve('localmd.yaml').toLowerCase()
const profile=customConfig?'-'+hash(configFile.toLowerCase()).slice(0,20):''
const pipe='\\\\.\\pipe\\localmd-'+hash(userInfo().homedir.toLowerCase()).slice(0,24)+profile
const controlDir=path.join(process.env.LOCALAPPDATA!,'LocalMD','runtime'+profile)
const keyfile=path.join(controlDir,'instance.key')
const windows=path.join(process.env.SystemRoot!,'System32')
const action=process.argv.includes('--stop')?'stop':process.argv.includes('--status')?'status':'open'

function privateDir(dir:string){
  mkdirSync(dir,{recursive:true})
  const sid=execFileSync(path.join(windows,'whoami.exe'),['/user','/fo','csv','/nh'],{encoding:'utf8',windowsHide:true}).match(/S-1-\d+(?:-\d+)+/)?.[0]
  if(!sid)throw Error('无法识别当前账户')
  execFileSync(path.join(windows,'icacls.exe'),[dir,'/inheritance:r','/grant:r','*'+sid+':(OI)(CI)F','*S-1-5-18:(OI)(CI)F'],{windowsHide:true})
}
function reason(error:unknown){
  switch((error as NodeJS.ErrnoException)?.code){
    case 'EADDRINUSE':return 'port-in-use'
    case 'EACCES':case 'EPERM':return 'access-denied'
    default:return 'internal'
  }
}
function key(){
  try{return readFileSync(keyfile,'utf8')}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return '';throw error}
}
function writeKey(token:string){
  const temp=keyfile+'.'+process.pid+'.tmp'
  try{writeFileSync(temp,token,{flag:'wx'});renameSync(temp,keyfile)}finally{rmSync(temp,{force:true})}
}
async function controlExisting(target:LaunchTarget){
  // A duplicate headless launch must not ask the incumbent to open a window:
  // Only this invocation is headless; a later interactive launch can still open the browser.
  const headlessReuse=action==='open'&&process.env.LOCALMD_NO_BROWSER==='1'
  const manual=!headlessReuse&&action==='open'&&target==='manual'
  const explicit=!headlessReuse&&action==='open'&&target!=='default'
  const wireAction=headlessReuse||manual?'status':explicit?(target==='edge'?'open-edge':'open-chrome'):action
  const begin=performance.now()
  for(;;){
    const token=key()
    let reply=await controlRequest(pipe,token,wireAction)
    const legacy=reply.kind==='legacy-error'
    if(legacy&&!explicit&&token&&wireAction!=='status')reply=await controlRequest(pipe,token,action,true)
    if(reply.kind==='absent')return false
    if(reply.kind==='browser-unavailable')throw Error('服务仍在运行，但未能启动指定浏览器。请检查安装后重试。')
    if(reply.kind==='ok'){
      if(action==='stop'){
        if(reply.pid){await waitForProcessExit(reply.pid);console.log('LocalMD 已停止。')}
        else{await waitForLegacyPortClose(loadConfig(configFile).server.port);console.log('旧版 LocalMD 的本机端口已关闭。')}
      }else if(action==='status')console.log('LocalMD 正在运行。')
      else if(headlessReuse)console.log('LocalMD 已在运行；没有打开浏览器，也没有重启服务。')
      else if(manual){
        await showBrowserAuthorization(async()=>{
          const result=await controlRequest(pipe,key(),'authorize')
          if(result.kind!=='ticket')throw Error('当前服务未能授权')
          return result.url
        })
      }else console.log('LocalMD 已在运行，已请求打开浏览器；没有重启服务。')
      return true
    }
    if(action==='status'&&(reply.kind==='starting'||reply.kind==='stopping')){
      console.log(reply.kind==='starting'?'LocalMD 正在启动。':'LocalMD 正在停止。');return true
    }
    if(reply.kind==='starting'||reply.kind==='stopping'){
      if(performance.now()-begin>=20000)throw Error(reply.kind==='starting'?'LocalMD 启动尚未完成，请稍后重试':'LocalMD 停止尚未完成，请稍后重试')
    }else if(performance.now()-begin>=1200){
      if(explicit&&(legacy||reply.kind==='denied'))throw Error('服务未接受指定浏览器的请求。请确认当前账户和配置；如刚升级，请先使用 restart.bat 重启一次。')
      if(legacy&&headlessReuse)throw Error('旧版 LocalMD 无法确认无浏览器启动；未请求打开浏览器，请先停止旧版')
      if(legacy)throw Error(action==='status'?'旧版 LocalMD 无法提供状态；升级之前请先正常停止它':'旧版 LocalMD 没有接受控制请求；请确认使用同一 Windows 账户和同一配置')
      throw Error('本机控制请求校验失败；请确认使用同一 Windows 账户和同一配置')
    }
    await pause(100)
  }
}
async function main(){
  if(process.argv.includes('--agent-search')){
    try{await runAgentSearch(pipe,key())}
    catch(e){const code=(e as {code?:string}).code;console.log(JSON.stringify({code:code??'UNAVAILABLE',message:['AGENT_DISABLED','BAD_REQUEST','TOO_LARGE','UNAVAILABLE'].includes(code??'')?(e as Error).message:'无法完成本机检索。'}));process.exitCode=1}
    return
  }
  // The search-only native client does not need the server dependency graph.
  const {createServer}=await import('./server.js')
  const target=action==='open'?browserTarget(process.argv.slice(2)):'default'
  if(await controlExisting(target))return
  if(action!=='open'){
    console.log('LocalMD 未运行。')
    if(action==='status')process.exitCode=3
    return
  }
  const cfg=loadConfig(configFile)
  if(!existsSync(path.dirname(controlDir)))privateDir(path.dirname(controlDir))
  privateDir(controlDir)
  const token=secret()
  let phase:'starting'|'ready'|'stopping'='starting'
  let server:Awaited<ReturnType<typeof createServer>>|undefined
  let log:DiagnosticLog|undefined
  let shutdownRequested=false
  let closing:Promise<void>|undefined
  const ipc=createPipe(socket=>{
    const timer=setTimeout(()=>socket.destroy(),3000)
    socket.once('close',()=>clearTimeout(timer))
    socket.on('error',()=>socket.destroy())
    void readControlFrame(socket).then(async line=>{
      const [credential,command,...extra]=line.split(' ')
      const legacy=command==='open'||command==='stop'
      if(credential!==token||extra.length||!['open','stop','open2','open-edge2','open-chrome2','authorize2','agent-search2','stop2','status2'].includes(command??'')){
        log?.record('control.rejected',{reason:'invalid'})
        socket.end(legacy?'error':'denied\n');return
      }
      if(phase==='starting'){socket.end(legacy?'error':'starting\n');return}
      if(phase==='stopping'&&command!=='stop2'&&command!=='stop'){socket.end(legacy?'error':'stopping\n');return}
      // Request per-browser authorization only from the existing private owner
      // channel. The launcher presents the ticket locally, never over HTTP.
      if(command==='agent-search2'){
        if(!cfg.agentSearch?.enabled){socket.end('search-disabled\n');return}
        const grant=server!.issueSearchGrant()
        socket.end(grant?'search '+cfg.server.port+' '+grant+'\n':'denied\n');return
      }
      if(command==='authorize2'){
        socket.end('ticket '+server!.ticket()+'\n');return
      }
      if(command.startsWith('open')){
        log?.record('control.open')
        const requested=command==='open-edge2'?'edge':command==='open-chrome2'?'chrome':'default'
        try{await launchAuthorizedBrowser(requested,()=>server!.ticket())}
        catch{socket.end(legacy?'error':'browser-unavailable\n');return}
      }
      // The owner PID is sent only to callers that proved they have this profile's key.
      socket.end(legacy?'ok':'ok '+process.pid+'\n')
      if(command.startsWith('stop')){log?.record('control.stop');requestShutdown()}
    }).catch(()=>socket.destroy())
  })
  const manualDialogAbort=new AbortController()
  const closePipe=()=>new Promise<void>(resolve=>ipc.close(()=>resolve()))
  function requestShutdown(){
    if(phase==='starting'){shutdownRequested=true;return}
    if(closing)return
    phase='stopping'
    manualDialogAbort.abort()
    closing=(async()=>{
      log?.record('service.stopping')
      try{
        await server?.close()
        log?.record('service.stopped')
        console.log('LocalMD 服务已退出。')
      }catch(error){
        process.exitCode=1
        log?.record('service.stop-failed',{reason:reason(error)})
        console.error('LocalMD 未能正常停止，请查看日志。')
      }finally{
        await log?.close()
        await closePipe()
        process.off('SIGINT',requestShutdown);process.off('SIGTERM',requestShutdown)
      }
    })()
  }
  try{
    await new Promise<void>((resolve,reject)=>{
      ipc.once('error',reject)
      ipc.listen(pipe,()=>{ipc.off('error',reject);resolve()})
    })
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='EADDRINUSE'&&await controlExisting(target))return
    throw error
  }
  ipc.on('error',()=>log?.record('control.rejected',{reason:'internal'}))
  process.on('SIGINT',requestShutdown);process.on('SIGTERM',requestShutdown)
  try{
    if(cfg.logging.enabled)log=createDiagnosticLog(path.join(controlDir,'logs'),{
      maxBytes:cfg.logging.maxFileMiB*1024*1024,archives:cfg.logging.retainedFiles,
    })
    log?.record('service.starting')
    writeKey(token)
    for(const dir of [cfg.storage.stateDir,cfg.storage.imageDir]){
      if(!existsSync(dir))try{privateDir(dir)}catch{console.warn('无法初始化私有目录，请检查配置和权限。')}
    }
    // Each Windows user, exact config/profile, loopback origin and configured
    // document/storage policy has its own bounded browser authorization.
    // If ACLs or the store cannot be verified, preserve launcher-only auth.
    const browserGrants=openWindowsBrowserGrants(controlDir,JSON.stringify({
      config:configFile.toLowerCase(),origin:'http://127.0.0.1:'+cfg.server.port,
      roots:cfg.roots.map(r=>({id:r.id,path:r.path.toLowerCase(),access:r.access})),
      state:cfg.storage.stateDir.toLowerCase(),images:cfg.storage.imageDir.toLowerCase()
    }))
    server=await createServer(cfg,log,path.join(controlDir,'logs'),browserGrants)
    await server.app.listen({port:cfg.server.port,host:'127.0.0.1'})
    phase='ready'
    if(shutdownRequested){requestShutdown();return}
    server.startLan()
    log?.record('service.ready')
    console.log('LocalMD 已启动并就绪：',server.origin,' 按 Ctrl+C 停止。')
    if(process.env.LOCALMD_NO_BROWSER!=='1'){
      try{
        if(target==='manual')await showBrowserAuthorization(async()=>{
          if(phase!=='ready')throw Error('当前服务未能授权')
          return server!.ticket()
        },manualDialogAbort.signal)
        else await launchAuthorizedBrowser(target,()=>server!.ticket())
      }
      catch{console.error('服务已就绪，但浏览器未启动；请检查安装并重新运行启动脚本，无需重启服务。')}
    }
  }catch(error){
    log?.record('service.start-failed',{reason:reason(error)})
    try{await server?.close()}catch{/* preserve original startup cause */}
    await log?.close()
    await closePipe()
    throw error
  }
}
main().catch((e:NodeJS.ErrnoException)=>{
  const stage=action==='stop'?'停止':action==='status'?'读取状态':'启动'
  const description=e.code==='EADDRINUSE'?'控制通道或监听端口已被占用，请检查冲突进程或修改端口。':e.message
  console.error('LocalMD '+stage+'失败：',description)
  process.exit(1)
})
