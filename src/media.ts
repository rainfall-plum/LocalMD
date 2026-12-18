import {createHash,randomUUID} from 'node:crypto'
import path from 'node:path'
import {readFile, mkdir, mkdtemp, rm, writeFile, link, unlink, realpath, lstat, rename} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {spawn} from 'node:child_process'
import sharp from 'sharp'
import {fail} from './leases.js'
import type {Config} from './config.js'
import {durableCreate} from './storage/files.js'
const hash=(s:Buffer|string)=>createHash('sha256').update(s).digest('hex')
export async function inspectImage(buf:Buffer){
  try{
    const im=sharp(buf,{limitInputPixels:40e6,failOn:'error',animated:true})
    const m=await im.metadata()
    if(!m.format||!['jpeg','png','gif','webp'].includes(m.format)||m.width*m.height>40e6)throw Error()
    await im.resize(1,1).raw().toBuffer()
    return m.format==='jpeg'?'jpg':m.format
  }catch{ return fail(422,'INVALID_IMAGE','仅支持有效的 PNG、JPEG、GIF 或 WebP，最大 4000 万像素') }
}
function checkImageSize(cfg:Config,buf:Buffer){
  if(buf.length>cfg.storage.maxImageMiB*1048576)fail(413,'LARGE','图片过大')
}

export async function archiveImage(cfg:Config,file:string,buf:Buffer){
  checkImageSize(cfg,buf)
  return archiveValidatedImage(cfg,file,buf,await inspectImage(buf))
}

export async function inspectImageForArchive(buf:Buffer){
  const extension=await inspectImage(buf)
  return {extension,archive:(cfg:Config,file:string)=>{
    checkImageSize(cfg,buf)
    return archiveValidatedImage(cfg,file,buf,extension)
  }}
}

