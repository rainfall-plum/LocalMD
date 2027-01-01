import {defaultDocumentDensity,isDocumentDensity,type DocumentDensity} from '../shared/documentDensity'
import {isDocumentWidthPercent,isWidthPreviewTransparency,defaultWidthPreviewTransparency,type DocumentWidthPercent,type ContentWidthMetrics} from '../shared/documentWidth'
import { LibraryTools, tools } from './LibraryTools'
import { FolderView } from './DirectoryBrowser'
import { Pin } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import {installUiHints} from '../shared/uiHints'
import '../shared/uiHints.css'
import { BrandMark } from './BrandMark'
import { PathConflictNotice } from './PathConflictNotice'
import {
  AlertTriangle, BookOpen, Check, ChevronLeft, ChevronRight, Columns2, FileText, FolderOpen, History,
  Ellipsis, LoaderCircle, LockKeyhole, PanelLeftOpen, PenLine, RefreshCcw, Save, Search, SquarePen, X,
} from 'lucide-react'
import Editor from '../editor/Editor'
import { isSaveShortcut } from '../shared/saveShortcut'
import type {TableWidthMap} from '../src/table-widths'
import { api,docPath,clock, diagram, image, nameOf, type Entry } from './api'
import { workspace as ws, type BufferDoc } from './workspace'
import { useReorder } from './useReorder'
import Sidebar from './Sidebar'
import { FileCaption, distinctParentLabels } from './navigationLabels'
import Dialogs, { Copy } from './Dialogs'
import { LayoutMenu } from './LayoutMenu'
import { beginCopyIntent, CopyPath, nativePath } from './filePaths'
import { copyDocumentMarkdown } from './documentCopy'
import { WorkspaceMenus } from './WorkspaceMenus'
import { readPref, writePref, tryWritePref, asBool, asToolbar, type ToolbarMode } from './navPrefs'
import { useTheme } from './theme'
import './styles.css'
import './layout.css'

const modes = [
  ['wysiwyg', '所见即所得', SquarePen],
  ['ir', '即时渲染', PenLine],
  ['sv', '分屏预览', Columns2],
] as const

