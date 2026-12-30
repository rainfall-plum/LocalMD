import { connect, type Socket } from 'node:net'
import { setTimeout as pause } from 'node:timers/promises'

const frameLimit=256
const malformed=()=>Error('控制通道返回了无效响应')

/** Read a single bounded UTF-8 line; do not assume a pipe read equals one write. */
export function readControlFrame(socket:Socket, acceptEOF=false):Promise<string>{
  return new Promise((resolve,reject)=>{
    let bytes=Buffer.alloc(0)
    const cleanup=()=>{socket.off('data',data);socket.off('end',end);socket.off('close',close);socket.off('error',error)}
    const fail=(reason:Error)=>{cleanup();reject(reason)}
    const finish=(frame:Buffer)=>{cleanup();resolve(frame.toString('utf8').replace(/\r$/,''))}
    function data(chunk:Buffer){
      const newline=chunk.indexOf(10)
      const part=newline<0?chunk:chunk.subarray(0,newline)
      if(bytes.length+part.length>frameLimit){fail(malformed());return}
      bytes=Buffer.concat([bytes,part])
      if(newline>=0)finish(bytes)
    }
    function end(){if(acceptEOF&&bytes.length)finish(bytes);else fail(malformed())}
    function close(){fail(malformed())}
    function error(reason:Error){fail(reason)}
    socket.on('data',data);socket.once('end',end);socket.once('close',close);socket.once('error',error)
  })
}

type Command='open'|'open-edge'|'open-chrome'|'authorize'|'stop'|'status'|'agent-search'
type Reply={kind:'search';port:number;bearer:string}|{kind:'search-disabled'}|{kind:'ok';pid?:number}|{kind:'ticket';url:string}|{kind:'starting'|'stopping'|'denied'|'legacy-error'|'absent'|'browser-unavailable'}

/** Accept only the existing one-time launch format, never an external or executable URL. */
export function isLocalAuthorizationLink(value:string):boolean{
  const match=/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/#[-_A-Za-z0-9]{43}$/.exec(value)
  return !!match&&match[0]===value&&Number(match[1])<=65535
}

/** Older LocalMD answers just "ok" or "error" (without a newline). */
export async function controlRequest(pipe:string,token:string,command:Command,legacy=false):Promise<Reply>{
  const socket=connect(pipe,()=>socket.write(token+' '+command+(legacy?'':'2')+'\n'))
  const timer=setTimeout(()=>socket.destroy(Error('本机控制通道未及时响应')),3000)
  try{
    const answer=await readControlFrame(socket,true)
    if(command==='agent-search'){
      if(answer==='search-disabled')return {kind:'search-disabled'}
      const grant=/^search ([1-9]\d{0,4}) ([-_A-Za-z0-9]{43})$/.exec(answer)
      if(grant&&grant[0]===answer&&Number(grant[1])<=65535)return {kind:'search',port:Number(grant[1]),bearer:grant[2]}
    }
    if(command==='authorize'&&answer.startsWith('ticket ')&&isLocalAuthorizationLink(answer.slice(7)))return {kind:'ticket',url:answer.slice(7)}
    if(answer==='ok')return {kind:'ok'}
    const match=/^ok ([1-9]\d{0,9})$/.exec(answer)
    if(match&&Number(match[1])<=0x7fffffff)return {kind:'ok',pid:Number(match[1])}
    if(answer==='starting'||answer==='stopping'||answer==='denied'||answer==='browser-unavailable')return {kind:answer}
    if(answer==='error')return {kind:'legacy-error'}
    throw malformed()
  }catch(error){
    const e=error as NodeJS.ErrnoException
    if(e.code==='ENOENT'||e.code==='ECONNREFUSED')return {kind:'absent'}
    throw e
  }finally{
    clearTimeout(timer)
    socket.destroy()
  }
}

function processExists(pid:number){
  try{process.kill(pid,0);return true}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')return false;throw e}
}
export async function waitForProcessExit(pid:number,timeout=20000){
  if(!Number.isInteger(pid)||pid<=0||pid===process.pid)throw malformed()
  const until=performance.now()+timeout
  while(processExists(pid)){
    if(performance.now()>=until)throw Error('已发出停止请求，但 LocalMD 仍未退出；未强制终止进程')
    await pause(100)
  }
}

/** The old stop reply carries no PID, and its pipe closes before HTTP teardown. */
export async function waitForLegacyPortClose(port:number,timeout=20000){
  const until=performance.now()+timeout
  while(true){
    const open=await new Promise<boolean>((resolve,reject)=>{
      const socket=connect({port,host:'127.0.0.1'})
      socket.once('connect',()=>{socket.destroy();resolve(true)})
      socket.once('error',(error:NodeJS.ErrnoException)=>error.code==='ECONNREFUSED'?resolve(false):reject(error))
      socket.setTimeout(1000,()=>socket.destroy(Error('旧版 LocalMD 端口未及时响应')))
    })
    if(!open)return
    if(performance.now()>=until)throw Error('旧版已接收停止请求，但本机端口仍在监听；未强制终止进程')
    await pause(100)
  }
}
