import {createHash} from 'node:crypto'
import type {FastifyInstance} from 'fastify'
import {z} from 'zod'
import {fail,secret} from './leases.js'
import type {Storage} from './storage.js'
import type {SearchCache} from './search.js'
import {searchMatcher} from './search-matcher.js'
import {agentScanner,AGENT_MAX_LINE_CHARS,type AgentHit} from './agent-search-scan.js'
import {AGENT_MIN_CHARS,AGENT_DEFAULT_CHARS,AGENT_MAX_CHARS} from './agent-search-limits.js'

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
  section:z.enum(['any','heading','code','body']).default('any'),maxChars:z.number().int().min(AGENT_MIN_CHARS).max(AGENT_MAX_CHARS).default(AGENT_DEFAULT_CHARS),
  context:z.number().int().min(0).max(64).default(0),cursor:z.string().max(512).optional()
})
const resume=z.strictObject({v:z.literal(1),query:id,docId:id,offset:z.number().int().min(0).max(2*1024*1024),stamp:id.optional()})
type Cursor=z.infer<typeof resume>
const hash=(s:string)=>createHash('sha256').update(s).digest('hex').slice(0,32)
// Fixed-size binary cursors leave more of small response budgets for actual
// hits. They carry the same resume witnesses as the original JSON cursor.
const encode=(c:Cursor)=>{
  const b=Buffer.alloc(c.stamp?53:37);b[0]=1
  Buffer.from(c.query,'hex').copy(b,1)
  Buffer.from(c.docId,'hex').copy(b,17)
  b.writeUInt32BE(c.offset,33)
  if(c.stamp)Buffer.from(c.stamp,'hex').copy(b,37)
  return b.toString('base64url')
}
function decode(value:string,key:string):Cursor{
  try{
    if(!/^[\w-]+$/.test(value))throw Error()
    const raw=Buffer.from(value,'base64url')
    // Retain compatibility with cursors issued before maxChars was added.
    const c=resume.parse(raw[0]===1&&(raw.length===37||raw.length===53)?
      {v:1,query:raw.subarray(1,17).toString('hex'),docId:raw.subarray(17,33).toString('hex'),offset:raw.readUInt32BE(33),
        ...(raw.length===53?{stamp:raw.subarray(37).toString('hex')}:{})}:JSON.parse(raw.toString()))
    if(c.query!==key||(c.offset&&!c.stamp))throw Error()
    return c
  }catch{fail(400,'CURSOR','分页标记无效或查询条件已更改。')}
}

const rowBudget=512,fileBudget=512,docByteBudget=2*1024*1024
type Reason='responseBudget'|'scanBudget'|'rowBudget'|null
type Group={docId:string;rootId:string;path:string;pathTruncated?:true;hits:AgentHit[]}
type Stats={returned:number;scanned:number;skipped:number;longLines:number}
const response=(documents:Group[],stats:Stats,reason:Reason,nextCursor:string|null)=>({version:1,documents,...stats,
  partial:!!reason||!!stats.skipped||!!stats.longLines,reason,nextCursor})
const chars=(value:unknown)=>JSON.stringify(value).length
// Reserve conservative metadata capacity for all possible later outcomes,
// including one full resume cursor. Actual serialization is checked again at
// the end. Track only incremental serialized group/row lengths (O(rows)).
const reserve=chars({...response([],{
  returned:rowBudget,scanned:fileBudget,skipped:fileBudget,longLines:fileBudget*(docByteBudget+1)
},'responseBudget',encode({v:1,query:'0'.repeat(32),docId:'0'.repeat(32),offset:docByteBudget,stamp:'0'.repeat(32)})),partial:false})

// Smallest possible wire hit (no metadata, heading/context or group cost).
// This intentionally underestimates every real record, so a cheap lookahead
// still contains the first row that does not fit, even for compactFirst.
const minHitChars=chars({line:1,column:1,length:1,match:'',section:'body'})
function prefix(value:string,length:number){
  if(value.length<=length)return value
  return value.slice(0,length).replace(/[\uD800-\uDBFF]$/u,'')
}
function pathPreview(group:Group,length:number):Group{
  const value=group.path
  if(value.length<=length)return group
  return {...group,path:prefix(value,length-1)+'…',pathTruncated:true}
}
// A tiny budget must never trap the caller on the same first hit. Preserve
// its source locator, then reduce only display material. If even a minimal
// complete record cannot fit, fail explicitly and ask for a larger budget.
function compactFirst(group:Group,hit:AgentHit,maxChars:number){
  const {heading,before,after,...minimal}=hit
  const detail:AgentHit={...minimal,...(heading!==undefined||before!==undefined||after!==undefined?{detailTruncated:true as const}:{})}
  for(const pathLength of [256,96,32,1]){
    const g=pathPreview(group,pathLength)
    for(const h of [hit,detail,...[32,8,2].map(cap=>{
      // Keep at least one full scalar; a split astral character is never emitted.
      const match=prefix(detail.match,cap)
      return {...detail,match,...(match!==detail.match?{matchTruncated:true as const}:{})}
    })]){
      if(chars({...g,hits:[h]})<=maxChars-reserve)return {group:g,hit:h}
    }
  }
  fail(400,'MAX_CHARS_TOO_SMALL','字符预算不足以返回单个定位项，请增大 maxChars。')
}

