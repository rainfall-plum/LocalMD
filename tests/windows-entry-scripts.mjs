import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {copyFile,mkdir,mkdtemp,readFile,realpath,rm,symlink,unlink,writeFile} from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {stringify} from 'yaml'

if(process.platform!=='win32'){console.log('SKIP Windows launcher smoke: Windows required.');process.exit(0)}
const root=fileURLToPath(new URL('../',import.meta.url))
const temp=await realpath(os.tmpdir())
const dir=await mkdtemp(path.join(temp,'LocalMD-entry-fixture-'))
const cfg=path.join(dir,'isolated profile.yaml')
const notes=path.join(dir,'notes')
const note=path.join(notes,'只读断言.md')
const body='# Windows launcher test\n\nOnly synthetic data.\n'
const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
const childEnv={...process.env,LOCALMD_CONFIG:cfg,LOCALMD_NO_PAUSE:'1',LOCALMD_NO_BROWSER:'1'}
const children=new Set()
const port=await new Promise((resolve,reject)=>{
  const server=net.createServer()
  server.once('error',reject).listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port))})
})
const url='http://127.0.0.1:'+port
const quote=s=>"'"+s.replaceAll("'","''")+"'"
function launch(command){
  const encoded=Buffer.from('[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); '+command,'utf16le').toString('base64')
  const child=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',encoded],{cwd:dir,env:childEnv,windowsHide:true,stdio:['ignore','pipe','pipe']})
  children.add(child)
  let output='',done=false
  child.stdout.on('data',chunk=>{output=(output+chunk.toString()).slice(-12000)})
  child.stderr.on('data',chunk=>{output=(output+chunk.toString()).slice(-12000)})
  const result=new Promise((resolve,reject)=>{
    child.once('error',reject)
    child.once('close',code=>{done=true;children.delete(child);resolve({code,output})})
  })
  // Long-lived foreground starts are resolved by the isolated stop wrapper.
  return {result,get done(){return done},get output(){return output}}
}
const bat=(which,args=[])=>launch('& '+quote(path.join(root,which+'.bat'))+' '+args.map(quote).join(' ')+'; exit $LASTEXITCODE')
function within(promise,ms=24000){
  let timer
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('launcher step timed out')),ms)})
  return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer))
}
async function expect(run,code,label){
  const record=await within(run.result)
  assert.equal(record.code,code,label+'\n'+record.output)
  return record
}
async function health(){
  try{return (await (await fetch(url+'/api/health',{signal:AbortSignal.timeout(500)})).json()).ready===true}
  catch{return false}
}
async function ready(run){
  for(let i=0;i<100;i++){
    assert.equal(run.done,false,'launcher exited before ready:\n'+run.output)
    if(await health())return
    await wait(100)
  }
  throw Error('fixture server not ready:\n'+run.output)
}
function cleanAt(ownRoot){
  const helper=path.join(ownRoot,'scripts','windows-common.ps1')
  return launch("$ErrorActionPreference='Stop'; . "+quote(helper)+"; Clear-LocalMDBuild")
}

try{
  await mkdir(notes)
  await writeFile(note,body)
  const config=stringify({agentSearch:{enabled:true},roots:[{id:'fixture',path:notes,access:'edit'}],server:{port},storage:{stateDir:path.join(dir,'state'),imageDir:path.join(dir,'images')},lan:{sharesFile:path.join(dir,'shares.yaml')},plantuml:{enabled:false}})
  await writeFile(cfg,config)
  await expect(bat('status'),3,'status before start')
  const first=bat('start',['-NoBrowser'])
  await ready(first)
  await expect(bat('status'),0,'status when live')
  // Use the actual local-Agent entry point and the profile's private IPC, not
  // an injected browser session, production notes or credentials in argv.
  const search=launch(quote('{"q":"synthetic","whole":true,"maxChars":512}')+' | & '+quote(process.execPath)+' '+quote(path.join(root,'dist','server','main.js'))+' --agent-search; exit $LASTEXITCODE')
  const raw=(await expect(search,0,'local Agent search CLI')).output.trim().split(/\r?\n/).find(line=>line.startsWith('{'))??'{}'
  assert.ok(raw.length<=512,'entire Agent CLI JSON must fit maxChars')
  const answer=JSON.parse(raw)
  assert.equal(answer.returned,1)
  assert.equal(answer.documents[0].hits[0].match,'synthetic')
  assert.equal(answer.documents[0].hits[0].line,3)
  assert.ok(!('bearer' in answer)&&!('token' in answer))
  await expect(bat('start',['-NoBrowser']),0,'repeated start')
  assert.equal(first.done,false,'repeated start must keep original service')
  // Running setup against an active fixture must fail before invoking npm ci.
  await expect(bat('setup'),2,'setup must refuse to mutate running checkout')
  const second=bat('restart',['-NoBrowser'])
  await expect(first,0,'first server must actually exit for restart')
  await ready(second)
  await expect(bat('stop'),0,'stop')
  assert.equal(await health(),false,'port remains open after stop returned')
  await expect(second,0,'second foreground server exit')
  await expect(bat('stop'),0,'repeated stop')
  await expect(bat('status'),3,'status after stop')
  assert.equal(await readFile(note,'utf8'),body,'notes were modified')
  assert.equal(await readFile(cfg,'utf8'),config,'profile was modified')

  const cleaner=path.join(dir,'cleaner')
  await mkdir(path.join(cleaner,'scripts'),{recursive:true})
  await mkdir(path.join(cleaner,'dist'))
  const mark=path.join(cleaner,'dist','built.js')
  const junction=path.join(cleaner,'dist','unsafe')
  await writeFile(mark,'generated')
  await symlink(notes,junction,'junction')
  await copyFile(path.join(root,'scripts','windows-common.ps1'),path.join(cleaner,'scripts','windows-common.ps1'))
  await expect(cleanAt(cleaner),1,'clean must reject a nested junction')
  assert.equal(await readFile(mark,'utf8'),'generated')
  await unlink(junction)
  await expect(cleanAt(cleaner),0,'clean would not remove the disposable dist')
  await assert.rejects(readFile(mark),{code:'ENOENT'})
  assert.equal(await readFile(note,'utf8'),body,'clean touched files outside dist')

  console.log('PASS Windows .bat/PowerShell from separate cwd: status, start/reuse, safe setup refusal, restart, stop/idempotence, fresh port, guarded dist cleanup.')
}finally{
  // Only this uniquely named fixture profile can be stopped here. Never terminate
  // arbitrary processes or use the default profile as a fallback.
  try{if(await health()||children.size)await within(bat('stop').result,18000)}
  finally {
    if(!children.size&&path.dirname(dir)===temp&&path.basename(dir).startsWith('LocalMD-entry-fixture-')){
      await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100})
    }
  }
}
