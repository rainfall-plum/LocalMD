import {request} from 'node:http'
import {AGENT_MAX_RESPONSE_BYTES,AGENT_DEFAULT_CHARS,AGENT_MIN_CHARS,AGENT_MAX_CHARS} from './agent-search-limits.js'
import {controlRequest} from './local-control.js'

/** Native bridge: accept one bounded JSON request on stdin, emit only the
 * search response (or an error code). Never expose either credential to stdout,
 * argv, URLs, browser storage, an HTTP redirect, or the calling agent. */
export async function runAgentSearch(pipe:string,ownerKey:string){
  if(!ownerKey)throw Object.assign(Error('服务未运行，或不属于此配置。'),{code:'UNAVAILABLE'})
  const chunks:Buffer[]=[];let size=0
  for await(const chunk of process.stdin){
    const b=Buffer.from(chunk);size+=b.length
    if(size>8192)throw Object.assign(Error('JSON 请求超过 8 KiB。'),{code:'TOO_LARGE'})
    chunks.push(b)
  }
  const body=Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,'')
  try{JSON.parse(body)}catch{throw Object.assign(Error('请通过标准输入传入一条 UTF-8 JSON 请求。'),{code:'BAD_REQUEST'})}
  const grant=await controlRequest(pipe,ownerKey,'agent-search')
  if(grant.kind!=='search')throw Object.assign(Error(grant.kind==='search-disabled'?'请在本机配置启用 agentSearch.enabled 并重启服务。':'无法取得当前服务的本机检索授权。'),{code:grant.kind==='search-disabled'?'AGENT_DISABLED':'UNAVAILABLE'})
  const result=await requestAgentSearch(grant,body)
  process.stdout.write(result.text+'\n');if(!result.ok)process.exitCode=1
}

/** Only called with a one-use grant from the private channel. Exported so
 * transport tests can exercise this exact HTTP path against a fixture server. */
export async function requestAgentSearch(grant:{port:number;bearer:string},body:string){
  const query=JSON.parse(body) as {maxChars?:unknown}|null
  // Pin the literal loopback socket. Ignore system/Node proxy settings and
  // redirects: neither bearer nor query may ever reach another listener.
  return new Promise<{ok:boolean;text:string}>((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:grant.port,method:'POST',path:'/api/agent/search',agent:false,
      headers:{'content-type':'application/json',authorization:'Bearer '+grant.bearer},
      signal:AbortSignal.timeout(10000)},res=>{
      let total=0;const data:Buffer[]=[]
      res.on('data',(chunk:Buffer)=>{total+=chunk.length;if(total>AGENT_MAX_RESPONSE_BYTES){res.destroy(Error('响应超出限制'));return}data.push(chunk)})
      res.once('error',reject)
      res.once('end',()=>{
        try{
          const text=Buffer.concat(data).toString('utf8');JSON.parse(text)
          const cap=query?.maxChars??AGENT_DEFAULT_CHARS
          if(res.statusCode===200&&(typeof cap!=='number'||!Number.isInteger(cap)||cap<AGENT_MIN_CHARS||cap>AGENT_MAX_CHARS||text.length>cap))
            throw Error('检索结果超出字符预算')
          resolve({ok:res.statusCode===200,text})
        }
        catch{reject(Error('响应无效'))}
      })
    })
    req.once('error',reject);req.end(body)
  })
}
