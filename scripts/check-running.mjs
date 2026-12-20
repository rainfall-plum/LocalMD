// Setup replaces shared dependencies and build files. Probe LocalMD profiles
// without sending a command or reading any authentication material.
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { connect } from 'node:net'
import { userInfo } from 'node:os'
import path from 'node:path'

const hash=text=>createHash('sha256').update(text).digest('hex')
const probe=name=>new Promise((resolve,reject)=>{
  const socket=connect(name,()=>{socket.destroy();resolve(true)})
  socket.setTimeout(1500,()=>socket.destroy(Error('检查状态超时')))
  socket.once('error',error=>{
    if(error.code==='ENOENT'||error.code==='ECONNREFUSED')resolve(false)
    else reject(error)
  })
})

try {
  const home=hash(userInfo().homedir.toLowerCase()).slice(0,24)
  let names=[]
  try { names=await readdir(path.join(process.env.LOCALAPPDATA,'LocalMD'),{withFileTypes:true}) }
  catch(error) { if(error.code!=='ENOENT')throw error }
  const profiles=new Set([''])
  for(const {name} of names){
    if(/^runtime-[0-9a-f]{20}$/.test(name))profiles.add(name.slice('runtime'.length))
  }
  for(const profile of profiles){
    const name='\\\\.\\pipe\\localmd-'+home+profile
    if(await probe(name)){
      console.error('LocalMD 仍在运行或正在启动/停止。请保存笔记并停止服务后再运行 setup.bat。')
      process.exitCode=2
      break
    }
  }
} catch {
  console.error('无法确认 LocalMD 已停止。为避免覆盖使用中的文件，已取消安装。')
  process.exitCode=1
}
