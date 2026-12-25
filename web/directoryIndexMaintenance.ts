export type DirectoryIndexFailure={root:string;path:string;code:string;message:string}
export type DirectoryIndexResult={
  createdCount:number;updatedCount:number;skippedCount:number;failedCount:number;conflictCount:number;failuresTruncated:boolean
  failures:DirectoryIndexFailure[];complete:boolean
}
type Receipt={kind:'unconfirmed';message:string}|{kind:'result';result:DirectoryIndexResult}
type State={kind:'idle'}|{kind:'running'}|(Receipt & {catalog:'refreshing'|'ready'|'failed'})

const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0
function resultOf(value:unknown):DirectoryIndexResult {
  if(!value||typeof value!=='object')throw Error('服务没有返回可核对的更新结果。')
  const v=value as Partial<DirectoryIndexResult>
  if(!count(v.createdCount)||!count(v.updatedCount)||!count(v.skippedCount)||
    !count(v.failedCount)||!count(v.conflictCount)||v.conflictCount>v.failedCount||
    typeof v.complete!=='boolean'||v.complete!==(v.failedCount===0)||typeof v.failuresTruncated!=='boolean'||!Array.isArray(v.failures)||
    v.failures.length>v.failedCount||v.failuresTruncated!==(v.failures.length<v.failedCount)||
    v.failures.some(f=>!f||typeof f.root!=='string'||typeof f.path!=='string'||typeof f.code!=='string'||typeof f.message!=='string'))
    throw Error('服务没有返回可核对的更新结果。')
  return {createdCount:v.createdCount,updatedCount:v.updatedCount,skippedCount:v.skippedCount,complete:v.complete,failures:v.failures,failedCount:v.failedCount,conflictCount:v.conflictCount,failuresTruncated:v.failuresTruncated}
}
export function splitIndexFailures(result:DirectoryIndexResult){
  return {conflicts:result.conflictCount,failed:result.failedCount-result.conflictCount}
}
// The operation is page-scoped, not modal-scoped: changing category or even
// closing Settings must not lose a confirmed receipt or enable another POST.
export class DirectoryIndexMaintenance {
  private state:State={kind:'idle'}
  private listeners=new Set<()=>void>()
  constructor(private request:()=>Promise<unknown>,private refresh:()=>Promise<unknown>,private describe:(error:unknown)=>string,private exclusive:(busy:boolean)=>void=()=>{}){}
  snapshot=()=>this.state
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return ()=>{this.listeners.delete(listener)}}
  private change(state:State){this.state=state;this.listeners.forEach(listener=>listener())}
  private async refreshCatalog(receipt:Receipt){
    this.change({...receipt,catalog:'refreshing'})
    try{await this.refresh();this.change({...receipt,catalog:'ready'})}
    catch{this.change({...receipt,catalog:'failed'})}
  }
  async run(){
    if(this.state.kind==='running'||'catalog' in this.state&&this.state.catalog==='refreshing')return
    this.exclusive(true)
    this.change({kind:'running'})
    try{
      let result:DirectoryIndexResult
      try{result=resultOf(await this.request())}
      catch(error){
        // A lost response may hide writes already committed by the server.
        // Refresh the authorized catalogue without ever resending the POST.
        await this.refreshCatalog({kind:'unconfirmed',message:this.describe(error)});return
      }
      await this.refreshCatalog({kind:'result',result})
    }finally{this.exclusive(false)}
  }
  async retryCatalog(){
    if('catalog' in this.state&&this.state.catalog==='failed'){
      const {catalog,...receipt}=this.state
      await this.refreshCatalog(receipt)
    }
  }
}