export function registerAgentSearch(app:FastifyInstance,files:Storage,cache:()=>SearchCache){
  let active=0
  app.post(agentSearchRoute,{bodyLimit:8192},async(req,reply)=>{
    const opt=input.parse(req.body)
    if(opt.directory&&!opt.rootId)fail(400,'SCOPE','限定目录时须指定 rootId。')
    const {cursor,maxChars,...query}=opt,qkey=hash(JSON.stringify(query))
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
      const deadline=performance.now()+6000,groups:Group[]=[]
      let scanned=0,bytes=0,returned=0,spent=0,visited=0,skipped=0,longLines=0,nextCursor:string|null=null
      let reason:Reason=null
      for(let i=first;i<docs.length;i++){
        const d=docs[i]!,offset=i===first?(start?.offset??0):0
        if(abort.signal.aborted)fail(408,'CANCELLED','查询已取消。')
        const resumeStamp=i===first?start?.stamp:undefined
        const next=(o:number,body?:string)=>encode({v:1,query:qkey,docId:d.docId,offset:o,...(body!==undefined?{stamp:resumeStamp??hash(body)}:{})})
        if(visited>=fileBudget||performance.now()>=deadline||(bytes>=8*1024*1024&&visited>0)){
          nextCursor=next(0);reason='scanBudget';break
        }
        visited++
        const cap=docByteBudget
        if(d.size>cap){if(resumeStamp)fail(409,'CURSOR_STALE','分页文档已变化。');skipped++;continue}
        const text=await cache().text(files,d.docId,opt.regex?'':opt.q,cap,AGENT_MAX_LINE_CHARS).catch(()=>undefined)
        if(resumeStamp&&(text===undefined||resumeStamp!==hash(text)))fail(409,'CURSOR_STALE','分页文档已变化，请重新查询。')
        if(text===undefined){skipped++;continue}
        scanned++;bytes+=Math.max(d.size,text.length)
        if(!text)continue
        engine??=agentScanner(match)
        // Limit work/IPC to rows this response could consume plus one lookahead.
        const limit=Math.min(rowBudget-returned,Math.floor((maxChars-reserve-spent)/minHitChars))+1
        const page=await engine.scan(text,{offset,limit,context:opt.context,section:opt.section},deadline-performance.now(),abort.signal)
        let omitted=page.longLines
        let group=pathPreview({docId:d.docId,rootId:d.rootId,path:d.path,hits:[]},512)
        // Documents brackets are already included in reserve. Empty group's
        // braces/fields plus each row and delimiter are counted exactly.
        for(const row of page.rows){
          let hit=row.hit
          const cost=()=>chars(hit)+(group.hits.length?1:chars(group)+(groups.length?1:0))
          if(returned===rowBudget){
            omitted=row.longLinesBefore??0;reason='rowBudget';nextCursor=next(row.offset,text);break
          }
          let rowCost=cost()
          if(reserve+spent+rowCost>maxChars){
            if(returned){
              omitted=row.longLinesBefore??0;reason='responseBudget';nextCursor=next(row.offset,text);break
            }
            const compact=compactFirst(group,hit,maxChars)
            group=compact.group;hit=compact.hit;rowCost=cost()
          }
          spent+=rowCost;group.hits.push(hit);returned++
        }
        longLines+=omitted
        if(group.hits.length)groups.push(group)
        if(nextCursor)break
      }
      const body=JSON.stringify(response(groups,{returned,scanned,skipped,longLines},reason,nextCursor))
      // Send the exact measured JSON, not a framework-reserialized approximation.
      if(body.length>maxChars)fail(500,'RESPONSE_BUDGET','检索结果超出字符预算。')
      return reply.type('application/json; charset=utf-8').send(Buffer.from(body,'utf8'))
    }finally{
      reply.raw.off('close',onClose)
      try{await engine?.close()}finally{active--}
    }
  })
}
