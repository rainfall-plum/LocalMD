import { type Catalog, type Entry } from './api'
import { compareTreeNames, sortTreeRows, type Order } from './treeOrder'
export type FolderAddress = {root:string;path:string;folderId?:string}
export type IndexGenerationResult = {generated:boolean;indexDocId?:string;createdCount:number;updatedCount?:number;skippedCount:number;failedCount?:number;conflictCount?:number;failuresTruncated?:boolean;failures:{root:string;path:string;code:string;message:string}[];complete:boolean}
export function generationNotice(result:IndexGenerationResult):{text:string;error:boolean}{
  const failures=result.failures??[],created=result.createdCount??(result.generated?1:0)
  const skipped=result.skippedCount??0,updated=result.updatedCount??0,failed=result.failedCount??failures.length
  const error=failed>0||result.complete===false||!result.generated
  const prefix=error?'目录索引部分完成':'目录索引生成完成'
  const counts='生成 '+created+' 个'+(updated?'、更新 '+updated+' 个':'')+'，跳过 '+skipped+' 个'
  const shorten=(s:string,n:number)=>s.length>n?s.slice(0,n-1)+'…':s
  const reason=failures.slice(0,2).map(f=>shorten([f.root,f.path].filter(Boolean).join('/'),76)+'：'+shorten(f.message??f.code,108)).join('；')
  const shown=Math.min(2,failures.length)
  return {error,text:prefix+'：'+counts+(failed?'，失败 '+failed+' 个。'+reason+(failed>shown?'；另 '+(failed-shown)+' 个目录未完成。':''):error?'；当前目录未确认生成，请核对后重试。':'。')}
}
export type FolderInfo = FolderAddress & {title:string;online:boolean;writable:boolean;index?:Entry;boundIndex?:Entry;issue?:string}
export type FolderChild = {key:string;depth:number;file:Entry;folder?:never}|{key:string;depth:number;folder:FolderAddress & {name:string};file?:never}
const clean=(s:string)=>s.replaceAll('\\','/')
export const parentFolder=(p:string)=>clean(p).split('/').slice(0,-1).join('/')
const leaf=(p:string)=>clean(p).split('/').filter(Boolean).at(-1)??''
export function folderAt(catalog:Catalog,loc:FolderAddress):FolderInfo|undefined {
  const root=catalog.roots.find(r=>r.id===loc.root)
  if(!root)return
  // Physical identity wins over spelling. Never turn an old folder's history
  // into a different directory placed at that name.
  let path=clean(loc.path),folderId=loc.folderId
  if(folderId){
    if(root.folderId===folderId)path=''
    else {
      const node=catalog.folders?.find(f=>f.rootId===loc.root&&f.folderId===folderId)
      if(!node)return
      path=node.path
    }
  }else if(path){
    const node=catalog.folders?.find(f=>f.rootId===loc.root&&f.path===path)
    if(!node&&!catalog.docs.some(d=>d.rootId===loc.root&&clean(d.path).startsWith(path+'/')))return
    folderId=node?.folderId
  }else folderId=root.folderId
  const boundIndex=catalog.docs.find(d=>d.generatedIndex&&d.generatedFolderId===folderId&&!!folderId)
  const index=boundIndex&&boundIndex.rootId===root.id&&parentFolder(boundIndex.path)===path?boundIndex:undefined
  const issue=boundIndex?.generatedIndexIssue??(boundIndex&&!index?'已生成索引不在原目录，文件已保留，请核对资源管理器。':undefined)
  return {root:root.id,path,folderId,title:path?leaf(path):leaf(root.path)||root.id,online:root.online,writable:root.access==='edit'&&root.online&&!!folderId,index,boundIndex,issue}
}
export function folderChildren(catalog:Catalog,loc:FolderInfo,order:Order):FolderChild[]{
  if(!loc.online)return []
  const prefix=loc.path?loc.path+'/':'',folders=new Map<string,string|undefined>(),rows:FolderChild[]=[]
  const add=(rel:string,id?:string)=>{
    const path=clean(rel)
    if(!path.startsWith(prefix)||path.length<=prefix.length)return
    const child=prefix+path.slice(prefix.length).split('/')[0]
    if(!folders.has(child)||path===child&&id)folders.set(child,path===child?id:folders.get(child))
  }
  for(const f of catalog.folders??[])if(f.rootId===loc.root)add(f.path,f.folderId)
  for(const f of catalog.docs)if(f.rootId===loc.root&&clean(f.path).startsWith(prefix)){
    const parent=parentFolder(f.path)
    if(parent!==loc.path){add(parent);continue}
    if(!f.generatedIndex)rows.push({key:f.docId,depth:1,file:f})
  }
  const dirRows:FolderChild[]=[...folders].map(([path,folderId])=>({key:loc.root+'/'+path,depth:1,folder:{root:loc.root,path,folderId,name:leaf(path)}}))
  return sortTreeRows([...dirRows.sort((a,b)=>compareTreeNames(a.key,b.key)),...rows.sort((a,b)=>compareTreeNames(a.file!.path,b.file!.path))],order)
}
export function sameFolder(a:FolderAddress,b:FolderAddress){
  return a.root===b.root&&(a.folderId||b.folderId?!!a.folderId&&a.folderId===b.folderId:a.path===b.path)
}
export function historyAddress(value:unknown):FolderAddress|undefined {
  if(!value||typeof value!=='object')return
  const v=value as Partial<FolderAddress>
  if(typeof v.root!=='string'||typeof v.path!=='string'||typeof v.folderId!=='string'||!v.folderId)return
  return {root:v.root,path:v.path,folderId:v.folderId}
}
export function readOnlyFolderAddress(info:FolderInfo):FolderAddress{
  return {root:info.root,path:info.path,folderId:info.folderId}
}
