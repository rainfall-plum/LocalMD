import {spawn} from 'node:child_process'
import {statSync} from 'node:fs'
import {win32} from 'node:path'

export type BrowserTarget='default'|'edge'|'chrome'
export type LaunchTarget=BrowserTarget|'manual'
export function browserTarget(args:readonly string[],preferred=process.env.LOCALMD_LAUNCH_BROWSER):LaunchTarget{
  const flags=args.filter(arg=>arg.startsWith('--browser='))
  const value=flags.length?flags[0].slice('--browser='.length):preferred||'default'
  if(flags.length<=1&&(value==='default'||value==='edge'||value==='chrome'||value==='manual'))return value
  throw Error('浏览器选项无效；请选择 Default、Edge、Chrome 或 Manual。')
}

/** Resolve known installations only; never pass a caller-controlled executable or a shell command. */
export function browserExecutable(target:BrowserTarget,env:NodeJS.ProcessEnv=process.env,
    isFile:(file:string)=>boolean=(file)=>statSync(file,{throwIfNoEntry:false})?.isFile()===true):string{
  if(target==='default')return win32.join(env.SystemRoot!,'explorer.exe')
  const parts=target==='edge'?['Microsoft','Edge','Application','msedge.exe']:['Google','Chrome','Application','chrome.exe']
  const roots=[env['ProgramFiles(x86)'],env.ProgramW6432,env.ProgramFiles]
  for(const root of new Set(roots)){
    if(!root||!win32.isAbsolute(root))continue
    const exe=win32.join(root,...parts)
    if(isFile(exe))return exe
  }
  throw Error('未找到指定浏览器。')
}

export function launchAuthorizedBrowser(target:BrowserTarget,ticket:()=>string):Promise<void>{
  return new Promise((resolve,reject)=>{
    const executable=browserExecutable(target)
    // Keep the existing one-time fragment in the target browser, never in stdout, IPC, or a shell.
    const child=spawn(executable,[ticket()],{shell:false,windowsHide:target==='default',stdio:'ignore'})
    child.once('error',()=>reject(Error('未能启动浏览器。')))
    child.once('spawn',()=>{child.unref();resolve()})
  })
}
