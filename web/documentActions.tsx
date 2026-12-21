import { Clipboard, Copy, FileText, Images, X } from 'lucide-react'
import { docPath, fullPath, nameOf, readSnapshot, message, type Entry } from './api'
import { BufferDoc, workspace as ws } from './workspace'
import { DocumentShareItem } from './lanControls'
export function nativePath(rootId:string,path:string){
  const root=ws.catalog.roots.find(r=>r.id===rootId)
  if(!root)return rootId+(path?'/'+path:'')
  const sep=root.path.includes('\\')?'\\':'/'
  return path?root.path.replace(/[\\/]+$/,'')+sep+path.replace(/[\\/]/g,sep):root.path
}
export async function copyValue(value:string){
  try{await navigator.clipboard.writeText(value);ws.notify('已复制')}catch{ws.notify('无法访问剪贴板，请检查浏览器权限。',true)}
}
export type DocPanel='info'|'images'
export function DocumentActions({file,currentLabel,run,onPanel}:{
  file:Entry; currentLabel:boolean; run:(f:()=>void)=>void; onPanel:(type:DocPanel,doc:BufferDoc)=>void
}){
  const open=ws.tabs.find(d=>d.id===file.docId)
  // An unopened target is read on demand; this snapshot acquires no lease and never becomes active.
  const load=async(fn:(doc:BufferDoc)=>void)=>{
    try{const d=ws.tabs.find(item=>item.id===file.docId)??new BufferDoc(file,await readSnapshot(docPath(file.docId)));fn(d)}
    catch(e){ws.notify(nameOf(file)+'：'+message(e),true)}
  }
  return <div role="group" aria-label="文档">
    <div className="menu-caption" aria-hidden="true" title={fullPath(file)}>{currentLabel?'文档':nameOf(file)}</div>
    <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>void load(d=>onPanel('images',d)))}><Images/>文档图片</button>
    <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>void load(d=>onPanel('info',d)))}><FileText/>文档信息</button>
    <DocumentShareItem key={file.docId} docId={file.docId}/>
    <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>void copyValue(nativePath(file.rootId,file.path)))}><Clipboard/>复制文件路径</button>
    <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>void load(d=>void copyValue(d.text)))}><Copy/>复制 Markdown 内容</button>
    <button tabIndex={-1} role="menuitem" disabled={!open||ws.closingBusy(open)} onClick={()=>run(()=>{if(open)currentLabel?ws.close(open):ws.requestClose([open])})}><X/>{currentLabel?'关闭当前文档':'关闭此标签'}</button>
  </div>
}
