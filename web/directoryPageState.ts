import { api, ApiError, message, type Catalog } from './api'
export type FolderLocation = { root:string; path:string }
export type FolderState = FolderLocation & {folderId?:string;indexDocId?:string}
export type DirectoryChild = { id:string; kind:'folder'|'doc'; name:string; path:string; docId?:string }
export type DirectoryNote = { after:string|null; text:string }
export type DirectoryView = FolderLocation & { folderId:string; title:string; revision:string; writable:boolean; notice?:string; indexDocId?:string; children:DirectoryChild[]; notes:DirectoryNote[] }
const endpoint='/library/directory-page'
export const parentPath=(path:string)=>path.replaceAll('\\','/').split('/').slice(0,-1).join('/')
export const folderKey=(v:FolderLocation)=>JSON.stringify([v.root,v.path])
export const sameFolder=(a:FolderLocation,b:FolderLocation)=>a.root===b.root&&a.path===b.path
export const readFolder=(v:FolderLocation,signal?:AbortSignal)=>api<DirectoryView>(endpoint+'?'+new URLSearchParams({root:v.root,path:v.path}), 'GET', undefined,false,signal)
export function locateFolder(loc:FolderState,catalog:Catalog):FolderState {
  const known=loc.folderId&&catalog.folders?.find(f=>f.rootId===loc.root&&f.folderId===loc.folderId)
  if(known)return {...loc,path:known.path}
  const index=loc.indexDocId&&catalog.docs.find(f=>f.rootId===loc.root&&f.docId===loc.indexDocId&&f.directoryPage)
  return index?{...loc,path:parentPath(index.path)}:loc
}
export async function readRememberedFolder(loc:FolderState,catalog:Catalog,signal?:AbortSignal):Promise<DirectoryView>{
  // Directory-page GET and catalogue events have different delivery times.
  // A successful GET of a recycled path is NOT a successful history restore.
  if(!loc.folderId)return readFolder(locateFolder(loc,catalog),signal)
  let candidate=locateFolder(loc,catalog)
  const delays=[0,120,320,700]
  for(let i=0;i<=delays.length;i++){
    signal?.throwIfAborted()
    try{
      const view=await readFolder(candidate,signal)
      if(view.root===loc.root&&view.folderId===loc.folderId)return view
    }catch(e){
      if(!(e instanceof ApiError)||![404,409,423].includes(e.status))throw e
    }
    if(i===delays.length)break
    if(delays[i])await new Promise<void>((resolve,reject)=>{
      const cancel=()=>{clearTimeout(timer);reject(signal?.reason??new DOMException('Aborted','AbortError'))}
      const timer=setTimeout(()=>{signal?.removeEventListener('abort',cancel);resolve()},delays[i])
      signal?.addEventListener('abort',cancel,{once:true})
      if(signal?.aborted){signal.removeEventListener('abort',cancel);cancel()}
    })
    signal?.throwIfAborted()
    const fresh=await api<Catalog>('/catalog','GET',undefined,false,signal)
    candidate=locateFolder(loc,fresh)
  }
  throw new Error('无法确认历史目录的原始身份。未打开同名替代目录，请从侧栏重新选择。')
}
export const writeFolder=(v:DirectoryView,notes:DirectoryNote[])=>api<DirectoryView>(endpoint,'PUT',{root:v.root,path:v.path,revision:v.revision,notes})
export function notesMap(notes:DirectoryNote[]){return new Map(notes.filter(n=>n.text!=='').map(n=>[n.after,n.text]))}
export function notesEqual(a:Map<string|null,string>,b:Map<string|null,string>){
  return a.size===b.size&&Array.from(a).every(([key,text])=>b.get(key)===text)
}
export class DirectoryBuffer {
  data:DirectoryView
  text:Map<string|null,string>
  base:Map<string|null,string>
  loading=false
  saving=false
  error=''
  remote?:DirectoryView
  private failed=false
  composing=false
  private timer?:ReturnType<typeof setTimeout>
  private readSeq=0
  private controller?:AbortController
  private pending?:Promise<boolean>
  private disposed=false
  constructor(data:DirectoryView,private changed:()=>void,private idleMs?:number){
    this.data=data;this.base=notesMap(data.notes);this.text=new Map(this.base)
  }
  get dirty(){return !notesEqual(this.text,this.base)}
  get writable(){return this.data.writable&&!this.failed&&!this.remote}
  edit(after:string|null,text:string){
    if(this.disposed||!this.writable||after!==null&&!this.data.children.some(c=>c.id===after))return
    const old=this.text.get(after)??''
    if(text===old)return
    if(text)this.text.set(after,text);else this.text.delete(after)
    this.error='';this.changed();this.armSave()
  }
  private armSave(){
    clearTimeout(this.timer)
    if(this.idleMs!==undefined&&!this.composing&&this.dirty&&this.writable)this.timer=setTimeout(()=>void this.save(),this.idleMs)
  }
  composition(value:boolean){this.composing=value;this.armSave()}
  private install(data:DirectoryView){
    this.data=data;this.base=notesMap(data.notes);this.text=new Map(this.base);this.error='';this.failed=false;this.remote=undefined
  }
  // A catalog notification or an unrelated save must never replace unsaved input.
  async refresh(location:FolderLocation=this.data){
    if(this.disposed||this.saving)return
    this.controller?.abort()
    const ctl=this.controller=new AbortController(),seq=++this.readSeq
    this.loading=true;this.changed()
    try{
      const next=await readFolder({root:location.root,path:location.path},ctl.signal)
      if(seq!==this.readSeq||this.disposed)return
      if(next.folderId!==this.data.folderId)throw new Error('原目录已移动或被替换，请从侧栏重新打开。')
      this.failed=false
      if(!this.dirty){this.install(next);return}
      if(next.revision===this.data.revision){this.data=next;this.error=next.writable?'':'目录现在只读，当前输入已保留。';this.armSave();return}
      // Accept concurrent updates only if they leave every locally touched slot intact.
      const live=notesMap(next.notes),valid=new Set<string|null>([null,...next.children.map(c=>c.id)])
      const keys=new Set([...this.base.keys(),...this.text.keys()])
      for(const k of keys){
        if(this.text.get(k)===this.base.get(k))continue
        if(!valid.has(k)||(![this.text.get(k),this.base.get(k)].includes(live.get(k)))){
          this.remote=next;this.error='目录说明在别处也有修改，当前输入已保留。';return
        }
      }
      const updates=[...keys].filter(k=>this.text.get(k)!==this.base.get(k)).map(k=>[k,this.text.get(k)] as const)
      this.install(next)
      for(const [k,t] of updates){if(t)this.text.set(k,t);else this.text.delete(k)}
      if(!next.writable)this.error='目录现在只读，当前输入已保留。'
      this.armSave()
    }catch(e){if(!this.disposed&&seq===this.readSeq&&!ctl.signal.aborted){this.failed=true;this.error=message(e)}}
    finally{if(!this.disposed&&seq===this.readSeq){this.loading=false;this.changed()}}
  }
  // Called only after an explicit user choice. Disconnected slots remain recoverable
  // through Copy; never silently discard them or attach them to a same-named file.
  recoveryText(){
    const known=new Set<string|null>([null,...this.data.children.map(c=>c.id)])
    const parts=[this.text.get(null),...this.data.children.flatMap(c=>[c.name,this.text.get(c.id)])]
    for(const [key,text] of this.text)if(!known.has(key))parts.push('原条目已移动或删除：',text)
    return parts.filter(v=>v!==undefined).join('\n\n')
  }
  useDisk(){
    if(this.remote)this.install(this.remote)
    else if(this.error){this.text=new Map(this.base);clearTimeout(this.timer)}
    this.changed()
  }
  async save(){
    if(this.pending)return this.pending
    if(!this.dirty)return true
    if(this.composing||!this.writable||this.disposed)return false
    this.saving=true;this.controller?.abort();this.readSeq++;this.loading=false;clearTimeout(this.timer);this.changed()
    const submitted=new Map(this.text)
    const job=(async()=>{
      try{
        const result=await writeFolder(this.data,[...submitted].map(([after,text])=>({after,text})))
        if(this.disposed)return false
        if(result.folderId!==this.data.folderId){
          this.failed=true;this.error='目录身份已变化，当前输入仍保留；请核对磁盘内容。';return false
        }
        const confirmed=notesMap(result.notes)
        const touched=new Set([...this.base.keys(),...submitted.keys()])
        if([...touched].some(k=>submitted.get(k)!==this.base.get(k)&&confirmed.get(k)!==submitted.get(k))){
          // Keep local and disk versions if the response cannot account for a change.
          // A successful status alone is not proof that the returned index contains it.
          this.remote=result;this.error='未能核实目录说明的保存结果，当前输入已保留。请复制当前内容，再核对磁盘版本。'
          return false
        }
        const during=this.text
        this.install(result)
        for(const key of new Set([...during.keys(),...submitted.keys()])){
          if(during.get(key)===submitted.get(key))continue
          const text=during.get(key);if(text)this.text.set(key,text);else this.text.delete(key)
        }
        const parents=new Set<string|null>([null,...result.children.map(c=>c.id)])
        if([...this.text.keys()].some(key=>!parents.has(key))){
          this.remote=result;this.error='编辑期间一个条目已移走，当前输入已保留。请复制当前内容，再核对磁盘版本。'
        }else if(this.dirty)this.armSave()
        return !this.dirty
      }catch(e){this.error=message(e);return false}
      finally{if(!this.disposed){this.saving=false;this.changed()}}
    })()
    this.pending=job
    try{return await job}finally{this.pending=undefined}
  }
  dispose(){this.disposed=true;this.controller?.abort();clearTimeout(this.timer)}
}
