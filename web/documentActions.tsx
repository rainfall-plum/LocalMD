import { Clipboard, Copy, FileText, Images, LockKeyhole, LockKeyholeOpen, X } from 'lucide-react'
import { docPath, fullPath, nameOf, readSnapshot, message, type Entry } from './api'
import { BufferDoc, workspace as ws } from './workspace'
import { DocumentShareItem } from './lanControls'
import { beginCopyIntent, copyValue, nativePath } from './filePaths'
import { copyDocumentMarkdown } from './documentCopy'
export type DocPanel='info'|'images'
export function DocumentActions({file,currentLabel,run,onPanel}:{
  file:Entry; currentLabel:boolean; run:(f:()=>void)=>void; onPanel:(type:DocPanel,doc:BufferDoc)=>void
}){
  const open=ws.tabs.find(d=>d.id===file.docId)
  // An unopened target is read on demand; this snapshot acquires no lease and never becomes active.
  const load=async(fn:(doc:BufferDoc)=>void)=>{
    try{const d=ws.tabs.find(item=>item.id===file.docId&&!item.lazy)??new BufferDoc(file,await readSnapshot(docPath(file.docId)));fn(d)}
    catch(e){ws.notify(nameOf(file)+'：'+message(e),true)}
  }
  const copy=(raw=false)=>{const intent=beginCopyIntent();void load(d=>void copyDocumentMarkdown(d,{raw,intent}))}
  return <div role="group" aria-label="文档">
    <div className="menu-caption" aria-hidden="true" title={fullPath(file)}>{currentLabel?'文档':nameOf(file)}</div>
    <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>void load(d=>onPanel('images',d)))}><Images/>文档图片</button>
    <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>void load(d=>onPanel('info',d)))}><FileText/>文档信息</button>
    {!file.generatedIndex&&(file.access==='edit'||file.userReadOnly)&&<button tabIndex={-1} role="menuitem"
      title={file.userReadOnly&&file.access==='read'?'仅取消本机编辑保护；文件本身仍只读':undefined}
      disabled={ws.navigationPending||!!ws.modeReview||!!ws.closeReview||!!open&&!file.userReadOnly&&(open.acquiring||open.leaseUncertain||open.composing||!!open.uploading||!!open.conflict)}
      onClick={()=>run(()=>void ws.setDocumentReadOnly(file,!file.userReadOnly))}>
      {file.userReadOnly?<LockKeyholeOpen/>:<LockKeyhole/>}{file.userReadOnly?'设为可编辑':'设为只读'}
    </button>}
    <DocumentShareItem key={file.docId} docId={file.docId}/>
    <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>void copyValue(nativePath(file.rootId,file.path)))}><Clipboard/>复制文件路径</button>
    <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>copy())}><Copy/>复制 Markdown 内容</button>
    <button tabIndex={-1} role="menuitem" onClick={()=>run(()=>copy(true))}><Copy/>复制原文</button>
    {(ws.persistenceMode==='draft'||open===ws.active&&!!open)&&<button tabIndex={-1} role="menuitem" disabled={!open||ws.closingBusy(open)||ws.navigationPending} onClick={()=>run(()=>{if(open)(currentLabel||ws.persistenceMode==='direct')?ws.close(open):ws.requestClose([open])})}><X/>{currentLabel||ws.persistenceMode==='direct'?'关闭当前文档':'关闭此标签'}</button>}
  </div>
}
