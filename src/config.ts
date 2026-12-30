import { readFileSync, existsSync, realpathSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { parseDocument } from 'yaml'
import { z } from 'zod'
import { compileDocumentExclusions, documentExclusion } from './document-exclusions.js'

const num = (max = 86400000) => z.number().int().positive().max(max)
const str = z.string().trim().min(1)
const schema = z.strictObject({
  schemaVersion:z.literal(1),
  roots:z.array(z.strictObject({id:str.regex(/^[\p{L}\d_-]{1,64}$/u),path:str,access:z.enum(['edit','read'])})).min(1),
  scan:z.strictObject({recursive:z.boolean(), extensions:z.array(z.enum(['.md','.markdown'])).min(1),excludeDirs:z.array(str), excludeFiles:z.array(documentExclusion).max(128).optional(), settleMs:num(),reconcileSeconds:num(86400),openCheckSeconds:num(86400)}),
  agentSearch:z.strictObject({enabled:z.boolean()}).optional(),
  server:z.strictObject({port:num(65535)}),
  lan:z.strictObject({host:str.default('auto'),port:num(65535).default(17681),sharesFile:str.default('localmd-shares.yaml'),
    tls:z.strictObject({certFile:str,keyFile:str}).optional()}).optional(),
  logging:z.strictObject({
    enabled:z.boolean().default(true),
    maxFileMiB:num(16).default(1),
    retainedFiles:z.number().int().min(0).max(20).default(3)
  }).default({enabled:true,maxFileMiB:1,retainedFiles:3}),
  ui:z.strictObject({navigation:z.literal('tree-and-recent'),openOnStart:z.literal('latest'),mode:z.enum(['wysiwyg','ir','sv']),maxFileMiB:num(128),documentLinks:z.boolean().default(true)}),
  save:z.strictObject({mode:z.enum(['manual','auto']),idleMs:num(),draftDelayMs:num(),draftMaxWaitMs:num()}),
  lease:z.strictObject({heartbeatSeconds:num(3600),ttlSeconds:num(86400)}),
  storage:z.strictObject({stateDir:str,imageDir:str,maxImageMiB:num(64)}),
  history:z.strictObject({maxVersions:num(),maxDays:num(),maxTotalMiB:num()}),
  plantuml:z.strictObject({enabled:z.boolean(),java:str,jar:str,dot:str,timeoutSeconds:num(120),maxInputKiB:num(1024),maxOutputMiB:num(32)})
})
export type Config = z.infer<typeof schema>
export const project = process.cwd()
function parse(file:string) {
  const raw=readFileSync(file,'utf8')
  if (Buffer.byteLength(raw)>262144) throw Error('配置文件超过 256 KiB')
  const doc=parseDocument(raw,{uniqueKeys:true})
  if(doc.errors.length || doc.warnings.length) throw Error('YAML 配置无法读取，请检查缩进、重复字段及路径引号：\n'+[...doc.errors,...doc.warnings].join('\n'))
  const obj=doc.toJS({maxAliasCount:0})
  if(!obj||typeof obj!=='object'||Array.isArray(obj)) throw Error('配置应为 YAML 对象')
  return obj
}
export function loadConfig(file=path.join(project,'localmd.yaml')):Config {
  const defaults=parse(path.join(project,'localmd.example.yaml')), input=parse(file)
  if(!input.roots) throw Error('请先配置 roots 文档目录')
  const merged={...defaults,...input}
  for(const key of Object.keys(defaults)) {
    if(input[key] && typeof input[key]==='object' && !Array.isArray(input[key]) && key!=='roots')
      merged[key]={...defaults[key],...input[key]}
  }
  const validated=schema.safeParse(merged)
  if(!validated.success){
    const reasons=validated.error.issues.map(issue=>{
      const field=issue.path.map(String).join('.')||'根配置'
      switch(issue.code){
        case 'unrecognized_keys': return field+'：未知字段 '+issue.keys.join('、')
        case 'invalid_type': return field+'：字段缺失或类型不正确'
        case 'too_small': return field+'：为空或小于允许范围'
        case 'too_big': return field+'：大于允许范围'
        default: return field+'：值不受支持，请对照 localmd.example.yaml'
      }
    })
    throw Error('LocalMD 配置有误：\n'+reasons.join('\n'))
  }
  const cfg=validated.data
  compileDocumentExclusions(cfg.scan.excludeFiles) // reject invalid regex before opening roots or state
  if(cfg.lease.ttlSeconds<3*cfg.lease.heartbeatSeconds || cfg.save.draftDelayMs>cfg.save.draftMaxWaitMs) throw Error('请检查租约或草稿时间设置')
  // Packaged Windows shells may virtualize LocalAppData without a junction.
  // Keep component-by-component symlink checks even for the private state directory.
  const absolute=(s:string,privateState=false)=>{
    s=s.replace(/%(LOCALAPPDATA|JAVA_HOME)%/g,(_,key)=>process.env[key]??'%'+key+'%')
    if(!/^[a-z]:[\\/]/i.test(s) || /[:*?"<>|%]/.test(s.slice(2)))throw Error('需要本机绝对路径：'+s)
    const p=path.resolve(s)
    if(p===path.parse(p).root)throw Error('禁止使用盘符根目录')
    for(let dir=p;dir!==path.dirname(dir);dir=path.dirname(dir)){
      if(existsSync(dir) && (lstatSync(dir).isSymbolicLink() || (privateState?realpathSync(dir):realpathSync.native(dir)).toLowerCase()!==dir.toLowerCase()))throw Error('目录不能通过链接或路径别名访问：'+dir)
    }
    return p
  }
  // Resolve LAN files against THIS profile, not the process cwd.
  cfg.lan ??= {host:'auto',port:17681,sharesFile:'localmd-shares.yaml'}
  const fromConfig=(value:string)=>absolute(path.resolve(path.dirname(file),value))
  cfg.lan.sharesFile=fromConfig(cfg.lan.sharesFile)
  const sameFile=(a:string,b:string)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase()
  if(!/\.ya?ml$/i.test(cfg.lan.sharesFile)||sameFile(cfg.lan.sharesFile,file)||sameFile(cfg.lan.sharesFile,path.join(project,'localmd.example.yaml')))
    throw Error('局域网共享名单必须使用独立的 YAML 文件')
  if(cfg.lan.tls){
    cfg.lan.tls.certFile=fromConfig(cfg.lan.tls.certFile)
    cfg.lan.tls.keyFile=fromConfig(cfg.lan.tls.keyFile)
    if([cfg.lan.tls.certFile,cfg.lan.tls.keyFile].some(p=>sameFile(p,cfg.lan!.sharesFile)))throw Error('证书和共享名单不能使用同一文件')
  }
  const ids=new Set<string>(), dirs:string[]=[]
  for(const root of cfg.roots){
    if(ids.has(root.id))throw Error('重复目录 ID：'+root.id)
    ids.add(root.id);root.path=absolute(root.path);dirs.push(root.path)
  }
  for(const key of ['stateDir','imageDir'] as const){
    cfg.storage[key]=absolute(cfg.storage[key],key==='stateDir');dirs.push(cfg.storage[key])
  }
  for(const x of dirs)for(const y of dirs)if(x!==y && (y.toLowerCase()+path.sep).startsWith(x.toLowerCase()+path.sep))throw Error('目录不能相互包含：'+x+' / '+y)
  if(new Set(dirs.map(d=>d.toLowerCase())).size!==dirs.length)throw Error('配置目录不能重复')
  for(const key of ['java','dot','jar'] as const) cfg.plantuml[key]=path.resolve(project,cfg.plantuml[key].replace('%JAVA_HOME%',process.env.JAVA_HOME??'vendor/java'))
  return cfg
}