async function archiveValidatedImage(cfg:Config,file:string,buf:Buffer,ext:string){
  const sha=hash(buf)
  const root=cfg.storage.imageDir, dir=path.join(root,sha.slice(0,2))
  await mkdir(dir,{recursive:true})
  if((await realpath(dir)).toLowerCase()!==dir.toLowerCase() || (await lstat(dir)).isSymbolicLink())fail(403,'INVALID_PATH','图片库包含路径重定向')
  const target=path.join(dir,sha+'.'+ext)
  const temp=path.join(dir,randomUUID()+'.tmp')
  if(!existsSync(target)){
    await durableCreate(temp,buf)
    try{await link(temp,target)}catch(e:any){if(e.code!=='EEXIST')throw e}finally{await unlink(temp)}
  }
  const st=await lstat(target)
  if(!st.isFile()||st.size!==buf.length||hash(await readFile(target))!==sha)fail(409,'BAD_IMAGE_STORE','图片库对象不完整')
  const rel=path.relative(path.dirname(file),target)
  return {sha,path:path.isAbsolute(rel)?'localmd-asset:'+sha:rel.split(path.sep).map(s=>encodeURIComponent(s).replaceAll('(','%28').replaceAll(')','%29')).join('/')}
}
export class Diagrams {
  private running=0
  private waiting:Array<()=>void>=[]
  private digest?:Promise<string>
  private renders=new Map<string,Promise<Buffer>>()
  constructor(private cfg:Config){}
  async render(raw:string){
    const p=this.cfg.plantuml
    if(!p.enabled||!existsSync(p.jar))fail(503,'UML_OFF','图表服务未就绪，请运行 setup.bat 或检查配置')
    if(Buffer.byteLength(raw)>p.maxInputKiB*1024)fail(413,'LARGE','图表源码过大')
    let source=raw.trim()
    if(!source || /^\s*!|<img[:\s]|https?:\/\/|%load|%getenv|%file_exists|%dirpath|%filename/im.test(source))fail(422,'UNSAFE','禁止外部资源和预处理指令')
    if(!/^@startuml\b/i.test(source))source='@startuml\n'+source+'\n@enduml'
    if(!/^@startuml[ \t]*\r?\n[\s\S]*\n[ \t]*@enduml$/i.test(source)|| (source.match(/@\s*(start|end)\w+/ig)??[]).length!==2)fail(422,'INVALID_UML','每块仅支持一张 @startuml 图')
    this.digest??=readFile(p.jar).then(hash).catch(error=>{
      this.digest=undefined
      throw error
    })
    const digest=await this.digest
    const cache=path.join(this.cfg.storage.stateDir,'cache','plantuml')
    const key=hash(JSON.stringify([digest,p.dot,p.java,source]))
    const out=path.join(cache,key+'.png')
    const existing=this.renders.get(key)
    if(existing)return existing
    const result=this.renderCached(source,cache,out)
    this.renders.set(key,result)
    try{return await result}finally{this.renders.delete(key)}
  }
  private async renderCached(source:string,cache:string,out:string){
    const limit=this.cfg.plantuml.maxOutputMiB*1048576
    try{
      const st=await lstat(out)
      if(st.isFile() && st.size<=limit){
        const b=await readFile(out)
        if(b.length<=limit && await inspectImage(b)==='png')return b
      }
    }catch{}
    if(this.running>=2){
      if(this.waiting.length>=16)fail(429,'BUSY','图表队列已满')
      await new Promise<void>(resolve=>this.waiting.push(resolve))
    }else this.running++
    try{
      const b=await this.invoke(source)
      if(await inspectImage(b)!=='png')fail(422,'BAD_PNG','图表返回格式异常')
      const encoded=await sharp(b).png().toBuffer()
      if(encoded.length>limit)fail(422,'LARGE','图表编码后过大')
      const tmp=out+'.'+randomUUID()+'.tmp'
      try{
        await mkdir(cache,{recursive:true})
        await writeFile(tmp,encoded,{flag:'wx'})
        // Replace derivative cache only after staging a complete, verified PNG.
        await rename(tmp,out)
      }catch{}finally{await unlink(tmp).catch(()=>{})}
      return encoded
    }finally{
      const waiter=this.waiting.shift()
      if(waiter)waiter() // Transfer the occupied slot directly.
      else this.running--
    }
  }
  private async invoke(source:string){
    const p=this.cfg.plantuml
    const java=[p.java,path.resolve('vendor/java/bin/java.exe'),path.join(process.env.JAVA_HOME??'','bin/java.exe')].find(f=>existsSync(f))??'java.exe'
    const dir=await mkdtemp(path.join(tmpdir(),'LocalMD-'))
    try{
      return await new Promise<Buffer>((resolve,reject)=>{
        const child=spawn(java,['-Djava.awt.headless=true','-DPLANTUML_SECURITY_PROFILE=SANDBOX','-Xmx256m','-jar',p.jar,'-charset','UTF-8','-tpng','-pipe'],{
          cwd:dir,windowsHide:true,shell:false,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,TEMP:dir,TMP:dir,PLANTUML_SECURITY_PROFILE:'SANDBOX',...(existsSync(p.dot)?{GRAPHVIZ_DOT:p.dot}:{})}
        })
        const chunks:Buffer[]=[]
        let size=0,aborted=false
        const stop=()=>{
          if(aborted)return
          aborted=true
          const fallback=()=>{
            if(child.exitCode===null && child.signalCode===null)child.kill()
          }
          if(child.pid && process.platform==='win32' && process.env.SystemRoot){
            const killer=spawn(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/pid',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'})
            killer.once('error',fallback)
            killer.once('close',code=>{if(code!==0)fallback()})
          }
          else child.kill()
        }
        const timer=setTimeout(stop,p.timeoutSeconds*1000)
        child.stdout.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>p.maxOutputMiB*1048576)stop();else chunks.push(chunk)})
        child.stderr.resume()
        child.on('error',()=>{clearTimeout(timer);reject(Object.assign(Error('无法启动 Java，请检查 JAVA_HOME'),{statusCode:503}))})
        child.on('close',code=>{
          clearTimeout(timer)
          if(aborted || code!==0 || !size)reject(Object.assign(Error(aborted?'图表超时或过大':'图表语法错误或 Java 运行失败'),{statusCode:422}))
          else resolve(Buffer.concat(chunks))
        })
        child.stdin.on('error',()=>{});child.stdin.end(source,'utf8')
      })
    }finally{await rm(dir,{recursive:true,force:true,maxRetries:2}).catch(()=>{})}
  }
}
