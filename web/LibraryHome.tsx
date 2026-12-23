import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  AlignCenter, AlignLeft, AlignRight, ArrowLeft, ArrowRight, ChevronRight,
  FilePlus2, FolderPlus, ListTree, Search, Trash2
} from 'lucide-react'
import { api, ApiError, fullPath, message, sizeOf } from './api'
import { workspace as ws } from './workspace'
import { Panel } from './Panel'
import { ChoiceSelect } from './ChoiceSelect'
import { readPref, tryWritePref } from './navPrefs'
import { startup } from './libraryState'
import './libraryHome.css'

type Place = 'home' | 'maintenance' | 'trash'
type Action = 'create' | 'folder' | 'search'
type BackupState = 'present'|'missing'|'unavailable'|'busy'
type RecycleEntry = {root:string;original:string;token:string;backup?:BackupState}
const backupNote = {
  missing:'未找到回收副本。请查看文档原位置；回收记录已保留。',
  unavailable:'暂时无法核对回收副本。请检查磁盘后刷新状态。',
  busy:'正在移动文档，稍后请刷新状态。'
}
type Usage = {
  documents:number; bytes:number; images:number|null; logs:number|null; database:number; canOpenLogs:boolean; recycleCount:number
  versions:{count:number;bytes:number}; drafts:{count:number;bytes:number}
  draftDocs:{doc:string;count:number;modified:number}[]; offline:string[]; pending:number
}
type Audit = {unreadable:string[];candidates:string[]|null}
const titles = {home:'文库与工作区',maintenance:'存储与维护',trash:'回收站'}
const aligns = [{value:'left',label:'左对齐',Icon:AlignLeft},{value:'center',label:'居中',Icon:AlignCenter},{value:'right',label:'右对齐',Icon:AlignRight}]

function Group({label,children}:{label:string;children:ReactNode}) {
  return <section className="lh-group" aria-label={label}><h3>{label}</h3>{children}</section>
}
function Row({label,children}:{label:string;children:ReactNode}) {
  return <div className="lh-row"><span>{label}</span><div className="lh-control">{children}</div></div>
}
function FactList({items}:{items:[string,ReactNode][]}) {
  return <dl className="lh-facts">{items.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
}
function exportReport(value:Usage,audit?:Audit) {
  const {offline,draftDocs,...summary}=value
  const report={...summary,offline:offline.length,watching:ws.online,unreadable:audit?.unreadable.length,candidates:audit?.candidates?.length??(audit?null:undefined)}
  const href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}))
  const a=document.createElement('a'); a.href=href; a.download='localmd-diagnostics.json'; a.click()
  window.setTimeout(()=>URL.revokeObjectURL(href),1000)
}

