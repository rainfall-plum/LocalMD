import { useEffect,useId,useLayoutEffect,useRef,useState, type ReactNode,type RefObject } from 'react'
import { ArrowLeft, ChevronRight, Trash2 } from 'lucide-react'
import { api, ApiError, fullPath, message, sizeOf } from './api'
import { workspace as ws } from './workspace'
import { beginCopyIntent,isCopyIntentCurrent } from './filePaths'
import './settingsStorage.css'
type BackupState = 'present'|'missing'|'unavailable'|'busy'
type RecycleEntry = {root:string;original:string;token:string;backup?:BackupState}
const backupNote = {
  missing:'未找到回收副本。请查看文档原位置；回收记录已保留。',
  unavailable:'暂时无法核对回收副本。请检查磁盘后刷新状态。',
  busy:'正在移动文档，稍后请刷新状态。'
}
type DraftRow={doc:string;count:number;modified:number;lastPath?:string;draftCount?:number;recoveryCount?:number}
type Usage = {
  documents:number; bytes:number; images:number|null; logs:number|null; database:number; canOpenLogs:boolean; recycleCount:number
  versions:{count:number;bytes:number}; drafts:{count:number;bytes:number}; normalDrafts?:{count:number;bytes:number}; recovery?:{count:number;bytes:number}
  draftDocs:DraftRow[]; unlocatedDraftDocs?:DraftRow[]; offline:string[]; pending:number
}
type Audit = {unreadable:string[];candidates:string[]|null}
function Group({label,children}:{label:string;children:ReactNode}) {
  return <section className="lh-group" aria-label={label}><h3>{label}</h3>{children}</section>
}
function FactList({items}:{items:[string,ReactNode][]}) {
  return <dl className="lh-facts">{items.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
}
function exportReport(value:Usage,audit?:Audit) {
  const {offline,draftDocs,unlocatedDraftDocs,...summary}=value
  const report={...summary,offline:offline.length,watching:ws.online,unreadable:audit?.unreadable.length,candidates:audit?.candidates?.length??(audit?null:undefined)}
  const href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}))
  const a=document.createElement('a'); a.href=href; a.download='localmd-diagnostics.json'; a.click()
  window.setTimeout(()=>URL.revokeObjectURL(href),1000)
}


function UnlocatedDraftRow({row}:{row:DraftRow}) {
  const [branches,setBranches]=useState<{branch:string;updatedAt:number;kind?:'draft'|'recovery'}[]>()
  const [busy,setBusy]=useState(false),[feedback,setFeedback]=useState('')
  const [manual,setManual]=useState<string>()
  const current=useRef<AbortController|undefined>(undefined)
  useEffect(()=>()=>current.current?.abort(),[])
  const request=async<T,>(url:string,done:(value:T)=>Promise<void>|void)=>{
    if(current.current)return
    const controller=new AbortController()
    current.current=controller;setBusy(true);setFeedback('')
    try{
      const data=await api<T>(url,'GET',undefined,false,controller.signal)
      if(!controller.signal.aborted)await done(data)
    }catch(error){if(!controller.signal.aborted)setFeedback(message(error))}
    finally{if(current.current===controller){current.current=undefined;if(!controller.signal.aborted)setBusy(false)}}
  }
  const url='/library/unlocated-drafts/'+encodeURIComponent(row.doc)
  const load=()=>void request<{branch:string;updatedAt:number;kind?:'draft'|'recovery'}[]>(url,setBranches)
  const copy=(branch:string,kind?:'draft'|'recovery')=>{
    const intent=beginCopyIntent()
    void request<{text:string}>(url+'/'+encodeURIComponent(branch),async ({text})=>{
      if(!isCopyIntentCurrent(intent))return
      try{await navigator.clipboard.writeText(text);if(isCopyIntentCurrent(intent)){setManual(undefined);setFeedback((kind==='recovery'?'恢复副本':'草稿')+'已复制，原记录未修改。')}}
      catch{if(isCopyIntentCurrent(intent)){setManual(text);setFeedback('无法自动复制，请选中下方原文并复制。')}}
    })
  }
  return <div className="lh-orphan">
    <small>{row.lastPath||'原路径未知'} · {row.count} 份{row.recoveryCount?'（恢复副本 '+row.recoveryCount+' 份）':''}</small>
    {!branches?<button className="lh-text" disabled={busy} onClick={load}>{row.recoveryCount?'查看保留记录':'查看保留草稿'}</button>:
      branches.map(d=><button className="lh-draft" key={d.branch} disabled={busy} onClick={()=>copy(d.branch,d.kind)}>
        复制{d.kind==='recovery'?'恢复副本':'草稿'} <small>{new Date(d.updatedAt).toLocaleString()}</small>
      </button>)}
    {feedback&&<p role="status">{feedback}</p>}
    {manual!==undefined&&<textarea aria-label="保留草稿原文" readOnly value={manual} rows={5} onFocus={e=>e.currentTarget.select()}/>}
  </div>
}

