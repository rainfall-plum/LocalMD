import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { FileText, Folder, LockKeyhole } from 'lucide-react'
import { documentColumnLimit, recommendedDocumentWidth, type DocumentWidthPercent } from '../shared/documentWidth'
import { folderChildren, type FolderInfo } from './folderView'
import { workspace as ws } from './workspace'
import './folderView.css'
export function FolderView({folder,full,percent}:{folder?:FolderInfo;full:boolean;percent:DocumentWidthPercent}){
  const report=ws.directoryGenerationReport
  const level=ws.directoryHeading,Heading=('h'+level) as 'h1'|'h2'|'h3'|'h4'|'h5'|'h6'
  const ref=useRef<HTMLHeadingElement>(null),more=useRef<HTMLButtonElement>(null),[limit,setLimit]=useState(80)
  const rows=useMemo(()=>folder?folderChildren(ws.catalog,folder,ws.library.value.order):[],[ws.catalog,ws.library.value.order,folder?.root,folder?.path,folder?.online,folder?.folderId])
  useEffect(()=>{ref.current?.focus({preventScroll:true});setLimit(80)},[folder?.folderId,folder?.root,folder?.path])
  useEffect(()=>{
    const btn=more.current
    if(!btn||typeof IntersectionObserver==='undefined')return
    const watcher=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting))setLimit(n=>n+80)},{root:btn.closest('.folder-view'),rootMargin:'240px'})
    watcher.observe(btn);return()=>watcher.disconnect()
  },[rows.length,limit])
  return <div className="folder-view-shell"><section className="folder-view" aria-label="目录页" style={{'--folder-body-max':full?'100%':documentColumnLimit(percent)??recommendedDocumentWidth+'px'} as CSSProperties}>
    <article className="folder-view-body">
      <Heading ref={ref} tabIndex={-1} className="folder-view-title" data-level={level}>{folder?.title??'目录暂不可用'}</Heading>
      {!folder?.online?<p className="folder-view-note" role="status">无法确认原目录位置。请从侧栏重新选择目录。</p>:<>
        <div className="folder-view-status"><LockKeyhole size={13} aria-hidden="true"/>只读{folder.boundIndex?<span>· 已生成索引</span>:<span>· 目录预览，可在侧栏右键递归生成索引</span>}</div>
        {folder.issue&&<p className="folder-view-note" role="status">{folder.issue}</p>}
        {report&&report.folderId===folder.folderId&&report.result.failures?.length>0&&
          <details className="folder-generation-report">
            <summary>上次递归生成有 {report.result.failedCount??report.result.failures.length} 个目录未完成</summary>
            <ul>{report.result.failures.map((f,i)=><li key={i}>{[f.root,f.path].filter(Boolean).join('/')}：{f.message}</li>)}</ul>
            {report.result.failuresTruncated&&<p>失败较多，仅显示前 {report.result.failures.length} 条。</p>}
          </details>}
        {rows.length===0?<p className="folder-view-note">此目录没有子目录或 Markdown 文档。</p>:
          <div className="folder-entry-list" role="list" aria-label="当前目录内容">
            {rows.slice(0,limit).map((row,i)=><div key={row.folder?'d:'+(row.folder.folderId??row.key):'f:'+row.key} role="listitem" className="folder-entry-item" data-lazy={i>=80||undefined}>
              <button type="button" className="folder-entry" data-kind={row.folder?'folder':'doc'} title={row.folder?.name??row.file?.path}
                onClick={()=>{if(row.folder)void ws.openFolder(row.folder);else if(row.file)void ws.open(row.file)}}>
                {row.folder?<Folder size={19}/>:<FileText size={19}/>}<span>{row.folder?.name??row.file?.path.split('/').at(-1)}</span>
              </button>
            </div>)}
          </div>}
        {limit<rows.length&&<button ref={more} type="button" className="folder-view-more" onClick={()=>setLimit(n=>n+80)}>显示更多条目（{limit} / {rows.length}）</button>}
      </>}
    </article>
  </section></div>
}