export function LibraryHome({done,openTools}:{done:()=>void;openTools:(action:Action)=>void}) {
  const [place,setPlace]=useState<Place>('home')
  const [start,setStart]=useState(startup)
  const [highlight,setHighlight]=useState(()=>readPref('highlightLine',false,x=>typeof x==='boolean'))
  const [align,setAlign]=useState(()=>readPref<string>('imageAlign','left',x=>aligns.some(a=>a.value===x)))
  const [prefsError,setPrefsError]=useState('')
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
  const [opening,setOpening]=useState(false)
  const viewEpoch=useRef(0)
  const openingFor=useRef<number|null>(null)
  const auditRequest=useRef<AbortController|null>(null)
  const body=useRef<HTMLDivElement>(null)
  const returnTo=useRef<Exclude<Place,'home'>|null>(null)
  const returnButton=useRef<Partial<Record<Place,HTMLButtonElement|null>>>({})
  const backButton=useRef<HTMLButtonElement>(null)
  const reloadButton=useRef<HTMLButtonElement>(null)
  const resumeReloadFocus=useRef(false)
  useLayoutEffect(()=>{
    if(body.current)body.current.scrollTop=0
    if(place==='home' && returnTo.current) {
      returnButton.current[returnTo.current]?.focus({preventScroll:true});returnTo.current=null
    }
  },[place])
  useEffect(()=>{
    if(place==='home')return
    const req=new AbortController()
    setLoadError(''); setUsage(undefined); setRecycle(undefined)
    const request = place==='trash'
      ? api<{entries:RecycleEntry[]}>('/library/recycle','GET',undefined,false,req.signal).then(v=>{if(!req.signal.aborted)setRecycle(v.entries)})
      : api<Usage>('/library/usage','GET',undefined,false,req.signal).then(v=>{if(!req.signal.aborted)setUsage(v)})
    request.catch(e=>{if(!req.signal.aborted)setLoadError(message(e))})
    return ()=>req.abort()
  },[place,revision])
  useEffect(()=>()=>auditRequest.current?.abort(),[])
  useLayoutEffect(()=>{
    if(restoreError)failedRow.current?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[restoreError])

  // The retry or reload trigger is removed while the view loads. Park its focus on the
  // stable Back control; leave focus alone if the user moves it while waiting.
  useLayoutEffect(()=>{
    if(place==='home'||(!usage&&!recycle&&!loadError)||!resumeReloadFocus.current)return
    resumeReloadFocus.current=false
    if(document.activeElement===backButton.current)
      reloadButton.current?.focus({preventScroll:true})
  },[place,usage,recycle,loadError])

  function rememberLoadingHeight() {
    // Avoid a jump to a one-line loading shell while reading the replacement.
    const panel = body.current?.closest('dialog')
    if (panel) panel.style.setProperty('--library-loading-height', panel.getBoundingClientRect().height + 'px')
  }
  function refreshView(from:HTMLButtonElement) {
    rememberLoadingHeight()
    if(document.activeElement===from && backButton.current){
      backButton.current.focus({preventScroll:true})
      resumeReloadFocus.current=document.activeElement===backButton.current
    }
    if(place==='trash')setRestoreError(undefined)
    reload(n=>n+1)
  }

  function go(next:Place) {
    // Returning to the same named page does not revive its old request's feedback.
    viewEpoch.current++
    if (next !== 'home') rememberLoadingHeight()
    resumeReloadFocus.current=false
    auditRequest.current?.abort();setChecking(false)
    setActionError('');setRestoreError(undefined);setNotice('');setUsage(undefined);setRecycle(undefined);setLoadError('')
    if(next==='home'&&place!=='home')returnTo.current=place
    setPlace(next)
  }
  function savePref(key:string,value:string|boolean,after:()=>void) {
    if(!tryWritePref(key,value)){setPrefsError('浏览器未保存，请检查浏览器的存储权限。');return}
    setPrefsError('');after()
  }
  const startupOptions=[
    ...(start.startsWith('doc:') && start!=='doc:'+ws.active?.id?[{value:start,label:'指定文档 · '+(ws.catalog.docs.find(d=>d.docId===start.slice(4))?.path??'暂不可用')}]:[]),
    ...(ws.active?[{value:'doc:'+ws.active.id,label:'打开当前文档 · '+ws.active.file.path}]:[]),
    {value:'latest',label:'打开最近修改的文档'},{value:'resume',label:'恢复上次工作区'},{value:'blank',label:'空白工作区'}
  ]
  const pathsWritable=ws.catalog.roots.some(r=>r.access==='edit')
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
  async function restore(entry:RecycleEntry) {
    if(restoring || (entry.backup && entry.backup!=='present'))return
    setRestoring(entry.token);setRestoreError(undefined);setActionError('');setNotice('')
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
      setRestoring('');return
    }
    setRecycle(old=>old?.filter(r=>r.token!==entry.token||r.root!==entry.root))
    setNotice('已还原 '+entry.root+'/'+entry.original)
    try {await ws.refresh()}catch{setActionError('已还原，目录暂未刷新。请重新打开文库查看。')}
    finally{setRestoring('')}
  }
  async function openLogs(){
    if(openingFor.current!==null)return
    const startedIn=viewEpoch.current
    openingFor.current=startedIn
    setOpening(true);setActionError('')
    // Opening the OS window cannot be undone by leaving this view. Keep it single-flight
    // until it settles, but never report an old launch failure in a different view.
    try{await api('/library/logs','POST')}
    catch(e){if(viewEpoch.current===startedIn)setActionError(message(e))}
    finally{openingFor.current=null;setOpening(false)}
  }
  return <Panel title={titles[place]} focusKey={place} lightDismiss onDismiss={()=>{if(!restoring)done()}}
    leading={place==='home'?undefined:<button ref={backButton} className="icon" type="button" title="返回文库与工作区" aria-label="返回文库与工作区" disabled={!!restoring}
      onBlur={()=>{resumeReloadFocus.current=false}} onClick={()=>go('home')}><ArrowLeft size={17}/></button>}>
    <div ref={body} className="dialog-content library-home" data-view={place}
      data-loading={(place !== 'home' && !loadError && !(place === 'trash' ? recycle : usage)) || undefined}>
      {place==='home'?<>
        <Group label="常用操作"><div className="lh-actions">
          <button disabled={!pathsWritable} onClick={()=>openTools('create')}><FilePlus2/>新建文档</button>
          <button disabled={!pathsWritable} onClick={()=>openTools('folder')}><FolderPlus/>新建文件夹</button>
          <button onClick={()=>openTools('search')}><Search/>全文搜索</button>
        </div></Group>
        <Group label="工作区">
          <Row label="启动时"><ChoiceSelect label="启动时" className="lh-startup-choice" matchTriggerWidth value={start} options={startupOptions} onChange={val=>savePref('startup',val,()=>{setStart(val);ws.rememberSession()})}/></Row>
          <Row label="文档导航"><div className="lh-actions lh-travel">
            <button disabled={!ws.back.length} onClick={()=>{done();ws.travel(-1)}}><ArrowLeft/>后退</button>
            <button disabled={!ws.forward.length} onClick={()=>{done();ws.travel(1)}}>前进<ArrowRight/></button>
          </div></Row>
          <Row label="文档目录"><button className="lh-text" disabled={!ws.active?.editable} onClick={()=>{done();ws.makeToc()}}><ListTree size={15}/>生成或更新目录</button></Row>
        </Group>
        <Group label="写作偏好">
          <button className="lh-nav" disabled={!ws.active} onClick={()=>{done();window.dispatchEvent(new Event('localmd:focus'))}}><span>专注写作</span><ChevronRight/></button>
          <Row label="高亮当前段落"><button className="settings-switch" role="switch" aria-label="高亮当前段落" aria-checked={highlight} onClick={()=>savePref('highlightLine',!highlight,()=>{setHighlight(!highlight);window.dispatchEvent(new Event('localmd:writing'))})}><span className="settings-switch-track" aria-hidden="true"/></button></Row>
          <Row label="独立图片对齐"><div className="lh-align" role="radiogroup" aria-label="独立图片对齐">
            {aligns.map(({value,label,Icon})=><label title={label} key={value}><input type="radio" name="lh-image-align" aria-label={label} checked={align===value} onChange={()=>savePref('imageAlign',value,()=>{setAlign(value);window.dispatchEvent(new Event('localmd:writing'))})}/><Icon aria-hidden="true" size={16}/></label>)}
          </div></Row>
        </Group>
        {prefsError&&<p role="alert" className="panel-error-text">{prefsError}</p>}
        <nav className="lh-subpages" aria-label="文库维护">{(['maintenance','trash'] as const).map(p=><button className="lh-nav" key={p} ref={el=>{returnButton.current[p]=el}} onClick={()=>go(p)}>{titles[p]}<ChevronRight/></button>)}</nav>
      </>:loadError?<div className="lh-status"><p role="alert" className="panel-error-text">{loadError}</p>
        <button className="plain" ref={reloadButton}
          onClick={e=>refreshView(e.currentTarget)}>重试</button></div>
        :place==='maintenance'&&usage?<>
          <Group label="存储用量"><FactList items={[
            ['Markdown 文档',usage.documents+' 份 · '+sizeOf(usage.bytes)],['版本快照',usage.versions.count+' 个 · '+sizeOf(usage.versions.bytes)],
            ['草稿与基线',usage.drafts.count+' 个 · '+sizeOf(usage.drafts.bytes)],['图片库',usage.images===null?'暂不可用':sizeOf(usage.images)],['数据库',sizeOf(usage.database)],['运行日志',usage.logs===null?'暂不可用':sizeOf(usage.logs)]
          ]}/></Group>
          {(usage.logs===null||usage.images===null)&&<p role="status" className="lh-feedback">
            {usage.logs===null?'无法统计日志目录。':''}{usage.images===null?'无法统计图片目录。':''}其他信息仍可查看。
          </p>}
          {usage.draftDocs.length>0&&<details className="lh-detail"><summary>含草稿的文档 · {usage.draftDocs.length}</summary>
            {usage.draftDocs.map(d=>{const file=ws.catalog.docs.find(f=>f.docId===d.doc);return file?<button key={d.doc} className="lh-draft" onClick={()=>{done();void ws.open(file,false,()=>ws.dialog('drafts'))}}><span>{fullPath(file)}</span><small>{new Date(d.modified).toLocaleString()}</small></button>:null})}
          </details>}
          <Group label="运行状态"><FactList items={[
            ['文件监听',ws.online?'已连接':'正在重连'],['待核对保存',usage.pending],['离线目录',usage.offline.join('、')||'无']
          ]}/></Group>
          <Group label="检查与诊断"><div className="lh-actions">
            <button onClick={()=>void inspect()} aria-disabled={checking||undefined} aria-busy={checking||undefined}>{checking?'检查中…':'检查文档和图片'}</button>
            <button onClick={()=>exportReport(usage,audit)}>导出诊断摘要</button>
            {usage.canOpenLogs&&<button disabled={opening} onClick={()=>void openLogs()}>打开日志</button>}
          </div></Group>
          {audit&&<details open className="lh-detail"><summary>{audit.unreadable.length} 份不可读或过大 · {audit.candidates===null?'图片检查未执行':audit.candidates.length+' 张图片未在当前文档中找到引用'}</summary>
            {audit.candidates===null?<p>无法读取图片目录，文档检查结果仍可查看。</p>:<p>历史版本、草稿或离线文档仍可能引用这些图片。</p>}
            {(audit.unreadable.length>0||!!audit.candidates?.length)&&<ul>{audit.unreadable.map(id=><li key={'doc:'+id}>{ws.catalog.docs.find(d=>d.docId===id)?.path??'未知文档'}</li>)}{audit.candidates?.map(n=><li key={'image:'+n}>{n}</li>)}</ul>}
          </details>}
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
                  onClick={()=>void restore(r)}>{pending?'正在还原…':'还原'}</button>
              </div>
            })}</Group>}
          {recycle.some(r=>r.backup && r.backup!=='present')&&<button ref={reloadButton} type="button" className="plain" disabled={!!restoring}
            onClick={e=>refreshView(e.currentTarget)}>刷新状态</button>}
          {notice&&<p role="status" className="lh-feedback">{notice}</p>}
        </>:<p role="status" className="lh-status">正在读取…</p>}
      {place!=='home'&&actionError&&<p role="alert" className="panel-error-text">{actionError}</p>}
    </div>
  </Panel>
}