export function useLogLaunch(){
  const pending=useRef(false), [busy,setBusy]=useState(false)
  return {busy,run:async(failed:(error:unknown)=>void)=>{
    if(pending.current)return
    pending.current=true;setBusy(true)
    try{await api('/library/logs','POST')}catch(error){failed(error)}finally{pending.current=false;setBusy(false)}
  }}
}
type Props={
  done:()=>void;categoryButton:()=>HTMLButtonElement|null;setWriteBusy:(value:boolean)=>void;
  logs:ReturnType<typeof useLogLaunch>;scrollArea:RefObject<HTMLDivElement|null>;
}
export default function SettingsStorage({done,categoryButton,setWriteBusy,logs,scrollArea}:Props){
  const [place,setPlace]=useState<'maintenance'|'trash'>('maintenance')
  const [usage,setUsage]=useState<Usage>()
  const [recycle,setRecycle]=useState<RecycleEntry[]>()
  const [loadError,setLoadError]=useState('')
  const [revision,reload]=useState(0)
  const [notice,setNotice]=useState('')
  const [actionError,setActionError]=useState('')
  const [restoring,setRestoring]=useState('')
  const [restoreError,setRestoreError]=useState<{token:string;text:string}>()
  const restoreErrorId=useId()
  const failedRow=useRef<HTMLDivElement>(null)
  const [audit,setAudit]=useState<Audit>()
  const [checking,setChecking]=useState(false)
  const viewEpoch=useRef(0)
  const auditRequest=useRef<AbortController|null>(null)

  const entryButton=useRef<HTMLButtonElement>(null),backButton=useRef<HTMLButtonElement>(null)
  const reloadButton=useRef<HTMLButtonElement>(null)
  const pendingRestore=useRef(false), restoreTo=useRef<'entry'|'back'|null>(null)
  const reloadAnchor=useRef<HTMLElement|null>(null)
  const stopWatch=useRef<AbortController|null>(null)
  useLayoutEffect(()=>{
    if(!restoreTo.current)return
    if(scrollArea.current)scrollArea.current.scrollTop=0
    ;(restoreTo.current==='back'?backButton.current:entryButton.current)?.focus({preventScroll:true})
    restoreTo.current=null
  },[place,scrollArea])
  useEffect(()=>{
    const req=new AbortController()
    setLoadError(''); setUsage(undefined); setRecycle(undefined)
    const request = place==='trash'
      ? api<{entries:RecycleEntry[]}>('/library/recycle','GET',undefined,false,req.signal).then(v=>{if(!req.signal.aborted)setRecycle(v.entries)})
      : api<Usage>('/library/usage','GET',undefined,false,req.signal).then(v=>{if(!req.signal.aborted)setUsage(v)})
    request.catch(e=>{if(!req.signal.aborted)setLoadError(message(e))})
    return ()=>req.abort()
  },[place,revision])

  useLayoutEffect(()=>()=>{viewEpoch.current++;auditRequest.current?.abort();stopWatch.current?.abort()},[])
  useLayoutEffect(()=>{if(restoreError)failedRow.current?.scrollIntoView({block:'nearest',inline:'nearest'})},[restoreError])
  useLayoutEffect(()=>{
    if(!reloadAnchor.current||(!usage&&!recycle&&!loadError))return
    const shouldRestore=document.activeElement===reloadAnchor.current
    stopWatch.current?.abort();reloadAnchor.current=null
    if(shouldRestore)reloadButton.current?.focus({preventScroll:true})
  },[usage,recycle,loadError])
  function refreshView(from:HTMLButtonElement){
    const stable=place==='trash'?backButton.current:categoryButton()
    stopWatch.current?.abort();reloadAnchor.current=null
    if(stable&&document.activeElement===from){
      stable.focus({preventScroll:true})
      if(document.activeElement===stable){
        reloadAnchor.current=stable
        const c=new AbortController();stopWatch.current=c
        stable.addEventListener('blur',()=>{reloadAnchor.current=null},{once:true,signal:c.signal})
      }
    }
    setRestoreError(undefined);reload(n=>n+1)
  }
  function go(next:'maintenance'|'trash'){
    if(pendingRestore.current)return
    viewEpoch.current++;auditRequest.current?.abort();stopWatch.current?.abort();reloadAnchor.current=null
    setChecking(false);setUsage(undefined);setRecycle(undefined);setLoadError('');setAudit(undefined);setNotice('');setActionError('');setRestoreError(undefined)
    restoreTo.current=next==='trash'?'back':'entry';setPlace(next)
  }
  async function inspect() {
    // The audit button stays focusable while busy. Guard the actual request,
    // including repeated activations before React has painted the pending state.
    if(auditRequest.current&&!auditRequest.current.signal.aborted)return
    const req=new AbortController()
    auditRequest.current=req; setChecking(true); setActionError('')
    try { const result=await api<Audit>('/library/audit','GET',undefined,false,req.signal); if(!req.signal.aborted)setAudit(result) }
    catch(e){if(!req.signal.aborted)setActionError(message(e))}
    finally{
      if(auditRequest.current===req){
        auditRequest.current=null
        if(!req.signal.aborted)setChecking(false)
      }
    }
  }
  async function restore(entry:RecycleEntry,from:HTMLButtonElement) {
    if(pendingRestore.current || (entry.backup && entry.backup!=='present'))return
    pendingRestore.current=true;setWriteBusy(true);setRestoring(entry.token);setRestoreError(undefined);setActionError('');setNotice('')
    try {
      await api('/library/files','POST',{action:'restore',root:entry.root,token:entry.token})
    } catch(e){
      if(e instanceof ApiError && (e.code==='RECYCLE_UNRESOLVED'||e.code==='RECYCLE_UNAVAILABLE')){
        const backup:BackupState=e.code==='RECYCLE_UNRESOLVED'?'missing':'unavailable'
        setRecycle(old=>old?.map(r=>r.token===entry.token?{...r,backup}:r))
      }
      const occupied=e instanceof ApiError && e.status===409 && e.code==='EXISTS'
      setRestoreError({token:entry.token,text:occupied
        ? '原位置已有同名文件或文件夹，未覆盖。请先核对内容，确认是其他项目后再移走或重命名并重试。'
        : message(e)})
      pendingRestore.current=false;setWriteBusy(false);setRestoring('');return
    }
    // The successful row is about to disappear. Keep the keyboard in this
    // dialog, unless the user already moved focus while the restore was pending.
    if(document.activeElement===from)backButton.current?.focus({preventScroll:true})
    setRecycle(old=>old?.filter(r=>r.token!==entry.token||r.root!==entry.root))
    setNotice('已还原 '+entry.root+'/'+entry.original)
    try {await ws.refresh()}catch{setActionError('已还原，目录暂未刷新。请重新打开设置查看。')}
    finally{pendingRestore.current=false;setWriteBusy(false);setRestoring('')}
  }

  function openLogs(){
    const epoch=viewEpoch.current;setActionError('')
    void logs.run(e=>{if(viewEpoch.current===epoch)setActionError(message(e))})
  }
  // Resolve every row against the current catalog, not the filenames or
  // visibility captured when the maintenance dialog originally loaded.
  const rows=[...(usage?.draftDocs??[]),...(usage?.unlocatedDraftDocs??[])]
  const byId=new Map(ws.catalog.docs.map(file=>[file.docId,file]))
  const located=rows.flatMap(d=>{const file=byId.get(d.doc);return file?[{d,file}]:[]})
  const unlocated=rows.filter(d=>!byId.has(d.doc))
  const ordinaryDocs=located.filter(({d})=>(d.draftCount??(d.count-(d.recoveryCount??0)))>0)
  const recoveryDocs=located.filter(({d})=>(d.recoveryCount??0)>0)
  const chooseDraft=(file:(typeof ws.catalog.docs)[number])=>{
    if(ws.persistenceMode==='draft')done()
    void ws.open(file,false,()=>ws.dialog('drafts'))
  }
  return <div className="settings-storage" data-view={place}>
    {place==='maintenance'
      ? <button className="settings-route-link" ref={entryButton} onClick={()=>go('trash')}>回收站<ChevronRight size={16}/></button>
      : <div className="settings-storage-breadcrumb"><button ref={backButton} className="settings-storage-back" aria-disabled={!!restoring||undefined} onClick={()=>go('maintenance')}><ArrowLeft size={16}/>返回存储与维护</button><h4>回收站</h4></div>}
    {loadError?<div className="lh-status"><p role="alert" className="panel-error-text">{loadError}</p>
      <button className="plain" ref={reloadButton} onClick={e=>refreshView(e.currentTarget)}>重试</button></div>
      :place==='maintenance'&&usage?<>
          <Group label="检查与诊断"><div className="lh-actions">
            <button onClick={()=>void inspect()} aria-disabled={checking||undefined} aria-busy={checking||undefined}>{checking?'检查中…':'检查文档和图片'}</button>
            <button onClick={()=>exportReport(usage,audit)}>导出诊断摘要</button>
            {usage.canOpenLogs&&<button disabled={logs.busy} onClick={openLogs}>打开日志</button>}
          </div></Group>
          {audit&&<details open className="lh-detail"><summary>{audit.unreadable.length} 份不可读或过大 · {audit.candidates===null?'图片检查未执行':audit.candidates.length+' 张图片未在当前文档中找到引用'}</summary>
            {audit.candidates===null?<p>无法读取图片目录，文档检查结果仍可查看。</p>:<p>历史版本、草稿或离线文档仍可能引用这些图片。</p>}
            {(audit.unreadable.length>0||!!audit.candidates?.length)&&<ul>{audit.unreadable.map(id=><li key={'doc:'+id}>{ws.catalog.docs.find(d=>d.docId===id)?.path??'未知文档'}</li>)}{audit.candidates?.map(n=><li key={'image:'+n}>{n}</li>)}</ul>}
          </details>}
          <Group label="存储用量"><FactList items={[
            ['Markdown 文档',usage.documents+' 份 · '+sizeOf(usage.bytes)],['版本快照',usage.versions.count+' 个 · '+sizeOf(usage.versions.bytes)],
            ['草稿与基线',(usage.normalDrafts??usage.drafts).count+' 个 · '+sizeOf((usage.normalDrafts??usage.drafts).bytes)],...(usage.recovery?[[ '恢复副本',usage.recovery.count+' 个 · '+sizeOf(usage.recovery.bytes)] as [string,ReactNode]]:[]),['图片库',usage.images===null?'暂不可用':sizeOf(usage.images)],['数据库',sizeOf(usage.database)],['运行日志',usage.logs===null?'暂不可用':sizeOf(usage.logs)]
          ]}/></Group>
          {(usage.logs===null||usage.images===null)&&<p role="status" className="lh-feedback">
            {usage.logs===null?'无法统计日志目录。':''}{usage.images===null?'无法统计图片目录。':''}其他信息仍可查看。
          </p>}
          <Group label="运行状态"><FactList items={[
            ['文件监听',ws.online?'已连接':'正在重连'],['待核对保存',usage.pending],['离线目录',usage.offline.join('、')||'无']
          ]}/></Group>
        </>:place==='trash'&&recycle?<>
          {recycle.length===0?<div className="lh-empty"><Trash2 size={20} aria-hidden="true"/><p>回收站为空</p></div>:
            <Group label={'已删除文档 · '+recycle.length}>{recycle.map(r=>{
              const name=r.original.split('/').at(-1), path=[r.root,...r.original.split('/').slice(0,-1)].join('/')
              const blocked=r.backup && r.backup!=='present'?backupNote[r.backup]:undefined
              const pending=restoring===r.token, error=restoreError?.token===r.token?restoreError.text:undefined
              // Keep the active retry target focused during the request; restore() guards reentry.
              return <div className="lh-recycle" key={r.root+':'+r.token} ref={error?failedRow:undefined}>
                <div><strong>{name}</strong><small title={path}>{path}</small>
                  {blocked&&!error&&<small>{blocked}</small>}
                  {error&&<p id={restoreErrorId} className="panel-error-text lh-recycle-error" role="alert">{error}</p>}
                </div>
                <button type="button" className="lh-text" disabled={!!blocked||!!restoring&&!pending}
                  aria-disabled={pending||undefined} aria-describedby={error?restoreErrorId:undefined}
                  onClick={e=>void restore(r,e.currentTarget)}>{pending?'正在还原…':'还原'}</button>
              </div>
            })}</Group>}
          {recycle.some(r=>r.backup && r.backup!=='present')&&<button ref={reloadButton} type="button" className="plain" disabled={!!restoring}
            onClick={e=>refreshView(e.currentTarget)}>刷新状态</button>}
          {notice&&<p role="status" className="lh-feedback">{notice}</p>}
        </>:<p role="status" className="lh-status">正在读取…</p>}
      {actionError&&<p role="alert" className="panel-error-text">{actionError}</p>}
      {place==='maintenance'&&usage&&!loadError&&ordinaryDocs.length>0&&<details className="lh-detail lh-draft-detail">
        <summary>含草稿的文档 · {ordinaryDocs.length}</summary>
        <div className="lh-draft-list">
          {ordinaryDocs.map(({d,file})=><button key={d.doc} className="lh-draft" disabled={ws.navigationPending} onClick={()=>chooseDraft(file)}><span>{fullPath(file)}</span><small>{new Date(d.modified).toLocaleString()}</small></button>)}
        </div>
      </details>}
      {place==='maintenance'&&usage&&!loadError&&recoveryDocs.length>0&&<details className="lh-detail lh-draft-detail">
        <summary>含恢复副本的文档 · {recoveryDocs.length}</summary><p>恢复副本是异常退出保护，并不代表原文件已保存。</p>
        <div className="lh-draft-list">
          {recoveryDocs.map(({d,file})=><button key={d.doc} className="lh-draft" disabled={ws.navigationPending} onClick={()=>chooseDraft(file)}><span>{fullPath(file)}</span><small>{new Date(d.modified).toLocaleString()}</small></button>)}
        </div>
      </details>}
      {place==='maintenance'&&usage&&!loadError&&unlocated.length>0&&<details className="lh-detail lh-draft-detail">
        <summary>原文档尚未定位 · {unlocated.length}</summary>
        <p>草稿及恢复副本仍保存在本机。核对文件后可复制原文；不会自动附加到其他文件，也不会删除旧记录。</p>
        <div className="lh-draft-list">
          {unlocated.map(row=><UnlocatedDraftRow key={row.doc} row={row}/>)}
        </div>
      </details>}
  </div>
}
