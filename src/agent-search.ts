import {createHash} from 'node:crypto'
import type {FastifyInstance} from 'fastify'
import {z} from 'zod'
import {fail,secret} from './leases.js'
import type {Storage} from './storage.js'
import type {SearchCache} from './search.js'
import {searchMatcher} from './search-matcher.js'
import {agentScanner,type AgentHit} from './agent-search-scan.js'

export const agentSearchRoute='/api/agent/search'
export function agentSearchGrants(enabled:boolean,now=Date.now){
  const grants=new Map<string,number>()
  return {
    issue(){
      if(!enabled)return
      const t=now()
      for(const [key,expiry] of grants)if(expiry<=t)grants.delete(key)
      if(grants.size>=64)return
      const value=secret();grants.set(value,t+30000);return value
    },
    consume(header:unknown){
      if(!enabled)fail(403,'AGENT_DISABLED','本机 Agent 检索未启用。')
      const key=typeof header==='string'&&/^Bearer [\w-]{43}$/.test(header)?header.slice(7):''
      const expiry=grants.get(key);grants.delete(key)
      if(!expiry||expiry<=now())fail(401,'AGENT_AUTH','需要有效的本机 Agent 单次检索授权。')
    }
  }
}
const id=z.string().regex(/^[0-9a-f]{32}$/)
const input=z.strictObject({
  q:z.string().min(1).max(128),regex:z.boolean().default(false),whole:z.boolean().default(false),caseSensitive:z.boolean().default(false),
  rootId:z.string().min(1).max(64).optional(),docId:id.optional(),
  directory:z.string().min(1).max(1024).refine(p=>!p.includes('\\')&&!p.includes(':')&&p.split('/').every(v=>!!v&&v!=='.'&&v!=='..')).optional(),
  section:z.enum(['any','heading','code','body']).default('any'),limit:z.number().int().min(1).max(50).default(12),
  context:z.number().int().min(0).max(64).default(0),cursor:z.string().max(512).optional()
})
const resume=z.strictObject({v:z.literal(1),query:id,docId:id,offset:z.number().int().min(0).max(2*1024*1024),stamp:id.optional()})
type Cursor=z.infer<typeof resume>
const hash=(s:string)=>createHash('sha256').update(s).digest('hex').slice(0,32)
const encode=(c:Cursor)=>Buffer.from(JSON.stringify(c)).toString('base64url')
function decode(value:string,key:string):Cursor{
  try{
    if(!/^[\w-]+$/.test(value))throw Error()
    const c=resume.parse(JSON.parse(Buffer.from(value,'base64url').toString()))
    if(c.query!==key||(c.offset&&!c.stamp))throw Error()
    return c
  }catch{fail(400,'CURSOR','分页标记无效或查询条件已更改。')}
}

export function registerAgentSearch(app:FastifyInstance,files:Storage,cache:()=>SearchCache){
  let active=0
  app.post(agentSearchRoute,{bodyLimit:8192},async(req,reply)=>{
    const opt=input.parse(req.body)
    if(opt.directory&&!opt.rootId)fail(400,'SCOPE','限定目录时须指定 rootId。')
    const {cursor,limit,...query}=opt,qkey=hash(JSON.stringify(query))
    const start=cursor?decode(cursor,qkey):undefined
    const match=searchMatcher(opt.q,opt.regex,opt.caseSensitive,opt.whole)
    if(active>=2)fail(429,'SEARCH_BUSY','已有查询正在进行，请稍后重试。')
    active++
    const abort=new AbortController(),onClose=()=>abort.abort()
    reply.raw.once('close',onClose)
    let engine:ReturnType<typeof agentScanner>|undefined
    try {
      const docs=files.ownerEntries().filter(d=>(!opt.rootId||d.rootId===opt.rootId)&&(!opt.docId||d.docId===opt.docId)&&(!opt.directory||d.path.startsWith(opt.directory+'/')))
        .sort((a,b)=>a.docId<b.docId?-1:a.docId>b.docId?1:0)
      const first=start?docs.findIndex(d=>d.docId===start.docId):0
      if(first<0)fail(409,'CURSOR_STALE','分页位置已变化，请重新查询。')
      const deadline=performance.now()+6000,groups:{docId:string;rootId:string;path:string;pathTruncated?:boolean;hits:AgentHit[]}[]=[]
      let scanned=0,bytes=0,returned=0,spent=0,visited=0,skipped=0,longLines=0,nextCursor:string|null=null
      let reason:'limit'|'responseBudget'|'scanBudget'|null=null
      for(let i=first;i<docs.length;i++){
        const d=docs[i]!,offset=i===first?(start?.offset??0):0
        if(abort.signal.aborted)fail(408,'CANCELLED','查询已取消。')
        const next=(o:number,body?:string)=>encode({v:1,query:qkey,docId:d.docId,offset:o,...(body!==undefined?{stamp:hash(body)}:{})})
        if(visited>=512||performance.now()>=deadline||(bytes>=8*1024*1024&&visited>0)){
          nextCursor=next(0);reason='scanBudget';break
        }
        visited++
        const cap=2*1024*1024
        if(d.size>cap){if(offset)fail(409,'CURSOR_STALE','分页文档已变化。');skipped++;continue}
        const text=await cache().text(files,d.docId,opt.regex?'':opt.q,cap).catch(()=>undefined)
        if(i===first&&start?.stamp&&(text===undefined||start.stamp!==hash(text)))fail(409,'CURSOR_STALE','分页文档已变化，请重新查询。')
        if(text===undefined){skipped++;continue}
        scanned++;bytes+=Math.max(d.size,text.length)
        if(!text)continue
        engine??=agentScanner(match)
        const page=await engine.scan(text,{offset,limit:limit-returned+1,context:opt.context,section:opt.section},deadline-performance.now(),abort.signal)
        longLines+=page.longLines
        const path=d.path.length>512?d.path.slice(0,511).replace(/[\uD800-\uDBFF]$/u,'')+'…':d.path
        const group={docId:d.docId,rootId:d.rootId,path,...(path!==d.path?{pathTruncated:true}:{}),hits:[] as AgentHit[]}
        for(const row of page.rows){
          const cost=Buffer.byteLength(JSON.stringify(row.hit))+1+(group.hits.length?0:Buffer.byteLength(JSON.stringify(group))+1)
          if(returned===limit||spent+cost>16*1024){
            reason=returned===limit?'limit':'responseBudget';nextCursor=next(row.offset,text);break
          }
          group.hits.push(row.hit);returned++;spent+=cost
        }
        if(group.hits.length)groups.push(group)
        if(nextCursor)break
      }
      return {version:1,documents:groups,returned,scanned,skipped,longLines,partial:!!reason||!!skipped||!!longLines,reason,nextCursor}
    }finally{
      reply.raw.off('close',onClose)
      try{await engine?.close()}finally{active--}
    }
  })
}
