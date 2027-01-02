import {agentSearchRoute,agentSearchGrants} from './agent-search.js'
import { registerLibrary } from './library.js'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import type {BrowserGrants} from './browser-grants.js'
import serve from '@fastify/static'
import type {ServerResponse} from 'node:http'
import {readFileSync} from 'node:fs'
import path from 'node:path'
import {z} from 'zod'
import {tableWidthKey,validWidths} from './table-widths.js'
import {Storage} from './storage.js'
import {Leases,fail,secret} from './leases.js'
import {Diagrams,archiveImage,inspectImageForArchive} from './media.js'
import type {Config} from './config.js'
import {LanAccess} from './lan-access.js'
import type {DiagnosticLog} from './logging.js'

const key=z.string().min(1).max(256)
const commit=z.object({token:key,epoch:z.number().int(),baseRev:key,requestId:key,editSeq:z.number().int().nonnegative(),branch:key,unchangedOnly:z.literal(true).optional()})
const readBody=z.object({text:z.string(),baseText:z.string(),baseRev:key,editSeq:z.number().int().nonnegative(),kind:z.enum(['draft','recovery']).optional()})
const common="default-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; "
const mainPolicy=common+"script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob:; frame-src 'self'; frame-ancestors 'none'; connect-src 'self'; worker-src 'self'"
export async function createServer(cfg:Config,log?:DiagnosticLog,logDir?:string,browserGrants?:BrowserGrants){
  const addr='127.0.0.1:'+cfg.server.port, origin='http://'+addr, cookieName='localmd_'+cfg.server.port
  const app=Fastify({bodyLimit:Math.max(6*cfg.ui.maxFileMiB*2+1,cfg.storage.maxImageMiB)*1048576,logger:false})
  const web=path.resolve('dist/web')
  const script=readFileSync(path.join(web,'editor.sha256'),'utf8').trim()
  if(!/^sha256-[A-Za-z0-9+/=]+$/.test(script))throw Error('编辑器哈希不完整，请重新构建')
  const framePolicy=common+"script-src '"+script+"'; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; connect-src 'none'; frame-ancestors 'self'"
  const agentGrants=agentSearchGrants(cfg.agentSearch?.enabled===true)
  const sessions=new Map<string,string>(), tickets=new Map<string,number>()
  const streams=new Map<ServerResponse,string>(),events:string[]=[]
  const instanceId=secret()
  let seq=0
  function broadcast(type:string,data:object={}){
    const msg='id: '+(++seq)+'\ndata: '+JSON.stringify({...data,type,instanceId,seq})+'\n\n'
    events.push(msg)
    if(events.length>1000)events.shift()
    for(const stream of streams.keys())if(!stream.write(msg))stream.end()
  }
  const heartbeat=setInterval(()=>{for(const s of streams.keys())s.write(': ping\n\n')},15000).unref()
  const files=new Storage(cfg,broadcast,log), locks=new Leases(cfg.lease.ttlSeconds*1000,broadcast),uml=new Diagrams(cfg)
  const lan=new LanAccess(cfg,files,()=>{
    const {enabled,error}=lan.state()
    log?.record('lan.status-changed',{reason:error?'unavailable':enabled?'enabled':'disabled'})
    broadcast('lan.status')
  })
  app.addHook('onClose',async()=>{await lan.close()})
  await app.register(cookie)
  app.addContentTypeParser('application/octet-stream',{parseAs:'buffer',bodyLimit:cfg.storage.maxImageMiB*1048576},(_req,body,done)=>done(null,body))
  app.setErrorHandler((error:any,req,res)=>{
    const status=error instanceof z.ZodError?400:error.statusCode??500
    if(status>=500){
      if(log)log.record('http.server-error',{status})
      else console.error('LocalMD request failed',status)
    }
    res.code(status).send({code:error.code??'BAD_REQUEST',message:status===500?'本机服务异常，请查看控制台':error instanceof z.ZodError?'参数格式错误':error.message,requestId:req.id})
  })
  app.addHook('onRequest',async(req,res)=>{
    res.header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer')
      .header('Permissions-Policy','camera=(), microphone=(), geolocation=()')
      .header('Content-Security-Policy',req.routeOptions.url==='/editor.html'||req.url.split('?')[0]==='/editor.html'?framePolicy:mainPolicy)
      .header('Cache-Control','no-store')
    if(req.headers.host!==addr || (req.headers.origin && req.headers.origin!==origin))fail(403,'ORIGIN','仅允许本机同源访问')
    const route=req.routeOptions.url??''
    if(route===agentSearchRoute && req.method==='POST'){
      // This exception is for a single SEARCH-ONLY capability on the private
      // loopback listener. It is never a browser session / CSRF substitute.
      const peer=req.raw.socket.remoteAddress
      if((peer!=='127.0.0.1'&&peer!=='::ffff:127.0.0.1')||req.headers.origin!==undefined||req.headers['sec-fetch-site']!==undefined)
        fail(403,'AGENT_LOCAL','仅限本机非浏览器客户端。')
      agentGrants.consume(req.headers.authorization)
      return
    }
    if(!route.startsWith('/api/'))return
    // The desktop owner API is intentionally open to local programs, but
    // never to remote peers, cross-origin pages (including other local
    // ports), or DNS-rebound hostnames. Native clients omit Fetch Metadata.
    const peer=req.raw.socket.remoteAddress,site=req.headers['sec-fetch-site']
    if((peer!=='127.0.0.1'&&peer!=='::ffff:127.0.0.1')||
        (site!==undefined&&site!=='same-origin'&&site!=='none'))
      fail(403,'ORIGIN','仅允许本机同源访问')
    const writing=!['GET','HEAD'].includes(req.method)
    if(writing && req.headers.origin!==origin)fail(403,'ORIGIN','缺少有效来源')
    if(route==='/api/health'||route==='/api/session')return
    const csrf=sessions.get(req.cookies[cookieName]??'')
    if(!csrf)fail(401,'AUTH','本机会话已失效，请重新连接')
    if(writing && req.headers['x-csrf-token']!==csrf)fail(403,'CSRF','令牌无效')
  })
  await app.register(serve,{root:web,cacheControl:false,index:'index.html'})
  app.get('/api/health',async()=>({ready:true}))
  app.post('/api/session',async(req,res)=>{
    const {ticket,resumeOnly}=z.object({ticket:z.string().max(128).default(''),resumeOnly:z.boolean().default(false)}).parse(req.body)
    if(ticket&&resumeOnly)fail(400,'BAD_REQUEST','恢复会话请求不能携带启动票据')
    let sid=req.cookies[cookieName]??''
    if(ticket){
      const expires=tickets.get(ticket)
      tickets.delete(ticket)
      if(!expires || expires<Date.now())fail(401,'EXPIRED','启动链接已失效，请直接打开本机地址')
      if(!sessions.has(sid)){
        // A valid remembered browser may retain its SID; an unknown/expired
        // cookie is never accepted or fixed by the client inventing it.
        if(!browserGrants?.restore(sid))sid=secret()
        sessions.set(sid,secret())
      }
      browserGrants?.remember(sid)
      // Still a browser-session cookie (no Max-Age/Expires).
      res.setCookie(cookieName,sid,{httpOnly:true,sameSite:'strict',path:'/'})
    }else if(!sessions.has(sid)&&browserGrants?.restore(sid)){
      // Only the same already-authorized browser may restore on a new boot.
      // A new process gets new CSRF and leases; concurrent tabs never rotate
      // the active CSRF again while resuming this same process.
      sessions.set(sid,secret())
    }
    if(!sessions.has(sid)){
      // An authority probe must never create a replacement session for a
      // revoked/stale page. Only opening/reloading a local page (or an
      // explicit local API bootstrap) creates a fresh, independent session.
      if(resumeOnly)fail(401,'AUTH','本机会话已失效，请重新连接')
      sid=secret()
      sessions.set(sid,secret())
      // Fresh localhost sessions require no persisted browser grant. Never
      // reuse a caller-supplied SID or silently create a durable grant.
      res.setCookie(cookieName,sid,{httpOnly:true,sameSite:'strict',path:'/'})
    }
    // Only expose the effective, non-sensitive policy values shown in Settings.
    // Filenames/patterns, local storage paths and tool commands are not needed.
    return {csrf:sessions.get(sid),instanceId,ui:cfg.ui,save:cfg.save,lease:cfg.lease,
      policy:{recursive:cfg.scan.recursive,extensions:cfg.scan.extensions,excludedFiles:cfg.scan.excludeFiles?.length ?? 0,
        excludedDirs:cfg.scan.excludeDirs.length,history:cfg.history}}
  })
  // Explicit owner-only revocation (not exempt from Origin or CSRF).
  // Never report persistent revocation if the verified store cannot update.
  app.post('/api/session/revoke',async(req,res)=>{
    const {all}=z.strictObject({all:z.boolean().default(false)}).parse(req.body??{})
    const sid=req.cookies[cookieName]!
    if((all&&!browserGrants)||(browserGrants&&!browserGrants.revoke(all?undefined:sid)))
      fail(503,'AUTH_STORE','无法确认已撤销持久浏览器授权，请先检查本机授权存储。')
    if(all)sessions.clear();else sessions.delete(sid)
    for(const [stream,owner] of streams)if(all||owner===sid)stream.end()
    res.clearCookie(cookieName,{httpOnly:true,sameSite:'strict',path:'/'})
    return {revoked:true}
  })
  app.get('/api/events',async(req,res)=>{
    const stream=res.raw
    res.hijack()
    stream.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
    stream.write(': ready\n\n')
    const from=Number(req.headers['last-event-id']??(req.query as any).since)
    if(Number.isSafeInteger(from)&&from>=seq-events.length&&from<=seq){
      for(const msg of events.slice(events.length-(seq-from)))stream.write(msg)
    }else stream.write('id: '+seq+'\ndata: '+JSON.stringify({type:'root.status',seq,instanceId})+'\n\n')
    streams.set(stream,req.cookies[cookieName]!);stream.on('close',()=>streams.delete(stream))
  })
  app.get('/api/catalog',async()=>({...await files.catalog(),instanceId,eventSeq:seq}))
  app.get<{Params:{id:string}}>('/api/operations/:id',async req=>files.operation(req.params.id))
  app.post('/api/plantuml',{bodyLimit:cfg.plantuml.maxInputKiB*6144+4096},async(req,res)=>{
    const {docId,source}=z.object({docId:key,source:z.string()}).parse(req.body)
    await files.pathFor(docId)
    return res.type('image/png').send(await uml.render(source))
  })
  const doc='/api/docs/:id'
  type Doc={Params:{id:string,branch:string,version:string}}
  app.get<Doc>(doc,async(req,res)=>{
    const match=req.headers['if-none-match']
    const snap=await files.snapshot(req.params.id,instanceId,typeof match==='string'?match:undefined)
    res.header('ETag',snap.etag)
    return snap.body ?? res.code(304).send()
  })
  app.post<Doc>(doc+'/lease',async req=>{
    const data=z.object({action:z.enum(['renew','acquire','release','takeover']),tabId:key,token:key.optional()}).parse(req.body)
    const id=req.params.id
    return locks.run(id,async()=>{
      if(data.action!=='release')await files.editablePathFor(id)
      return locks.update(id,req.cookies[cookieName]!,data)
    })
  })
  app.get<Doc>(doc+'/table-widths',async req=>files.tableWidths(req.params.id))
  app.put<Doc>(doc+'/table-widths',{bodyLimit:2048},async req=>{
    const id=req.params.id,session=req.cookies[cookieName]!
    const data=z.strictObject({tableKey:z.string().regex(tableWidthKey),widths:z.custom<number[]>(validWidths).nullable(),
      token:key,epoch:z.number().int().positive()}).parse(req.body)
    const valid=()=>{locks.check(id,session,data.token,data.epoch)}
    return locks.run(id,async()=>{valid();await files.setTableWidths(id,data.tableKey,data.widths,valid);return {ok:true}})
  })
  app.put<Doc>(doc+'/edit-protection',async req=>{
    const id=req.params.id,session=req.cookies[cookieName]!
    const {enabled,revision,owner}=z.strictObject({enabled:z.boolean(),revision:z.number().int().nonnegative(),
      owner:z.strictObject({token:key,epoch:z.number().int().positive(),tabId:key}).optional()}).parse(req.body)
    return locks.run(id,async()=>{
      if(owner)locks.checkEditor(id,session,owner)
      else if(locks.occupied(id))fail(409,'BUSY','请在拥有编辑权的标签页设置只读，避免影响尚未保存的内容。')
      const result=await files.setDocumentProtection(id,enabled,revision)
      if(enabled&&owner)locks.releaseExact(id,session,owner)
      return result
    })
  })
  for(const restore of [true,false]){
    app.route<Doc>({method:restore?'POST':'PUT',url:doc+(restore?'/restore':'/content'),handler:async(req,res)=>{
      const id=req.params.id
      const opts=commit.parse(req.body)
      if(restore&&opts.unchangedOnly)fail(400,'BAD_REQUEST','无改动保存仅支持正文核对。')
      const valid=()=>{locks.check(id,req.cookies[cookieName]!,opts.token,opts.epoch)}
      return locks.run(id,async()=>{
        valid()
        const result=restore?await files.restore(id,z.object({version:key}).parse(req.body).version,opts,valid):
          await files.save(id,{...opts,text:z.object({text:z.string()}).parse(req.body).text},valid)
        if(result&&'pending' in result&&result.pending)res.code(202)
        return result
      })
    }})
  }
  app.get<Doc>(doc+'/history',async req=>{await files.pathFor(req.params.id);return files.history(req.params.id)})
  app.get<Doc>(doc+'/history/:version',async req=>{await files.pathFor(req.params.id);return files.version(req.params.id,req.params.version)})
  app.put<Doc>(doc+'/drafts/:branch',async req=>{
    const {id,branch}=req.params
    const data=readBody.parse(req.body)
    if(Math.max(Buffer.byteLength(data.text),Buffer.byteLength(data.baseText))>cfg.ui.maxFileMiB*1048576)fail(413,'TOO_LARGE','草稿超过大小限制')
    return files.putDraft(id,key.parse(branch),data)
  })
  app.delete<Doc>(doc+'/drafts/:branch',async req=>{
    const data=z.object({editSeq:z.number().int().nonnegative(),exact:z.boolean().optional()}).optional().parse(req.body)
    return files.deleteDraft(req.params.id,key.parse(req.params.branch),data?.editSeq,data?.exact)
  })
  app.post<Doc>(doc+'/images',async req=>{
    const id=req.params.id
    if(!Buffer.isBuffer(req.body))fail(400,'IMAGE','需要图片文件')
    const body=req.body
    return locks.run(id,async()=>{
      locks.check(id,req.cookies[cookieName]!,req.headers['x-lease-token'])
      return archiveImage(cfg,await files.editablePathFor(id),body)
    })
  })
  app.get<Doc>(doc+'/images',async(req,res)=>{
    const {path:src}=z.object({path:z.string().max(32768)}).parse(req.query)
    const data=await files.readImage(req.params.id,src)
    const {extension,archive}=await inspectImageForArchive(data)
    try{
      const asset=await archive(cfg,await files.pathFor(req.params.id))
      res.header('X-LocalMD-Asset',encodeURIComponent(asset.path))
    }catch{res.header('X-LocalMD-Archive','unavailable')}
    return res.type('image/'+(extension==='jpg'?'jpeg':extension)).send(data)
  })
  // All owner LAN management routes inherit the existing session/origin/CSRF checks.
  app.get('/api/lan/status',async()=>lan.state())
  app.put('/api/lan/status',async req=>lan.setEnabled(z.strictObject({enabled:z.boolean()}).parse(req.body).enabled))
  app.get<Doc>('/api/lan/folders/:id',async req=>lan.folder(req.params.id))
  app.put<Doc>('/api/lan/folders/:id',async req=>lan.folder(req.params.id,z.strictObject({shared:z.boolean()}).parse(req.body).shared))
  app.get<Doc>('/api/lan/docs/:id',async req=>lan.share(req.params.id))
  app.put<Doc>('/api/lan/docs/:id',async req=>lan.share(req.params.id,z.strictObject({shared:z.boolean()}).parse(req.body).shared))
  registerLibrary(app,cfg,files,locks,cookieName,logDir,log)
  await files.start()
  return {
    app,origin,issueSearchGrant:()=>agentGrants.issue(),
    startLan:()=>lan.start(),
    ticket(){
      for(const [k,v] of tickets)if(v<Date.now())tickets.delete(k)
      const t=secret();tickets.set(t,Date.now()+30000);return origin+'/#'+t
    },
    async close(){
      clearInterval(heartbeat)
      for(const s of streams.keys())s.end()
      await app.close()
      await files.close()
    }
  }
}