function Tabs() {
  const active = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLElement>(null)
  const rail = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const geometry = useRef({ width: 0, activeVisible: false })
  const [edges, setEdges] = useState({ overflow: false, left: false, right: false })
  const hasTabs = ws.persistenceMode==='draft' && ws.tabs.length > (ws.directory?0:1)
  const selected = ws.active
  const measure = useCallback(() => {
    const viewport = rail.current, row = track.current, host = bar.current
    if (!viewport || !row || !host) return
    const previous = geometry.current
    const hostStyle = getComputedStyle(host)
    // Compare against the entire available bar so the controls don't keep
    // themselves visible after the tab strip would fit without them.
    const available = host.clientWidth - parseFloat(hostStyle.paddingInlineStart) - parseFloat(hostStyle.paddingInlineEnd) - (host.querySelector('.tab-menu-trigger')?.getBoundingClientRect().width??0)
    const overflow = row.scrollWidth > available + 1
    const tab = active.current
    if (tab && viewport.clientWidth < previous.width && previous.activeVisible) revealTab(viewport, tab)
    const left = viewport.scrollLeft > 1
    const right = viewport.scrollWidth - viewport.clientWidth - viewport.scrollLeft > 1
    geometry.current = { width: viewport.clientWidth, activeVisible: !!tab && visibleTab(viewport, tab) }
    setEdges(old => old.overflow === overflow && old.left === left && old.right === right ? old : { overflow, left, right })
    // A keyboard user should retain a useful focus target if all tabs now fit.
    if (!overflow && (document.activeElement as HTMLElement | null)?.closest('.tab-overflow')?.parentElement === host) {
      tab?.querySelector<HTMLButtonElement>('.tab-name')?.focus({ preventScroll: true })
    }
  }, [])

  useLayoutEffect(() => {
    const viewport = rail.current, row = track.current, host = bar.current
    if (!viewport || !row || !host) return
    const resize = new ResizeObserver(measure)
    resize.observe(host); resize.observe(viewport); resize.observe(row)
    viewport.addEventListener('scroll', measure, { passive: true })
    measure()
    return () => {
      resize.disconnect()
      viewport.removeEventListener('scroll', measure)
      geometry.current = { width: 0, activeVisible: false }
    }
  }, [hasTabs, measure])

  useLayoutEffect(() => {
    if (!rail.current || !active.current) return
    revealTab(rail.current, active.current)
    measure()
  }, [selected, hasTabs, measure])

  const dragProps = useReorder('x', (from, to, after) => {
    ws.moveTab(from, to, after)
    requestAnimationFrame(measure)
  })
  if (!hasTabs) return null
  const context = distinctParentLabels(ws.tabs.map(doc => doc.file))
  const advance = (direction: number) => {
    const viewport = rail.current
    if (!viewport || !(direction < 0 ? edges.left : edges.right)) return
    viewport.scrollBy({ left: direction * Math.max(1, Math.floor(viewport.clientWidth * .82)) })
  }
  return <nav className="tab-bar" aria-label="打开的文档" ref={bar}>
    <div className="tabs" onWheel={e=>{
      const el=e.currentTarget
      if(!e.ctrlKey && !e.shiftKey && el.scrollWidth>el.clientWidth && Math.abs(e.deltaY)>Math.abs(e.deltaX))el.scrollLeft+=e.deltaY
    }} id="localmd-open-tabs" ref={rail}><div className="tab-track" ref={track}>
      {ws.tabs.map(doc => {
        const name = nameOf(doc.file), note = context.get(doc.id)
        return <div key={doc.id} {...dragProps(doc.id, 'tabs')} data-menu-doc={doc.id} ref={selected === doc ? active : undefined} className={'tab'+(selected === doc ? ' current' : '')}
          onAuxClick={e=>{if(e.button===1){e.preventDefault();ws.close(doc)}}} onMouseDown={e=>{if(e.button===1)e.preventDefault()}}>
          <button className="tab-name" title={doc.label} aria-label={note ? doc.label : name} aria-description={doc.conflict ? '存在外部修改' : doc.dirty ? '未保存' : !doc.writable && !doc.acquiring ? '只读' : undefined} aria-current={selected===doc?'page':undefined} onClick={()=>void ws.open(doc.file)}>
            {ws.isPinned(doc.id)&&<Pin className="tab-pin" size={13}/>}
            <FileCaption name={name} />
            {note && <span className="tab-context truncate" aria-hidden="true">{note}</span>}
            {doc.conflict?<AlertTriangle className="bad" size={12}/>:doc.dirty?<i aria-label="未保存"/>:!doc.writable&&!doc.acquiring&&<LockKeyhole size={12}/>}
          </button>
          <button className="icon" title={note ? '关闭 '+doc.label : undefined} disabled={doc.saving || !!doc.uploading || doc.acquiring || doc.composing} aria-label={'关闭 '+(note ? doc.label : name)} onClick={()=>ws.close(doc)}><X/></button>
        </div>
      })}
    </div></div>
    {edges.overflow && <div className="tab-overflow" role="group" aria-label="浏览打开的文档">
      <button className="icon" type="button" aria-controls="localmd-open-tabs" aria-label="查看左侧的标签" title="查看左侧的标签" aria-disabled={!edges.left} onClick={()=>advance(-1)}><ChevronLeft aria-hidden="true" /></button>
      <button className="icon" type="button" aria-controls="localmd-open-tabs" aria-label="查看右侧的标签" title="查看右侧的标签" aria-disabled={!edges.right} onClick={()=>advance(1)}><ChevronRight aria-hidden="true" /></button>
    </div>}
    <button className="icon tab-menu-trigger" aria-label="标签管理" aria-expanded={false} aria-haspopup="menu" title="标签管理" onClick={e=>window.dispatchEvent(new CustomEvent('localmd:manage-tabs',{detail:e.currentTarget}))}><Ellipsis size={16}/></button>
  </nav>
}

function visibleTab(rail: HTMLDivElement, tab: HTMLDivElement) {
  const view = rail.getBoundingClientRect(), cell = tab.getBoundingClientRect()
  return cell.left >= view.left - 1 && cell.right <= view.right + 1
}

function revealTab(rail: HTMLDivElement, tab: HTMLDivElement) {
  const view = rail.getBoundingClientRect(), cell = tab.getBoundingClientRect()
  if (cell.left < view.left - 1) rail.scrollLeft += cell.left - view.left
  else if (cell.right > view.right + 1) rail.scrollLeft += cell.right - view.right
}

function Notices({ doc }: { doc: BufferDoc }) {
  return <>
    {doc.missing
      ? <section role="alert" className="banner warn"><AlertTriangle />文件已移除或暂时不可访问。<Copy doc={doc} /><button onClick={() => void doc.check()}>重试</button></section>
      : doc.leaseUncertain ? <section role="status" className="banner warn"><LockKeyhole />暂时无法确认编辑权，已暂停编辑。连接恢复后会自动核对。
          {doc.dirty && <Copy doc={doc} />}<button onClick={() => void doc.renew()}>重新核对</button></section>
        : null}
    {doc.leaseMessage && !doc.missing && <section role="status" className="banner warn"><LockKeyhole />{doc.leaseMessage}
      {doc.dirty && <Copy doc={doc} />}{doc.canRetryLease && <button onClick={() => doc.resumeLease()}>重新核对</button>}</section>}
    {doc.conflict && <section role="alert" className="banner warn"><AlertTriangle />检测到外部修改，已保留双方内容。<button onClick={() => ws.dialog('conflict')}>查看差异</button></section>}
    {!!doc.drafts.length && !doc.conflict && <section className="banner"><History />{draftNotice(doc)}<button onClick={() => ws.dialog('drafts')}>{draftLabel(doc)}</button></section>}
    {doc.saveOutcomeUnknown&&<section role="alert" className="banner warn"><AlertTriangle />原文件保存结果待核对，当前内容仍保留。<Copy doc={doc}/><button disabled={ws.navigationPending||doc.saving} onClick={()=>void doc.save()}>核对保存结果</button></section>}
    {(doc.error || doc.draftError || doc.recoveryError) && <section role="alert" className="banner warn"><AlertTriangle />{doc.error || doc.draftError || doc.recoveryError}
      <Copy doc={doc} /><button onClick={() => { if(!doc.saveOutcomeUnknown)doc.error = ''; void doc.flush(); void doc.check() }}>重试检查</button></section>}
  </>
}

