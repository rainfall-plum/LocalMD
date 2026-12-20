// Standalone Windows preview of the real visitor UI; never starts the owner or LAN service.
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { stringify } from 'yaml'

const root=fileURLToPath(new URL('../',import.meta.url))
process.chdir(root)
const built=name=>new URL('../dist/server/'+name+'.js',import.meta.url)
const web=path.join(root,'dist','web')
const dirPrefix='LocalMD-visitor-preview-'
let dir,files,service,lines
let stop
const stopped=new Promise(resolve=>{stop=resolve})
process.once('SIGINT',stop);process.once('SIGTERM',stop)
try {
  try { await Promise.all([access(built('lan-server')),access(path.join(web,'visitor.html')),access(path.join(web,'editor.sha256'))]) }
  catch { throw Error('请在 LocalMD 项目目录执行 npm run build，然后重新运行预览。') }
  const [{loadConfig},{Storage},{LanPolicy},{createVisitorRoutes}]=await Promise.all(['config','storage','lan-policy','lan-server'].map(name=>import(built(name))))
  dir=await mkdtemp(path.join(await realpath(os.tmpdir()),dirPrefix))
  const notes=path.join(dir,'notes'),stateDir=path.join(dir,'state'),imageDir=path.join(dir,'images')
  const configFile=path.join(dir,'preview.yaml'),sharesFile=path.join(dir,'shares.yaml')
  await mkdir(path.join(notes,'示例'),{recursive:true})
  const rootId='演示'
  await Promise.all([
    writeFile(path.join(notes,'示例','快速入门.md'),'# 欢迎使用访客预览\n\n这是独立的只读演示，不会显示或更改你的笔记。\n\n用左侧搜索查找「排班」，或打开阅读设置调整显示方式。\n'),
    writeFile(path.join(notes,'示例','排班表.md'),'# 本周排班\n\n| 日期 | 工作 |\n| --- | --- |\n| 周一 | 整理书架 |\n| 周五 | 盘点物资 |\n\n> 本表使用虚构数据。\n'),
    writeFile(path.join(notes,'未共享.md'),'# 未共享示例\n'),
    writeFile(configFile,stringify({roots:[{id:rootId,path:notes,access:'read'}],storage:{stateDir,imageDir},lan:{sharesFile},plantuml:{enabled:false}})),
    writeFile(sharesFile,stringify({version:1,enabled:true,files:[],folders:[{root:rootId,path:'示例'}],excludeFiles:[]}))
  ])
  files=new Storage(loadConfig(configFile))
  await files.start()
  service=await createVisitorRoutes({files,policy:new LanPolicy(sharesFile),web})
  // The production owner redirect and LAN policy are untouched: this separate server only binds loopback.
  const url=await service.listen({host:'127.0.0.1',port:0})
  if(service.server.address()?.address!=='127.0.0.1')throw Error('预览没有绑定回环地址，已退出。')
  lines=createInterface({input:process.stdin,terminal:false})
  lines.once('line',stop);lines.once('close',stop)
  console.log('访客预览（仅本机、示例文档）：'+url+'/')
  console.log('将上面的地址粘贴到浏览器。回到终端按 Enter 或 Ctrl+C 结束预览。')
  await stopped
} catch(error) {
  console.error('无法启动访客预览：',error.message);process.exitCode=1
} finally {
  lines?.close()
  try {await service?.close()} finally {
    try {await files?.close()} finally {
      if(dir&&path.dirname(dir)===await realpath(os.tmpdir())&&path.basename(dir).startsWith(dirPrefix)){
        await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100})
      }
    }
  }
}
