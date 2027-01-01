import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {parse,stringify} from 'yaml'
import {pathToFileURL} from 'node:url'

const serverDir=path.resolve(process.env.LOCALMD_LIFECYCLE_SERVER_DIR||'dist/server')
const {readControlFrame}=await import(pathToFileURL(path.join(serverDir,'local-control.js')))

if(process.platform!=='win32'){
  console.log('SKIP: Windows startup scripts require Windows')
  process.exit(0)
}
const root=await mkdtemp(path.join(os.tmpdir(),'localmd-lifecycle-'))
const cfg=path.join(root,'config.yaml')
const appData=path.join(root,'AppData')
const notes=path.join(root,'notes')
const hash=s=>createHash('sha256').update(s).digest('hex')
const profile='-'+hash(cfg.toLowerCase()).slice(0,20)
const control=path.join(appData,'LocalMD','runtime'+profile)
const pipe='\\\\.\\pipe\\localmd-'+hash(os.userInfo().homedir.toLowerCase()).slice(0,24)+profile
const env={...process.env,LOCALMD_CONFIG:cfg,LOCALAPPDATA:appData,LOCALMD_NO_BROWSER:'1',LOCALMD_LAUNCH_BROWSER:'default',LOCALMD_TEST_BROWSER_FAIL:'0'}
const fixture='# Windows startup fixture\n\nDo not modify this synthetic note.\n'
const children=new Set()
function launch(...args){return launchWith({},[],args)}
function launchWith(overrides,flags,args=[]){
  const child=spawn(process.execPath,[...flags,path.join(serverDir,'main.js'),...args],{env:{...env,...overrides},windowsHide:true})
  children.add(child);let out='',err=''
  child.stdout.setEncoding('utf8').on('data',s=>out+=s)
  child.stderr.setEncoding('utf8').on('data',s=>err+=s)
  const result=once(child,'close').then(([code,signal])=>{children.delete(child);return {code,signal,out,err}})
  return {child,result}
}
async function limit(promise,ms=32000){
  let timer
  try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('lifecycle test timed out')),ms)})])}
  finally{clearTimeout(timer)}
}
async function run(args,...pattern){
  const r=await limit(launch(...args).result)
  for(const p of pattern)assert.match(r.out+r.err,p)
  return r
}
function listen(server,target){return new Promise((resolve,reject)=>{
  server.once('error',reject)
  if(typeof target==='string')server.listen(target,resolve)
  else server.listen(target,'127.0.0.1',resolve)
})}
const close=server=>server?.listening?new Promise(resolve=>server.close(resolve)):Promise.resolve()
async function health(port){
  try{return (await fetch('http://127.0.0.1:'+port+'/api/health',{signal:AbortSignal.timeout(800)})).ok}catch{return false}
}
let foreign,legacyPipe,legacyHttp,fragment
try{
  await mkdir(notes);await mkdir(appData);await writeFile(path.join(notes,'fixture.md'),fixture)
  const doc=parse(await readFile('localmd.example.yaml','utf8'))
  doc.roots=[{id:'fixture',path:notes,access:'edit'}]
  Object.assign(doc.storage,{stateDir:path.join(root,'state'),imageDir:path.join(root,'images')})
  doc.plantuml.enabled=false
  doc.lan.sharesFile=path.join(root,'isolated-shares.yaml')
  // A separate occupied socket must never be terminated by a failed start/stop.
  foreign=net.createServer();await listen(foreign,0);const port=foreign.address().port
  doc.server.port=port;await writeFile(cfg,stringify(doc))
  let r=await run(['--status'],/未运行/);assert.equal(r.code,3)
  r=await run([],/启动失败/,/端口/);assert.equal(r.code,1)
  assert.equal(foreign.listening,true)
  r=await run(['--stop'],/未运行/);assert.equal(r.code,0)
  await close(foreign)

  // Race two real Windows/node launches. The secondary exits successfully;
  // it may not bind a duplicate server nor claim it restarted the first.
  const a=launch(),b=launch()
  r=await limit(Promise.race([a.result,b.result]))
  assert.equal(r.code,0,r.err);assert.match(r.out,/没有重启服务/)
  assert.equal(await health(port),true)
  r=await run(['--status'],/正在运行/);assert.equal(r.code,0)

  const stops=await limit(Promise.all([launch('--stop').result,launch('--stop').result]))
  for(const s of stops){assert.equal(s.code,0,s.err);assert.match(s.out,/已停止|未运行/)}
  const [endA,endB]=await limit(Promise.all([a.result,b.result]))
  assert.equal(endA.code,0,endA.err);assert.equal(endB.code,0,endB.err)
  assert.equal(await health(port),false)
  assert.equal((await run(['--stop'],/未运行/)).code,0)
  assert.equal((await run(['--status'],/未运行/)).code,3)

  // Start a normally interactive incumbent, but capture explorer launches in
  // its own process. The duplicate headless invocation must not trigger one.
  const preload=path.join(root,'browser.cjs'),capture=path.join(root,'browser.log')
  await writeFile(preload,`
    const cp=require('node:child_process'),fs=require('node:fs'),{EventEmitter}=require('node:events')
    const original=cp.spawn
    cp.spawn=function(file,...args){
      if(require('node:path').basename(file).toLowerCase()!=='explorer.exe')return original.call(this,file,...args)
      fs.appendFileSync(process.env.LOCALMD_TEST_BROWSER_CAPTURE,'open\\n')
      // Emit the native ChildProcess outcome asynchronously, after the launcher
      // has registered both handlers. The fixture must never start a real browser.
      const child=Object.assign(new EventEmitter(),{unref(){}})
      setImmediate(()=>process.env.LOCALMD_TEST_BROWSER_FAIL==='1'
        ? child.emit('error',Error('synthetic explorer spawn failure'))
        : child.emit('spawn'))
      return child
    }
    require('node:module').syncBuiltinESMExports()
  `)
  const interactive=launchWith({LOCALMD_NO_BROWSER:'0',LOCALMD_TEST_BROWSER_CAPTURE:capture},['--require',preload])
  const captured=async()=>{try{return (await readFile(capture,'utf8')).trim().split('\n').filter(Boolean).length}catch(e){if(e.code==='ENOENT')return 0;throw e}}
  for(let i=0;i<80&&!(await captured());i++)await pause(50)
  assert.equal(await captured(),1,'initial interactive launch asks for one browser')
  r=await run([],/没有打开浏览器/);assert.equal(r.code,0,r.err)
  await pause(100);assert.equal(await captured(),1,'headless reuse does not ask for a browser')
  r=await limit(launchWith({LOCALMD_NO_BROWSER:'0'},[]).result);assert.equal(r.code,0,r.err)
  assert.match(r.out,/已请求打开浏览器/)
  for(let i=0;i<40&&(await captured())<2;i++)await pause(50)
  assert.equal(await captured(),2,'ordinary reuse still opens a browser through the incumbent')
  assert.equal((await run(['--stop'],/已停止/)).code,0)
  assert.equal((await limit(interactive.result)).code,0)

  const silent=launchWith({LOCALMD_NO_BROWSER:'1',LOCALMD_TEST_BROWSER_CAPTURE:capture},['--require',preload])
  for(let i=0;i<80&&!(await health(port));i++)await pause(50)
  assert.equal(await health(port),true)
  assert.equal(await captured(),2,'initial headless launch does not ask for a browser')
  r=await limit(launchWith({LOCALMD_NO_BROWSER:'0'},[]).result);assert.equal(r.code,0,r.err)
  assert.match(r.out,/已请求打开浏览器/)
  for(let i=0;i<40&&(await captured())<3;i++)await pause(50)
  assert.equal(await captured(),3,'an interactive launch authorizes the browser even after headless start')
  assert.equal((await run(['--stop'],/已停止/)).code,0)
  assert.equal((await limit(silent.result)).code,0)

  // Spawn failure is an unsuccessful request, not a false success or fallback
  // browser launch. It must not terminate or restart the healthy incumbent.
  const broken=launchWith({LOCALMD_NO_BROWSER:'1',LOCALMD_TEST_BROWSER_CAPTURE:capture,LOCALMD_TEST_BROWSER_FAIL:'1'},['--require',preload])
  for(let i=0;i<80&&!(await health(port));i++)await pause(50)
  assert.equal(await health(port),true)
  assert.equal(await captured(),3,'headless failure fixture does not ask for a browser')
  r=await limit(launchWith({LOCALMD_NO_BROWSER:'0'},[]).result)
  assert.equal(r.code,1,r.out+r.err)
  assert.match(r.out+r.err,/服务仍在运行，但未能启动指定浏览器/)
  assert.equal(await captured(),4,'one failing browser request makes exactly one launch attempt')
  assert.equal(await health(port),true,'failed browser open does not interrupt the service')
  assert.equal((await run(['--status'],/正在运行/)).code,0)
  assert.equal(await captured(),4,'status does not attempt to launch another browser')
  assert.equal((await run(['--stop'],/已停止/)).code,0)
  assert.equal((await limit(broken.result)).code,0)
  assert.equal(await health(port),false)

  // Compatibility uses only this synthetic profile and listener. V1 sends
  // no trailing newline in replies and closes IPC before its HTTP port.
  const syntheticToken='unit-fixture-key'
  await writeFile(path.join(control,'instance.key'),syntheticToken)
  legacyHttp=net.createServer(sock=>sock.destroy());await listen(legacyHttp,port)
  let httpClosed=false
  let oldOpen=0
  legacyPipe=net.createServer(sock=>sock.once('data',data=>{
    if(data.toString().trim()===syntheticToken+' open'){oldOpen++;sock.end('ok');return}
    if(data.toString().trim()!==syntheticToken+' stop'){sock.end('error');return}
    sock.end('ok')
    void close(legacyPipe)
    setTimeout(()=>void close(legacyHttp).then(()=>{httpClosed=true}),550)
  }))
  await listen(legacyPipe,pipe)
  r=await run([],/未请求打开浏览器/);assert.equal(r.code,1);assert.equal(oldOpen,0)
  const start=performance.now()
  r=await run(['--stop'],/旧版.*端口已关闭/);assert.equal(r.code,0,r.err)
  assert.ok(httpClosed);assert.ok(performance.now()-start>=550)

  // Simulate deliberate transport fragmentation without reading any live key.
  fragment=net.createServer(sock=>{sock.write('first ');setTimeout(()=>sock.end('second\n'),40)})
  await listen(fragment,0)
  const stream=net.connect({host:'127.0.0.1',port:fragment.address().port})
  const frame=await readControlFrame(stream)
  assert.equal(frame,'first second');stream.destroy();await close(fragment)

  const logfile=path.join(control,'logs','localmd.log')
  const recorded=await readFile(logfile,'utf8')
  doc.logging={enabled:false,maxFileMiB:2,retainedFiles:1}
  await writeFile(cfg,stringify(doc))
  const withoutLog=launch()
  for(let i=0;i<80&&!(await health(port));i++)await pause(50)
  assert.equal(await health(port),true,'disabling disk logging does not prevent startup')
  assert.equal((await run(['--stop'],/已停止/)).code,0)
  assert.equal((await limit(withoutLog.result)).code,0)
  assert.equal(await readFile(logfile,'utf8'),recorded,'disabled logging does not append or remove existing logs')
  const lines=recorded.trim().split('\n').map(JSON.parse)
  for(const event of ['service.start-failed','service.ready','control.stop','service.stopping','service.stopped'])assert.ok(lines.some(l=>l.event===event),event)
  assert.ok(lines.some(l=>l.event==='service.start-failed'&&l.reason==='port-in-use'))
  assert.equal(await readFile(path.join(notes,'fixture.md'),'utf8'),fixture)
  console.log('PASS Windows lifecycle: status, occupied foreign port, competing starts, interactive/headless reuse, synthetic browser spawn/error, repeat/overlapping stops, process and listener teardown, V1 handoff, fragmented transport, logs and untouched note.')
}finally{
  for(const child of children){child.kill();await once(child,'close').catch(()=>{})}
  await Promise.all([close(fragment),close(legacyPipe),close(legacyHttp),close(foreign)])
  await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100})
}