function draftLabel(doc:BufferDoc){const recovery=doc.drafts.filter(d=>d.kind==='recovery').length;return recovery===0?'查看草稿':recovery===doc.drafts.length?'查看恢复副本':'查看草稿与恢复副本'}
function draftNotice(doc:BufferDoc){const recovery=doc.drafts.filter(d=>d.kind==='recovery').length,draft=doc.drafts.length-recovery;return '发现 '+[draft?draft+' 份未提交的草稿':'',recovery?recovery+' 份恢复副本':''].filter(Boolean).join('和')+'。'}
function status(doc: BufferDoc) {
  if (doc.saving) return '正在保存…'
  if (doc.saveOutcomeUnknown) return '保存结果待核对'
  if (doc.uploading) return '正在上传图片…'
  if (doc.conflict) return '发生冲突'
  if (ws.persistenceMode==='direct'&&doc.dirty) return '原文件未保存'
  if (doc.error || doc.draftError || doc.recoveryError) return '等待处理'
  if (doc.acquiring) return '正在打开…'
  if (!doc.editable) return '只读'
  if (doc.dirty) return doc.draftSeq === doc.seq ? '草稿已保存 ' + clock(doc.draftAt) : '未保存'
  if (doc.hasRestoredDraftToClean) return '待确认已恢复内容'
  return doc.savedAt ? '已写入原文件 ' + clock(doc.savedAt) : '已同步'
}

