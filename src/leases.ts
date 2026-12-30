import {randomBytes} from 'node:crypto'
export const secret=()=>randomBytes(32).toString('base64url')
export function fail(statusCode:number,code:string,message:string):never{
  throw Object.assign(new Error(message),{statusCode,code})
}
type Lease={session:string;token:string;epoch:number;tabId:string;expires:number}
export class Leases {
  private current=new Map<string,Lease>()
  private queues=new Map<string,Promise<unknown>>()
  private seq=0
  constructor(private ttl:number, private emit:(type:string,data:object)=>void){}
  async run<T>(id:string,action:()=>Promise<T>):Promise<T>{
    const previous=this.queues.get(id)??Promise.resolve()
    const next=previous.catch(()=>{}).then(action)
    this.queues.set(id,next)
    try{return await next}finally{if(next===this.queues.get(id))this.queues.delete(id)}
  }
  private moving=new Set<string>()
  async reserve<T>(ids:string[],action:()=>Promise<T>,editor?:{id:string;session:string;token:string;epoch:number;tabId:string}){
    if(ids.some(id=>this.moving.has(id)))fail(409,'BUSY','文档正在执行文件操作，请稍后重试。')
    if(editor){
      if(ids.length!==1||ids[0]!==editor.id)fail(400,'EDITOR_RENAME','仅支持当前编辑文档重命名。')
      // Caller holds the same document queue as saves and lease updates.
      // Extend the exact existing reservation, never grant a new owner.
      this.checkEditor(editor.id,editor.session,editor).expires=Date.now()+this.ttl
    }else if(ids.some(id=>this.occupied(id)))
      fail(409,'BUSY','文档仍有编辑权未释放。请先关闭相关编辑标签；若已关闭，请稍后重试。')
    for(const id of ids)this.moving.add(id)
    try{return await action()}finally{for(const id of ids)this.moving.delete(id)}
  }
  checkEditor(id:string,session:string,proof:{token:string;epoch:number;tabId:string}){
    const lock=this.check(id,session,proof.token,proof.epoch)
    if(lock.tabId!==proof.tabId)fail(423,'WRONG_TAB','标签页不匹配')
    return lock
  }
  // After an already confirmed metadata transaction, clear only its exact
  // former owner; a lease may have expired during the disk check.
  releaseExact(id:string,session:string,proof:{token:string;epoch:number;tabId:string}){
    const lock=this.current.get(id)
    if(lock&&lock.session===session&&lock.token===proof.token&&lock.epoch===proof.epoch&&lock.tabId===proof.tabId)
      this.current.delete(id)
  }
  occupied(id:string){return (this.current.get(id)?.expires ?? 0)>Date.now()}
  check(id:string,session:string,token:unknown,epoch?:number){
    const lock=this.current.get(id)
    if(!lock || lock.expires<=Date.now() || lock.session!==session || lock.token!==token || (epoch!==undefined&&epoch!==lock.epoch))
      fail(423,'LEASE_LOST','当前标签没有编辑权，请重新申请或接管')
    return lock
  }
  update(id:string,session:string,{action,tabId,token}:{action:string,tabId:string,token?:string}){
    if(this.moving.has(id))fail(423,'FILE_MOVING','正在移动文档，请稍后重试。')
    const old=this.current.get(id)
    if(action==='renew'||action==='release'){
      const lock=this.check(id,session,token)
      if(lock.tabId!==tabId)fail(423,'WRONG_TAB','标签页不匹配')
      if(action==='release'){this.current.delete(id);return {released:true}}
      lock.expires=Date.now()+this.ttl
      return {token:lock.token,epoch:lock.epoch}
    }
    if(old && old.expires>Date.now() && action!=='takeover'){
      if(old.tabId===tabId && old.session===session) return {token:old.token,epoch:old.epoch}
      fail(423,'LEASE_BUSY','已有其他标签正在编辑')
    }
    const lock={session,tabId,token:secret(),epoch:++this.seq,expires:Date.now()+this.ttl}
    this.current.set(id,lock)
    if(old)this.emit('lease.revoked',{docId:id,epoch:lock.epoch})
    return {token:lock.token,epoch:lock.epoch}
  }
}
