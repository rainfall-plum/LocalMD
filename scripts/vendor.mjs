import { createHash } from 'node:crypto'
import { mkdirSync,readFileSync,existsSync,writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const version='1.2026.10'
const expected='71972b58fe9208a78bbed614c806042b8404ca5f24022581d986bd9a1cc9463e'
const file='vendor/plantuml/plantuml.jar'
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const valid=()=>existsSync(file)&&digest(readFileSync(file))===expected
if(!valid()){
  if(process.argv.includes('--offline'))throw Error('PlantUML 文件校验失败')
  mkdirSync('vendor/plantuml',{recursive:true})
  for(const repo of ['https://repo.maven.apache.org/maven2','https://maven.aliyun.com/repository/central']){
    try{
      const url=repo+'/net/sourceforge/plantuml/plantuml/'+version+'/plantuml-'+version+'.jar'
      console.log('Downloading',url)
      const res=await fetch(url,{signal:AbortSignal.timeout(180000)})
      if(!res.ok)throw Error('HTTP '+res.status)
      const bytes=Buffer.from(await res.arrayBuffer())
      if(digest(bytes)!==expected)throw Error('SHA-256 mismatch')
      writeFileSync(file,bytes,{flush:true})
      break
    }catch(e){console.warn(e.message)}
  }
}
if(!valid())throw Error('无法准备 PlantUML，请检查网络后重试')
const java=(process.env.JAVA_HOME?process.env.JAVA_HOME+'/bin/java.exe':'java')
const result=spawnSync(java,['-DPLANTUML_SECURITY_PROFILE=SANDBOX','-jar',file,'-tpng','-pipe'],{input:'@startuml\nAlice -> Bob\n@enduml\n',windowsHide:true,timeout:20000})
if(result.status!==0||result.stdout?.toString('ascii',1,4)!=='PNG')console.warn('Java self-test failed. Set JAVA_HOME for PlantUML.')
else console.log('PlantUML',version,'OK')