type Presentation={ exitMode?:()=>void; full:boolean; documentDensity:DocumentDensity; documentWidthPercent:DocumentWidthPercent; onContentWidth:(value:ContentWidthMetrics)=>void; reading:boolean; outline:boolean; toolbar:ToolbarMode; resolvedTheme:'light'|'dark'; setOutline:(v:boolean)=>void; search:(term?:string)=>void }
function DocumentView({doc,view}:{doc:BufferDoc;view:Presentation}) {
  const {access,warning,truncated}=doc.currentDisk
  const large=truncated||doc.file.size>ws.session.ui.maxFileMiB*1048576
  const canTakeover=doc.canTakeover&&!large
  const holdingLocal=truncated&&doc.conflict&&doc.dirty
  const readonlyNote=holdingLocal?'磁盘文件超过大小限制。当前显示尚未写入原文件的本地内容。':warning||(doc.userReadOnly?'当前文档已设为只读，可通过文档菜单取消编辑保护。':'当前文档只读')
  const note=doc.missing||doc.acquiring||doc.leaseUncertain?'':(doc.userReadOnly||access!=='edit')?readonlyNote:canTakeover?'当前标签只读：编辑权暂被占用，释放后会自动重新核对。':''
  const takeover=()=>{if(ws.active===doc && doc.canTakeover&&!large)ws.dialog('takeover')}
  const copy=()=>{if(ws.active===doc)void copyDocumentMarkdown(doc)}
  const showHost=large||!!(warning&&!doc.text)||view.reading||view.toolbar==='hidden'
  return <>
    <Notices doc={doc} />
    {ws.persistenceMode==='direct'&&doc.dirty&&doc.checkpointCovered&&doc.recoverySeq===doc.seq&&doc.recoveryAt>0&&<div className="banner recovery-notice" role="status" title={'恢复副本已保存，原文件未保存 · '+clock(doc.recoveryAt)}>恢复副本已保存，原文件未保存</div>}
    {note&&showHost&&<div className="owner-access-bar" aria-label="文档权限"><span>{note}</span><Copy doc={doc}/>{canTakeover&&<button type="button" className="text-button" onClick={takeover}>接管编辑</button>}</div>}
    <div className="editing">
      {large || (warning && !doc.text) ? <pre className="raw">{doc.text || warning}</pre> :
        <Editor docId={doc.id} onCopyIntent={beginCopyIntent} jump={doc.jump} onJumpSent={()=>{doc.jump=undefined}} onFollow={href=>void ws.follow(href,doc.id)}
          onFullSearch={()=>tools({action:'search'})} onExitMode={view.exitMode} value={doc.text} mode={doc.mode} readOnly={!doc.editable || view.reading}
          allowMarkdownConversion={doc.allowMarkdownConversion}
          blockEditing={ws.blockEditing} autoContextPanel={ws.autoContextPanel} selectionToolbar={ws.selectionToolbar} nestedOrderedMarkers={ws.newOrderedMarkers} legacyOrderedMarkers={ws.legacyOrderedMarkers} showHeadingActions={ws.showHeadingActions} headingActionsBusy={doc.saving||doc.uploading>0||doc.composing}
          headingBaseline={{rev:doc.disk.baseRev,text:doc.disk.text}}
          reading={view.reading} resolvedTheme={view.resolvedTheme} toolbar={view.reading ? 'hidden' : view.toolbar} fullWidth={view.full} documentWidthPercent={view.documentWidthPercent} documentDensity={view.documentDensity} onContentWidth={view.onContentWidth} outlineOpen={view.outline} onOutlineToggle={view.setOutline} onSearch={()=>view.search()}
          takeoverOpen={ws.modal==='takeover' && ws.active===doc && !showHost} accessNote={!showHost?note:''} onAccessCopy={note&&!showHost?copy:undefined} onAccessTakeover={canTakeover&&!showHost?takeover:undefined}
          history={doc.historySnapshot(!view.reading)} getHistorySnapshot={()=>doc.historySnapshot(!view.reading)}
          onHistoryChange={(request,allowed)=>doc.acceptHistoryChange(request,allowed&&!view.reading)}
          onHistorySync={(domain,id,allowed)=>doc.syncHistoryState(domain,id,allowed&&!view.reading)}
          onDomainChange={(domain,text,allowed)=>doc.acceptEditorChange(domain,text,allowed&&!view.reading)}
          loadTableWidths={()=>api<TableWidthMap>(docPath(doc.id)+'/table-widths')}
          saveTableWidths={(key,widths,domain,seq)=>{
            const h=doc.historySnapshot(!view.reading),lease=doc.lease
            if(!h.editable||h.domain!==domain||h.seq!==seq||!lease)throw Error('编辑状态已变化，未修改表格列宽')
            return api(docPath(doc.id)+'/table-widths','PUT',{tableKey:key,widths,token:lease.token,epoch:lease.epoch})
          }}
          onChange={text => doc.edit(text)} onSave={() => void doc.save()} onUpload={file => doc.putImage(file)}
          resolveImage={path => image(doc.id, path)} renderPlantUML={source => diagram(doc.id, source)}
          onComposing={active => doc.setComposing(active)}
          onError={error => ws.notify(error, true)} />}
    </div>
  </>
}

function Breadcrumb({doc,onNavigate}:{doc?:BufferDoc;onNavigate:()=>void}) {
  const folder=ws.currentFolder??ws.directory
  const label = folder?[folder.root,folder.path].filter(Boolean).join('/'):doc?.label
  const segments=label?.split('/')??[], name=segments.at(-1), parents=segments.slice(0,-1)
  return <nav className="breadcrumb" aria-label="当前位置" title={label}>
    {parents.length>0&&<div className="crumb-parents">
      {parents.map((part,i)=><div className="crumb-folder" key={i}>
        {i>0&&<ChevronRight size={12} aria-hidden="true"/>}
        <button className="truncate" title={'查看 '+part+' 中的文件'} onClick={()=>void ws.openFolder({root:segments[0],path:parents.slice(1,i+1).join('/')}).then(ok=>{if(ok)onNavigate()})}>{part}</button>
      </div>)}
    </div>}
    <div className="crumb-current">{parents.length>0&&<ChevronRight size={12} aria-hidden="true"/>}
      {doc && name ? <CopyPath path={nativePath(doc.file.rootId, doc.file.path)} action="复制文件路径" compact current>{name}</CopyPath> : <span className="truncate" aria-current="page">{ws.currentFolder?.title??(ws.directory?'目录暂不可用':'工作区')}</span>}
    </div>
  </nav>
}

function Empty({search}:{search:()=>void}) {
  return <div className="empty">
    <div className="empty-icon"><FolderOpen size={34} /></div>
    <h1>{ws.catalog.docs.length ? '选择一份文档' : '等待 Markdown 文档'}</h1>
    {ws.catalog.docs.length ? <>
      <p>按文件名或路径查找，或继续最近修改的文档。<span className="empty-keyboard-hint"> 也可按 <kbd>Ctrl + K</kbd>。</span></p>
      <div className="empty-actions">
        <button className="primary" onClick={() => search()}><Search size={16} aria-hidden="true" />搜索文件</button>
        {ws.closedFiles.some(f=>ws.catalog.docs.some(d=>d.docId===f.docId))&&<button className="plain" onClick={()=>void ws.reopenLast()}>{ws.persistenceMode==='direct'?'重新打开已关闭文档':'重新打开已关闭标签'}</button>}
        <button className="plain" onClick={() => void ws.open(ws.catalog.docs[0])}><FileText size={16} aria-hidden="true" />打开最近修改的文档</button>
      </div>
    </> : <>
      <p>将 .md 文件放入以下目录，LocalMD 会自动识别。</p>
      {ws.catalog.roots.length>0&&<ul className="empty-roots" aria-label="监听目录">
        {ws.catalog.roots.map(root=><li key={root.id}><FolderOpen size={15} aria-hidden="true"/><div>
          <code>{root.path}</code>{!root.online&&<span className="root-offline">目录离线</span>}
        </div></li>)}
      </ul>}
      <button className="plain" onClick={() => ws.resync()}><RefreshCcw size={14} />重新检查</button>
    </>}
  </div>
}

