import type { FastifyInstance } from 'fastify'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Config } from './config.js'
import type { Storage } from './storage.js'
import { fail } from './leases.js'
import { LanPolicy, allows, folderState } from './lan-policy.js'
import { chooseLanInterface } from './lan-network.js'
import { createVisitorRoutes } from './lan-server.js'

export class LanAccess {
  readonly policy:LanPolicy
  readonly localAddress:string
  private readonly conf:NonNullable<Config['lan']>
  private listener?:FastifyInstance
  private boundAddress=''
  private boundScope=''
  private error?:string
  private configuredEnabled?:boolean
  private poll?:NodeJS.Timeout
  private busy:Promise<unknown>=Promise.resolve()
  private scheduled=false
  private closed=false
  // Stop takes priority even if a malformed/unwritable policy cannot be persisted.
  private heldOff=false
  private confirmed:ReturnType<LanAccess['view']>
  constructor(cfg:Config,private files:Storage,private readonly statusChanged:()=>void=()=>{}){
    this.localAddress='http://127.0.0.1:'+cfg.server.port
    // loadConfig resolves against the actual YAML. Embedders can also supply a raw
    // example-derived config without a profile path; normalize it before constructing
    // the store. Such instances stay unarmed unless they explicitly call startLan().
    const opts=cfg.lan??{host:'auto',port:17681,sharesFile:path.join(cfg.storage.stateDir,'localmd-shares.yaml')}
    this.conf={...opts,sharesFile:path.resolve(opts.sharesFile)}
    this.policy=new LanPolicy(this.conf.sharesFile)
    this.confirmed=this.view()
  }
  private publish(){
    const next=this.view(), was=this.confirmed
    if(was.enabled===next.enabled && was.address===next.address &&
       was.requestedEnabled===next.requestedEnabled && was.error===next.error)return
    this.confirmed=next
    if(!this.closed){
      // A disconnected notification stream cannot undo a confirmed listener change.
      try{this.statusChanged()}catch{ /* reopened owner controls read the snapshot again */ }
    }
  }
  private serial<T>(fn:()=>Promise<T>):Promise<T>{
    // Only lifecycle work enters this queue. Publish one coherent display snapshot
    // on success or rollback, never the halfway state of an asynchronous transition.
    const run=this.busy.then(fn).finally(()=>this.publish())
    this.busy=run.catch(()=>{})
    return run
  }
  private async halt(){
    const app=this.listener
    this.listener=undefined;this.boundAddress='';this.boundScope=''
    if(app){
      const closing=app.close()
      app.server.closeAllConnections()
      await closing
    }
  }
  private async sync(){
    if(this.closed)return
    let requested:boolean|undefined
    try{
      const rule=await this.policy.read()
      requested=this.configuredEnabled=rule.enabled
      if(!rule.enabled||this.heldOff){
        if(!rule.enabled)this.heldOff=false
        await this.halt()
        if(!this.heldOff)this.error=undefined
        return
      }
      const nic=chooseLanInterface(this.conf.host)
      if(!nic)throw Error('没有可用的本机私有 IPv4 网卡；请检查网络或 lan.host。')
      const address=new URL((this.conf.tls?'https://':'http://')+nic.address+':'+this.conf.port).origin
      const scope=nic.netmask+';'+(nic.localAddresses??[]).join(',')
      if(this.listener&&address===this.boundAddress&&this.boundScope===scope)return
      await this.halt()
      const tls=this.conf.tls
        ? {cert:await readFile(this.conf.tls.certFile),key:await readFile(this.conf.tls.keyFile)}
        : undefined
      const app=await createVisitorRoutes({files:this.files,policy:this.policy,
        network:{nic,port:this.conf.port,localAddress:this.localAddress,tls}})
      try{await app.listen({port:this.conf.port,host:nic.address})}
      catch(error){await app.close();throw error}
      this.listener=app;this.boundAddress=address;this.boundScope=scope;this.error=undefined
    }catch(error){
      // Do not unexpectedly start sharing later just because a busy port or network
      // becomes available. Keep an authored policy as-is; retry explicitly, or off→on.
      if(requested)this.heldOff=true
      if(requested===undefined)this.configuredEnabled=undefined
      await this.halt()
      const e=error as {code?:string;message?:string}
      // Visible to the owner only. Never surface OS paths/certificate material.
      this.error=e.code==='EADDRINUSE'?'访客端口已被占用；请更换 lan.port。'
        :e.message?.startsWith('没有可用')?e.message:'共享名单、访客构建或网络配置不可用，请检查后重试。'
    }
  }
  start(){
    if(this.closed||this.poll)return
    const update=()=>{
      if(this.scheduled)return
      this.scheduled=true
      void this.serial(()=>this.sync()).catch(()=>{}).finally(()=>{this.scheduled=false})
    }
    update();this.poll=setInterval(update,2500).unref()
  }
  private view(){return {enabled:!!this.listener,address:this.boundAddress||this.localAddress,
    localAddress:this.localAddress,
    // Only carry an override when a validated persistent intention differs from the actual listener.
    ...(this.configuredEnabled!==undefined&&this.configuredEnabled!==!!this.listener?{requestedEnabled:this.configuredEnabled}:{}),
    ...(this.error?{error:this.error}:{})}}
  // Display only. Visitor requests validate the current policy independently.
  state(){return {...this.confirmed}}
  setEnabled(enabled:boolean){
    return this.serial(async()=>{
      if(this.closed||!this.poll)fail(503,'LAN_CLOSED','当前实例未启用共享服务管理')
      this.heldOff=!enabled
      if(!enabled)await this.halt()
      try{await this.policy.updateEnabled(enabled)}catch{
        this.error='无法保存共享名单，局域网服务保持关闭；请检查文件后重试。'
        this.heldOff=true;this.configuredEnabled=undefined;await this.halt();fail(409,'LAN_POLICY',this.error)
      }
      await this.sync()
      if(enabled&&!this.listener){
        const reason=this.error??'局域网服务未能启动'
        this.heldOff=true
        try{this.configuredEnabled=(await this.policy.updateEnabled(false)).enabled}catch{this.configuredEnabled=undefined}
        this.error=reason
        fail(409,'LAN_BIND',reason)
      }
      return this.view()
    })
  }
  async folder(id:string,next?:boolean){
    if(!this.poll||this.closed){
      if(next!==undefined)fail(503,'LAN_CLOSED','当前实例未启用共享策略管理。')
      return {shared:false,explicit:false,inherited:false}
    }
    const ref=await this.files.folderShareRef(id)
    try{
      const rule=next===undefined?await this.policy.read():await this.policy.updateFolder(ref.root,ref.path,next)
      return folderState(rule,ref.root,ref.path)
    }catch(e){
      if((e as {code?:string}).code==='FOLDER_INHERITED')throw e
      fail(409,'LAN_POLICY','无法读取或保存共享名单，请检查文件内容及权限。')
    }
  }
  async share(id:string,next?:boolean){
    if(!this.poll||this.closed){
      if(next!==undefined)fail(503,'LAN_CLOSED','当前实例未启用共享服务管理')
      return {shared:false}
    }
    const m=this.files.publishedMeta(id)
    await this.files.pathFor(id)
    try{
      const rule=next===undefined?await this.policy.read():await this.policy.updateDocument(m.rootId,m.path,next)
      return {shared:allows(rule,m.rootId,m.path)}
    }catch{fail(409,'LAN_POLICY','无法读取或保存共享名单，请检查文件内容及权限。')}
  }
  async close(){
    this.closed=true;clearInterval(this.poll)
    await this.serial(()=>this.halt())
  }
}
