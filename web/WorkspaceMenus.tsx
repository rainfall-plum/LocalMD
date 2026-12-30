import { FileCommands } from './LibraryTools'
import { ArrowDownAZ, ArrowDownZA, ArrowLeft, Clock3, Star, Pin, ListOrdered } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Clipboard, FileText, Folder, FolderOpen, LocateFixed, Network, Undo2, X } from 'lucide-react'
import { fullPath, nameOf, dateTime, timestamp, type Entry } from './api'
import { workspace as ws, type BufferDoc } from './workspace'
import { DocumentActions, type DocPanel } from './documentActions'
import { CopyPath, copyValue, nativePath } from './filePaths'
import { Panel, DocumentInfo, ImageLibrary } from './Dialogs'
import { useOwnerSetting } from './lanControls'
import { folderAt } from './folderView'

// Pointer exit uses CSS pixels and a short grace period to tolerate hand jitter.
const leaveMargin = 24
const leaveDelay = 140

type Surface = { trigger:HTMLElement; point?:{x:number;y:number} } & ({type:'folder'; key:string; identity?:string}|{type:'file';file:Entry;tab:boolean}|{type:'tabs';file:Entry})
type Folder = { key:string; id:string; rootId:string; path:string; label:string; count:number; children:number; modified:string; online:boolean; access:string }
function getFolder(key:string):Folder|undefined {
  const root=ws.catalog.roots.find(r=>key===r.id||key.startsWith(r.id+'/'))
  if(!root)return
  const path=key===root.id?'':key.slice(root.id.length+1)
  const dirs=new Set<string>(), prefix=path?path+'/':''
  let count=0, modified='0', sample:Entry|undefined
  for(const d of ws.catalog.docs){
    const p=d.path.replaceAll('\\','/')
    if(d.rootId!==root.id||!p.startsWith(prefix))continue
    sample??=d;count++
    if(BigInt(d.mtimeNs)>BigInt(modified))modified=d.mtimeNs
    const pieces=p.slice(prefix.length).split('/').slice(0,-1)
    for(let i=1;i<=pieces.length;i++)dirs.add(pieces.slice(0,i).join('/'))
  }
  if(path&&!sample&&!ws.catalog.folders?.some(d=>d.rootId===root.id&&d.path===path))return
  return {key,rootId:root.id,path,label:path.split('/').at(-1)||root.id,id:path?sample?'d:'+sample.docId+':'+path.split('/').length:'':'r:'+root.id,
    count,children:dirs.size,modified,online:root.online,access:root.access==='edit'?'可编辑':'只读'}
}
type FolderState={shared:boolean;explicit:boolean;inherited:boolean}
function FolderActions({folder,identity,run,info}:{folder:Folder;identity?:string;run:(f:()=>void)=>void;info:()=>void}){
  const share=useOwnerSetting<FolderState>(folder.id?'/lan/folders/'+encodeURIComponent(folder.id):'','shared')
  const [confirm,setConfirm]=useState(false)
  const [sorting,setSorting]=useState(false)
  const sortTrigger=useRef<HTMLButtonElement>(null), sortBack=useRef<HTMLButtonElement>(null)
  const wasSorting=useRef(false)
  useLayoutEffect(()=>{
    if(sorting)sortBack.current?.focus({preventScroll:true})
    else if(wasSorting.current)sortTrigger.current?.focus({preventScroll:true})
    wasSorting.current=sorting
  },[sorting])
  if(sorting)return <div role="group" aria-label="目录排序" onKeyDown={e=>{
    if(e.key==='ArrowLeft'||e.key==='Escape'){
      e.preventDefault();e.stopPropagation();setSorting(false)
    }
  }}>
    <button tabIndex={-1} ref={sortBack} role="menuitem" onClick={()=>setSorting(false)}><ArrowLeft/>返回目录菜单</button>
    <hr role="separator"/>
    {([['pin','固定当前目录排序',Pin],['restore','恢复当前目录排序',Undo2],['asc','名称升序',ArrowDownAZ],['desc','名称降序',ArrowDownZA],['time','最近修改优先',Clock3]] as const).map(([by,label,Icon])=>
      <button role="menuitem" tabIndex={-1} key={by} onClick={()=>run(()=>window.dispatchEvent(new CustomEvent('localmd:sort',{detail:{key:folder.key,by}})))}><Icon/>{label}</button>)}
  </div>
  const disabled=!folder.id||!share.data||share.busy||!!share.data.inherited||!folder.online
  const actual=folderAt(ws.catalog,{root:folder.rootId,path:folder.path})
  const index=actual?.boundIndex,match=!!identity&&actual?.folderId===identity
  const creating=ws.generatingDirectory(identity)||ws.directoryMaintenanceBusy
  return <>
    <div className="menu-caption" title={folder.key}>{folder.label}</div>
    <button role="menuitem" disabled={!folder.online||!actual} onClick={()=>run(()=>void ws.openFolder({root:folder.rootId,path:folder.path,folderId:identity}))}><FolderOpen/>打开目录页</button>
    <button role="menuitem" title={actual?.issue??'递归生成本目录及尚未生成索引的子目录；已有索引的分支不重复生成'} disabled={!actual?.writable||!match||!!index||creating} onClick={()=>run(()=>void ws.generateIndex({root:folder.rootId,path:folder.path,folderId:identity}))}>
      <FileText/>{index?(actual?.issue?'生成目录索引（需核对）':'生成目录索引（已生成）'):creating?(ws.directoryMaintenanceBusy?'正在更新目录索引…':'正在递归生成目录索引…'):'生成目录索引'}
    </button>
    <button role="menuitem" onClick={()=>run(info)}><Folder/>目录信息</button>
    <button role="menuitem" onClick={()=>run(()=>void copyValue(folder.label))}><Clipboard/>复制目录名称</button>
    <button role="menuitem" onClick={()=>run(()=>void copyValue(nativePath(folder.rootId,folder.path)))}><Clipboard/>复制目录路径</button>
    {[true,false].map(open=><button role="menuitem" key={String(open)} onClick={()=>run(()=>window.dispatchEvent(new CustomEvent('localmd:folder-disclosure',{detail:{key:folder.key,open}})))}>{open?<ChevronsUpDown/>:<ChevronsDownUp/>}{open?'展开全部子目录':'折叠全部子目录'}</button>)}
    <button ref={sortTrigger} role="menuitem" aria-haspopup="menu" onKeyDown={e=>{if(e.key==='ArrowRight'){e.preventDefault();setSorting(true)}}} onClick={()=>setSorting(true)}><ListOrdered/>目录排序…<ChevronRight className="menu-next" aria-hidden="true"/></button>
    <FileCommands root={folder.rootId} path={folder.path} folder expectedFolderId={identity} run={run}/>
    <hr role="separator"/>
    <button role="menuitemcheckbox" aria-checked={share.data?.shared??'mixed'} disabled={disabled} onClick={()=>setConfirm(c=>!c)}>
      <Network/>{share.data?.inherited?'由上级目录共享':share.data?.shared?'取消目录共享':'允许局域网查看目录内容'}</button>
    {confirm&&!disabled&&<><p className="lan-menu-note">{share.data?.shared?'移除本目录规则；单独共享的文档及子目录保持原状。':'包含“'+folder.label+'”下已有及以后新增的可见 Markdown；当前共 '+folder.count+' 份。不会开启局域网服务。'}</p>
      <button role="menuitem" onClick={()=>{setConfirm(false);void share.change(!share.data!.shared)}}><Network/>{share.data?.shared?'确认取消本目录共享':'确认共享此目录'}</button>
      <button role="menuitem" onClick={()=>setConfirm(false)}><X/>取消操作</button></>}
    {folder.id&&share.error&&<><p role="status" className="lan-menu-note">{share.error}</p><button role="menuitem" onClick={()=>void share.refresh()}>重新读取</button></>}
  </>
}
function FolderInfo({folder,onClose}:{folder:Folder;onClose:()=>void}){
  const share=useOwnerSetting<FolderState>(folder.id?'/lan/folders/'+encodeURIComponent(folder.id):'','shared')
  return <Panel title="目录信息" subtitle={folder.label} lightDismiss onDismiss={onClose}>
    <div className="dialog-content"><dl className="panel-details">
      <dt>目录路径</dt><dd><CopyPath path={nativePath(folder.rootId,folder.path)} action="复制目录路径" /></dd>
      <dt>可见内容</dt><dd>{folder.count} 份 Markdown · {folder.children} 个含文档的子目录</dd>
      <dt>最近文档修改</dt><dd>{folder.modified==='0'?'暂无':dateTime(timestamp(folder.modified))}</dd>
      <dt>本机权限</dt><dd>{folder.online?folder.access:'离线'}</dd>
      <dt>局域网共享</dt><dd>{!folder.id?'暂无可共享的文档':share.data?(share.data.inherited?'由上级目录共享':share.data.shared?'整个目录已共享':'未设置目录共享'):share.error?'无法读取':'正在读取'}</dd>
    </dl></div></Panel>
}
function TabActions({doc,run,current}:{doc:BufferDoc;run:(f:()=>void)=>void;current:boolean}){
  const tabs=ws.tabs,index=tabs.indexOf(doc)
  const unpinned=(t:BufferDoc)=>!ws.isPinned(t.id)
  const options = [
    ...(current?[[X,'关闭当前标签',[doc]] as const]:[]),
    [X,'关闭其他标签',tabs.filter(d=>d!==doc&&unpinned(d))],
    [FileText,'关闭已保存标签',tabs.filter(d=>unpinned(d)&&!d.dirty&&!d.conflict&&!ws.closingBusy(d))],
    [ChevronLeft,'关闭左侧标签',tabs.slice(0,index).filter(unpinned)],
    [ChevronRight,'关闭右侧标签',tabs.slice(index+1).filter(unpinned)],
    [X,'关闭全部标签',tabs.filter(unpinned)],
  ] as const
  return <div role="group" aria-label="标签管理">
    <div className="menu-caption">标签管理</div>
    <button role="menuitem" onClick={()=>run(()=>ws.togglePin(doc.id))}><Pin/>{ws.isPinned(doc.id)?'取消固定标签':'固定标签'}</button>
    {options.map(([Icon,label,targets])=><button key={label} role="menuitem" disabled={!targets.length||targets.some(d=>ws.closingBusy(d))} onClick={()=>run(()=>ws.requestClose([...targets], Icon===X && label==='关闭全部标签' ? 'all' : 'group'))}><Icon/>{label}</button>)}
    <button role="menuitem" disabled={!ws.closedFiles.some(f=>ws.catalog.docs.some(d=>d.docId===f.docId)&&!ws.tabs.some(d=>d.id===f.docId))} onClick={()=>run(()=>void ws.reopenLast())}><Undo2/>重新打开已关闭标签</button>
  </div>
}
export function WorkspaceMenus({locate}:{locate:(f:Entry)=>void}){
  const [target,setTarget]=useState<Surface>()
  const [panel,setPanel]=useState<{type:DocPanel;doc:BufferDoc}|{type:'folder';folder:Folder}>()
  const [position,setPosition]=useState<CSSProperties>({})
  const menu=useRef<HTMLDivElement>(null), version=useRef(0)
  function open(next:Surface){version.current++;window.dispatchEvent(new Event('localmd:context-open'));setTarget(next);setPanel(undefined)}
  useEffect(()=>{
    function show(el:HTMLElement,point?:{x:number;y:number}){
      const key=el.dataset.menuFolder,id=el.dataset.menuDoc
      if(key){const folder=getFolder(key),identity=folder&&folderAt(ws.catalog,{root:folder.rootId,path:folder.path})?.folderId;open({type:'folder',key,identity,trigger:el,point});return}
      const file=ws.catalog.docs.find(d=>d.docId===id)??ws.tabs.find(d=>d.id===id)?.file
      if(file)open({type:'file',file,tab:!!el.closest('.tab'),trigger:el,point})
    }
    const context=(e:MouseEvent)=>{
      const el=e.target instanceof Element?e.target.closest<HTMLElement>('[data-menu-folder],[data-menu-doc]'):null
      if(!el||ws.navigationPending||ws.modeReview||document.querySelector('dialog[open]'))return
      e.preventDefault();show(el,{x:e.clientX,y:e.clientY})
    }
    const keyboard=(e:KeyboardEvent)=>{
      if(!(e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10')))return
      const el=e.target instanceof Element?e.target.closest<HTMLElement>('[data-menu-folder],[data-menu-doc]'):null
      if(!el||ws.navigationPending||ws.modeReview||document.querySelector('dialog[open]'))return
      e.preventDefault();show(el)
    }
    const tabs=(e:Event)=>{if(ws.persistenceMode==='direct')return;const trigger=(e as CustomEvent<HTMLElement>).detail
      if(trigger.getAttribute('aria-expanded')==='true'){version.current++;setTarget(undefined);trigger.focus({preventScroll:true});return}
      if(ws.active)open({type:'tabs',file:ws.active.file,trigger})
    }
    document.addEventListener('contextmenu',context);document.addEventListener('keydown',keyboard)
    window.addEventListener('localmd:manage-tabs',tabs)
    return ()=>{document.removeEventListener('contextmenu',context);document.removeEventListener('keydown',keyboard);window.removeEventListener('localmd:manage-tabs',tabs)}
  },[])
  useLayoutEffect(()=>{
    if(!target)return
    const el=menu.current!
    if(target.type==='tabs')target.trigger.setAttribute('aria-expanded','true')
    const reposition=()=>{
      const vv=window.visualViewport
      const x0=vv?.offsetLeft??0,y0=vv?.offsetTop??0,W=vv?.width??document.documentElement.clientWidth,H=vv?.height??document.documentElement.clientHeight
      const width=Math.min(250,Math.max(1,W-16)),height=Math.min(el.scrollHeight+2,H-16),rect=target.trigger.getBoundingClientRect()
      const x=target.point?.x??(rect.right-width),y=target.point?.y??(rect.bottom+4)
      setPosition({position:'fixed',width,maxHeight:H-16,left:Math.max(x0+8,Math.min(x,x0+W-width-8)),top:Math.max(y0+8,Math.min(y,y0+H-height-8)),zIndex:70})
    }
    reposition()
    const items=()=>Array.from(el.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    for(const b of items())b.tabIndex=-1
    items()[0]?.focus({preventScroll:true})
    const ro=new ResizeObserver(reposition);ro.observe(el)
    let leaveTimer: number|undefined
    const cancelLeave=()=>{window.clearTimeout(leaveTimer);leaveTimer=undefined}
    const dismiss=()=>{cancelLeave();version.current++;setTarget(undefined)}
    const outside=(e:PointerEvent)=>{if(!el.contains(e.target as Node)&&!target.trigger.contains(e.target as Node))dismiss()}
    const blur=()=>{if(document.activeElement?.tagName==='IFRAME')dismiss()}
    const scroll=(e:Event)=>{if(!el.contains(e.target as Node))dismiss()}
    const checkPointer=(x:number,y:number,buttons:number)=>{
      if(buttons){cancelLeave();return}
      const {left,right,top,bottom}=el.getBoundingClientRect()
      const distance=Math.max(left-x,x-right,top-y,y-bottom)
      if(distance<=leaveMargin){cancelLeave();return}
      if(leaveTimer!==undefined)return
      leaveTimer=window.setTimeout(dismiss,leaveDelay)
    }
    let lastHostMove=0
    const hover=(e:PointerEvent)=>{
      if(e.pointerType!=='mouse')return
      lastHostMove=performance.timeOrigin+e.timeStamp
      checkPointer(e.clientX,e.clientY,e.buttons)
    }
    const frame=target.point?document.querySelector<HTMLIFrameElement>('iframe.lmd-editor'):null
    const watch=version.current
    const framePointer=(e:Event)=>{
      const p=(e as CustomEvent<{watch:number;x:number;y:number;buttons:number;time:number}>).detail
      if(!frame?.isConnected||p?.watch!==watch||p.time<=lastHostMove)return
      const rect=frame.getBoundingClientRect()
      checkPointer(rect.left+p.x,rect.top+p.y,p.buttons)
    }
    // Shrinking the menu (e.g. after sharing confirmation) can send a
    // pointerover to its newly exposed neighbour without the mouse moving.
    const enter=(e:PointerEvent)=>{if(e.pointerType==='mouse'&&el.contains(e.target as Node))cancelLeave()}
    // A pointer-opened context menu follows the mouse. Shift+F10 and the
    // left-click toolbar menu keep their existing keyboard/click dismissal.
    if(target.point){
      document.addEventListener('pointermove',hover,{capture:true,passive:true})
      el.addEventListener('pointerover',enter,{passive:true})
      el.addEventListener('keydown',cancelLeave)
      frame?.addEventListener('localmd:context-pointer',framePointer)
      frame?.dispatchEvent(new CustomEvent('localmd:context-watch',{detail:watch}))
    }
    window.addEventListener('resize',reposition);document.addEventListener('pointerdown',outside,true);document.addEventListener('scroll',scroll,true);window.addEventListener('blur',blur)
    return ()=>{
      if(target.type==='tabs')target.trigger.setAttribute('aria-expanded','false')
      cancelLeave();ro.disconnect()
      document.removeEventListener('pointermove',hover,true)
      el.removeEventListener('pointerover',enter)
      el.removeEventListener('keydown',cancelLeave)
      frame?.removeEventListener('localmd:context-pointer',framePointer)
      frame?.dispatchEvent(new CustomEvent('localmd:context-watch',{detail:0}))
      window.removeEventListener('resize',reposition);document.removeEventListener('pointerdown',outside,true);document.removeEventListener('scroll',scroll,true);window.removeEventListener('blur',blur)
    }
  },[target])
  const close=()=>{setTarget(undefined);if(target?.trigger.isConnected)(target.trigger.matches('button')?target.trigger:target.trigger.querySelector<HTMLElement>('button'))?.focus({preventScroll:true})}
  const run=(action:()=>void)=>{close();action()}
  const file=target&&target.type!=='folder'?ws.catalog.docs.find(d=>d.docId===target.file.docId)??target.file:undefined
  const doc=file&&ws.tabs.find(d=>d.id===file.docId)
  const favorite=!!file && ws.library.value.favorites.includes(file.docId)
  const folderKey=target?.type==='folder'?target.key:undefined
  const folder=useMemo(()=>folderKey?getFolder(folderKey):undefined,[folderKey,ws.catalog])
  return <>
    {target&&<div ref={menu} className="layout-menu workspace-context" style={position} role="menu" aria-label={target.type==='tabs'?'标签管理':target.type==='folder'?'目录操作':'文档操作'}
      onKeyDown={e=>{
        if(e.key==='Escape'||e.key==='Tab'){if(e.key==='Escape')e.preventDefault();e.stopPropagation();close();return}
        if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return
        const buttons=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
        const i=buttons.indexOf(document.activeElement as HTMLButtonElement);e.preventDefault()
        const n=e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+(e.key==='ArrowUp'?-1:1)+buttons.length)%buttons.length
        buttons[n]?.focus()
      }}>
      {target.type==='file'&&file&&<>
        {!doc&&<button role="menuitem" onClick={()=>run(()=>void ws.open(file))}><FolderOpen/>{file.generatedIndex?'打开目录页':'打开文档'}</button>}
        <button role="menuitem" data-favorite={favorite} onClick={()=>run(()=>void ws.library.toggle(file.docId,'favorites'))}><Star aria-hidden="true"/>{favorite?'取消收藏':'添加收藏'}</button>
        {file.generatedIndex?<><button role="menuitem" onClick={()=>run(()=>void copyValue(nameOf(file)))}><Clipboard/>复制文件名称</button>
          <button role="menuitem" onClick={()=>run(()=>void copyValue(nativePath(file.rootId,file.path)))}><Clipboard/>复制文件路径</button></>:<DocumentActions file={file} currentLabel={false} run={run} onPanel={((stamp)=> (type,d)=>{if(version.current===stamp)setPanel({type,doc:d})})(version.current)}/>}
        <button role="menuitem" onClick={()=>run(()=>locate(file))}><LocateFixed/>在目录中定位</button>
      </>}
      {ws.persistenceMode==='draft'&&doc&&(target.type==='tabs'||(target.type==='file'&&target.tab))&&<TabActions doc={doc} current={target.type==='tabs'} run={run}/>}
      {target.type==='file'&&file&&<FileCommands generatedIndex={file.generatedIndex} root={file.rootId} path={file.path} expectedDocId={file.docId} run={run}/>}
      {folder&&<FolderActions key={folder.key} folder={folder} identity={target.type==='folder'?target.identity:undefined} run={run} info={()=>setPanel({type:'folder',folder})}/>}
    </div>}
    {panel?.type==='info'&&<DocumentInfo doc={panel.doc} onDismiss={()=>setPanel(undefined)}/>}
    {panel?.type==='images'&&<ImageLibrary key={panel.doc.id} doc={panel.doc} onDismiss={()=>setPanel(undefined)}/>}
    {panel?.type==='folder'&&<FolderInfo folder={panel.folder} onClose={()=>setPanel(undefined)}/>}
  </>
}