const minWidth=204,maxWidth=420,initialWidth=250
function App(){
  useEffect(() => installUiHints(), [])
  useSyncExternalStore(ws.subscribe,ws.snapshot)
  const input=useRef<HTMLInputElement>(null)
  const [narrow,setNarrow]=useState(()=>matchMedia('(max-width:799px)').matches)
  const [desktopOpen,setDesktopOpen]=useState(()=>readPref('sidebarOpen',true,asBool))
  const [mobileOpen,setMobileOpen]=useState(false)
  const [width,setWidth]=useState(()=>readPref('sidebarWidth',initialWidth,v=>typeof v==='number'&&v>=minWidth&&v<=maxWidth))
  const drag=useRef<{owner:HTMLDivElement;pointer:number;x:number;width:number;last:number}|null>(null)
  const [dragging,setDragging]=useState(false)
  const [request,setRequest]=useState<{term:string;locate?:Entry}>()
  const [full,setFull]=useState(()=>readPref('fullWidth',false,asBool))
  const [documentDensity,setDocumentDensity]=useState<DocumentDensity>(()=>readPref('documentDensity',defaultDocumentDensity,isDocumentDensity))
  const [documentWidthPercent,setDocumentWidthPercent]=useState<DocumentWidthPercent>(()=>readPref<DocumentWidthPercent>('documentWidthPercent',null,isDocumentWidthPercent))
  const [widthPreviewTransparency,setWidthPreviewTransparency]=useState(()=>readPref('widthPreviewTransparency',defaultWidthPreviewTransparency,isWidthPreviewTransparency))
  const [widthMeasurement,setWidthMeasurement]=useState<{docId:string;value:ContentWidthMetrics}>()
  const [folderWidthMeasurement,setFolderWidthMeasurement]=useState<{key:string;value:ContentWidthMetrics}>()
  const [toolbar,setToolbar]=useState<ToolbarMode>(()=>readPref('toolbar','compact',asToolbar))
  const [outline,setOutline]=useState(false)
  const [reading,setReading]=useState(false)
  const {theme,setTheme,resolvedTheme}=useTheme()
  const [readingSidebarOpen,setReadingSidebarOpen]=useState(false)
  const [focusMode,setFocusMode]=useState(false)
  useEffect(()=>{
    function toggle(){setFocusMode(v=>!v)}
    window.addEventListener('localmd:focus',toggle)
    return ()=>window.removeEventListener('localmd:focus',toggle)
  },[])
  const leaveReading=useCallback(()=>{
    setReading(false)
    requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>('.document-bar .selector [aria-pressed=true], .more-wrap>button')?.focus({preventScroll:true}))
  },[])
  const leaveMode=useCallback(()=>{
    if(ws.modal||document.querySelector('dialog[open]'))return
    if(focusMode)setFocusMode(false)
    else if(reading)leaveReading()
  },[focusMode,reading,leaveReading])
  useEffect(()=>{
    if(!focusMode&&!reading)return
    const exit=(e:KeyboardEvent)=>{
      if(e.key!=='Escape'||e.repeat||e.defaultPrevented||e.isComposing||e.keyCode===229||
        e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||ws.modal||document.querySelector('dialog[open], .layout-menu, .workspace-context'))return
      e.preventDefault()
      leaveMode()
    }
    window.addEventListener('keydown',exit)
    return ()=>window.removeEventListener('keydown',exit)
  },[focusMode,reading,leaveMode])
  const show=focusMode?false:reading?readingSidebarOpen:narrow?mobileOpen:desktopOpen
  const focusAfterClose=useRef(false)
  useLayoutEffect(()=>{
    if(!show&&focusAfterClose.current){
      focusAfterClose.current=false
      document.querySelector<HTMLButtonElement>('.document-bar .expand')?.focus({preventScroll:true})
    }
  },[show])
  function showSidebar(value:boolean){
    if(value)setFocusMode(false)
    focusAfterClose.current=!value
    if(reading)setReadingSidebarOpen(value)
    else if(narrow)setMobileOpen(value)
    else {setDesktopOpen(value);writePref('sidebarOpen',value)}
    if(!value)setRequest(undefined)
  }
  const closeSidebar=useCallback(()=>showSidebar(false),[reading,narrow])
  const documentOpened=useCallback(()=>{
    setRequest(undefined)
    if(narrow)closeSidebar()
  },[closeSidebar,narrow])
  function search(term=''){showSidebar(true);setRequest({term})}
  function changeWidth(v:number,persist:boolean){
    const w=Math.max(minWidth,Math.min(maxWidth,Math.round(v)));setWidth(w)
    if(persist)writePref('sidebarWidth',w)
    return w
  }
  const finishDrag=useCallback((owner:HTMLDivElement,pointer?:number)=>{
    const session=drag.current
    if(session?.owner!==owner || (pointer!==undefined && pointer!==session.pointer))return
    drag.current=null
    setDragging(false)
    setWidth(session.last)
    writePref('sidebarWidth',session.last)
  },[])
  // A removed capture target need not receive pointerup or lostpointercapture.
  // End only its own session, even if its replacement already started a drag.
  const splitterRef=useCallback((owner:HTMLDivElement|null)=>{
    if(owner)return ()=>finishDrag(owner)
  },[finishDrag])
  const endPointer=(e:React.PointerEvent<HTMLDivElement>)=>finishDrag(e.currentTarget,e.pointerId)
  const searchRef=useRef(search);searchRef.current=search
  const doc=ws.active
  const directoryKey=ws.directory&&(ws.directory.folderId??(ws.directory.root+'/'+ws.directory.path))
  const measureDirectoryWidth=useCallback((value:ContentWidthMetrics)=>{
    const current=ws.directory
    // A deferred observer report from a closed folder cannot replace the new
    // folder or the isolated Markdown editor's width measurement.
    if(!directoryKey||!current||directoryKey!==(current.folderId??(current.root+'/'+current.path)))return
    setFolderWidthMeasurement(prior=>prior?.key===directoryKey&&prior.value.pane===value.pane&&prior.value.column===value.column?prior:{key:directoryKey,value})
  },[directoryKey])
  useEffect(()=>{if(ws.directory){setReading(false);setFocusMode(false)}},[!!ws.directory])
  function toggleReading(){
    if(ws.navigationPending||ws.modeReview||doc?.composing||doc?.uploading){ws.notify('请先完成当前编辑操作。');return}
    if(!reading){
      // Reading has a temporary sidebar state, independent of the editing preference.
      setReadingSidebarOpen(false)
      setRequest(undefined)
    }
    setReading(!reading)
  }
  useEffect(()=>{const q=matchMedia('(max-width:799px)');const update=()=>{setNarrow(q.matches);setMobileOpen(false);setReadingSidebarOpen(false);setRequest(undefined)}
    q.addEventListener('change',update);return()=>q.removeEventListener('change',update)},[])
  useEffect(()=>{
    const shortcut=(e:KeyboardEvent)=>{
      if(e.isComposing||ws.modal||ws.modeReview||document.querySelector('dialog[open]'))return
      const k=e.key.toLowerCase()
      if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&k==='w'&&ws.active){e.preventDefault();ws.close(ws.active);return}
      if(!(e.ctrlKey||e.metaKey)||e.altKey||e.shiftKey)return
      if(isSaveShortcut(e) && e.keyCode!==229){e.preventDefault();void ws.active?.save()}
      if(k==='k'){e.preventDefault();searchRef.current()}
    }
    window.addEventListener('keydown',shortcut);return()=>window.removeEventListener('keydown',shortcut)
  },[])
  useEffect(()=>{
    if(!narrow||!show)return
    const pane=document.querySelector<HTMLElement>('aside.sidebar')
    if(!pane)return
    if(!pane.contains(document.activeElement))pane.querySelector<HTMLButtonElement>('.brand button')?.focus()
    const handle=(event:KeyboardEvent)=>{
      if(event.isComposing||ws.modal||document.querySelector('dialog[open]'))return
      if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();showSidebar(false)}
      if(event.key==='Tab'){
        const items=Array.from(pane.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),[tabindex="0"]')).filter(el=>el.tabIndex>=0&&el.getClientRects().length)
        if(items.length&&event.shiftKey&&document.activeElement===items[0]){event.preventDefault();items.at(-1)?.focus()}
        else if(items.length&&!event.shiftKey&&document.activeElement===items.at(-1)){event.preventDefault();items[0].focus()}
      }
    }
    document.addEventListener('keydown',handle);return()=>document.removeEventListener('keydown',handle)
  },[narrow,show])
  function updateWidthPreference(value:boolean){setFull(value);return tryWritePref('fullWidth',value)}
  function updateDocumentDensity(value:DocumentDensity){if(!isDocumentDensity(value))return false;setDocumentDensity(value);return tryWritePref('documentDensity',value)}
  function updateDocumentWidth(value:DocumentWidthPercent){if(!isDocumentWidthPercent(value))return false;setDocumentWidthPercent(value);return tryWritePref('documentWidthPercent',value)}
  function updateWidthTransparency(value:number){if(!isWidthPreviewTransparency(value))return false;setWidthPreviewTransparency(value);return tryWritePref('widthPreviewTransparency',value)}
  function updateToolbarPreference(value:ToolbarMode){setToolbar(value);return tryWritePref('toolbar',value)}
  if (ws.loading || ws.fatal) return <div className="empty">
    <BrandMark size={44} /><h1>LocalMD</h1>
    {ws.fatal ? <><p role="alert">{ws.fatal}</p><button className="plain" onClick={() => ws.retryInitialConnection()}>重新连接</button></> : <p role="status">正在读取文档目录…</p>}
  </div>
  return <div className={'app workspace-shell'+(dragging?' resizing':'')} style={{'--sidebar-width':width+'px'} as CSSProperties}>
    {show&&<>
      {narrow&&<button aria-label="关闭导航遮罩" tabIndex={-1} className="shade" onClick={()=>showSidebar(false)}/>}
      <Sidebar catalog={ws.catalog} activeId={doc?.id??ws.currentFolder?.index?.docId} preferences={ws.library.value} input={input} request={request} close={closeSidebar} onOpen={documentOpened}/>
      {!narrow&&<div ref={splitterRef} className="side-splitter" role="separator" aria-label="调整侧栏宽度" aria-orientation="vertical" aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={width} tabIndex={0}
        onPointerDown={e=>{if(e.button!==0||drag.current)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);drag.current={owner:e.currentTarget,pointer:e.pointerId,x:e.clientX,width,last:width};setDragging(true)}}
        onPointerMove={e=>{const d=drag.current;if(d?.owner===e.currentTarget&&d.pointer===e.pointerId)d.last=changeWidth(d.width+e.clientX-d.x,false)}}
        onPointerUp={endPointer} onPointerCancel={endPointer} onLostPointerCapture={e=>{if(!e.currentTarget.hasPointerCapture(e.pointerId))endPointer(e)}} onDoubleClick={()=>changeWidth(initialWidth,true)}
        onKeyDown={e=>{if(['Home','End','ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();changeWidth(e.key==='Home'?minWidth:e.key==='End'?maxWidth:width+(e.key==='ArrowRight'?8:-8)*(e.shiftKey?4:1),true)}}}/>}
    </>}
    <main inert={narrow&&show || undefined}>
      <header className="document-bar" data-save-mode={ws.persistenceMode}>
        {!show&&<button className="icon expand" onClick={()=>showSidebar(true)} title="展开侧栏" aria-label="展开侧栏"><PanelLeftOpen/></button>}
        <Breadcrumb doc={doc} onNavigate={documentOpened}/>
        {doc&&!ws.directory&&<span className="document-character-count">{doc.text.length.toLocaleString('zh-CN')} 字符</span>}
        <div className="top-controls">
          {focusMode&&<button className="plain" title="退出专注（Esc）" aria-keyshortcuts="Escape" disabled={ws.navigationPending||!!ws.modeReview} onClick={()=>setFocusMode(false)}>退出专注</button>}
          {doc&&<>
            <button className={'save-state'+(doc.dirty||doc.conflict||doc.error||doc.draftError||doc.recoveryError||doc.saveOutcomeUnknown||doc.hasRestoredDraftToClean?' needs-save':'')} title={status(doc)+' · 保存原文件 (Ctrl + S)'} aria-label={'保存原文件：'+status(doc)}
              disabled={!!ws.modeReview||ws.navigationPending||doc.saving||!!doc.uploading||doc.composing||(!doc.saveOutcomeUnknown&&(!doc.editable||!doc.dirty&&!doc.hasRestoredDraftToClean))} onClick={()=>void doc.save()}>
              {doc.saving?<LoaderCircle size={14} className="spin"/>:!doc.editable?<LockKeyhole size={13}/>:doc.dirty||doc.hasRestoredDraftToClean?<Save size={14}/>:<Check size={14}/>}<span>{status(doc)}</span>
            </button>
            {reading?<button type="button" className="leave-reading" aria-label="退出阅读模式" title="退出阅读（Esc）" aria-keyshortcuts="Escape" disabled={ws.navigationPending||!!ws.modeReview} onClick={leaveReading}><BookOpen size={15} aria-hidden="true"/>退出阅读</button>:!doc.currentDisk.truncated&&doc.file.size<=ws.session.ui.maxFileMiB*1048576&&<div className="selector" role="group" aria-label="编辑模式">
              {modes.map(([mode,title,Icon])=><button key={mode} title={title} aria-label={title} aria-pressed={doc.mode===mode} disabled={doc.composing||!!doc.uploading||ws.navigationPending||!!ws.modeReview}
                onClick={()=>{if(doc.mode===mode)return;if(ws.persistenceMode==='draft')void doc.flush();doc.mode=mode;ws.update()}}><Icon size={15}/><span>{title}</span></button>)}
            </div>}
            <button className="icon" aria-label="版本历史" title="版本历史" disabled={ws.navigationPending||!!ws.modeReview} onClick={()=>ws.dialog('history')}><History/></button>
          </>}
          <LayoutMenu doc={doc} documentDensity={documentDensity} setDocumentDensity={updateDocumentDensity} full={full} outline={outline} reading={reading} toggleFull={()=>updateWidthPreference(!full)} toggleOutline={()=>setOutline(!outline)} toggleReading={toggleReading}/>
        </div>
      </header>
      {ws.eventStreamInterrupted&&<div className="watch-warning" role="status"><AlertTriangle size={15} aria-hidden="true"/><span>{ws.eventSessionExpired ? '当前会话已失效。请先保留本页未保存的文字，再通过启动脚本打开新页面。' : ws.eventReconnectRequired ? '服务已重新启动或浏览器会话已更新，可安全重新连接。请先保留本页未保存的文字。' : '文件变更监听暂时中断，正在重连。外部修改可能尚未显示。'}</span>
        {ws.sessionBoundary&&<button type="button" className="plain" disabled={ws.reconnectingSession} onClick={()=>void ws.reconnectAuthorizedPage()}>重新连接</button>}</div>}
      {!!ws.catalog.pathConflicts?.length&&<PathConflictNotice rows={ws.catalog.pathConflicts}/>}
      {!focusMode&&<Tabs/>}
      {ws.directory?<FolderView key={directoryKey} folder={ws.currentFolder} full={full} percent={documentWidthPercent} onContentWidth={measureDirectoryWidth}/>:doc?<DocumentView key={doc.id+':'+ws.editorMountGeneration} doc={doc} view={{exitMode:focusMode||reading?leaveMode:undefined,full,documentDensity,documentWidthPercent,onContentWidth:value=>{if(ws.active===doc)setWidthMeasurement(prior=>prior?.docId===doc.id&&prior.value.column===value.column&&prior.value.pane===value.pane&&prior.value.mode===value.mode&&prior.value.reading===value.reading?prior:{docId:doc.id,value})},reading,outline,toolbar:focusMode?'hidden':toolbar,resolvedTheme,setOutline,search}}/>:<Empty search={search}/>}
    </main>
    <LibraryTools onNavigate={()=>{if(narrow)showSidebar(false);if(reading)setReading(false)}}/>
    <WorkspaceMenus locate={file=>{showSidebar(true);setRequest({term:'',locate:file})}}/>
    <Dialogs onNavigate={()=>{if(narrow)showSidebar(false);if(reading)setReading(false)}} preferences={{theme,setTheme,toolbar,setToolbar:updateToolbarPreference,fullWidth:full,setFullWidth:updateWidthPreference,documentDensity,setDocumentDensity:updateDocumentDensity,documentWidthPercent,setDocumentWidthPercent:updateDocumentWidth,widthPreviewTransparency,setWidthPreviewTransparency:updateWidthTransparency,widthMetrics:ws.directory?(ws.currentFolder?.online&&folderWidthMeasurement&&folderWidthMeasurement.key===directoryKey?folderWidthMeasurement.value:undefined):widthMeasurement?.docId===doc?.id&&widthMeasurement?.value.mode===doc?.mode&&widthMeasurement?.value.reading===reading?widthMeasurement.value:undefined}}/>
    {ws.notice&&<Toast notice={ws.notice}/>}
  </div>
}

function Toast({notice}:{notice:NonNullable<typeof ws.notice>}){
  const dismiss=()=>{
    if(ws.notice!==notice)return
    ws.notice=undefined;ws.update()
  }
  return <div className={'toast workspace-toast'+(notice.error?' is-error':'')}>
    <div className="toast-message" role={notice.error?'alert':'status'}>
      {notice.error?<AlertTriangle size={17} aria-hidden="true"/>:notice.file?<FileText size={17} aria-hidden="true"/>:<Check size={17} aria-hidden="true"/>}
      <span>{notice.text}</span>
    </div>
    <div className="toast-actions">
      {notice.catalogRetry&&<button className="toast-open" aria-disabled={notice.catalogRetry==='pending'}
        onClick={()=>ws.retryFileCatalog(notice.receipt!)}>{notice.catalogRetry==='pending'?'正在刷新…':'重试目录'}</button>}
      {notice.file&&<button className="toast-open" onClick={()=>{const file=notice.file;dismiss();if(file)void ws.open(file)}}>打开</button>}
      <button className="icon" title="关闭提示" aria-label="关闭提示" onClick={dismiss}><X aria-hidden="true"/></button>
    </div>
  </div>
}

createRoot(document.getElementById('root')!).render(<App />)
void ws.init()
