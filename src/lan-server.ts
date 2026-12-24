import Fastify, { type FastifyInstance } from 'fastify'
import { createReadStream, readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { Storage } from './storage.js'
import { imageTargets, imageReadPath } from './image-refs.js'
import { inspectImage } from './media.js'
import { allows, type LanPolicy, type SharePolicy } from './lan-policy.js'
import { hash as hashContent } from './storage/files.js'
import { classifyPeer, type LanInterface } from './lan-network.js'

type Store=Pick<Storage,'publishedMeta'|'publishedEntries'|'publishedGeneration'|'readPublished'|'confirmPublished'|'readImage'>
type Net={nic:LanInterface,port:number,localAddress:string,tls?:{key:Buffer,cert:Buffer}}
type Options={files:Store,policy:LanPolicy,web?:string,network?:Net}
const pagePolicy="default-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob:; frame-src 'self'; frame-ancestors 'none'; connect-src 'self'; worker-src 'self'"
const errors=(status:number)=>Object.assign(new Error('Unavailable'),{statusCode:status})
const mimes:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.png':'image/png'}
type Entry=ReturnType<Store['publishedMeta']>
const publicDoc=(m:Entry)=>({id:m.docId,rootId:m.rootId,path:m.path,title:path.posix.basename(m.path)})
const order=(a:string,b:string)=>a<b?-1:a>b?1:0
const validator=(header?:string)=>header
  ? (tag:string)=>header.split(',').some(v=>v.trim().replace(/^W\//,'')===tag)
  : undefined
type PublicCatalog={roots:{id:string}[];docs:ReturnType<typeof publicDoc>[]}

/** Only expose the visitor's built dependency graph, not the owner entry or source maps. */
function builtAssets(web:string){
  const allowed=new Set<string>(['/visitor.html','/editor.html','/favicon.svg','/mark.svg'])
  function discover(rel:string){
    const content=readFileSync(path.join(web,rel),'utf8')
    const rx=/["'(]((?:\/?assets\/|\.\/)?[a-zA-Z0-9_-]+-[a-zA-Z0-9_-]{6,}\.(?:js|css|woff2?|ttf|svg|png))(?=["')])/g
    for(const match of content.matchAll(rx)){
      const file='/assets/'+path.posix.basename(match[1])
      if(allowed.has(file))continue
      allowed.add(file)
      if(/\.(?:css|js)$/.test(file))discover(file)
    }
  }
  discover('/visitor.html')
  return allowed
}

export async function createVisitorRoutes({files,policy,web=path.resolve('dist/web'),network}:Options):Promise<FastifyInstance>{
  const app:FastifyInstance=network?.tls ? Fastify({https:network.tls,bodyLimit:1024,logger:false}) as unknown as FastifyInstance : Fastify({bodyLimit:1024,logger:false})
  // This instance has no cookies, editor sessions, write handlers, archives or event stream.
  const host=network?network.nic.address+':'+network.port:undefined
  const origin=network?new URL((network.tls?'https://':'http://')+host).origin:undefined
  const canonicalHost=origin?new URL(origin).host:undefined
  const hash=readFileSync(path.join(web,'editor.sha256'),'utf8').trim()
  if(!/^sha256-[A-Za-z0-9+/=]+$/.test(hash))throw Error('编辑器未构建')
  const frame="default-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; script-src '"+hash+"'; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; connect-src 'none'; frame-ancestors 'self'"
  const assets=builtAssets(web)
  const active=async()=>{
    const p=await policy.read()
    if(!p.enabled)throw errors(404)
    return p
  }
  const findVisible=(id:string,rule:SharePolicy)=>{
    if(!/^[0-9a-f]{32}$/.test(id))throw errors(404)
    const meta=files.publishedMeta(id)
    if(!allows(rule,meta.rootId,meta.path))throw errors(404)
    return publicDoc(meta)
  }
  let catalog:{policy:SharePolicy;generation:number;payload:string;etag:string}|undefined
  // Cache only parsed targets for a few recently read public documents. The stamp,
  // current saved content, and rule are checked before bytes are ever returned.
  let refs:{id:string;etag:string;paths:Set<string>}|undefined
  app.setErrorHandler((error,_,res)=>{
    const code=(error as {statusCode?:number}).statusCode
    const status=(error as {code?:string}).code==='PATH_IDENTITY_CONFLICT'?404:typeof code==='number'&&code>=400&&code<500?code:503
    return res.code(status).send({message:status===503?'共享暂不可用':'无法读取此内容'})
  })
  app.setNotFoundHandler((_,res)=>res.code(404).send({message:'未找到共享内容'}))
  app.addHook('onRequest',async(req,res)=>{
    const route=req.url.split('?')[0]
    res.header('Cache-Control','no-store').header('X-Content-Type-Options','nosniff').header('Referrer-Policy','no-referrer')
      .header('Permissions-Policy','camera=(), microphone=(), geolocation=()').header('Content-Security-Policy',route==='/editor.html'?frame:pagePolicy)
    if(req.method!=='HEAD'&&req.method!=='GET')throw errors(405)
    if(network){
      if((req.headers.host!==host&&req.headers.host!==canonicalHost)||req.headers.origin&&req.headers.origin!==origin)throw errors(403)
      const kind=classifyPeer(req.socket.remoteAddress,req.socket.localAddress,network.nic)
      if(kind==='denied')throw errors(403)
      if(kind==='host'&&(route==='/'||route==='/visitor.html')){
        const doc=new URL(req.url,origin).searchParams.get('doc')
        return res.redirect(network.localAddress+'/'+(doc&&/^[0-9a-f]{32}$/.test(doc)?'?doc='+doc:''))
      }
    }else{
      // Fixtures may bind an ephemeral loopback port. Omission is never a way to expose a public listener.
      const addr=req.socket.remoteAddress?.replace(/^::ffff:/,'')
      if(addr&&addr!=='127.0.0.1'&&addr!=='::1')throw errors(403)
    }
  })
  app.get('/api/visitor/catalog',async(req,res)=>{
    const policy=await active(), generation=files.publishedGeneration
    if(!catalog||catalog.policy!==policy||catalog.generation!==generation){
      const docs=files.publishedEntries().filter(m=>allows(policy,m.rootId,m.path)).map(publicDoc)
        .sort((a,b)=>order(a.rootId,b.rootId)||order(a.path,b.path))
      const data:PublicCatalog={roots:[...new Set(docs.map(d=>d.rootId))].map(id=>({id})),docs}
      const payload=JSON.stringify(data)
      catalog={policy,generation,payload,etag:'"'+hashContent(payload)+'"'}
    }
    res.header('ETag',catalog.etag)
    if(validator(req.headers['if-none-match'])?.(catalog.etag))return res.code(304).send()
    return res.type('application/json; charset=utf-8').send(catalog.payload)
  })
  type Doc={Params:{id:string}}
  app.get<Doc>('/api/visitor/docs/:id',async(req,res)=>{
    const id=req.params.id, match=validator(req.headers['if-none-match'])
    findVisible(id,await active())
    let snap=await files.readPublished(id,match)
    // File- and policy-based checks remain authoritative after asynchronous reads.
    if(!await files.confirmPublished(id,snap.stamp)){
      findVisible(id,await active())
      snap=await files.readPublished(id,match)
      if(!await files.confirmPublished(id,snap.stamp))throw errors(409)
    }
    const meta=findVisible(id,await active())
    res.header('ETag',snap.etag)
    return snap.body?{...meta,...snap.body}:res.code(304).send()
  })
  app.get<Doc & {Querystring:{path?:string}}>('/api/visitor/docs/:id/images',async(req,res)=>{
    const id=req.params.id, source=req.query.path
    if(typeof source!=='string'||!source||source.length>8192)throw errors(404)
    findVisible(id,await active())
    const saved=refs?.id===id?refs:undefined
    const doc=await files.readPublished(id,saved?tag=>saved.etag===tag:undefined)
    const targets=doc.body?new Set(imageTargets(doc.body.text).map(t=>imageReadPath(t.path))):saved!.paths
    // Keep the cache bounded regardless of the number of refs or filename length.
    if(doc.body&&targets.size<=256&&[...targets].every(t=>t.length<=512))refs={id,etag:doc.etag,paths:targets}
    if(!targets.has(source))throw errors(404)
    const buf=await files.readImage(id,source)
    const type=await inspectImage(buf)
    // If the document is edited/deleted or sharing removed during decoding, don't serve the old image.
    if(!await files.confirmPublished(id,doc.stamp))throw errors(404)
    findVisible(id,await active())
    return res.type('image/'+(type==='jpg'?'jpeg':type)).send(buf)
  })
  for(const asset of ['/',...assets]){
    const file=asset==='/'?'/visitor.html':asset
    const filename=path.join(web,file)
    app.get(asset,async(_,res)=>{
      await active()
      try{
        const info=await stat(filename)
        if(!info.isFile())throw errors(404)
        return res.header('Content-Length',info.size).type(mimes[path.extname(file)]??'application/octet-stream').send(createReadStream(filename))
      }catch{throw errors(404)}
    })
  }
  return app
}
